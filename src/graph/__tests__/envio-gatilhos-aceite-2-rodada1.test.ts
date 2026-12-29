import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * Fix round 1 do fix 2 do aceite (revisão fix-aceite-2-review.md):
 *
 *  C1  "só o contrato" só vale para a referência NUA ao contrato do negócio. "aditivo do contrato", "contrato de
 *      financiamento", "distrato"... são OUTRO arquivo: o contrato principal nunca sai no lugar deles, e a lista de
 *      arquivos da pasta continua oferecida.
 *  I2  O nome mais completo só desempata por palavra DISTINTIVA. "venda", "rua", "centro"... não escolhem negócio:
 *      "contrato de venda do Joao Silva" com dois Joao Silva pergunta, em vez de adivinhar.
 *  I3  A resposta ("2", "o negócio 2") à pergunta numerada vale contra os ids que a PERGUNTA mostrou (guardados no
 *      checkpoint), nunca contra uma lista remontada neste turno.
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

const { decidirEnvio, negocioNomeadoNoTexto, negociosNomeadosNoTexto, pedeSoOContrato, escolhaDoNegocioDaPergunta } = await import("../ancora-do-envio");
const { ferramentasDoTurno } = await import("../tools");
const { buildGraph, RESET_DO_TURN } = await import("../graph");
const { MemorySaver } = await import("@langchain/langgraph");
const { complete } = await import("@/lib/llm");
const { fetchProfile } = await import("@/lib/cm");
const { consultarEscopo } = await import("@/lib/scope");
type Capability = import("../policy").Capability;

const llm = vi.mocked(complete);
const profile = vi.mocked(fetchProfile);
const escopo = vi.mocked(consultarEscopo);

const P1 = "Me manda o PDF do último contrato enviado para assinatura do negócio Costa e Cancilleri (negócio 21624)";
const P2 = "Cód 21658 - Marcia Kamisaki - (Centro) Quero o pdf deste contrato";
const P3 = "Me manda as certidões e o relatório do negócio Paula Reis";
const COM_ENVIO: Capability[] = ["deal.list", "document.list", "document.send"];
const SEM_ENVIO: Capability[] = ["deal.list", "document.list"];
const usuario = { kind: "user" as const, orgId: "org1", userId: "u1", userName: "Olavo", orgName: "Newcore" };
const uso = { model: "x", promptTokens: 1, completionTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0, generationId: null, latencyMs: 1, success: true };

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("MAX_ROLLOUT_ORGS", JSON.stringify({ org1: ["queries"] }));
  vi.stubEnv("MAX_EXTENDED_QUERIES", "true");
  vi.stubEnv("AGENT_TRANSPORT", "log");
});
afterEach(() => vi.unstubAllEnvs());

const oferta = (texto: string, policy: Capability[] = COM_ENVIO) => ferramentasDoTurno({ policy, texto, identity: usuario }).entradas.map((e) => e.nome);

// ─── C1: só a referência nua ao contrato do negócio ────────────────────────

const ARQUIVO_CONTRATO_SOCIAL = { ref: "arq-aaaa", nome: "Contrato Social.pdf", categoria: "contrato_social", pai: "n1", negocio: "Joao" };
const ARQUIVO_ADITIVO = { ref: "arq-bbbb", nome: "Aditivo ao contrato.pdf", categoria: null, pai: "n1", negocio: "Joao" };

describe("C1 — pedeSoOContrato só aceita a referência NUA ao contrato do negócio", () => {
  it.each([
    P1,
    P2,
    "o contrato",
    "me manda o contrato",
    "quero o pdf do contrato",
    "o contrato assinado",
    "Quero o contrato assinado deste negócio",
    "o último contrato enviado para assinatura",
    "o contrato aprovado",
    "quero o pdf deste contrato",
    "me manda o contrato do negócio 21658",
    "o contrato deste negócio",
    "manda o contrato do item 1",
    "o contrato para assinatura",
  ])("é só o contrato: %s", (texto) => {
    expect(pedeSoOContrato(texto)).toBe(true);
  });

  it.each([
    "me manda o aditivo do contrato",
    "me manda o aditamento do contrato do negócio 3",
    "manda o contrato de financiamento da Caixa",
    "o contrato de administração do imóvel",
    "me manda o distrato do contrato",
    "quero o contrato de locação",
    "o contrato de venda do Joao Silva",
    "manda o contrato de gaveta",
    "a minuta do contrato",
    "o termo de rescisão do contrato",
    "a versão anterior do contrato",
    "o contrato do Joao Silva",
    "o contrato de compra e venda",
    "manda o contrato social do Joao",
    "o contrato e o laudo",
    "o arquivo do contrato",
  ])("é outro documento (ou não é só o contrato): %s", (texto) => {
    expect(pedeSoOContrato(texto)).toBe(false);
  });

  it.each([
    "me manda o aditivo do contrato",
    "o contrato de financiamento da Caixa",
    "o contrato de administração do imóvel",
    "me manda o distrato do contrato",
  ])("a âncora NÃO troca o anexo do modelo pelo contrato principal: %s", (texto) => {
    const d = decidirEnvio({ texto, tipo: "anexo", refDoModelo: ARQUIVO_ADITIVO.ref, arquivos: [ARQUIVO_ADITIVO, ARQUIVO_CONTRATO_SOCIAL], rotulosDeNegocio: ["Joao"], relatorioDaPasta: false });
    expect(d).not.toMatchObject({ acao: "enviar", tipo: "contrato" });
  });

  it("a âncora segue trocando o anexo pelo contrato nos pedidos nus (P1 e P2)", () => {
    for (const texto of [P1, P2, "quero o pdf do contrato"]) {
      const d = decidirEnvio({ texto, tipo: "anexo", refDoModelo: null, arquivos: [], rotulosDeNegocio: [], relatorioDaPasta: false });
      expect(d).toMatchObject({ acao: "enviar", tipo: "contrato" });
    }
  });

  it.each([
    "me manda o aditivo do contrato do negócio 3",
    "me manda o contrato de financiamento da Caixa",
    "me manda o contrato de administração",
    "me manda o distrato do contrato",
  ])("a lista de arquivos (listar_documentos) segue oferecida: %s", (texto) => {
    expect(oferta(texto)).toContain("enviar_documento");
    expect(oferta(texto)).toContain("listar_documentos");
  });

  it("os pedidos nus seguem sem a lista", () => {
    for (const texto of [P1, P2]) expect(oferta(texto)).not.toContain("listar_documentos");
  });
});

// ─── I2: o desempate por nome mais completo só conta palavra distintiva ────

describe("I2 — nome mais completo só escolhe por palavra distintiva", () => {
  const joaos = [
    { id: "j1", rotulo: "Joao Silva" },
    { id: "j2", rotulo: "Joao Silva - Venda Rua Augusta" },
  ];

  it("'contrato de venda do Joao Silva' com os dois Joao Silva: pergunta (varios), não escolhe", () => {
    expect(negocioNomeadoNoTexto("manda o contrato de venda do Joao Silva", joaos)).toEqual({ tipo: "varios" });
    expect(negociosNomeadosNoTexto("manda o contrato de venda do Joao Silva", joaos).map((n) => n.id)).toEqual(["j1", "j2"]);
  });

  it.each(["manda o contrato do Joao Silva", "manda o contrato da rua do Joao Silva", "contrato de venda no centro do Joao Silva"])(
    "palavras genéricas do imóvel não desempatam: %s",
    (texto) => {
      expect(negocioNomeadoNoTexto(texto, joaos)).toEqual({ tipo: "varios" });
    }
  );

  it("o nome de rua que a pessoa DIGITOU e só um rótulo traz é distintivo: escolhe", () => {
    expect(negocioNomeadoNoTexto("manda o contrato do Joao Silva da Augusta", joaos)).toEqual({ tipo: "um", id: "j2" });
  });

  it("um casamento ÚNICO segue sem perguntar", () => {
    const negocios = [{ id: "j2", rotulo: "Joao Silva - Venda Rua Augusta" }, { id: "m1", rotulo: "Maria Souza" }];
    expect(negocioNomeadoNoTexto("manda o contrato de venda do Joao Silva", negocios)).toEqual({ tipo: "um", id: "j2" });
    expect(negocioNomeadoNoTexto("manda o contrato da Maria", negocios)).toEqual({ tipo: "um", id: "m1" });
  });

  it("o caso do aceite continua: 'Carlos QA Almeida' vence 'Carlos Souza' pelo sobrenome", () => {
    const carlos = [{ id: "c1", rotulo: "Cód 1 - Carlos Souza" }, { id: "c2", rotulo: "Cód 2 - Carlos QA Almeida" }];
    expect(negocioNomeadoNoTexto("Carlos QA Almeida Quero o pdf deste contrato", carlos)).toEqual({ tipo: "um", id: "c2" });
    expect(negocioNomeadoNoTexto("manda o contrato do Carlos", carlos)).toEqual({ tipo: "varios" });
  });

  it("o código do título continua escolhendo", () => {
    const negocios = [{ id: "a", rotulo: "Cód 21658 - Marcia Kamisaki - (Centro)" }, { id: "b", rotulo: "Cód 21659 - Marcia Lima - (Centro)" }];
    expect(negocioNomeadoNoTexto("manda o contrato do negócio 21658", negocios)).toEqual({ tipo: "um", id: "a" });
    // "centro" sozinho não aponta negócio nenhum
    expect(negocioNomeadoNoTexto("manda o contrato do centro", negocios)).toEqual({ tipo: "nenhum" });
  });
});

// ─── I3: a resposta à pergunta numerada vale contra os ids mostrados ───────

describe("I3 — escolhaDoNegocioDaPergunta (pura)", () => {
  const agora = 1_800_000_000_000;
  const pergunta = { itens: [{ n: 2, id: "id-b" }, { n: 3, id: "id-c" }], pedido: P3, criadoEm: agora - 60_000 };

  it.each([
    ["2", "id-b"],
    ["3", "id-c"],
    ["o negócio 2", "id-b"],
    ["Negócio 3.", "id-c"],
    ["item 2", "id-b"],
    ["o 3", "id-c"],
    ["2!", "id-b"],
    // Repetir o mesmo pedido com o número mostrado também responde (antes caía e a pergunta se repetia sem fim).
    ["manda o 2", "id-b"],
    ["manda as certidões do negócio 2", "id-b"],
  ])("'%s' escolhe o candidato mostrado", (texto, id) => {
    expect(escolhaDoNegocioDaPergunta(texto, pergunta, agora, 30 * 60_000)).toMatchObject({ id });
  });

  it.each(["1", "4", "o segundo", "o negócio 2 e o 3", "manda a matrícula do negócio 2", "não é o 2", "manda os 2", "ok", "sim", "não", "2 e 3", ""])(
    "'%s' NÃO escolhe (número que a pergunta não mostrou, ou pedido novo)",
    (texto) => {
      expect(escolhaDoNegocioDaPergunta(texto, pergunta, agora, 30 * 60_000)).toBeNull();
    }
  );

  it("só o nome ou o código de um dos mostrados escolhe; nome de dois, nome de fora ou pedido novo, não", () => {
    const comNomes = { ...pergunta, itens: [{ n: 2, id: "id-b", rotulo: "Cód 21000 - Bruno Lima" }, { n: 3, id: "id-c", rotulo: "Cód 21800 - Carla Lima" }] };
    const escolher = (t: string) => escolhaDoNegocioDaPergunta(t, comNomes, agora, 30 * 60_000);
    for (const t of ["Bruno", "o do Bruno", "é o do Bruno Lima", "21000", "21.000", "cód. 21000", "2. Cód 21000 - Bruno Lima", "opção 2"]) expect(escolher(t), t).toMatchObject({ id: "id-b" });
    for (const t of ["Lima", "Paula", "21999", "Bruno e Carla", "não é o do Bruno", "manda o contrato do Bruno", "Bruno Souza", "sim", "outro"]) expect(escolher(t), t).toBeNull();
  });

  it("sem pergunta pendente, ou vencida, nada é escolhido", () => {
    expect(escolhaDoNegocioDaPergunta("2", null, agora, 30 * 60_000)).toBeNull();
    expect(escolhaDoNegocioDaPergunta("2", undefined, agora, 30 * 60_000)).toBeNull();
    expect(escolhaDoNegocioDaPergunta("2", { ...pergunta, criadoEm: agora - 31 * 60_000 }, agora, 30 * 60_000)).toBeNull();
    expect(escolhaDoNegocioDaPergunta("2", { ...pergunta, criadoEm: agora + 1 }, agora, 30 * 60_000)).toBeNull();
  });
});

let n = 0;
async function turno(app: unknown, texto: string, thread: string, extra: Record<string, unknown> = {}) {
  return (app as { invoke: (s: unknown, c: unknown) => Promise<Record<string, unknown>> }).invoke(
    { ...RESET_DO_TURN, inbound: { fromPhone: "+5511999990000", text: texto, messageId: `r1_${++n}`, orgId: "org1", receivedAt: new Date().toISOString() }, identity: usuario, ...extra },
    { configurable: { thread_id: thread } }
  );
}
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
const TRES_PAULAS = ["Paula Reis / Marcos Lima", "Paula Reis / Marcos Lima", "Paula Reis / Marcos Lima"];

/** O turno que pergunta "de qual negócio" (P3 com três negócios de título igual). Devolve o app e a thread. */
async function perguntaDeQualNegocio(thread: string) {
  politica(...COM_ENVIO);
  servidor([]);
  const app = buildGraph().compile({ checkpointer: new MemorySaver() });
  modeloChama({ name: "enviar_documento", args: { numero: 1, tipo: "certidoes_zip" } });
  llm.mockResolvedValue({ text: "Qual deles?", toolCalls: [], usage: uso } as never);
  const r = await turno(app, P3, thread, { referencias: referenciasCom(TRES_PAULAS) });
  expect(String(r.reply)).toMatch(/De qual neg[óo]cio/);
  expect(enviosAoCM()).toHaveLength(0);
  llm.mockReset();
  return app;
}

describe("I3 no grafo — a resposta numerada resolve contra os candidatos mostrados", () => {
  it("lista mostrada -> '2' -> sai o arquivo do SEGUNDO candidato, mesmo se o modelo errar o número", async () => {
    const app = await perguntaDeQualNegocio("i3a");
    servidor([], (t) => itemDeEnvio(t, "Certidoes.zip"));
    modeloChama({ name: "enviar_documento", args: { numero: 1, tipo: "certidoes_zip" } });
    llm.mockResolvedValue({ text: "ok", toolCalls: [], usage: uso } as never);
    const r = await turno(app, "2", "i3a");
    expect(enviosAoCM()).toHaveLength(1);
    expect(enviosAoCM()[0][0]).toMatchObject({ verb: "document.send", args: { negocio_id: "negocio-id-2", tipo: "certidoes_zip" } });
    expect(String(r.reply)).toMatch(/Certidoes\.zip/);
  });

  it("'o negócio 3' também escolhe o terceiro candidato mostrado", async () => {
    const app = await perguntaDeQualNegocio("i3b");
    servidor([], (t) => itemDeEnvio(t, "Certidoes.zip"));
    modeloChama({ name: "enviar_documento", args: { numero: 1, tipo: "certidoes_zip" } });
    llm.mockResolvedValue({ text: "ok", toolCalls: [], usage: uso } as never);
    await turno(app, "o negócio 3", "i3b");
    expect(enviosAoCM()).toHaveLength(1);
    expect(enviosAoCM()[0][0]).toMatchObject({ args: { negocio_id: "negocio-id-3", tipo: "certidoes_zip" } });
  });

  it("lista REMONTADA em outra ordem neste turno: continua valendo o candidato que a pergunta mostrou", async () => {
    const app = await perguntaDeQualNegocio("i3c");
    // O nano lista de novo e o servidor devolve em ordem trocada: a posição 2 agora é OUTRO negócio.
    servidor(
      [{ id: "negocio-id-3", nome: "Paula Reis / Marcos Lima" }, { id: "negocio-id-1", nome: "Paula Reis / Marcos Lima" }, { id: "negocio-id-2", nome: "Paula Reis / Marcos Lima" }],
      (t) => itemDeEnvio(t, "Certidoes.zip")
    );
    modeloChama(
      { name: "listar_negocios", args: { busca: "Paula Reis" } },
      { name: "enviar_documento", args: { numero: 2, tipo: "certidoes_zip" } }
    );
    llm.mockResolvedValue({ text: "ok", toolCalls: [], usage: uso } as never);
    await turno(app, "2", "i3c");
    expect(enviosAoCM()).toHaveLength(1);
    // Na lista nova a posição 2 é "negocio-id-1": nunca é ele. O mostrado como 2 era "negocio-id-2".
    expect(enviosAoCM()[0][0]).toMatchObject({ args: { negocio_id: "negocio-id-2", tipo: "certidoes_zip" } });
  });

  it("'o negócio 2' sem pergunta pendente e o modelo aponta o 1: nada sai (nem um, nem outro)", async () => {
    politica(...COM_ENVIO);
    servidor([], (t) => itemDeEnvio(t, "Contrato.pdf"));
    modeloChama({ name: "enviar_documento", args: { numero: 1, tipo: "contrato" } });
    llm.mockResolvedValue({ text: "ok", toolCalls: [], usage: uso } as never);
    await turno(buildGraph().compile({ checkpointer: new MemorySaver() }), "me manda o contrato do negócio 2", "i3d", {
      referencias: referenciasCom(["Carlos Souza", "Bruno Alves"]),
    });
    // O número da pessoa não troca o negócio do modelo, mas também não deixa sair o de outro: a lista que ela leu ainda vale.
    expect(enviosAoCM()).toEqual([]);
  });

  it("'2' sem pergunta pendente: nada sai", async () => {
    politica(...COM_ENVIO);
    servidor([], (t) => itemDeEnvio(t, "Contrato.pdf"));
    modeloChama({ name: "enviar_documento", args: { numero: 2, tipo: "contrato" } });
    llm.mockResolvedValue({ text: "Qual negócio?", toolCalls: [], usage: uso } as never);
    await turno(buildGraph().compile({ checkpointer: new MemorySaver() }), "2", "i3e", { referencias: referenciasCom(["Carlos Souza", "Bruno Alves"]) });
    expect(enviosAoCM()).toHaveLength(0);
  });

  it("uma mensagem no meio apaga a pergunta: o '2' depois dela não escolhe nada", async () => {
    const app = await perguntaDeQualNegocio("i3f");
    llm.mockResolvedValue({ text: "Oi!", toolCalls: [], usage: uso } as never);
    await turno(app, "oi, tudo bem?", "i3f");
    llm.mockReset();
    servidor([], (t) => itemDeEnvio(t, "Certidoes.zip"));
    modeloChama({ name: "enviar_documento", args: { numero: 2, tipo: "certidoes_zip" } });
    llm.mockResolvedValue({ text: "Qual negócio?", toolCalls: [], usage: uso } as never);
    await turno(app, "2", "i3f");
    expect(enviosAoCM()).toHaveLength(0);
  });

  it("depois do envio a escolha é consumida: um segundo '2' não envia de novo", async () => {
    const app = await perguntaDeQualNegocio("i3g");
    servidor([], (t) => itemDeEnvio(t, "Certidoes.zip"));
    modeloChama({ name: "enviar_documento", args: { numero: 1, tipo: "certidoes_zip" } });
    llm.mockResolvedValue({ text: "ok", toolCalls: [], usage: uso } as never);
    await turno(app, "2", "i3g");
    expect(enviosAoCM()).toHaveLength(1);
    llm.mockReset();
    modeloChama({ name: "enviar_documento", args: { numero: 2, tipo: "certidoes_zip" } });
    llm.mockResolvedValue({ text: "ok", toolCalls: [], usage: uso } as never);
    await turno(app, "2", "i3g");
    expect(enviosAoCM()).toHaveLength(1);
  });

  it("sem document.send na política nada disso existe: o '2' não envia", async () => {
    politica(...SEM_ENVIO);
    servidor([], (t) => itemDeEnvio(t, "Certidoes.zip"));
    llm.mockResolvedValue({ text: "ok", toolCalls: [{ name: "enviar_documento", args: { numero: 2, tipo: "certidoes_zip" } }], usage: uso } as never);
    await turno(buildGraph().compile({ checkpointer: new MemorySaver() }), "2", "i3h", { referencias: referenciasCom(TRES_PAULAS) });
    expect(enviosAoCM()).toHaveLength(0);
  });
});

// ─── I2 no grafo ────────────────────────────────────────────────────────────

describe("I2 no grafo — 'contrato de venda do Joao Silva' com dois Joao Silva pergunta, numerado", () => {
  it("pergunta com os dois candidatos e não envia", async () => {
    politica(...COM_ENVIO);
    servidor([]);
    modeloChama({ name: "enviar_documento", args: { numero: 2, tipo: "contrato" } });
    llm.mockResolvedValue({ text: "Qual deles?", toolCalls: [], usage: uso } as never);
    const r = await turno(buildGraph().compile({ checkpointer: new MemorySaver() }), "manda o contrato de venda do Joao Silva", "i2a", {
      referencias: referenciasCom(["Joao Silva", "Joao Silva - Venda Rua Augusta", "Maria Souza"]),
    });
    expect(enviosAoCM()).toHaveLength(0);
    expect(String(r.reply)).toMatch(/^1\. Joao Silva$/m);
    expect(String(r.reply)).toMatch(/^2\. Joao Silva - Venda Rua Augusta$/m);
    expect(String(r.reply)).not.toMatch(/Maria/);
  });
});

// ─── C1 no grafo ────────────────────────────────────────────────────────────

describe("C1 no grafo — 'aditivo do contrato' não manda o contrato principal", () => {
  it("o nano pede 'anexo' do aditivo: a lista foi oferecida e o contrato principal NÃO sai", async () => {
    politica(...COM_ENVIO);
    servidor([], (t) => itemDeEnvio(t, "Arquivo.pdf"));
    modeloChama({ name: "enviar_documento", args: { numero: 1, tipo: "anexo" } });
    llm.mockResolvedValue({ text: "Qual arquivo?", toolCalls: [], usage: uso } as never);
    await turno(buildGraph().compile({ checkpointer: new MemorySaver() }), "me manda o aditivo do contrato do negócio 1", "c1a", {
      referencias: referenciasCom(["Carlos Souza"]),
    });
    expect(((llm.mock.calls[0]?.[0].tools ?? []) as { name: string }[]).map((t) => t.name)).toContain("listar_documentos");
    expect(enviosAoCM().filter((c) => c[0].args?.tipo === "contrato")).toHaveLength(0);
  });
});
