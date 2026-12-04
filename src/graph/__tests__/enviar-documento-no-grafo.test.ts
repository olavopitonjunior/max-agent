import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * `enviar_documento` DENTRO do grafo (PR3 do envio de documentos).
 *
 * O que só existe atravessando o laço `answer -> tools -> answer -> compose`:
 *  - o link assinado chega INTEIRO à pessoa. Um link real é longo (token HMAC com o payload
 *    `{oid,uid,did,t,aid,v,exp}`), e o `compose` corta a resposta em 500 caracteres e julga cada linha: por
 *    isso o texto do envio sai como `reply` pronto, sem `compose`, e sem chamar o modelo de novo;
 *  - o histórico guarda o texto SEM o link (credencial de 10 minutos não fica no contexto do turno seguinte);
 *  - a regra de prompt "depois de enviar, diga o nome e a versão" só existe com a capability ligada.
 */

vi.mock("@/lib/cm", async (orig) => ({
  ...(await orig<typeof import("@/lib/cm")>()),
  fetchProfile: vi.fn(),
  searchKnowledge: vi.fn().mockResolvedValue([]),
  reportUsage: vi.fn().mockResolvedValue(undefined),
  chaveDePolitica: vi.fn().mockResolvedValue("admin"),
}));
vi.mock("@/lib/scope", async (orig) => ({
  ...(await orig<typeof import("@/lib/scope")>()),
  consultarEscopo: vi.fn(),
}));
vi.mock("@/lib/llm", () => ({ complete: vi.fn(), DEFAULT_MODEL: "openai/gpt-5.4-nano" }));

const { buildGraph } = await import("../graph");
const { complete } = await import("@/lib/llm");
const { fetchProfile } = await import("@/lib/cm");
const { consultarEscopo } = await import("@/lib/scope");

const llm = vi.mocked(complete);
const profile = vi.mocked(fetchProfile);
const escopo = vi.mocked(consultarEscopo);

const gerente = { orgId: "org1", orgName: "RE/MAX Trio", kind: "user" as const, userId: "u1", userName: "Marcia" };

const inbound = (text: string) =>
  ({ fromPhone: "+5511999063228", text, messageId: `m_${Math.random()}`, orgId: "org1", receivedAt: new Date().toISOString() }) as never;

const usoDe = (n: number) => ({
  model: "x", promptTokens: n, completionTokens: n, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: n / 1000,
  generationId: null, latencyMs: 10, success: true,
});

/** Lista de negócios lida no turno anterior: o "1" da pessoa aponta `negocio-id-1`. */
const referencias = () => ({
  criadoEm: Date.now(),
  turno: "m_anterior",
  itens: [{ n: 1, tipo: "negocio" as const, id: "negocio-id-1", rotulo: "Venda da Rua A" }],
});

async function run(text: string) {
  return buildGraph().compile().invoke({
    inbound: inbound(text), identity: gerente, reply: null, halt: null, draft: null, bloqueios: [], policy: [],
    referencias: referencias(),
  } as never);
}

/** Token com a forma do real: payload em base64url, ponto e assinatura (alfabeto com `-` e `_`). */
const TOKEN_REAL =
  Buffer.from(
    JSON.stringify({ oid: "cmnt1ldo4000111bw4yo517k0", uid: "cmq2x9k0a0001abcd1234wxyz", did: "cmr7p3m1b0002efgh5678stuv", t: "contrato", aid: "att:cmr8q4n2c0003ijkl9012opqr", v: 2, exp: 1_797_000_000, pad: "x".repeat(140) })
  ).toString("base64url") + ".k3J-9_xQmT7vB2nLw0aYpZ4cR8dFhS1uE6gXoKiN5Vs";
const LINK_REAL = `https://staging.imobpro.ia.br/api/public/max-documento/${TOKEN_REAL}`;

const itemReal = (sobrescrever: Record<string, unknown> = {}) => ({
  tipo: "contrato",
  nome: "Contrato de Compra e Venda.pdf",
  mime: "application/pdf",
  tamanho_bytes: 183_204,
  versao: 2,
  link_assinado: LINK_REAL,
  expira_em: "2026-12-04T20:10:00.000Z",
  ...sobrescrever,
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("MAX_ROLLOUT_ORGS", JSON.stringify({ org1: ["queries"] }));
  vi.stubEnv("MAX_EXTENDED_QUERIES", "true");
  profile.mockResolvedValue({ enabled: true, model: "x", maxPolicy: { byRole: { admin: ["deal.list", "document.send"] } } } as never);
});
afterEach(() => vi.unstubAllEnvs());

function modeloPedeEnvio(args: Record<string, unknown> = { numero: 1, tipo: "contrato" }) {
  llm.mockResolvedValueOnce({ text: "", toolCalls: [{ name: "enviar_documento", args }], usage: usoDe(100) } as never);
  // Se o modelo fosse chamado de novo, ele "reescreveria" o link: o teste afirma que NÃO é.
  llm.mockResolvedValue({ text: "Pronto, mandei o link: https://x.invalid/quebrado", toolCalls: [], usage: usoDe(50) } as never);
}

describe("enviar_documento no grafo", () => {
  it("o link assinado de um token real (>500 caracteres) chega INTEIRO, com o aviso de 10 minutos, sem 'Quer ver o resto?'", async () => {
    // O teto do compose é 500 caracteres: o link sozinho tem de passar dele para a prova valer.
    expect(LINK_REAL.length).toBeGreaterThan(500);
    escopo.mockResolvedValue({ items: [itemReal()], truncated: false } as never);
    modeloPedeEnvio();

    const r = await run("manda o PDF do negócio 1");

    expect(escopo).toHaveBeenCalledTimes(1);
    expect(escopo.mock.calls[0][0]).toMatchObject({ verb: "document.send", args: { negocio_id: "negocio-id-1", tipo: "contrato" } });
    expect(r.reply).toContain(LINK_REAL);
    expect(r.reply).toMatch(/vale por 10 minutos/);
    expect(r.reply).toMatch(/vers[aã]o 2/);
    expect(r.reply).not.toMatch(/Quer ver o resto/);
    // O modelo foi chamado UMA vez (a que pediu a tool): o texto do envio é do sistema.
    expect(llm).toHaveBeenCalledTimes(1);
    // Sem transporte de anexo (Task 4), nada a anexar: o arquivo foi como link.
    expect(r.anexos ?? []).toEqual([]);
  });

  it("o histórico guarda o envio SEM o link (a credencial de 10 minutos não fica no contexto)", async () => {
    escopo.mockResolvedValue({ items: [itemReal()], truncated: false } as never);
    modeloPedeEnvio();

    const r = await run("manda o PDF do negócio 1");

    const historico = (r.messages as { role: string; content: string }[]).map((m) => m.content).join("\n");
    expect(historico).not.toContain(TOKEN_REAL);
    expect(historico).toContain("[link enviado]");
  });

  it("sem versão aprovada: a frase em português, sem link e sem pedir para tentar de novo", async () => {
    escopo.mockResolvedValue({ items: [], truncated: false, motivo: "sem_versao" } as never);
    modeloPedeEnvio();

    const r = await run("manda o PDF do negócio 1");

    expect(r.reply).toBe("Esse negócio ainda não tem uma versão aprovada do contrato para enviar.");
    expect(llm).toHaveBeenCalledTimes(1);
  });

  it("falha do servidor NÃO vira texto do sistema: o modelo é chamado de novo e diz que não conseguiu", async () => {
    escopo.mockResolvedValue(null);
    llm.mockResolvedValueOnce({ text: "", toolCalls: [{ name: "enviar_documento", args: { numero: 1, tipo: "contrato" } }], usage: usoDe(100) } as never);
    llm.mockResolvedValueOnce({ text: "Não consegui consultar agora.", toolCalls: [], usage: usoDe(50) } as never);

    const r = await run("manda o PDF do negócio 1");

    expect(llm).toHaveBeenCalledTimes(2);
    expect(r.reply).toContain("Não consegui consultar agora.");
  });

  it("o anexo de um turn não vaza para o seguinte: `anexos` zera no reset do turno", async () => {
    const { RESET_DO_TURN } = await import("../graph");
    expect(RESET_DO_TURN).toHaveProperty("anexos", []);
  });
});

describe("regra de prompt do envio: só com a capability ligada", () => {
  it("capability ligada: a regra 'depois de enviar, diga o nome e a versão' está no prompt", async () => {
    llm.mockResolvedValue({ text: "Oi.", toolCalls: [], usage: usoDe(10) } as never);
    await run("manda o PDF do negócio 1");
    const system = llm.mock.calls[0][0].system as string;
    expect(system).toMatch(/Envio de documento:/);
    expect(system).toMatch(/diga o nome e a vers[aã]o enviados/);
  });

  it("capability desligada: o prompt NÃO traz a regra", async () => {
    profile.mockResolvedValue({ enabled: true, model: "x", maxPolicy: { byRole: { admin: ["deal.list"] } } } as never);
    llm.mockResolvedValue({ text: "Oi.", toolCalls: [], usage: usoDe(10) } as never);
    await run("manda o PDF do negócio 1");
    const system = llm.mock.calls[0][0].system as string;
    expect(system).not.toMatch(/Envio de documento:/);
    expect(system).not.toMatch(/enviar_documento/);
  });
});
