/**
 * Cliente da WhatsApp Cloud API (Meta) — o canal oficial do Max a partir de
 * 2026-09, no WABA da FINCasa.
 *
 * Ponto de partida: `whatsapp-newton-bridge/src/lib/meta-cloud.ts`. Diferenças
 * deliberadas, cada uma um defeito encontrado lá:
 *
 *  - assinatura do webhook FAIL-CLOSED: sem `META_APP_SECRET` o POST é
 *    recusado (lá aceitava tudo, "DEV ONLY");
 *  - env lida por CHAMADA, não no carregamento do módulo — trocar a env na
 *    Vercel vale sem depender de cold start, e os testes conseguem stubar;
 *  - todo `fetch` passa por `fetchWithTimeout` (regra do serviço);
 *  - `statuses[]` é lido (lá era ignorado) — é a reconciliação de entrega;
 *  - erro não-2xx vira `MetaHttpError` com o código da Meta, e é o código que
 *    decide entre "canal inoperante" e "problema desta mensagem"
 *    (`transport/erro.ts`).
 *
 * O que muda em relação à Z-API, e que o resto do serviço precisa saber:
 *
 *  - **janela de 24h**: texto livre só sai até 24h depois da última mensagem
 *    da pessoa; fora dela, só template aprovado (erro 131047);
 *  - mídia chega como ID, não como URL pública: o download é autenticado e em
 *    dois passos (`GET /{media-id}` → URL temporária → `GET` com o token);
 *  - não existe "desemparelhada": o número está registrado ou não, e a saúde
 *    se lê em `GET /{phone-number-id}` (`status`, `quality_rating`);
 *  - não há grupos (o Max já os descartava).
 */

import { createHmac, timingSafeEqual } from "node:crypto";
import { fetchWithTimeout, META_TIMEOUT_MS, META_DOCUMENT_TIMEOUT_MS } from "./http";
import { tetoDoPassoMs } from "./orcamento-turno";
import { log } from "./log";
import { assertWhatsAppPilotRecipient, whatsappPilotConfigured } from "./whatsapp-pilot";
import { PREFIXO_OPCAO } from "./interativo";
import { classificarMeta, MetaHttpError } from "./transport/erro";
import { limiteDeAnexoBytes, lerCorpoAteOTeto, nomeDeArquivoSeguro, urlDeDocumentoPermitida } from "./transport/documento";
import type {
  DocumentoFallback,
  DocumentoPreparado,
  ImagemPreparada,
  BotaoEnviado,
  ConnectionState,
  InboundKind,
  InboundMessage,
  Interativo,
  InterativoFlow,
  MidiaBaixada,
  MidiaGrandeDemais,
  OpcoesDeDownload,
  SendResult,
  StatusCallback,
} from "./transport/types";

/**
 * Versão da Graph API. Fixada no código para que uma versão nova da Meta não
 * mude o comportamento sem PR; `META_GRAPH_VERSION` existe para antecipar a
 * troca quando a Meta aposentar esta.
 */
const GRAPH_VERSION_PADRAO = "v24.0";

export function graphBase(): string {
  const v = (process.env.META_GRAPH_VERSION ?? "").trim() || GRAPH_VERSION_PADRAO;
  return `https://graph.facebook.com/${v}`;
}

function env(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} não configurada`);
  return v;
}

function authHeaders(): Record<string, string> {
  return {
    Authorization: `Bearer ${env("META_ACCESS_TOKEN")}`,
    "Content-Type": "application/json",
  };
}

async function graph<T>(
  path: string,
  init: RequestInit,
  /**
   * `multipart`: o corpo é um `FormData` e o `Content-Type` JSON de `authHeaders()` SAI — quem o define é o
   * `fetch`, com o `boundary`. `timeoutMs`: o upload de um arquivo passa dos 10 s das chamadas de mensagem.
   */
  opts: { multipart?: boolean; timeoutMs?: number } = {}
): Promise<T> {
  const base = authHeaders();
  if (opts.multipart) delete base["Content-Type"];
  const res = await fetchWithTimeout(
    `${graphBase()}${path}`,
    { ...init, headers: { ...base, ...(init.headers ?? {}) } },
    opts.timeoutMs ?? META_TIMEOUT_MS
  );
  if (!res.ok) {
    const corpo = await res.text().catch(() => "");
    throw new MetaHttpError(path, res.status, corpo);
  }
  return (await res.json().catch(() => ({}))) as T;
}

// ── Envio ────────────────────────────────────────────────────────────────

interface MetaSendResponse {
  messages?: Array<{ id?: string }>;
}

/** Teto de corpo de texto da Cloud API. */
const MAX_TEXT_CHARS = 4096;

export async function sendText(params: {
  to: string;
  body: string;
  quoteMessageId?: string;
  /** Teto de rede MENOR que o de sempre (10 s), para o link de fallback do anexo caber no turno. Nunca maior. */
  timeoutMs?: number;
}): Promise<{ messageId: string | null }> {
  assertWhatsAppPilotRecipient(params.to);
  const res = await graph<MetaSendResponse>(`/${env("META_PHONE_NUMBER_ID")}/messages`, {
    method: "POST",
    body: JSON.stringify({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: params.to,
      type: "text",
      // Sem preview: o link do formulário é o mesmo em toda notificação, e a
      // prévia gigante empurra o texto para fora da tela do celular.
      text: { body: params.body.slice(0, MAX_TEXT_CHARS), preview_url: false },
      ...(params.quoteMessageId ? { context: { message_id: params.quoteMessageId } } : {}),
    }),
  }, params.timeoutMs === undefined ? undefined : { timeoutMs: Math.min(META_TIMEOUT_MS, params.timeoutMs) });
  return { messageId: res.messages?.[0]?.id ?? null };
}

/**
 * Botões de resposta (até 3) ou lista (até 10 linhas) — só dentro da janela de
 * 24h, como o texto livre. Os limites já vêm aplicados por `lib/interativo.ts`;
 * a Meta recusa com 400 o que passar, e quem chama cai no texto numerado.
 */
export async function sendInteractive(params: {
  to: string;
  interativo: Interativo | InterativoFlow;
  quoteMessageId?: string;
}): Promise<{ messageId: string | null }> {
  assertWhatsAppPilotRecipient(params.to);
  const i = params.interativo;
  const interactive =
    i.tipo === "flow"
      ? {
          type: "flow",
          body: { text: (i.corpo ?? "Revise os dados da proposta.").slice(0, 1024) },
          action: {
            name: "flow",
            parameters: {
              flow_message_version: "3",
              flow_id: i.flowId,
              flow_cta: (i.cta ?? "Revisar").slice(0, 30),
              flow_token: i.flowToken,
              flow_action: "navigate",
              flow_action_payload: { screen: i.screen, data: i.data },
            },
          },
        }
      : i.tipo === "botoes"
      ? {
          type: "button",
          body: { text: i.corpo },
          action: { buttons: i.opcoes.map((o) => ({ type: "reply", reply: { id: o.id, title: o.titulo } })) },
        }
      : {
          type: "list",
          body: { text: i.corpo },
          action: {
            button: i.botao,
            sections: [
              {
                rows: i.opcoes.map((o) => ({
                  id: o.id,
                  title: o.titulo,
                  ...(o.descricao ? { description: o.descricao } : {}),
                })),
              },
            ],
          },
        };
  const res = await graph<MetaSendResponse>(`/${env("META_PHONE_NUMBER_ID")}/messages`, {
    method: "POST",
    body: JSON.stringify({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: params.to,
      type: "interactive",
      // Cabeçalho de imagem: por id (já subida em `/media`, o que o estúdio usa) ou, nos avisos, por link.
      interactive: i.tipo === "botoes" && i.imagemId
        ? { ...interactive, header: { type: "image", image: { id: i.imagemId } } }
        : i.tipo === "botoes" && i.imagemUrl
          ? { ...interactive, header: { type: "image", image: { link: i.imagemUrl } } }
          : interactive,
      ...(params.quoteMessageId ? { context: { message_id: params.quoteMessageId } } : {}),
    }),
  });
  return { messageId: res.messages?.[0]?.id ?? null };
}

/** Teto de uma imagem enviada pelo WhatsApp (o da Meta para `image`). */
export const IMAGEM_MAX_BYTES = 5 * 1024 * 1024;
/** Tipos de imagem que a Meta aceita em `type: "image"`, e a extensão do arquivo subido. */
const EXTENSAO_DA_IMAGEM: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png" };

type Baixado = { dados: Uint8Array<ArrayBuffer>; contentType: string | null } | { motivo: string };

/**
 * Baixa o arquivo do link assinado do CM (já validado por `urlDeDocumentoPermitida`): sem credencial, sem seguir
 * redirect, com o teto da classe reduzido ao que resta do turno, corpo lido em pedaços até `teto` bytes. `tipoAceito`
 * confere o `content-type` ANTES de ler o corpo. Só devolve o motivo (nunca o link, o host ou o corpo).
 */
async function baixarDoCm(
  url: URL,
  teto: number,
  prazoFinalMs: number | undefined,
  tipoAceito?: (contentType: string | null) => boolean
): Promise<Baixado> {
  const tetoDownload = tetoDoPassoMs(META_DOCUMENT_TIMEOUT_MS, prazoFinalMs);
  if (tetoDownload === null) return { motivo: "sem_tempo" };
  let dados: Uint8Array<ArrayBuffer> | null;
  let contentType: string | null;
  try {
    const down = await fetchWithTimeout(
      url.href,
      // Sem credencial nenhuma (o link já é a credencial) e sem seguir redirect: um 3xx para um host interno
      // viraria o motor um proxy. `redirect: "error"` faz o fetch lançar em vez de seguir.
      { method: "GET", redirect: "error", headers: {} },
      tetoDownload
    );
    if (!down.ok || down.redirected) {
      await down.body?.cancel().catch(() => {});
      return { motivo: `download_http_${down.status}` };
    }
    contentType = down.headers.get("content-type");
    if (tipoAceito && !tipoAceito(contentType)) {
      await down.body?.cancel().catch(() => {});
      return { motivo: "tipo" };
    }
    const declarado = Number(down.headers.get("content-length"));
    if (Number.isFinite(declarado) && declarado > teto) {
      await down.body?.cancel().catch(() => {});
      return { motivo: "tamanho" };
    }
    dados = await lerCorpoAteOTeto(down, teto);
  } catch (err) {
    // Só o nome do erro: a mensagem do fetch/timeout carrega host e caminho (o token do link).
    return { motivo: `download_${err instanceof Error ? err.name : "erro"}` };
  }
  if (!dados) return { motivo: "tamanho" };
  if (dados.byteLength === 0) return { motivo: "vazio" };
  return { dados, contentType };
}

/** `image/jpeg` ou `image/png` (sem o `; charset`), minúsculo; `null` = não é imagem que a Meta aceite. */
function tipoDeImagem(contentType: string | null): string | null {
  const tipo = (contentType ?? "").split(";")[0].trim().toLowerCase();
  return tipo in EXTENSAO_DA_IMAGEM ? tipo : null;
}

/**
 * PREPARA a imagem, sem entregar nada: valida a URL do CM, baixa (mesmos limites e timeout do documento; só
 * `image/jpeg|png`, até 5 MB) e sobe em `POST /{pnid}/media`. Mandar a imagem por LINK deixaria a Meta baixar depois de
 * aceitar a mensagem (o link do CM vale 10 min e a falha seria silenciosa); por id, uma falha aparece aqui, antes de
 * qualquer entrega. Devolve `{ fallback: "link" }` quando não vai sair (URL recusada, redirect, tipo, tamanho, vazio,
 * sem tempo no turno); lança `MetaHttpError` quando a Meta recusa o upload. Nenhum log leva o token, o link ou o corpo.
 */
export async function prepararImagem(params: {
  to: string;
  url: string;
  legenda?: string;
  quoteMessageId?: string;
  prazoFinalMs?: number;
}): Promise<ImagemPreparada | DocumentoFallback> {
  assertWhatsAppPilotRecipient(params.to);
  const fallback = (motivo: string): DocumentoFallback => {
    log.warn("meta.imagem_fallback", { motivo });
    return { fallback: "link" };
  };
  const url = urlDeDocumentoPermitida(params.url);
  if (!url) return fallback("url_recusada");
  const baixado = await baixarDoCm(url, Math.min(limiteDeAnexoBytes(), IMAGEM_MAX_BYTES), params.prazoFinalMs, (ct) => tipoDeImagem(ct) !== null);
  if ("motivo" in baixado) return fallback(baixado.motivo);
  const tipo = tipoDeImagem(baixado.contentType)!;
  const tetoUpload = tetoDoPassoMs(META_DOCUMENT_TIMEOUT_MS, params.prazoFinalMs);
  if (tetoUpload === null) return fallback("sem_tempo");
  const form = new FormData();
  form.append("messaging_product", "whatsapp");
  form.append("type", tipo);
  form.append("file", new Blob([baixado.dados], { type: tipo }), `imagem.${EXTENSAO_DA_IMAGEM[tipo]}`);
  const up = await graph<{ id?: string }>(
    `/${env("META_PHONE_NUMBER_ID")}/media`,
    { method: "POST", body: form },
    { multipart: true, timeoutMs: tetoUpload }
  );
  if (typeof up.id !== "string" || !up.id) throw new Error("meta_upload_sem_id");
  return {
    to: params.to,
    mediaId: up.id,
    ...(params.legenda ? { legenda: params.legenda } : {}),
    ...(params.quoteMessageId ? { quoteMessageId: params.quoteMessageId } : {}),
    ...(params.prazoFinalMs !== undefined ? { prazoFinalMs: params.prazoFinalMs } : {}),
  };
}

/** ENTREGA a imagem preparada, por id: só o `POST /messages` (mensagem livre, dentro da janela de 24h). Roda DENTRO do cinto. */
export async function enviarImagemPreparada(p: ImagemPreparada): Promise<{ messageId: string | null }> {
  assertWhatsAppPilotRecipient(p.to);
  if (!p.mediaId) throw new Error("meta_imagem_sem_media");
  const teto = tetoDoPassoMs(META_TIMEOUT_MS, p.prazoFinalMs);
  if (teto === null) throw new Error("meta_imagem_sem_tempo");
  const res = await graph<MetaSendResponse>(
    `/${env("META_PHONE_NUMBER_ID")}/messages`,
    {
      method: "POST",
      body: JSON.stringify({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: p.to,
        type: "image",
        image: { id: p.mediaId, ...(p.legenda ? { caption: p.legenda.slice(0, 1024) } : {}) },
        ...(p.quoteMessageId ? { context: { message_id: p.quoteMessageId } } : {}),
      }),
    },
    p.prazoFinalMs === undefined ? undefined : { timeoutMs: teto }
  );
  return { messageId: res.messages?.[0]?.id ?? null };
}

/** Prepara e entrega de uma vez (sem cinto): `{ fallback }` quando a imagem não pôde ser preparada. */
export async function sendImage(params: {
  to: string;
  url: string;
  legenda?: string;
  quoteMessageId?: string;
  prazoFinalMs?: number;
}): Promise<{ messageId: string | null } | DocumentoFallback> {
  const p = await prepararImagem(params);
  return "fallback" in p ? p : enviarImagemPreparada(p);
}

/**
 * PREPARA o anexo, sem entregar nada à pessoa: (1) valida a URL, (2) baixa o arquivo do link assinado do CM e
 * (3) sobe em `POST /{pnid}/media` (multipart). Devolve o id de mídia para `enviarDocumentoPreparado`.
 *
 * Roda FORA do cinto de transporte (`withTransportFence` segura uma conexão do pool e trava de privacidade por
 * toda a duração): download e upload levam segundos e não entregam nada, então não precisam dele.
 *
 * O link é credencial de 10 minutos e a URL vem de uma resposta de rede: ANTES de qualquer download passa por
 * `urlDeDocumentoPermitida` (https, sem credencial/porta, host da lista, caminho do download) e o `fetch` NÃO
 * segue redirect. O corpo é lido em pedaços com teto (`MAX_DOCUMENTO_ENVIO_MAX_BYTES`), contando os bytes, para o
 * excedente nunca ser materializado.
 *
 * Devolve `{ fallback: "link" }` quando o anexo não vai sair (URL recusada, redirect, erro do CM, arquivo grande
 * demais ou vazio). Lança `MetaHttpError`/`Error` quando a Meta recusa o upload; quem chama também cai no link.
 * Nenhum log ou erro leva o token, o link ou o corpo.
 */
export async function prepararDocumento(params: {
  to: string;
  url: string;
  filename: string;
  mime: string;
  caption?: string;
  quoteMessageId?: string;
  /** Orçamento do turno: cada passo de rede usa o menor entre o seu teto e o que resta até este instante. */
  prazoFinalMs?: number;
}): Promise<DocumentoPreparado | DocumentoFallback> {
  assertWhatsAppPilotRecipient(params.to);
  const fallback = (motivo: string): DocumentoFallback => {
    log.warn("meta.documento_fallback", { motivo });
    return { fallback: "link" };
  };
  const url = urlDeDocumentoPermitida(params.url);
  if (!url) return fallback("url_recusada");

  const baixado = await baixarDoCm(url, limiteDeAnexoBytes(), params.prazoFinalMs);
  if ("motivo" in baixado) return fallback(baixado.motivo);
  const dados = baixado.dados;

  // O download pode ter consumido o orçamento: sem tempo para o upload, o link sai (nada foi entregue ainda).
  const tetoUpload = tetoDoPassoMs(META_DOCUMENT_TIMEOUT_MS, params.prazoFinalMs);
  if (tetoUpload === null) return fallback("sem_tempo");
  const nome = nomeDeArquivoSeguro(params.filename);
  const form = new FormData();
  form.append("messaging_product", "whatsapp");
  form.append("type", params.mime);
  form.append("file", new Blob([dados], { type: params.mime }), nome);
  const up = await graph<{ id?: string }>(
    `/${env("META_PHONE_NUMBER_ID")}/media`,
    { method: "POST", body: form },
    { multipart: true, timeoutMs: tetoUpload }
  );
  if (typeof up.id !== "string" || !up.id) throw new Error("meta_upload_sem_id");
  return {
    to: params.to,
    mediaId: up.id,
    filename: nome,
    ...(params.prazoFinalMs !== undefined ? { prazoFinalMs: params.prazoFinalMs } : {}),
    ...(params.caption ? { caption: params.caption } : {}),
    ...(params.quoteMessageId ? { quoteMessageId: params.quoteMessageId } : {}),
  };
}

/** ENTREGA o documento preparado: só o `POST /messages`. É o passo que roda DENTRO do cinto de transporte. */
export async function enviarDocumentoPreparado(p: DocumentoPreparado): Promise<SendResult> {
  assertWhatsAppPilotRecipient(p.to);
  if (!p.mediaId) throw new Error("meta_documento_sem_media");
  // Sem prazo (fora do loop de anexos) o teto é o de sempre; com prazo, o que resta. Sem tempo, não chama: o link sai.
  const teto = tetoDoPassoMs(META_TIMEOUT_MS, p.prazoFinalMs);
  if (teto === null) throw new Error("meta_documento_sem_tempo");
  const res = await graph<MetaSendResponse>(
    `/${env("META_PHONE_NUMBER_ID")}/messages`,
    {
      method: "POST",
      body: JSON.stringify({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: p.to,
        type: "document",
        document: { id: p.mediaId, filename: p.filename, ...(p.caption ? { caption: p.caption.slice(0, 1024) } : {}) },
        ...(p.quoteMessageId ? { context: { message_id: p.quoteMessageId } } : {}),
      }),
    },
    p.prazoFinalMs === undefined ? undefined : { timeoutMs: teto }
  );
  return { messageId: res.messages?.[0]?.id ?? null };
}

/** Prepara e entrega de uma vez (sem cinto). O fluxo do motor usa os dois passos em separado (`transport/index.ts`). */
export async function sendDocument(params: {
  to: string;
  url: string;
  filename: string;
  mime: string;
  caption?: string;
  quoteMessageId?: string;
}): Promise<SendResult | DocumentoFallback> {
  const p = await prepararDocumento(params);
  return "fallback" in p ? p : enviarDocumentoPreparado(p);
}

/**
 * Reação com emoji a uma mensagem RECEBIDA (o toque do botão, por exemplo).
 * Como o texto livre, só vale dentro da janela de 24h. Lança `MetaHttpError`
 * em erro; quem chama (`transport/index.ts`) trata como cortesia e devolve
 * `false`.
 */
export async function sendReaction(params: {
  to: string;
  messageId: string;
  emoji: string;
}): Promise<{ messageId: string | null }> {
  assertWhatsAppPilotRecipient(params.to);
  const res = await graph<MetaSendResponse>(`/${env("META_PHONE_NUMBER_ID")}/messages`, {
    method: "POST",
    body: JSON.stringify({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: params.to,
      type: "reaction",
      reaction: { message_id: params.messageId, emoji: params.emoji },
    }),
  });
  return { messageId: res.messages?.[0]?.id ?? null };
}

/**
 * Envio por TEMPLATE — a única saída fora da janela de 24h. `name`/`lang`
 * saem do catálogo (`templates/catalog.ts`), já aprovados na Meta (quem
 * chama, `dispatchDue`, confere `wa_template` antes). `bodyParams` é a lista
 * ordenada de `{{1}}`, `{{2}}`…; `botoes` segue a ordem do template: o de URL
 * leva o id do redirecionador `/r/<id>` (o link real muda de host por
 * tenant, ver `src/app/r/[id]/route.ts`); o de resposta rápida leva o payload
 * que volta no webhook quando a pessoa toca.
 */
export async function sendTemplate(params: {
  to: string;
  name: string;
  lang: string;
  bodyParams: string[];
  /**
   * Botões na ORDEM do template aprovado — o índice de cada um é a posição.
   * Vazio = template sem botão. Mandar parâmetro de botão que o template não
   * tem (ou deixar de mandar o que ele tem) a Meta recusa (132000).
   */
  botoes: BotaoEnviado[];
  /**
   * Link https da imagem do CABEÇALHO (templates com `cabecalho: imagem`, M9).
   * Sai como o primeiro componente: `header` com um parâmetro `image`. Mandar
   * cabeçalho a um template que não tem (ou omitir o que ele tem) é 132000.
   */
  imagemCabecalho?: string;
}): Promise<{ messageId: string | null }> {
  assertWhatsAppPilotRecipient(params.to);
  const res = await graph<MetaSendResponse>(`/${env("META_PHONE_NUMBER_ID")}/messages`, {
    method: "POST",
    body: JSON.stringify({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: params.to,
      type: "template",
      template: {
        name: params.name,
        language: { code: params.lang },
        components: [
          ...(params.imagemCabecalho
            ? [{ type: "header", parameters: [{ type: "image", image: { link: params.imagemCabecalho } }] }]
            : []),
          ...(params.bodyParams.length > 0
            ? [{ type: "body", parameters: params.bodyParams.map((text) => ({ type: "text", text })) }]
            : []),
          ...params.botoes.map((b, i) =>
            b.tipo === "url"
              ? {
                  type: "button",
                  sub_type: "url",
                  index: String(i),
                  parameters: [{ type: "text", text: b.param }],
                }
              : {
                  type: "button",
                  sub_type: "quick_reply",
                  index: String(i),
                  parameters: [{ type: "payload", payload: b.payload }],
                }
          ),
        ],
      },
    }),
  });
  return { messageId: res.messages?.[0]?.id ?? null };
}

// ── Mídia ────────────────────────────────────────────────────────────────

/**
 * Prefixo do `mediaUrl` produzido por esta porta. O `InboundMessage` guarda a
 * mídia como referência opaca; com o prefixo, uma linha antiga da Z-API (URL
 * pública) nunca é confundida com um ID da Meta depois do cutover.
 */
export const META_MEDIA_PREFIX = "meta:";

/**
 * Marca a mensagem recebida como lida e liga o "digitando…" (dura até ~25s ou
 * até a resposta sair). Um POST só, no mesmo `/messages` do envio. Nunca
 * lança: é cortesia de UX, e uma falha aqui não pode custar o turno. O log
 * leva só o status/código da Meta, sem token nem telefone.
 */
export async function markReadTyping(messageId: string): Promise<boolean> {
  if (whatsappPilotConfigured()) return false;
  try {
    await graph<unknown>(`/${env("META_PHONE_NUMBER_ID")}/messages`, {
      method: "POST",
      body: JSON.stringify({
        messaging_product: "whatsapp",
        status: "read",
        message_id: messageId,
        typing_indicator: { type: "text" },
      }),
    });
    return true;
  } catch (err) {
    log.warn("meta.typing_falhou", {
      messageId,
      motivo:
        err instanceof MetaHttpError
          ? `http_${err.status}${err.code !== null ? `_#${err.code}` : ""}`
          : err instanceof Error
            ? err.name
            : "erro",
    });
    return false;
  }
}

/** Mesmo teto da Z-API — amarrado ao limite do transcribe do ImobPro. */
export const MAX_MEDIA_BYTES = 3 * 1024 * 1024;

export async function downloadMedia(ref: string): Promise<MidiaBaixada | null>;
/** Com `distinguirTamanho`, a recusa por tamanho volta como `{ erro: "tamanho" }` (o grafo diz "grande demais"). */
export async function downloadMedia(
  ref: string,
  opts: OpcoesDeDownload
): Promise<MidiaBaixada | MidiaGrandeDemais | null>;
export async function downloadMedia(
  ref: string,
  opts?: OpcoesDeDownload
): Promise<MidiaBaixada | MidiaGrandeDemais | null> {
  // Passou do teto: só vira valor quando o chamador pediu; corpo vazio e o resto seguem `null`.
  const grande = (): MidiaGrandeDemais | null => (opts?.distinguirTamanho ? { erro: "tamanho" } : null);
  if (!ref.startsWith(META_MEDIA_PREFIX)) {
    console.warn("[meta] referência de mídia que não é da Meta — ignorada");
    return null;
  }
  const mediaId = ref.slice(META_MEDIA_PREFIX.length);
  try {
    const info = await graph<{ url?: string; file_size?: number; mime_type?: string }>(
      `/${encodeURIComponent(mediaId)}`,
      { method: "GET" }
    );
    if (!info.url) {
      console.warn("[meta] mídia sem URL na resposta");
      return null;
    }
    if (typeof info.file_size === "number" && info.file_size > MAX_MEDIA_BYTES) {
      console.warn(`[meta] mídia grande demais (${info.file_size} bytes) — ignorada`);
      return grande();
    }

    // A URL temporária também exige o token — sem ele a Meta devolve 401.
    const res = await fetchWithTimeout(
      info.url,
      { headers: { Authorization: `Bearer ${env("META_ACCESS_TOKEN")}` } },
      META_TIMEOUT_MS
    );
    if (!res.ok) {
      console.warn(`[meta] download de mídia ${res.status}`);
      return null;
    }
    const data = Buffer.from(await res.arrayBuffer());
    if (data.byteLength === 0 || data.byteLength > MAX_MEDIA_BYTES) {
      console.warn(`[meta] mídia fora do limite (${data.byteLength} bytes)`);
      return data.byteLength > MAX_MEDIA_BYTES ? grande() : null;
    }
    return { data, contentType: res.headers.get("content-type") ?? info.mime_type ?? null };
  } catch (err) {
    console.error(
      "[meta] download de mídia falhou:",
      err instanceof Error ? err.message : String(err)
    );
    return null;
  }
}

// ── Saúde do número ──────────────────────────────────────────────────────

interface PhoneNumberInfo {
  status?: string;
  quality_rating?: string;
  code_verification_status?: string;
  messaging_limit_tier?: string;
}

/**
 * Estado do número, na mesma forma tri-estado da Z-API — o outbox, o inbound e
 * a F7 não precisam saber de onde veio:
 *
 *  · `connected: true` — `status` CONNECTED: pode enviar. A qualidade vai em
 *    `raw` para o painel; VERMELHA ainda envia e NÃO derruba o canal (seria
 *    represar a fila por um aviso);
 *  · `connected: false` COM `inoperante` — token recusado, pagamento, ou o
 *    número fora do ar (`status` diferente de CONNECTED, ou erro de conta);
 *  · LANÇA para o que não se reconhece (5xx, timeout, corpo sem `status`):
 *    "não consegui perguntar", tratado em fail-open pelos chamadores e contado
 *    como passada cega pela F7.
 */
export async function connectionStatus(): Promise<ConnectionState> {
  const path = `/${env("META_PHONE_NUMBER_ID")}?fields=status,quality_rating,code_verification_status,messaging_limit_tier`;
  let info: PhoneNumberInfo;
  try {
    info = await graph<PhoneNumberInfo>(path, { method: "GET" });
  } catch (err) {
    if (err instanceof MetaHttpError) {
      const motivo = classificarMeta(err.code);
      if (motivo) {
        return {
          connected: false,
          raw: { status: err.status, code: err.code },
          inoperante: { motivo, detalhe: err.message.slice(0, 300) },
        };
      }
    }
    throw err;
  }

  if (typeof info.status !== "string") {
    throw new Error(
      `Meta phone number sem campo status — formato inesperado: ${JSON.stringify(info).slice(0, 200)}`
    );
  }

  if (info.status.toUpperCase() === "CONNECTED") {
    return { connected: true, raw: info };
  }
  return {
    connected: false,
    raw: info,
    inoperante: {
      motivo: "numero",
      detalhe: `número com status ${info.status} (qualidade ${info.quality_rating ?? "?"})`,
    },
  };
}

// ── Webhook ──────────────────────────────────────────────────────────────

/**
 * `X-Hub-Signature-256` = `sha256=<hex>` do HMAC do CORPO CRU com o app
 * secret. Fail-closed: sem secret configurado, nada passa.
 */
export function verifySignature(rawBody: string, header: string | null): boolean {
  const secret = process.env.META_APP_SECRET;
  if (!secret) {
    console.error("[meta] META_APP_SECRET ausente — webhook recusado");
    return false;
  }
  if (!header || !header.startsWith("sha256=")) return false;
  const recebido = Buffer.from(header.slice("sha256=".length), "hex");
  const esperado = createHmac("sha256", secret).update(rawBody, "utf8").digest();
  return recebido.length === esperado.length && timingSafeEqual(recebido, esperado);
}

/**
 * Handshake de assinatura do webhook: a Meta faz GET com `hub.mode=subscribe`,
 * `hub.verify_token` e `hub.challenge`, e espera o challenge de volta.
 * Devolve o challenge quando o token confere; `null` caso contrário.
 */
export function verifyChallenge(params: URLSearchParams): string | null {
  const esperado = process.env.META_WEBHOOK_VERIFY_TOKEN;
  if (!esperado) return null;
  if (params.get("hub.mode") !== "subscribe") return null;
  const token = params.get("hub.verify_token") ?? "";
  const a = Buffer.from(token);
  const b = Buffer.from(esperado);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  return params.get("hub.challenge");
}

/**
 * Celular BR que chega sem o 9º dígito (`55` + DDD + 8 dígitos começando em
 * 6–9) ganha o 9. O `wa_id` da Meta preserva o formato antigo para contas
 * antigas, e o ImobPro guarda telefone de corretor COM o 9: sem isto, a mesma
 * pessoa não é reconhecida e abre uma conversa paralela. Fixo (2–5) não muda.
 */
export function canonicalizarWaId(waId: string): string {
  const d = waId.replace(/\D/g, "");
  if (d.length === 12 && d.startsWith("55") && /[6-9]/.test(d[4])) {
    return `${d.slice(0, 4)}9${d.slice(4)}`;
  }
  return d;
}

export interface MetaWebhookEvents {
  /** `metadata.phone_number_id` dos changes ACEITOS (os do nosso número). */
  phoneNumberIds: string[];
  /** Changes de `messages` de OUTRO número do mesmo app — descartados. */
  outrosNumeros: number;
  messages: InboundMessage[];
  statuses: StatusCallback[];
  /** Falhas de envio vindas em `statuses[].errors`, por wamid. */
  failures: Array<{ messageId: string; code: number | null; title: string | null }>;
  /**
   * Mudança de status de um template (`message_template_status_update`) — a
   * Meta aprovou, rejeitou ou pausou. É evento do WABA, não do número: não
   * passa pelo filtro de `somenteNumero` porque o payload não traz
   * `phone_number_id` nenhum aqui.
   */
  templateStatusUpdates: Array<{
    name: string;
    lang: string;
    status: string;
    metaId: string | null;
    reason: string | null;
  }>;
}

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

/**
 * Lê o webhook de `messages` da Cloud API. Tudo que não é mensagem de pessoa
 * nem status é ignorado aqui — o mesmo POST pode trazer outros campos
 * assinados no app (templates, qualidade), tratados à parte.
 *
 * `somenteWaba` (opcional, `META_WABA_ID`): o mesmo APP da Meta pode estar
 * inscrito em outra WABA (achado do code review — o comentário de
 * `outrosNumeros` já registra o caso análogo de outro NÚMERO no mesmo app).
 * Sem o filtro, um template de nome igual aprovado numa WABA alheia
 * marcaria `wa_template` como aprovado aqui. Ausente = sem filtro (estado
 * anterior); configure `META_WABA_ID` em produção para fechar a brecha.
 */
export function parseWebhook(
  payload: unknown,
  somenteNumero: string,
  somenteWaba?: string
): MetaWebhookEvents {
  const out: MetaWebhookEvents = {
    phoneNumberIds: [],
    outrosNumeros: 0,
    messages: [],
    statuses: [],
    failures: [],
    templateStatusUpdates: [],
  };
  if (!isRec(payload) || payload.object !== "whatsapp_business_account") return out;
  const entries = Array.isArray(payload.entry) ? payload.entry : [];

  for (const entry of entries) {
    if (!isRec(entry) || !Array.isArray(entry.changes)) continue;
    for (const change of entry.changes) {
      if (!isRec(change) || !isRec(change.value)) continue;

      if (change.field === "message_template_status_update") {
        if (somenteWaba && str(entry.id) !== somenteWaba) continue;
        const v = change.value;
        const name = str(v.message_template_name);
        const lang = str(v.message_template_language);
        const event = str(v.event);
        if (name && lang && event) {
          out.templateStatusUpdates.push({
            name,
            lang,
            // `REINSTATED` (documentado em developers.facebook.com, 2026-09)
            // é o evento de um template PAUSADO por qualidade que voltou a
            // poder ser usado — equivale a `APPROVED` pro dispatch, que só
            // conhece dois estados (aprovado ou não). Os demais (ARCHIVED,
            // UNARCHIVED, FLAGGED, IN_APPEAL, LIMIT_EXCEEDED, LOCKED,
            // PENDING_DELETION…) ficam como vieram: fail-closed, representam.
            status: event.toUpperCase() === "REINSTATED" ? "APPROVED" : event.toUpperCase(),
            metaId: v.message_template_id != null ? String(v.message_template_id) : null,
            reason: str(v.reason),
          });
        }
        continue;
      }
      if (change.field !== "messages") continue;
      const value = change.value;

      /**
       * O filtro é POR CHANGE, não por payload: se o mesmo app servir outro
       * número (o do Newton, p.ex.) e a Meta juntar os dois num POST, as
       * mensagens do nosso não podem ir embora junto com as do outro.
       */
      const pnid = isRec(value.metadata) ? str(value.metadata.phone_number_id) : null;
      if (!pnid || pnid !== somenteNumero) {
        out.outrosNumeros += 1;
        continue;
      }
      if (!out.phoneNumberIds.includes(pnid)) out.phoneNumberIds.push(pnid);

      const nomes = new Map<string, string>();
      for (const c of Array.isArray(value.contacts) ? value.contacts : []) {
        if (!isRec(c)) continue;
        const wa = str(c.wa_id);
        const nome = isRec(c.profile) ? str(c.profile.name) : null;
        if (wa && nome) nomes.set(wa, nome);
      }

      for (const m of Array.isArray(value.messages) ? value.messages : []) {
        const msg = lerMensagem(m, nomes);
        if (msg) out.messages.push(msg);
      }

      for (const s of Array.isArray(value.statuses) ? value.statuses : []) {
        if (!isRec(s)) continue;
        const id = str(s.id);
        const status = str(s.status);
        if (!id || !status) continue;
        const ts = Number(s.timestamp);
        const p = isRec(s.pricing) ? s.pricing : null;
        out.statuses.push({
          status,
          messageIds: [id],
          phone: str(s.recipient_id),
          momment: Number.isFinite(ts) && ts > 0 ? ts * 1000 : null,
          // Custo: `billable` + categoria em que a mensagem foi cobrada.
          ...(p
            ? {
                pricing: {
                  billable: typeof p.billable === "boolean" ? p.billable : null,
                  // Mesma grafia do pricing_analytics (`_` em vez de `-`).
                  category: str(p.category)?.toLowerCase().replace(/-/g, "_") ?? null,
                  type: str(p.type)?.toLowerCase() ?? null,
                },
              }
            : {}),
        });
        if (status === "failed") {
          const e = Array.isArray(s.errors) && isRec(s.errors[0]) ? s.errors[0] : null;
          out.failures.push({
            messageId: id,
            code: e && typeof e.code === "number" ? e.code : null,
            title: e ? str(e.title) : null,
          });
        }
      }
    }
  }
  return out;
}

function lerMensagem(m: unknown, nomes: Map<string, string>): InboundMessage | null {
  if (!isRec(m)) return null;
  const messageId = str(m.id);
  const from = str(m.from);
  const type = str(m.type);
  if (!messageId || !from || !type) return null;
  // Grupo (Cloud API Groups) e reação/sticker não viram turn — mesma regra da Z-API.
  if (m.group_id || type === "reaction" || type === "sticker") return null;

  let kind: InboundKind = "unknown";
  let text: string | null = null;
  let mediaUrl: string | null = null;
  let mimeType: string | null = null;
  let buttonPayload: string | null = null;
  let flowResponse: Record<string, unknown> | undefined;

  const media = (k: string): Rec | null => (isRec(m[k]) ? (m[k] as Rec) : null);

  if (type === "text" && isRec(m.text)) {
    kind = "text";
    text = typeof m.text.body === "string" ? m.text.body : "";
  } else if (type === "image" && media("image")) {
    const i = media("image")!;
    kind = "image";
    mediaUrl = str(i.id) ? `${META_MEDIA_PREFIX}${i.id}` : null;
    mimeType = str(i.mime_type);
    text = str(i.caption);
  } else if (type === "audio" && media("audio")) {
    const a = media("audio")!;
    kind = "audio";
    mediaUrl = str(a.id) ? `${META_MEDIA_PREFIX}${a.id}` : null;
    mimeType = str(a.mime_type);
  } else if (type === "document" && media("document")) {
    const d = media("document")!;
    kind = "document";
    mediaUrl = str(d.id) ? `${META_MEDIA_PREFIX}${d.id}` : null;
    mimeType = str(d.mime_type);
    text = str(d.caption) ?? str(d.filename);
  } else if (type === "button" && isRec(m.button)) {
    // Toque num botão de resposta rápida de template: é uma resposta de texto
    // — e o PAYLOAD diz a qual mensagem ela responde (`lib/aceite.ts`).
    kind = "text";
    text = str(m.button.text) ?? "";
    buttonPayload = str(m.button.payload);
  } else if (type === "interactive" && isRec(m.interactive)) {
    const r = isRec(m.interactive.button_reply)
      ? m.interactive.button_reply
      : isRec(m.interactive.list_reply)
        ? m.interactive.list_reply
        : null;
    if (r) {
      kind = "text";
      const id = str(r.id);
      if (id?.startsWith(PREFIXO_OPCAO) && id.length > PREFIXO_OPCAO.length) {
        // Opção que o próprio Max ofereceu (`lib/interativo.ts`): o toque vale
        // o texto que a pessoa digitaria e o SIM continua passando pela
        // pendência. O payload `op:` fica só para o `runQueued` recusar toque em
        // mensagem antiga (`context.id` ≠ última resposta); `atv:`/`ok:` não o
        // reconhecem.
        text = id.slice(PREFIXO_OPCAO.length);
        buttonPayload = id;
      } else {
        text = str(r.title) ?? "";
        buttonPayload = id;
      }
    } else if (isRec(m.interactive.nfm_reply)) {
      // Resposta de WhatsApp Flow: os campos vêm num JSON em string. Sem campo
      // útil, fica `unknown` — o grafo responde frase fixa, sem modelo.
      const flow = lerFlowResponse(m.interactive.nfm_reply.response_json);
      if (flow) {
        kind = "text";
        text = flow.texto;
        flowResponse = flow.campos;
        // O token do Flow do Max (`fv2:<passo>:<nonce>`) amarra a resposta ao envio: o condutor
        // confere. Só os nossos: o de qualquer outro Flow não vira payload (como antes).
        if (flow.token?.startsWith("fv2:")) buttonPayload = `flow:${flow.token}`.slice(0, 200);
      }
    }
    // Outro tipo interativo (sem reply nem nfm): `unknown`, mesmo destino.
  }

  const ts = Number(m.timestamp);
  const ctx = isRec(m.context) ? str(m.context.id) : null;

  return {
    messageId,
    fromPhone: canonicalizarWaId(from),
    groupId: null,
    kind,
    text,
    mediaUrl,
    mimeType,
    timestampMs: Number.isFinite(ts) && ts > 0 ? ts * 1000 : null,
    senderName: nomes.get(from) ?? null,
    replyToMessageId: ctx,
    buttonPayload,
    ...(flowResponse ? { flowResponse } : {}),
  };
}

/**
 * `interactive.nfm_reply.response_json` → campos preenchidos + texto legível.
 * O `flow_token` é do transporte, não da pessoa: sai do texto e dos campos (volta à parte, em
 * `token`, para o `buttonPayload` dos Flows do Max). `null` quando não sobra
 * campo com valor (JSON inválido, não-objeto, vazio ou só o token).
 */
function lerFlowResponse(raw: unknown): { campos: Record<string, unknown>; texto: string; token: string | null } | null {
  if (typeof raw !== "string") return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRec(parsed)) return null;
  const campos: Record<string, unknown> = {};
  const linhas: string[] = [];
  const token = typeof parsed.flow_token === "string" ? parsed.flow_token : null;
  for (const [k, v] of Object.entries(parsed)) {
    if (k === "flow_token") continue;
    const legivel = valorLegivel(v);
    if (legivel === "") continue;
    campos[k] = v;
    linhas.push(`${k}: ${legivel}`);
  }
  // Mesmo teto do texto digitado: Flow nosso, mas o texto vai ao modelo.
  return linhas.length > 0 ? { campos, texto: linhas.join("\n").slice(0, MAX_TEXT_CHARS), token } : null;
}

function valorLegivel(v: unknown): string {
  if (v == null) return "";
  if (typeof v === "string") return v.trim();
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (Array.isArray(v)) return v.map(valorLegivel).filter(Boolean).join(", ");
  return JSON.stringify(v);
}
