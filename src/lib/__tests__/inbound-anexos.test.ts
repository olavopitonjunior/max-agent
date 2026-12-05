import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `runQueued` e os ANEXOS da resposta (`enviar_documento`, PR4).
 *
 * O texto sai primeiro; depois cada arquivo no seu cinto de transporte. Anexo que não sai (`{fallback:"link"}` ou
 * exceção) vira UM segundo texto curto com o link DAQUELE item; nunca marca a linha como falha, nunca lança e o
 * link assinado (credencial de 10 minutos) nunca vai ao banco.
 */

const query = vi.fn();
const sendText = vi.fn();
const sendDocument = vi.fn();
const falha = { commit: false };
/** Teto do texto do transporte (Meta 10 s; bridge do Newton 15 s): é o que o anexo reserva para o link de fallback. */
const textoDoTransporte = { ms: 10_000 };
const rawQuery = async (sql: string, params: unknown[] = []) => {
  if (falha.commit && sql.trim().toUpperCase() === "COMMIT") throw new Error("commit_falhou");
  if (sql.startsWith("SELECT id FROM inbound_queue")) return { rows: [{ id: params[0] }] };
  return { rows: await query(sql, params) };
};
vi.mock("../db", () => ({
  query,
  db: () => ({
    query: rawQuery,
    connect: async () => ({ query: rawQuery, release: vi.fn() }),
  }),
}));
vi.mock("../transport", () => ({
  sendText,
  sendDocument,
  connectionStatus: vi.fn().mockResolvedValue({ connected: true }),
  markReadTyping: vi.fn().mockResolvedValue(true),
  tetoDoTextoMs: () => textoDoTransporte.ms,
  provider: () => "meta",
  capabilities: () => ({ templates: true, window24h: true, media: true, groups: false, status: true, typing: true, interactive: true, reactions: true, documents: true }),
}));
vi.mock("../janela24h", () => ({ janelaAberta: vi.fn().mockResolvedValue(true), abrirJanela: vi.fn() }));
vi.mock("@/graph/graph", () => ({ seedNotification: vi.fn(), runTurn: vi.fn() }));
vi.mock("../connection", () => ({ observeConnection: vi.fn() }));
vi.mock("../identity", () => ({ remetenteConhecido: vi.fn().mockResolvedValue(true), resolveIdentity: vi.fn() }));

const { runQueued } = await import("../inbound");
const { runTurn } = await import("@/graph/graph");

const TOKEN = "TOKEN.ASSINATURA-SECRETA";
const LINK = `https://staging.imobpro.ia.br/api/public/max-documento?t=${TOKEN}`;
const ANEXO = { url: LINK, nome: "Contrato Final.pdf", mime: "application/pdf", tamanhoBytes: 183_204 };
const TEXTO = "Pronto, é o contrato.\n\nAqui está \"Contrato Final.pdf\" (versão 2).";
const GRAVADO = "Pronto, é o contrato.\n\nAqui está \"Contrato Final.pdf\" (versão 2).";

const row = (extra: Record<string, unknown> = {}) => ({
  id: "in-a1", message_id: "wamid.in-a1", from_phone: "5511999990000", group_id: null,
  kind: "text", text: "me manda o contrato", media_url: null, mime_type: null, sender_name: null,
  reply_to_message_id: null, timestamp_ms: Date.now() - 5_000, button_payload: null,
  attempts: 1, reply_text: null, last_send_started_at: null, ...extra,
});

const turno = (extra: Record<string, unknown> = {}) => ({
  reply: TEXTO, afterReply: vi.fn().mockResolvedValue(undefined), anexos: [ANEXO], ...extra,
});

/** Tudo o que foi gravado no banco (SQL + parâmetros) neste teste. */
const gravado = () => JSON.stringify(query.mock.calls);
const textosEnviados = () => sendText.mock.calls.map(([p]) => p.body as string);
const statusFinal = () =>
  query.mock.calls.filter(([sql]) => String(sql).includes("SET status = 'done'") || String(sql).includes("SET status = 'failed'") || String(sql).includes("status='done'")).map(([sql]) => String(sql));

beforeEach(() => {
  vi.clearAllMocks();
  query.mockReset().mockResolvedValue([]);
  sendText.mockReset().mockResolvedValue({ messageId: "wamid.TXT" });
  sendDocument.mockReset().mockResolvedValue({ messageId: "wamid.DOC" });
  falha.commit = false;
  textoDoTransporte.ms = 10_000;
  vi.mocked(runTurn).mockReset();
});

describe("runQueued — anexos da resposta", () => {
  it("anexa DEPOIS do texto, com nome, mime, citação e o instante da mensagem recebida; sem segundo texto", async () => {
    vi.mocked(runTurn).mockResolvedValue(turno() as never);
    const r = row();

    expect(await runQueued(r as never)).toBe("done");

    expect(sendText).toHaveBeenCalledTimes(1);
    expect(textosEnviados()[0]).toBe(TEXTO);
    expect(sendDocument).toHaveBeenCalledTimes(1);
    expect(sendDocument.mock.calls[0][0]).toEqual({
      to: "5511999990000", url: LINK, filename: "Contrato Final.pdf", mime: "application/pdf",
      quoteMessageId: "wamid.in-a1", inboundAtMs: r.timestamp_ms, prazoFinalMs: expect.any(Number),
    });
    expect(sendText.mock.invocationCallOrder[0]).toBeLessThan(sendDocument.mock.invocationCallOrder[0]);
  });

  it("legenda do anexo vai como caption", async () => {
    vi.mocked(runTurn).mockResolvedValue(turno({ anexos: [{ ...ANEXO, legenda: "Contrato (versão 2)" }] }) as never);
    await runQueued(row() as never);
    expect(sendDocument.mock.calls[0][0].caption).toBe("Contrato (versão 2)");
  });

  it("{fallback:'link'}: UM segundo texto curto com o link daquele item; a linha termina done, nunca failed", async () => {
    vi.mocked(runTurn).mockResolvedValue(turno() as never);
    sendDocument.mockResolvedValue({ fallback: "link" });

    expect(await runQueued(row() as never)).toBe("done");

    expect(sendText).toHaveBeenCalledTimes(2);
    const segundo = textosEnviados()[1];
    expect(segundo).toContain(LINK);
    expect(segundo).toContain("Contrato Final.pdf");
    expect(segundo).toMatch(/10 minutos/);
    expect(segundo.length).toBeLessThan(400);
    expect(statusFinal().some((s) => s.includes("failed"))).toBe(false);
  });

  it("exceção do envio do documento: mesmo fallback em texto, sem derrubar a resposta", async () => {
    vi.mocked(runTurn).mockResolvedValue(turno() as never);
    sendDocument.mockRejectedValue(new Error(`boom em ${LINK}`));

    expect(await runQueued(row() as never)).toBe("done");

    expect(sendText).toHaveBeenCalledTimes(2);
    expect(textosEnviados()[1]).toContain(LINK);
    expect(statusFinal().some((s) => s.includes("failed"))).toBe(false);
  });

  it("falha também no texto do fallback: engolida, a linha segue done e nada lança", async () => {
    vi.mocked(runTurn).mockResolvedValue(turno() as never);
    sendDocument.mockResolvedValue({ fallback: "link" });
    sendText.mockResolvedValueOnce({ messageId: "wamid.TXT" }).mockRejectedValueOnce(new Error("meta fora"));

    await expect(runQueued(row() as never)).resolves.toBe("done");
    expect(statusFinal().some((s) => s.includes("failed"))).toBe(false);
  });

  it("vários anexos: cada um no seu cinto; só o que falhou ganha texto com o link dele", async () => {
    const OUTRO = { ...ANEXO, url: `${LINK}-2`, nome: "Certidões.zip", mime: "application/zip" };
    vi.mocked(runTurn).mockResolvedValue(turno({ anexos: [ANEXO, OUTRO] }) as never);
    sendDocument.mockResolvedValueOnce({ messageId: "wamid.DOC1" }).mockResolvedValueOnce({ fallback: "link" });

    expect(await runQueued(row() as never)).toBe("done");

    expect(sendDocument).toHaveBeenCalledTimes(2);
    expect(sendText).toHaveBeenCalledTimes(2);
    expect(textosEnviados()[1]).toContain(`${LINK}-2`);
    expect(textosEnviados()[1]).not.toContain(`${LINK}\n`);
  });

  it("cinto recusa (privacidade apagada / humano assumiu): para tudo, sem mandar link", async () => {
    const OUTRO = { ...ANEXO, url: `${LINK}-2`, nome: "Certidões.zip" };
    vi.mocked(runTurn).mockResolvedValue(turno({ anexos: [ANEXO, OUTRO] }) as never);
    sendDocument.mockRejectedValue(new Error("control_conflict"));

    expect(await runQueued(row() as never)).toBe("done");

    expect(sendDocument).toHaveBeenCalledTimes(1);
    expect(sendText).toHaveBeenCalledTimes(1);
  });

  it("marcador ao final: nome com formatação do WhatsApp não forja negrito no texto do fallback", async () => {
    vi.mocked(runTurn).mockResolvedValue(turno({ anexos: [{ ...ANEXO, nome: "*URGENTE* _x_.pdf" }] }) as never);
    sendDocument.mockResolvedValue({ fallback: "link" });
    await runQueued(row() as never);
    const linhaDoNome = textosEnviados()[1].split("\n")[0];
    expect(linhaDoNome).not.toMatch(/[*_~`]/);
  });

  it("sem anexos: nada muda (um texto, nenhum documento)", async () => {
    vi.mocked(runTurn).mockResolvedValue(turno({ anexos: undefined }) as never);
    expect(await runQueued(row() as never)).toBe("done");
    expect(sendText).toHaveBeenCalledTimes(1);
    expect(sendDocument).not.toHaveBeenCalled();
  });

  it("capability desligada (T4a): sem anexo, o texto sai com os argumentos de sempre, sem teto próprio e sem prazo de anexo", async () => {
    for (const anexos of [undefined, []]) {
      sendText.mockClear();
      vi.mocked(runTurn).mockResolvedValue(turno({ reply: "Olá, tudo bem?", anexos }) as never);
      expect(await runQueued(row() as never)).toBe("done");
      expect(sendDocument).not.toHaveBeenCalled();
      expect(sendText).toHaveBeenCalledTimes(1);
      const [args] = sendText.mock.calls[0];
      expect(args).toMatchObject({ to: "5511999990000", body: "Olá, tudo bem?" });
      expect("timeoutMs" in args).toBe(false);
    }
  });
});

describe("runQueued — o link assinado nunca vai ao banco", () => {
  it("anexo com fallback: o link só existe no segundo texto enviado; nenhuma gravação o leva", async () => {
    vi.mocked(runTurn).mockResolvedValue(turno() as never);
    sendDocument.mockResolvedValue({ fallback: "link" });

    await runQueued(row() as never);

    expect(textosEnviados()[1]).toContain(LINK);
    expect(gravado()).not.toContain(TOKEN);
    expect(gravado()).not.toMatch(/max-documento/);
  });

  it("envio por link no texto: grava `replyGravado` (com [link enviado]) e a pessoa recebe o link", async () => {
    const real = `Pronto.\n\nAqui está "Contrato.pdf":\n${LINK}\nO link vale por 10 minutos.`;
    const copia = `Pronto.\n\nAqui está "Contrato.pdf":\n[link enviado]\nO link vale por 10 minutos.`;
    vi.mocked(runTurn).mockResolvedValue({ reply: real, replyGravado: copia, afterReply: vi.fn().mockResolvedValue(undefined) } as never);

    expect(await runQueued(row() as never)).toBe("done");

    expect(textosEnviados()[0]).toContain(LINK);
    const update = query.mock.calls.find(([sql]) => String(sql).includes("reply_text=$2"));
    expect(update?.[1][1]).toBe(copia);
    expect(gravado()).not.toContain(TOKEN);
  });
});

describe("runQueued — retentativa (limitação conhecida)", () => {
  it("reenvia só o reply_text; o marcador [link enviado] não chega cru à pessoa e nenhum anexo é reenviado", async () => {
    const r = row({ attempts: 2, reply_text: `Aqui está "Contrato.pdf":\n[link enviado]\nO link vale por 10 minutos.` });

    expect(await runQueued(r as never)).toBe("done");

    expect(runTurn).not.toHaveBeenCalled();
    expect(sendDocument).not.toHaveBeenCalled();
    expect(sendText).toHaveBeenCalledTimes(1);
    expect(textosEnviados()[0]).not.toContain("[link enviado]");
    expect(textosEnviados()[0]).toContain("peça o documento de novo");
  });

  it("a linha de validade some junto com o marcador: a reenvio não afirma '10 minutos' nem 'válido até' de um link que não vai", async () => {
    const r = row({ attempts: 2, reply_text: `Aqui está "Contrato.pdf":\n[link enviado]\nO link vale por 10 minutos.` });
    await runQueued(r as never);
    expect(textosEnviados()[0]).toBe(`Aqui está "Contrato.pdf":\n(o link não é reenviado; peça o documento de novo)`);
    expect(textosEnviados()[0]).not.toMatch(/10 minutos/);

    sendText.mockClear();
    const c = row({ attempts: 2, reply_text: `Link das certidões do negócio:\n[link enviado]\nVálido até 14/12/2026.` });
    await runQueued(c as never);
    expect(textosEnviados()[0]).toBe(`Link das certidões do negócio:\n(o link não é reenviado; peça o documento de novo)`);
    expect(textosEnviados()[0]).not.toMatch(/Válido até|10 minutos/);
  });

  it("retentativa de uma resposta comum segue idêntica", async () => {
    expect(await runQueued(row({ attempts: 2, reply_text: "Resposta pronta" }) as never)).toBe("done");
    expect(textosEnviados()).toEqual(["Resposta pronta"]);
  });
});

describe("runQueued — o cinto envolve só o envio (2º argumento do sendDocument)", () => {
  /** Simula o transporte real: prepara fora do cinto e chama o 2º argumento com o envio. */
  const comEnvio = (resultado: unknown, commitFalha = false) =>
    sendDocument.mockImplementation(async (_p: unknown, cinto: (e: () => Promise<unknown>) => Promise<unknown>) => {
      falha.commit = commitFalha; // a resposta principal já foi commitada; só o cinto do anexo falha no COMMIT
      return cinto(async () => resultado);
    });

  it("recebe o executor do cinto; ao usá-lo, a trava da linha é tomada (SELECT ... FOR UPDATE)", async () => {
    vi.mocked(runTurn).mockResolvedValue(turno() as never);
    comEnvio({ messageId: "wamid.DOC" });

    expect(await runQueued(row() as never)).toBe("done");

    expect(typeof sendDocument.mock.calls[0][1]).toBe("function");
    expect(sendText).toHaveBeenCalledTimes(1);
  });

  it("COMMIT falha DEPOIS de {fallback:'link'}: nada foi entregue, então o link em texto AINDA sai", async () => {
    vi.mocked(runTurn).mockResolvedValue(turno() as never);
    comEnvio({ fallback: "link" }, true);

    expect(await runQueued(row() as never)).toBe("done");

    const textos = textosEnviados();
    expect(textos).toHaveLength(2);
    expect(textos[1]).toContain(LINK);
  });

  it("COMMIT falha DEPOIS de o provedor aceitar o documento: conta como anexado, sem link", async () => {
    vi.mocked(runTurn).mockResolvedValue(turno() as never);
    comEnvio({ messageId: "wamid.DOC" }, true);

    expect(await runQueued(row() as never)).toBe("done");

    expect(textosEnviados()).toHaveLength(1);
  });
});

describe("runQueued — orçamento de tempo dos anexos (60 s do turno, 5 s de margem para o link)", () => {
  const T0 = Date.UTC(2026, 11, 4, 12, 0, 0);
  const PRAZO = (inicio: number) => inicio + 60_000 - 5_000;
  /** Fim do passo do ANEXO: o prazo final menos o teto do texto do transporte (10 s) e 2 s de folga, para o link. */
  const PRAZO_ANEXO = (inicio: number, textoMs = 10_000) => PRAZO(inicio) - (textoMs + 2_000);
  const OUTRO = (n: number) => ({ ...ANEXO, url: `${LINK}-${n}`, nome: `Doc ${n}.pdf` });
  const avanca = (ms: number) => vi.setSystemTime(Date.now() + ms);

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(T0);
    vi.stubEnv("MAX_TURNO_ORCAMENTO_MS", "");
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it("(a) com folga: tenta anexar, passa o prazo do anexo (prazo final - teto do texto - 2 s) e não manda link", async () => {
    vi.mocked(runTurn).mockResolvedValue(turno() as never);
    expect(await runQueued(row({ timestamp_ms: T0 - 5_000 }) as never, T0)).toBe("done");
    expect(sendDocument).toHaveBeenCalledTimes(1);
    expect(sendDocument.mock.calls[0][0].prazoFinalMs).toBe(PRAZO_ANEXO(T0));
    expect(sendText).toHaveBeenCalledTimes(1);
  });

  it("MAX_TURNO_ORCAMENTO_MS troca o orçamento; valor inválido cai em 60 s", async () => {
    vi.mocked(runTurn).mockResolvedValue(turno() as never);
    vi.stubEnv("MAX_TURNO_ORCAMENTO_MS", "30000");
    await runQueued(row() as never, T0);
    expect(sendDocument.mock.calls[0][0].prazoFinalMs).toBe(T0 + 30_000 - 5_000 - 12_000);
    vi.stubEnv("MAX_TURNO_ORCAMENTO_MS", "abc");
    sendDocument.mockClear();
    await runQueued(row() as never, T0);
    expect(sendDocument.mock.calls[0][0].prazoFinalMs).toBe(PRAZO_ANEXO(T0));
  });

  it("(b) pouco tempo: ainda tenta, com o prazo final apertado (o transporte reduz o teto ao que resta)", async () => {
    vi.mocked(runTurn).mockResolvedValue(turno() as never);
    const inicio = T0 - 30_000; // 25 s até o prazo final, 13 s até o fim do passo do anexo
    await runQueued(row() as never, inicio);
    expect(sendDocument).toHaveBeenCalledTimes(1);
    expect(sendDocument.mock.calls[0][0].prazoFinalMs - Date.now()).toBe(13_000);
  });

  it("(c) quase sem tempo: nem chama o envio, o link sai na hora e a linha termina done", async () => {
    vi.mocked(runTurn).mockResolvedValue(turno() as never);
    const inicio = T0 - 53_000; // 2 s sobram: abaixo do mínimo útil de 3 s
    expect(await runQueued(row() as never, inicio)).toBe("done");
    expect(sendDocument).not.toHaveBeenCalled();
    expect(sendText).toHaveBeenCalledTimes(2);
    expect(textosEnviados()[1]).toContain(LINK);
    expect(statusFinal().some((s) => s.includes("failed"))).toBe(false);
    expect(gravado()).not.toContain(TOKEN);
  });

  it("(d) o orçamento acaba no meio do loop: os restantes ganham o link, nenhum se perde nem repete", async () => {
    const anexos = [ANEXO, OUTRO(2), OUTRO(3), OUTRO(4)];
    vi.mocked(runTurn).mockResolvedValue(turno({ anexos }) as never);
    // 1º anexa em 35 s (sobram 8 s até o fim do passo do anexo); o 2º leva 20 s e estoura o prazo: devolve fallback;
    // o 3º e o 4º nem tentam.
    sendDocument
      .mockImplementationOnce(async () => { avanca(35_000); return { messageId: "wamid.DOC1" }; })
      .mockImplementationOnce(async () => { avanca(20_000); return { fallback: "link" }; });

    expect(await runQueued(row() as never, T0)).toBe("done");

    expect(sendDocument).toHaveBeenCalledTimes(2);
    const textos = textosEnviados();
    // 1 texto da resposta + links do 2º, 3º e 4º; o 1º foi anexado e NÃO ganha link.
    expect(textos).toHaveLength(4);
    expect(textos.some((t) => t.includes(`${LINK}\n`))).toBe(false);
    for (const n of [2, 3, 4]) expect(textos.filter((t) => t.includes(`${LINK}-${n}`))).toHaveLength(1);
  });

  it("anexo pulado por falta de tempo não impede o seguinte de ser tentado se ainda houver prazo (nunca por ordem, só por relógio)", async () => {
    vi.mocked(runTurn).mockResolvedValue(turno({ anexos: [ANEXO, OUTRO(2)] }) as never);
    sendDocument.mockImplementationOnce(async () => { avanca(10_000); return { messageId: "wamid.DOC1" }; });
    await runQueued(row() as never, T0);
    expect(sendDocument).toHaveBeenCalledTimes(2);
    expect(textosEnviados()).toHaveLength(1);
  });

  describe("reserva do link de fallback (o anexo nunca come o tempo do texto)", () => {
    const timeoutsDosLinks = () => sendText.mock.calls.slice(1).map(([p]) => p.timeoutMs as number | undefined);

    it("o texto da resposta segue sem teto próprio (só o do transporte); o do link recebe timeoutMs", async () => {
      vi.mocked(runTurn).mockResolvedValue(turno() as never);
      sendDocument.mockResolvedValue({ fallback: "link" });
      await runQueued(row() as never, T0);
      expect(sendText.mock.calls[0][0]).not.toHaveProperty("timeoutMs");
      expect(timeoutsDosLinks()).toEqual([10_000]);
    });

    it("bridge do Newton (texto de 15 s): o passo do anexo termina 17 s antes do prazo final", async () => {
      textoDoTransporte.ms = 15_000;
      vi.mocked(runTurn).mockResolvedValue(turno() as never);
      await runQueued(row() as never, T0);
      expect(sendDocument.mock.calls[0][0].prazoFinalMs).toBe(PRAZO(T0) - 17_000);
    });

    it("anexo lento que gasta TODO o seu passo: o link ainda tem o teto cheio do texto antes do prazo final", async () => {
      textoDoTransporte.ms = 15_000;
      vi.mocked(runTurn).mockResolvedValue(turno() as never);
      sendDocument.mockImplementationOnce(async (p: { prazoFinalMs: number }) => {
        avanca(p.prazoFinalMs - Date.now());
        return { fallback: "link" };
      });
      await runQueued(row() as never, T0);
      expect(Date.now()).toBe(PRAZO(T0) - 17_000);
      expect(timeoutsDosLinks()).toEqual([15_000]);
      expect(Date.now() + 15_000).toBeLessThanOrEqual(PRAZO(T0));
    });

    it("link depois de o relógio passar do passo: timeoutMs = menor entre o teto do texto e o que resta, com piso de 1 s", async () => {
      vi.mocked(runTurn).mockResolvedValue(turno({ anexos: [ANEXO, OUTRO(2), OUTRO(3)] }) as never);
      // O 1º anexo gasta tudo e deixa 4 s até o prazo final; os seguintes nem tentam anexar (sem tempo útil).
      sendDocument.mockImplementationOnce(async () => { avanca(PRAZO(T0) - 4_000 - Date.now()); return { fallback: "link" }; });
      // Cada texto leva 2,5 s: o 2º link tem 1,5 s de sobra, o 3º já passou do prazo (piso de 1 s).
      sendText.mockImplementation(async () => { avanca(2_500); return { messageId: "wamid.TXT" }; });
      await runQueued(row() as never, T0);
      expect(sendDocument).toHaveBeenCalledTimes(1);
      expect(timeoutsDosLinks()).toEqual([4_000, 1_500, 1_000]);
      expect(timeoutsDosLinks().every((t) => (t ?? 0) <= 10_000)).toBe(true);
    });

    it("sem tempo útil no passo do anexo mas com tempo até o prazo final: nem tenta anexar e o link sai com teto cheio", async () => {
      vi.mocked(runTurn).mockResolvedValue(turno() as never);
      const inicio = T0 - 42_000; // o passo do anexo acaba em T0 + 1 s: abaixo do mínimo de 3 s
      expect(await runQueued(row() as never, inicio)).toBe("done");
      expect(sendDocument).not.toHaveBeenCalled();
      expect(textosEnviados()[1]).toContain(LINK);
      expect(timeoutsDosLinks()).toEqual([10_000]);
    });

    it("vários anexos: todos recebem o mesmo prazo do anexo e cada link de fallback leva o seu teto", async () => {
      vi.mocked(runTurn).mockResolvedValue(turno({ anexos: [ANEXO, OUTRO(2)] }) as never);
      sendDocument.mockResolvedValue({ fallback: "link" });
      await runQueued(row() as never, T0);
      expect(sendDocument.mock.calls.map(([p]) => p.prazoFinalMs)).toEqual([PRAZO_ANEXO(T0), PRAZO_ANEXO(T0)]);
      expect(timeoutsDosLinks()).toEqual([10_000, 10_000]);
    });
  });
});
