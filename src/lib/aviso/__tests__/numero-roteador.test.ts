import { afterEach, describe, it, expect, vi, beforeEach } from "vitest";
import { payloadDoNumero, type DadosDoNumero } from "../numero";
import { acoesNumeradas } from "../render";
import type { Aviso } from "../schema";
import { rotearBotaoDeAviso, type DadosDoAviso, type LinhaDoAviso } from "../../aviso-botao";
import { executarEnvioDoAviso } from "../envio";
import type { InboundMessage } from "@/lib/transport";

vi.mock("../envio", () => ({ executarEnvioDoAviso: vi.fn(), TEXTO_ENVIO_FALHOU: "x" }));

/**
 * Regressão ponta a ponta do aviso "contrato pronto" (revisão final): número -> `payloadDoNumero` -> `rotearBotaoDeAviso`.
 * O aviso é EXATAMENTE o que o CM monta: forma "lista" (4 ações) e as 3 de envio com o MESMO `alvoId` (o negócio).
 * Antes, `item:<alvoId>` resolvia sempre a primeira ação com aquele alvo e "1", "2" e "3" mandavam o contrato.
 */

const AGORA = Date.parse("2026-12-15T15:00:00-03:00");
const FONE = "5511987654321";
const usuario = { orgId: "org1", orgName: "Newcore", kind: "user" as const, userId: "u1", userName: "Marcia" };

const AVISO_CM: Aviso = {
  v: 1,
  evento: "contrato_pronto",
  nivel: "B",
  emoji: "📄",
  titulo: "Contrato pronto",
  negocio: "Venda da Rua A",
  frase: "O contrato está pronto.",
  itens: [],
  itensExtras: 0,
  link: { rotulo: "Abrir negócio", url: "https://staging.imobpro.ia.br/deals/d1" },
  acoes: [
    { id: "abrir", alvoId: "d1" },
    { id: "enviar_contrato", alvoId: "d1" },
    { id: "enviar_pasta", alvoId: "d1" },
    { id: "enviar_certidoes", alvoId: "d1" },
  ],
  forma: "lista",
};

const linha: LinhaDoAviso = {
  id: "row1", org_id: "org1", phone: FONE, audience: "platform_user", status: "sent", deal_id: "d1",
  sent_at: new Date(AGORA - 60 * 60_000), aviso: AVISO_CM, recipient_name: "Marcia", title: "t", body: "b",
  link_url: AVISO_CM.link!.url, org_name: "Newcore", kind: "contrato_pronto", params: null,
};

const banco: DadosDoAviso = {
  carregar: vi.fn(async () => linha),
  reivindicar: vi.fn(async () => true),
  liberar: vi.fn(async () => undefined),
};
const numeros: DadosDoNumero = {
  ultimoEnviado: vi.fn(async () => ({ id: "row1", audience: "platform_user", sent_at: linha.sent_at as Date, aviso: AVISO_CM })),
  houveRespostaDepois: vi.fn(async () => false),
};

const envio = vi.mocked(executarEnvioDoAviso);

async function responder(digito: string) {
  const payload = await payloadDoNumero(FONE, digito, new Date(AGORA), numeros);
  expect(payload).not.toBeNull();
  const inbound = {
    messageId: "wamid.N1", fromPhone: FONE, groupId: null, kind: "text", text: digito, mediaUrl: null, mimeType: null,
    timestampMs: AGORA, senderName: null, replyToMessageId: null, buttonPayload: payload,
  } as InboundMessage;
  await rotearBotaoDeAviso({
    payload: payload!,
    inbound,
    identity: usuario,
    ctx: { texto: digito, messageId: "wamid.N1", policy: ["document.send", "document.list"], agora: AGORA, orgName: "Newcore" } as never,
    ler: vi.fn(),
    deps: { executar: vi.fn(), enfileirar: vi.fn(), reagir: vi.fn(), rotearAtividade: vi.fn(), consultar: vi.fn(), dados: banco } as never,
  });
  return payload!;
}

beforeEach(() => {
  vi.clearAllMocks();
  envio.mockResolvedValue({ reply: "ok", fluxo: null, evento: "aviso_botao_envio_ok" });
  // O envio pelo aviso exige a feature `queries` da org.
  vi.stubEnv("MAX_ROLLOUT_ORGS", JSON.stringify({ org1: ["queries"] }));
  vi.stubEnv("MAX_EXTENDED_QUERIES", "true");
});
afterEach(() => vi.unstubAllEnvs());

describe("contrato pronto: número -> payload -> roteador (forma do CM)", () => {
  it("o texto numera só as 3 ações de envio (o link 'abrir' não entra)", () => {
    expect(acoesNumeradas(AVISO_CM).map((a) => a.id)).toEqual(["enviar_contrato", "enviar_pasta", "enviar_certidoes"]);
  });

  it.each([
    ["1", "enviar_contrato"],
    ["2", "enviar_pasta"],
    ["3", "enviar_certidoes"],
  ])('"%s" chega ao envio de %s (e não ao contrato por engano)', async (digito, acao) => {
    const payload = await responder(digito);
    expect(payload).toBe(`av:row1:${acao}`);
    expect(envio).toHaveBeenCalledTimes(1);
    expect(envio).toHaveBeenCalledWith(expect.objectContaining({ acao, negocioId: "d1" }));
  });
});
