import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Identity } from "@/lib/identity";
import { withExecution } from "@/lib/runtime/context";

/**
 * Compactação fora do caminho crítico, pelo `runTurn` de verdade: o turno que atinge o limite do histórico responde
 * SEM chamar o modelo de resumo; o `afterReply` (depois do envio) é que resume e grava; o turno seguinte já parte
 * do histórico compacto.
 */

process.env.MAX_ENCRYPTION_KEY ||= Buffer.alloc(32, 7).toString("base64");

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
  fetchProfile: vi.fn().mockResolvedValue({ enabled: true, model: "x", instructions: null, maxPolicy: { byRole: { admin: ["deal.list", "document.send"] } } }),
  chaveDePolitica: vi.fn().mockResolvedValue("admin"),
  searchKnowledge: vi.fn().mockResolvedValue([]),
  reportUsage: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/scope", async (orig) => ({
  ...(await orig<typeof import("@/lib/scope")>()),
  consultarEscopo: vi.fn(),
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
const { registrarTurn } = await import("@/lib/turnlog");
const { complete } = await import("@/lib/llm");

const llm = vi.mocked(complete);
const escopo = vi.mocked(consultarEscopo);

const ORG = "org-compactar-runturn";
const CANDIDATO = { orgId: ORG, orgName: "RE/MAX Trio", kind: "user" as const, userId: "u1", userName: "Marcia" };
const CONVERSA = "compactar-runturn-1";
let seq = 0;

const uso = { model: "x", promptTokens: 1, completionTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0.001, generationId: null, latencyMs: 1, success: true };

function msg(text: string) {
  return {
    messageId: `wamid.CMP${++seq}`, fromPhone: "5511987654321", groupId: null, kind: "text", text,
    mediaUrl: null, mimeType: null, timestampMs: null, senderName: "Marcia", replyToMessageId: null,
  } as Parameters<typeof runTurn>[0];
}

async function turno(texto: string) {
  return withExecution(
    {
      orgId: ORG, subject: { kind: "user", userId: "u1" }, conversationId: CONVERSA,
      taskId: "00000000-0000-4000-8000-0000000000e2", mode: "live", workflowVersion: "max-v1",
      controlVersion: 0, deadline: Date.now() + 30_000, budgetUsd: 0.25, maxConcurrency: 1,
    },
    () => runTurn(msg(texto))
  );
}

const chamadasDeResumo = () => llm.mock.calls.filter(([p]) => p.maxTokens === 400).length;

beforeEach(() => {
  vi.clearAllMocks();
  llm.mockReset();
  vi.stubEnv("MAX_ROLLOUT_ORGS", JSON.stringify({ [ORG]: ["queries"] }));
  vi.stubEnv("MAX_EXTENDED_QUERIES", "true");
  vi.stubEnv("AGENT_TRANSPORT", "log");
  const resolved: Identity = { kind: "resolved", candidate: CANDIDATO, org: { orgId: ORG, orgName: "RE/MAX Trio", apiToken: "t" } };
  vi.mocked(resolveIdentity).mockResolvedValue(resolved);
  llm.mockImplementation((async (p: { maxTokens?: number }) => ({
    text: p.maxTokens === 400 ? "RESUMO-DEFERIDO" : "Certo.", toolCalls: [], usage: uso,
  })) as never);
});
afterEach(() => vi.unstubAllEnvs());

describe("compactação depois do envio (runTurn)", () => {
  it("o turno que atinge o limite não chama o modelo de resumo; o afterReply resume; o turno seguinte já parte do compacto", async () => {
    // 7 turnos = 14 mensagens (abaixo do limite de 16): nenhum resumo.
    for (let i = 1; i <= 7; i++) await (await turno(`pergunta ${i} sobre o contrato`)).afterReply();
    expect(chamadasDeResumo()).toBe(0);

    // 8º turno: 16 mensagens. A resposta sai sem resumo no caminho crítico.
    const r8 = await turno("pergunta 8 sobre o contrato");
    expect(r8.reply).toBeTruthy();
    expect(chamadasDeResumo()).toBe(0);

    // Depois do envio (afterReply), o resumo roda e é gravado.
    await r8.afterReply();
    expect(chamadasDeResumo()).toBe(1);

    // O turno seguinte parte do histórico compacto: o resumo está no prompt e não há novo resumo.
    await (await turno("pergunta 9 sobre o contrato")).afterReply();
    const ultimo = llm.mock.calls.filter(([p]) => p.maxTokens !== 400).at(-1)![0];
    expect(String(ultimo.system)).toContain("RESUMO-DEFERIDO");
    expect(chamadasDeResumo()).toBe(1);
  });

  it("o resumo falhando no afterReply não derruba o turno nem perde o histórico", async () => {
    llm.mockImplementation((async (p: { maxTokens?: number }) => {
      if (p.maxTokens === 400) throw new Error("529");
      return { text: "Certo.", toolCalls: [], usage: uso };
    }) as never);
    for (let i = 1; i <= 7; i++) await (await turno(`pergunta ${i} sobre o contrato`)).afterReply();
    const r8 = await turno("pergunta 8 sobre o contrato");
    await expect(r8.afterReply()).resolves.not.toThrow();
    const r9 = await turno("pergunta 9 sobre o contrato");
    expect(r9.reply).toBeTruthy();
  });
});
