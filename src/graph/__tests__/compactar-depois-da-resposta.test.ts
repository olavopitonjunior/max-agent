import { describe, it, expect, beforeEach, vi } from "vitest";
import { MemorySaver } from "@langchain/langgraph";

/**
 * Compactação fora do caminho crítico: o turno do WhatsApp termina em END sem compactar (`adiarCompactacao`) e o
 * `afterReply` compacta DEPOIS do envio (`compactarDepoisDaResposta`), só se o checkpoint não andou.
 */

vi.mock("@/lib/cm", () => ({
  fetchProfile: vi.fn(),
  chaveDePolitica: vi.fn().mockResolvedValue("admin"),
  searchKnowledge: vi.fn(),
  reportUsage: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/llm", () => ({ complete: vi.fn(), DEFAULT_MODEL: "openai/gpt-5.4-nano" }));

const { buildGraph, compactarDepoisDaResposta, RESET_DO_TURN, reduzirMensagens } = await import("../graph");
const { fetchProfile, searchKnowledge, reportUsage } = await import("@/lib/cm");
const { complete } = await import("@/lib/llm");

const profile = fetchProfile as unknown as ReturnType<typeof vi.fn>;
const search = searchKnowledge as unknown as ReturnType<typeof vi.fn>;
const usage = reportUsage as unknown as ReturnType<typeof vi.fn>;
const llm = complete as unknown as ReturnType<typeof vi.fn>;

const identity = { orgId: "org1", orgName: "RE/MAX Trio", kind: "user" as const, userId: "u1", userName: "Marcia Gerente" };
const inbound = (text: string, messageId = "m1") => ({
  messageId, fromPhone: "5511987654321", groupId: null, kind: "text" as const, text, mediaUrl: null, mimeType: null,
  timestampMs: null, senderName: "Marcia", replyToMessageId: null,
});
const llmOk = (text: string) => ({
  text, toolCalls: [], usage: { model: "openai/gpt-5.4-nano", promptTokens: 100, completionTokens: 20, latencyMs: 50, success: true },
});
const historico = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ role: (i % 2 === 0 ? "user" : "assistant") as "user" | "assistant", content: `msg ${i}` }));

const PERGUNTA = "pergunta qualquer sobre contrato";
const THREAD = "t-compactar";

beforeEach(() => {
  vi.clearAllMocks();
  llm.mockReset();
  profile.mockResolvedValue({ enabled: true, model: "claude-sonnet-4-6", instructions: null });
  search.mockResolvedValue([]);
});

/** App com checkpointer em memória: `updateState`/`getState` reais, como no PostgresSaver. */
function appComCheckpoint() {
  return buildGraph().compile({ checkpointer: new MemorySaver() });
}
const config = { configurable: { thread_id: THREAD } };

describe("adiarCompactacao: o grafo termina sem compactar", () => {
  it("com a flag, histórico longo NÃO chama o modelo de resumo e fica inteiro", async () => {
    llm.mockResolvedValueOnce(llmOk("resposta do turno"));
    const r = await buildGraph().compile().invoke({ inbound: inbound(PERGUNTA), identity, messages: historico(20), adiarCompactacao: true } as never);
    expect(llm).toHaveBeenCalledTimes(1);
    expect(r.summary).toBeNull();
    expect(r.messages).toHaveLength(22);
  });

  it("sem a flag (playground, notificações) o grafo continua compactando dentro do turno", async () => {
    llm.mockResolvedValueOnce(llmOk("resposta do turno")).mockResolvedValueOnce(llmOk("resumo dos antigos"));
    const r = await buildGraph().compile().invoke({ inbound: inbound(PERGUNTA), identity, messages: historico(20) } as never);
    expect(llm).toHaveBeenCalledTimes(2);
    expect(r.summary).toBe("resumo dos antigos");
    expect(r.messages).toHaveLength(6);
  });

  it("a flag vale só para o turno: o turno seguinte da mesma conversa, sem a flag, compacta", async () => {
    const app = appComCheckpoint();
    llm.mockResolvedValueOnce(llmOk("r1"));
    await app.invoke({ ...RESET_DO_TURN, inbound: inbound(PERGUNTA, "m1"), identity, messages: historico(20), adiarCompactacao: true } as never, config);
    llm.mockResolvedValueOnce(llmOk("r2")).mockResolvedValueOnce(llmOk("resumo"));
    // O `runTurnCore` sempre manda o `RESET_DO_TURN`: é ele que desliga a flag no turno que não a pede.
    const r2 = await app.invoke({ ...RESET_DO_TURN, inbound: inbound(PERGUNTA, "m2"), identity } as never, config);
    expect(r2.summary).toBe("resumo");
    expect(r2.messages).toHaveLength(6);
  });
});

describe("compactarDepoisDaResposta", () => {
  async function turnoAdiado(app = appComCheckpoint()) {
    llm.mockResolvedValueOnce(llmOk("resposta do turno"));
    const final = await app.invoke({ ...RESET_DO_TURN, inbound: inbound(PERGUNTA), identity, messages: historico(20), adiarCompactacao: true } as never, config);
    llm.mockClear();
    return { app, final };
  }

  it("checkpoint parado: grava o resumo e as 6 mensagens mais recentes", async () => {
    const { app, final } = await turnoAdiado();
    llm.mockResolvedValueOnce(llmOk("resumo dos turnos antigos"));

    await compactarDepoisDaResposta(app, THREAD, final);

    const gravado = (await app.getState(config)).values;
    expect(gravado.summary).toBe("resumo dos turnos antigos");
    expect(gravado.messages).toHaveLength(6);
    expect(gravado.messages[gravado.messages.length - 1].content).toBe("resposta do turno");
    expect(llm.mock.calls[0]![0].maxTokens).toBe(400);
    // O custo do resumo continua sendo reportado.
    expect(usage).toHaveBeenCalled();
  });

  it("outro turno já andou o checkpoint: NÃO grava (o próximo turno compacta)", async () => {
    const { app, final } = await turnoAdiado();
    // O turno seguinte da mesma conversa terminou antes da compactação deste.
    llm.mockResolvedValueOnce(llmOk("resposta do turno 2"));
    await app.invoke({ ...RESET_DO_TURN, inbound: inbound("outra pergunta sobre contrato", "m2"), identity, adiarCompactacao: true } as never, config);
    const antes = (await app.getState(config)).values;
    llm.mockClear();
    llm.mockResolvedValueOnce(llmOk("resumo velho"));

    await compactarDepoisDaResposta(app, THREAD, final);

    const depois = (await app.getState(config)).values;
    expect(depois.summary ?? null).toBeNull();
    expect(depois.messages).toHaveLength(antes.messages.length);
    expect(depois.messages[depois.messages.length - 1].content).toBe("resposta do turno 2");
  });

  it("mesmo tamanho mas última mensagem diferente: NÃO grava", async () => {
    const final = { messages: historico(20), summary: null, fluxo: null, toolLog: [], identity } as never;
    const getState = vi.fn().mockResolvedValue({ values: { messages: [...historico(19), { role: "assistant", content: "outra" }] } });
    const updateState = vi.fn();
    llm.mockResolvedValueOnce(llmOk("resumo"));
    await compactarDepoisDaResposta({ getState, updateState } as never, THREAD, final);
    expect(updateState).not.toHaveBeenCalled();
  });

  it("histórico curto: nem chama o modelo nem lê o checkpoint", async () => {
    const getState = vi.fn();
    const updateState = vi.fn();
    await compactarDepoisDaResposta({ getState, updateState } as never, THREAD, { messages: historico(10), summary: null, fluxo: null, toolLog: [], identity } as never);
    expect(llm).not.toHaveBeenCalled();
    expect(getState).not.toHaveBeenCalled();
    expect(updateState).not.toHaveBeenCalled();
  });

  it("turno de crédito não resume nem grava (dado de cobrança não vai ao resumo)", async () => {
    const getState = vi.fn();
    const updateState = vi.fn();
    await compactarDepoisDaResposta(
      { getState, updateState } as never, THREAD,
      { messages: historico(20), summary: null, fluxo: { kind: "credito" }, toolLog: [], identity } as never
    );
    expect(llm).not.toHaveBeenCalled();
    expect(updateState).not.toHaveBeenCalled();
  });

  it("o resumo falha: o histórico fica como está e nada lança", async () => {
    const { app, final } = await turnoAdiado();
    llm.mockRejectedValueOnce(new Error("529"));
    await expect(compactarDepoisDaResposta(app, THREAD, final)).resolves.toBeUndefined();
    const gravado = (await app.getState(config)).values;
    expect(gravado.summary ?? null).toBeNull();
    expect(gravado.messages).toHaveLength(22);
  });

  it("getState ou updateState falham: nada lança", async () => {
    const final = { messages: historico(20), summary: null, fluxo: null, toolLog: [], identity } as never;
    const aviso = vi.spyOn(console, "warn").mockImplementation(() => {});
    llm.mockResolvedValue(llmOk("resumo"));
    await expect(compactarDepoisDaResposta({ getState: vi.fn().mockRejectedValue(new Error("db")), updateState: vi.fn() } as never, THREAD, final)).resolves.toBeUndefined();
    await expect(
      compactarDepoisDaResposta({ getState: vi.fn().mockResolvedValue({ values: { messages: historico(20) } }), updateState: vi.fn().mockRejectedValue(new Error("db")) } as never, THREAD, final)
    ).resolves.toBeUndefined();
    expect(aviso).toHaveBeenCalledTimes(2);
    aviso.mockRestore();
  });
});

describe("reduzirMensagens: removerPrefixo nunca apaga o que o resumo não viu", () => {
  const m = (c: string) => ({ role: "user" as const, content: c });
  it("tira só o prefixo resumido e preserva o que outro turno acrescentou depois", () => {
    const prev = [m("a"), m("b"), m("c"), m("novo-1"), m("novo-2")];
    expect(reduzirMensagens(prev, { removerPrefixo: 2, ancora: m("b") })).toEqual([m("c"), m("novo-1"), m("novo-2")]);
  });
  it("começo do histórico já mudou (âncora não confere): não tira nada", () => {
    const prev = [m("x"), m("y"), m("c")];
    expect(reduzirMensagens(prev, { removerPrefixo: 2, ancora: m("b") })).toBe(prev);
  });
  it("histórico mais curto que o prefixo: não tira nada", () => {
    const prev = [m("a")];
    expect(reduzirMensagens(prev, { removerPrefixo: 2, ancora: m("b") })).toBe(prev);
  });
  it("array acrescenta e replace substitui, como antes", () => {
    expect(reduzirMensagens([m("a")], [m("b")])).toEqual([m("a"), m("b")]);
    expect(reduzirMensagens([m("a")], { replace: [m("z")] })).toEqual([m("z")]);
  });
});
