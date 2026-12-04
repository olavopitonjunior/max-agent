import { currentExecution } from "../runtime/context";
/**
 * A porta única do Max para o WhatsApp.
 *
 * Até 2026-09-22 o canal era a Z-API; dez módulos importavam `@/lib/zapi`
 * direto. Com a migração para a Cloud API da Meta (concluída em 28/09, Z-API
 * cancelada em 10/09), o provedor é só a Meta — mas a camada fica: o outbox, a
 * fila de inbound, o grafo e as rotas de admin continuam chamando ESTAS
 * funções, e não `@/lib/meta` direto, porque um teste que mocka `./index`
 * continua valendo se um segundo provedor voltar a existir um dia.
 *
 * O que continua específico de provedor — e por isso NÃO passa por aqui — são
 * as rotas de webhook: cada provedor tem a sua, com a própria autenticação e o
 * próprio parser, e todas desembocam nos tipos de `./types`.
 */

import { deployProfile } from "../deploy-profile";
import { META_TIMEOUT_MS } from "../http";
import { log } from "../log";
import { paraFormatoWhatsapp } from "../whatsapp-formato";
import { assertWhatsAppPilotRecipient, whatsappPilotAllows, whatsappPilotConfigured } from "../whatsapp-pilot";
import { logAdapter } from "./adapters/log";
import { metaAdapter } from "./adapters/meta";
import { NEWTON_SYNTHETIC_PREFIX, newtonBridgeAdapter } from "./adapters/newton-bridge";
import { janelaDeAnexoAbertaPorInstante } from "./documento";
import { MetaHttpError, classificarMeta, falhaDaMensagemMeta } from "./erro";
import type {
  BotaoEnviado,
  ConnectionState,
  DocumentoFallback,
  DownloadMediaFn,
  Interativo,
  InterativoFlow,
  OpcoesDeDownload,
  ProviderName,
  SendResult,
  TransportAdapter,
  TransportCapabilities,
} from "./types";

export type {
  BotaoEnviado,
  ConnectionState,
  DocumentoFallback,
  InboundKind,
  InboundMessage,
  Interativo,
  InterativoFlow,
  MidiaBaixada,
  MidiaGrandeDemais,
  OpcaoInterativa,
  OpcoesDeDownload,
  ProviderName,
  SendResult,
  StatusCallback,
  TransportAdapter,
  TransportCapabilities,
} from "./types";

/** Para não repetir o `console.warn` em TODA chamada de um processo que nunca corrige a env. */
let avisouProvedorInvalido = false;

/**
 * O adapter valendo. Vem do perfil de deploy (`AGENT_DEPLOY_PROFILE`; ausente
 * é o Max, na Meta). `AGENT_TRANSPORT=log` desvia para o transporte sem rede
 * de staging e da homologação, e é recusado em produção. Qualquer outro valor
 * lança: cair na Meta por engano mandaria mensagem pelo número errado.
 */
export function adapter(): TransportAdapter {
  const desvio = (process.env.AGENT_TRANSPORT ?? "").trim().toLowerCase();
  if (desvio === "log") {
    if (!logPermitido()) throw new Error("transport_log_em_producao");
    return logAdapter;
  }
  if (desvio !== "") throw new Error(`transport_invalido: ${desvio}`);

  const nome = deployProfile().transport;
  if (nome === "meta") {
    avisarProvedorMeta();
    return metaAdapter;
  }
  if (nome === "newton-bridge") return newtonBridgeAdapter;
  if (nome === "log") return logAdapter;
  throw new Error(`transport_nao_implementado: ${nome}`);
}

/**
 * O transporte sem rede marca a linha como `sent` sem entregar nada: em
 * produção isso é perda silenciosa. Por isso a lista é de onde PODE, e não de
 * onde não pode. Preview da Vercel roda com `NODE_ENV=production`, e por isso
 * vale pelo `VERCEL_ENV`. Fora da Vercel (sem `VERCEL_ENV`), só vale num
 * processo que não é de produção.
 */
function logPermitido(): boolean {
  const vercel = (process.env.VERCEL_ENV ?? "").trim();
  if (vercel === "preview" || vercel === "development") return true;
  if (vercel !== "") return false;
  return process.env.NODE_ENV !== "production";
}

/**
 * `WHATSAPP_PROVIDER` ausente ou com qualquer valor que não seja `"meta"` NÃO
 * lança — a Z-API foi desligada em 10/09 e não há para onde cair. Lançar aqui
 * derrubaria outbox, inbound e admin por uma env desatualizada ou ausente;
 * um `console.warn` (uma vez por processo) é o suficiente para alguém notar e
 * corrigir a env sem silenciar o Max inteiro.
 */
function avisarProvedorMeta(): void {
  const v = (process.env.WHATSAPP_PROVIDER ?? "").trim().toLowerCase();
  if (v !== "meta" && !avisouProvedorInvalido) {
    avisouProvedorInvalido = true;
    console.warn(
      `[transport] WHATSAPP_PROVIDER="${v}" — só "meta" existe desde a migração; seguindo com meta`
    );
  }
}

/** Qual provedor está valendo. */
export function provider(): ProviderName {
  return adapter().name;
}

/** O que o provedor valendo sabe fazer (janela de 24h, template, mídia...). */
export function capabilities(): TransportCapabilities {
  return adapter().capabilities;
}

/** Quanto o texto pode levar neste provedor (Meta 10 s, bridge do Newton 15 s); é o que o anexo reserva para o link. */
export function tetoDoTextoMs(): number {
  try {
    return adapter().textTimeoutMs ?? META_TIMEOUT_MS;
  } catch {
    return META_TIMEOUT_MS;
  }
}

/**
 * Texto livre. Com `interativo`, e onde o provedor sabe (`capabilities.interactive`),
 * vai como botões/lista; `body` é o texto numerado equivalente, que vai no
 * lugar quando o provedor não tem botão (Newton, log), quando
 * `MAX_INTERACTIVE=off`, ou quando a Meta RECUSA a forma (400: nada foi
 * entregue, então mandar o texto não duplica). Timeout e 5xx não caem para o
 * texto: podem ter sido aceitos, e a retentativa da fila decide.
 */
export async function sendText(params: {
  to: string;
  body: string;
  quoteMessageId?: string;
  interativo?: Interativo | InterativoFlow | null;
  /** Teto de rede MENOR que o do provedor (nunca maior): o link de fallback do anexo usa o que resta do turno. */
  timeoutMs?: number;
}): Promise<SendResult> {
  if (process.env.MAX_OUTBOUND_KILL === "true") throw new Error("outbound_disabled");
  if (currentExecution() && currentExecution()!.context.mode !== "live") throw new Error("playground_transport_denied");
  assertWhatsAppPilotRecipient(params.to);
  // Ponto único de saída de texto (Max e Newton): negrito de markdown vira o do WhatsApp.
  const { interativo: bruto, ...cru } = params;
  const texto = { ...cru, body: paraFormatoWhatsapp(cru.body) };
  const interativo = bruto
    ? bruto.tipo === "flow"
      ? { ...bruto, ...(bruto.corpo ? { corpo: paraFormatoWhatsapp(bruto.corpo) } : {}) }
      : { ...bruto, corpo: paraFormatoWhatsapp(bruto.corpo) }
    : bruto;
  const a = adapter();
  // Flow é da Cloud API da Meta: nenhum outro provedor (Newton/Z-API, log) o recebe, mesmo que alguém peça.
  const formaPermitida = !interativo || interativo.tipo !== "flow" || a.name === "meta";
  if (interativo && formaPermitida && a.sendInteractive && interativoDisponivel()) {
    try {
      return await a.sendInteractive({ to: texto.to, interativo, quoteMessageId: texto.quoteMessageId });
    } catch (err) {
      // Só a FORMA recusada (parâmetro inválido) cai no texto. Conta, número,
      // vazão e restrição também vêm como 400, mas o texto bateria no mesmo
      // muro — relança para a fila classificar, como faria com o texto.
      if (!(err instanceof MetaHttpError) || err.status !== 400 || classificarMeta(err.code) || falhaDaMensagemMeta(err)) throw err;
      log.warn("transport.interativo_recusado", { tipo: interativo.tipo, code: err.code });
    }
  }
  return a.sendText(texto);
}

function interativoLigado(): boolean {
  return (process.env.MAX_INTERACTIVE ?? "").trim().toLowerCase() !== "off";
}

/**
 * Botões/lista de fato disponíveis agora: o provedor sabe (`capabilities.interactive`)
 * E o kill switch `MAX_INTERACTIVE` não está em `off`. Fonte única para quem
 * envia (`sendText`) e para quem monta o texto (`renderMessage`: sem botão, o
 * texto precisa trazer o bloco numerado).
 */
export function interativoDisponivel(): boolean {
  return adapter().capabilities.interactive && interativoLigado();
}

/**
 * Envio por template aprovado. `dispatchDue` só chama isto com a janela de
 * 24h fechada e o template confirmado `APPROVED` em `wa_template`.
 */
export async function sendTemplate(params: {
  to: string;
  name: string;
  lang: string;
  bodyParams: string[];
  botoes: BotaoEnviado[];
  imagemCabecalho?: string;
}): Promise<SendResult> {
  if (process.env.MAX_OUTBOUND_KILL === "true") throw new Error("outbound_disabled");
  if (currentExecution() && currentExecution()!.context.mode !== "live") throw new Error("playground_transport_denied");
  assertWhatsAppPilotRecipient(params.to);
  const a = adapter();
  if (!a.capabilities.templates || !a.sendTemplate) throw new Error("transport_sem_template");
  return a.sendTemplate(params);
}

/**
 * Reação com emoji à mensagem que a pessoa mandou (o toque de botão, por
 * exemplo). Cortesia de UX: nunca lança, `false` = não foi (provedor sem
 * `reactions`, kill switch, playground, id sintético ou recusa da Meta).
 */
export async function sendReaction(params: { to: string; messageId: string; emoji: string }): Promise<boolean> {
  try {
    if (process.env.MAX_OUTBOUND_KILL === "true") return false;
    if (currentExecution() && currentExecution()!.context.mode !== "live") return false;
    if (!whatsappPilotAllows(params.to)) return false;
    if (!params.messageId || SINTETICOS.some((p) => params.messageId.startsWith(p))) return false;
    const a = adapter();
    if (!a.capabilities.reactions || !a.sendReaction) return false;
    await a.sendReaction(params);
    return true;
  } catch (err) {
    log.warn("transport.reacao_falhou", { motivo: err instanceof Error ? err.name : "erro" });
    return false;
  }
}

/**
 * Anexa um arquivo (o link assinado do CM em `url`) à conversa. `{ fallback: "link" }` = NADA foi anexado e quem
 * chama manda o link em texto; é o desfecho de: kill switch, playground, provedor sem `documents`, janela de
 * 24 h fechada, URL recusada ou arquivo grande demais (decididos em `adapter.prepareDocument`), e erro da Meta
 * (4xx, 5xx, rede). O cinto é o do `sendText`: o destinatário que o piloto não libera LANÇA aqui como lá, e o
 * `MAX_OUTBOUND_KILL`/playground nunca chegam à rede. Todos esses portões valem ANTES de qualquer I/O.
 *
 * Dois passos: PREPARAR (validar a URL, baixar, subir à Meta; nada é entregue) e ENVIAR (a mensagem `document`).
 * O cinto de transporte do chamador (`comCinto`: privacidade, controle da conversa, trava da linha) envolve SÓ o
 * envio, porque ele segura uma conexão do pool e travas durante todo o tempo; o download e o upload, que levam
 * segundos, ficam fora. Falha ao preparar devolve o fallback sem tocar no cinto. Recusa do cinto
 * (`execution_revoked`, `control_conflict`, `TransportAcceptedCommitError`) PROPAGA: não é fallback.
 * `comCinto` ausente = envia direto (sem cinto).
 *
 * Janela: ver `JANELA_DE_ANEXO_MS`. Com `inboundAtMs` finito (o instante da mensagem recebida que a linha da
 * fila guarda), vale ele; ausente ou inválido (NaN), `conversation_window` (23 h; sem registro = fechada).
 */
export async function sendDocument(
  params: {
    to: string;
    url: string;
    filename: string;
    mime: string;
    caption?: string;
    quoteMessageId?: string;
    /** Instante da mensagem da PESSOA que originou esta resposta (ms). Não vai ao provedor. */
    inboundAtMs?: number | null;
    /** Instante (epoch ms) em que o anexo deve ter acabado (orçamento do turno); limita o teto de cada passo de rede. */
    prazoFinalMs?: number;
  },
  comCinto?: (enviar: () => Promise<SendResult | DocumentoFallback>) => Promise<SendResult | DocumentoFallback>
): Promise<SendResult | DocumentoFallback> {
  const fallback: DocumentoFallback = { fallback: "link" };
  if (process.env.MAX_OUTBOUND_KILL === "true") return fallback;
  if (currentExecution() && currentExecution()!.context.mode !== "live") return fallback;
  assertWhatsAppPilotRecipient(params.to);
  const { inboundAtMs, ...envio } = params;
  let a: TransportAdapter;
  try {
    a = adapter();
  } catch {
    return fallback;
  }
  if (!a.capabilities.documents || !a.prepareDocument || !a.sendPreparedDocument) return fallback;
  if (a.capabilities.window24h) {
    const aberta =
      typeof inboundAtMs === "number" && Number.isFinite(inboundAtMs)
        ? janelaDeAnexoAbertaPorInstante(inboundAtMs)
        : await import("../janela24h").then((m) => m.janelaDeAnexoAberta(envio.to)).catch(() => false);
    if (!aberta) return fallback;
  }
  const falhou = (err: unknown): DocumentoFallback => {
    // Só o tipo e o status: a mensagem do erro pode carregar o corpo da Meta ou o caminho do link.
    log.warn("transport.documento_falhou", {
      motivo: err instanceof Error ? err.name : "erro",
      ...(err instanceof MetaHttpError ? { status: err.status, code: err.code } : {}),
    });
    return fallback;
  };
  let preparado;
  try {
    preparado = await a.prepareDocument(envio);
  } catch (err) {
    return falhou(err);
  }
  if ("fallback" in preparado) return preparado;
  const enviar = async (): Promise<SendResult | DocumentoFallback> => {
    try {
      return await a.sendPreparedDocument!(preparado);
    } catch (err) {
      // Dentro do cinto: o erro da Meta vira o RESULTADO (o cinto confirma sem lançar); só o cinto lança por si.
      return falhou(err);
    }
  };
  return comCinto ? comCinto(enviar) : enviar();
}

export async function connectionStatus(): Promise<ConnectionState> {
  return adapter().connectionStatus();
}

export const downloadMedia: DownloadMediaFn = ((ref: string, opts?: OpcoesDeDownload) =>
  // Só repassa `opts` quando existe: o adaptador e os mocks veem a chamada de um argumento de sempre.
  opts ? adapter().downloadMedia(ref, opts) : adapter().downloadMedia(ref)) as DownloadMediaFn;

/** Prefixos de id que o código fabrica (não existem na Meta): Newton, playground e handoff. */
const SINTETICOS = [NEWTON_SYNTHETIC_PREFIX, "playground-", "human-"];

/**
 * Mark-as-read + "digitando…" para a mensagem que acabou de chegar. Só onde o
 * provedor sabe fazer (`capabilities.typing`) e só com id real: o do Newton é
 * sintético (`newton:` e afins) e a Meta devolveria erro. `MAX_TYPING_INDICATOR=off`
 * desliga (padrão ligado). Nunca lança nem espera quem chama: `false` = não
 * foi, por qualquer motivo.
 */
export async function markReadTyping(messageId: string): Promise<boolean> {
  try {
    // This API has no recipient to verify; suppress ID-only events in a pilot.
    if (whatsappPilotConfigured()) return false;
    if ((process.env.MAX_TYPING_INDICATOR ?? "").trim().toLowerCase() === "off") return false;
    if (!messageId || SINTETICOS.some((p) => messageId.startsWith(p))) return false;
    const a = adapter();
    if (!a.capabilities.typing || !a.markReadTyping) return false;
    return await a.markReadTyping(messageId);
  } catch (err) {
    log.warn("transport.typing_falhou", { motivo: err instanceof Error ? err.name : "erro" });
    return false;
  }
}
