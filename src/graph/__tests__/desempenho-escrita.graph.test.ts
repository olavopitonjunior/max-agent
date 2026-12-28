import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Identity } from "@/lib/identity";
import { withExecution } from "@/lib/runtime/context";
import { VETOR_DESEMPENHO_GET_USER } from "./desempenho-vectors";

/**
 * Fatia 6c, entrega 2, Tarefa 10, ATRAVESSANDO o `runTurn`: pedido ("lembra a Ana do check-in") → resumo montado por
 * código → "SIM" → verbo, com a `messageId` do "SIM" como chave de idempotência. O modelo é chamado UMA vez (para
 * escolher a tool); entre o pedido e o resumo, e depois do "SIM", nenhuma chamada a ele.
 */

process.env.MAX_ENCRYPTION_KEY ||= Buffer.alloc(32, 7).toString("base64");

const POLITICA = [
  "deal.list", "desempenho.get", "desempenho.checkin.responder", "desempenho.checkin.lembrar",
  "desempenho.um_a_um.agendar", "desempenho.combinado.concluir",
];

vi.mock("@langchain/langgraph-checkpoint-postgres", async () => {
  const { MemorySaver } = await import("@langchain/langgraph");
  return { PostgresSaver: class extends MemorySaver { async setup() {} } };
});
vi.mock("@/lib/db", async (orig) => ({
  ...(await orig<typeof import("@/lib/db")>()),
  checkpointerPool: vi.fn(),
}));
vi.mock("@/lib/cm", async (orig) => ({
  ...(await orig<typeof import("@/lib/cm")>()),
  fetchProfile: vi.fn().mockResolvedValue({
    enabled: true, model: "x", instructions: null,
    maxPolicy: { byRole: { admin: POLITICA } },
  }),
  chaveDePolitica: vi.fn().mockResolvedValue("admin"),
  searchKnowledge: vi.fn().mockResolvedValue([]),
  reportUsage: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/scope", async (orig) => ({
  ...(await orig<typeof import("@/lib/scope")>()),
  consultarEscopo: vi.fn(),
}));
vi.mock("@/lib/acao", async (orig) => ({
  ...(await orig<typeof import("@/lib/acao")>()),
  executarAcao: vi.fn(),
}));
vi.mock("@/lib/llm", () => ({ DEFAULT_MODEL: "openai/gpt-5.4-nano", complete: vi.fn() }));
vi.mock("@/lib/memory", async (orig) => ({
  ...(await orig<typeof import("@/lib/memory")>()),
  loadFacts: vi.fn().mockResolvedValue([]),
  saveFacts: vi.fn().mockResolvedValue(0),
  extractFacts: vi.fn().mockResolvedValue([]),
}));
vi.mock("@/lib/identity", async (orig) => ({
  ...(await orig<typeof import("@/lib/identity")>()),
  resolveIdentity: vi.fn(),
  saveChoice: vi.fn().mockResolvedValue(undefined),
  markGreeted: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/aceite", () => ({ interceptar: vi.fn().mockResolvedValue(null), repassarDesconhecido: vi.fn().mockResolvedValue(null) }));
vi.mock("@/lib/turnlog", async (orig) => ({
  ...(await orig<typeof import("@/lib/turnlog")>()),
  registrarTurn: vi.fn().mockResolvedValue(undefined),
}));

const { runTurn } = await import("../graph");
const { resolveIdentity } = await import("@/lib/identity");
const { consultarEscopo } = await import("@/lib/scope");
const { executarAcao } = await import("@/lib/acao");
const { complete } = await import("@/lib/llm");

const llm = vi.mocked(complete);
const escopo = vi.mocked(consultarEscopo);
const acao = vi.mocked(executarAcao);

const FONE = "5511987650010";
let org = 0;
let ORG = "";
let seq = 0;

const uso = { model: "x", promptTokens: 1, completionTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0.001, generationId: null, latencyMs: 1, success: true };

function msg(text: string, messageId = `wamid.DES${++seq}`) {
  return {
    messageId, fromPhone: FONE, groupId: null, kind: "text", text,
    mediaUrl: null, mimeType: null, timestampMs: Date.now(), senderName: "Marcia", replyToMessageId: null, buttonPayload: null,
  } as Parameters<typeof runTurn>[0];
}

async function turno(texto: string, messageId?: string) {
  const r = await withExecution(
    {
      orgId: ORG, subject: { kind: "user", userId: "u1" }, conversationId: `desempenho-${ORG}`,
      taskId: "00000000-0000-4000-8000-0000000000b1", mode: "live", workflowVersion: "max-v1",
      controlVersion: 0, deadline: Date.now() + 30_000, budgetUsd: 0.25, maxConcurrency: 1,
    },
    () => runTurn(msg(texto, messageId))
  );
  await r.afterReply();
  return r;
}

function modeloEscolhe(name: string, args: Record<string, unknown>): void {
  llm.mockResolvedValueOnce({ text: "", toolCalls: [{ name, args }], usage: uso } as never);
  llm.mockResolvedValue({ text: "Resposta do modelo.", toolCalls: [], usage: uso } as never);
}

beforeEach(() => {
  vi.clearAllMocks();
  // O check-in do vetor fecha em 2026-12-28T15:00Z: sem congelar a data, a janela aparece fechada depois disso.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-27T15:00:00.000Z"));
  ORG = `org-desempenho-${++org}`;
  vi.stubEnv("MAX_ROLLOUT_ORGS", JSON.stringify({ [ORG]: ["queries"] }));
  vi.stubEnv("MAX_EXTENDED_QUERIES", "true");
  const candidato = { orgId: ORG, orgName: "Newcore", kind: "user" as const, userId: "u1", userName: "Marcia" };
  const resolved: Identity = { kind: "resolved", candidate: candidato, org: { orgId: ORG, orgName: "Newcore", apiToken: "t" } };
  vi.mocked(resolveIdentity).mockResolvedValue(resolved);
  // `desempenho.get` devolve o vetor do CM (time com Ana Souza).
  escopo.mockImplementation((async () => JSON.parse(VETOR_DESEMPENHO_GET_USER)) as never);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("lembrar o check-in: pedido → resumo → SIM → verbo", () => {
  it("o resumo sai por código (um só uso do modelo), nada é chamado antes do SIM e o SIM grava UMA vez com a messageId dele", async () => {
    modeloEscolhe("lembrar_checkin", { pessoa: "Ana Souza" });
    acao.mockResolvedValue({ status: 200, body: { ok: true, corretorNome: "Ana Souza", canais: ["sistema", "email"] } });

    const pedido = await turno("lembra a Ana Souza de responder o check-in");
    expect(pedido.reply).toContain("Vou lembrar Ana Souza do check-in desta semana. Confirma?");
    expect(pedido.reply).not.toMatch(/user-2|corretorId/);
    expect(llm).toHaveBeenCalledTimes(1); // só a escolha da tool: o resumo não passou pelo modelo
    expect(escopo.mock.calls.map((c) => (c[0] as { verb: string; args: unknown }))).toContainEqual({ ...escopo.mock.calls[0]![0], verb: "desempenho.get", args: { secao: "time" } });
    expect(acao).not.toHaveBeenCalled();

    const sim = await turno("SIM", "wamid.O-SIM");
    expect(acao).toHaveBeenCalledTimes(1);
    expect(acao.mock.calls[0]![0]).toMatchObject({ verb: "desempenho.checkin.lembrar", args: { corretorId: "user-2" }, idempotencyKey: "wamid.O-SIM" });
    expect(sim.reply).toBe("Lembrete do check-in enviado para Ana Souza (pelo sistema e por e-mail).");
    expect(llm).toHaveBeenCalledTimes(1); // o SIM também não chama o modelo
  });

  it("qualquer resposta que não seja SIM cancela e avisa: o verbo nunca é chamado, e um SIM depois não escreve nada", async () => {
    modeloEscolhe("lembrar_checkin", { pessoa: "Ana Souza" });
    await turno("lembra a Ana Souza do check-in");
    const nao = await turno("e como estão minhas metas?");
    expect(nao.reply).toMatch(/Cancelei: nada foi alterado/);
    expect(acao).not.toHaveBeenCalled();
    await turno("sim");
    expect(acao).not.toHaveBeenCalled();
  });

  it("resposta incerta (sem resposta do servidor): o SIM seguinte REPETE a mesma chave, sem duplicar", async () => {
    modeloEscolhe("lembrar_checkin", { pessoa: "Ana Souza" });
    acao.mockResolvedValueOnce(null);
    acao.mockResolvedValueOnce({ status: 200, body: { ok: true, canais: ["sistema"], repetido: true } });
    await turno("lembra a Ana Souza do check-in");
    const incerto = await turno("sim", "wamid.SIM-1");
    expect(incerto.reply).toMatch(/Ainda não confirmei o resultado/);
    const de_novo = await turno("sim", "wamid.SIM-2");
    expect(acao.mock.calls.map((c) => c[0].idempotencyKey)).toEqual(["wamid.SIM-1", "wamid.SIM-1"]);
    expect(de_novo.reply).toBe("O lembrete do check-in para Ana Souza já tinha sido enviado.");
  });

  it("409 checkin_fechado do servidor vira 'a janela fechou' e o servidor não é chamado de novo", async () => {
    modeloEscolhe("responder_checkin", { respostas: [{ indicador: "Ligações", valor: 4 }] });
    acao.mockResolvedValue({ status: 409, body: { error: "checkin_fechado" } });
    await turno("registra no meu check-in: ligações 4");
    const r = await turno("sim");
    expect(r.reply).toMatch(/A janela desta semana já fechou/);
    await turno("sim");
    expect(acao).toHaveBeenCalledTimes(1);
  });
});

describe("lembrar: falha_na_entrega é desfecho final (rodada 1)", () => {
  it("o fluxo some: um novo SIM não chama o verbo e uma mensagem qualquer segue como conversa normal", async () => {
    modeloEscolhe("lembrar_checkin", { pessoa: "Ana Souza" });
    acao.mockResolvedValue({ status: 502, body: { error: "falha_na_entrega" } });
    await turno("lembra a Ana Souza do check-in");
    const falha = await turno("sim", "wamid.SIM-A");
    expect(falha.reply).toBe("Não consegui entregar o lembrete agora. Tente de novo mais tarde.");
    expect(acao).toHaveBeenCalledTimes(1);

    const outro = await turno("sim", "wamid.SIM-B");
    expect(acao).toHaveBeenCalledTimes(1); // nada de reenvio: o fluxo não existe mais
    expect(outro.reply).not.toMatch(/Não consegui entregar|Ainda não confirmei/);

    llm.mockClear();
    llm.mockResolvedValue({ text: "Claro, como posso ajudar?", toolCalls: [], usage: uso } as never);
    const conversa = await turno("bom dia, tudo bem?");
    expect(llm).toHaveBeenCalled();
    expect(conversa.reply).toBe("Claro, como posso ajudar?");
    expect(acao).toHaveBeenCalledTimes(1);
  });
});

describe("identidade ambígua pergunta a imobiliária ANTES de ler ou escrever", () => {
  it("telefone em mais de uma org: pergunta qual, sem ler o Desempenho, sem modelo e sem verbo", async () => {
    const candidatos = [
      { orgId: "org-a", orgName: "Imob A", kind: "user" as const, userId: "u1", userName: "Marcia" },
      { orgId: "org-b", orgName: "Imob B", kind: "user" as const, userId: "u2", userName: "Marcia" },
    ];
    vi.mocked(resolveIdentity).mockResolvedValue({ kind: "ambiguous", candidates: candidatos } as Identity);
    const r = await turno("lembra a Ana Souza do check-in");
    expect(r.reply).toContain("Imob A");
    expect(r.reply).toContain("Imob B");
    expect(escopo).not.toHaveBeenCalled();
    expect(llm).not.toHaveBeenCalled();
    expect(acao).not.toHaveBeenCalled();
  });
});

describe("gestor sem a capability do verbo", () => {
  it("o modelo nem recebe a tool: sem lembrar_checkin na política, nada é lido nem escrito", async () => {
    const { fetchProfile } = await import("@/lib/cm");
    vi.mocked(fetchProfile).mockResolvedValue({
      enabled: true, model: "x", instructions: null,
      maxPolicy: { byRole: { admin: ["deal.list", "desempenho.get"] } },
    } as never);
    llm.mockResolvedValue({ text: "Por aqui só consulto.", toolCalls: [], usage: uso } as never);
    await turno("lembra a Ana Souza do check-in");
    const oferecidas = (llm.mock.calls[0]![0].tools ?? []).map((t: { name: string }) => t.name);
    expect(oferecidas).not.toContain("lembrar_checkin");
    expect(acao).not.toHaveBeenCalled();
  });
});
