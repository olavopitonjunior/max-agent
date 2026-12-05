import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Identity } from "@/lib/identity";
import { withExecution } from "@/lib/runtime/context";

/**
 * `enviar_documento` atravessando o `runTurn` de verdade (PR4): o que sai do turno para quem grava e envia.
 *
 * O link assinado de download (`/api/public/max-documento?t=<token>`) é credencial de 10 minutos. A resposta real vai
 * à pessoa com ele (envio por link no texto), mas a cópia que `inbound.ts` grava em `inbound_queue.reply_text` e a
 * auditoria do turno trazem `[link enviado]` no lugar. Com o transporte que anexa, o link nem está no texto: o
 * arquivo vai em `anexos`.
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

const ORG = "org-envio-runturn";
const CANDIDATO = { orgId: ORG, orgName: "RE/MAX Trio", kind: "user" as const, userId: "u1", userName: "Marcia" };
const TOKEN = "PAYLOAD-FALSO-DO-TESTE.ASSINATURA-FALSA-DO-TESTE";
const LINK = `https://staging.imobpro.ia.br/api/public/max-documento?t=${TOKEN}`;
let seq = 0;

const uso = { model: "x", promptTokens: 1, completionTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0.001, generationId: null, latencyMs: 1, success: true };

function msg(text: string) {
  return {
    messageId: `wamid.ENV${++seq}`, fromPhone: "5511987654321", groupId: null, kind: "text", text,
    mediaUrl: null, mimeType: null, timestampMs: null, senderName: "Marcia", replyToMessageId: null,
  } as Parameters<typeof runTurn>[0];
}

async function turno(texto: string) {
  return withExecution(
    {
      orgId: ORG, subject: { kind: "user", userId: "u1" }, conversationId: `envio-runturn-${Math.random()}`,
      taskId: "00000000-0000-4000-8000-0000000000e1", mode: "live", workflowVersion: "max-v1",
      controlVersion: 0, deadline: Date.now() + 30_000, budgetUsd: 0.25, maxConcurrency: 1,
    },
    () => runTurn(msg(texto))
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("MAX_ROLLOUT_ORGS", JSON.stringify({ [ORG]: ["queries"] }));
  vi.stubEnv("MAX_EXTENDED_QUERIES", "true");
  vi.stubEnv("CONTRACTMAKER_API_URL", "https://staging.imobpro.ia.br");
  const resolved: Identity = { kind: "resolved", candidate: CANDIDATO, org: { orgId: ORG, orgName: "RE/MAX Trio", apiToken: "t" } };
  vi.mocked(resolveIdentity).mockResolvedValue(resolved);
  escopo.mockImplementation((async (p: { verb: string }) =>
    p.verb === "document.send"
      ? {
          items: [{ tipo: "contrato", nome: "Contrato de Compra e Venda.pdf", mime: "application/pdf", tamanho_bytes: 183_204, versao: 2, link_assinado: LINK, expira_em: "2026-12-04T20:10:00.000Z" }],
          truncated: false,
        }
      : { items: [{ id: "negocio-id-1", etapa: "Documentação", nome: "Venda da Rua A" }], truncated: false }) as never);
  llm.mockResolvedValueOnce({ text: "", toolCalls: [{ name: "listar_negocios", args: {} }], usage: uso } as never);
  llm.mockResolvedValueOnce({ text: "", toolCalls: [{ name: "enviar_documento", args: { numero: 1, tipo: "contrato" } }], usage: uso } as never);
  llm.mockResolvedValue({ text: "Pronto, é o contrato da Rua A.", toolCalls: [], usage: uso } as never);
});
afterEach(() => vi.unstubAllEnvs());

describe("persistência do link assinado (runTurn)", () => {
  it("envio por LINK no texto: a pessoa recebe o link; a cópia gravada e a auditoria trazem [link enviado]", async () => {
    vi.stubEnv("AGENT_TRANSPORT", "log");
    const r = await turno("me manda o contrato do meu negócio");
    await r.afterReply();

    expect(r.reply).toContain(LINK);
    expect(r.anexos ?? []).toEqual([]);
    expect(r.replyGravado).toBeDefined();
    expect(r.replyGravado).not.toContain(TOKEN);
    expect(r.replyGravado).not.toMatch(/max-documento/);
    expect(r.replyGravado).toContain("[link enviado]");
    // O resto do texto do SISTEMA segue gravado; o texto livre do modelo não sai num turno de documento (Round 7 fix).
    expect(r.replyGravado).toContain('Aqui está "Contrato de Compra e Venda.pdf" (versão 2):');
    expect(r.replyGravado).toContain("O link vale por 10 minutos.");
    expect(r.replyGravado).not.toContain("Pronto, é o contrato da Rua A.");

    const log = vi.mocked(registrarTurn).mock.calls.at(-1)![0];
    expect(JSON.stringify(log)).not.toContain(TOKEN);
    expect(log.replyText).toContain("[link enviado]");
  });

  it("com o transporte que anexa: o link não está no texto (vai só em `anexos`), e nada a gravar além do texto", async () => {
    vi.stubEnv("AGENT_TRANSPORT", "");
    const r = await turno("me manda o contrato do meu negócio");
    await r.afterReply();

    expect(r.reply).not.toMatch(/https?:/);
    expect(r.anexos).toEqual([expect.objectContaining({ url: LINK, nome: "Contrato de Compra e Venda.pdf" })]);
    expect(r.replyGravado).toBeUndefined();
    const log = vi.mocked(registrarTurn).mock.calls.at(-1)![0];
    // A auditoria não recebe o anexo nem o link: só o texto da resposta.
    expect(JSON.stringify(log)).not.toContain(TOKEN);
  });

  it("certidoes_link: a pessoa recebe o link de compartilhamento, mas a cópia gravada e a auditoria o trazem como [link enviado]", async () => {
    vi.stubEnv("AGENT_TRANSPORT", "log");
    const COMPARTILHA = "TokenDeCompartilhamentoDasCertidoes9";
    const LINK_CERT = `https://staging.imobpro.ia.br/s/certidoes/${COMPARTILHA}`;
    escopo.mockImplementation((async (p: { verb: string }) =>
      p.verb === "document.send"
        ? {
            items: [{ tipo: "certidoes_link", nome: "Certidões do negócio", mime: "text/html", tamanho_bytes: 0, versao: null, link_assinado: LINK_CERT, expira_em: "2026-12-14T20:10:00.000Z" }],
            truncated: false,
          }
        : { items: [{ id: "negocio-id-1", etapa: "Documentação", nome: "Venda da Rua A" }], truncated: false }) as never);
    llm.mockReset();
    llm.mockResolvedValueOnce({ text: "", toolCalls: [{ name: "listar_negocios", args: {} }], usage: uso } as never);
    llm.mockResolvedValueOnce({ text: "", toolCalls: [{ name: "enviar_documento", args: { numero: 1, tipo: "certidoes_link" } }], usage: uso } as never);
    llm.mockResolvedValue({ text: "Pronto, é o link das certidões.", toolCalls: [], usage: uso } as never);
    const r = await turno("me manda o link das certidões do meu negócio");
    await r.afterReply();

    expect(r.reply).toContain(LINK_CERT);
    expect(r.replyGravado).toBeDefined();
    expect(r.replyGravado).not.toContain(COMPARTILHA);
    expect(r.replyGravado).not.toMatch(/\/s\/certidoes\//);
    expect(r.replyGravado).toContain("[link enviado]");
    const log = vi.mocked(registrarTurn).mock.calls.at(-1)![0];
    expect(JSON.stringify(log)).not.toContain(COMPARTILHA);
    expect(log.replyText).toContain("[link enviado]");
  });

  describe("checkpoint (T4-M6 / I3): o link assinado não vai para o checkpointer", () => {
    /** Tudo o que o saver guardou (checkpoints e escritas pendentes), com os bytes decodificados em texto. */
    async function tudoQueOCheckpointerGuardou(): Promise<string> {
      const { getCheckpointer } = await import("../graph");
      const saver = (await getCheckpointer()) as unknown as { storage: unknown; writes: unknown };
      const dec = new TextDecoder();
      const visitar = (v: unknown): unknown => {
        if (v instanceof Uint8Array) return dec.decode(v);
        if (Array.isArray(v)) return v.map(visitar);
        if (v && typeof v === "object") return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, visitar(x)]));
        return v;
      };
      return JSON.stringify([visitar(saver.storage), visitar(saver.writes)]);
    }

    it("envio por LINK no texto: nem a resposta, nem `textosDeEnvio` guardam o token; a pessoa o recebe", async () => {
      vi.stubEnv("AGENT_TRANSPORT", "log");
      const r = await turno("me manda o contrato do meu negócio");
      expect(r.reply).toContain(LINK);
      const guardado = await tudoQueOCheckpointerGuardou();
      expect(guardado.includes("Pronto, é o contrato da Rua A.")).toBe(true); // o dump enxerga o estado de verdade
      expect(guardado.includes(TOKEN)).toBe(false);
      expect(/max-documento/.test(guardado)).toBe(false);
    });

    it("com o transporte que anexa: `anexos[].url` não vai ao checkpointer, mas o anexo chega inteiro a quem entrega", async () => {
      vi.stubEnv("AGENT_TRANSPORT", "");
      const r = await turno("me manda o contrato do meu negócio");
      expect(r.anexos).toEqual([expect.objectContaining({ url: LINK, nome: "Contrato de Compra e Venda.pdf" })]);
      const guardado = await tudoQueOCheckpointerGuardou();
      expect(guardado.includes("Pronto, é o contrato da Rua A.")).toBe(true);
      expect(guardado.includes(TOKEN)).toBe(false);
      expect(/max-documento/.test(guardado)).toBe(false);
    });

    it("o modelo falha DEPOIS do envio: a resposta é o texto real do envio (com link) e o checkpointer segue sem o token", async () => {
      vi.stubEnv("AGENT_TRANSPORT", "log");
      llm.mockReset();
      llm.mockResolvedValueOnce({ text: "", toolCalls: [{ name: "listar_negocios", args: {} }], usage: uso } as never);
      llm.mockResolvedValueOnce({ text: "", toolCalls: [{ name: "enviar_documento", args: { numero: 1, tipo: "contrato" } }], usage: uso } as never);
      llm.mockRejectedValue(new Error("modelo fora do ar"));
      const r = await turno("me manda o contrato do meu negócio");
      expect(r.reply).toContain(LINK);
      const guardado = await tudoQueOCheckpointerGuardou();
      expect(guardado.includes(TOKEN)).toBe(false);
    });

    it("certidoes_link: o token de compartilhamento também fica fora do checkpointer", async () => {
      vi.stubEnv("AGENT_TRANSPORT", "log");
      const COMPARTILHA = "TokenDeCompartilhamentoDasCertidoes9";
      const LINK_CERT = `https://staging.imobpro.ia.br/s/certidoes/${COMPARTILHA}`;
      escopo.mockImplementation((async (p: { verb: string }) =>
        p.verb === "document.send"
          ? { items: [{ tipo: "certidoes_link", nome: "Certidões do negócio", mime: "text/html", tamanho_bytes: 0, versao: null, link_assinado: LINK_CERT, expira_em: "2026-12-14T20:10:00.000Z" }], truncated: false }
          : { items: [{ id: "negocio-id-1", etapa: "Documentação", nome: "Venda da Rua A" }], truncated: false }) as never);
      llm.mockReset();
      llm.mockResolvedValueOnce({ text: "", toolCalls: [{ name: "listar_negocios", args: {} }], usage: uso } as never);
      llm.mockResolvedValueOnce({ text: "", toolCalls: [{ name: "enviar_documento", args: { numero: 1, tipo: "certidoes_link" } }], usage: uso } as never);
      llm.mockResolvedValue({ text: "Pronto, é o link das certidões.", toolCalls: [], usage: uso } as never);
      const r = await turno("me manda o link das certidões do meu negócio");
      expect(r.reply).toContain(LINK_CERT);
      const guardado = await tudoQueOCheckpointerGuardou();
      expect(guardado.includes(COMPARTILHA)).toBe(false);
    });
  });

  it("turno SEM link assinado: nada muda (sem replyGravado, texto igual)", async () => {
    vi.stubEnv("AGENT_TRANSPORT", "log");
    llm.mockReset();
    llm.mockResolvedValue({ text: "Olá!", toolCalls: [], usage: uso } as never);
    const r = await turno("oi, tudo bem?");
    expect(r.reply).toContain("Olá!");
    expect(r.replyGravado).toBeUndefined();
    expect(r.anexos).toBeUndefined();
  });
});
