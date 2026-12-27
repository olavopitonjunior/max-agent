import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { NextRequest } from "next/server";

/**
 * Avisos do check-in do Desempenho (fatia 6c): o ContractMaker manda ao
 * /notify com `audience: "platform_user"` e `kind` próprio. O agente NUNCA
 * dispara isto para cliente: com `deal_party` (ou qualquer audiência que não
 * seja `platform_user`) o /notify recusa antes da fila. Mesmo arranjo do
 * notify-aviso.test.ts: abaixo da rota tudo mockado, e nenhum modelo entra.
 *
 * Os valores literais dos `kind` e o corpo vêm do ContractMaker
 * (`lib/desempenho/checkin/tipos.ts` e `avisos.ts` → `dispatchWhatsappNotify`
 * → `triggerMaxNotify`).
 */
vi.mock("@/lib/outbox", () => ({
  enqueue: vi.fn().mockResolvedValue({ status: "queued", id: "out-1", deliverAfter: new Date() }),
}));
vi.mock("@/lib/orgs", () => ({ isOrgKnown: vi.fn().mockResolvedValue(true) }));

const { POST: notifyPost } = await import("../notify/route");
const { enqueue } = await import("@/lib/outbox");
const { sign } = await import("@/lib/hmac");
const enfileira = enqueue as unknown as ReturnType<typeof vi.fn>;

const SECRET = "hmac-secret-de-teste";

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("MAX_NOTIFY_SECRET", SECRET);
});
afterEach(() => vi.unstubAllEnvs());

const TIPO_CHECKIN_ABERTO = "desempenho_checkin_aberto";
const TIPO_CHECKIN_LEMBRETE = "desempenho_checkin_lembrete";
const TIPO_CHECKIN_COBRANCA = "desempenho_checkin_cobranca";
const KINDS = [TIPO_CHECKIN_ABERTO, TIPO_CHECKIN_LEMBRETE, TIPO_CHECKIN_COBRANCA] as const;

/** `absoluteNotificationLink("/desempenho?aba=checkin", { orgId })` do ContractMaker: `/abrir?org=…&to=…` com o `to` codificado por `encodeURIComponent`. */
const LINK_DO_CHECKIN = `https://trio.imobpro.ia.br/abrir?org=org1&to=${encodeURIComponent("/desempenho?aba=checkin")}`;

/** O corpo que `dispatchWhatsappNotify("max", …)` do ContractMaker manda: sem `aviso`, com `params: { prazo }`, sem negócio. */
function corpoDoContractMaker(kind: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    orgId: "org1",
    audience: "platform_user",
    phone: "+5511987654321",
    recipientName: "Ana Corretora",
    title: "Seu check-in fecha segunda às 12h",
    body: "Ainda dá tempo de responder as 3 perguntas da semana.",
    linkUrl: LINK_DO_CHECKIN,
    dealId: null,
    orgName: "RE/MAX Trio",
    dedupeKey: `checkin:chk1:${kind}`,
    kind,
    params: { prazo: "segunda às 12h" },
    ...extra,
  };
}

async function postar(corpo: Record<string, unknown>) {
  const body = JSON.stringify(corpo);
  const ts = String(Date.now());
  return notifyPost(
    new NextRequest("http://max.test/api/notify", {
      method: "POST",
      body,
      headers: { "x-max-timestamp": ts, "x-max-signature": sign(ts, body, SECRET) },
    })
  );
}

describe("POST /api/notify × avisos do check-in", () => {
  it.each(KINDS)("%s com platform_user: 202 e sai pelo caminho genérico (title/body/params intactos)", async (kind) => {
    const res = await postar(corpoDoContractMaker(kind));
    expect(res.status).toBe(202);
    expect(enfileira).toHaveBeenCalledTimes(1);
    expect(enfileira).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: "org1",
        audience: "platform_user",
        kind,
        title: "Seu check-in fecha segunda às 12h",
        body: "Ainda dá tempo de responder as 3 perguntas da semana.",
        params: { prazo: "segunda às 12h" },
        dealId: null,
        dedupeKey: `checkin:chk1:${kind}`,
        aviso: null,
      })
    );
  });

  it("o lembrete do gestor (dedupeKey cobranca:<checkinId>:<chave>) também é aceito", async () => {
    const res = await postar(corpoDoContractMaker(TIPO_CHECKIN_COBRANCA, { dedupeKey: "cobranca:chk1:abc123" }));
    expect(res.status).toBe(202);
    expect(enfileira.mock.calls[0][0].dedupeKey).toBe("cobranca:chk1:abc123");
  });

  it.each(KINDS)("%s com deal_party: 403 audience_not_allowed e NADA entra na fila", async (kind) => {
    const res = await postar(corpoDoContractMaker(kind, { audience: "deal_party" }));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "audience_not_allowed" });
    expect(enfileira).not.toHaveBeenCalled();
  });

  it.each(KINDS)("%s com deal_broker: também recusado (só platform_user)", async (kind) => {
    const res = await postar(corpoDoContractMaker(kind, { audience: "deal_broker" }));
    expect(res.status).toBe(403);
    expect(enfileira).not.toHaveBeenCalled();
  });

  it("deal_party recusado mesmo com aviso e negócio no corpo", async () => {
    const res = await postar(
      corpoDoContractMaker(TIPO_CHECKIN_ABERTO, { audience: "deal_party", dealId: "cmx1", aviso: { v: 1 } })
    );
    expect(res.status).toBe(403);
    expect(enfileira).not.toHaveBeenCalled();
  });

  it.each([["desligada", "false"], ["ligada", "true"]])(
    "a trava de audiência não depende de MAX_CHECKIN_TEMPLATE (%s)",
    async (_n, valor) => {
      vi.stubEnv("MAX_CHECKIN_TEMPLATE", valor);
      const ok = await postar(corpoDoContractMaker(TIPO_CHECKIN_ABERTO));
      expect(ok.status).toBe(202);
      enfileira.mockClear();
      for (const audience of ["deal_party", "deal_broker"]) {
        const res = await postar(corpoDoContractMaker(TIPO_CHECKIN_ABERTO, { audience }));
        expect(res.status).toBe(403);
      }
      expect(enfileira).not.toHaveBeenCalled();
    }
  );

  it("a trava é só dos kinds do check-in: deal_party segue valendo para os demais kinds", async () => {
    const res = await postar(corpoDoContractMaker("form_completed_parte", { audience: "deal_party", dealId: "cmx1" }));
    expect(res.status).toBe(202);
    expect(enfileira).toHaveBeenCalledTimes(1);
  });

  it("kind desconhecido continua aceito (kind livre, sem lista fechada)", async () => {
    const res = await postar(corpoDoContractMaker("qualquer_coisa_nova"));
    expect(res.status).toBe(202);
  });
});
