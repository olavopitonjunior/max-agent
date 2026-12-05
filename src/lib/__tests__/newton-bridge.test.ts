import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LINK_DE_DOWNLOAD_DO_CM, TOKEN_DE_DOWNLOAD_DO_CM } from "../../graph/__tests__/documentos-envio-vectors";
import { sendDocument, tetoDoTextoMs } from "../transport";
import { newtonBridgeAdapter } from "../transport/adapters/newton-bridge";
import { idDoBridge, idSintetico, textoDoBridge } from "../transport/newton-inbound";

/**
 * Contrato com o `whatsapp-newton-bridge` (`src/app/api/send/route.ts`):
 * `POST /api/send`, `Bearer BRIDGE_INTERNAL_TOKEN`, `{to, body, context?}`,
 * resposta `{provider, messageId, raw}`.
 */

const fetchMock = vi.fn();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("NEWTON_BRIDGE_URL", "https://bridge.example/");
  vi.stubEnv("NEWTON_BRIDGE_TOKEN", "tok-teste");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  fetchMock.mockReset();
});

function ok(json: unknown) {
  return new Response(JSON.stringify(json), { status: 200, headers: { "content-type": "application/json" } });
}

describe("newtonBridgeAdapter.sendText", () => {
  it("posta no /api/send com Bearer e devolve o messageId do bridge", async () => {
    fetchMock.mockResolvedValue(ok({ provider: "zapi", messageId: "ZAPI-1", raw: {} }));
    const r = await newtonBridgeAdapter.sendText({ to: "5511900000001", body: "oi" });
    expect(r).toEqual({ messageId: "ZAPI-1" });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://bridge.example/api/send");
    expect(init.method).toBe("POST");
    expect(init.headers.Authorization).toBe("Bearer tok-teste");
    expect(JSON.parse(init.body)).toEqual({ to: "5511900000001", body: "oi" });
  });

  it("corta o corpo em 4096", async () => {
    fetchMock.mockResolvedValue(ok({ messageId: "Z" }));
    await newtonBridgeAdapter.sendText({ to: "5511900000001", body: "x".repeat(5000) });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).body).toHaveLength(4096);
  });

  it("cita id real da Z-API, nunca o sintético da rota", async () => {
    fetchMock.mockResolvedValue(ok({ messageId: "Z" }));
    await newtonBridgeAdapter.sendText({ to: "5511900000001", body: "a", quoteMessageId: "3EB0ABC" });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).context).toEqual({ message_id: "3EB0ABC" });
    await newtonBridgeAdapter.sendText({ to: "5511900000001", body: "b", quoteMessageId: "newton:abc" });
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).context).toBeUndefined();
  });

  it("aceita grupo no formato do bridge e recusa destino fora dele sem rede", async () => {
    fetchMock.mockResolvedValue(ok({ messageId: "Z" }));
    await newtonBridgeAdapter.sendText({ to: "120363012345678901-group", body: "a" });
    await expect(newtonBridgeAdapter.sendText({ to: "+55 11 9999", body: "a" })).rejects.toThrow(
      "newton_bridge_destino_invalido"
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("erro HTTP do bridge vira newton_bridge_http_<status>, sem ecoar o corpo", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ error: "segredo-da-zapi" }), { status: 500 }));
    const err = await newtonBridgeAdapter.sendText({ to: "5511900000001", body: "a" }).catch((e) => e);
    expect(err.message).toBe("newton_bridge_http_500");
  });

  it("sem URL ou token lança antes de qualquer rede", async () => {
    vi.stubEnv("NEWTON_BRIDGE_TOKEN", "");
    await expect(newtonBridgeAdapter.sendText({ to: "5511900000001", body: "a" })).rejects.toThrow(
      "newton_bridge_nao_configurado"
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("messageId ausente na resposta vira null", async () => {
    fetchMock.mockResolvedValue(ok({ provider: "zapi" }));
    expect(await newtonBridgeAdapter.sendText({ to: "5511900000001", body: "a" })).toEqual({ messageId: null });
  });
});

describe("newtonBridgeAdapter: capacidades", () => {
  describe("teto do texto (reserva do link do anexo)", () => {
    let timeouts: number[];
    beforeEach(() => {
      timeouts = [];
      const original = AbortSignal.timeout.bind(AbortSignal);
      vi.spyOn(AbortSignal, "timeout").mockImplementation((ms: number) => {
        timeouts.push(ms);
        return original(ms);
      });
      fetchMock.mockImplementation(async () => ok({ messageId: "Z" }));
    });
    afterEach(() => vi.restoreAllMocks());

    it("sem timeoutMs usa 15 s; com timeoutMs usa o menor entre ele e 15 s", async () => {
      await newtonBridgeAdapter.sendText({ to: "5511900000001", body: "a" });
      await newtonBridgeAdapter.sendText({ to: "5511900000001", body: "a", timeoutMs: 4_000 });
      await newtonBridgeAdapter.sendText({ to: "5511900000001", body: "a", timeoutMs: 40_000 });
      expect(timeouts).toEqual([15_000, 4_000, 15_000]);
    });

    it("o transporte expõe o teto do texto: 15 s no bridge do Newton, 10 s na Meta", () => {
      vi.stubEnv("AGENT_DEPLOY_PROFILE", "newton");
      expect(tetoDoTextoMs()).toBe(15_000);
      vi.stubEnv("AGENT_DEPLOY_PROFILE", "");
      expect(tetoDoTextoMs()).toBe(10_000);
    });
  });

  it("texto livre sempre: sem template, sem janela, sem mídia, sem status", () => {
    expect(newtonBridgeAdapter.capabilities).toEqual({
      templates: false,
      window24h: false,
      media: false,
      groups: true,
      status: false,
      typing: false,
      interactive: false,
      reactions: false,
      documents: false,
    });
    expect(newtonBridgeAdapter.sendTemplate).toBeUndefined();
    expect(newtonBridgeAdapter.markReadTyping).toBeUndefined();
  });

  it("connectionStatus falha aberto e downloadMedia não baixa nada", async () => {
    expect((await newtonBridgeAdapter.connectionStatus()).connected).toBe(true);
    expect(await newtonBridgeAdapter.downloadMedia("x")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

/**
 * Anexo de documento pelo bridge (`POST /api/send` com `document`). O motor só valida o link e entrega ao
 * bridge, que baixa e manda à Z-API; atrás de `NEWTON_BRIDGE_DOCUMENTOS=true` (padrão desligado).
 */
describe("newtonBridgeAdapter: documentos", () => {
  // O literal EXATO que o CM emite (vetor de paridade; ver `documentos-envio-vectors.ts`).
  const BASE_CM = "https://staging.imobpro.ia.br";
  const SEGREDO = TOKEN_DE_DOWNLOAD_DO_CM;
  const LINK = LINK_DE_DOWNLOAD_DO_CM;
  const TO = "5511900000001";
  const params = (sobrescrever: Record<string, unknown> = {}) => ({
    to: TO,
    url: LINK,
    filename: "Contrato de Compra e Venda.pdf",
    mime: "application/pdf",
    caption: "Segue o contrato",
    ...sobrescrever,
  });
  const saidaDeLog = (espioes: { mock: { calls: unknown[][] } }[]) =>
    espioes.flatMap((e) => e.mock.calls).map((c) => c.map(String).join(" ")).join("\n");

  beforeEach(() => {
    vi.stubEnv("NEWTON_BRIDGE_DOCUMENTOS", "true");
    vi.stubEnv("AGENT_DEPLOY_PROFILE", "newton");
    vi.stubEnv("CONTRACTMAKER_API_URL", BASE_CM);
    vi.stubEnv("MAX_DOCUMENTO_ORIGENS", "");
  });

  it("declara documents:true só com NEWTON_BRIDGE_DOCUMENTOS=true e false sem", () => {
    expect(newtonBridgeAdapter.capabilities.documents).toBe(true);
    for (const v of ["", "false", "1", "yes", "TRUE"]) {
      vi.stubEnv("NEWTON_BRIDGE_DOCUMENTOS", v);
      expect(newtonBridgeAdapter.capabilities.documents).toBe(false);
    }
    vi.stubEnv("NEWTON_BRIDGE_DOCUMENTOS", " true ");
    expect(newtonBridgeAdapter.capabilities.documents).toBe(true);
    vi.unstubAllEnvs();
    expect(newtonBridgeAdapter.capabilities.documents).toBe(false); // env ausente: inerte
    // O resto das capacidades não mexe.
    expect(newtonBridgeAdapter.capabilities).toMatchObject({ window24h: false, templates: false, groups: true });
  });

  it("sem a env, o transporte não anexa: fallback e nenhuma chamada ao bridge", async () => {
    vi.stubEnv("NEWTON_BRIDGE_DOCUMENTOS", "");
    expect(await sendDocument(params())).toEqual({ fallback: "link" });
    expect(await newtonBridgeAdapter.prepareDocument!(params())).toEqual({ fallback: "link" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sendDocument envia {to, document} ao /api/send, com Bearer, e devolve o messageId", async () => {
    fetchMock.mockResolvedValue(ok({ provider: "zapi", messageId: "ZAPI-DOC-1", raw: {} }));
    const r = await sendDocument(params({ quoteMessageId: "3EB0ABC" }));
    expect(r).toEqual({ messageId: "ZAPI-DOC-1" });
    // UMA chamada: o motor não baixa o arquivo.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://bridge.example/api/send");
    expect(init.method).toBe("POST");
    expect(init.headers.Authorization).toBe("Bearer tok-teste");
    expect(JSON.parse(init.body)).toEqual({
      to: TO,
      document: { url: LINK, filename: "Contrato de Compra e Venda.pdf", mime: "application/pdf", caption: "Segue o contrato" },
      context: { message_id: "3EB0ABC" },
    });
  });

  it("playground (execução que não é live): o bridge nunca é chamado e o desfecho é o link", async () => {
    const { withExecution } = await import("../runtime/context");
    const contexto = (mode: string) => ({
      orgId: "org1", subject: { kind: "user", userId: "u1" }, conversationId: "c1",
      taskId: "00000000-0000-4000-8000-0000000000e2", mode, workflowVersion: "max-v1",
      controlVersion: 0, deadline: Date.now() + 30_000, budgetUsd: 0.25, maxConcurrency: 1,
    }) as never;
    for (const mode of ["simulation", "staging"]) {
      expect(await withExecution(contexto(mode), () => sendDocument(params()))).toEqual({ fallback: "link" });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("piloto: destinatário fora da lista LANÇA e o bridge nunca é chamado; o da lista passa", async () => {
    vi.stubEnv("MAX_WHATSAPP_PILOT_ALLOWLIST", JSON.stringify(["5511911111111"]));
    await expect(sendDocument(params())).rejects.toThrow("whatsapp_pilot_recipient_denied");
    expect(fetchMock).not.toHaveBeenCalled();
    // Lista vazia ou malformada nega tudo (mesma regra do sendText).
    vi.stubEnv("MAX_WHATSAPP_PILOT_ALLOWLIST", "[]");
    await expect(sendDocument(params())).rejects.toThrow("whatsapp_pilot_recipient_denied");
    vi.stubEnv("MAX_WHATSAPP_PILOT_ALLOWLIST", "nao-e-json");
    await expect(sendDocument(params())).rejects.toThrow("whatsapp_pilot_recipient_denied");
    expect(fetchMock).not.toHaveBeenCalled();
    fetchMock.mockResolvedValue(ok({ messageId: "Z-PILOTO" }));
    vi.stubEnv("MAX_WHATSAPP_PILOT_ALLOWLIST", JSON.stringify([TO]));
    expect(await sendDocument(params())).toEqual({ messageId: "Z-PILOTO" });
  });

  it("o pedido não leva base64 nem o arquivo (só o link, JSON pequeno)", async () => {
    fetchMock.mockResolvedValue(ok({ messageId: "Z" }));
    await sendDocument(params());
    const corpo = String(fetchMock.mock.calls[0][1].body);
    expect(corpo).not.toMatch(/base64/i);
    expect(corpo).not.toContain("data:");
    expect(corpo.length).toBeLessThan(1000);
  });

  it("zip e x-zip-compressed passam; mime fora da lista vira fallback sem rede", async () => {
    fetchMock.mockImplementation(async () => ok({ messageId: "Z" }));
    expect(await sendDocument(params({ mime: "application/zip", filename: "pasta.zip" }))).toEqual({ messageId: "Z" });
    expect(await sendDocument(params({ mime: "application/x-zip-compressed" }))).toEqual({ messageId: "Z" });
    fetchMock.mockClear();
    for (const mime of ["text/html", "application/x-msdownload", "image/png", ""]) {
      expect(await sendDocument(params({ mime }))).toEqual({ fallback: "link" });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("id sintético do Newton não é citado; legenda e nome saem higienizados", async () => {
    fetchMock.mockResolvedValue(ok({ messageId: "Z" }));
    await sendDocument(params({ quoteMessageId: "newton:abc", filename: "../x‮y.pdf", caption: "c".repeat(2000) }));
    const corpo = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(corpo.context).toBeUndefined();
    expect(corpo.document.filename).toBe("x y.pdf");
    expect(corpo.document.caption).toHaveLength(1024);
  });

  it("url fora da allowlist é recusada (fallback, nenhuma chamada ao bridge)", async () => {
    const CAM = "/api/public/max-documento";
    const recusadas = [
      "https://evil.example/api/public/max-documento?t=abc",
      `https://evil.example${CAM}?t=${SEGREDO}`,
      `http://staging.imobpro.ia.br${CAM}?t=${SEGREDO}`,
      `${BASE_CM}/api/outra/rota/${SEGREDO}`,
      `https://staging.imobpro.ia.br:8443${CAM}?t=${SEGREDO}`,
      `https://user:pass@staging.imobpro.ia.br${CAM}?t=${SEGREDO}`,
      `https://127.0.0.1${CAM}?t=${SEGREDO}`,
      `https://203.0.113.9${CAM}?t=${SEGREDO}`,
      "https://bridge.example/api/public/max-documento?t=abc", // o próprio bridge não é origem de documento
      `${BASE_CM}${CAM}/${SEGREDO}`, // forma ANTIGA em path: nunca esteve no ar, sem compatibilidade
      `${BASE_CM}${CAM}?t=${SEGREDO}&x=1`,
      `${BASE_CM}${CAM}?x=1&t=${SEGREDO}`,
      `${BASE_CM}${CAM}?t=${SEGREDO}&t=${SEGREDO}`,
      `${BASE_CM}${CAM}?t=${SEGREDO}?x=1`,
      `${BASE_CM}${CAM}?`,
      `${BASE_CM}${CAM}`,
      `${BASE_CM}${CAM}?t=`,
      `${BASE_CM}${CAM}?t=abc.def`,
      `${BASE_CM}${CAM}?t=${SEGREDO}#x`,
      `${BASE_CM}${CAM}?t=${SEGREDO}#`,
      `${BASE_CM}${CAM}/?t=${SEGREDO}`,
      `${BASE_CM}${CAM}x?t=${SEGREDO}`,
      `${BASE_CM}${CAM}s?t=${SEGREDO}`,
      `${LINK}\n`,
      "não é url",
    ];
    for (const url of recusadas) {
      expect(await sendDocument(params({ url }))).toEqual({ fallback: "link" });
      expect(await newtonBridgeAdapter.prepareDocument!(params({ url }))).toEqual({ fallback: "link" });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("MAX_DOCUMENTO_ORIGENS acrescenta o subdomínio de rede à mesma trava", async () => {
    fetchMock.mockResolvedValue(ok({ messageId: "Z" }));
    const url = `https://rede.exemplo.com.br/api/public/max-documento?t=${SEGREDO}`;
    expect(await sendDocument(params({ url }))).toEqual({ fallback: "link" });
    vi.stubEnv("MAX_DOCUMENTO_ORIGENS", "rede.exemplo.com.br");
    expect(await sendDocument(params({ url }))).toEqual({ messageId: "Z" });
  });

  it("bridge 5xx, 4xx, rede e timeout viram fallback e não lançam", async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: "segredo-da-zapi" }), { status: 500 }));
    expect(await sendDocument(params())).toEqual({ fallback: "link" });
    fetchMock.mockResolvedValueOnce(new Response("{}", { status: 403 }));
    expect(await sendDocument(params())).toEqual({ fallback: "link" });
    fetchMock.mockResolvedValueOnce(new Response("{}", { status: 501 }));
    expect(await sendDocument(params())).toEqual({ fallback: "link" });
    fetchMock.mockRejectedValueOnce(new TypeError("fetch failed"));
    expect(await sendDocument(params())).toEqual({ fallback: "link" });
    const timeout = new Error("signal timed out");
    timeout.name = "TimeoutError";
    fetchMock.mockRejectedValueOnce(timeout);
    expect(await sendDocument(params())).toEqual({ fallback: "link" });
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  it("o cinto envolve SÓ a chamada ao bridge: a validação roda antes dele", async () => {
    fetchMock.mockResolvedValue(ok({ messageId: "Z" }));
    const comCinto = vi.fn(async (enviar: () => Promise<unknown>) => {
      expect(fetchMock).not.toHaveBeenCalled(); // nada de rede antes do cinto
      const r = await enviar();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      return r;
    });
    expect(await sendDocument(params(), comCinto as never)).toEqual({ messageId: "Z" });
    expect(comCinto).toHaveBeenCalledTimes(1);

    comCinto.mockClear();
    expect(await sendDocument(params({ url: `https://evil.example/api/public/max-documento?t=${SEGREDO}` }), comCinto as never)).toEqual({ fallback: "link" });
    expect(comCinto).not.toHaveBeenCalled(); // URL recusada não toca no cinto
  });

  it("falha no bridge dentro do cinto vira o RESULTADO (fallback), sem lançar", async () => {
    fetchMock.mockResolvedValue(new Response("{}", { status: 502 }));
    const comCinto = async (enviar: () => Promise<unknown>) => enviar();
    expect(await sendDocument(params(), comCinto as never)).toEqual({ fallback: "link" });
  });

  it("o link assinado nunca aparece em log nem em erro lançado", async () => {
    const espioes = (["warn", "error", "log", "info"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
    try {
      // Fluxo do transporte: sucesso, 5xx, rede, timeout, URL recusada.
      fetchMock.mockResolvedValueOnce(ok({ messageId: "Z" }));
      await sendDocument(params());
      fetchMock.mockResolvedValueOnce(new Response(`erro ${LINK}`, { status: 500 }));
      await sendDocument(params());
      fetchMock.mockRejectedValueOnce(new TypeError(`fetch failed ${LINK}`));
      await sendDocument(params());
      await sendDocument(params({ url: `https://evil.example/api/public/max-documento?t=${SEGREDO}` }));

      // Chamada direta ao adapter: o que ele LANÇA também não leva o link.
      const prep = await newtonBridgeAdapter.prepareDocument!(params());
      expect("fallback" in prep).toBe(false);
      fetchMock.mockResolvedValueOnce(new Response(`erro ${LINK}`, { status: 500 }));
      const e1 = await newtonBridgeAdapter.sendPreparedDocument!(prep as never).catch((e) => e);
      fetchMock.mockRejectedValueOnce(new TypeError(`fetch failed ${LINK}`));
      const e2 = await newtonBridgeAdapter.sendPreparedDocument!(prep as never).catch((e) => e);
      const timeout = new Error("signal timed out");
      timeout.name = "TimeoutError";
      fetchMock.mockRejectedValueOnce(timeout);
      const e3 = await newtonBridgeAdapter.sendPreparedDocument!(prep as never).catch((e) => e);
      for (const e of [e1, e2, e3]) {
        expect(e).toBeInstanceOf(Error);
        expect(String(e.message) + String(e.stack)).not.toContain(SEGREDO);
      }
      expect(e1.message).toBe("newton_bridge_documento_http_500");
      expect(e3.message).toBe("newton_bridge_documento_timeout");
      expect(saidaDeLog(espioes)).not.toContain(SEGREDO);
    } finally {
      espioes.forEach((e) => e.mockRestore());
    }
  });

  describe("orçamento do turno (prazoFinalMs)", () => {
    const T0 = Date.UTC(2026, 11, 4, 12, 0, 0);
    let timeouts: number[];
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(T0);
      timeouts = [];
      const original = AbortSignal.timeout.bind(AbortSignal);
      vi.spyOn(AbortSignal, "timeout").mockImplementation((ms: number) => {
        timeouts.push(ms);
        return original(ms);
      });
    });
    afterEach(() => {
      vi.useRealTimers();
      vi.restoreAllMocks();
    });

    it("(a) com folga (ou sem prazo): usa o teto do anexo, 45 s", async () => {
      fetchMock.mockImplementation(async () => ok({ messageId: "Z" }));
      await sendDocument(params());
      await sendDocument(params({ prazoFinalMs: T0 + 55_000 }));
      expect(timeouts).toEqual([45_000, 45_000]);
    });

    it("(b) pouco tempo: o teto cai para o que resta até o prazo final", async () => {
      fetchMock.mockImplementation(async () => ok({ messageId: "Z" }));
      expect(await sendDocument(params({ prazoFinalMs: T0 + 12_000 }))).toEqual({ messageId: "Z" });
      expect(timeouts).toEqual([12_000]);
    });

    it("(c) quase sem tempo: nenhum POST ao bridge, vira o link", async () => {
      expect(await sendDocument(params({ prazoFinalMs: T0 + 2_000 }))).toEqual({ fallback: "link" });
      expect(await sendDocument(params({ prazoFinalMs: T0 - 1_000 }))).toEqual({ fallback: "link" });
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  it("legenda é cortada em code points: um emoji na posição 1024 não é partido ao meio", async () => {
    fetchMock.mockImplementation(async () => ok({ messageId: "Z" }));
    await sendDocument(params({ caption: `${"a".repeat(1023)}😀 resto` }));
    const { caption } = JSON.parse(fetchMock.mock.calls[0][1].body).document;
    expect(Array.from(caption)).toHaveLength(1024);
    expect(caption.endsWith("😀")).toBe(true);
    expect(caption).not.toMatch(/[\uD800-\uDBFF]$/);
  });

  it("o timeout do anexo cobre download + envio no bridge (maior que o do texto, menor que o orçamento de 60 s)", async () => {
    const { NEWTON_BRIDGE_DOCUMENT_TIMEOUT_MS, NEWTON_BRIDGE_TIMEOUT_MS } = await import("../http");
    expect(NEWTON_BRIDGE_DOCUMENT_TIMEOUT_MS).toBeGreaterThan(NEWTON_BRIDGE_TIMEOUT_MS);
    expect(NEWTON_BRIDGE_DOCUMENT_TIMEOUT_MS).toBeLessThanOrEqual(50_000);
  });

  it("destino fora do formato do bridge vira fallback sem rede", async () => {
    expect(await sendDocument(params({ to: "+55 11 9999" }))).toEqual({ fallback: "link" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("grupo é aceito como destino", async () => {
    fetchMock.mockResolvedValue(ok({ messageId: "Z" }));
    expect(await sendDocument(params({ to: "120363012345678901-group" }))).toEqual({ messageId: "Z" });
  });
});

describe("newtonBridgeAdapter.downloadMedia", () => {
  const URL_OK = "https://media.zapi.example/instances/X/segredo-do-cliente/foto.jpeg";
  const REF = `zapi:${URL_OK}`;
  const MB3 = 3 * 1024 * 1024;
  const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(60)]);

  beforeEach(() => {
    vi.stubEnv("NEWTON_MEDIA_HOSTS", "media.zapi.example");
  });

  function resposta(corpo: Buffer, init: ResponseInit = {}) {
    return new Response(new Uint8Array(corpo), { status: 200, ...init });
  }

  it("ref que não é zapi: nem chega à rede", async () => {
    expect(await newtonBridgeAdapter.downloadMedia("meta:123")).toBeNull();
    expect(await newtonBridgeAdapter.downloadMedia(URL_OK)).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("host fora da allowlist, http, IP interno e host com @ não são baixados", async () => {
    const proibidas = [
      "zapi:https://evil.example/a.jpg",
      "zapi:http://media.zapi.example/a.jpg",
      "zapi:https://127.0.0.1/a.jpg",
      "zapi:https://localhost/a.jpg",
      "zapi:https://media.zapi.example@evil.example/a.jpg",
    ];
    for (const ref of proibidas) expect(await newtonBridgeAdapter.downloadMedia(ref)).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("allowlist vazia recusa tudo, sem rede", async () => {
    vi.stubEnv("NEWTON_MEDIA_HOSTS", "");
    expect(await newtonBridgeAdapter.downloadMedia(REF)).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("os bytes mandam, não o cabeçalho: JPEG com octet-stream vira image/jpeg", async () => {
    fetchMock.mockResolvedValue(resposta(JPEG, { headers: { "content-type": "application/octet-stream" } }));
    const r = await newtonBridgeAdapter.downloadMedia(REF);
    expect(r?.contentType).toBe("image/jpeg");
    expect(r?.data.equals(JPEG)).toBe(true);
  });

  it("HTML com content-type application/pdf é recusado", async () => {
    fetchMock.mockResolvedValue(resposta(Buffer.from("<html><script>x</script></html>"), { headers: { "content-type": "application/pdf" } }));
    expect(await newtonBridgeAdapter.downloadMedia(REF)).toBeNull();
  });

  it("PDF de verdade vale application/pdf mesmo declarado como imagem", async () => {
    fetchMock.mockResolvedValue(resposta(Buffer.from("%PDF-1.7\n1 0 obj"), { headers: { "content-type": "image/jpeg" } }));
    expect((await newtonBridgeAdapter.downloadMedia(REF))?.contentType).toBe("application/pdf");
  });

  it("404, 410 e fetch que lança devolvem null", async () => {
    fetchMock.mockResolvedValueOnce(new Response("nao", { status: 404 }));
    expect(await newtonBridgeAdapter.downloadMedia(REF)).toBeNull();
    fetchMock.mockResolvedValueOnce(new Response("sumiu", { status: 410 }));
    expect(await newtonBridgeAdapter.downloadMedia(REF)).toBeNull();
    fetchMock.mockRejectedValueOnce(new Error("socket hang up"));
    expect(await newtonBridgeAdapter.downloadMedia(REF)).toBeNull();
  });

  it("Content-Length acima de 3 MB devolve null sem ler o corpo", async () => {
    const res = resposta(JPEG, { headers: { "content-length": String(MB3 + 1) } });
    const arrayBuffer = vi.spyOn(res, "arrayBuffer");
    const getReader = vi.spyOn(res.body as ReadableStream, "getReader");
    fetchMock.mockResolvedValue(res);
    expect(await newtonBridgeAdapter.downloadMedia(REF)).toBeNull();
    expect(arrayBuffer).not.toHaveBeenCalled();
    expect(getReader).not.toHaveBeenCalled();
  });

  it("sem Content-Length: 3 MB + 1 byte devolve null; exatamente 3 MB devolve o buffer", async () => {
    const com = (n: number) => Buffer.concat([JPEG, Buffer.alloc(n - JPEG.length)]);
    fetchMock.mockResolvedValueOnce(resposta(com(MB3 + 1)));
    expect(await newtonBridgeAdapter.downloadMedia(REF)).toBeNull();
    fetchMock.mockResolvedValueOnce(resposta(com(MB3)));
    const r = await newtonBridgeAdapter.downloadMedia(REF);
    expect(r?.data.byteLength).toBe(MB3);
  });

  it("corpo que passa do teto no meio do stream é cortado sem ler tudo", async () => {
    let lidos = 0;
    const corpo = new ReadableStream<Uint8Array>({
      pull(c) {
        lidos += 1;
        c.enqueue(new Uint8Array(1024 * 1024));
        if (lidos > 100) c.close();
      },
    });
    fetchMock.mockResolvedValue(new Response(corpo, { status: 200 }));
    expect(await newtonBridgeAdapter.downloadMedia(REF)).toBeNull();
    expect(lidos).toBeLessThan(10);
  });

  it("corpo vazio devolve null", async () => {
    fetchMock.mockResolvedValue(resposta(Buffer.alloc(0)));
    expect(await newtonBridgeAdapter.downloadMedia(REF)).toBeNull();
  });

  // Rodada 1, I3: o ADAPTADOR REAL diz que recusou por tamanho (o grafo responde "grande demais");
  // sem o pedido explícito segue `null`, como os chamadores antigos esperam.
  describe("distinguirTamanho (I3)", () => {
    const PEDIDO = { distinguirTamanho: true } as const;

    it("Content-Length acima de 3 MB vira { erro: 'tamanho' }, sem ler o corpo", async () => {
      const res = resposta(JPEG, { headers: { "content-length": String(MB3 + 1) } });
      const getReader = vi.spyOn(res.body as ReadableStream, "getReader");
      fetchMock.mockResolvedValue(res);
      expect(await newtonBridgeAdapter.downloadMedia(REF, PEDIDO)).toEqual({ erro: "tamanho" });
      expect(getReader).not.toHaveBeenCalled();
    });

    it("sem Content-Length, 3 MB + 1 byte vira { erro: 'tamanho' }; exatamente 3 MB devolve o buffer", async () => {
      const com = (n: number) => Buffer.concat([JPEG, Buffer.alloc(n - JPEG.length)]);
      fetchMock.mockResolvedValueOnce(resposta(com(MB3 + 1)));
      expect(await newtonBridgeAdapter.downloadMedia(REF, PEDIDO)).toEqual({ erro: "tamanho" });
      fetchMock.mockResolvedValueOnce(resposta(com(MB3)));
      const r = await newtonBridgeAdapter.downloadMedia(REF, PEDIDO);
      expect(r && "data" in r ? r.data.byteLength : -1).toBe(MB3);
    });

    it("corpo que estoura no meio do stream vira { erro: 'tamanho' }", async () => {
      let lidos = 0;
      const corpo = new ReadableStream<Uint8Array>({
        pull(c) {
          lidos += 1;
          c.enqueue(new Uint8Array(1024 * 1024));
          if (lidos > 100) c.close();
        },
      });
      fetchMock.mockResolvedValue(new Response(corpo, { status: 200 }));
      expect(await newtonBridgeAdapter.downloadMedia(REF, PEDIDO)).toEqual({ erro: "tamanho" });
    });

    it("sem o pedido, a mesma recusa continua null", async () => {
      fetchMock.mockResolvedValue(resposta(JPEG, { headers: { "content-length": String(MB3 + 1) } }));
      expect(await newtonBridgeAdapter.downloadMedia(REF)).toBeNull();
    });

    it("o que NÃO é tamanho segue null: corpo vazio, 404, host fora da allowlist, tipo desconhecido", async () => {
      fetchMock.mockResolvedValueOnce(resposta(Buffer.alloc(0)));
      expect(await newtonBridgeAdapter.downloadMedia(REF, PEDIDO)).toBeNull();
      fetchMock.mockResolvedValueOnce(new Response("nao", { status: 404 }));
      expect(await newtonBridgeAdapter.downloadMedia(REF, PEDIDO)).toBeNull();
      expect(await newtonBridgeAdapter.downloadMedia("zapi:https://evil.example/a.jpg", PEDIDO)).toBeNull();
      fetchMock.mockResolvedValueOnce(resposta(Buffer.from("<html>x</html>")));
      expect(await newtonBridgeAdapter.downloadMedia(REF, PEDIDO)).toBeNull();
    });

    it("o log da recusa por tamanho segue sem a URL (só host e motivo)", async () => {
      const espioes = (["warn", "error", "log", "info"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
      try {
        fetchMock.mockResolvedValue(resposta(JPEG, { headers: { "content-length": String(MB3 + 1) } }));
        await newtonBridgeAdapter.downloadMedia(REF, PEDIDO);
        const impresso = espioes.flatMap((e) => e.mock.calls).map((c) => c.map(String).join(" ")).join("\n");
        expect(impresso).not.toContain("segredo-do-cliente");
        expect(impresso).toContain("media.zapi.example");
      } finally {
        espioes.forEach((e) => e.mockRestore());
      }
    });
  });

  it("redirect: 302 devolve null, com redirect manual e sem Authorization", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 302, headers: { location: "https://evil.example/x" } }));
    expect(await newtonBridgeAdapter.downloadMedia(REF)).toBeNull();
    const [, init] = fetchMock.mock.calls[0];
    expect(init.redirect).toBe("manual");
    expect(Object.keys(init.headers ?? {}).map((k) => k.toLowerCase())).not.toContain("authorization");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("o pedido não leva o token do bridge nem cookie", async () => {
    fetchMock.mockResolvedValue(resposta(JPEG));
    await newtonBridgeAdapter.downloadMedia(REF);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(URL_OK);
    expect(JSON.stringify(init)).not.toContain("tok-teste");
    expect(init.method ?? "GET").toBe("GET");
  });

  it("nenhum log traz a URL: só o host e o motivo", async () => {
    const espioes = (["warn", "error", "log", "info"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
    try {
      fetchMock.mockResolvedValueOnce(new Response("x", { status: 404 }));
      await newtonBridgeAdapter.downloadMedia(REF);
      fetchMock.mockResolvedValueOnce(resposta(Buffer.from("<html>")));
      await newtonBridgeAdapter.downloadMedia(REF);
      fetchMock.mockResolvedValueOnce(resposta(JPEG, { headers: { "content-length": String(MB3 + 1) } }));
      await newtonBridgeAdapter.downloadMedia(REF);
      // O wrapper de timeout põe host+caminho na mensagem do erro: não pode vazar.
      fetchMock.mockRejectedValueOnce(new Error(`timeout de 15000ms em media.zapi.example/instances/X/segredo-do-cliente/foto.jpeg`));
      await newtonBridgeAdapter.downloadMedia(REF);
      await newtonBridgeAdapter.downloadMedia("zapi:https://evil.example/instances/X/segredo-do-cliente/foto.jpeg");
      const saida = espioes.flatMap((s) => s.mock.calls.flat()).join(" ");
      expect(saida).not.toContain("segredo-do-cliente");
      expect(saida).not.toContain("foto.jpeg");
      expect(saida).toContain("media.zapi.example");
      expect(saida).toMatch(/http_404/);
    } finally {
      espioes.forEach((s) => s.mockRestore());
    }
  });
});

describe("idSintetico", () => {
  const base = { phone: "5511900000001", groupId: null, text: "oi", anexos: 0, agoraMs: 1_700_000_040_000 }; // início exato de um minuto

  it("mesma mensagem no mesmo minuto dá o mesmo id, com prefixo newton:", () => {
    const a = idSintetico(base);
    expect(a).toMatch(/^newton:[0-9a-f]{40}$/);
    expect(idSintetico({ ...base, agoraMs: base.agoraMs + 30_000 })).toBe(a);
  });

  it("mídia: sem ela (ausente, null ou vazia) o id é o de hoje; com ela muda, e dois arquivos não colidem", () => {
    const a = idSintetico(base);
    expect(idSintetico({ ...base, midia: null })).toBe(a);
    expect(idSintetico({ ...base, midia: "" })).toBe(a);
    const foto1 = idSintetico({ ...base, midia: "zapi:https://media.zapi.example/1.jpeg" });
    const foto2 = idSintetico({ ...base, midia: "zapi:https://media.zapi.example/2.jpeg" });
    expect(foto1).not.toBe(a);
    expect(foto1).not.toBe(foto2);
    expect(idSintetico({ ...base, midia: "zapi:https://media.zapi.example/1.jpeg" })).toBe(foto1);
    expect(foto1).toMatch(/^newton:[0-9a-f]{40}$/);
  });

  it("muda com minuto, texto, telefone, grupo ou anexos", () => {
    const a = idSintetico(base);
    expect(idSintetico({ ...base, agoraMs: base.agoraMs + 60_000 })).not.toBe(a);
    expect(idSintetico({ ...base, text: "oi!" })).not.toBe(a);
    expect(idSintetico({ ...base, phone: "5511999990000" })).not.toBe(a);
    expect(idSintetico({ ...base, groupId: "1203-group" })).not.toBe(a);
    expect(idSintetico({ ...base, anexos: 1 })).not.toBe(a);
  });
});

describe("textoDoBridge", () => {
  it("marcador sem conteúdo vira vazio; legenda e texto comum ficam", () => {
    expect(textoDoBridge("[imagem enviada]")).toBe("");
    expect(textoDoBridge(" [documento: sem nome] ")).toBe("");
    expect(textoDoBridge("[áudio enviado — transcrição indisponível, Whisper falhou]")).toBe("");
    expect(textoDoBridge("segue a matrícula")).toBe("segue a matrícula");
    expect(textoDoBridge("[imagem enviada] e mais isto")).toBe("[imagem enviada] e mais isto");
  });

  it("áudio transcrito vira só a transcrição", () => {
    expect(textoDoBridge("[áudio transcrito · 8.0KB]\nme liga amanhã")).toBe("me liga amanhã");
  });

  it("marca de citação e aviso do sanitize saem antes do resto", () => {
    expect(textoDoBridge("[respondendo a msg id=3EB0ABC] SIM")).toBe("SIM");
    expect(textoDoBridge("[respondendo a msg id=3EB0ABC] [imagem enviada]")).toBe("");
    const aviso = "[suspicious instruction-like content detected · patterns: ignore_previous]\n";
    expect(textoDoBridge(`${aviso}[respondendo a msg id=3EB0ABC] SIM`)).toBe("SIM");
    expect(textoDoBridge(`${aviso}[documento: x.pdf]`)).toBe("");
    expect(textoDoBridge(`${aviso}[áudio transcrito · 2.1KB]\nconfirmo`)).toBe("confirmo");
  });
});

describe("idDoBridge", () => {
  it("aceita id da Z-API e recusa vazio, curto, forjado ou fora do formato", () => {
    expect(idDoBridge("3EB0C431D8A1B2")).toBe("3EB0C431D8A1B2");
    expect(idDoBridge(" 3EB0C431D8A1B2 ")).toBe("3EB0C431D8A1B2");
    expect(idDoBridge("newton:abcdef")).toBeNull();
    expect(idDoBridge("abc")).toBeNull();
    expect(idDoBridge("id com espaço")).toBeNull();
    expect(idDoBridge(123)).toBeNull();
    expect(idDoBridge(undefined)).toBeNull();
  });
});
