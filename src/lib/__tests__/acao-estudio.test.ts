import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { executarAcao, timeoutDoVerbo, VERBOS_DE_ACAO, type VerboDeAcao } from "../acao";
import { catalog, isWriteVerb } from "../runtime/catalog";

/** Verbos do estúdio pelo WhatsApp (PR-C): registro, chave de idempotência, kill switches e timeouts. */

vi.mock("../orgs", () => ({ orgById: async () => ({ apiToken: "test-token" }) }));
beforeEach(() => {
  vi.stubEnv("MAX_ROLLOUT_ORGS", JSON.stringify({ org1: ["marketing"] }));
  vi.stubEnv("MAX_MARKETING", "true");
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

const CLIQUE = ["wamid", "CLIQUE1"].join(".");
const chamar = (verb: VerboDeAcao, args: Record<string, unknown> = { draftId: "d1" }, clique = CLIQUE) =>
  executarAcao({ orgId: "org1", rawPhone: "5511999999999", subject: { kind: "user", userId: "u1" }, verb, args, idempotencyKey: clique });
const servidor = (status = 200, body: Record<string, unknown> = { ok: true }) => {
  const fetch = vi.fn(async () => new Response(JSON.stringify(body), { status }));
  vi.stubGlobal("fetch", fetch);
  return fetch;
};

describe("verbos do estúdio", () => {
  it("os quatro estão registrados; só proposals é leitura", () => {
    for (const v of ["marketing.draft_proposals", "marketing.draft_apply", "marketing.draft_adjust", "marketing.draft_render"]) {
      expect(VERBOS_DE_ACAO).toContain(v);
    }
    expect(isWriteVerb("marketing.draft_proposals")).toBe(false);
    expect(isWriteVerb("marketing.draft_apply")).toBe(true);
    expect(isWriteVerb("marketing.draft_adjust")).toBe(true);
    expect(isWriteVerb("marketing.draft_render")).toBe(true);
  });

  it("render: a chave do clique vai ao servidor no cabeçalho; uma chamada só", async () => {
    const fetch = servidor(200, { outcome: "ready" });
    expect(await chamar("marketing.draft_render")).toEqual({ status: 200, body: { outcome: "ready" } });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect((fetch.mock.calls[0] as unknown as [unknown, RequestInit])[1].headers).toHaveProperty("x-idempotency-key", CLIQUE);
  });

  it("MAX_PAID_KILL=true: render (cobra cota) não chama o servidor; apply e adjust seguem", async () => {
    vi.stubEnv("MAX_PAID_KILL", "true");
    const fetch = servidor();
    expect(await chamar("marketing.draft_render")).toEqual({ status: 503, body: { error: "writes_disabled" } });
    expect(fetch).not.toHaveBeenCalled();
    await chamar("marketing.draft_apply", { token: "t" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("MAX_PAID_KILL=true: proposals (usa modelo de IA no backend) também não chama o servidor", async () => {
    vi.stubEnv("MAX_PAID_KILL", "true");
    const fetch = servidor();
    expect(await chamar("marketing.draft_proposals", { propertyId: "p1" })).toEqual({ status: 503, body: { error: "paid_disabled" } });
    expect(fetch).not.toHaveBeenCalled();
    vi.stubEnv("MAX_PAID_KILL", "");
    await chamar("marketing.draft_proposals", { propertyId: "p1" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("MAX_WRITES_KILL=true: apply, adjust e render ficam retidos; proposals (leitura) não", async () => {
    vi.stubEnv("MAX_WRITES_KILL", "true");
    const fetch = servidor();
    for (const v of ["marketing.draft_apply", "marketing.draft_adjust", "marketing.draft_render"] as const) {
      expect(await chamar(v)).toEqual({ status: 503, body: { error: "writes_disabled" } });
    }
    expect(fetch).not.toHaveBeenCalled();
    await chamar("marketing.draft_proposals", { draftId: "d1", instruction: "x" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("4xx do servidor chega ao chamador (429 do limite de IA); 5xx vira null", async () => {
    servidor(429, { error: "marketing_limite_edicao_ia" });
    expect(await chamar("marketing.draft_adjust")).toEqual({ status: 429, body: { error: "marketing_limite_edicao_ia" } });
    servidor(503, { error: "edicao_ia_indisponivel" });
    expect(await chamar("marketing.draft_adjust")).toBeNull();
  });

  it("timeouts próprios: mais que os 8 s comuns, o render o maior", () => {
    expect(timeoutDoVerbo("marketing.draft_render")).toBeGreaterThan(timeoutDoVerbo("marketing.draft_proposals"));
    expect(timeoutDoVerbo("marketing.draft_proposals")).toBeGreaterThan(8_000);
    expect(timeoutDoVerbo("marketing.draft_adjust")).toBeGreaterThan(8_000);
    expect(timeoutDoVerbo("marketing.draft_apply")).toBeGreaterThan(8_000);
    expect(timeoutDoVerbo("marketing.draft_get")).toBe(8_000);
  });
});

describe("marketing.testimonial_list (peça de depoimento)", () => {
  it("está registrado e é LEITURA: sem chave de idempotência, sem retenção por MAX_WRITES_KILL", async () => {
    expect(VERBOS_DE_ACAO).toContain("marketing.testimonial_list");
    expect(isWriteVerb("marketing.testimonial_list")).toBe(false);
    vi.stubEnv("MAX_WRITES_KILL", "true");
    const fetch = servidor(200, { items: [] });
    expect(await chamar("marketing.testimonial_list", {}, "")).toEqual({ status: 200, body: { items: [] } });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect((fetch.mock.calls[0] as unknown as [unknown, RequestInit])[1].headers).not.toHaveProperty("x-idempotency-key");
  });

  it("nasce DESLIGADO: sem MAX_MARKETING ou fora do rollout, o servidor nem é chamado", async () => {
    const fetch = servidor(200, { items: [] });
    const negado = { status: 403, body: { error: "capability_disabled" } };
    vi.stubEnv("MAX_MARKETING", "false");
    expect(await chamar("marketing.testimonial_list", {}, "")).toEqual(negado);
    vi.stubEnv("MAX_MARKETING", "true");
    vi.stubEnv("MAX_ROLLOUT_ORGS", JSON.stringify({ outra: ["marketing"] }));
    expect(await chamar("marketing.testimonial_list", {}, "")).toEqual(negado);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("MAX_PAID_KILL não o segura (listar não usa IA nem cobra cota)", async () => {
    vi.stubEnv("MAX_PAID_KILL", "true");
    const fetch = servidor(200, { items: [] });
    await chamar("marketing.testimonial_list", {}, "");
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("catálogo: leitura com capability marketing.read, sob a flag MAX_MARKETING e desligado sem o rollout da org", () => {
    const tool = (org: string) => catalog(org).tools.find((t) => t.id === "marketing.testimonial_list");
    expect(tool("org1")).toMatchObject({ effect: "read", permission: "marketing.read", flag: "MAX_MARKETING", enabled: true, confirmation: false });
    expect(tool("outra-org")).toMatchObject({ enabled: false, status: "disabled" });
    vi.stubEnv("MAX_MARKETING", "false");
    expect(tool("org1")?.enabled).toBe(false);
  });
});
