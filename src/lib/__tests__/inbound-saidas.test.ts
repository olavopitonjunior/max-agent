import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `runQueued` e as SAÍDAS ricas do turno (estúdio pelo WhatsApp, PR-C): botões com imagem, imagens e documentos, na
 * ordem do plano do provedor. O marcador at-most-once é gravado uma vez; a falha do PRIMEIRO envio derruba como o texto
 * (a retentativa reenvia o `reply_text`); a falha de um envio POSTERIOR não derruba nem repete o começo.
 */

const query = vi.fn();
const sendText = vi.fn();
const sendDocument = vi.fn();
const sendImage = vi.fn();
const prepararImagemDeCabecalho = vi.fn();
const caps = { interactive: true, images: true, documents: true };
const rawQuery = async (sql: string, params: unknown[] = []) => {
  if (sql.startsWith("SELECT id FROM inbound_queue")) return { rows: [{ id: params[0] }] };
  return { rows: await query(sql, params) };
};
vi.mock("../db", () => ({
  query,
  db: () => ({ query: rawQuery, connect: async () => ({ query: rawQuery, release: vi.fn() }) }),
}));
vi.mock("../transport", () => ({
  sendText,
  sendDocument,
  sendImage,
  prepararImagemDeCabecalho,
  capacidadesDeSaida: () => ({ ...caps }),
  connectionStatus: vi.fn().mockResolvedValue({ connected: true }),
  markReadTyping: vi.fn().mockResolvedValue(true),
  tetoDoTextoMs: () => 10_000,
  provider: () => "meta",
  capabilities: () => ({ templates: true, window24h: true, media: true, groups: false, status: true, typing: true, interactive: true, reactions: true, documents: true }),
}));
vi.mock("../janela24h", () => ({ janelaAberta: vi.fn().mockResolvedValue(true), abrirJanela: vi.fn() }));
vi.mock("@/graph/graph", () => ({ seedNotification: vi.fn(), runTurn: vi.fn() }));
vi.mock("../connection", () => ({ observeConnection: vi.fn() }));
vi.mock("../identity", () => ({ remetenteConhecido: vi.fn().mockResolvedValue(true), resolveIdentity: vi.fn() }));

const { runQueued } = await import("../inbound");
const { runTurn } = await import("@/graph/graph");

const img = (t: string) => `https://staging.imobpro.ia.br/api/public/max-documento?t=${t}.assinatura`;
const row = (extra: Record<string, unknown> = {}) => ({
  id: "in-s1", message_id: "wamid.in-s1", from_phone: "5511999990000", group_id: null,
  kind: "text", text: "crie um card", media_url: null, mime_type: null, sender_name: null,
  reply_to_message_id: null, timestamp_ms: Date.now() - 5_000, button_payload: null,
  attempts: 1, reply_text: null, last_send_started_at: null, ...extra,
});
const botoes = {
  tipo: "botoes" as const,
  corpo: "Montei 3 propostas.\nIndico a 2: A foto vende",
  opcoes: [{ id: "op:1", titulo: "1 · Preço" }, { id: "op:2", titulo: "2 · Foto" }, { id: "op:3", titulo: "3 · Frase" }],
  semBotao: "Montei 3 propostas.\nIndico a 2: A foto vende\n1 · Preço\n2 · Foto\n3 · Frase\nResponda 1, 2 ou 3.",
  imagem: { url: img("folha0001"), nome: "propostas.jpg" },
  semImagem: "Veja as propostas no estúdio:\nhttps://staging.imobpro.ia.br/marketing?draft=d1",
};
const AVISO_ARTE = "A arte foi gerada, mas não consegui anexar a imagem.\nBaixe no estúdio:\nhttps://staging.imobpro.ia.br/marketing?draft=d1";
const arte = [
  { tipo: "imagem" as const, imagem: { url: img("card000001"), nome: "arte-feed.jpg" }, semImagem: AVISO_ARTE },
  { tipo: "imagem" as const, imagem: { url: img("story00001"), nome: "arte-story.jpg" }, legenda: "Story", semImagem: AVISO_ARTE },
  { tipo: "texto" as const, corpo: "Legenda para copiar:\nTexto da legenda" },
  { tipo: "texto" as const, corpo: "Para o vídeo ou para editar com calma, abra no estúdio:\nhttps://staging.imobpro.ia.br/marketing?draft=d1" },
];
const turno = (saidas: unknown[], reply = "texto do turno") => ({ reply, saidas, afterReply: vi.fn().mockResolvedValue(undefined) });
const gravado = () => JSON.stringify(query.mock.calls);
const marcadores = () => query.mock.calls.filter(([sql]) => String(sql).includes("last_send_started_at=now()"));
const replyIdGravado = () => query.mock.calls.find(([sql]) => String(sql).includes("reply_message_id = $2"))?.[1][1];

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("CONTRACTMAKER_API_URL", "https://staging.imobpro.ia.br");
  Object.assign(caps, { interactive: true, images: true, documents: true });
  query.mockReset().mockResolvedValue([]);
  sendText.mockReset().mockResolvedValue({ messageId: "wamid.TXT" });
  sendDocument.mockReset().mockResolvedValue({ messageId: "wamid.DOC" });
  sendImage.mockReset().mockResolvedValue({ messageId: "wamid.IMG" });
  prepararImagemDeCabecalho.mockReset().mockResolvedValue({ imagemId: "MEDIA-H" });
  vi.mocked(runTurn).mockReset();
});

afterEach(() => vi.unstubAllEnvs());

describe("runQueued: saídas ricas", () => {
  it("Meta: UMA mensagem interativa com a imagem no cabeçalho; o id gravado é o dela; o marcador sai uma vez", async () => {
    vi.mocked(runTurn).mockResolvedValue(turno([botoes], botoes.semBotao) as never);
    expect(await runQueued(row() as never)).toBe("done");
    expect(sendText).toHaveBeenCalledTimes(1);
    expect(sendImage).not.toHaveBeenCalled();
    const p = sendText.mock.calls[0][0];
    expect(p.quoteMessageId).toBe("wamid.in-s1");
    // A imagem sobe à Meta ANTES (fora do cinto) e o cabeçalho vai por id: o link nunca chega ao sendText.
    expect(prepararImagemDeCabecalho).toHaveBeenCalledWith(expect.objectContaining({ to: "5511999990000", url: img("folha0001") }));
    expect(p.interativo).toEqual({ tipo: "botoes", corpo: botoes.corpo, opcoes: botoes.opcoes, imagemId: "MEDIA-H" });
    expect(p.body).toBe(botoes.semBotao);
    expect(marcadores()).toHaveLength(1);
    expect(replyIdGravado()).toBe("wamid.TXT");
    // O link assinado da imagem nunca vai ao banco.
    expect(gravado()).not.toContain("assinatura");
  });

  it("arte final: card, story com legenda, legenda para copiar e link, na ordem; só o primeiro cita", async () => {
    vi.mocked(runTurn).mockResolvedValue(turno(arte) as never);
    sendImage.mockResolvedValueOnce({ messageId: "wamid.IMG1" }).mockResolvedValueOnce({ messageId: "wamid.IMG2" });
    expect(await runQueued(row() as never)).toBe("done");
    expect(sendImage.mock.calls.map(([p]) => [p.url, p.legenda, p.quoteMessageId])).toEqual([
      [img("card000001"), undefined, "wamid.in-s1"],
      [img("story00001"), "Story", undefined],
    ]);
    expect(sendText.mock.calls.map(([p]) => p.body)).toEqual([arte[2].corpo, arte[3].corpo]);
    expect(sendImage.mock.calls[0][0]).toMatchObject({ inboundAtMs: expect.any(Number), prazoFinalMs: expect.any(Number) });
    const ordem = [...sendImage.mock.invocationCallOrder, ...sendText.mock.invocationCallOrder];
    expect(ordem).toEqual([...ordem].sort((a, b) => a - b));
    expect(replyIdGravado()).toBe("wamid.IMG1");
    expect(marcadores()).toHaveLength(1);
  });

  it("cabeçalho que não sobe (download, tipo, tamanho, upload): sai SEM imagem e com o link do estúdio no corpo dos botões e no texto reserva", async () => {
    vi.mocked(runTurn).mockResolvedValue(turno([botoes], botoes.semBotao) as never);
    prepararImagemDeCabecalho.mockResolvedValue({ fallback: "link" });
    expect(await runQueued(row() as never)).toBe("done");
    expect(sendText).toHaveBeenCalledTimes(1);
    const p = sendText.mock.calls[0][0];
    expect(p.interativo.imagemUrl).toBeUndefined();
    expect(p.interativo.imagemId).toBeUndefined();
    expect(p.interativo.corpo).toContain("https://staging.imobpro.ia.br/marketing?draft=d1");
    expect(p.interativo.corpo.startsWith("Montei 3 propostas.")).toBe(true);
    expect(Array.from(p.interativo.corpo).length).toBeLessThanOrEqual(1024);
    expect(p.interativo.opcoes).toEqual(botoes.opcoes);
    expect(p.body).toBe(`${botoes.semBotao}\n${botoes.semImagem}`);
  });

  it("arte: card sem tempo e sem rede: UM texto com o link do estúdio para as duas imagens, e a legenda e o link seguem", async () => {
    vi.mocked(runTurn).mockResolvedValue(turno(arte) as never);
    sendImage.mockResolvedValue({ fallback: "link" });
    expect(await runQueued(row() as never)).toBe("done");
    expect(sendText.mock.calls.map(([p]) => p.body)).toEqual([AVISO_ARTE, arte[2].corpo, arte[3].corpo]);
  });

  it("prazo do turno esgotado: as imagens que faltam viram UM texto com o link (nunca silêncio) e todo texto leva prazo próprio", async () => {
    // Orçamento mínimo: o prazo do anexo já passou; o card (1º passo) ainda tenta, o story (2º) é pulado sem rede.
    vi.stubEnv("MAX_TURNO_ORCAMENTO_MS", "10000");
    vi.mocked(runTurn).mockResolvedValue(turno(arte) as never);
    sendImage.mockResolvedValueOnce({ messageId: "wamid.IMG1" });
    expect(await runQueued(row() as never, Date.now()) as string).toBe("done");
    expect(sendImage).toHaveBeenCalledTimes(1);
    expect(sendText.mock.calls.map(([p]) => p.body)).toEqual([AVISO_ARTE, arte[2].corpo, arte[3].corpo]);
    for (const [p] of sendText.mock.calls) expect(typeof p.timeoutMs).toBe("number");
    expect(sendImage.mock.calls[0][0]).toMatchObject({ inboundAtMs: expect.any(Number), prazoFinalMs: expect.any(Number) });
  });

  it("imagem que lança no meio da arte: o link do estúdio sai uma vez e o resto segue", async () => {
    vi.mocked(runTurn).mockResolvedValue(turno(arte) as never);
    sendImage.mockResolvedValueOnce({ messageId: "wamid.IMG1" }).mockRejectedValueOnce(new Error("Meta 500"));
    expect(await runQueued(row() as never)).toBe("done");
    expect(sendText.mock.calls.map(([p]) => p.body)).toEqual([AVISO_ARTE, arte[2].corpo, arte[3].corpo]);
  });

  it("Newton (sem interativo e sem imagem, com documento): o arquivo vai como documento .jpg e depois o texto numerado", async () => {
    Object.assign(caps, { interactive: false, images: false, documents: true });
    vi.mocked(runTurn).mockResolvedValue(turno([botoes], botoes.semBotao) as never);
    expect(await runQueued(row() as never)).toBe("done");
    expect(sendImage).not.toHaveBeenCalled();
    expect(sendDocument).toHaveBeenCalledTimes(1);
    expect(sendDocument.mock.calls[0][0]).toMatchObject({ url: img("folha0001"), filename: "propostas.jpg", mime: "image/jpeg", quoteMessageId: "wamid.in-s1" });
    expect(sendText).toHaveBeenCalledTimes(1);
    expect(sendText.mock.calls[0][0].body).toContain("Responda 1, 2 ou 3.");
    expect(sendText.mock.calls[0][0].interativo).toBeUndefined();
  });

  it("sem imagem nem documento no canal: só o texto, com o link do estúdio no lugar da imagem", async () => {
    Object.assign(caps, { interactive: false, images: false, documents: false });
    vi.mocked(runTurn).mockResolvedValue(turno([botoes], botoes.semBotao) as never);
    expect(await runQueued(row() as never)).toBe("done");
    expect(sendDocument).not.toHaveBeenCalled();
    expect(sendText).toHaveBeenCalledTimes(1);
    expect(sendText.mock.calls[0][0].body).toContain("https://staging.imobpro.ia.br/marketing?draft=d1");
  });

  it("imagem que o transporte devolve como fallback: o texto de falha com o link entra no lugar", async () => {
    Object.assign(caps, { interactive: false, images: true, documents: false });
    vi.mocked(runTurn).mockResolvedValue(turno([botoes], botoes.semBotao) as never);
    sendImage.mockResolvedValue({ fallback: "link" });
    expect(await runQueued(row() as never)).toBe("done");
    expect(sendText.mock.calls.map(([p]) => p.body)).toEqual([botoes.semImagem, botoes.semBotao]);
  });

  it("o PRIMEIRO envio falha: como o texto, o marcador é limpo e a linha volta para a retentativa", async () => {
    vi.mocked(runTurn).mockResolvedValue(turno(arte) as never);
    sendImage.mockRejectedValue(new Error("Meta 500"));
    const r = await runQueued(row() as never);
    expect(r).not.toBe("done");
    expect(sendText).not.toHaveBeenCalled();
    expect(query.mock.calls.some(([sql]) => String(sql).includes("last_send_started_at = NULL"))).toBe(true);
  });

  it("um envio POSTERIOR falha: a linha termina done, o resto segue e nada se repete", async () => {
    vi.mocked(runTurn).mockResolvedValue(turno(arte) as never);
    sendImage.mockResolvedValueOnce({ messageId: "wamid.IMG1" }).mockRejectedValueOnce(new Error("Meta 500"));
    expect(await runQueued(row() as never)).toBe("done");
    expect(sendImage).toHaveBeenCalledTimes(2);
    // A imagem que falhou vira o texto com o link do estúdio; o resto segue e nada se repete.
    expect(sendText.mock.calls.map(([p]) => p.body)).toEqual([AVISO_ARTE, arte[2].corpo, arte[3].corpo]);
    expect(replyIdGravado()).toBe("wamid.IMG1");
  });

  it("retentativa (reply_text pronto): reenvia só o texto, sem saídas ricas", async () => {
    const r = await runQueued(row({ reply_text: "Montei 3 propostas." }) as never);
    expect(r).toBe("done");
    expect(runTurn).not.toHaveBeenCalled();
    expect(sendImage).not.toHaveBeenCalled();
    expect(sendText).toHaveBeenCalledTimes(1);
  });

  it("kill switch: nada sai e a linha fica retida sem tentativa", async () => {
    vi.stubEnv("MAX_OUTBOUND_KILL", "true");
    expect(await runQueued(row() as never)).toBe("retry");
    expect(sendText).not.toHaveBeenCalled();
    expect(sendImage).not.toHaveBeenCalled();
  });
});
