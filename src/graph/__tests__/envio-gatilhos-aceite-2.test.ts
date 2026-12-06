import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * Rodada de aceite em STAGING com as frases reais de produção (05/12/2026), depois do fix 1: quatro falhas restantes.
 *
 *  F1  "Carlos QA Almeida (negócio 1) Quero o pdf deste contrato" caía na continuidade de PROPOSTA (`pedeContinuidade`).
 *  F2  "Me manda as certidões e o relatório do negócio Paula Reis" sempre perguntava "De qual negócio é o documento?"
 *      (a trava de vários negócios listava TODOS os negócios do mapa, sem número) e nada saía.
 *  F3  O contrato pedido como contrato: o modelo listava documentos antes de achar o negócio, ou tratava "PDF do
 *      contrato" como anexo da pasta.
 *  F4  O negócio citado pelo nome ou pelo código do título: com mais de um candidato o agente lista os candidatos
 *      NUMERADOS; com um só (o nome mais completo, ou o código), segue.
 *
 * Tudo vale SÓ com `document.send` na política: sem ele o comportamento é o de antes (testes de inércia).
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

const { pedeContinuidade } = await import("../continuidade");
const { decidirEnvio, negocioNomeadoNoTexto, negociosNomeadosNoTexto } = await import("../ancora-do-envio");
const { ferramentasDoTurno, TOOLS_EXTENDIDAS } = await import("../tools");
const { buildGraph, RESET_DO_TURN } = await import("../graph");
const { MemorySaver } = await import("@langchain/langgraph");
const { complete } = await import("@/lib/llm");
const { fetchProfile } = await import("@/lib/cm");
const { executarAcao } = await import("@/lib/acao");
const { consultarEscopo } = await import("@/lib/scope");
type Capability = import("../policy").Capability;

const llm = vi.mocked(complete);
const profile = vi.mocked(fetchProfile);
const escopo = vi.mocked(consultarEscopo);
const acao = vi.mocked(executarAcao);

const F1 = "Carlos QA Almeida (negócio 1) Quero o pdf deste contrato";
const P1 = "Me manda o PDF do último contrato enviado para assinatura do negócio Costa e Cancilleri (negócio 21624)";
const P2 = "Cód 21658 - Marcia Kamisaki - (Centro) Quero o pdf deste contrato";
const P3 = "Me manda as certidões e o relatório do negócio Paula Reis";
const COM_ENVIO: Capability[] = ["deal.list", "document.list", "document.send"];
const SEM_ENVIO: Capability[] = ["deal.list", "document.list"];
const COM_TUDO: Capability[] = [...COM_ENVIO, "proposal.list", "proposal.send", "proposal.create", "form.create"];
const usuario = { kind: "user" as const, orgId: "org1", userId: "u1", userName: "Olavo", orgName: "Newcore" };
const uso = { model: "x", promptTokens: 1, completionTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0, generationId: null, latencyMs: 1, success: true };

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("MAX_ROLLOUT_ORGS", JSON.stringify({ org1: ["queries"] }));
  vi.stubEnv("MAX_EXTENDED_QUERIES", "true");
  vi.stubEnv("AGENT_TRANSPORT", "log");
});
afterEach(() => vi.unstubAllEnvs());

const oferta = (texto: string, policy: Capability[] = COM_ENVIO, extra: Partial<Parameters<typeof ferramentasDoTurno>[0]> = {}) =>
  ferramentasDoTurno({ policy, texto, identity: usuario, ...extra }).entradas.map((e) => e.nome);

// ─── F1: pedido de documento não é continuidade de proposta ────────────────

describe("F1 — pedeContinuidade com document.send", () => {
  it("a frase do aceite deixa de ser continuidade COM a capability, e continua sendo sem ela", () => {
    expect(pedeContinuidade(F1)).toBe(true); // o comportamento de hoje
    expect(pedeContinuidade(F1, { envioDeDocumento: false })).toBe(true);
    expect(pedeContinuidade(F1, { envioDeDocumento: true })).toBe(false);
  });

  it.each([
    "continua a proposta desse negócio",
    "converte a proposta PROP-2026-0042 em negócio",
    "quero concluir o negócio",
    "continuar a proposta da Letícia",
    "o formulário desse negócio",
    "o negócio dessa proposta assinada",
    "transforma a proposta PROP-2026-0003 em negócio",
    "quero o pdf do contrato desta proposta",
    "conclui o negócio desse cliente",
  ])("continuidade de proposta não muda com a capability: %s", (t) => {
    expect(pedeContinuidade(t, { envioDeDocumento: true })).toBe(pedeContinuidade(t));
  });

  it("no grafo, com document.send: a frase vai ao modelo com enviar_documento, sem fluxo de continuidade", async () => {
    profile.mockResolvedValue({ enabled: true, model: "x", maxPolicy: { byRole: { admin: COM_TUDO } } } as never);
    llm.mockResolvedValue({ text: "Qual negócio?", toolCalls: [], usage: uso } as never);
    const r = await turno(buildGraph().compile({ checkpointer: new MemorySaver() }), F1, "f1a");
    expect(logDe(r).some((l) => l.name === "fluxo" && l.args?.kind === "continuidade")).toBe(false);
    expect(llm).toHaveBeenCalled();
    expect(nomesDaChamada(0)).toContain("enviar_documento");
    expect(nomesDaChamada(0)).toContain("listar_negocios");
  });

  it("no grafo, SEM document.send: a continuidade de sempre pega a frase (inércia)", async () => {
    profile.mockResolvedValue({ enabled: true, model: "x", maxPolicy: { byRole: { admin: COM_TUDO.filter((c) => c !== "document.send") } } } as never);
    const r = await turno(buildGraph().compile({ checkpointer: new MemorySaver() }), F1, "f1b");
    expect(logDe(r).some((l) => l.name === "fluxo" && l.args?.kind === "continuidade")).toBe(true);
    expect(llm).not.toHaveBeenCalled();
  });

  it("'continua a proposta desse negócio' segue na continuidade/ao modelo como antes, com a capability", async () => {
    profile.mockResolvedValue({ enabled: true, model: "x", maxPolicy: { byRole: { admin: COM_TUDO } } } as never);
    llm.mockResolvedValue({ text: "ok", toolCalls: [], usage: uso } as never);
    await turno(buildGraph().compile({ checkpointer: new MemorySaver() }), "continua a proposta desse negócio", "f1c");
    expect(nomesDaChamada(0)).not.toContain("enviar_documento");
  });
});

// ─── F2/F4: o negócio citado, a âncora de tipo e a pergunta numerada ───────

describe("F4 — negocioNomeadoNoTexto: o nome mais completo e o código do título", () => {
  const negocios = [
    { id: "n1", rotulo: "Cód 21658 - Marcia Kamisaki - (Centro)" },
    { id: "n2", rotulo: "Cód 21624 - Costa e Cancilleri" },
    { id: "n3", rotulo: "Cód 20001 - Costa Neto" },
    { id: "n4", rotulo: "Carlos QA Almeida" },
    { id: "n5", rotulo: "Carlos Souza" },
  ];
  it.each([
    [P2, { tipo: "um", id: "n1" }], // "Cód" não é palavra do negócio; o nome e o código apontam o n1
    [P1, { tipo: "um", id: "n2" }], // Costa casa n2 e n3, mas Cancilleri/21624 só o n2: o mais completo vence
    ["manda o contrato do negócio 21658", { tipo: "um", id: "n1" }], // só o código
    ["Carlos QA Almeida Quero o pdf deste contrato", { tipo: "um", id: "n4" }], // Carlos também casa o n5; o nome inteiro vence
    ["manda o contrato do Carlos", { tipo: "varios" }], // os dois Carlos empatam
    ["manda o contrato da Costa", { tipo: "varios" }], // os dois Costa empatam
    ["manda o contrato do negócio 1", { tipo: "nenhum" }], // "1" não é código
    ["me manda a Cód da matrícula", { tipo: "nenhum" }], // "cód" sozinho não aponta ninguém
  ] as const)("%s -> %j", (texto, esperado) => {
    expect(negocioNomeadoNoTexto(texto, negocios)).toEqual(esperado);
  });

  it("negociosNomeadosNoTexto devolve só os candidatos citados, na ordem do mapa", () => {
    expect(negociosNomeadosNoTexto("manda o contrato do Carlos", negocios).map((n) => n.id)).toEqual(["n4", "n5"]);
    expect(negociosNomeadosNoTexto("manda o contrato do negócio 21658", negocios).map((n) => n.id)).toEqual(["n1"]);
    expect(negociosNomeadosNoTexto("bom dia", negocios)).toEqual([]);
  });

  it("negócios com o MESMO rótulo continuam empatados (não há como escolher por nome)", () => {
    const tres = ["a", "b", "c"].map((id) => ({ id, rotulo: "Paula Reis / Marcos Lima" }));
    expect(negocioNomeadoNoTexto(P3, tres)).toEqual({ tipo: "varios" });
    expect(negociosNomeadosNoTexto(P3, tres).map((n) => n.id)).toEqual(["a", "b", "c"]);
  });
});

describe("F2 — 'as certidões e o relatório' é a pasta (o ZIP traz o relatório)", () => {
  const decidir = (texto: string, tipo: "certidoes_zip" | "certidoes_relatorio" | "certidoes_link" = "certidoes_zip") =>
    decidirEnvio({ texto, tipo, refDoModelo: null, arquivos: [], rotulosDeNegocio: ["Paula Reis / Marcos Lima"] });

  it.each(["certidoes_zip", "certidoes_relatorio"] as const)("P3 com o tipo %s do modelo -> ZIP", (tipo) => {
    expect(decidir(P3, tipo)).toMatchObject({ acao: "enviar", tipo: "certidoes_zip" });
  });

  it.each([
    "manda as certidões com o relatório do negócio Paula Reis",
    "manda o relatório e as certidões do Paula Reis",
    "manda as certidões, o relatório",
    "me manda todas as certidões e o relatório",
  ])("outras ligações das duas coisas também são a pasta: %s", (texto) => {
    expect(decidir(texto, "certidoes_relatorio")).toMatchObject({ acao: "enviar", tipo: "certidoes_zip" });
  });

  it.each([
    "me manda o relatório das certidões do negócio Paula Reis",
    "manda o relatório que fica na pasta de certidões",
    "manda o relatório de certidões",
    "quero o relatório da pasta de certidões",
  ])("só o relatório continua sendo o relatório: %s", (texto) => {
    expect(decidir(texto, "certidoes_relatorio")).toMatchObject({ acao: "enviar", tipo: "certidoes_relatorio" });
  });

  it("'o zip e o relatório' (dois arquivos nomeados) continua perguntando qual primeiro", () => {
    expect(decidir("manda o zip e o relatório das certidões")).toMatchObject({ acao: "perguntar", pergunta: "um_por_vez" });
  });

  it("o link continua sendo o link", () => {
    expect(decidir("manda o link das certidões do negócio Paula Reis", "certidoes_link")).toMatchObject({ acao: "enviar", tipo: "certidoes_link" });
  });
});

// ─── F3: a oferta ──────────────────────────────────────────────────────────

describe("F3 — o contrato pedido como contrato não oferece listar_documentos", () => {
  it.each([F1, P1, P2, "Quero o contrato assinado deste negócio", "me manda o contrato do negócio 21658", "quero o pdf deste contrato"])(
    "com document.send: %s -> enviar_documento + listar_negocios, sem listar_documentos",
    (frase) => {
      const nomes = oferta(frase);
      expect(nomes).toContain("enviar_documento");
      expect(nomes).toContain("listar_negocios");
      expect(nomes).not.toContain("listar_documentos");
    }
  );

  it.each([
    "me manda a matrícula do negócio 3",
    "manda o contrato social do João",
    "manda o contrato e o laudo do negócio 3",
    "me manda as certidões do negócio Paula Reis",
    P3,
    "manda o documento do negócio 2",
    "quero o arquivo do contrato do negócio 3",
  ])("o que pode ser anexo mantém a lista: %s", (frase) => {
    expect(oferta(frase)).toContain("listar_documentos");
  });

  it("SEM document.send a oferta é a de antes (sem enviar_documento, listar_documentos só pelas palavras de sempre)", () => {
    expect(oferta("Quero o pdf deste contrato", SEM_ENVIO)).toEqual(oferta("Quero o pdf deste contrato", SEM_ENVIO, { soOContrato: true }));
    expect(oferta("me manda o documento do contrato", SEM_ENVIO)).toContain("listar_documentos");
    expect(oferta("me manda o documento do contrato", SEM_ENVIO, { soOContrato: true })).toContain("listar_documentos");
    expect(oferta(P1, SEM_ENVIO)).not.toContain("enviar_documento");
  });

  it("o chamador pode afirmar 'só o contrato' (a confirmação 'Si' herda o pedido anterior)", () => {
    expect(oferta("Si manda o documento", COM_ENVIO, { soOContrato: true })).not.toContain("listar_documentos");
    expect(oferta("Si manda o documento", COM_ENVIO, { soOContrato: false })).toContain("listar_documentos");
  });

  it("a descrição do envio manda achar o negócio por listar_negocios (nome ou código) e o tipo do contrato nunca é anexo", () => {
    const def = TOOLS_EXTENDIDAS.find((t) => t.nome === "enviar_documento")!.def;
    expect(def.description).toMatch(/c[óo]digo do t[íi]tulo/);
    expect(def.description).toMatch(/listar_negocios/);
    const tipo = (def.parameters as { properties: { tipo: { description: string } } }).properties.tipo.description;
    expect(tipo).toMatch(/pdf do contrato/i);
    expect(tipo).toMatch(/nunca anexo/i);
  });
});

// ─── No grafo ──────────────────────────────────────────────────────────────

let n = 0;
async function turno(app: unknown, texto: string, thread: string, extra: Record<string, unknown> = {}) {
  return (app as { invoke: (s: unknown, c: unknown) => Promise<Record<string, unknown>> }).invoke(
    { ...RESET_DO_TURN, inbound: { fromPhone: "+5511999990000", text: texto, messageId: `m_${++n}`, orgId: "org1", receivedAt: new Date().toISOString() }, identity: usuario, ...extra },
    { configurable: { thread_id: thread } }
  );
}
const logDe = (r: Record<string, unknown>) => (r.toolLog ?? []) as { name: string; args?: { kind?: string; tipo?: string }; outcome: string }[];
const nomesDaChamada = (i: number) => ((llm.mock.calls[i]?.[0].tools ?? []) as { name: string }[]).map((t) => t.name);
const politica = (...caps: string[]) =>
  profile.mockResolvedValue({ enabled: true, model: "x", maxPolicy: { byRole: { admin: caps } } } as never);

const TOKEN =
  Buffer.from(JSON.stringify({ oid: "o", uid: "u", did: "d", t: "contrato", aid: "att:a", v: 2, exp: 1_797_000_000, pad: "x".repeat(140) })).toString("base64url") +
  ".k3J-9_xQmT7vB2nLw0aYpZ4cR8dFhS1uE6gXoKiN5Vs";
const itemDeEnvio = (tipo: string, nome: string) => ({
  tipo, nome, mime: tipo === "certidoes_zip" ? "application/zip" : "application/pdf", tamanho_bytes: 183_204, versao: tipo === "contrato" ? 2 : null,
  link_assinado: `https://staging.imobpro.ia.br/api/public/max-documento?t=${TOKEN}`, expira_em: "2026-12-04T20:10:00.000Z",
});
const enviosAoCM = () => escopo.mock.calls.filter((c) => (c[0] as { verb: string }).verb === "document.send");
const referenciasCom = (rotulos: string[]) => ({
  criadoEm: Date.now(),
  turno: "m_anterior",
  itens: rotulos.map((rotulo, i) => ({ n: i + 1, tipo: "negocio" as const, id: `negocio-id-${i + 1}`, rotulo })),
});
/** deal.list devolve estes negócios; document.send devolve o arquivo do tipo pedido. */
function servidor(negocios: { id: string; nome: string }[], aoEnviar: (tipo: string) => unknown = (t) => itemDeEnvio(t, "Arquivo.pdf")) {
  escopo.mockImplementation((async (p: { verb: string; args?: { tipo?: string } }) =>
    p.verb === "document.send"
      ? { items: [aoEnviar(p.args?.tipo ?? "")], truncated: false }
      : p.verb === "deal.list"
        ? { items: negocios.map((x) => ({ id: x.id, etapa: "Documentação", titulo: x.nome })), truncated: false }
        : { items: [], truncated: false }) as never);
}
const modeloChama = (...chamadas: { name: string; args: Record<string, unknown> }[]) =>
  llm.mockResolvedValueOnce({ text: "", toolCalls: chamadas, usage: uso } as never);

describe("F2 no grafo — P3 'as certidões e o relatório do negócio Paula Reis'", () => {
  it("UM negócio Paula Reis no mapa: sai o ZIP das certidões (nunca 'De qual negócio'), mesmo se o modelo pediu o relatório", async () => {
    politica(...COM_ENVIO);
    servidor([], (t) => itemDeEnvio(t, "Certidoes Paula.zip"));
    modeloChama({ name: "enviar_documento", args: { numero: 1, tipo: "certidoes_relatorio" } });
    const r = await turno(buildGraph().compile({ checkpointer: new MemorySaver() }), P3, "p3a", {
      referencias: referenciasCom(["Paula Reis / Marcos Lima", "Bruno Alves / Carla Dias"]),
    });
    expect(enviosAoCM()).toHaveLength(1);
    expect(enviosAoCM()[0][0]).toMatchObject({ verb: "document.send", args: { negocio_id: "negocio-id-1", tipo: "certidoes_zip" } });
    expect(String(r.reply)).not.toMatch(/De qual neg[óo]cio/);
    expect(String(r.reply)).toMatch(/Certidoes Paula\.zip/);
  });

  it("modelo que já pediu o ZIP: o mesmo envio", async () => {
    politica(...COM_ENVIO);
    servidor([], (t) => itemDeEnvio(t, "Certidoes Paula.zip"));
    modeloChama({ name: "enviar_documento", args: { numero: 1, tipo: "certidoes_zip" } });
    await turno(buildGraph().compile({ checkpointer: new MemorySaver() }), P3, "p3b", { referencias: referenciasCom(["Paula Reis / Marcos Lima"]) });
    expect(enviosAoCM()).toHaveLength(1);
    expect(enviosAoCM()[0][0]).toMatchObject({ args: { negocio_id: "negocio-id-1", tipo: "certidoes_zip" } });
  });

  it("TRÊS negócios com o mesmo título: a pergunta lista SÓ eles, numerados (o outro negócio do mapa não entra), e nada sai", async () => {
    politica(...COM_ENVIO);
    servidor([]);
    modeloChama({ name: "enviar_documento", args: { numero: 1, tipo: "certidoes_zip" } });
    const r = await turno(buildGraph().compile({ checkpointer: new MemorySaver() }), P3, "p3c", {
      referencias: referenciasCom(["Bruno Alves / Carla Dias", "Paula Reis / Marcos Lima", "Paula Reis / Marcos Lima", "Paula Reis / Marcos Lima"]),
    });
    expect(enviosAoCM()).toHaveLength(0);
    const reply = String(r.reply);
    expect(reply).toMatch(/De qual neg[óo]cio/);
    expect(reply).toMatch(/^2\. Paula Reis \/ Marcos Lima$/m);
    expect(reply).toMatch(/^3\. Paula Reis \/ Marcos Lima$/m);
    expect(reply).toMatch(/^4\. Paula Reis \/ Marcos Lima$/m);
    expect(reply).not.toMatch(/Bruno/);
    expect(reply).not.toMatch(/arquivos com esse nome/);
    expect(reply).toMatch(/n[úu]mero/i);
    // Sem código, sem id e sem instrução interna.
    expect(reply).not.toMatch(/arq-|negocio-id/);
  });

  it("dois negócios com títulos DIFERENTES que o texto cita: a pergunta traz os dois, com os números do mapa", async () => {
    politica(...COM_ENVIO);
    servidor([]);
    modeloChama({ name: "enviar_documento", args: { numero: 1, tipo: "contrato" } });
    const r = await turno(buildGraph().compile({ checkpointer: new MemorySaver() }), "manda o contrato do Carlos", "p3d", {
      referencias: referenciasCom(["Venda Rua A", "Cód 1 - Carlos Souza", "Cód 2 - Carlos QA Almeida"]),
    });
    expect(enviosAoCM()).toHaveLength(0);
    const reply = String(r.reply);
    expect(reply).toMatch(/^2\. Cód 1 - Carlos Souza$/m);
    expect(reply).toMatch(/^3\. Cód 2 - Carlos QA Almeida$/m);
    expect(reply).not.toMatch(/Venda Rua A/);
  });
});

describe("F3/F4 no grafo — o contrato pedido como contrato, o negócio pelo nome ou pelo código", () => {
  it("P1: listar_negocios (busca) + enviar_documento 'anexo' do nano -> o CONTRATO do negócio do código 21624", async () => {
    politica(...COM_ENVIO);
    servidor(
      [{ id: "id-costa", nome: "Cód 21624 - Costa e Cancilleri" }, { id: "id-neto", nome: "Cód 20001 - Costa Neto" }],
      (t) => itemDeEnvio(t, "Contrato de Compra e Venda.pdf")
    );
    modeloChama(
      { name: "listar_negocios", args: { busca: "Costa e Cancilleri" } },
      { name: "enviar_documento", args: { numero: 2, tipo: "anexo" } }
    );
    llm.mockResolvedValue({ text: "ok", toolCalls: [], usage: uso } as never);
    const r = await turno(buildGraph().compile({ checkpointer: new MemorySaver() }), P1, "p1");
    expect(logDe(r).some((l) => l.name === "fluxo")).toBe(false);
    expect(enviosAoCM()).toHaveLength(1);
    expect(enviosAoCM()[0][0]).toMatchObject({ args: { negocio_id: "id-costa", tipo: "contrato" } });
    expect(String(r.reply)).toMatch(/^Enviei|Aqui est/);
  });

  it("P2: pedido -> o modelo pergunta -> 'Si' envia o contrato do negócio do código 21658, uma vez", async () => {
    politica(...COM_TUDO);
    servidor(
      [{ id: "id-marcia", nome: "Cód 21658 - Marcia Kamisaki - (Centro)" }, { id: "id-outro", nome: "Cód 21659 - Outro Cliente" }],
      (t) => itemDeEnvio(t, "Contrato de Compra e Venda.pdf")
    );
    const app = buildGraph().compile({ checkpointer: new MemorySaver() });
    llm.mockResolvedValue({ text: "Consigo sim. Quer o PDF do contrato do negócio 21658?", toolCalls: [], usage: uso } as never);
    await turno(app, P2, "p2");
    expect(nomesDaChamada(0)).toContain("enviar_documento");
    expect(nomesDaChamada(0)).not.toContain("listar_documentos");
    expect(enviosAoCM()).toHaveLength(0);

    llm.mockClear();
    modeloChama(
      { name: "listar_negocios", args: { busca: "Marcia Kamisaki" } },
      { name: "enviar_documento", args: { numero: 1, tipo: "contrato" } }
    );
    llm.mockResolvedValue({ text: "ok", toolCalls: [], usage: uso } as never);
    const r = await turno(app, "Si", "p2");
    expect(nomesDaChamada(0)).toContain("enviar_documento");
    expect(nomesDaChamada(0)).not.toContain("listar_documentos");
    expect(enviosAoCM()).toHaveLength(1);
    expect(enviosAoCM()[0][0]).toMatchObject({ args: { negocio_id: "id-marcia", tipo: "contrato" } });
    expect(String(r.reply)).toMatch(/^Enviei|Aqui est/);
  });

  it("'Carlos QA Almeida' com outro Carlos na lista: o nome inteiro escolhe, sem perguntar", async () => {
    politica(...COM_ENVIO);
    servidor(
      [{ id: "id-souza", nome: "Carlos Souza" }, { id: "id-almeida", nome: "Carlos QA Almeida" }],
      (t) => itemDeEnvio(t, "Contrato.pdf")
    );
    modeloChama(
      { name: "listar_negocios", args: { busca: "Carlos" } },
      { name: "enviar_documento", args: { numero: 1, tipo: "contrato" } }
    );
    llm.mockResolvedValue({ text: "ok", toolCalls: [], usage: uso } as never);
    await turno(buildGraph().compile({ checkpointer: new MemorySaver() }), "Carlos QA Almeida Quero o pdf deste contrato", "f4a");
    expect(enviosAoCM()).toHaveLength(1);
    expect(enviosAoCM()[0][0]).toMatchObject({ args: { negocio_id: "id-almeida", tipo: "contrato" } });
  });

  it("'manda o contrato do Carlos' com dois Carlos: lista os candidatos numerados e não escolhe", async () => {
    politica(...COM_ENVIO);
    servidor([{ id: "id-souza", nome: "Carlos Souza" }, { id: "id-almeida", nome: "Carlos QA Almeida" }]);
    modeloChama(
      { name: "listar_negocios", args: { busca: "Carlos" } },
      { name: "enviar_documento", args: { numero: 1, tipo: "contrato" } }
    );
    const r = await turno(buildGraph().compile({ checkpointer: new MemorySaver() }), "manda o contrato do Carlos", "f4b");
    expect(enviosAoCM()).toHaveLength(0);
    expect(String(r.reply)).toMatch(/^1\. Carlos Souza$/m);
    expect(String(r.reply)).toMatch(/^2\. Carlos QA Almeida$/m);
  });
});

describe("negativos que não podem regredir (com document.send)", () => {
  it("'o contrato do negócio X já foi assinado?' é consulta: nada é enviado e o envio nem é oferecido", async () => {
    politica(...COM_TUDO);
    llm.mockResolvedValue({ text: "Ainda não.", toolCalls: [], usage: uso } as never);
    const rr = await turno(buildGraph().compile({ checkpointer: new MemorySaver() }), "o contrato do negócio Carlos QA Almeida já foi assinado?", "n1");
    expect(enviosAoCM()).toHaveLength(0);
    // Quem responde é o fluxo determinístico de escopo ("andamento do contrato"), não o modelo nem o envio.
    expect(logDe(rr).some((l) => l.name === "fluxo" && l.args?.kind === "escopo")).toBe(true);
    expect(logDe(rr).some((l) => l.name === "enviar_documento")).toBe(false);
  });

  it("'ok' depois de um envio concluído não oferece nem envia nada", async () => {
    politica(...COM_TUDO);
    servidor([], (t) => itemDeEnvio(t, "Contrato.pdf"));
    const app = buildGraph().compile({ checkpointer: new MemorySaver() });
    modeloChama({ name: "enviar_documento", args: { numero: 1, tipo: "contrato" } });
    llm.mockResolvedValue({ text: "ok", toolCalls: [], usage: uso } as never);
    await turno(app, "me manda o contrato do negócio 1", "n2", { referencias: referenciasCom(["Carlos QA Almeida"]) });
    expect(enviosAoCM()).toHaveLength(1);
    llm.mockClear();
    llm.mockResolvedValue({ text: "De nada!", toolCalls: [], usage: uso } as never);
    await turno(app, "ok", "n2", { referencias: referenciasCom(["Carlos QA Almeida"]) });
    expect(enviosAoCM()).toHaveLength(1);
    expect(nomesDaChamada(0)).not.toContain("enviar_documento");
  });

  it("'manda a proposta PROP-2026-0042 pra assinatura' segue no fluxo de envio de PROPOSTA, sem o envio de documento", async () => {
    politica(...COM_TUDO);
    const r = await turno(buildGraph().compile({ checkpointer: new MemorySaver() }), "manda a proposta PROP-2026-0042 pra assinatura", "n3");
    expect(logDe(r).some((l) => l.name === "fluxo" && l.args?.kind === "envio")).toBe(true);
    expect(enviosAoCM()).toHaveLength(0);
    expect(acao).toHaveBeenCalled();
  });
});

describe("sem document.send: o comportamento é o de antes", () => {
  it.each([P1, P2, P3, F1])("%s: nenhuma oferta de envio, nenhum envio", async (frase) => {
    politica(...SEM_ENVIO);
    llm.mockResolvedValue({ text: "ok", toolCalls: [], usage: uso } as never);
    const rr = await turno(buildGraph().compile({ checkpointer: new MemorySaver() }), frase, `i-${frase.length}`);
    // Ou um fluxo determinístico respondeu (envio/continuidade "sem política"), ou o modelo foi chamado: nunca nada.
    const respondeuUmFluxo = logDe(rr).some((l) => l.name === "fluxo");
    expect(respondeuUmFluxo || llm.mock.calls.length > 0).toBe(true);
    if (llm.mock.calls.length > 0) expect(nomesDaChamada(0)).not.toContain("enviar_documento");
    expect(logDe(rr).some((l) => l.name === "enviar_documento")).toBe(false);
    expect(enviosAoCM()).toHaveLength(0);
  });
});
