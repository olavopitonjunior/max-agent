import { withPrivacyFence } from "./runtime/privacy";
import { currentExecution, bounded, assertExternalAllowed } from "./runtime/context";
import { semCredencial } from "./redigir";

/**
 * fetch com prazo — o único jeito de chamar upstream neste serviço.
 *
 * Sem timeout, um upstream pendurado consome o orçamento INTEIRO da function
 * (10–60s) e produz o pior modo de falha: a linha da fila fica em
 * `processing` até virar órfã e a pessoa espera 10+ minutos por uma resposta
 * que um erro rápido teria destravado em segundos. Nenhum `fetch` cru fora
 * daqui.
 *
 * Os orçamentos são por classe de upstream, não por chamada — mudou de
 * provedor, muda aqui:
 */

/** Graph API da Meta: API de mensageria, responde em ms; 10s já é generosidade. */
export const META_TIMEOUT_MS = 10_000;

/**
 * Anexo de documento (`sendDocument`): o download do CM e o upload do arquivo para a Meta, cada um com este teto.
 * Passa dos 10 s das mensagens (o arquivo pode ter dezenas de MB), mas o turno roda em function de 60 s e o
 * texto da resposta já saiu: estouro é fallback para o link, nunca resposta perdida.
 */
export const META_DOCUMENT_TIMEOUT_MS = 15_000;

/** Bridge do Newton: repassa para a Z-API dentro do próprio POST; 15s cobre o salto extra. */
export const NEWTON_BRIDGE_TIMEOUT_MS = 15_000;

/**
 * Bridge do Newton, ANEXO de documento: o bridge baixa o arquivo do CM (até 20 s) e o entrega à Z-API (até 30 s)
 * dentro do mesmo POST, e a função dele tem 60 s. 45 s cobre um download lento + envio normal sem passar do
 * limite do bridge; estourar é fallback para o link, nunca resposta perdida. Os anexos saem em série e a função do
 * motor tem 60 s: o pior caso de UM anexo já consome a maior parte do turno.
 */
export const NEWTON_BRIDGE_DOCUMENT_TIMEOUT_MS = 45_000;

/** Download da mídia que o corretor mandou ao Newton (storage da Z-API, até 3 MB). */
export const NEWTON_MEDIA_TIMEOUT_MS = 15_000;

/** ImobPro: consultas de identidade/RAG/escrita. A transcrição é a exceção —
 * sobe até 3 MB em base64 E espera o Gemini transcrever um áudio que pode ter
 * minutos; 20s cortava exatamente as mídias que MAX_MEDIA_BYTES aceita
 * (achado do code review), então ela usa a classe do LLM. */
export const IMOBPRO_TIMEOUT_MS = 8_000;
/** Documento Google + ClickSign + notificação: medido em 25s em produção.
 * O cron de 60s pode iniciar um turno até os 20s; 30s deixa margem para
 * checkpoint/resposta. Estouro continua incerto, com a mesma chave, sem retry.
 */
export const IMOBPRO_PROPOSAL_SEND_TIMEOUT_MS = 30_000;
export const IMOBPRO_TRANSCRIBE_TIMEOUT_MS = 45_000;
/**
 * `document.read`: o OCR de um PDF de 3 MB passa dos 8 s do teto comum (a rota do servidor tem
 * `maxDuration` 300). 45 s cabe no teto de 60 s do turno e na janela de claim; estouro é "ainda
 * processando" (o servidor segue, cobra e guarda a resposta pela `messageId`), nunca "tente de novo".
 */
export const IMOBPRO_DOCUMENT_READ_TIMEOUT_MS = 45_000;
/**
 * `document.send` (envio de documento, max.md §19.5.1): o servidor monta o PDF/ZIP dentro da própria chamada;
 * o teto comum de 8 s cortava o que ele ia concluir. Estouro vira `falha_na_consulta` ("não consegui agora"),
 * nunca "sem documento".
 * 30 s e não mais: as rotas do motor têm `maxDuration` 60 (a function inteira) e o turno pode começar tarde
 * (cron/drenagem), então um teto acima disso seria cortado pela plataforma antes de a resposta ser escrita e o
 * usuário ficaria sem nenhuma mensagem. Com 30 s sobra tempo para o anexo/link e o commit.
 */
export const IMOBPRO_DOCUMENT_SEND_TIMEOUT_MS = 30_000;
/**
 * Correção de texto (PR-E, max.md §18.13.14): `suggest` lê o Google Doc e chama o modelo de redação;
 * `apply` escreve no Doc. Passam dos 8 s comuns. Estouro é INCERTO (o servidor segue e guarda a
 * resposta pela chave): o fluxo diz "não consegui confirmar", nunca repete com chave nova.
 */
export const IMOBPRO_TEXT_EDIT_TIMEOUT_MS = 30_000;

/**
 * Estúdio pelo WhatsApp (PR-C): as propostas e o ajuste de IA levam uns segundos de modelo no servidor; a arte final
 * (`marketing.draft_render`, cobra cota) gera e hospeda as imagens. O teto comum de 8 s cortaria justo a chamada que
 * o servidor termina e cobra (e o corretor veria falha onde a arte existe). `apply` só reaplica a proposta e refaz a prévia.
 */
export const IMOBPRO_ESTUDIO_IA_TIMEOUT_MS = 20_000;
export const IMOBPRO_ESTUDIO_APPLY_TIMEOUT_MS = 15_000;
export const IMOBPRO_ESTUDIO_RENDER_TIMEOUT_MS = 30_000;
/** `credit.request` (M3): o servidor espera a Upestate até 20 s e responde 202 depois; +10 s de rede. */
export const IMOBPRO_CREDIT_REQUEST_TIMEOUT_MS = 30_000;
/**
 * `captacao.send` (P9): o servidor corre 20 s contra o envio e responde 202 se
 * não terminou; +10 s de rede. Env `IMOBPRO_CAPTACAO_SEND_TIMEOUT_MS`, lida a
 * cada chamada (testes e deploys mudam o valor sem recarregar o módulo); valor
 * inválido cai no padrão. Estouro continua INCERTO, com a mesma chave, sem retry.
 */
export const IMOBPRO_CAPTACAO_SEND_TIMEOUT_DEFAULT_MS = 30_000;
export function captacaoSendTimeoutMs(): number {
  const n = Number(process.env.IMOBPRO_CAPTACAO_SEND_TIMEOUT_MS);
  return Number.isFinite(n) && n >= 1_000 ? Math.floor(n) : IMOBPRO_CAPTACAO_SEND_TIMEOUT_DEFAULT_MS;
}

/**
 * Alerta de canal: o receptor manda o E-MAIL antes de responder, e um SMTP em
 * cold start (boot da function + `import("nodemailer")` + TLS + AUTH + envio,
 * mais uma conexão Prisma quando o destinatário vem do banco) passa dos 8s com
 * facilidade.
 *
 * O estrago de errar isto para baixo é específico e feio: o e-mail SAI, nós
 * desistimos por timeout, o claim é desfeito e o cron manda tudo de novo um
 * minuto depois — alerta duplicado em série, justamente durante o incidente.
 * O alerta é raro (só na transição), então esperar não custa nada; o cron tem
 * `maxDuration = 60`, e 25s deixa folga para o despacho da fila depois.
 */
export const IMOBPRO_ALERT_TIMEOUT_MS = 25_000;

/** LLM: a resposta longa de um modelo lento. O `answer` usa o teto cheio;
 * compactação e extração de memória são curtas e não merecem esperar tanto. */
export const LLM_TIMEOUT_MS = 45_000;
export const LLM_SHORT_TIMEOUT_MS = 20_000;

/**
 * A base do ImobPro, num lugar só — estava duplicada entre `cm.ts` e
 * `identity.ts`, e divergir as duas apontaria identidade e escrita para
 * ambientes diferentes sem nenhum erro visível.
 */
export const imobproBase = (): string =>
  process.env.CONTRACTMAKER_API_URL ?? "https://imobpro.ia.br";

/**
 * `AbortSignal.timeout` lança `TimeoutError` (DOMException); a mensagem crua
 * ("The operation was aborted due to timeout") não diz QUEM estourou. O
 * wrapper traduz para um erro que carrega a URL e o prazo — é o que vai parar
 * em `last_error` e no log.
 */
export async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<Response> {
  assertExternalAllowed();
  try {
    // `no-store` por padrão: no Next 14, GET de rota só-GET (os crons) vai
    // para o Data Cache da Vercel e fica lá entre deploys — um template
    // consultado antes de existir na Meta ficou "ausente" por dias (05/10).
    // Nada deste serviço quer resposta de API em cache.
    const send = () => fetch(url, { cache: "no-store", ...init, signal: AbortSignal.timeout(timeoutMs) });
    const context = currentExecution()?.context;
    return await bounded(() => context?.personDigest ? withPrivacyFence(context, () => send()) : send());
  } catch (err) {
    if (err instanceof Error && err.name === "TimeoutError") {
      // Sem credencial: a mensagem vai para `last_error` e para o painel, e a
      // Z-API levava o token no caminho (achado de 05/10).
      const { host, pathname } = new URL(url);
      throw new Error(`timeout de ${timeoutMs}ms em ${host}${semCredencial(pathname)}`);
    }
    throw err;
  }
}
