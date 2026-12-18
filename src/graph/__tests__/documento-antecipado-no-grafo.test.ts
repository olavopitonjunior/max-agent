import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * Pedido de documento: o negócio achado SEM esperar o modelo (latência do turno, prod 17/12).
 *
 *  - Item 2: o texto traz o código ("Manda o contrato 21673"); a busca roda em paralelo com o `retrieve`, pelo mesmo
 *    despachante do nó `tools`, e o 1º `answer` já vê o negócio como `n=1`.
 *  - Item 3: o texto não traz código nem nome ("Manda as certidões tbm") e o mapa da conversa tem UM negócio: ele é
 *    injetado sem chamar o CM.
 * Fora disso (0 ou vários resultados, vários negócios no mapa, nome de outro negócio, "item 2") nada muda.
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
const { fetchProfile, searchKnowledge } = await import("@/lib/cm");
const { consultarEscopo } = await import("@/lib/scope");

const llm = vi.mocked(complete);
const profile = vi.mocked(fetchProfile);
const escopo = vi.mocked(consultarEscopo);

const gerente = { orgId: "org1", orgName: "RE/MAX Trio", kind: "user" as const, userId: "u1", userName: "Marcia" };
const corretor = { orgId: "org1", orgName: "RE/MAX Trio", kind: "broker" as const, brokerId: "b1", brokerName: "Joao" };

const inbound = (text: string) =>
  ({ fromPhone: "+5511999063228", text, messageId: `m_${Math.random()}`, orgId: "org1", receivedAt: new Date().toISOString() }) as never;

const uso = { model: "x", promptTokens: 1, completionTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0.001, generationId: null, latencyMs: 10, success: true };

/** Token com a forma do real (payload em base64url, ponto e assinatura): o despachante recusa link fora das formas do CM. */
const TOKEN =
  Buffer.from(JSON.stringify({ oid: "cmnt1ldo4000111bw4yo517k0", uid: "cmq2x9k0a0001abcd1234wxyz", did: "cmr7p3m1b0002efgh5678stuv", t: "contrato", aid: "att:cmr8q4n2c0003ijkl9012opqr", v: 2, exp: 1_797_000_000 })).toString("base64url") +
  ".k3J-9_xQmT7vB2nLw0aYpZ4cR8dFhS1uE6gXoKiN5Vs";
const LINK = `https://staging.imobpro.ia.br/api/public/max-documento?t=${TOKEN}`;
const TITULO = "Cód 21673 - Venda Rua das Flores";

const negocioDoCM = { id: "negocio-id-1", titulo: TITULO, etapa: "Documentação" };

const mapaCom = (...rotulos: string[]) => ({
  criadoEm: Date.now(),
  turno: "m_anterior",
  itens: rotulos.map((rotulo, i) => ({ n: i + 1, tipo: "negocio" as const, id: `negocio-id-${i + 1}`, rotulo })),
});

async function run(text: string, extra: Record<string, unknown> = {}, identity: unknown = gerente) {
  return buildGraph().compile().invoke({
    inbound: inbound(text), identity, reply: null, halt: null, draft: null, bloqueios: [], policy: [], ...extra,
  } as never);
}

const verbos = () => escopo.mock.calls.map(([p]) => (p as { verb: string }).verb);
const prompts = () => llm.mock.calls.map(([p]) => p.system as string);

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("MAX_ROLLOUT_ORGS", JSON.stringify({ org1: ["queries"] }));
  vi.stubEnv("MAX_EXTENDED_QUERIES", "true");
  vi.stubEnv("AGENT_TRANSPORT", "log");
  profile.mockResolvedValue({ enabled: true, model: "x", maxPolicy: { byRole: { admin: ["deal.list", "document.send"] } } } as never);
  vi.mocked(searchKnowledge).mockResolvedValue([]);
  escopo.mockImplementation((async (p: { verb: string }) =>
    p.verb === "document.send"
      ? { items: [{ tipo: "contrato", nome: "Contrato de Compra e Venda.pdf", mime: "application/pdf", tamanho_bytes: 1, versao: 2, link_assinado: LINK, expira_em: "2026-12-04T20:10:00.000Z" }], truncated: false }
      : { items: [negocioDoCM], truncated: false }) as never);
});
afterEach(() => vi.unstubAllEnvs());

function modeloEnviaDireto(tipo = "contrato", numero = 1) {
  llm.mockResolvedValueOnce({ text: "", toolCalls: [{ name: "enviar_documento", args: { numero, tipo } }], usage: uso } as never);
  llm.mockResolvedValue({ text: "texto do modelo que não deve sair", toolCalls: [], usage: uso } as never);
}

describe("item 2: código do negócio no texto", () => {
  it("busca o código ANTES do 1º answer; o modelo já vê o negócio e envia direto, sem 3ª volta de modelo", async () => {
    modeloEnviaDireto();
    const r = await run("Manda o contrato 21673");

    // listar_negocios com busca=código ANTES do envio, pelo mesmo escopo que o nó `tools` usa.
    expect(verbos()).toEqual(["deal.list", "document.send"]);
    expect(escopo.mock.calls[0]![0]).toMatchObject({ verb: "deal.list", args: expect.objectContaining({ busca: "21673" }) });
    expect(escopo.mock.calls[1]![0]).toMatchObject({ verb: "document.send", args: { negocio_id: "negocio-id-1", tipo: "contrato" } });
    // O 1º answer já traz o resultado da busca (n=1 + título), como se o modelo tivesse chamado.
    expect(prompts()[0]).toContain(TITULO);
    expect(prompts()[0]).toMatch(/"n":\s*1|\bn\b.{0,6}1/);
    // Uma só chamada de modelo (a que pediu a tool): a resposta é o texto do sistema.
    expect(llm).toHaveBeenCalledTimes(1);
    expect(r.reply).toContain(LINK);
    // Mesma trilha de uma chamada do modelo.
    expect(r.toolLog.map((t: { name: string; outcome: string }) => [t.name, t.outcome])).toEqual([["listar_negocios", "ok"], ["enviar_documento", "ok"]]);
    expect(r.toolLog[0].args).toEqual({ busca: "21673" });
    // O mapa traz o negócio achado como n=1.
    expect(r.referencias?.itens).toEqual([expect.objectContaining({ n: 1, tipo: "negocio", id: "negocio-id-1", rotulo: TITULO })]);
  });

  it("o modelo que chama listar_negocios mesmo assim não quebra nada (segue o fluxo)", async () => {
    llm.mockResolvedValueOnce({ text: "", toolCalls: [{ name: "listar_negocios", args: { busca: "21673" } }], usage: uso } as never);
    llm.mockResolvedValue({ text: "ok", toolCalls: [], usage: uso } as never);
    const r = await run("Manda o contrato 21673");
    expect(r.reply).toBeTruthy();
  });

  it("'item 2' / 'negócio 2' é número do mapa: nenhuma busca antecipada", async () => {
    llm.mockResolvedValue({ text: "Oi.", toolCalls: [], usage: uso } as never);
    await run("Manda o contrato do item 2");
    await run("Manda o contrato do negócio 2");
    expect(verbos()).toEqual([]);
    expect(prompts()[0]).not.toContain(TITULO);
  });

  it("código sem pedido de arquivo: nenhuma busca antecipada", async () => {
    llm.mockResolvedValue({ text: "Oi.", toolCalls: [], usage: uso } as never);
    await run("Como está o negócio 21673?");
    expect(verbos()).toEqual([]);
  });

  it("vários negócios de volta: descarta; o modelo busca e vê o que sempre viu", async () => {
    escopo.mockImplementation((async () => ({ items: [negocioDoCM, { id: "negocio-id-2", titulo: "Cód 21673 - Outro" }], truncated: false })) as never);
    llm.mockResolvedValue({ text: "Qual deles?", toolCalls: [], usage: uso } as never);
    const r = await run("Manda o contrato 21673");
    expect(verbos()).toEqual(["deal.list"]);
    expect(prompts()[0]).not.toContain(TITULO);
    expect(r.toolLog ?? []).toEqual([]);
    expect(r.referencias ?? null).toBeNull();
  });

  it("zero negócios de volta: descarta", async () => {
    escopo.mockImplementation((async () => ({ items: [], truncated: false })) as never);
    llm.mockResolvedValue({ text: "Não achei.", toolCalls: [], usage: uso } as never);
    const r = await run("Manda o contrato 21673");
    expect(prompts()[0]).not.toContain("Nenhum");
    expect(r.toolLog ?? []).toEqual([]);
  });

  it("a busca falha: o turno segue normal (o modelo vê o prompt de antes)", async () => {
    escopo.mockRejectedValue(new Error("cm fora"));
    llm.mockResolvedValue({ text: "Não consegui agora.", toolCalls: [], usage: uso } as never);
    const r = await run("Manda o contrato 21673");
    expect(r.reply).toBe("Não consegui agora.");
    expect(r.toolLog ?? []).toEqual([]);
  });

  it("sem document.send na política: nenhuma busca antecipada", async () => {
    profile.mockResolvedValue({ enabled: true, model: "x", maxPolicy: { byRole: { admin: ["deal.list"] } } } as never);
    llm.mockResolvedValue({ text: "Oi.", toolCalls: [], usage: uso } as never);
    await run("Manda o contrato 21673");
    expect(verbos()).toEqual([]);
  });

  it("corretor (não é usuário da plataforma): nenhuma busca antecipada", async () => {
    llm.mockResolvedValue({ text: "Oi.", toolCalls: [], usage: uso } as never);
    await run("Manda o contrato 21673", {}, corretor);
    expect(verbos()).toEqual([]);
  });

  it("com indício de etapa no texto, a busca é do modelo (o nó tools consulta as etapas antes)", async () => {
    llm.mockResolvedValue({ text: "Oi.", toolCalls: [], usage: uso } as never);
    await run("Manda o contrato 21673 na etapa documentação");
    expect(verbos()).toEqual([]);
  });
});

describe("item 3: um negócio no mapa da conversa", () => {
  it("'Manda as certidões tbm' com UM negócio no mapa: sem listar_negocios e sem chamada ao CM para achá-lo", async () => {
    escopo.mockImplementation((async () => ({ items: [{ tipo: "certidoes_zip", nome: "Certidões.zip", mime: "application/zip", tamanho_bytes: 1, versao: null, link_assinado: LINK, expira_em: "2026-12-04T20:10:00.000Z" }], truncated: false })) as never);
    modeloEnviaDireto("certidoes_zip", 1);
    const r = await run("Manda as certidões tbm", { referencias: mapaCom(TITULO) });

    expect(verbos()).toEqual(["document.send"]);
    expect(escopo.mock.calls[0]![0]).toMatchObject({ verb: "document.send", args: { negocio_id: "negocio-id-1", tipo: "certidoes_zip" } });
    // O 1º answer vê o negócio como n=1 (formato do `numerarLista`: n + título, sem id).
    expect(prompts()[0]).toContain(TITULO);
    expect(prompts()[0]).not.toContain("negocio-id-1");
    expect(llm).toHaveBeenCalledTimes(1);
    expect(r.reply).toContain(LINK);
    expect(r.toolLog.map((t: { name: string }) => t.name)).toEqual(["listar_negocios", "enviar_documento"]);
  });

  it("o negócio do mapa mantém o n que o mapa tem (não presume 1)", async () => {
    const mapa = mapaCom(TITULO);
    mapa.itens[0]!.n = 3;
    modeloEnviaDireto("contrato", 3);
    const r = await run("manda o contrato", { referencias: mapa });
    expect(prompts()[0]).toMatch(/"n":\s*3/);
    expect(escopo.mock.calls[0]![0]).toMatchObject({ verb: "document.send", args: { negocio_id: "negocio-id-1" } });
    expect(r.reply).toContain(LINK);
  });

  it("mapa com 2 negócios: nada é injetado", async () => {
    llm.mockResolvedValue({ text: "De qual negócio?", toolCalls: [], usage: uso } as never);
    const r = await run("Manda as certidões tbm", { referencias: mapaCom(TITULO, "Cód 21700 - Locação Rua B") });
    expect(verbos()).toEqual([]);
    expect(prompts()[0]).not.toContain(TITULO);
    expect(r.toolLog ?? []).toEqual([]);
  });

  it("nome de OUTRO negócio no texto: nada é injetado", async () => {
    llm.mockResolvedValue({ text: "Vou buscar.", toolCalls: [], usage: uso } as never);
    await run("manda as certidões do negócio Pedro Silva", { referencias: mapaCom(TITULO) });
    await run("manda o contrato do Pedro", { referencias: mapaCom(TITULO) });
    for (const p of prompts()) expect(p).not.toContain(TITULO);
  });

  it("código de outro negócio no texto: o mapa não é reaproveitado (vale a busca do item 2)", async () => {
    escopo.mockImplementation((async (p: { verb: string }) =>
      p.verb === "document.send"
        ? { items: [{ tipo: "contrato", nome: "C.pdf", mime: "application/pdf", tamanho_bytes: 1, versao: 1, link_assinado: LINK, expira_em: "2026-12-04T20:10:00.000Z" }], truncated: false }
        : { items: [{ id: "negocio-id-9", titulo: "Cód 21700 - Locação Rua B" }], truncated: false }) as never);
    modeloEnviaDireto();
    await run("Manda o contrato 21700", { referencias: mapaCom(TITULO) });
    expect(verbos()).toEqual(["deal.list", "document.send"]);
    expect(prompts()[0]).toContain("Cód 21700 - Locação Rua B");
    expect(prompts()[0]).not.toContain(TITULO);
  });

  it("mapa vencido pelo TTL: nada é injetado", async () => {
    llm.mockResolvedValue({ text: "Qual negócio?", toolCalls: [], usage: uso } as never);
    await run("Manda as certidões tbm", { referencias: { ...mapaCom(TITULO), criadoEm: Date.now() - 31 * 60_000 } });
    expect(prompts()[0]).not.toContain(TITULO);
  });

  it("o envio que falha não perde o texto: o modelo compõe com o negócio e a recusa", async () => {
    escopo.mockImplementation((async () => ({ items: [], truncated: false })) as never);
    modeloEnviaDireto();
    const r = await run("manda o contrato", { referencias: mapaCom(TITULO) });
    // Sem texto de envio do sistema, a resposta é a do modelo (2ª chamada).
    expect(llm.mock.calls.length).toBeGreaterThanOrEqual(1);
    expect(r.reply).toBeTruthy();
  });
});
