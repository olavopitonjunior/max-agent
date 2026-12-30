import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { VETOR_DOCUMENT_SEND_USER } from "./documentos-envio-vectors";

/**
 * Newton em produção, 29/12/2026: "o contrato de locação" respondia "Não encontrei esse documento" quando nenhum arquivo
 * tinha esse nome, e dois arquivos de mesmo nome não podiam ser escolhidos. Nomes fictícios.
 */
vi.mock("@/lib/cm", async (orig) => ({
  ...(await orig<typeof import("@/lib/cm")>()),
  fetchProfile: vi.fn(),
  searchKnowledge: vi.fn().mockResolvedValue([]),
  reportUsage: vi.fn().mockResolvedValue(undefined),
  chaveDePolitica: vi.fn().mockResolvedValue("admin"),
}));
vi.mock("@/lib/scope", async (orig) => ({ ...(await orig<typeof import("@/lib/scope")>()), consultarEscopo: vi.fn() }));
vi.mock("@/lib/llm", () => ({ complete: vi.fn(), DEFAULT_MODEL: "openai/gpt-5.4-nano" }));

const { decidirEnvio, pedeOContratoPeloTipo } = await import("../ancora-do-envio");
const { copiasEmOrdem, escolhaDaCopia } = await import("../copias-do-arquivo");
const { linhasDeOpcoes, CONTRATO_PELO_TIPO_ENVIADO } = await import("../resposta-do-envio");
const { buildGraph, RESET_DO_TURN } = await import("../graph");
const { MemorySaver } = await import("@langchain/langgraph");
const { complete } = await import("@/lib/llm");
const { fetchProfile } = await import("@/lib/cm");
const { consultarEscopo } = await import("@/lib/scope");
const llm = vi.mocked(complete);
const escopo = vi.mocked(consultarEscopo);

const NEGOCIO = "Cód 21000 - Bruno Teste";
const arq = (ref: string, nome: string, criadoEm?: string, pai = "n1", negocio = NEGOCIO) => ({ ref, nome, categoria: null, pai, negocio, ...(criadoEm ? { criadoEm } : {}) });
const NOVA = arq("arq-nova", "Matricula 555.pdf", "2026-12-12T17:30:00.000Z");
const MEIO = arq("arq-meio", "Matricula 555.pdf", "2026-11-03T12:05:00.000Z");
const VELHA = arq("arq-velha", "Matricula 555.pdf", "2026-10-01T13:00:00.000Z");
const COPIAS = [NOVA, MEIO, VELHA];

describe("o contrato dito pelo tipo do negócio", () => {
  it.each(["me manda o contrato de locação", "o contrato de aluguel", "manda o contrato de compra e venda por favor", "contrato de locação assinado", "o contrato de locação do negócio 21000", "bom dia Newton, pode me mandar o contrato de locação do Bruno?", "me envia o contrato de aluguel, obrigado"])("'%s' -> sim", (t) =>
    expect(pedeOContratoPeloTipo(t, [NEGOCIO])).toBe(true));
  it.each([
    "o contrato", "o contrato de financiamento", "o contrato de administração", "o aditivo do contrato de locação", "o distrato do contrato de locação", "a minuta do contrato de locação",
    "o modelo de contrato de locação", "um contrato de locação", "outro contrato de locação", "não quero o contrato de locação", "o contrato de locação e a matrícula",
    "o contrato de locação do Carlos", "as certidões do contrato de locação", "o contrato de locação antigo",
    "me manda o anexo do contrato de locação", "manda os documentos do contrato de locação", "o contrato de locação já está assinado?", "obrigado pelo contrato de locação", "o contrato de locação de 2024", "n manda o contrato de locação",
  ])("'%s' -> não", (t) => expect(pedeOContratoPeloTipo(t, [NEGOCIO])).toBe(false));

  const decidir = (texto: string, arquivos: ReturnType<typeof arq>[], tipo: "anexo" | "contrato" = "anexo") => decidirEnvio({ texto, tipo, arquivos, rotulosDeNegocio: [NEGOCIO] } as never);
  it("sem arquivo com esse nome -> o contrato do negócio; o 'Laudo de locação' não sai no lugar", () => {
    for (const tipo of ["anexo", "contrato"] as const)
      expect(decidir("o contrato de locação", [NOVA, arq("arq-laud", "Laudo de locacao.pdf"), arq("arq-adit", "Aditivo contrato de locacao.pdf")], tipo)).toMatchObject({ acao: "enviar", tipo: "contrato", peloTipo: true });
  });
  it.each(["Contrato de Locação versão final.pdf", "Locacao assinado.pdf", "Locacao apto 302.pdf"])("'%s' é o contrato de locação -> sai o arquivo", (nome) => {
    for (const tipo of ["anexo", "contrato"] as const)
      expect(decidir("me manda o contrato de locação", [NOVA, arq("arq-cont", nome)], tipo)).toMatchObject({ acao: "enviar", tipo: "anexo", ref: "arq-cont" });
  });
  it.each(["Proposta de locacao.pdf", "Vistoria locacao.pdf", "Seguro fianca locacao.pdf"])("'%s' não é o contrato de locação", (nome) => {
    expect(decidir("me manda o contrato de locação", [arq("arq-prop", nome), arq("arq-laud", "Laudo locacao.pdf")])).toMatchObject({ acao: "enviar", tipo: "contrato", peloTipo: true });
  });
  it("com arquivo com esse nome -> o arquivo", () => {
    expect(decidir("o contrato de locação", [NOVA, arq("arq-cont", "Contrato de locacao.pdf")])).toMatchObject({ acao: "enviar", tipo: "anexo", ref: "arq-cont" });
  });
});

describe("arquivo de outro negócio não entra no pedido de quem foi citado", () => {
  const PAULA = "Cód 21700 - Paula Reis";
  const DO_BRUNO = [arq("arq-cont", "Contrato de locacao.pdf"), arq("arq-cndp", "CND Paula.pdf")];
  const decidir = (texto: string, tipo: "anexo" | "contrato", negocioCitado: string | null) =>
    decidirEnvio({ texto, tipo, refDoModelo: "arq-cont", arquivos: DO_BRUNO, rotulosDeNegocio: [NEGOCIO, PAULA], negocioCitado } as never);
  it.each(["anexo", "contrato"] as const)("'o contrato de locação da Paula' (%s) nunca aponta o arquivo do Bruno", (tipo) => {
    expect(decidir("me manda o contrato de locação da Paula", tipo, "n2")).toMatchObject({ acao: "enviar", tipo: "contrato", peloTipo: true });
  });
  it("o arquivo cujo NOME traz o citado continua achável", () => {
    expect(decidir("me manda a CND Paula", "anexo", "n2")).toMatchObject({ acao: "enviar", ref: "arq-cndp" });
  });
  it("o arquivo do negócio citado vence o de fora com o mesmo nome de pessoa", () => {
    const arquivos = [arq("arq-fora", "Matricula Paula Reis.pdf"), arq("arq-dela", "Matricula.pdf", undefined, "n2", PAULA)];
    expect(decidirEnvio({ texto: "me manda a matrícula da Paula", tipo: "anexo", refDoModelo: "arq-fora", arquivos, rotulosDeNegocio: [NEGOCIO, PAULA], negocioCitado: "n2" })).toMatchObject({ acao: "enviar", ref: "arq-dela" });
  });
  it("pediu o de compra e venda e a pasta só tem o de locação -> pergunta", () => {
    expect(decidir("me manda o contrato de compra e venda", "anexo", null)).toMatchObject({ acao: "perguntar", candidatos: [{ ref: "arq-cont" }] });
  });
});

describe("cópias de mesmo nome", () => {
  it("uma linha por cópia, da mais nova à mais antiga, com data de São Paulo", () => {
    expect(linhasDeOpcoes([VELHA, NOVA, MEIO]).split("\n")).toEqual([
      `1. Matricula 555.pdf, de 12/12/2026 às 14:30 (negócio: ${NEGOCIO})`,
      `2. Matricula 555.pdf, de 03/11/2026 às 09:05 (negócio: ${NEGOCIO})`,
      `3. Matricula 555.pdf, de 01/10/2026 às 10:00 (negócio: ${NEGOCIO})`,
      'Responda com o número ou "o mais recente".',
    ]);
  });
  it("lista mista, negócios diferentes, sem data ou de mesma data -> não numera", () => {
    expect(copiasEmOrdem([NOVA, MEIO, arq("arq-x", "CND.pdf", VELHA.criadoEm)])).toBeNull();
    expect(copiasEmOrdem([NOVA, arq("arq-x", NOVA.nome, VELHA.criadoEm, "n2")])).toBeNull();
    expect(copiasEmOrdem([NOVA, arq("arq-x", NOVA.nome)])).toBeNull();
    expect(copiasEmOrdem([NOVA, { ...NOVA, ref: "arq-x" }])).toBeNull();
  });
  it.each([
    ["1", "arq-nova"], ["o 2", "arq-meio"], ["a segunda", "arq-meio"], ["2º", "arq-meio"], ["nº 2", "arq-meio"], ["n. 2", "arq-meio"], ["me manda a segunda", "arq-meio"], ["me manda a 3, por favor", "arq-velha"], ["a mais recente", "arq-nova"], ["o mais novo", "arq-nova"],
    ["a mais antiga", "arq-velha"], ["a de 03/11", "arq-meio"], ["a de 3/11/2026", "arq-meio"], ["a de 1 de outubro", "arq-velha"], ["a do dia 12", "arq-nova"], ["dia 12", "arq-nova"], ["me manda a de 12/12", "arq-nova"], ["a das 14:30", "arq-nova"],
    ["a matrícula 2", "arq-meio"], ["a matrícula 555 mais recente", "arq-nova"], ["quero a primeira", "arq-nova"],
  ])("'%s' -> %s", (t, ref) => expect(escolhaDaCopia(t, COPIAS)).toEqual({ ref }));
  it.each(["as 2", "quero as 2", "os 2", "1 e 2", "a última", "9", "a de 25/12", "a primeira e a mais antiga"])("'%s' -> pergunta de novo", (t) => expect(escolhaDaCopia(t, COPIAS)).toBe("em_duvida"));
  it.each(["não", "obrigado", "a do 2", "a do negócio 2", "a matrícula do 21000", "a 1 é do Bruno", "pode ser na segunda", "pode ser segunda", "às 14h30", "n quero a 2", "ñ quero a 2", "n quero a mais recente", "ñ manda a mais recente", "pode mandar segunda", "manda agora segunda", "envia por favor segunda", "me manda segunda", "me manda no dia 1", "pode mandar dia 12", "pode mandar 12/12", "manda em 1 de outubro", "a CND", "não quero a 2", "a 2 está errada", "quais são meus negócios?", "21000"])(
    "'%s' -> não é escolha de cópia", (t) => expect(escolhaDaCopia(t, COPIAS)).toBeNull());
  it("a cópia que não foi mostrada não sai pelo número", () => {
    const dez = Array.from({ length: 10 }, (_, i) => arq(`arq-${i}`, "CND.pdf", `2026-12-${20 - i}T12:00:00.000Z`));
    expect(linhasDeOpcoes(dez)).toMatch(/e mais 2 arquivos mais antigos/);
    expect(escolhaDaCopia("8", dez)).toEqual({ ref: "arq-7" });
    expect(escolhaDaCopia("9", dez)).toBe("em_duvida");
  });
});

describe("no grafo", () => {
  const uso = { model: "x", promptTokens: 1, completionTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0, generationId: null, latencyMs: 1, success: true };
  const identity = { orgId: "org1", orgName: "Demo", kind: "user" as const, userId: "u1", userName: "Admin" };
  const doc = (id: string, nome: string, criadoEm: string) => ({ id, origem: "anexo", nome, categoria: null, versao: null, criadoEm, link: "/deals/deal-1?tab=anexos" });
  const envios = () => escopo.mock.calls.map((c) => c[0] as { verb: string; args: Record<string, unknown> }).filter((c) => c.verb === "document.send").map((c) => c.args);
  const chamar = (name: string, args: Record<string, unknown>) => llm.mockResolvedValueOnce({ text: "", toolCalls: [{ name, args }], usage: uso } as never);
  const dizer = (text: string) => llm.mockResolvedValue({ text, toolCalls: [], usage: uso } as never);
  let pasta: ReturnType<typeof doc>[] = [];
  let n = 0;
  beforeEach(() => {
    vi.clearAllMocks();
    llm.mockReset();
    vi.stubEnv("MAX_ROLLOUT_ORGS", JSON.stringify({ org1: ["queries"] }));
    vi.stubEnv("MAX_EXTENDED_QUERIES", "true");
    vi.mocked(fetchProfile).mockResolvedValue({ enabled: true, model: "x", maxPolicy: { byRole: { admin: ["deal.list", "document.list", "document.send"] } } } as never);
    escopo.mockImplementation((async (p: { verb: string; args: { tipo?: string } }) =>
      p.verb === "document.list"
        ? { items: pasta, truncated: false }
        : p.verb === "document.send"
          ? { items: [{ ...JSON.parse(VETOR_DOCUMENT_SEND_USER).items[0], ...(p.args.tipo === "contrato" ? {} : { tipo: p.args.tipo, nome: "Arquivo.pdf", versao: null }) }], truncated: false }
          : { items: [], truncated: false }) as never);
  });
  afterEach(() => vi.unstubAllEnvs());
  const REFS = { criadoEm: Date.now(), turno: "m0", itens: [{ n: 1, tipo: "negocio", id: "negocio-id-1", rotulo: NEGOCIO }] };
  function conversa() {
    const app = buildGraph().compile({ checkpointer: new MemorySaver() });
    return (text: string, extra: Record<string, unknown> = {}) =>
      app.invoke(
        { ...RESET_DO_TURN, identity, inbound: { fromPhone: "+5511999990000", text, messageId: `m_${++n}`, orgId: "org1", receivedAt: new Date().toISOString() }, ...extra } as never,
        { configurable: { thread_id: "t" } }
      );
  }
  const duas = () => [doc("att-nova", "Matricula 555.pdf", NOVA.criadoEm!), doc("att-velha", "Matricula 555.pdf", VELHA.criadoEm!), doc("att-cnd", "CND Bruno.pdf", MEIO.criadoEm!)];

  it.each(["anexo", "contrato"])("'o contrato de locação' sem arquivo com esse nome (modelo pede %s) -> o contrato, com o aviso", async (tipo) => {
    pasta = duas();
    const turno = conversa();
    chamar("enviar_documento", { numero: 1, tipo, ...(tipo === "anexo" ? { documento_ref: "arq-zzzz" } : {}) });
    dizer("");
    const r = await turno("me manda o contrato de locação", { referencias: REFS });
    expect(envios()).toHaveLength(1);
    expect(envios()[0]).toMatchObject({ tipo: "contrato" });
    expect(r.reply).toContain(CONTRATO_PELO_TIPO_ENVIADO);
  });

  it("'o contrato de locação' com o arquivo na pasta ainda não aberta -> o arquivo", async () => {
    pasta = [...duas(), doc("att-loc", "Contrato de locacao.pdf", MEIO.criadoEm!)];
    const turno = conversa();
    chamar("enviar_documento", { numero: 1, tipo: "contrato" });
    dizer("");
    await turno("me manda o contrato de locação", { referencias: REFS });
    expect(envios()).toHaveLength(1);
    expect(JSON.stringify(envios()[0])).toContain("att-loc");
  });

  async function perguntar() {
    pasta = duas();
    const turno = conversa();
    chamar("listar_documentos", { numero: 1 });
    chamar("enviar_documento", { numero: 1, tipo: "anexo", documento_ref: "arq-zzzz" });
    dizer("");
    const r = await turno("me manda a matrícula", { referencias: REFS });
    expect(r.reply).toMatch(/1\. Matricula 555\.pdf, de 12\/12\/2026 às 14:30[\s\S]*2\. Matricula 555\.pdf, de 01\/10\/2026/);
    expect(envios()).toEqual([]);
    llm.mockReset();
    return turno;
  }
  it.each([["2", "att-velha"], ["a mais recente", "att-nova"], ["a de 01/10", "att-velha"]])("duas matrículas: '%s' envia %s, mesmo sem o modelo chamar", async (t, id) => {
    const turno = await perguntar();
    dizer("Enviei ✅");
    await turno(t);
    expect(envios()).toHaveLength(1);
    expect(JSON.stringify(envios()[0])).toContain(id);
  });
  it("o modelo aponta a outra cópia -> sai a que a pessoa escolheu", async () => {
    const turno = await perguntar();
    chamar("enviar_documento", { numero: 1, tipo: "anexo", documento_ref: "arq-zzzz" });
    dizer("");
    await turno("2");
    expect(envios()).toHaveLength(1);
    expect(JSON.stringify(envios()[0])).toContain("att-velha");
  });
  it("o modelo pede dois envios junto -> sai só a cópia escolhida", async () => {
    const turno = await perguntar();
    llm.mockResolvedValueOnce({ text: "", toolCalls: ["arq-zzzz", "arq-yyyy"].map((documento_ref) => ({ name: "enviar_documento", args: { numero: 1, tipo: "anexo", documento_ref } })), usage: uso } as never);
    dizer("");
    await turno("2");
    expect(envios()).toHaveLength(1);
    expect(JSON.stringify(envios()[0])).toContain("att-velha");
  });
  it("dois negócios: 'o contrato de locação da Paula' não manda o arquivo do Bruno", async () => {
    const turno = conversa();
    const refs = { ...REFS, itens: [...REFS.itens, { n: 2, tipo: "negocio", id: "negocio-id-2", rotulo: "Cód 21700 - Paula Reis" }, { n: 3, tipo: "documento", id: "att-bruno", rotulo: "Contrato de locacao.pdf", ref: "arq-brun", pai: "negocio-id-1" }] };
    pasta = [];
    chamar("enviar_documento", { numero: 1, tipo: "anexo", documento_ref: "arq-brun" });
    dizer("");
    await turno("me manda o contrato de locação da Paula", { referencias: refs });
    expect(JSON.stringify(envios())).not.toContain("att-bruno");
    expect(JSON.stringify(envios())).not.toContain("negocio-id-1");
  });
  it.each(["me manda a matrícula da Paula", "me manda o aditivo do contrato da Paula"])("pasta da Paula vazia e o modelo aponta o arquivo do Bruno: '%s' não envia", async (t) => {
    for (const numero of [1, 2]) {
      pasta = [];
      const turno = conversa();
      const refs = { ...REFS, itens: [...REFS.itens, { n: 2, tipo: "negocio", id: "negocio-id-2", rotulo: "Cód 21700 - Paula Reis" }, { n: 3, tipo: "documento", id: "att-bruno", rotulo: "Matricula 555.pdf", ref: "arq-brun", pai: "negocio-id-1" }] };
      chamar("enviar_documento", { numero, tipo: "anexo", documento_ref: "arq-brun" });
      dizer("");
      const r = await turno(t, { referencias: refs });
      expect(envios()).toEqual([]);
      expect(r.reply).toMatch(/Não encontrei/);
    }
  });
  it("'o RG da Paula do negócio 1' com 'RG Paula.pdf' no negócio 1 -> sai esse arquivo", async () => {
    const turno = conversa();
    const refs = { ...REFS, itens: [...REFS.itens, { n: 2, tipo: "negocio", id: "negocio-id-2", rotulo: "Cód 21700 - Paula Reis" }, { n: 3, tipo: "documento", id: "att-rgb", rotulo: "RG Paula.pdf", ref: "arq-rgbb", pai: "negocio-id-1" }, { n: 4, tipo: "documento", id: "att-rgp", rotulo: "RG.pdf", ref: "arq-rgpp", pai: "negocio-id-2" }] };
    chamar("enviar_documento", { numero: 1, tipo: "anexo", documento_ref: "arq-rgbb" });
    dizer("");
    await turno("me manda o RG da Paula do negócio 1", { referencias: refs });
    expect(JSON.stringify(envios())).toContain("att-rgb");
    expect(JSON.stringify(envios())).not.toContain("att-rgp");
  });
  it("'a matrícula nº 2 da Paula': o 2 é do arquivo dela, não do negócio 2", async () => {
    const turno = conversa();
    const refs = { ...REFS, itens: [{ n: 1, tipo: "negocio", id: "negocio-paula", rotulo: "Cód 21700 - Paula Reis" }, { n: 2, tipo: "negocio", id: "negocio-bruno", rotulo: NEGOCIO }, { n: 3, tipo: "documento", id: "att-dela", rotulo: "Matricula 2.pdf", ref: "arq-dexa", pai: "negocio-paula" }, { n: 4, tipo: "documento", id: "att-dele", rotulo: "Matricula Paula.pdf", ref: "arq-dexe", pai: "negocio-bruno" }] };
    chamar("enviar_documento", { numero: 1, tipo: "anexo", documento_ref: "arq-dexa" });
    dizer("");
    await turno("me manda a matrícula nº 2 da Paula", { referencias: refs });
    expect(JSON.stringify(envios())).toContain("att-dela");
    expect(JSON.stringify(envios())).not.toContain("att-dele");
  });
  it.each(["me manda a matrícula nº 2", "me manda a matrícula número 2"])("'%s' sem citar negócio: não sai a do negócio 2", async (t) => {
    const turno = conversa();
    const refs = { ...REFS, itens: [{ n: 1, tipo: "negocio", id: "negocio-paula", rotulo: "Cód 21700 - Paula Reis" }, { n: 2, tipo: "negocio", id: "negocio-bruno", rotulo: NEGOCIO }, { n: 3, tipo: "documento", id: "att-dela1", rotulo: "Matricula 1.pdf", ref: "arq-dexa", pai: "negocio-paula" }, { n: 4, tipo: "documento", id: "att-dela2", rotulo: "Matricula 2.pdf", ref: "arq-dexb", pai: "negocio-paula" }, { n: 5, tipo: "documento", id: "att-dele", rotulo: "Matricula.pdf", ref: "arq-dexe", pai: "negocio-bruno" }] };
    chamar("enviar_documento", { numero: 1, tipo: "anexo", documento_ref: "arq-dexb" });
    dizer("");
    await turno(t, { referencias: refs });
    expect(JSON.stringify(envios())).not.toContain("att-dele\"");
    expect(JSON.stringify(envios())).not.toContain("negocio-bruno");
  });
  it.each([
    ["Contrato de locacao 2.pdf", "número 2", {}, "1", "att-dela"], ["Locacao apto 2.pdf", "número 2", {}, "2", "negocio-bruno"],
    ["Contrato de locacao 2.pdf", "número 2", { documento_ref: "arq-dexa" }, "1", "att-dela"], ["Contrato de locacao 2.pdf", "n 2", {}, "2", "negocio-bruno"],
  ])("'%s' da Paula, o Bruno no item 2 e 'o contrato de locação %s' (modelo: %j) -> pergunta de quem é", async (nome, numero, ref, resposta, esperado) => {
    const turno = conversa();
    const refs = { ...REFS, itens: [{ n: 1, tipo: "negocio", id: "negocio-paula", rotulo: "Cód 21700 - Paula Reis" }, { n: 2, tipo: "negocio", id: "negocio-bruno", rotulo: NEGOCIO }, { n: 3, tipo: "documento", id: "att-dela", rotulo: nome, ref: "arq-dexa", pai: "negocio-paula" }, { n: 4, tipo: "documento", id: "att-laudo", rotulo: "Laudo de locacao.pdf", ref: "arq-dexb", pai: "negocio-paula" }] };
    chamar("enviar_documento", { numero: 2, tipo: "anexo", ...ref });
    dizer("");
    const r = await turno(`me manda o contrato de locação ${numero}`, { referencias: refs });
    expect(envios()).toHaveLength(0);
    expect(r.reply).toContain("De qual negócio");
    escopo.mockClear();
    chamar("enviar_documento", { numero: Number(resposta), tipo: "contrato" });
    dizer("");
    await turno(resposta);
    expect(JSON.stringify(envios())).toContain(esperado);
  });
  it("cópias do Bruno na pergunta e 'a matrícula da Paula' -> não encontrei, sem enviar", async () => {
    const turno = await perguntar();
    dizer("");
    const r = await turno("a matrícula da Paula");
    expect(envios()).toEqual([]);
    expect(r.reply).not.toMatch(/Mais de um arquivo combina/);
  });
  it("'1 e 2' pergunta de novo com a mesma lista; '2' depois ainda vale", async () => {
    const turno = await perguntar();
    const r = await turno("1 e 2");
    expect(r.reply).toMatch(/Não entendi qual[\s\S]*1\. Matricula/);
    expect(envios()).toEqual([]);
    dizer("");
    await turno("2");
    expect(JSON.stringify(envios())).toContain("att-velha");
  });
  it("outro assunto não envia nada", async () => {
    const turno = await perguntar();
    dizer("De nada!");
    await turno("obrigado, era só isso");
    expect(envios()).toEqual([]);
  });
});
