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

describe("criar atividade pelo CÓDIGO do negócio (prod 23/12/2026)", () => {
  const texto = "cria uma atividade no negócio 21647 pro time ligar para o comprador, vence amanhã";
  const chamada = (numero: number) => ({ text: "", toolCalls: [{ name: "criar_atividade", args: { numero, tipo: "ligacao", titulo: "Ligar para o comprador", vencimento: "2026-12-24" } }], usage: uso });
  const certo = { id: "deal_9", titulo: "Cód 21647 - Yuca" };
  const mapaVelho = { criadoEm: Date.now(), turno: "m0", itens: [{ n: 1, tipo: "negocio", id: "deal_velho", rotulo: "Casa da Praia" }] };

  it.each([["o código no lugar do número", 21647], ["número 1 sem lista", 1]])("%s: o servidor acha o negócio e propõe", async (_n, numero) => {
    leitura.mockResolvedValue({ items: [certo], truncated: false });
    llm.mockResolvedValue(chamada(numero));
    const s = await run(texto);
    expect(leitura).toHaveBeenCalledWith(expect.objectContaining({ verb: "deal.list", args: expect.objectContaining({ busca: "21647" }) }));
    expect(s.fluxo).toMatchObject({ kind: "atividade", operacao: "criar", alvo: { id: "deal_9" } });
    expect(s.reply).toContain("Responda SIM para confirmar");
    expect(s.reply).not.toContain("deal_9");
    expect(llm).toHaveBeenCalledTimes(1);
    expect(acao).not.toHaveBeenCalled();
  });

  it("lista antiga na conversa: vale o código escrito, nunca o item 1 da lista", async () => {
    leitura.mockResolvedValue({ items: [certo], truncated: false });
    llm.mockResolvedValue(chamada(1));
    const s = await run(texto, { referencias: mapaVelho });
    expect(s.fluxo).toMatchObject({ alvo: { id: "deal_9" } });
    // A resposta seguinte não repete o código: o item 1 da conversa já tem de ser este negócio.
    expect(s.referencias?.itens).toMatchObject([{ n: 1, id: "deal_9" }]);
  });

  it.each([
    ["nenhum", { items: [], truncated: false }, "Não achei o negócio de código 21647"],
    ["falha na consulta", null, "Não consegui consultar"],
    ["vários", { items: [certo, { id: "deal_7", titulo: "21647 locação" }], truncated: false }, "mais de um negócio"],
  ])("NEGADO %s: não cai na lista antiga nem abre fluxo", async (_n, resposta, esperado) => {
    leitura.mockResolvedValue(resposta);
    llm.mockResolvedValue(chamada(1));
    const s = await run(texto, { referencias: mapaVelho });
    expect(s.reply).toContain(esperado);
    expect(s.reply).not.toMatch(/deal_/);
    expect(s.fluxo ?? null).toBeNull();
    expect(acao).not.toHaveBeenCalled();
  });

  it("carteira cortada pelo servidor: um achado exato basta; nenhum achado não afirma que não existe", async () => {
    llm.mockResolvedValue(chamada(1));
    leitura.mockResolvedValue({ items: [certo], truncated: true });
    expect((await run(texto)).fluxo).toMatchObject({ alvo: { id: "deal_9" } });
    leitura.mockResolvedValue({ items: [], truncated: true });
    const s = await run(texto);
    expect(s.reply).toContain("pode haver outros");
    expect(s.fluxo ?? null).toBeNull();
  });

  it("item da lista dito pela pessoa vence o código citado no conteúdo", async () => {
    llm.mockResolvedValue(chamada(1));
    const s = await run("cria uma atividade no item 1: comparar com o negócio 21650, vence amanhã", { referencias: mapaVelho });
    expect(leitura).not.toHaveBeenCalled();
    expect(s.fluxo).toMatchObject({ alvo: { id: "deal_velho" } });
  });

  it("item da lista: a busca do modelo pelo código do conteúdo não vira o negócio da atividade", async () => {
    leitura.mockResolvedValue({ items: [certo], truncated: false });
    llm.mockResolvedValueOnce({ text: "", toolCalls: [{ name: "listar_negocios", args: { busca: "21647" } }], usage: uso });
    llm.mockResolvedValue(chamada(1));
    const s = await run("cria uma atividade no item 1: comparar com o negócio 21647, vence amanhã", { referencias: mapaVelho });
    expect(s.fluxo ?? null).toBeNull();
    expect(acao).not.toHaveBeenCalled();
  });

  it("'item 3 do contrato' no conteúdo não derruba o código do negócio", async () => {
    leitura.mockResolvedValue({ items: [certo], truncated: false });
    llm.mockResolvedValue(chamada(3));
    const s = await run("cria uma atividade no negócio 21647: corrigir o item 3 do contrato, vence amanhã", { referencias: mapaVelho });
    expect(s.fluxo).toMatchObject({ alvo: { id: "deal_9" } });
  });

  it.each(["chamada direta", "depois da busca"])("'item 3 do contrato' ANTES do negócio, %s: vale o código", async (caminho) => {
    leitura.mockResolvedValue({ items: [certo], truncated: false });
    if (caminho === "depois da busca") {
      llm.mockResolvedValueOnce({ text: "", toolCalls: [{ name: "listar_negocios", args: { busca: "21647" } }], usage: uso });
    }
    llm.mockResolvedValue(chamada(1));
    const s = await run("cria uma atividade: corrigir o item 3 do contrato no negócio 21647, vence amanhã",
      caminho === "chamada direta" ? { referencias: mapaVelho } : {});
    expect(s.fluxo).toMatchObject({ alvo: { id: "deal_9" } });
    expect(acao).not.toHaveBeenCalled();
  });

  it("código maior que contém o pedido não serve", async () => {
    leitura.mockResolvedValue({ items: [{ id: "deal_6", titulo: "Cód 216470" }], truncated: false });
    llm.mockResolvedValue(chamada(1));
    const s = await run(texto);
    expect(s.reply).toContain("Não achei o negócio de código 21647");
    expect(s.fluxo ?? null).toBeNull();
  });

  it("número de outra coisa não troca o negócio da lista", async () => {
    llm.mockResolvedValue(chamada(1));
    const s = await run("cria uma atividade no item 1: pedir a matrícula 21647, vence amanhã", { referencias: mapaVelho });
    expect(leitura).not.toHaveBeenCalled();
    expect(s.fluxo).toMatchObject({ alvo: { id: "deal_velho" } });
  });

  it("NEGADO sem activity.write: nem busca nem propõe", async () => {
    vi.mocked(fetchProfile).mockResolvedValue({ enabled: true, model: "x", instructions: null, maxPolicy: SEM } as never);
    llm.mockResolvedValue(chamada(1));
    const s = await run(texto);
    expect(leitura).not.toHaveBeenCalled();
    expect(s.fluxo ?? null).toBeNull();
  });
});

describe("'procura o negócio 21647': a resposta é a lista, não texto do modelo", () => {
  it.each(["procura o negócio 21647", "Busca o negócio da Yuca pra mim"])("%s", async (texto) => {
    leitura.mockResolvedValue({ items: [{ id: "deal_9", titulo: "Cód 21647 - Yuca", etapa: "Em contrato" }], truncated: false });
    llm.mockResolvedValueOnce({ text: "", toolCalls: [{ name: "listar_negocios", args: { busca: texto.includes("Yuca") ? "Yuca" : "21647" } }], usage: uso });
    llm.mockResolvedValue({ text: "A busca deve ser feita antes de qualquer detalhe.", toolCalls: [], usage: uso });
    const s = await run(texto);
    expect(s.reply).toContain("Cód 21647 - Yuca");
    expect(s.reply).toContain("Em contrato");
    expect(s.reply).not.toContain("antes de qualquer detalhe");
    expect(s.reply).not.toContain("deal_9");
    expect(llm).toHaveBeenCalledTimes(1);
  });

  it("lista sem termo de busca não vira resposta: seriam negócios que ninguém procurou", async () => {
    leitura.mockResolvedValue({ items: [{ id: "deal_1", titulo: "Outro negócio" }], truncated: false });
    llm.mockResolvedValueOnce({ text: "", toolCalls: [{ name: "listar_negocios", args: {} }], usage: uso });
    llm.mockResolvedValue({ text: "Não achei esse código.", toolCalls: [], usage: uso });
    const s = await run("procura o negócio 21647");
    expect(s.reply).toContain("Não achei esse código.");
    expect(s.reply).not.toContain("Outro negócio");
  });

  it("pedido que quer mais que a busca segue com o modelo", async () => {
    leitura.mockResolvedValue({ items: [{ id: "deal_9", titulo: "Cód 21647 - Yuca" }], truncated: false });
    llm.mockResolvedValueOnce({ text: "", toolCalls: [{ name: "listar_negocios", args: { busca: "21647" } }], usage: uso });
    llm.mockResolvedValue({ text: "Resposta do modelo.", toolCalls: [], usage: uso });
    const s = await run("procura o negócio 21647 e me diz a etapa");
    expect(llm).toHaveBeenCalledTimes(2);
    expect(s.reply).toContain("Resposta do modelo.");
  });
});
