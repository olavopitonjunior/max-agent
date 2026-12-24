/**
 * O vocabulário do Max para falar com o WhatsApp, sem nome de provedor.
 *
 * Nasceu dentro do antigo cliente da Z-API, quando ela era o único canal.
 * Saiu dali em 2026-09-22 com a migração para a Cloud API oficial da Meta
 * (concluída em 28/09; Z-API cancelada em 10/09): o grafo, a fila de inbound,
 * o outbox e a reconciliação de entrega consomem ESTES tipos, e o provedor
 * traduz o próprio webhook para eles. Nada aqui pode ter campo que só um
 * provedor entende.
 */

import type { Inoperancia } from "./erro";

export type InboundKind = "text" | "image" | "audio" | "document" | "unknown";

export interface InboundMessage {
  messageId: string;
  /** Quem falou, E.164 sem "+". Em grupo é o participante, não o grupo. */
  fromPhone: string;
  /** Preenchido só em grupo — o JID do grupo. */
  groupId: string | null;
  kind: InboundKind;
  text: string | null;
  /**
   * Referência OPACA à mídia, no formato `meta:<media-id>`: quem a interpreta
   * é o `downloadMedia` do provedor que a produziu.
   */
  mediaUrl: string | null;
  mimeType: string | null;
  /** Instante da mensagem no provedor, em ms. */
  timestampMs: number | null;
  senderName: string | null;
  /** Id da mensagem citada, quando é resposta a outra mensagem. */
  replyToMessageId: string | null;
  /**
   * Payload do botão de resposta rápida tocado (`ok:<id>`, `duvida:<id>`),
   * quando a mensagem é um toque em botão de template. Opcional: ausente
   * quando não é toque em botão, e o texto visível continua em `text`.
   */
  buttonPayload?: string | null;
  /**
   * Campos de uma resposta de WhatsApp Flow (`nfm_reply`), sem o `flow_token`.
   * O `text` já traz a versão legível ("campo: valor" por linha); este é o objeto bruto.
   * Opcional e NÃO persistido na fila (guardaria CPF em jsonb): quem consome a resposta do
   * Flow (revisão v2, `lib/meta-flow.ts::flowDoTexto`) relê o `text`, sempre validado.
   */
  flowResponse?: Record<string, unknown>;
}

/**
 * Uma opção tocável. O `id` é `op:<o texto que a pessoa digitaria>`: o toque
 * volta como esse texto, e o grafo trata igual a digitar (ver `lib/meta.ts`).
 */
export interface OpcaoInterativa {
  id: string;
  titulo: string;
  descricao?: string;
}

/**
 * Mensagem com botões de resposta (até 3) ou lista (até 10 linhas), dentro da
 * janela de 24h. É só a forma: o texto numerado equivalente vai junto como
 * fallback, e o toque nunca é escrita (o SIM continua obrigatório).
 */
export type Interativo =
  | {
      tipo: "botoes";
      corpo: string;
      opcoes: OpcaoInterativa[];
      /** Cabeçalho de imagem POR LINK (a Meta baixa depois de aceitar; usado pelos avisos). */
      imagemUrl?: string;
      /** Cabeçalho de imagem já SUBIDO em `/media` (estúdio): vale mais que `imagemUrl` e não falha depois do aceite. */
      imagemId?: string;
    }
  | { tipo: "lista"; corpo: string; botao: string; opcoes: OpcaoInterativa[] };

/**
 * WhatsApp Flow (só Meta, `lib/meta-flow.ts`): `screen` + `data` pré-preenchidos, de um Flow
 * publicado na WABA (`flowId`, env `MAX_FLOW_ID_*`). `corpo` é o texto da mensagem (a ficha
 * numerada); quando a Meta recusa a forma, o texto equivalente vai no lugar. Nunca vai ao Newton.
 * Tipo à parte de `Interativo` de propósito: botões/lista são derivados do texto e todo consumidor
 * deles lê `opcoes`; o Flow só entra por quem o monta de propósito.
 */
export interface InterativoFlow {
  tipo: "flow";
  flowId: string;
  screen: string;
  data: Record<string, unknown>;
  corpo?: string;
  cta?: string;
  /** Obrigatório: amarra a resposta ao envio (`fv2:<passo>:<nonce>`, `lib/meta-flow.ts`). Não é PII. */
  flowToken: string;
}

/** Botão preenchido na hora do envio, na ordem em que o template os declara. */
export type BotaoEnviado =
  | { tipo: "url"; param: string }
  | { tipo: "quick_reply"; payload: string };

/**
 * Status de uma mensagem ENVIADA, como o provedor mandou. A tradução para o
 * nosso vocabulário (`sent`/`delivered`/`read`) é da reconciliação de entrega.
 */
export interface StatusCallback {
  /** Como o provedor mandar, sem normalizar (`sent`/`delivered`/`read` na Meta). */
  status: string;
  /** Ids das mensagens a que o status se refere. */
  messageIds: string[];
  phone: string | null;
  momment: number | null;
  /**
   * Cobrança da mensagem, como a Meta informa no status (`pricing`). Ausente
   * quando o status não traz o bloco.
   */
  pricing?: {
    billable: boolean | null;
    category: string | null;
    type: string | null;
  } | null;
}

export interface ConnectionState {
  connected: boolean;
  session?: string;
  raw: unknown;
  /**
   * Presente quando `connected` é `false` por INOPERÂNCIA (assinatura,
   * credencial ou número, ver `transport/erro.ts`), e não por queda de sessão.
   * Ausente na queda de sessão comum.
   */
  inoperante?: Inoperancia;
}

/** O que o envio devolve, já sem o formato do provedor. */
export interface SendResult {
  /** Id que os callbacks de status vão citar. `null` se o provedor não deu. */
  messageId: string | null;
}

/**
 * Documento pronto para a mensagem; nada foi entregue ainda. Dois formatos, um por família de provedor:
 *  - Meta: o motor já baixou e subiu o arquivo; vale `mediaId`.
 *  - newton-bridge: o motor NÃO baixa; vale `url` (link assinado do CM, já validado) + `mime`, e o bridge baixa.
 *    A `url` é credencial: nunca vai a log, erro ou banco.
 */
export interface DocumentoPreparado {
  to: string;
  /** Meta: id da mídia já subida. */
  mediaId?: string;
  /** newton-bridge: link assinado já validado por `urlDeDocumentoPermitida`. */
  url?: string;
  /** newton-bridge: tipo declarado (pdf ou zip). */
  mime?: string;
  /** Instante (epoch ms) até o qual o envio deve terminar (orçamento do turno); cada passo de rede se limita a ele. */
  prazoFinalMs?: number;
  filename: string;
  caption?: string;
  quoteMessageId?: string;
}

/** O anexo não saiu e NADA foi entregue por ele: quem chama manda o link assinado em texto. */
/** Imagem já subida à Meta (`/media`), pronta para a mensagem `type: "image"` por id. */
export interface ImagemPreparada {
  to: string;
  mediaId: string;
  legenda?: string;
  quoteMessageId?: string;
  /** Instante (epoch ms) até o qual o envio deve terminar (orçamento do turno). */
  prazoFinalMs?: number;
}

export interface DocumentoFallback {
  fallback: "link";
}

export type ProviderName = "meta" | "newton-bridge" | "log";

/**
 * O que o provedor sabe fazer. A outbox decide por aqui, e não pelo nome:
 * janela de 24h e template são regras da Meta; um provedor sem elas manda
 * texto livre sempre.
 */
export interface TransportCapabilities {
  templates: boolean;
  window24h: boolean;
  media: boolean;
  groups: boolean;
  status: boolean;
  /** Mark-as-read + "digitando…" ao receber (Meta). */
  typing: boolean;
  /** Botões de resposta e lista na conversa (Meta). Sem isso, texto numerado. */
  interactive: boolean;
  /** Reação com emoji a uma mensagem recebida (Meta). Sem isso, `sendReaction` devolve `false`. */
  reactions: boolean;
  /**
   * Anexar um ARQUIVO à conversa (`enviar_documento`, PR4). Só a Meta (upload em `/media` + mensagem `document`).
   * Sem isto, `sendDocument` devolve `{ fallback: "link" }` e o envio sai como link no texto.
   */
  documents: boolean;
}

export interface TransportAdapter {
  name: ProviderName;
  capabilities: TransportCapabilities;
  /**
   * Teto de rede do texto deste provedor (ms). O anexo de documento reserva este tempo (mais folga) para o link de
   * fallback, e `sendText` aceita `timeoutMs` MENOR para caber no que resta do turno (nunca maior). Ausente = 10 s.
   */
  textTimeoutMs?: number;
  sendText(params: { to: string; body: string; quoteMessageId?: string; timeoutMs?: number }): Promise<SendResult>;
  /** Ausente quando `capabilities.templates` é `false`. */
  sendTemplate?(params: {
    to: string;
    name: string;
    lang: string;
    bodyParams: string[];
    botoes: BotaoEnviado[];
    /** Link https da imagem do cabeçalho (templates com `cabecalho: imagem`). */
    imagemCabecalho?: string;
  }): Promise<SendResult>;
  /** Ausente quando `capabilities.interactive` é `false`. */
  sendInteractive?(params: { to: string; interativo: Interativo | InterativoFlow; quoteMessageId?: string }): Promise<SendResult>;
  /**
   * Imagem AVULSA (`type: "image"`, mídia já subida + legenda), mensagem livre como o texto, em dois passos como o
   * documento. A PRESENÇA dos dois métodos é a capacidade "imagem" (não há flag em `capabilities`: ela é comparada campo
   * a campo por testes e consumidores). Ausente = quem precisa mandar imagem usa o documento (se `documents`) ou só texto
   * com o link do estúdio.
   *
   * 1º passo: baixa o link do CM e sobe à Meta (`/media`), conferindo tipo (jpeg/png) e tamanho (5 MB). `{ fallback }` =
   * não deu para preparar (URL recusada, tipo, tamanho, sem tempo). Lança quando a Meta recusa o upload.
   * 2º passo: entrega a mensagem. Roda DENTRO do cinto de transporte. Lança em erro do provedor.
   */
  prepareImage?(params: {
    to: string;
    url: string;
    legenda?: string;
    quoteMessageId?: string;
    prazoFinalMs?: number;
  }): Promise<ImagemPreparada | DocumentoFallback>;
  sendPreparedImage?(prepared: ImagemPreparada): Promise<SendResult>;
  /** Ausente quando `capabilities.reactions` é `false`. Lança em erro do provedor. */
  sendReaction?(params: { to: string; messageId: string; emoji: string }): Promise<SendResult>;
  /**
   * 1º passo do anexo: valida a URL (já assinada pelo CM), baixa o arquivo (sem redirect, com teto de bytes) e o
   * sobe ao provedor. NÃO entrega nada à pessoa, então roda FORA do cinto de transporte. Ausente quando
   * `capabilities.documents` é `false`. `{ fallback: "link" }` = não vai anexar (URL recusada, grande demais);
   * lança em erro do provedor (quem chama, `transport/index.ts::sendDocument`, converte em fallback).
   */
  prepareDocument?(params: {
    to: string;
    url: string;
    filename: string;
    mime: string;
    caption?: string;
    quoteMessageId?: string;
    /** Instante (epoch ms) em que o anexo deve ter acabado; cada passo de rede usa o menor entre o seu teto e o que resta. */
    prazoFinalMs?: number;
  }): Promise<DocumentoPreparado | DocumentoFallback>;
  /** 2º passo: entrega o documento preparado. É o único que roda DENTRO do cinto. Ausente junto com `prepareDocument`. */
  sendPreparedDocument?(prepared: DocumentoPreparado): Promise<SendResult>;
  /**
   * Marca a mensagem recebida como lida e mostra "digitando…". Ausente quando
   * `capabilities.typing` é `false`. Nunca lança; `false` = não foi.
   */
  markReadTyping?(messageId: string): Promise<boolean>;
  connectionStatus(): Promise<ConnectionState>;
  downloadMedia: DownloadMediaFn;
}

/** O que `downloadMedia` devolve quando a mídia chegou. */
export interface MidiaBaixada {
  data: Buffer;
  contentType: string | null;
}

/** A mídia passou do teto (3 MB): só aparece quando o chamador pediu `distinguirTamanho`. */
export interface MidiaGrandeDemais {
  erro: "tamanho";
}

export interface OpcoesDeDownload {
  /**
   * `true` = a recusa POR TAMANHO volta como `{ erro: "tamanho" }` em vez de `null` (o grafo
   * responde "grande demais", não "tente de novo"). Sem ele, tudo que não chegou é `null`.
   * Os demais tropeços (404, host, tipo, vazio) são `null` nos dois modos.
   */
  distinguirTamanho?: boolean;
}

export interface DownloadMediaFn {
  (ref: string): Promise<MidiaBaixada | null>;
  (ref: string, opts: OpcoesDeDownload): Promise<MidiaBaixada | MidiaGrandeDemais | null>;
}
