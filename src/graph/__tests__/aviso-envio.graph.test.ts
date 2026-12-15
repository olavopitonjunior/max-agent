import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Identity } from "@/lib/identity";
import type { Aviso } from "@/lib/aviso/schema";
import { VETOR_DOCUMENT_LIST_USER } from "./documentos-vectors";
import { VETOR_DOCUMENT_SEND_USER } from "./documentos-envio-vectors";
import { withExecution } from "@/lib/runtime/context";

/**
 * Toque no aviso "contrato pronto" (Newton) atravessando o `runTurn`, sem modelo: o arquivo (ou o link) vai à pessoa
 * pelo MESMO caminho do `document.send` do despachante (`TURNO_CRU` + `blindarEnvioDeDocumento`); o checkpoint e a
 * cópia gravada só têm `[link enviado]`. A pasta ("2") deixa o mapa de referências no state.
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
  fetchProfile: vi.fn().mockResolvedValue({
    enabled: true, model: "x", instructions: null,
    maxPolicy: { byRole: { admin: ["deal.list", "document.send", "document.list"] } },
  }),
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

const { runTurn, getCheckpointer } = await import("../graph");
const { resolveIdentity } = await import("@/lib/identity");
const { consultarEscopo } = await import("@/lib/scope");
const { registrarTurn } = await import("@/lib/turnlog");
const { complete } = await import("@/lib/llm");
const { dadosDoAviso } = await import("@/lib/aviso-botao");

const llm = vi.mocked(complete);
const escopo = vi.mocked(consultarEscopo);

const ORG = "org-aviso-envio";
const FONE = "5511987654321";
const CANDIDATO = { orgId: ORG, orgName: "Newcore", kind: "user" as const, userId: "u1", userName: "Marcia" };
const TOKEN = "PAYLOAD-FALSO-DO-TESTE.ASSINATURA-FALSA-DO-TESTE";
const LINK = `https://staging.imobpro.ia.br/api/public/max-documento?t=${TOKEN}`;
let seq = 0;

const AVISO: Aviso = {
  v: 1,
  evento: "contrato_pronto",
  nivel: "B",
  emoji: "📄",
  titulo: "Contrato pronto",
  negocio: "Venda da Rua A",
  frase: "O contrato está pronto.",
  itens: [],
  itensExtras: 0,
  link: { rotulo: "Abrir negócio", url: "https://staging.imobpro.ia.br/deals/d1" },
  acoes: [
    { id: "enviar_contrato", alvoId: "d1" },
    { id: "enviar_pasta", alvoId: "d1" },
    { id: "enviar_certidoes", alvoId: "d1" },
  ],
  forma: "botoes",
};

function msg(text: string, buttonPayload: string | null) {
  return {
    messageId: `wamid.AVE${++seq}`, fromPhone: FONE, groupId: null, kind: "text", text,
    mediaUrl: null, mimeType: null, timestampMs: Date.now(), senderName: "Marcia", replyToMessageId: null, buttonPayload,
  } as Parameters<typeof runTurn>[0];
}

async function toque(texto: string, payload: string) {
  return withExecution(
    {
      orgId: ORG, subject: { kind: "user", userId: "u1" }, conversationId: `aviso-envio-${ORG}`,
      taskId: "00000000-0000-4000-8000-0000000000a1", mode: "live", workflowVersion: "max-v1",
      controlVersion: 0, deadline: Date.now() + 30_000, budgetUsd: 0.25, maxConcurrency: 1,
    },
    () => runTurn(msg(texto, payload))
  );
}

const uso = { model: "x", promptTokens: 1, completionTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0.001, generationId: null, latencyMs: 1, success: true };

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("MAX_ROLLOUT_ORGS", JSON.stringify({ [ORG]: ["queries"] }));
  vi.stubEnv("MAX_EXTENDED_QUERIES", "true");
  vi.stubEnv("CONTRACTMAKER_API_URL", "https://staging.imobpro.ia.br");
  const resolved: Identity = { kind: "resolved", candidate: CANDIDATO, org: { orgId: ORG, orgName: "Newcore", apiToken: "t" } };
  vi.mocked(resolveIdentity).mockResolvedValue(resolved);
  vi.spyOn(dadosDoAviso, "carregar").mockResolvedValue({
    id: "row1", org_id: ORG, phone: FONE, audience: "platform_user", status: "sent", deal_id: "d1",
    sent_at: new Date(Date.now() - 60 * 60_000), aviso: AVISO, recipient_name: "Marcia", title: "t", body: "b",
    link_url: AVISO.link!.url, org_name: "Newcore", kind: "contrato_pronto", params: null,
  });
  vi.spyOn(dadosDoAviso, "reivindicar").mockResolvedValue(true);
  vi.spyOn(dadosDoAviso, "liberar").mockResolvedValue(undefined);
  escopo.mockImplementation((async (p: { verb: string }) =>
    p.verb === "document.send"
      ? {
          items: [{ tipo: "contrato", nome: "Contrato de Compra e Venda.pdf", mime: "application/pdf", tamanho_bytes: 183_204, versao: 2, link_assinado: LINK, expira_em: "2026-12-04T20:10:00.000Z" }],
          truncated: false,
        }
      : JSON.parse(VETOR_DOCUMENT_LIST_USER)) as never);
});
afterEach(() => vi.unstubAllEnvs());

/** Tudo o que o saver guardou (checkpoints e escritas pendentes), com os bytes decodificados em texto. */
async function tudoQueOCheckpointerGuardou(): Promise<string> {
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

describe("aviso contrato_pronto no grafo (envio)", () => {
  it('"1" com o transporte que anexa: 1 anexo com a URL real, checkpoint sem a URL, sem modelo', async () => {
    vi.stubEnv("AGENT_TRANSPORT", "");
    const r = await toque("1. Contrato em PDF", "av:row1:enviar_contrato");
    await r.afterReply();

    expect(escopo).toHaveBeenCalledWith(expect.objectContaining({ verb: "document.send", args: { negocio_id: "d1", tipo: "contrato" } }));
    expect(r.anexos).toEqual([expect.objectContaining({ url: LINK, nome: "Contrato de Compra e Venda.pdf" })]);
    expect(r.reply).not.toMatch(/https?:/);
    expect(llm).not.toHaveBeenCalled();
    const log = vi.mocked(registrarTurn).mock.calls.at(-1)![0];
    expect(JSON.stringify(log)).not.toContain(TOKEN);
    expect(JSON.stringify(log)).toContain("aviso_botao_envio_ok");
    const guardado = await tudoQueOCheckpointerGuardou();
    expect(guardado.includes("aviso_botao_envio_ok")).toBe(true); // o dump enxerga o estado de verdade
    expect(guardado.includes(TOKEN)).toBe(false);
    expect(/max-documento/.test(guardado)).toBe(false);
  });

  it('"1" sem anexo (link no texto): a pessoa recebe o link UMA vez; gravado e checkpoint só têm [link enviado]', async () => {
    vi.stubEnv("AGENT_TRANSPORT", "log");
    const r = await toque("1. Contrato em PDF", "av:row1:enviar_contrato");
    await r.afterReply();

    expect(r.anexos ?? []).toEqual([]);
    expect(r.reply).toContain(LINK);
    expect(r.reply!.split(LINK).length - 1).toBe(1);
    expect(r.replyGravado).toContain("[link enviado]");
    expect(r.replyGravado).not.toContain(TOKEN);
    const log = vi.mocked(registrarTurn).mock.calls.at(-1)![0];
    expect(JSON.stringify(log)).not.toContain(TOKEN);
    expect(log.replyText).toContain("[link enviado]");
    const guardado = await tudoQueOCheckpointerGuardou();
    expect(guardado.includes(TOKEN)).toBe(false);
    expect(guardado.includes("[link enviado]")).toBe(true);
  });

  it('"2" lista a pasta e deixa o mapa de referências no checkpoint (sem anexo, sem link)', async () => {
    vi.stubEnv("AGENT_TRANSPORT", "");
    const r = await toque("2. Documentos da pasta", "av:row1:enviar_pasta");
    await r.afterReply();

    expect(r.reply).toContain("Documentos da pasta:");
    expect(r.reply).toContain("RG do vendedor.pdf");
    expect(r.anexos ?? []).toEqual([]);
    const guardado = await tudoQueOCheckpointerGuardou();
    expect(guardado).toContain("att-1");
    expect(guardado).toContain("RG do vendedor.pdf");
  });
  it('"2" abre a pergunta "qual arquivo?" como o despachante: a resposta "o RG" envia ESSE arquivo (document.send com o id), sem o modelo escolher', async () => {
    vi.stubEnv("AGENT_TRANSPORT", "");
    const r1 = await toque("2. Documentos da pasta", "av:row1:enviar_pasta");
    await r1.afterReply();
    expect(r1.reply).toContain("RG do vendedor.pdf");
    expect(r1.reply).not.toMatch(/arq-|att-1/);
    expect(llm).not.toHaveBeenCalled();

    const itemEnvio = (JSON.parse(VETOR_DOCUMENT_SEND_USER) as { items: Record<string, unknown>[] }).items[0]!;
    escopo.mockImplementation((async (p: { verb: string; args: Record<string, unknown> }) =>
      p.verb === "document.send"
        ? { items: [{ ...itemEnvio, tipo: "anexo", nome: "RG do vendedor.pdf", versao: null }], truncated: false }
        : JSON.parse(VETOR_DOCUMENT_LIST_USER)) as never);
    // O modelo erra o código do arquivo: quem decide é o texto da pessoa, casado com a lista que o aviso mostrou.
    llm.mockResolvedValueOnce({ text: "", toolCalls: [{ name: "enviar_documento", args: { numero: 1, tipo: "anexo", documento_ref: "arq-zzzz" } }], usage: uso } as never);
    llm.mockResolvedValue({ text: "Pronto.", toolCalls: [], usage: uso } as never);

    const r2 = await withExecution(
      {
        orgId: ORG, subject: { kind: "user", userId: "u1" }, conversationId: `aviso-envio-${ORG}`,
        taskId: "00000000-0000-4000-8000-0000000000a2", mode: "live", workflowVersion: "max-v1",
        controlVersion: 0, deadline: Date.now() + 30_000, budgetUsd: 0.25, maxConcurrency: 1,
      },
      () => runTurn(msg("o RG", null))
    );
    await r2.afterReply();

    const envios = escopo.mock.calls.map((c) => c[0] as { verb: string; args: Record<string, unknown> }).filter((c) => c.verb === "document.send");
    expect(envios).toHaveLength(1);
    expect(envios[0]!.args).toEqual({ negocio_id: "d1", tipo: "anexo", documento_id: "att-1" });
    expect(r2.anexos).toEqual([expect.objectContaining({ nome: "RG do vendedor.pdf" })]);
  });
});
