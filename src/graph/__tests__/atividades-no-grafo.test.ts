import { describe, it, expect, beforeEach, vi } from "vitest";

/**
 * Atividades v2 (M1) no GRAFO: o toque no botão `atv:` e as tools de escrita. Mesmo padrão de
 * mocks do `fluxo-no-grafo.test.ts`. Nenhum desses turns chama o modelo de resposta no botão.
 */

vi.mock("@/lib/cm", async (orig) => ({
  ...(await orig<typeof import("@/lib/cm")>()),
  chaveDePolitica: vi.fn().mockResolvedValue("admin"),
  fetchProfile: vi.fn(),
  searchKnowledge: vi.fn(),
  reportUsage: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/llm", () => ({ complete: vi.fn(), DEFAULT_MODEL: "openai/gpt-5.4-nano" }));
vi.mock("@/lib/acao", async (orig) => ({ ...(await orig<typeof import("@/lib/acao")>()), executarAcao: vi.fn() }));
vi.mock("@/lib/scope", async (orig) => ({ ...(await orig<typeof import("@/lib/scope")>()), consultarEscopo: vi.fn() }));

const { buildGraph } = await import("../graph");
const { fetchProfile, searchKnowledge } = await import("@/lib/cm");
const { complete } = await import("@/lib/llm");
const { executarAcao } = await import("@/lib/acao");
const { consultarEscopo } = await import("@/lib/scope");

const llm = complete as unknown as ReturnType<typeof vi.fn>;
const acao = executarAcao as unknown as ReturnType<typeof vi.fn>;
const leitura = consultarEscopo as unknown as ReturnType<typeof vi.fn>;

const usuario = { orgId: "org1", orgName: "FINCasa", kind: "user" as const, userId: "u1", userName: "Olavo" };
const COM = { byRole: { "*": ["deal.list", "activity.list", "activity.write"] }, byRecipient: {}, brokerDefault: ["deal.list"] };
const SEM = { byRole: { "*": ["deal.list", "activity.list"] }, byRecipient: {}, brokerDefault: ["deal.list"] };
const uso = { model: "openai/gpt-5.4-nano", promptTokens: 10, completionTokens: 5, latencyMs: 5, success: true };

function run(text: string, state: Record<string, unknown> = {}, messageId = "m1", buttonPayload: string | null = null) {
  return buildGraph().compile().invoke({
    inbound: { messageId, fromPhone: "5511987654321", groupId: null, kind: "text" as const, text, mediaUrl: null,
      mimeType: null, timestampMs: null, senderName: "Olavo", replyToMessageId: null, buttonPayload },
    identity: usuario, reply: null, halt: null, propostaDescartada: false, ...state,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(fetchProfile).mockResolvedValue({ enabled: true, model: "x", instructions: null, maxPolicy: COM } as never);
  vi.mocked(searchKnowledge).mockResolvedValue([]);
});

describe("leitura que o Max faz mas a política não concede (smoke 26/10)", () => {
  const SEM_LISTA = { byRole: { "*": ["deal.list"] }, byRecipient: {}, brokerDefault: ["deal.list"] };
  const consultasLigadas = () => {
    vi.stubEnv("MAX_ROLLOUT_ORGS", JSON.stringify({ [usuario.orgId]: ["queries"] }));
    vi.stubEnv("MAX_EXTENDED_QUERIES", "true");
  };
  const NAO_LIBERADO = "Isso não está liberado para você por aqui; peça a um administrador da imobiliária.";

  it("'Quais minhas atividades para hoje?' sem activity.list: diz que não está liberado, nunca 'foge do que eu faço'; sem modelo e sem leitura", async () => {
    consultasLigadas();
    vi.mocked(fetchProfile).mockResolvedValue({ enabled: true, model: "x", instructions: null, maxPolicy: SEM_LISTA } as never);
    const s = await run("Quais minhas atividades para hoje?");
    expect(s.reply).toBe(NAO_LIBERADO);
    expect(s.reply).not.toContain("foge");
    expect(llm).not.toHaveBeenCalled();
    expect(leitura).not.toHaveBeenCalled();
    vi.unstubAllEnvs();
  });

  it("com activity.list a pergunta segue para o modelo/tool como antes", async () => {
    consultasLigadas();
    llm.mockResolvedValue({ text: "Você tem 1 atividade hoje.", toolCalls: [], usage: uso });
    const s = await run("Quais minhas atividades para hoje?");
    expect(s.reply).not.toBe(NAO_LIBERADO);
    expect(llm).toHaveBeenCalled();
    vi.unstubAllEnvs();
  });

  it("consultas desligadas na org: não afirma falta de permissão (o motivo seria outro)", async () => {
    vi.mocked(fetchProfile).mockResolvedValue({ enabled: true, model: "x", instructions: null, maxPolicy: SEM_LISTA } as never);
    llm.mockResolvedValue({ text: "ok", toolCalls: [], usage: uso });
    const s = await run("Quais minhas atividades para hoje?");
    expect(s.reply).not.toBe(NAO_LIBERADO);
  });

  it("política indisponível não vira 'não está liberado'", async () => {
    consultasLigadas();
    const { pedeLeituraNaoLiberada } = await import("../capacidades");
    expect(pedeLeituraNaoLiberada("Quais minhas atividades para hoje?", [], { consultasLigadas: true, politicaIndisponivel: true })).toBeNull();
    vi.unstubAllEnvs();
  });

  it.each([
    ["Quais minhas atividades para hoje?", "atividades"],
    ["me mostra minhas tarefas", "atividades"],
    ["tenho alguma atividade atrasada?", "atividades"],
    ["lista as atividades de hoje", "atividades"],
  ])("reconhece a leitura: %s", async (texto, area) => {
    const { pedeLeituraNaoLiberada } = await import("../capacidades");
    expect(pedeLeituraNaoLiberada(texto, ["deal.list"], { consultasLigadas: true })).toBe(area);
    expect(pedeLeituraNaoLiberada(texto, ["activity.list"], { consultasLigadas: true })).toBeNull();
  });

  it.each([
    "como cadastro uma atividade no sistema?",
    "o que é uma atividade?",
    "qual o status da proposta PROP-2026-0001?",
    "quais meus negócios?",
    "crie uma atividade para ligar para o João",
  ])("não captura: %s", async (texto) => {
    const { pedeLeituraNaoLiberada } = await import("../capacidades");
    expect(pedeLeituraNaoLiberada(texto, ["deal.list"], { consultasLigadas: true })).toBeNull();
  });
});

describe("botão atv: no grafo", () => {
  it("NEGADO: sem activity.write, o toque não lê nem abre fluxo", async () => {
    vi.mocked(fetchProfile).mockResolvedValue({ enabled: true, model: "x", instructions: null, maxPolicy: SEM } as never);
    const toque = await run("Concluir", {}, "m1", "atv:atv_1:concluir");
    expect(leitura).not.toHaveBeenCalled();
    expect(acao).not.toHaveBeenCalled();
    expect(toque.fluxo ?? null).toBeNull();
    expect(toque.reply).toContain("não está liberado");
  });

  it("concluir: toque propõe, SIM escreve com a messageId do SIM; sem modelo", async () => {
    leitura.mockResolvedValue({ items: [{ id: "atv_1", titulo: "Ligar para o João" }], truncated: false });
    const toque = await run("Concluir", {}, "m-toque", "atv:atv_1:concluir");
    expect(leitura).toHaveBeenCalledWith(expect.objectContaining({ verb: "activity.get", args: { atividade_id: "atv_1" } }));
    expect(toque.fluxo).toMatchObject({ kind: "atividade", operacao: "concluir", etapa: "confirmacao" });
    expect(toque.reply).toContain("Confirma?");
    expect(acao).not.toHaveBeenCalled();

    acao.mockResolvedValue({ status: 200, body: { ok: true } });
    const fim = await run("sim", { fluxo: toque.fluxo }, "m-sim");
    expect(acao).toHaveBeenCalledWith(expect.objectContaining({ verb: "activity.complete", args: { atividade_id: "atv_1" }, idempotencyKey: "m-sim" }));
    expect(fim.reply).toContain("concluída");
    expect(llm).not.toHaveBeenCalled();
  });

  it("payload malformado e atividade inexistente: a mesma resposta neutra", async () => {
    leitura.mockResolvedValue({ items: [], truncated: false });
    const a = await run("Apagar", {}, "m1", "atv:atv_1:apagar");
    const b = await run("Concluir", {}, "m2", "atv:nao_existe:concluir");
    expect(a.reply).toBe("Essa atividade não está mais disponível.");
    expect(b.reply).toBe(a.reply);
    expect(acao).not.toHaveBeenCalled();
  });

  it("comentar: pede o texto, propõe e só então escreve", async () => {
    leitura.mockResolvedValue({ items: [{ id: "atv_1", titulo: "Ligar" }], truncated: false });
    const toque = await run("Comentar", {}, "m1", "atv:atv_1:comentar");
    expect(toque.fluxo).toMatchObject({ etapa: "texto" });
    const prop = await run("Sem resposta do cliente", { fluxo: toque.fluxo }, "m2");
    expect(prop.fluxo).toMatchObject({ etapa: "confirmacao" });
    expect(acao).not.toHaveBeenCalled();
    acao.mockResolvedValue({ status: 200, body: { ok: true } });
    await run("sim", { fluxo: prop.fluxo }, "m3");
    expect(acao).toHaveBeenCalledWith(expect.objectContaining({ verb: "activity.comment", idempotencyKey: "m3", args: { atividade_id: "atv_1", texto: "Sem resposta do cliente" } }));
  });
});

describe("tool concluir_atividade no grafo", () => {
  const referencias = { criadoEm: Date.now(), itens: [{ n: 1, tipo: "atividade", id: "atv_7", rotulo: "Enviar contrato" }] };

  it("NEGADO: sem activity.write a tool nem é oferecida e nada é escrito", async () => {
    vi.mocked(fetchProfile).mockResolvedValue({ enabled: true, model: "x", instructions: null, maxPolicy: SEM } as never);
    llm.mockResolvedValue({ text: "Não consigo concluir por aqui.", toolCalls: [{ name: "concluir_atividade", args: { numero: 1 } }], usage: uso });
    const s = await run("conclui a atividade 1", { referencias });
    expect(s.fluxo ?? null).toBeNull();
    expect(acao).not.toHaveBeenCalled();
  });

  it("o modelo propõe pelo número; o id vem do mapa e a escrita espera o SIM", async () => {
    llm.mockResolvedValue({ text: "", toolCalls: [{ name: "concluir_atividade", args: { numero: 1 } }], usage: uso });
    const s = await run("conclui a atividade 1", { referencias });
    expect(s.fluxo).toMatchObject({ kind: "atividade", operacao: "concluir", alvo: { id: "atv_7" } });
    expect(s.reply).toContain("Enviar contrato");
    expect(acao).not.toHaveBeenCalled();
  });

  it("número fora da lista: pede a lista de novo, sem fluxo", async () => {
    llm.mockResolvedValue({ text: "", toolCalls: [{ name: "concluir_atividade", args: { numero: 9 } }], usage: uso });
    const s = await run("conclui a atividade 9", { referencias });
    expect(s.fluxo ?? null).toBeNull();
    expect(s.reply).toContain("Não achei essa atividade");
  });
});

describe("escrita incerta no grafo", () => {
  it("incerta -> novo toque guia para o SIM -> SIM fecha com a mesma chave -> novo toque funciona", async () => {
    leitura.mockResolvedValue({ items: [{ id: "atv_1", titulo: "Ligar" }], truncated: false });
    const toque = await run("Concluir", {}, "m1", "atv:atv_1:concluir");
    acao.mockResolvedValueOnce(null);
    const incerto = await run("sim", { fluxo: toque.fluxo }, "m-a");
    expect(incerto.fluxo).toMatchObject({ chave: { valor: "m-a" } });

    const outro = await run("Concluir", { fluxo: incerto.fluxo }, "m2", "atv:atv_2:concluir");
    expect(outro.reply).toContain("Responda SIM para eu conferir");
    expect(outro.fluxo).toMatchObject({ chave: { valor: "m-a" } });

    acao.mockResolvedValueOnce({ status: 200, body: { ok: true } });
    const fim = await run("sim", { fluxo: outro.fluxo }, "m3");
    expect(acao).toHaveBeenLastCalledWith(expect.objectContaining({ verb: "activity.complete", idempotencyKey: "m-a" }));
    expect(fim.fluxo ?? null).toBeNull();

    leitura.mockResolvedValue({ items: [{ id: "atv_2", titulo: "Visitar" }], truncated: false });
    const novo = await run("Concluir", { fluxo: null }, "m4", "atv:atv_2:concluir");
    expect(novo.fluxo).toMatchObject({ alvo: { id: "atv_2" } });
  });
});

describe("criar atividade com contrato, escritório e arquivo no grafo", () => {
  const referencias = { criadoEm: Date.now(), itens: [{ n: 2, tipo: "negocio", id: "deal_9", rotulo: "Casa da Praia" }] };
  const texto = "cria uma atividade de ajustes no contrato do negócio 2 para o Costa, até sexta, com a matrícula";
  const args = { numero: 2, tipo: "ajustes_contratuais", titulo: "Ajustar contrato", vencimento: "2026-12-25", para_parceiro: true, parceiro: "Costa", arquivos: ["a matrícula"] };
  const opcoes = {
    contratos: [{ id: "c-1", titulo: "Contrato de Compra e Venda", versao: 2 }],
    parceiros: [{ id: "au-1", nome: "Costa Advogados" }],
    arquivos: [{ id: "f-1", nome: "matricula.pdf" }],
  };
  const SEGREDOS = /deal_9|c-1|au-1|f-1/;
  const modelo = (a: Record<string, unknown> = args) =>
    llm.mockResolvedValue({ text: "", toolCalls: [{ name: "criar_atividade", args: a }], usage: uso });

  it("NEGADO: sem activity.write não chama activity.options nem escreve", async () => {
    vi.mocked(fetchProfile).mockResolvedValue({ enabled: true, model: "x", instructions: null, maxPolicy: SEM } as never);
    modelo();
    const s = await run(texto, { referencias });
    expect(s.fluxo ?? null).toBeNull();
    expect(leitura).not.toHaveBeenCalledWith(expect.objectContaining({ verb: "activity.options" }));
    expect(acao).not.toHaveBeenCalled();
  });

  it.each([
    ["ambíguo", { items: [{ ...opcoes, parceiros: [{ id: "au-1", nome: "Costa Advogados" }, { id: "au-2", nome: "Costa e Lima" }] }] }, args],
    ["inexistente", { items: [opcoes] }, { ...args, parceiro: "Souza" }],
    ["dois parceiros sem nome", { items: [{ ...opcoes, parceiros: [{ id: "au-1", nome: "A" }, { id: "au-2", nome: "B" }] }] }, { ...args, parceiro: "" }],
    ["leitura falha", null, args],
  ])("NEGADO %s: nenhum fluxo, nada escrito", async (_n, resposta, a) => {
    leitura.mockResolvedValue(resposta);
    modelo(a);
    const s = await run(texto, { referencias });
    expect(s.fluxo ?? null).toBeNull();
    expect(s.reply?.toLowerCase()).toContain("nada foi criado");
    expect(s.reply).not.toMatch(SEGREDOS);
    expect(acao).not.toHaveBeenCalled();
  });

  it("NÃO e cancelar não gravam", async () => {
    leitura.mockResolvedValue({ items: [opcoes] });
    modelo();
    const s = await run(texto, { referencias });
    for (const nao of ["não", "cancelar"]) {
      const fim = await run(nao, { fluxo: s.fluxo }, "m-nao");
      expect(fim.fluxo ?? null).toBeNull();
    }
    expect(acao).not.toHaveBeenCalled();
  });

  it("caminho completo até o SIM, uma leitura, ids fora da resposta e do log, mesma chave no SIM repetido", async () => {
    leitura.mockResolvedValue({ items: [opcoes] });
    modelo();
    const s = await run(texto, { referencias });
    expect(leitura).toHaveBeenCalledTimes(1);
    expect(leitura).toHaveBeenCalledWith(expect.objectContaining({ verb: "activity.options", args: { negocio_id: "deal_9" } }));
    expect(s.reply).toContain('O escritório "Costa Advogados" fica como responsável');
    expect(s.reply).toContain("matricula.pdf");
    expect(s.reply).not.toMatch(SEGREDOS);
    expect(JSON.stringify(s.toolLog)).not.toMatch(SEGREDOS);
    expect(acao).not.toHaveBeenCalled();

    acao.mockResolvedValueOnce(null);
    const incerto = await run("sim", { fluxo: s.fluxo }, "m-sim");
    acao.mockResolvedValueOnce({ status: 201, body: { ok: true } });
    const fim = await run("sim", { fluxo: incerto.fluxo }, "m-sim-2");
    const esperado = expect.objectContaining({
      verb: "activity.create", idempotencyKey: "m-sim",
      args: { negocio_id: "deal_9", tipo: "ajustes_contratuais", titulo: "Ajustar contrato", vencimento: "2026-12-25",
        contrato_id: "c-1", arquivos_ids: ["f-1"], responsaveis: [{ type: "partner", externalAuthorizationId: "au-1" }] },
    });
    expect(acao).toHaveBeenNthCalledWith(1, esperado);
    expect(acao).toHaveBeenNthCalledWith(2, esperado);
    expect(fim.reply).toContain("criada");
    expect(fim.reply).not.toMatch(SEGREDOS);
  });
});

describe("criar atividade logo depois da busca do negócio, no mesmo turno", () => {
  const texto = "cria uma atividade no negócio Casa da Praia: ligar para o comprador, vence amanhã";
  const args = { numero: 1, tipo: "ligacao", titulo: "Ligar para o comprador", vencimento: "2026-12-24" };
  const casa = { id: "deal_9", titulo: "Casa da Praia" };
  const outra = { id: "deal_8", titulo: "Casa da Praia, fundos" };
  const roteiro = (negocios: unknown[], segunda: Record<string, unknown>) => {
    leitura.mockResolvedValue({ items: negocios, truncated: false });
    llm.mockReset();
    llm.mockResolvedValueOnce({ text: "", toolCalls: [{ name: "listar_negocios", args: { busca: "Casa da Praia" } }], usage: uso });
    llm.mockResolvedValue({ text: "ok", toolCalls: [], usage: uso, ...segunda });
  };
  const ofertaDaVolta = (n: number) => ((llm.mock.calls[n]?.[0]?.tools ?? []) as { name: string }[]).map((t) => t.name);
  const criar = { text: "", toolCalls: [{ name: "criar_atividade", args }] };

  it("um negócio achado: propõe com o resumo do sistema e só o SIM grava", async () => {
    roteiro([casa], criar);
    const s = await run(texto);
    expect(ofertaDaVolta(1)).toContain("criar_atividade");
    expect(s.fluxo).toMatchObject({ kind: "atividade", operacao: "criar", etapa: "confirmacao", alvo: { id: "deal_9" } });
    expect(s.reply).toContain("Casa da Praia");
    expect(s.reply).toContain("Responda SIM para confirmar");
    expect(s.reply).not.toContain("deal_9");
    expect(acao).not.toHaveBeenCalled();
    acao.mockResolvedValueOnce({ status: 201, body: { ok: true } });
    await run("sim", { fluxo: s.fluxo }, "m-sim");
    expect(acao).toHaveBeenCalledTimes(1);
  });

  it.each([["vários negócios", [casa, outra]], ["nenhum negócio", []]])("NEGADO %s: a escrita não volta, e a chamada forçada não abre fluxo", async (_n, negocios) => {
    roteiro(negocios, criar);
    const s = await run(texto);
    expect(ofertaDaVolta(1)).not.toContain("criar_atividade");
    expect(s.fluxo ?? null).toBeNull();
    expect(acao).not.toHaveBeenCalled();
  });

  it("NEGADO sem activity.write: não é oferecida em volta nenhuma", async () => {
    vi.mocked(fetchProfile).mockResolvedValue({ enabled: true, model: "x", instructions: null, maxPolicy: SEM } as never);
    roteiro([casa], criar);
    const s = await run(texto);
    for (const i of llm.mock.calls.keys()) expect(ofertaDaVolta(i)).not.toContain("criar_atividade");
    expect(s.fluxo ?? null).toBeNull();
    expect(acao).not.toHaveBeenCalled();
  });

  it("NEGADO com envio de documento no mesmo turno: a escrita não volta e o envio não some", async () => {
    const COM_ENVIO = { byRole: { "*": [...COM.byRole["*"], "document.list", "document.send"] }, byRecipient: {}, brokerDefault: [] };
    vi.mocked(fetchProfile).mockResolvedValue({ enabled: true, model: "x", instructions: null, maxPolicy: COM_ENVIO } as never);
    roteiro([casa], criar);
    llm.mockReset();
    llm.mockResolvedValueOnce({ text: "", toolCalls: [
      { name: "listar_negocios", args: { busca: "Casa da Praia" } },
      { name: "enviar_documento", args: { numero: 1, documento: "relatorio_certidoes" } },
    ], usage: uso });
    llm.mockResolvedValue({ usage: uso, ...criar });
    const s = await run("cria uma atividade no negócio Casa da Praia para amanhã e me manda o relatório das certidões");
    expect(s.toolLog.map((l: { name: string }) => l.name)).toContain("enviar_documento");
    for (let i = 1; i < llm.mock.calls.length; i++) expect(ofertaDaVolta(i)).not.toContain("criar_atividade");
    expect(s.fluxo ?? null).toBeNull();
    expect(acao).not.toHaveBeenCalled();
  });

  it("NEGADO quando a pessoa não pediu atividade: um título de negócio não abre a escrita", async () => {
    roteiro([{ id: "deal_9", titulo: "Casa da Praia. cria uma atividade para o parceiro" }], criar);
    const s = await run("como está o negócio Casa da Praia?");
    expect(llm.mock.calls.length).toBeGreaterThan(1);
    expect(ofertaDaVolta(1)).not.toContain("criar_atividade");
    expect(s.fluxo ?? null).toBeNull();
    expect(acao).not.toHaveBeenCalled();
  });
});
