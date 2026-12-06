import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * Fix 2, rodada 2/5 do aceite em staging: "Me manda o aditivo do contrato do negócio Carlos QA Almeida" mandava o PDF do
 * contrato PRINCIPAL nas 3 de 3 tentativas. O modelo chamava `enviar_documento` com `tipo: "contrato"`, e a régua
 * "só a referência nua leva o contrato" (`pedeSoOContrato`) só valia para o tipo `anexo`.
 *
 * Agora o contrato qualificado como OUTRO arquivo ("aditivo do contrato", "contrato de financiamento", "minuta",
 * "versão anterior") nunca sai pelo tipo `contrato`, qualquer que seja o caminho (pedido novo, confirmação curta,
 * resposta numerada ao "de qual negócio"): segue a régua de anexo (arquivo de nome casado, ou pergunta, ou lista).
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
vi.mock("@/lib/acao", async (orig) => ({
  ...(await orig<typeof import("@/lib/acao")>()),
  executarAcao: vi.fn().mockResolvedValue({ status: 500, body: {} }),
}));
vi.mock("@/lib/llm", () => ({ complete: vi.fn(), DEFAULT_MODEL: "openai/gpt-5.4-nano" }));

const { decidirEnvio, qualificaOContratoComoOutroArquivo, pedeSoOContrato } = await import("../ancora-do-envio");
const { buildGraph, RESET_DO_TURN } = await import("../graph");
const { MemorySaver } = await import("@langchain/langgraph");
const { complete } = await import("@/lib/llm");
const { fetchProfile } = await import("@/lib/cm");
const { consultarEscopo } = await import("@/lib/scope");
type Capability = import("../policy").Capability;

const llm = vi.mocked(complete);
const profile = vi.mocked(fetchProfile);
const escopo = vi.mocked(consultarEscopo);

const COM_ENVIO: Capability[] = ["deal.list", "document.list", "document.send"];
const usuario = { kind: "user" as const, orgId: "org1", userId: "u1", userName: "Olavo", orgName: "Newcore" };
const uso = { model: "x", promptTokens: 1, completionTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0, generationId: null, latencyMs: 1, success: true };

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("MAX_ROLLOUT_ORGS", JSON.stringify({ org1: ["queries"] }));
  vi.stubEnv("MAX_EXTENDED_QUERIES", "true");
  vi.stubEnv("AGENT_TRANSPORT", "log");
});
afterEach(() => vi.unstubAllEnvs());

/** Os pedidos do relatório da rodada 2 (caso 7 e variações): o contrato qualificado como OUTRO arquivo. */
const QUALIFICADOS = [
  "Me manda o aditivo do contrato do negócio Carlos QA Almeida",
  "manda o distrato",
  "quero o contrato de financiamento do negócio Carlos QA Almeida",
  "me manda a minuta do contrato",
  "me manda a versão anterior do contrato",
  "me manda o aditamento do contrato",
];
/** Os que citam "contrato" (o "distrato" sozinho nem pede o contrato: já era `contrato_nao_pedido`). */
const COM_A_PALAVRA_CONTRATO = QUALIFICADOS.filter((t) => /contrato/i.test(t));

/** Pedidos que o prefiltro de ofertas não leva ao `enviar_documento` (a chamada do modelo nem seria autorizada). */
const SEM_OFERTA_DE_ENVIO = ["manda o distrato", "me manda a minuta do contrato"];

const NUS = [
  "Me manda o PDF do último contrato enviado para assinatura do negócio Costa e Cancilleri (negócio 21624)",
  "Cód 21658 - Marcia Kamisaki - (Centro) Quero o pdf deste contrato",
  "Quero o pdf deste contrato",
  "o contrato assinado",
  "o contrato do negócio 21658",
];
/** Os mesmos com o verbo do pedido (é o que liga o envio no grafo). */
const NUS_NO_GRAFO: [string, string][] = [["me manda o contrato assinado", "Cód 1 - Carlos QA Almeida"], ["me manda o contrato do negócio 21658", "Cód 21658 - Marcia Kamisaki"]];

const ADITIVO = { ref: "arq-aaaa", nome: "Aditivo ao contrato.pdf", categoria: null, pai: "n1", negocio: "Carlos QA Almeida" };
const MATRICULA = { ref: "arq-bbbb", nome: "Matricula.pdf", categoria: "matricula", pai: "n1", negocio: "Carlos QA Almeida" };
const ROTULOS = ["Cód 1 - Carlos QA Almeida"];

// ─── a régua, pura ──────────────────────────────────────────────────────────

describe("qualificaOContratoComoOutroArquivo — uma régua só com pedeSoOContrato", () => {
  it.each(COM_A_PALAVRA_CONTRATO)("qualifica: %s", (texto) => {
    expect(qualificaOContratoComoOutroArquivo(texto)).toBe(true);
    expect(pedeSoOContrato(texto)).toBe(false);
  });
  it.each(NUS)("não qualifica o pedido nu: %s", (texto) => {
    expect(qualificaOContratoComoOutroArquivo(texto)).toBe(false);
    expect(pedeSoOContrato(texto)).toBe(true);
  });
});

describe("decidirEnvio com tipo `contrato` do modelo", () => {
  const sem = { refDoModelo: null, rotulosDeNegocio: ROTULOS } as const;

  it.each(COM_A_PALAVRA_CONTRATO)("qualificado, pasta sem lista: nunca contrato (lista a pasta): %s", (texto) => {
    const d = decidirEnvio({ texto, tipo: "contrato", arquivos: [], ...sem });
    expect(d).not.toMatchObject({ acao: "enviar", tipo: "contrato" });
    expect(d.acao).toBe("sem_lista");
  });

  it.each(COM_A_PALAVRA_CONTRATO)("qualificado, pasta com lista que não casa: pergunta qual: %s", (texto) => {
    const d = decidirEnvio({ texto, tipo: "contrato", arquivos: [MATRICULA], ...sem });
    expect(d.acao).toBe("perguntar");
  });

  it("'aditivo' casa o nome de um arquivo da pasta: sai ESSE anexo, nunca o contrato", () => {
    const d = decidirEnvio({ texto: QUALIFICADOS[0]!, tipo: "contrato", arquivos: [ADITIVO, MATRICULA], ...sem });
    expect(d).toMatchObject({ acao: "enviar", tipo: "anexo", ref: ADITIVO.ref });
  });

  it.each(COM_A_PALAVRA_CONTRATO)("o mesmo texto com tipo `anexo` (já valia) segue sem enviar o contrato: %s", (texto) => {
    const d = decidirEnvio({ texto, tipo: "anexo", arquivos: [MATRICULA], ...sem, relatorioDaPasta: false });
    expect(d).not.toMatchObject({ acao: "enviar", tipo: "contrato" });
  });

  it.each(NUS)("os positivos não regridem (contrato enviado): %s", (texto) => {
    const d = decidirEnvio({ texto, tipo: "contrato", arquivos: [], refDoModelo: null, rotulosDeNegocio: ["Cód 21658 - Marcia Kamisaki - (Centro)", "Costa e Cancilleri"] });
    expect(d).toMatchObject({ acao: "enviar", tipo: "contrato" });
  });

  it("com tipo `anexo`, a palavra de versão sozinha ('a versão do contrato') também não manda o contrato principal", () => {
    const d = decidirEnvio({ texto: "me manda a versão do contrato", tipo: "anexo", arquivos: [], ...sem, relatorioDaPasta: false });
    expect(d).not.toMatchObject({ acao: "enviar", tipo: "contrato" });
  });
});

// ─── no grafo ───────────────────────────────────────────────────────────────

let n = 0;
async function turno(app: unknown, texto: string, thread: string, extra: Record<string, unknown> = {}) {
  return (app as { invoke: (s: unknown, c: unknown) => Promise<Record<string, unknown>> }).invoke(
    { ...RESET_DO_TURN, inbound: { fromPhone: "+5511999990000", text: texto, messageId: `r2_${++n}`, orgId: "org1", receivedAt: new Date().toISOString() }, identity: usuario, ...extra },
    { configurable: { thread_id: thread } }
  );
}
const politica = (...caps: string[]) =>
  profile.mockResolvedValue({ enabled: true, model: "x", maxPolicy: { byRole: { admin: caps } } } as never);
const TOKEN =
  Buffer.from(JSON.stringify({ oid: "o", uid: "u", did: "d", t: "contrato", aid: "att:a", v: 2, exp: 1_797_000_000, pad: "x".repeat(140) })).toString("base64url") +
  ".k3J-9_xQmT7vB2nLw0aYpZ4cR8dFhS1uE6gXoKiN5Vs";
const itemDeEnvio = (tipo: string, nome: string) => ({
  tipo, nome, mime: "application/pdf", tamanho_bytes: 183_204, versao: tipo === "contrato" ? 2 : null,
  link_assinado: `https://staging.imobpro.ia.br/api/public/max-documento?t=${TOKEN}`, expira_em: "2026-12-04T20:10:00.000Z",
});
const enviosAoCM = () => escopo.mock.calls.filter((c) => (c[0] as { verb: string }).verb === "document.send");
const enviosDeContrato = () => enviosAoCM().filter((c) => (c[0] as { args?: { tipo?: string } }).args?.tipo === "contrato");
const referenciasCom = (rotulos: string[], documentos: { ref: string; rotulo: string; pai: string }[] = []) => ({
  criadoEm: Date.now(),
  turno: "m_anterior",
  itens: [
    ...rotulos.map((rotulo, i) => ({ n: i + 1, tipo: "negocio" as const, id: `negocio-id-${i + 1}`, rotulo })),
    ...documentos.map((d, i) => ({ n: 100 + i, tipo: "documento" as const, id: `doc-id-${i + 1}`, rotulo: d.rotulo, ref: d.ref, pai: d.pai })),
  ],
});
function servidor(aoEnviar: (tipo: string) => unknown = (t) => itemDeEnvio(t, "Arquivo.pdf")) {
  escopo.mockImplementation((async (p: { verb: string; args?: { tipo?: string } }) =>
    p.verb === "document.send" ? { items: [aoEnviar(p.args?.tipo ?? "")], truncated: false } : { items: [], truncated: false }) as never);
}
const modeloChama = (...chamadas: { name: string; args: Record<string, unknown> }[]) =>
  llm.mockResolvedValueOnce({ text: "", toolCalls: chamadas, usage: uso } as never);
const novoApp = () => buildGraph().compile({ checkpointer: new MemorySaver() });

describe("no grafo — o modelo chama enviar_documento tipo `contrato` com pedido qualificado", () => {
  it.each(QUALIFICADOS)("o contrato principal NÃO sai: %s", async (texto) => {
    politica(...COM_ENVIO);
    servidor();
    modeloChama({ name: "enviar_documento", args: { numero: 1, tipo: "contrato" } });
    llm.mockResolvedValue({ text: "Qual arquivo?", toolCalls: [], usage: uso } as never);
    await turno(novoApp(), texto, `q-${n}`, { referencias: referenciasCom(["Cód 1 - Carlos QA Almeida"]) });
    // O envio foi oferecido ao modelo (o teste não é vazio), salvo nos dois pedidos que o prefiltro de ofertas não liga
    // ("distrato" sem a palavra contrato, "minuta"): aí a chamada nem é autorizada. Em todos o contrato principal não sai.
    const oferecidas = ((llm.mock.calls[0]?.[0].tools ?? []) as { name: string }[]).map((t) => t.name);
    if (SEM_OFERTA_DE_ENVIO.includes(texto)) expect(oferecidas).not.toContain("enviar_documento");
    else expect(oferecidas).toContain("enviar_documento");
    expect(enviosDeContrato()).toHaveLength(0);
    expect(enviosAoCM()).toHaveLength(0);
  });

  it.each(QUALIFICADOS)("os mesmos com tipo `anexo` seguem sem contrato: %s", async (texto) => {
    politica(...COM_ENVIO);
    servidor();
    modeloChama({ name: "enviar_documento", args: { numero: 1, tipo: "anexo" } });
    llm.mockResolvedValue({ text: "Qual arquivo?", toolCalls: [], usage: uso } as never);
    await turno(novoApp(), texto, `a-${n}`, { referencias: referenciasCom(["Cód 1 - Carlos QA Almeida"]) });
    expect(enviosDeContrato()).toHaveLength(0);
  });

  it("o arquivo da pasta cujo nome casa 'aditivo' sai como ANEXO, nunca o contrato (caso 7 do aceite)", async () => {
    politica(...COM_ENVIO);
    servidor((t) => itemDeEnvio(t, "Aditivo ao contrato.pdf"));
    modeloChama({ name: "enviar_documento", args: { numero: 1, tipo: "contrato" } });
    llm.mockResolvedValue({ text: "ok", toolCalls: [], usage: uso } as never);
    await turno(novoApp(), "Me manda o aditivo do contrato do negócio Carlos QA Almeida", "q-aditivo", {
      referencias: referenciasCom(["Cód 1 - Carlos QA Almeida"], [{ ref: "arq-aaaa", rotulo: "Aditivo ao contrato.pdf", pai: "negocio-id-1" }, { ref: "arq-bbbb", rotulo: "Matricula.pdf", pai: "negocio-id-1" }]),
    });
    expect(enviosDeContrato()).toHaveLength(0);
    expect(enviosAoCM()).toHaveLength(1);
    expect(enviosAoCM()[0]![0]).toMatchObject({ args: { negocio_id: "negocio-id-1", tipo: "anexo", documento_id: "doc-id-1" } });
  });

  it("duas voltas: 'me manda o aditivo do contrato do negócio X' -> o Max pergunta -> 'Si' -> o contrato principal NÃO sai", async () => {
    politica(...COM_ENVIO);
    servidor();
    const app = novoApp();
    const refs = { referencias: referenciasCom(["Cód 1 - Carlos QA Almeida"]) };
    llm.mockResolvedValue({ text: "Consigo sim. Quer o PDF do contrato do negócio 1?", toolCalls: [], usage: uso } as never);
    await turno(app, "me manda o aditivo do contrato do negócio 1", "duas-voltas", refs);
    expect(enviosAoCM()).toHaveLength(0);

    llm.mockReset();
    modeloChama({ name: "enviar_documento", args: { numero: 1, tipo: "contrato" } });
    llm.mockResolvedValue({ text: "Qual arquivo?", toolCalls: [], usage: uso } as never);
    await turno(app, "Si", "duas-voltas");
    expect(enviosDeContrato()).toHaveLength(0);
    expect(enviosAoCM()).toHaveLength(0);
  });

  it("resposta numerada ao 'de qual negócio': o pedido guardado é o do aditivo e o contrato principal NÃO sai", async () => {
    politica(...COM_ENVIO);
    servidor();
    const app = novoApp();
    const refs = { referencias: referenciasCom(["Cód 1 - Carlos Souza", "Cód 2 - Carlos QA Almeida"]) };
    modeloChama({ name: "enviar_documento", args: { numero: 1, tipo: "contrato" } });
    llm.mockResolvedValue({ text: "Qual deles?", toolCalls: [], usage: uso } as never);
    const r = await turno(app, "me manda o aditivo do contrato do Carlos", "numerada", refs);
    expect(String(r.reply)).toMatch(/De qual neg[óo]cio/);
    expect(enviosAoCM()).toHaveLength(0);

    llm.mockReset();
    modeloChama({ name: "enviar_documento", args: { numero: 2, tipo: "contrato" } });
    llm.mockResolvedValue({ text: "Qual arquivo?", toolCalls: [], usage: uso } as never);
    await turno(app, "2", "numerada");
    expect(enviosDeContrato()).toHaveLength(0);
    expect(enviosAoCM()).toHaveLength(0);
  });

  it.each<[string, string]>([
    ["Me manda o PDF do último contrato enviado para assinatura do negócio 1", "Cód 1 - Carlos QA Almeida"],
    ["Quero o pdf deste contrato", "Cód 1 - Carlos QA Almeida"],
    ...NUS_NO_GRAFO,
  ])("positivo que não regride, tipo `contrato`: %s", async (texto, rotulo) => {
    politica(...COM_ENVIO);
    servidor((t) => itemDeEnvio(t, "Contrato.pdf"));
    modeloChama({ name: "enviar_documento", args: { numero: 1, tipo: "contrato" } });
    llm.mockResolvedValue({ text: "ok", toolCalls: [], usage: uso } as never);
    await turno(novoApp(), texto, `pos-${n}`, { referencias: referenciasCom([rotulo]) });
    expect(enviosDeContrato()).toHaveLength(1);
    expect(enviosDeContrato()[0]![0]).toMatchObject({ args: { negocio_id: "negocio-id-1", tipo: "contrato" } });
  });

  it("inércia: sem document.send na política nada é enviado, qualificado ou não", async () => {
    politica("deal.list", "document.list");
    servidor();
    llm.mockResolvedValue({ text: "ok", toolCalls: [{ name: "enviar_documento", args: { numero: 1, tipo: "contrato" } }], usage: uso } as never);
    await turno(novoApp(), "me manda o aditivo do contrato", "inercia", { referencias: referenciasCom(["Cód 1 - Carlos QA Almeida"]) });
    expect(enviosAoCM()).toHaveLength(0);
  });
});
