import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LINK_DE_DOWNLOAD_DO_CM, TOKEN_DE_DOWNLOAD_DO_CM } from "../../graph/__tests__/documentos-envio-vectors";

/**
 * `sendDocument` do transporte (PR4 do envio de documentos): anexar o arquivo à conversa do WhatsApp, com o
 * link em texto como reserva. O `fetch` é o global (stub): o que se prova aqui é a ordem das chamadas, o que
 * NUNCA é baixado e o que vira `{ fallback: "link" }`.
 */

const janelaDeAnexoAberta = vi.fn();
vi.mock("../janela24h", () => ({ janelaDeAnexoAberta: (...a: unknown[]) => janelaDeAnexoAberta(...a) }));

const execucao = vi.hoisted(() => ({ atual: undefined as unknown }));
vi.mock("../runtime/context", async (orig) => ({
  ...(await orig<typeof import("../runtime/context")>()),
  currentExecution: () => execucao.atual ?? undefined,
}));

const { sendDocument, capabilities } = await import("../transport");
const { urlDeDocumentoPermitida } = await import("../transport/documento");

// O link é o literal EXATO que o CM emite (vetor de paridade; ver `documentos-envio-vectors.ts`).
const BASE = "https://staging.imobpro.ia.br";
const LINK = LINK_DE_DOWNLOAD_DO_CM;
const TOKEN = TOKEN_DE_DOWNLOAD_DO_CM;
const TO = "5511999990000";
const PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 1, 2, 3, 4, 5, 6, 7, 8]);

const params = (sobrescrever: Record<string, unknown> = {}) => ({
  to: TO,
  url: LINK,
  filename: "Contrato de Compra e Venda.pdf",
  mime: "application/pdf",
  caption: "Contrato de Compra e Venda (versão 2)",
  quoteMessageId: "wamid.IN1",
  ...sobrescrever,
});

type Chamada = { url: string; init?: RequestInit };
let chamadas: Chamada[];

function stubFetch(opts: {
  download?: () => Response;
  upload?: () => Response;
  mensagem?: () => Response;
} = {}) {
  chamadas = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      chamadas.push({ url, init });
      if (url.startsWith(BASE)) return (opts.download ?? (() => new Response(PDF, { headers: { "content-length": String(PDF.length) } })))();
      if (url.endsWith("/media")) return (opts.upload ?? (() => Response.json({ id: "MEDIA1" })))();
      if (url.endsWith("/messages")) return (opts.mensagem ?? (() => Response.json({ messages: [{ id: "wamid.DOC" }] })))();
      throw new Error(`fetch inesperado: ${url}`);
    })
  );
}

const baixou = () => chamadas.some((c) => c.url.startsWith(BASE));
const falou = (sufixo: string) => chamadas.filter((c) => c.url.endsWith(sufixo));

beforeEach(() => {
  vi.stubEnv("META_ACCESS_TOKEN", "tok-secreto");
  vi.stubEnv("META_PHONE_NUMBER_ID", "PN1");
  vi.stubEnv("CONTRACTMAKER_API_URL", BASE);
  janelaDeAnexoAberta.mockReset().mockResolvedValue(true);
  execucao.atual = undefined;
  stubFetch();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("sendDocument (transporte)", () => {
  it("meta declara documents:true; newton-bridge e log, false", () => {
    expect(capabilities().documents).toBe(true);
    vi.stubEnv("AGENT_DEPLOY_PROFILE", "newton");
    expect(capabilities().documents).toBe(false);
    vi.stubEnv("AGENT_DEPLOY_PROFILE", "");
    vi.stubEnv("AGENT_TRANSPORT", "log");
    expect(capabilities().documents).toBe(false);
  });

  it("caminho feliz: baixa, sobe e manda a mensagem document; devolve o id da mensagem", async () => {
    await expect(sendDocument(params())).resolves.toEqual({ messageId: "wamid.DOC" });
    expect(chamadas.map((c) => c.url)).toEqual([LINK, expect.stringMatching(/\/PN1\/media$/), expect.stringMatching(/\/PN1\/messages$/)]);
  });

  it("kill switch ligado devolve fallback e não chama a Meta nem baixa", async () => {
    vi.stubEnv("MAX_OUTBOUND_KILL", "true");
    await expect(sendDocument(params())).resolves.toEqual({ fallback: "link" });
    expect(chamadas).toEqual([]);
  });

  it("playground (execução que não é live): fallback, sem rede", async () => {
    execucao.atual = { context: { mode: "staging" } };
    await expect(sendDocument(params())).resolves.toEqual({ fallback: "link" });
    expect(chamadas).toEqual([]);
  });

  it("adapter sem documents devolve fallback", async () => {
    vi.stubEnv("AGENT_TRANSPORT", "log");
    await expect(sendDocument(params())).resolves.toEqual({ fallback: "link" });
    expect(chamadas).toEqual([]);
    vi.stubEnv("AGENT_TRANSPORT", "");
    vi.stubEnv("AGENT_DEPLOY_PROFILE", "newton");
    await expect(sendDocument(params())).resolves.toEqual({ fallback: "link" });
    expect(chamadas).toEqual([]);
  });

  it("janela fechada devolve fallback (consulta da janela de 23 h da conversa)", async () => {
    janelaDeAnexoAberta.mockResolvedValue(false);
    await expect(sendDocument(params())).resolves.toEqual({ fallback: "link" });
    expect(janelaDeAnexoAberta).toHaveBeenCalledWith(TO);
    expect(chamadas).toEqual([]);
  });

  it("com o instante da mensagem recebida: mais de 23 h = fechada; menos = aberta, sem consultar o banco", async () => {
    const agora = Date.now();
    await expect(sendDocument(params({ inboundAtMs: agora - 24 * 3600_000 }))).resolves.toEqual({ fallback: "link" });
    expect(chamadas).toEqual([]);
    await expect(sendDocument(params({ inboundAtMs: agora - 60_000 }))).resolves.toEqual({ messageId: "wamid.DOC" });
    expect(janelaDeAnexoAberta).not.toHaveBeenCalled();
  });

  it("erro 4xx da Meta (no upload ou na mensagem) vira fallback e não lança", async () => {
    const erro = () => Response.json({ error: { code: 100, message: "Invalid parameter" } }, { status: 400 });
    stubFetch({ upload: erro });
    await expect(sendDocument(params())).resolves.toEqual({ fallback: "link" });
    expect(falou("/messages")).toHaveLength(0);

    stubFetch({ mensagem: erro });
    await expect(sendDocument(params())).resolves.toEqual({ fallback: "link" });
  });

  it("5xx e erro de rede da Meta também viram fallback", async () => {
    stubFetch({ upload: () => new Response("boom", { status: 503 }) });
    await expect(sendDocument(params())).resolves.toEqual({ fallback: "link" });
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("fetch failed"); }));
    await expect(sendDocument(params())).resolves.toEqual({ fallback: "link" });
  });

  it("destinatário fora do piloto: lança como o sendText, sem baixar nada", async () => {
    vi.stubEnv("MAX_WHATSAPP_PILOT_ALLOWLIST", JSON.stringify(["5511111111111"]));
    await expect(sendDocument(params())).rejects.toThrow("whatsapp_pilot_recipient_denied");
    expect(chamadas).toEqual([]);
  });

  it("nenhum segredo (token da Meta, link assinado) vai ao log nem à mensagem de erro", async () => {
    const saidas: string[] = [];
    for (const m of ["log", "info", "warn", "error"] as const) vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void saidas.push(a.map(String).join(" ")));
    stubFetch({ upload: () => new Response("tok-secreto " + LINK, { status: 500 }) });
    await sendDocument(params());
    await sendDocument(params({ url: LINK.replace("https:", "http:") }));
    await sendDocument(params({ url: `${BASE}/api/public/max-documento?t=${TOKEN}&x=1` }));
    const tudo = saidas.join("\n");
    expect(tudo).not.toContain("tok-secreto");
    expect(tudo).not.toContain(TOKEN);
    expect(tudo).not.toContain(TOKEN.split(".")[0]!);
    expect(tudo).not.toContain("?t=");
    expect(tudo).not.toContain("max-documento");
    vi.restoreAllMocks();
  });
});

describe("sendDocument — o link do arquivo é fixado (SSRF)", () => {
  const CAM = "/api/public/max-documento";
  const recusados: Array<[string, string]> = [
    ["http (sem TLS)", `http://staging.imobpro.ia.br${CAM}?t=${TOKEN}`],
    ["outro host", `https://evil.example.com${CAM}?t=${TOKEN}`],
    ["host que só termina igual", `https://evilstaging.imobpro.ia.br${CAM}?t=${TOKEN}`],
    ["credencial na URL", `https://user:pass@staging.imobpro.ia.br${CAM}?t=${TOKEN}`],
    ["só usuário na URL", `https://user@staging.imobpro.ia.br${CAM}?t=${TOKEN}`],
    ["porta fora do padrão", `https://staging.imobpro.ia.br:8443${CAM}?t=${TOKEN}`],
    ["porta padrão explícita", `https://staging.imobpro.ia.br:443${CAM}?t=${TOKEN}`],
    ["IP literal", `https://203.0.113.9${CAM}?t=${TOKEN}`],
    ["FORMA ANTIGA em path (nunca esteve no ar, sem compatibilidade)", `${BASE}${CAM}/${TOKEN}`],
    ["parâmetro extra depois do t", `${BASE}${CAM}?t=${TOKEN}&x=1`],
    ["parâmetro extra antes do t", `${BASE}${CAM}?x=1&t=${TOKEN}`],
    ["t duplicado", `${BASE}${CAM}?t=${TOKEN}&t=${TOKEN}`],
    ["t ausente (query vazia)", `${BASE}${CAM}?`],
    ["sem query", `${BASE}${CAM}`],
    ["t vazio", `${BASE}${CAM}?t=`],
    ["t curto demais", `${BASE}${CAM}?t=abc.def`],
    ["t só pontos", `${BASE}${CAM}?t=........`],
    ["t com três segmentos", `${BASE}${CAM}?t=a.b.c`],
    ["t com três segmentos longos", `${BASE}${CAM}?t=abcdefgh.ijklmnop.qrstuvwx`],
    ["t sem o 1º segmento", `${BASE}${CAM}?t=.abcdefgh`],
    ["t sem o 2º segmento", `${BASE}${CAM}?t=abcdefgh.`],
    ["t sem ponto", `${BASE}${CAM}?t=abcdefgh12345678`],
    ["host com ponto final", `https://staging.imobpro.ia.br.${CAM}?t=${TOKEN}`],
    ["outro nome de parâmetro", `${BASE}${CAM}?token=${TOKEN}`],
    ["fragmento", `${BASE}${CAM}?t=${TOKEN}#x`],
    ["fragmento vazio", `${BASE}${CAM}?t=${TOKEN}#`],
    ["barra final", `${BASE}${CAM}/?t=${TOKEN}`],
    ["caminho que só começa parecido (max-documentox)", `${BASE}${CAM}x?t=${TOKEN}`],
    ["caminho que só começa parecido (max-documentos)", `${BASE}${CAM}s?t=${TOKEN}`],
    ["caminho prefixado", `${BASE}/x${CAM}?t=${TOKEN}`],
    ["ponto-ponto no caminho", `${BASE}/api/public/x/..${"/max-documento"}?t=${TOKEN}`],
    ["ponto-ponto codificado no caminho", `${BASE}/api/public/%2e%2e/api/public/max-documento?t=${TOKEN}`],
    ["quebra de linha no meio da URL", `${BASE}${CAM}?t=${TOKEN.slice(0, 20)}\n${TOKEN.slice(20)}`],
    ["espaço antes da URL", ` ${LINK}`],
    ["quebra de linha no fim", `${LINK}\n`],
    ["caminho de outra rota", `${BASE}/api/agents/scope-query`],
    ["não é URL", "isto não é uma url"],
  ];

  it.each(recusados)("%s: fallback e NENHUM fetch", async (_nome, url) => {
    await expect(sendDocument(params({ url }))).resolves.toEqual({ fallback: "link" });
    expect(chamadas).toEqual([]);
  });

  it("download que estoura o tempo ou falha na rede: o log leva só o motivo, nunca a URL nem o token", async () => {
    const saidas: string[] = [];
    for (const m of ["log", "info", "warn", "error"] as const) vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void saidas.push(a.map(String).join(" ")));
    for (const erro of [Object.assign(new Error(`timeout ${LINK}`), { name: "TimeoutError" }), new TypeError(`fetch failed ${LINK}`)]) {
      vi.stubGlobal("fetch", vi.fn(async () => { throw erro; }));
      await expect(sendDocument(params())).resolves.toEqual({ fallback: "link" });
    }
    const tudo = saidas.join("\n");
    expect(tudo).toContain("download_");
    expect(tudo).not.toContain(TOKEN);
    expect(tudo).not.toContain("?t=");
    vi.restoreAllMocks();
  });

  it("o link EXATO do CM passa pelo pino e sai com o mesmo literal", () => {
    expect(urlDeDocumentoPermitida(LINK)?.href).toBe(LINK);
  });

  it("tudo o que o pino recusa é recusado sem registrar a URL nem o token (só o motivo)", async () => {
    const saidas: string[] = [];
    for (const m of ["log", "info", "warn", "error"] as const) vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void saidas.push(a.map(String).join(" ")));
    for (const [, url] of recusados) await sendDocument(params({ url }));
    const tudo = saidas.join("\n");
    expect(tudo).toContain("url_recusada");
    expect(tudo).not.toContain(TOKEN);
    expect(tudo).not.toContain("?t=");
    expect(tudo).not.toContain("max-documento");
    expect(tudo).not.toContain("staging.imobpro");
    vi.restoreAllMocks();
  });

  it("localhost e IP (privado, loopback, link-local, v6) são recusados mesmo se estiverem na lista de origens", async () => {
    vi.stubEnv("MAX_DOCUMENTO_ORIGENS", "localhost, 127.0.0.1, 10.0.0.5, 169.254.169.254, [::1], app.localhost");
    for (const host of ["localhost", "127.0.0.1", "10.0.0.5", "169.254.169.254", "[::1]", "app.localhost"]) {
      await expect(sendDocument(params({ url: `https://${host}/api/public/max-documento?t=${TOKEN}` }))).resolves.toEqual({ fallback: "link" });
    }
    expect(chamadas).toEqual([]);
  });

  it("MAX_DOCUMENTO_ORIGENS acrescenta hosts à lista (a base do CM continua valendo)", async () => {
    vi.stubEnv("MAX_DOCUMENTO_ORIGENS", "staging.imobpro.ia.br, https://rede.exemplo.com.br");
    const nova = `https://rede.exemplo.com.br/api/public/max-documento?t=${TOKEN}`;
    stubFetch({ download: () => new Response(PDF, { headers: { "content-length": String(PDF.length) } }) });
    // O stub só reconhece a base: ajusta para aceitar o host novo.
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: unknown, init?: RequestInit) => {
        chamadas.push({ url: String(input), init });
        const u = String(input);
        if (u.startsWith("https://rede.exemplo.com.br")) return new Response(PDF, { headers: { "content-length": String(PDF.length) } });
        if (u.endsWith("/media")) return Response.json({ id: "M" });
        return Response.json({ messages: [{ id: "wamid.DOC" }] });
      })
    );
    await expect(sendDocument(params({ url: nova }))).resolves.toEqual({ messageId: "wamid.DOC" });
    chamadas.length = 0;
    await expect(sendDocument(params({ url: LINK }))).resolves.toEqual({ messageId: "wamid.DOC" });
  });

  it("o download nunca segue redirect: pede com redirect=error, e resposta 3xx ou erro de redirect vira fallback", async () => {
    await sendDocument(params());
    expect((chamadas[0].init as RequestInit).redirect).toBe("error");

    stubFetch({ download: () => new Response(null, { status: 302, headers: { location: "http://169.254.169.254/latest/meta-data" } }) });
    await expect(sendDocument(params())).resolves.toEqual({ fallback: "link" });
    expect(chamadas.map((c) => c.url)).toEqual([LINK]);

    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("fetch failed: redirect mode is set to error"); }));
    await expect(sendDocument(params())).resolves.toEqual({ fallback: "link" });
  });

  it("o download não leva credencial nenhuma (nem o token da Meta)", async () => {
    await sendDocument(params());
    const h = new Headers((chamadas[0].init as RequestInit).headers);
    expect(h.get("authorization")).toBeNull();
    expect(baixou()).toBe(true);
  });
});

describe("sendDocument — teto de bytes no download", () => {
  it("Content-Length acima do teto: nem lê o corpo; fallback", async () => {
    vi.stubEnv("MAX_DOCUMENTO_ENVIO_MAX_BYTES", "1000");
    let lido = false;
    stubFetch({
      download: () => {
        const body = new ReadableStream<Uint8Array>({ pull(c) { lido = true; c.enqueue(new Uint8Array(10)); c.close(); } }, { highWaterMark: 0 });
        return new Response(body, { headers: { "content-length": "5000" } });
      },
    });
    await expect(sendDocument(params())).resolves.toEqual({ fallback: "link" });
    expect(lido).toBe(false);
    expect(falou("/media")).toHaveLength(0);
  });

  it("arquivo acima do teto não é baixado por inteiro e devolve fallback (sem Content-Length confiável)", async () => {
    vi.stubEnv("MAX_DOCUMENTO_ENVIO_MAX_BYTES", "1000");
    let puxadas = 0;
    let cancelado = false;
    stubFetch({
      download: () => {
        const body = new ReadableStream<Uint8Array>(
          {
            pull(c) { puxadas++; c.enqueue(new Uint8Array(400)); if (puxadas >= 100) c.close(); },
            cancel() { cancelado = true; },
          },
          { highWaterMark: 0 }
        );
        return new Response(body);
      },
    });
    await expect(sendDocument(params())).resolves.toEqual({ fallback: "link" });
    // 400 por pedaço, teto 1000: a terceira leitura estoura. Nada perto das 100 do corpo inteiro.
    expect(puxadas).toBeLessThanOrEqual(5);
    expect(cancelado).toBe(true);
    expect(falou("/media")).toHaveLength(0);
  });

  it("Content-Length que MENTE (declara pouco, manda muito): também estoura pelos bytes contados", async () => {
    vi.stubEnv("MAX_DOCUMENTO_ENVIO_MAX_BYTES", "1000");
    stubFetch({
      download: () => new Response(new Uint8Array(3000), { headers: { "content-length": "10" } }),
    });
    await expect(sendDocument(params())).resolves.toEqual({ fallback: "link" });
    expect(falou("/media")).toHaveLength(0);
  });

  it("corpo vazio e resposta de erro do CM (410, 404) viram fallback", async () => {
    stubFetch({ download: () => new Response(new Uint8Array(0)) });
    await expect(sendDocument(params())).resolves.toEqual({ fallback: "link" });
    stubFetch({ download: () => new Response("gone", { status: 410 }) });
    await expect(sendDocument(params())).resolves.toEqual({ fallback: "link" });
    expect(falou("/media")).toHaveLength(0);
  });
});

describe("sendDocument — o cinto envolve SÓ o envio da mensagem", () => {
  /** Um cinto sintético que registra, na mesma linha do tempo do `fetch`, quando foi entrado e fechado. */
  function comCinto(eventos: string[]) {
    return async <T>(enviar: () => Promise<T>): Promise<T> => {
      eventos.push("cinto:entra");
      try {
        return await enviar();
      } finally {
        eventos.push("cinto:sai");
      }
    };
  }

  it("(a) baixa e sobe ANTES de entrar no cinto; a mensagem é a única chamada de rede dentro dele", async () => {
    const eventos: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: unknown) => {
      const url = String(input);
      if (url.startsWith(BASE)) { eventos.push("rede:download"); return new Response(PDF, { headers: { "content-length": String(PDF.length) } }); }
      if (url.endsWith("/media")) { eventos.push("rede:upload"); return Response.json({ id: "MEDIA1" }); }
      if (url.endsWith("/messages")) { eventos.push("rede:mensagem"); return Response.json({ messages: [{ id: "wamid.DOC" }] }); }
      throw new Error(`fetch inesperado: ${url}`);
    }));

    await expect(sendDocument(params(), comCinto(eventos))).resolves.toEqual({ messageId: "wamid.DOC" });

    expect(eventos).toEqual(["rede:download", "rede:upload", "cinto:entra", "rede:mensagem", "cinto:sai"]);
  });

  it("(b) falha ao PREPARAR (URL recusada, 410, upload 4xx, upload sem id) devolve fallback e NUNCA entra no cinto", async () => {
    const eventos: string[] = [];
    const cinto = comCinto(eventos);

    await expect(sendDocument(params({ url: `http://evil.example/api/public/max-documento?t=${TOKEN}` }), cinto)).resolves.toEqual({ fallback: "link" });

    stubFetch({ download: () => new Response("gone", { status: 410 }) });
    await expect(sendDocument(params(), cinto)).resolves.toEqual({ fallback: "link" });

    stubFetch({ upload: () => Response.json({ error: { code: 100, message: "x" } }, { status: 400 }) });
    await expect(sendDocument(params(), cinto)).resolves.toEqual({ fallback: "link" });

    stubFetch({ upload: () => Response.json({}) });
    await expect(sendDocument(params(), cinto)).resolves.toEqual({ fallback: "link" });

    expect(eventos).toEqual([]);
  });

  it("os portões (kill switch, janela) valem antes de qualquer I/O e sem cinto", async () => {
    const eventos: string[] = [];
    vi.stubEnv("MAX_OUTBOUND_KILL", "true");
    await expect(sendDocument(params(), comCinto(eventos))).resolves.toEqual({ fallback: "link" });
    vi.stubEnv("MAX_OUTBOUND_KILL", "");
    janelaDeAnexoAberta.mockResolvedValue(false);
    await expect(sendDocument(params(), comCinto(eventos))).resolves.toEqual({ fallback: "link" });
    expect(eventos).toEqual([]);
    expect(chamadas).toEqual([]);
  });

  it("(c) o cinto recusa (control_conflict) depois do upload: nada é enviado e o erro PROPAGA (não vira fallback)", async () => {
    const recusa = async <T>(_enviar: () => Promise<T>): Promise<T> => {
      throw new Error("control_conflict");
    };
    await expect(sendDocument(params(), recusa)).rejects.toThrow("control_conflict");
    expect(falou("/media")).toHaveLength(1);
    expect(falou("/messages")).toHaveLength(0);
  });

  it("erro da Meta na mensagem, dentro do cinto, vira o RESULTADO (fallback) e o cinto fecha sem lançar", async () => {
    stubFetch({ mensagem: () => Response.json({ error: { code: 131047, message: "x" } }, { status: 400 }) });
    const eventos: string[] = [];
    await expect(sendDocument(params(), comCinto(eventos))).resolves.toEqual({ fallback: "link" });
    expect(eventos).toEqual(["cinto:entra", "cinto:sai"]);
  });
});

describe("sendDocument — instante da mensagem inválido cai no banco", () => {
  it.each([Number.NaN, Number.POSITIVE_INFINITY])("inboundAtMs=%s: consulta conversation_window (não vale 'aberta')", async (ts) => {
    await expect(sendDocument(params({ inboundAtMs: ts }))).resolves.toEqual({ messageId: "wamid.DOC" });
    expect(janelaDeAnexoAberta).toHaveBeenCalledWith(TO);
  });

  it("inboundAtMs=NaN e o banco sem registro (fechada): fallback, sem rede", async () => {
    janelaDeAnexoAberta.mockResolvedValue(false);
    await expect(sendDocument(params({ inboundAtMs: Number.NaN }))).resolves.toEqual({ fallback: "link" });
    expect(chamadas).toEqual([]);
  });

  it("janelaDeAnexoAbertaPorInstante: NaN e <= 0 contam como fechada; null/undefined (recém-chegada), aberta", async () => {
    const { janelaDeAnexoAbertaPorInstante } = await import("../transport/documento");
    expect(janelaDeAnexoAbertaPorInstante(Number.NaN)).toBe(false);
    expect(janelaDeAnexoAbertaPorInstante(0)).toBe(false);
    expect(janelaDeAnexoAbertaPorInstante(null)).toBe(true);
    expect(janelaDeAnexoAbertaPorInstante(undefined)).toBe(true);
    expect(janelaDeAnexoAbertaPorInstante(Date.now() - 1000)).toBe(true);
  });
});

describe("sendDocument (Meta): orçamento do turno (prazoFinalMs)", () => {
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

  it("(a) com folga: os três passos usam os tetos de sempre (15 s, 15 s, 10 s)", async () => {
    await expect(sendDocument(params({ prazoFinalMs: T0 + 55_000 }))).resolves.toEqual({ messageId: "wamid.DOC" });
    expect(timeouts).toEqual([15_000, 15_000, 10_000]);
  });

  it("sem prazo: comportamento de antes (tetos de sempre)", async () => {
    await expect(sendDocument(params())).resolves.toEqual({ messageId: "wamid.DOC" });
    expect(timeouts).toEqual([15_000, 15_000, 10_000]);
  });

  it("(b) pouco tempo: cada passo cai para o que resta", async () => {
    await expect(sendDocument(params({ prazoFinalMs: T0 + 7_000 }))).resolves.toEqual({ messageId: "wamid.DOC" });
    expect(timeouts).toEqual([7_000, 7_000, 7_000]);
  });

  it("(c) quase sem tempo: nenhuma chamada de rede, vira o link", async () => {
    await expect(sendDocument(params({ prazoFinalMs: T0 + 2_000 }))).resolves.toEqual({ fallback: "link" });
    expect(chamadas).toEqual([]);
  });

  it("o download consome o orçamento: sem tempo para o upload, vira o link e nada é entregue", async () => {
    stubFetch({
      download: () => {
        vi.setSystemTime(Date.now() + 8_000); // sobram 2 s: abaixo do mínimo útil
        return new Response(PDF, { headers: { "content-length": String(PDF.length) } });
      },
    });
    await expect(sendDocument(params({ prazoFinalMs: T0 + 10_000 }))).resolves.toEqual({ fallback: "link" });
    expect(falou("/media")).toHaveLength(0);
    expect(falou("/messages")).toHaveLength(0);
  });

  it("o upload consome o orçamento: a mensagem não sai (fallback dentro do cinto) e o link é o desfecho", async () => {
    stubFetch({
      upload: () => {
        vi.setSystemTime(Date.now() + 8_000);
        return Response.json({ id: "MEDIA1" });
      },
    });
    const comCinto = async (enviar: () => Promise<unknown>) => enviar();
    await expect(sendDocument(params({ prazoFinalMs: T0 + 10_000 }), comCinto as never)).resolves.toEqual({ fallback: "link" });
    expect(falou("/messages")).toHaveLength(0);
  });
});
