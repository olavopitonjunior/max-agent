import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { VETOR_DOCUMENT_LIST_USER } from "./documentos-vectors";
import { VETOR_DOCUMENT_SEND_USER, ORIGEM_DO_VETOR } from "./documentos-envio-vectors";

/**
 * Rodada 2 do aceite em staging (04/12/2026): "manda a matrícula" (UM anexo) nunca fechava. O anexo é o único
 * tipo de `enviar_documento` que precisa de DUAS leituras em sequência: `listar_documentos` (dá o número do
 * arquivo) e depois `enviar_documento {tipo:"anexo", documento_numero}`. A volta seguinte à lista só reoferecia
 * leituras quando a lista de NEGÓCIOS era deste turno e só na volta 1: com a lista do turno anterior (o caso
 * normal) ou com a busca por nome (lista na volta 0, documentos na 1), a volta do `enviar_documento` chegava SEM
 * a ferramenta e o modelo respondia "vou te enviar" sem enviar nada.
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

const uso = {
  model: "x", promptTokens: 10, completionTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0.001,
  generationId: null, latencyMs: 10, success: true,
};

/** Lista de negócios lida num turno ANTERIOR: o "1" da pessoa aponta `negocio-id-1`. */
const referenciasDoTurnoAnterior = () => ({
  criadoEm: Date.now(),
  turno: "m_anterior",
  itens: [{ n: 1, tipo: "negocio" as const, id: "negocio-id-1", rotulo: "Venda da Rua A" }],
});

async function run(text: string, comLista: boolean) {
  return buildGraph().compile().invoke({
    inbound: inbound(text), identity: gerente, reply: null, halt: null, draft: null, bloqueios: [], policy: [],
    ...(comLista ? { referencias: referenciasDoTurnoAnterior() } : {}),
  } as never);
}

/**
 * O modelo roteirizado da volta `volta`: lê o código `[envio: arq-xxxx]` da linha do RG no que recebeu e o passa em
 * `documento_ref` (contrato da rodada 3; antes era `documento_numero` com o número do mapa).
 */
const envioPeloCodigo = (volta: number) => async () => {
  const lido = JSON.stringify(llm.mock.calls[volta]?.[0] ?? {});
  const ref = lido.match(/RG do vendedor\.pdf \[envio: (arq-[a-z]{4})\]/)?.[1] ?? null;
  return { text: "", toolCalls: [{ name: "enviar_documento", args: { numero: 1, tipo: "anexo", documento_ref: ref } }], usage: uso };
};

const nomesDasTools = (chamada: number) =>
  ((llm.mock.calls[chamada]?.[0].tools ?? []) as { name: string }[]).map((t) => t.name);
const verbos = () => escopo.mock.calls.map((c) => (c[0] as { verb: string }).verb);

beforeEach(() => {
  vi.clearAllMocks();
  llm.mockReset();
  escopo.mockReset();
  vi.stubEnv("MAX_ROLLOUT_ORGS", JSON.stringify({ org1: ["queries"] }));
  vi.stubEnv("MAX_EXTENDED_QUERIES", "true");
  vi.stubEnv("AGENT_TRANSPORT", "log");
  vi.stubEnv("CONTRACTMAKER_API_URL", ORIGEM_DO_VETOR);
  profile.mockResolvedValue({
    enabled: true, model: "x",
    maxPolicy: { byRole: { admin: ["deal.list", "document.list", "document.send"] } },
  } as never);
  escopo.mockImplementation((async (p: { verb: string }) => {
    if (p.verb === "deal.list") return { items: [{ id: "negocio-id-1", titulo: "Venda da Rua A", etapa: "Documentação" }], truncated: false };
    if (p.verb === "document.list") return JSON.parse(VETOR_DOCUMENT_LIST_USER);
    if (p.verb === "document.send") return { items: [{ ...JSON.parse(VETOR_DOCUMENT_SEND_USER).items[0], tipo: "anexo", nome: "RG do vendedor.pdf", versao: null }], truncated: false };
    return { items: [], truncated: false };
  }) as never);
});
afterEach(() => vi.unstubAllEnvs());

describe("enviar_documento tipo anexo: a volta seguinte à lista de documentos TEM a ferramenta de envio", () => {
  it("lista de negócios do turno anterior: listar_documentos na volta 0, enviar_documento na volta 1", async () => {
    llm
      .mockResolvedValueOnce({ text: "", toolCalls: [{ name: "listar_documentos", args: { numero: 1 } }], usage: uso } as never)
      // O vetor tem UM anexo (att-1): o modelo copia o código da linha dele.
      .mockImplementationOnce(envioPeloCodigo(1) as never)
      .mockResolvedValue({ text: "Mandei.", toolCalls: [], usage: uso } as never);

    const r = await run("manda o documento do RG do item 1", true);

    expect(nomesDasTools(0)).toContain("enviar_documento");
    expect(nomesDasTools(1)).toContain("enviar_documento");
    expect(verbos()).toEqual(["document.list", "document.send"]);
    expect(escopo.mock.calls[1][0]).toMatchObject({ verb: "document.send", args: { negocio_id: "negocio-id-1", tipo: "anexo", documento_id: "att-1" } });
    expect(r.reply).toMatch(/RG do vendedor/);
  });

  it("busca por nome (lista na volta 0, documentos na 1): enviar_documento chega à volta 2", async () => {
    llm
      .mockResolvedValueOnce({ text: "", toolCalls: [{ name: "listar_negocios", args: { busca: "Rua A" } }], usage: uso } as never)
      .mockResolvedValueOnce({ text: "", toolCalls: [{ name: "listar_documentos", args: { numero: 1 } }], usage: uso } as never)
      // Negócio 1; o modelo copia o código da linha do anexo.
      .mockImplementationOnce(envioPeloCodigo(2) as never)
      .mockResolvedValue({ text: "Mandei.", toolCalls: [], usage: uso } as never);

    await run("manda o documento do RG do negócio Rua A", false);

    expect(nomesDasTools(2)).toContain("enviar_documento");
    expect(verbos()).toEqual(["deal.list", "document.list", "document.send"]);
    expect(escopo.mock.calls[2][0]).toMatchObject({ verb: "document.send", args: { negocio_id: "negocio-id-1", tipo: "anexo", documento_id: "att-1" } });
  });

  it("depois do envio nada é oferecido (a volta que compõe a resposta não manda de novo)", async () => {
    llm
      .mockResolvedValueOnce({ text: "", toolCalls: [{ name: "listar_documentos", args: { numero: 1 } }], usage: uso } as never)
      .mockImplementationOnce(envioPeloCodigo(1) as never)
      .mockResolvedValue({ text: "Mandei.", toolCalls: [], usage: uso } as never);

    await run("manda o documento do RG do item 1", true);

    for (let i = 2; i < llm.mock.calls.length; i++) expect(nomesDasTools(i)).not.toContain("enviar_documento");
  });

  it("na última volta (teto de voltas) enviar_documento NÃO é oferecido, porque a chamada não rodaria", async () => {
    llm
      .mockResolvedValueOnce({ text: "", toolCalls: [{ name: "listar_negocios", args: { busca: "Rua A" } }], usage: uso } as never)
      .mockResolvedValueOnce({ text: "", toolCalls: [{ name: "listar_documentos", args: { numero: 1 } }], usage: uso } as never)
      // Volta 2 ainda tem a ferramenta; o modelo gasta a volta com outra chamada e chega à volta 3 (a do teto).
      .mockResolvedValueOnce({ text: "", toolCalls: [{ name: "listar_negocios", args: { busca: "Rua B" } }], usage: uso } as never)
      .mockResolvedValue({ text: "Não consegui enviar.", toolCalls: [], usage: uso } as never);

    await run("manda o documento do RG do negócio Rua A", false);

    expect(nomesDasTools(2)).toContain("enviar_documento");
    expect(llm.mock.calls.length).toBe(4);
    expect(nomesDasTools(3)).not.toContain("enviar_documento");
    expect(verbos()).not.toContain("document.send");
  });

  it("sem listar documentos neste turno, a volta seguinte continua sem ferramentas", async () => {
    llm
      .mockResolvedValueOnce({ text: "", toolCalls: [{ name: "enviar_documento", args: { numero: 1, tipo: "contrato" } }], usage: uso } as never)
      .mockResolvedValue({ text: "Pronto.", toolCalls: [], usage: uso } as never);

    await run("manda o contrato do item 1", true);

    expect(nomesDasTools(1)).toEqual([]);
  });
});
