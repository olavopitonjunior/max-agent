import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LINK_DE_DOWNLOAD_DO_CM } from "../../graph/__tests__/documentos-envio-vectors";

/**
 * `sendImage` do transporte (estúdio pelo WhatsApp, PR-C): a imagem avulsa sai sob os MESMOS portões do texto
 * (kill switch, playground, piloto), a URL passa por `urlDeDocumentoPermitida` antes da rede e o provedor sem
 * `sendImage` devolve `{ fallback: "link" }`. As capacidades de saída dizem ao plano de envio o que cada provedor faz.
 */

const execucao = vi.hoisted(() => ({ atual: undefined as unknown }));
vi.mock("../runtime/context", async (orig) => ({
  ...(await orig<typeof import("../runtime/context")>()),
  currentExecution: () => execucao.atual ?? undefined,
}));

const janelaDeAnexoAberta = vi.fn();
vi.mock("../janela24h", () => ({ janelaDeAnexoAberta: (...a: unknown[]) => janelaDeAnexoAberta(...a) }));

const { sendImage, prepararImagemDeCabecalho, capacidadesDeSaida, capacidadesDeSaidaDoPerfil } = await import("../transport");

const BASE = "https://staging.imobpro.ia.br";
const TO = "5511999990000";
let chamadas: { url: string; init?: RequestInit }[];
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);

function stubFetch(opts: { download?: () => Response; upload?: () => Response; mensagem?: () => Response } = {}) {
  chamadas = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      chamadas.push({ url, init });
      if (url.startsWith(BASE)) return (opts.download ?? (() => new Response(PNG, { status: 200, headers: { "content-type": "image/png" } })))();
      if (url.endsWith("/media")) return (opts.upload ?? (() => Response.json({ id: "MEDIA1" })))();
      if (url.endsWith("/messages")) return (opts.mensagem ?? (() => Response.json({ messages: [{ id: "wamid.IMG" }] })))();
      throw new Error(`fetch inesperado: ${url}`);
    })
  );
}

beforeEach(() => {
  vi.stubEnv("META_ACCESS_TOKEN", "tok-secreto");
  vi.stubEnv("META_PHONE_NUMBER_ID", "PN1");
  vi.stubEnv("CONTRACTMAKER_API_URL", BASE);
  execucao.atual = undefined;
  janelaDeAnexoAberta.mockReset().mockResolvedValue(true);
  stubFetch();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("sendImage (transporte)", () => {
  it("Meta: baixa o link do CM, sobe em /media e manda a mensagem type image com o id e a legenda", async () => {
    await expect(sendImage({ to: TO, url: LINK_DE_DOWNLOAD_DO_CM, legenda: "Story", quoteMessageId: "wamid.IN1" })).resolves.toEqual({ messageId: "wamid.IMG" });
    expect(chamadas.map((c) => c.url)).toEqual([LINK_DE_DOWNLOAD_DO_CM, expect.stringMatching(/\/PN1\/media$/), expect.stringMatching(/\/PN1\/messages$/)]);
    expect(JSON.parse(String(chamadas[2].init?.body))).toMatchObject({ type: "image", image: { id: "MEDIA1", caption: "Story" }, context: { message_id: "wamid.IN1" } });
  });

  it("a entrega roda DENTRO do cinto; o download e o upload, fora", async () => {
    const dentro: number[] = [];
    await sendImage({ to: TO, url: LINK_DE_DOWNLOAD_DO_CM }, async (enviar) => {
      dentro.push(chamadas.length);
      return enviar();
    });
    expect(dentro).toEqual([2]); // download + upload já feitos quando o cinto abre
    expect(chamadas).toHaveLength(3);
  });

  it("janela fechada (consulta ao banco): fallback sem baixar nada", async () => {
    janelaDeAnexoAberta.mockResolvedValue(false);
    await expect(sendImage({ to: TO, url: LINK_DE_DOWNLOAD_DO_CM })).resolves.toEqual({ fallback: "link" });
    expect(janelaDeAnexoAberta).toHaveBeenCalledWith(TO);
    expect(chamadas).toEqual([]);
  });

  it("com o instante da mensagem recebida: mais de 23 h = fechada; menos = aberta, sem consultar o banco", async () => {
    const agora = Date.now();
    await expect(sendImage({ to: TO, url: LINK_DE_DOWNLOAD_DO_CM, inboundAtMs: agora - 24 * 3600_000 })).resolves.toEqual({ fallback: "link" });
    expect(chamadas).toEqual([]);
    await expect(sendImage({ to: TO, url: LINK_DE_DOWNLOAD_DO_CM, inboundAtMs: agora - 60_000 })).resolves.toEqual({ messageId: "wamid.IMG" });
    expect(janelaDeAnexoAberta).not.toHaveBeenCalled();
  });

  it("prazo do turno quase no fim: fallback sem rede; com folga, segue", async () => {
    const agora = Date.now();
    await expect(sendImage({ to: TO, url: LINK_DE_DOWNLOAD_DO_CM, inboundAtMs: agora, prazoFinalMs: agora + 1_000 })).resolves.toEqual({ fallback: "link" });
    expect(chamadas).toEqual([]);
    await expect(sendImage({ to: TO, url: LINK_DE_DOWNLOAD_DO_CM, inboundAtMs: agora, prazoFinalMs: agora + 40_000 })).resolves.toEqual({ messageId: "wamid.IMG" });
  });

  it.each([
    ["tipo que não é jpeg/png", () => stubFetch({ download: () => new Response(PNG, { status: 200, headers: { "content-type": "text/html" } }) })],
    ["mais de 5 MB", () => stubFetch({ download: () => new Response(new Uint8Array(5 * 1024 * 1024 + 1), { status: 200, headers: { "content-type": "image/jpeg" } }) })],
    ["download com erro", () => stubFetch({ download: () => new Response("x", { status: 500 }) })],
    ["Meta recusa o upload", () => stubFetch({ upload: () => Response.json({ error: { code: 100, message: "bad" } }, { status: 400 }) })],
    ["Meta recusa a mensagem", () => stubFetch({ mensagem: () => Response.json({ error: { code: 100, message: "bad" } }, { status: 400 }) })],
  ])("%s: fallback (a pessoa recebe o texto com o link do estúdio), sem lançar", async (_n, monta) => {
    monta();
    await expect(sendImage({ to: TO, url: LINK_DE_DOWNLOAD_DO_CM })).resolves.toEqual({ fallback: "link" });
  });

  it("kill switch: LANÇA como o texto e não chama a Meta", async () => {
    vi.stubEnv("MAX_OUTBOUND_KILL", "true");
    await expect(sendImage({ to: TO, url: LINK_DE_DOWNLOAD_DO_CM })).rejects.toThrow("outbound_disabled");
    expect(chamadas).toEqual([]);
  });

  it("playground (execução que não é live): LANÇA, sem rede", async () => {
    execucao.atual = { context: { mode: "staging" } };
    await expect(sendImage({ to: TO, url: LINK_DE_DOWNLOAD_DO_CM })).rejects.toThrow("playground_transport_denied");
    expect(chamadas).toEqual([]);
  });

  it("destinatário que o piloto não libera: LANÇA, sem rede", async () => {
    vi.stubEnv("MAX_WHATSAPP_PILOT_ALLOWLIST", JSON.stringify(["5511111111111"]));
    await expect(sendImage({ to: TO, url: LINK_DE_DOWNLOAD_DO_CM })).rejects.toThrow("whatsapp_pilot_recipient_denied");
    expect(chamadas).toEqual([]);
  });

  it.each([
    "https://evil.example/api/public/max-documento?t=abcdefgh12345678.assinatura",
    `${BASE}/outro/caminho?t=abcdefgh12345678.assinatura`,
    `${BASE}/api/public/max-documento?t=abcdefgh12345678.assinatura&x=1`,
    LINK_DE_DOWNLOAD_DO_CM.replace("https:", "http:"),
    "javascript:alert(1)",
  ])("URL fora da lista do CM vira fallback e NÃO chega à Meta: %s", async (url) => {
    await expect(sendImage({ to: TO, url })).resolves.toEqual({ fallback: "link" });
    expect(chamadas).toEqual([]);
  });

  it("provedor sem sendImage (Newton): fallback, sem rede", async () => {
    vi.stubEnv("AGENT_DEPLOY_PROFILE", "newton");
    await expect(sendImage({ to: TO, url: LINK_DE_DOWNLOAD_DO_CM })).resolves.toEqual({ fallback: "link" });
    expect(chamadas).toEqual([]);
  });
});

describe("prepararImagemDeCabecalho (imagem do interativo)", () => {
  it("baixa, sobe e devolve só o id; nenhuma mensagem sai", async () => {
    await expect(prepararImagemDeCabecalho({ to: TO, url: LINK_DE_DOWNLOAD_DO_CM })).resolves.toEqual({ imagemId: "MEDIA1" });
    expect(chamadas.map((c) => c.url)).toEqual([LINK_DE_DOWNLOAD_DO_CM, expect.stringMatching(/\/PN1\/media$/)]);
  });

  it.each([
    ["tipo errado", () => stubFetch({ download: () => new Response(PNG, { status: 200, headers: { "content-type": "application/pdf" } }) })],
    ["upload recusado", () => stubFetch({ upload: () => Response.json({ error: { code: 100, message: "bad" } }, { status: 400 }) })],
    ["download com erro", () => stubFetch({ download: () => new Response("x", { status: 404 }) })],
  ])("%s: fallback (interativo sai sem cabeçalho), sem lançar", async (_n, monta) => {
    monta();
    await expect(prepararImagemDeCabecalho({ to: TO, url: LINK_DE_DOWNLOAD_DO_CM })).resolves.toEqual({ fallback: "link" });
  });

  it("URL fora da lista, kill switch, playground e provedor sem imagem/interativo: fallback sem rede", async () => {
    await expect(prepararImagemDeCabecalho({ to: TO, url: "https://evil.example/api/public/max-documento?t=abcdefgh12345678.assinatura" })).resolves.toEqual({ fallback: "link" });
    vi.stubEnv("MAX_OUTBOUND_KILL", "true");
    await expect(prepararImagemDeCabecalho({ to: TO, url: LINK_DE_DOWNLOAD_DO_CM })).resolves.toEqual({ fallback: "link" });
    vi.stubEnv("MAX_OUTBOUND_KILL", "");
    execucao.atual = { context: { mode: "staging" } };
    await expect(prepararImagemDeCabecalho({ to: TO, url: LINK_DE_DOWNLOAD_DO_CM })).resolves.toEqual({ fallback: "link" });
    execucao.atual = undefined;
    vi.stubEnv("AGENT_DEPLOY_PROFILE", "newton");
    await expect(prepararImagemDeCabecalho({ to: TO, url: LINK_DE_DOWNLOAD_DO_CM })).resolves.toEqual({ fallback: "link" });
    expect(chamadas).toEqual([]);
  });

  it("sem tempo no turno: fallback sem rede", async () => {
    await expect(prepararImagemDeCabecalho({ to: TO, url: LINK_DE_DOWNLOAD_DO_CM, prazoFinalMs: Date.now() + 500 })).resolves.toEqual({ fallback: "link" });
    expect(chamadas).toEqual([]);
  });
});

describe("capacidades de saída", () => {
  it("Meta: interativo, imagem e documento; MAX_INTERACTIVE=off tira só o interativo", () => {
    expect(capacidadesDeSaida()).toEqual({ interactive: true, images: true, documents: true });
    vi.stubEnv("MAX_INTERACTIVE", "off");
    expect(capacidadesDeSaida()).toEqual({ interactive: false, images: true, documents: true });
  });

  it("Newton: sem interativo e sem imagem; documento só com NEWTON_BRIDGE_DOCUMENTOS", () => {
    vi.stubEnv("AGENT_DEPLOY_PROFILE", "newton");
    expect(capacidadesDeSaida()).toEqual({ interactive: false, images: false, documents: false });
    vi.stubEnv("NEWTON_BRIDGE_DOCUMENTOS", "true");
    expect(capacidadesDeSaida()).toEqual({ interactive: false, images: false, documents: true });
  });

  it("perfil do playground ignora o desvio AGENT_TRANSPORT=log (staging) e mostra o provedor do perfil", () => {
    vi.stubEnv("AGENT_TRANSPORT", "log");
    expect(capacidadesDeSaidaDoPerfil()).toEqual({ interactive: true, images: true, documents: true });
    vi.stubEnv("AGENT_DEPLOY_PROFILE", "newton");
    expect(capacidadesDeSaidaDoPerfil()).toMatchObject({ interactive: false, images: false });
  });
});
