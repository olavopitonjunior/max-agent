import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * Aceite em PRODUÇÃO do envio de documentos (05/12/2026, Newton, org Newcore, dono com `document.send`): nada foi
 * enviado porque (1) um fluxo determinístico de PROPOSTA sequestrava "me manda o PDF do último contrato enviado para
 * assinatura", (2) "Quero o pdf deste contrato" não oferecia `enviar_documento`, (3) o "Si" seguinte não oferecia
 * nada e o modelo, sem a regra de prompt, escreveu a chamada como texto e prometeu o envio.
 *
 * Tudo aqui vale SÓ com `document.send` na política: sem ele o comportamento é o de antes (testes de inércia).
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
  consultarEscopo: vi.fn().mockResolvedValue({ items: [], truncated: false }),
}));
// O fluxo de envio de proposta (o que a frase NÃO deve mais acionar com `document.send`) consulta as propostas no CM.
vi.mock("@/lib/acao", async (orig) => ({
  ...(await orig<typeof import("@/lib/acao")>()),
  executarAcao: vi.fn().mockResolvedValue({ status: 500, body: {} }),
}));
vi.mock("@/lib/llm", () => ({ complete: vi.fn(), DEFAULT_MODEL: "openai/gpt-5.4-nano" }));

const F = await import("../fluxos");
const { pedeDocumento } = await import("../pedido-de-documento");
const { ferramentasDoTurno, continuaOEnvio, ehConfirmacaoCurta, perguntaDeEnvio } = await import("../tools");
const { buildSystemPrompt } = await import("../prompt");
const { buildGraph, RESET_DO_TURN } = await import("../graph");
const { MemorySaver } = await import("@langchain/langgraph");
const { complete } = await import("@/lib/llm");
const { fetchProfile } = await import("@/lib/cm");
const { executarAcao } = await import("@/lib/acao");
const acao = vi.mocked(executarAcao);
type Capability = import("../policy").Capability;

const llm = vi.mocked(complete);
const profile = vi.mocked(fetchProfile);

const FRASE_1 = "Me manda o PDF do último contrato enviado para assinatura do negócio Costa e Cancilleri (negócio 21624)";
const FRASE_2 = "Cód 21658 - Marcia Kamisaki - (Centro) Quero o pdf deste contrato";
const COM_ENVIO: Capability[] = ["deal.list", "document.list", "document.send"];
const usuario = { kind: "user" as const, orgId: "org1", userId: "u1", userName: "Olavo", orgName: "Newcore" };

beforeEach(() => {
  vi.stubEnv("MAX_ROLLOUT_ORGS", JSON.stringify({ org1: ["queries"] }));
  vi.stubEnv("MAX_EXTENDED_QUERIES", "true");
});
afterEach(() => vi.unstubAllEnvs());

// ─── R1: pedido de documento não é envio de proposta ───────────────────────

describe("R1 — pedeEnvio com document.send na política", () => {
  const COM = { envioDeDocumento: true };

  it("a frase 1 do aceite deixa de ser envio de proposta (e continua sendo sem a capability)", () => {
    expect(F.pedeEnvio(FRASE_1)).toBe(true); // o comportamento de hoje, sem opções
    expect(F.pedeEnvio(FRASE_1, { envioDeDocumento: false })).toBe(true);
    expect(F.pedeEnvio(FRASE_1, COM)).toBe(false);
  });

  it.each([
    "manda o pdf do contrato pra assinatura",
    "me envia as certidões para assinatura",
    "envia o relatório pra assinatura",
    "manda a matrícula para assinatura",
    "manda o contrato enviado para assinatura do negócio 21624",
    "manda o zip da pasta pra assinatura",
  ])("pedido do arquivo: %s", (t) => {
    expect(F.pedeEnvio(t)).toBe(true);
    expect(F.pedeEnvio(t, COM)).toBe(false);
  });

  it.each([
    "manda a proposta da Letícia pra assinatura",
    "envia a PROP-2026-0003",
    "manda o rascunho pra assinatura",
    "manda a proposta pra assinatura com o contrato em anexo",
    "manda o contrato pra assinatura",
    "manda o contrato pro comprador assinar",
    "Pode enviar para assinatura",
    "manda pra assinatura",
    "envie a propsta da Letícia",
    "segue para assinatura por favor",
  ])("continua envio de proposta, com ou sem a capability: %s", (t) => {
    expect(F.pedeEnvio(t, COM)).toBe(F.pedeEnvio(t));
    expect(F.pedeEnvio(t, COM)).toBe(true);
  });

  it("os casos já testados de pedeEnvio dão a MESMA resposta com a capability (nenhum documento neles)", () => {
    for (const t of [
      "como envio para assinatura?", "status das minhas propostas", "não envia para assinatura ainda",
      "manda uma proposta nova", "me manda o telefone dela", "envia o link do formulário",
    ]) {
      expect(F.pedeEnvio(t, COM)).toBe(F.pedeEnvio(t));
    }
  });

  it("pedeDocumento: proposta/rascunho/PROP vence; arquivo vence; só contrato/documento perde para 'pra assinatura'", () => {
    expect(pedeDocumento("manda o pdf da proposta")).toBe(false);
    expect(pedeDocumento("manda o pdf do contrato")).toBe(true);
    expect(pedeDocumento("manda o contrato pra assinatura")).toBe(false);
    expect(pedeDocumento("manda o documento para assinatura")).toBe(false);
    expect(pedeDocumento("manda o rg pra assinatura")).toBe(true);
    expect(pedeDocumento("manda pra assinatura")).toBe(false);
  });
});

// ─── R2: a oferta da tool ──────────────────────────────────────────────────

const oferta = (texto: string, policy: Capability[] = COM_ENVIO, extra: Partial<Parameters<typeof ferramentasDoTurno>[0]> = {}) =>
  ferramentasDoTurno({ policy, texto, identity: usuario, ...extra }).entradas.map((e) => e.nome);

describe("R2a — verbo de pedido + substantivo de documento oferece enviar_documento", () => {
  it.each([
    FRASE_2,
    "quero o pdf deste contrato",
    "queria o contrato do negócio 21658",
    "preciso do pdf do contrato",
    "precisava das certidões do negócio 1",
    "me dá o relatório de certidões",
    "me dê a matrícula do item 2",
    "o contrato do negócio 3, quero em pdf",
    "pode me mandar o contrato",
    "pode me enviar a pasta de certidões",
    "pode passar o zip das certidões",
    "quero a escritura do item 1",
    "preciso do comprovante do negócio 4",
  ])("oferece: %s", (frase) => {
    expect(oferta(frase)).toContain("enviar_documento");
  });

  it.each([
    "o contrato já foi assinado?",
    "qual a versão do contrato?",
    "quero saber se o contrato já foi assinado",
    "preciso confirmar o contrato do negócio 1",
    "preciso saber a versão do contrato",
    "como está o contrato do negócio 21658?",
  ])("pergunta sobre o documento NÃO oferece o envio: %s", (frase) => {
    expect(oferta(frase)).not.toContain("enviar_documento");
  });

  it("sem document.send na política, nada disso é oferecido (inércia)", () => {
    for (const frase of [FRASE_2, "quero o pdf deste contrato", "preciso do pdf do contrato", "me dá o relatório de certidões"]) {
      expect(oferta(frase, ["deal.list", "document.list"])).not.toContain("enviar_documento");
    }
  });
});

describe("R2c — enviar_documento oferecida leva listar_negocios junto", () => {
  it("a frase 2 (sem a palavra 'negócio') oferece enviar_documento E listar_negocios", () => {
    const nomes = oferta(FRASE_2);
    expect(nomes).toContain("enviar_documento");
    expect(nomes).toContain("listar_negocios");
    expect(nomes).toContain("listar_documentos");
  });

  it("sem deal.list na política a lista de negócios NÃO é inventada", () => {
    const nomes = oferta(FRASE_2, ["document.list", "document.send"]);
    expect(nomes).toContain("enviar_documento");
    expect(nomes).not.toContain("listar_negocios");
  });

  it("sem document.send a oferta é exatamente a de antes: listar_negocios não vem por causa do envio", () => {
    expect(oferta("quero o pdf deste contrato", ["deal.list", "document.list"])).not.toContain("listar_negocios");
  });

  it("listar_negocios aceita busca por nome do negócio/cliente (o código '21624' não é campo de busca)", async () => {
    const { LISTAR_NEGOCIOS } = await import("../tools");
    const props = (LISTAR_NEGOCIOS.def.parameters as { properties: Record<string, unknown> }).properties;
    expect(props).toHaveProperty("busca");
    // `filtrarPorBusca` compara só `titulo` e `cliente`: um código numérico só acha se estiver no título.
    const { filtrarPorBusca } = await import("../busca");
    expect(filtrarPorBusca([{ titulo: "Venda 21624 - Costa", cliente: "Costa e Cancilleri" }, { titulo: "Outro", cliente: "X" }], "Cancilleri")).toHaveLength(1);
    expect(filtrarPorBusca([{ titulo: "Venda Costa", cliente: "Costa e Cancilleri" }], "21624")).toHaveLength(0);
  });
});

describe("R2b — continuação curta de um envio", () => {
  it.each(["sim", "Si", "s", "pode", "pode mandar", "manda", "quero", "isso", "ok", "por favor", "Sim, pode mandar", "ok!"])(
    "confirmação curta: %s",
    (t) => expect(ehConfirmacaoCurta(t)).toBe(true)
  );
  it.each(["sim mas só a matrícula", "não", "manda o 3 por favor então", "qual contrato?", "bom dia", ""])(
    "não é confirmação curta: %s",
    (t) => expect(ehConfirmacaoCurta(t)).toBe(false)
  );

  it("perguntaDeEnvio: a última fala termina oferecendo o documento", () => {
    expect(perguntaDeEnvio("Consigo te ajudar a puxar o arquivo. Quer o PDF do contrato desse negócio 21658?")).toBe(true);
    expect(perguntaDeEnvio("Posso enviar a matrícula?")).toBe(true);
    expect(perguntaDeEnvio("O contrato foi assinado ontem. Quer que eu veja outra coisa?")).toBe(false);
    expect(perguntaDeEnvio("Quer o PDF do contrato. Tudo certo por aí")).toBe(false);
    expect(perguntaDeEnvio(null)).toBe(false);
  });

  const AGORA = 1_000_000;
  const base = { ofertadoEm: null, falaDoMax: null, agora: AGORA, ttlMs: 30 * 60_000 } as const;
  it("'Si' depois de um turno que ofereceu enviar_documento continua o envio", () => {
    expect(continuaOEnvio({ ...base, texto: "Si", ofertadoEm: AGORA - 60_000 })).toBe(true);
  });
  it("'Si' depois de uma pergunta de envio do Max (turno sem oferta registrada) continua o envio", () => {
    expect(continuaOEnvio({ ...base, texto: "Si", falaDoMax: "Quer o PDF do contrato desse negócio 21658?" })).toBe(true);
  });
  it("'Si' sem turno anterior de envio NÃO continua nada", () => {
    expect(continuaOEnvio({ ...base, texto: "Si" })).toBe(false);
    expect(continuaOEnvio({ ...base, texto: "Si", falaDoMax: "Bom dia! Como posso ajudar?" })).toBe(false);
  });
  it("oferta vencida (TTL) ou do futuro não vale; mensagem longa não é continuação", () => {
    expect(continuaOEnvio({ ...base, texto: "Si", ofertadoEm: AGORA - 31 * 60_000 })).toBe(false);
    expect(continuaOEnvio({ ...base, texto: "Si", ofertadoEm: AGORA + 5 })).toBe(false);
    expect(continuaOEnvio({ ...base, texto: "sim, e me diz o status do negócio", ofertadoEm: AGORA - 1 })).toBe(false);
  });
});

// ─── R3: o prompt ──────────────────────────────────────────────────────────

describe("R3 — prompt do envio", () => {
  const sem = { orgName: "Newcore", hits: [] } as const;

  it("sem document.send: o prompt é byte a byte o de antes (os dois novos parâmetros ausentes ou falsos)", () => {
    const antes = buildSystemPrompt({ ...sem } as never);
    expect(buildSystemPrompt({ ...sem, envioDeDocumento: false, envioSemFerramenta: false } as never)).toBe(antes);
    expect(antes).not.toMatch(/Envio de documento|enviar_documento/);
  });

  it("capability sem a tool no turno: a regra de não prometer entra, e a regra de usar a tool NÃO", () => {
    const p = buildSystemPrompt({ ...sem, envioSemFerramenta: true } as never);
    expect(p).toMatch(/Envio de documento:/);
    expect(p).toMatch(/NÃO tem a ferramenta de enviar arquivo/);
    expect(p).toMatch(/Não prometa o envio/);
    expect(p).toMatch(/qual documento de qual negócio/);
    expect(p).not.toMatch(/use enviar_documento/);
  });

  it("com a tool na oferta: o bloco de sempre, sem o texto novo", () => {
    const p = buildSystemPrompt({ ...sem, envioDeDocumento: true, envioSemFerramenta: true } as never);
    expect(p).toMatch(/use enviar_documento/);
    expect(p).not.toMatch(/NÃO tem a ferramenta de enviar arquivo/);
  });
});

// ─── R4: no grafo, atravessando turnos ─────────────────────────────────────

describe("R4 — no grafo", () => {
  const uso = { model: "x", promptTokens: 1, completionTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0, generationId: null, latencyMs: 1, success: true };
  let n = 0;

  async function turno(app: unknown, texto: string, thread: string) {
    return (app as { invoke: (s: unknown, c: unknown) => Promise<Record<string, unknown>> }).invoke(
      { ...RESET_DO_TURN, inbound: { fromPhone: "+5511999990000", text: texto, messageId: `m_${++n}`, orgId: "org1", receivedAt: new Date().toISOString() }, identity: usuario },
      { configurable: { thread_id: thread } }
    );
  }
  const politica = (...caps: string[]) =>
    profile.mockResolvedValue({ enabled: true, model: "x", maxPolicy: { byRole: { admin: caps } } } as never);
  const nomesDaChamada = (i: number) => ((llm.mock.calls[i]?.[0].tools ?? []) as { name: string }[]).map((t) => t.name);
  const COM_TUDO = ["deal.list", "document.list", "document.send", "proposal.list", "proposal.send", "proposal.create", "form.create"];

  beforeEach(() => {
    vi.clearAllMocks();
    llm.mockResolvedValue({ text: "Qual documento de qual negócio?", toolCalls: [], usage: uso } as never);
  });

  it("a frase 1, com document.send: não cai em envio_selecao, vai ao modelo com enviar_documento e listar_negocios", async () => {
    politica(...COM_TUDO);
    const r = await turno(buildGraph().compile({ checkpointer: new MemorySaver() }), FRASE_1, "t1");
    const log = (r.toolLog ?? []) as { name: string; args?: { kind?: string }; outcome: string }[];
    expect(log.some((l) => l.name === "fluxo" && l.args?.kind === "envio")).toBe(false);
    expect(log.some((l) => l.outcome.startsWith("envio_"))).toBe(false);
    expect(acao).not.toHaveBeenCalled();
    expect(llm).toHaveBeenCalled();
    const nomes = nomesDaChamada(0);
    expect(nomes).toContain("enviar_documento");
    expect(nomes).toContain("listar_negocios");
    expect(llm.mock.calls[0][0].system as string).toMatch(/use enviar_documento/);
  });

  it("a frase 1, SEM document.send: segue no fluxo de envio de proposta, sem modelo (inércia)", async () => {
    politica(...COM_TUDO.filter((c) => c !== "document.send"));
    const r = await turno(buildGraph().compile({ checkpointer: new MemorySaver() }), FRASE_1, "t2");
    const log = (r.toolLog ?? []) as { name: string; args?: { kind?: string } }[];
    expect(log.some((l) => l.name === "fluxo" && l.args?.kind === "envio")).toBe(true);
    expect(llm).not.toHaveBeenCalled();
    expect(acao).toHaveBeenCalled();
  });

  it("a frase 2, com document.send: enviar_documento + listar_negocios na oferta", async () => {
    politica(...COM_TUDO);
    await turno(buildGraph().compile({ checkpointer: new MemorySaver() }), FRASE_2, "t3");
    expect(llm).toHaveBeenCalled();
    const nomes = nomesDaChamada(0);
    expect(nomes).toContain("enviar_documento");
    expect(nomes).toContain("listar_negocios");
  });

  it("'Si' depois de um turno que ofereceu enviar_documento: oferta; o canal atravessa o RESET_DO_TURN", async () => {
    politica(...COM_TUDO);
    const app = buildGraph().compile({ checkpointer: new MemorySaver() });
    llm.mockResolvedValue({ text: "Consigo sim. Quer o PDF do contrato do negócio 21658", toolCalls: [], usage: uso } as never);
    await turno(app, FRASE_2, "t4");
    expect(nomesDaChamada(0)).toContain("enviar_documento");

    llm.mockClear();
    llm.mockResolvedValue({ text: "Qual negócio?", toolCalls: [], usage: uso } as never);
    await turno(app, "Si", "t4");
    expect(llm).toHaveBeenCalled();
    expect(nomesDaChamada(0)).toContain("enviar_documento");
    expect(nomesDaChamada(0)).toContain("listar_negocios");
  });

  it("'Si' sem turno anterior de envio: a tool não é oferecida, e o prompt manda não prometer envio", async () => {
    politica(...COM_TUDO);
    const app = buildGraph().compile({ checkpointer: new MemorySaver() });
    llm.mockResolvedValue({ text: "Bom dia!", toolCalls: [], usage: uso } as never);
    await turno(app, "bom dia", "t5");
    llm.mockClear();
    llm.mockResolvedValue({ text: "Sim o quê?", toolCalls: [], usage: uso } as never);
    await turno(app, "Si", "t5");
    expect(nomesDaChamada(0)).not.toContain("enviar_documento");
    const system = llm.mock.calls[0][0].system as string;
    expect(system).toMatch(/NÃO tem a ferramenta de enviar arquivo/);
    expect(system).not.toMatch(/use enviar_documento/);
  });

  it("'Si' depois de o Max perguntar 'quer o PDF do contrato…?' (sem oferta registrada): oferta", async () => {
    politica(...COM_TUDO);
    const app = buildGraph().compile({ checkpointer: new MemorySaver() });
    // Primeiro turno sem pedido de arquivo: a tool não foi oferecida, mas o Max termina perguntando se manda o PDF.
    llm.mockResolvedValue({ text: "Consigo te ajudar a puxar o arquivo. Quer o PDF do contrato desse negócio 21658?", toolCalls: [], usage: uso } as never);
    await turno(app, "bom dia", "t6");
    llm.mockClear();
    llm.mockResolvedValue({ text: "Qual negócio?", toolCalls: [], usage: uso } as never);
    await turno(app, "Si", "t6");
    expect(nomesDaChamada(0)).toContain("enviar_documento");
  });

  it("sem document.send: 'Si' depois da mesma pergunta não oferece nada e o prompt não muda (inércia)", async () => {
    politica("deal.list", "document.list");
    const app = buildGraph().compile({ checkpointer: new MemorySaver() });
    llm.mockResolvedValue({ text: "Quer o PDF do contrato desse negócio 21658?", toolCalls: [], usage: uso } as never);
    await turno(app, FRASE_2, "t7");
    llm.mockClear();
    llm.mockResolvedValue({ text: "ok", toolCalls: [], usage: uso } as never);
    await turno(app, "Si", "t7");
    expect(nomesDaChamada(0)).not.toContain("enviar_documento");
    expect(llm.mock.calls[0][0].system as string).not.toMatch(/Envio de documento|enviar_documento/);
  });
});
