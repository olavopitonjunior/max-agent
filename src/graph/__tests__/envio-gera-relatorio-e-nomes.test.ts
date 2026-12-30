import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { VETOR_DOCUMENT_SEND_USER } from "./documentos-envio-vectors";

/**
 * Newton em produção, 30/12/2026 (nomes trocados por fictícios):
 *  - "gera o relatório de certidões do negócio X e me manda" virava "não encontrei esse documento na pasta";
 *  - "me manda o antecedentes criminais do negócio X" e "me manda a receita federal cpf…" não ofereciam
 *    `enviar_documento` (nomes fora do vocabulário): sem a ferramenta, o modelo ficava pedindo confirmação.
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

const { comoPedidoDeEnvio, decidirEnvio } = await import("../ancora-do-envio");
const { respostaAoEnvioEmAberto } = await import("../ancora-do-envio");
const { pedeEnvio } = await import("../fluxos");
const { ehConfirmacaoCurta, ferramentasDoTurno, pedidoQueAbreOEnvio } = await import("../tools");
const { buildSystemPrompt } = await import("../prompt");
const { buildGraph, RESET_DO_TURN } = await import("../graph");
const { MemorySaver } = await import("@langchain/langgraph");
const { complete } = await import("@/lib/llm");
const { fetchProfile } = await import("@/lib/cm");
const { consultarEscopo } = await import("@/lib/scope");
const llm = vi.mocked(complete);
const escopo = vi.mocked(consultarEscopo);

const NEGOCIO = "Cód 21000 - Bruno Teste";
const ARQUIVOS = ["Relatorio_certidoes_ab12.pdf", "antecedentes_criminais_pf_emit_1000000000001.pdf", "receita_federal_cpf_1000000000002.pdf", "Matricula 555.pdf"].map(
  (nome, i) => ({ ref: `arq-${"abcd"[i]!.repeat(4)}`, nome, categoria: null, pai: "n1", negocio: NEGOCIO })
);
const decidir = (texto: string, tipo: "anexo" | "certidoes_relatorio" = "certidoes_relatorio") =>
  decidirEnvio({ texto, tipo, refDoModelo: null, arquivos: ARQUIVOS, rotulosDeNegocio: [NEGOCIO], negocioCitado: "n1" });

beforeEach(() => {
  vi.clearAllMocks();
  llm.mockReset();
  vi.stubEnv("MAX_ROLLOUT_ORGS", JSON.stringify({ org1: ["queries"] }));
  vi.stubEnv("MAX_EXTENDED_QUERIES", "true");
});
afterEach(() => vi.unstubAllEnvs());

const oferta = (texto: string) =>
  ferramentasDoTurno({ policy: ["deal.list", "document.list", "document.send"], texto, identity: { kind: "user", orgId: "org1", userId: "u", orgName: "x" } } as never).entradas.map((e) => e.nome);

describe("'gera o relatório de certidões' vale como 'me manda o relatório'", () => {
  it.each([
    "gera o relatório de certidões do negócio 21000 e me manda",
    "gera o relatório de certidões do 21000",
    "Gere o relatório das certidões, por favor",
    "pode gerar um relatório de certidões do negócio 21000?",
    "me gera o relatorio da pasta de certidões",
    "gera pra mim o relatório de certidões",
    "gera de novo o relatório de certidões",
    "gera novamente um novo relatório de certidões do 21000",
    "dá pra gerar o relatório de certidões?",
    "quero que você gere o relatório de certidões",
    "Oi Newton, gera o relatório de certidões",
  ])("%s", (t) => {
    expect(oferta(t)).toContain("enviar_documento");
    expect(pedidoQueAbreOEnvio(t)).toBe(true);
    for (const tipo of ["certidoes_relatorio", "anexo"] as const) expect(decidir(t, tipo)).toMatchObject({ acao: "enviar", tipo: "certidoes_relatorio" });
  });

  it.each(["não gera o relatório de certidões", "n gera o relatório de certidões"])("negado, não sai nada: %s", (t) => {
    expect(decidir(t).acao).not.toBe("enviar");
  });

  it.each([
    "gera o contrato do negócio 21000",
    "gera uma certidão nova",
    "gera o relatório de vendas do mês",
    "como gerar o relatório de certidões?",
    "o que falta para gerar o relatório de certidões?",
    "quem gera o relatório de certidões?",
    "quem pode gerar o relatório de certidões?",
    "o sistema gera o relatório de certidões?",
    "ele gera o relatório de certidões",
    "gera o relatório dos negócios com certidões pendentes",
  ])("não abre o envio: %s", (t) => expect(pedidoQueAbreOEnvio(t)).toBe(false));

  it("gerar o relatório E outra ação ou destinatário continua fora", () => {
    expect(pedidoQueAbreOEnvio("gera o relatório de certidões e aprova o contrato")).toBe(false);
    expect(pedidoQueAbreOEnvio("gera o relatório de certidões e manda para o comprador")).toBe(false);
    for (const t of ["gera o relatório de certidões e manda pro cliente", "gera o relatório de certidões. manda pro cliente", "gera o relatório de certidões e envia à Paula"])
      expect(decidir(t).acao).not.toBe("enviar");
  });

  it("o prompt abre a exceção só para o relatório de certidões", () => {
    const p = buildSystemPrompt({ orgName: "Org", hits: [], envioDeDocumento: true } as never);
    expect(p).toMatch(/gerar, alterar, aprovar, assinar ou enviar a outra pessoa, não envie nada e diga que isso você não faz/);
    expect(p).toMatch(/"gera o relatório de certidões" é o mesmo que "me manda o relatório de certidões"/);
  });
});

describe("documento da pasta pedido pelo nome oferece o envio", () => {
  it.each([
    ["me manda o antecedentes criminais do negócio 21000", "arq-bbbb"],
    ["quero sim, manda o antecedentes criminais do 21000", "arq-bbbb"],
    ["me manda a receita federal cpf do negócio 21000", "arq-cccc"],
  ])("%s", (t, ref) => {
    expect(oferta(t)).toEqual(expect.arrayContaining(["enviar_documento", "listar_documentos"]));
    expect(pedidoQueAbreOEnvio(t)).toBe(true);
    expect(decidir(t, "anexo")).toMatchObject({ acao: "enviar", tipo: "anexo", ref });
  });
  it.each(["me manda o imposto de renda", "me envia o holerite", "quero o alvará", "manda a apólice"])("'%s' também", (t) => expect(oferta(t)).toContain("enviar_documento"));
  it.each(["me passa o cpf do Bruno", "a receita federal mudou alguma regra?", "como tiro antecedentes criminais?"])("'%s' não", (t) => expect(oferta(t)).not.toContain("enviar_documento"));
  it("com a pergunta aberta, 'gera o relatório' é pedido novo, não o anexo listado", () => {
    for (const t of ["gera o relatório de certidões", "me manda o relatório de certidões"])
      expect(respostaAoEnvioEmAberto(t, ARQUIVOS, [NEGOCIO])).toEqual({ acao: "fora" });
  });
  it("documento só comentado não rouba o envio da proposta para assinatura", () => {
    for (const t of ["envia a da Letícia pra assinatura, a apólice já saiu", "pode enviar pra assinatura, o holerite já chegou", "o cliente mandou o holerite, pode enviar pra assinatura", "envia pra assinatura, já mandei a apólice", "envia pra assinatura depois da apólice"])
      expect(pedeEnvio(t, { envioDeDocumento: true })).toBe(pedeEnvio(t));
    expect(pedeEnvio("envia a da Letícia pra assinatura, a apólice já saiu", { envioDeDocumento: true })).toBe(true);
    expect(pedeEnvio("me manda o holerite", { envioDeDocumento: true })).toBe(false);
  });
  it("contrato e outro documento juntos: pergunta, não manda o contrato", () => {
    expect(decidir("me manda o contrato e o holerite", "anexo").acao).toBe("perguntar");
  });
  it("'pode enviar esse' não herda o pedido anterior: 'esse' pode ser outro arquivo que o Max ofereceu", () => {
    for (const t of ["pode enviar esse", "quero esse", "esse"]) expect(ehConfirmacaoCurta(t)).toBe(false);
  });
  it("frase repetitiva não trava a leitura do pedido", () => {
    const t0 = Date.now();
    for (const p of ["quero que voce ", "me pode a ", "gera de novo ", "gera o relatorio de certidoes ", "da pra "]) comoPedidoDeEnvio(p.repeat(1500));
    expect(Date.now() - t0).toBeLessThan(2000);
  });
});

describe("no grafo", () => {
  const uso = { model: "x", promptTokens: 1, completionTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0, generationId: null, latencyMs: 1, success: true };
  const identity = { orgId: "org1", orgName: "Demo", kind: "user" as const, userId: "u1", userName: "Admin" };
  const chamar = (name: string, args: Record<string, unknown>) => llm.mockResolvedValueOnce({ text: "", toolCalls: [{ name, args }], usage: uso } as never);
  const envios = () => escopo.mock.calls.map((c) => c[0] as { verb: string; args: unknown }).filter((c) => c.verb === "document.send").map((c) => c.args);
  const run = (text: string) =>
    buildGraph().compile({ checkpointer: new MemorySaver() }).invoke(
      {
        ...RESET_DO_TURN, identity,
        inbound: { fromPhone: "+5511999990000", text, messageId: "m1", orgId: "org1", receivedAt: new Date().toISOString() },
        referencias: { criadoEm: Date.now(), turno: "m0", itens: [{ n: 1, tipo: "negocio", id: "negocio-id-1", rotulo: NEGOCIO }] },
      } as never,
      { configurable: { thread_id: "t" } }
    );
  beforeEach(() => {
    vi.mocked(fetchProfile).mockResolvedValue({ enabled: true, model: "x", maxPolicy: { byRole: { admin: ["deal.list", "document.list", "document.send"] } } } as never);
    escopo.mockImplementation((async (p: { verb: string }) =>
      p.verb === "document.list"
        ? { items: ARQUIVOS.map((a, i) => ({ id: `att-${i}`, origem: "anexo", nome: a.nome, categoria: null, versao: null, criadoEm: "2026-10-17T09:00:00.000Z", link: "/deals/deal-1?tab=anexos" })), truncated: false }
        : p.verb === "document.send"
          ? { items: [{ ...JSON.parse(VETOR_DOCUMENT_SEND_USER).items[0], tipo: "anexo", nome: "Arquivo.pdf", versao: null }], truncated: false }
          : { items: [], truncated: false }) as never);
    llm.mockResolvedValue({ text: "", toolCalls: [], usage: uso } as never);
  });

  it("'gera o relatório de certidões do negócio 21000 e me manda' sai como relatório", async () => {
    chamar("enviar_documento", { numero: 1, tipo: "certidoes_relatorio" });
    await run("gera o relatório de certidões do negócio 21000 e me manda");
    expect(envios()).toEqual([expect.objectContaining({ tipo: "certidoes_relatorio" })]);
  });

  it("'me manda a receita federal cpf do negócio 21000' envia o arquivo, uma vez", async () => {
    chamar("enviar_documento", { numero: 1, tipo: "anexo" });
    await run("me manda a receita federal cpf do negócio 21000");
    expect(envios()).toEqual([expect.objectContaining({ tipo: "anexo" })]);
  });
});
