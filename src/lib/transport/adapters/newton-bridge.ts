import { fetchWithTimeout, NEWTON_BRIDGE_DOCUMENT_TIMEOUT_MS, NEWTON_BRIDGE_TIMEOUT_MS, NEWTON_MEDIA_TIMEOUT_MS } from "../../http";
import { log } from "../../log";
import { MAX_MEDIA_BYTES } from "../../meta";
import { tetoDoPassoMs } from "../../orcamento-turno";
import { nomeDeArquivoSeguro, urlDeDocumentoPermitida } from "../documento";
import { sniffMime, urlDeMidiaPermitida, ZAPI_MEDIA_PREFIX } from "../newton-media";
import type {
  DocumentoFallback,
  DocumentoPreparado,
  DownloadMediaFn,
  MidiaBaixada,
  MidiaGrandeDemais,
  OpcoesDeDownload,
  TransportAdapter,
  TransportCapabilities,
} from "../types";

/**
 * Bridge do Newton (`whatsapp-newton-bridge`, Z-API no número da Newcore).
 * O motor não fala com a Z-API: entrega o texto ao bridge, que é quem tem a
 * instância. Contrato do bridge (`src/app/api/send/route.ts`): `POST /api/send`
 * com `Bearer BRIDGE_INTERNAL_TOKEN`, corpo `{to, body, context?}`, resposta
 * `{provider, messageId, raw}`.
 *
 * Sem template e sem janela de 24h: a Z-API manda texto livre sempre. Sem
 * envio de mídia e sem status por enquanto — o bridge descarta os callbacks de
 * status (fase 4.2 do plano). A mídia que CHEGA é outra coisa: o bridge repassa
 * a URL da Z-API (`zapi:<url>` na fila) e `downloadMedia` baixa daqui.
 *
 * Anexo de documento (PDF/ZIP), atrás de `NEWTON_BRIDGE_DOCUMENTOS=true` (padrão
 * desligado: sem a env nada muda). O motor NÃO baixa o arquivo: `prepareDocument`
 * só valida o link assinado do CM com `urlDeDocumentoPermitida` (a mesma trava da
 * Meta: https, host de `CONTRACTMAKER_API_URL`/`MAX_DOCUMENTO_ORIGENS`, caminho do
 * download) e `sendPreparedDocument` faz UM `POST /api/send` com
 * `{to, document: {url, filename, mime, caption?}, context?}`; o bridge baixa e
 * entrega à Z-API em base64. O link é credencial (10 min): nunca vai a log nem a
 * erro. Qualquer falha vira `{fallback: "link"}` em `transport/index.ts`. O teto do POST é o menor entre
 * `NEWTON_BRIDGE_DOCUMENT_TIMEOUT_MS` e o que resta do orçamento do turno (`orcamento-turno.ts`); sem tempo, não chama.
 */

/** Teto do bridge (ele mesmo corta em 4096 antes de mandar). */
const MAX_TEXT_CHARS = 4096;

/** O que o bridge aceita em `to`: DM em dígitos ou grupo `<id>-group`. */
const DESTINO = /^(\d{10,15}|\d{10,25}-group)$/;

/**
 * Prefixo dos ids que a rota `/api/agents/newton/run` sintetiza (o bridge não
 * repassa o id da Z-API). Não existem na Z-API: citá-los faria o envio falhar.
 */
export const NEWTON_SYNTHETIC_PREFIX = "newton:";

function config(): { url: string; token: string } {
  const url = (process.env.NEWTON_BRIDGE_URL ?? "").trim().replace(/\/+$/, "");
  const token = (process.env.NEWTON_BRIDGE_TOKEN ?? "").trim();
  if (!url || !token) throw new Error("newton_bridge_nao_configurado");
  return { url, token };
}

/**
 * O que o motor deixa passar em `document.mime` (o bridge confere de novo). `image/jpeg` é a arte do estúdio
 * (`propostas.jpg`, `previa.jpg`, `arte-feed.jpg`, `arte-story.jpg`): sem imagem avulsa no Newton, ela vai como documento.
 */
const MIMES_DE_DOCUMENTO = new Set(["application/pdf", "application/zip", "application/x-zip-compressed", "image/jpeg"]);

/** Limite do caption no WhatsApp. */
const MAX_CAPTION_CHARS = 1024;

/** Lida a cada chamada: `NEWTON_BRIDGE_DOCUMENTOS` só liga com o valor exato `true`. */
function documentosLigados(): boolean {
  return (process.env.NEWTON_BRIDGE_DOCUMENTOS ?? "").trim() === "true";
}

/** Falha do envio de documento ao bridge. A mensagem é só o motivo: nada de URL, caminho nem corpo do bridge. */
class NewtonBridgeDocumentoError extends Error {
  constructor(motivo: string) {
    super(`newton_bridge_documento_${motivo}`);
    this.name = "NewtonBridgeDocumentoError";
  }
}

export const newtonBridgeAdapter: TransportAdapter = {
  name: "newton-bridge",
  get capabilities(): TransportCapabilities {
    return {
      templates: false,
      window24h: false,
      media: false,
      groups: true,
      status: false,
      typing: false,
      interactive: false,
      reactions: false,
      documents: documentosLigados(),
    };
  },
  async prepareDocument({ to, url, filename, mime, caption, quoteMessageId, prazoFinalMs }): Promise<DocumentoPreparado | DocumentoFallback> {
    const fallback = (motivo: string): DocumentoFallback => {
      log.warn("newton_bridge.documento_fallback", { motivo });
      return { fallback: "link" };
    };
    if (!documentosLigados()) return fallback("desligado");
    if (!DESTINO.test(to)) return fallback("destino");
    const tipo = typeof mime === "string" ? mime.trim().toLowerCase() : "";
    if (!MIMES_DE_DOCUMENTO.has(tipo)) return fallback("mime");
    // A mesma trava da Meta, ANTES de qualquer rede e do cinto: o bridge baixa o link, então só sai o que é nosso.
    const permitida = urlDeDocumentoPermitida(url);
    if (!permitida) return fallback("url_recusada");
    try {
      config();
    } catch {
      return fallback("nao_configurado");
    }
    // Corta em code points: `slice` por unidade UTF-16 podia partir um par substituto (emoji) ao meio.
    const legenda = caption ? Array.from(caption).slice(0, MAX_CAPTION_CHARS).join("") : "";
    const citar = !!quoteMessageId && !quoteMessageId.startsWith(NEWTON_SYNTHETIC_PREFIX);
    return {
      to,
      url: permitida.href,
      mime: tipo,
      filename: nomeDeArquivoSeguro(filename),
      ...(legenda ? { caption: legenda } : {}),
      ...(citar ? { quoteMessageId } : {}),
      ...(prazoFinalMs !== undefined ? { prazoFinalMs } : {}),
    };
  },
  /** O ÚNICO passo dentro do cinto: um POST ao bridge. Qualquer falha lança só o motivo (o chamador cai no link). */
  async sendPreparedDocument(prepared) {
    if (!prepared.url || !prepared.mime) throw new NewtonBridgeDocumentoError("preparo_incompleto");
    const { url, token } = config();
    // Orçamento do turno: o menor entre os 45 s do anexo e o que resta. Sem tempo, nem chama (o link sai).
    const teto = tetoDoPassoMs(NEWTON_BRIDGE_DOCUMENT_TIMEOUT_MS, prepared.prazoFinalMs);
    if (teto === null) throw new NewtonBridgeDocumentoError("sem_tempo");
    let res: Response;
    try {
      res = await fetchWithTimeout(
        `${url}/api/send`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: JSON.stringify({
            to: prepared.to,
            document: {
              url: prepared.url,
              filename: prepared.filename,
              mime: prepared.mime,
              ...(prepared.caption ? { caption: prepared.caption } : {}),
            },
            ...(prepared.quoteMessageId ? { context: { message_id: prepared.quoteMessageId } } : {}),
          }),
        },
        teto
      );
    } catch (err) {
      // A mensagem do wrapper de timeout leva host e caminho; aqui só o motivo.
      throw new NewtonBridgeDocumentoError(err instanceof Error && /^timeout de /.test(err.message) ? "timeout" : "rede");
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      // Só o status: o `error` do bridge pode ecoar o corpo da Z-API.
      throw new NewtonBridgeDocumentoError(`http_${res.status}`);
    }
    const json = (await res.json().catch(() => ({}))) as { messageId?: unknown };
    return { messageId: typeof json.messageId === "string" && json.messageId ? json.messageId : null };
  },
  textTimeoutMs: NEWTON_BRIDGE_TIMEOUT_MS,
  async sendText({ to, body, quoteMessageId, timeoutMs }) {
    if (!DESTINO.test(to)) throw new Error("newton_bridge_destino_invalido");
    const { url, token } = config();
    const citar = !!quoteMessageId && !quoteMessageId.startsWith(NEWTON_SYNTHETIC_PREFIX);
    const res = await fetchWithTimeout(
      `${url}/api/send`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          to,
          body: body.slice(0, MAX_TEXT_CHARS),
          ...(citar ? { context: { message_id: quoteMessageId } } : {}),
        }),
      },
      timeoutMs === undefined ? NEWTON_BRIDGE_TIMEOUT_MS : Math.min(NEWTON_BRIDGE_TIMEOUT_MS, timeoutMs)
    );
    if (!res.ok) {
      // Só o status: o `error` do bridge pode ecoar o corpo da Z-API.
      throw new Error(`newton_bridge_http_${res.status}`);
    }
    const json = (await res.json().catch(() => ({}))) as { messageId?: unknown };
    return { messageId: typeof json.messageId === "string" && json.messageId ? json.messageId : null };
  },
  /**
   * O bridge não expõe o estado da instância. Falha aberta, como o
   * `podeResponder` do inbound: não saber não é estar desconectado.
   */
  async connectionStatus() {
    return { connected: true, raw: { adapter: "newton-bridge" } };
  },
  downloadMedia: ((ref: string, opts?: OpcoesDeDownload) =>
    baixarMidiaZapi(ref, opts?.distinguirTamanho === true)) as DownloadMediaFn,
};

/**
 * Baixa a mídia que o bridge repassou por URL. A URL vem num corpo e é link não
 * adivinhável para documento de cliente, então: só `https` e host da allowlist
 * (`urlDeMidiaPermitida`), sem seguir redirect, sem credencial no pedido, teto
 * de `MAX_MEDIA_BYTES` conferido no cabeçalho e nos bytes lidos, e o tipo vale o
 * dos bytes (`sniffMime`). Todo tropeço devolve `null` (o grafo trata mídia que
 * não leu) e o log traz só o host e o motivo — nunca a URL nem a mensagem do
 * erro, que o wrapper de timeout monta com o caminho.
 */
async function baixarMidiaZapi(
  ref: string,
  distinguirTamanho = false
): Promise<MidiaBaixada | MidiaGrandeDemais | null> {
  if (!ref.startsWith(ZAPI_MEDIA_PREFIX)) return null;
  const url = urlDeMidiaPermitida(ref.slice(ZAPI_MEDIA_PREFIX.length));
  if (!url) {
    console.warn("[newton-bridge] mídia recusada: motivo=host");
    return null;
  }
  const recusar = (motivo: string): null => {
    console.warn(`[newton-bridge] mídia não baixada: host=${url.host} motivo=${motivo}`);
    return null;
  };
  // Passou do teto: o motivo "tamanho" só sai como valor quando o chamador pediu; vazio segue null.
  const grande = (): MidiaGrandeDemais | null => {
    recusar("tamanho");
    return distinguirTamanho ? { erro: "tamanho" } : null;
  };
  try {
    const res = await fetchWithTimeout(url.href, { method: "GET", redirect: "manual", headers: {} }, NEWTON_MEDIA_TIMEOUT_MS);
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return recusar(`http_${res.status}`);
    }
    const declarado = Number(res.headers.get("content-length"));
    if (Number.isFinite(declarado) && declarado > MAX_MEDIA_BYTES) {
      await res.body?.cancel().catch(() => {});
      return grande();
    }
    const data = await lerAteOTeto(res);
    if (!data) return grande();
    if (data.byteLength === 0) return recusar("vazio");
    const tipo = sniffMime(data);
    if (!tipo) return recusar("tipo");
    return { data, contentType: tipo };
  } catch {
    return recusar("erro");
  }
}

/** Lê o corpo em pedaços e desiste ao passar do teto, sem materializar o excedente. `null` = passou. */
async function lerAteOTeto(res: Response): Promise<Buffer | null> {
  if (!res.body) {
    const data = Buffer.from(await res.arrayBuffer());
    return data.byteLength > MAX_MEDIA_BYTES ? null : data;
  }
  const reader = res.body.getReader();
  const partes: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_MEDIA_BYTES) {
      await reader.cancel().catch(() => {});
      return null;
    }
    partes.push(value);
  }
  return Buffer.concat(partes, total);
}
