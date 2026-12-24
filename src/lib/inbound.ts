import { captureDispatchFence, DispatchFenceSchema, withCapturedPrivacy, withDeliveryFence, withTransportFence, TransportAcceptedCommitError, type DispatchFence } from "./runtime/delivery-fence";
import { randomUUID } from "node:crypto";
import { query } from "./db";
import { sendText, sendDocument, sendImage, prepararImagemDeCabecalho, capacidadesDeSaida, tetoDoTextoMs, connectionStatus, markReadTyping, type InboundMessage, type InterativoFlow } from "./transport";
import { MARCADOR_LINK_ENVIADO, nomeNaConversa, type AnexoDeSaida } from "@/graph/documentos";
import { derivarInterativo, PREFIXO_OPCAO } from "./interativo";
import { corpoComAviso, planejarSaidas, type Passo, type SaidaDoTurno } from "./transport/saidas";
import { descartarFlowDoTurno, espiarFlowDoTurno } from "./meta-flow";
import { falhaDaMensagemMeta, inoperanciaDoErro } from "./transport/erro";
import { observeConnection } from "./connection";
import { abrirJanela } from "./janela24h";
import { log } from "./log";
import { PASSO_MINIMO_MS, prazoDoPassoDoAnexoMs, prazoFinalDosAnexosMs, restanteAteOPrazoMs, tetoDoLinkMs } from "./orcamento-turno";
import { redigir, CAMPOS_DA_AUDITORIA, redigirCredito } from "./pii";
import { runTurn, type TurnResult } from "@/graph/graph";
import { MARCADOR_DOCUMENTO_LIDO } from "@/graph/formularios/midia";
import { remetenteConhecido } from "./identity";

/**
 * Fila de ENTRADA — o espelho do outbox, do outro lado da conversa.
 *
 * O webhook agora só ACEITA: grava a mensagem e responde 200 na hora. Quem roda
 * o turn é o processador, disparado em background pelo próprio request (caminho
 * rápido) e varrido pelo cron (a rede de segurança).
 *
 * Antes, `runTurn` rodava inline. Com o grafo chamando modelo, um turn mais
 * lento que o timeout do webhook fazia a Z-API reentregar; a reentrega batia no
 * dedupe, que já tinha consumido o `messageId`; e a pessoa ficava sem resposta e
 * sem rastro. Duplicata é chata, silêncio é invisível — por isso a fila.
 */

/** Tentativas antes de desistir. Igual ao outbox, pelo mesmo motivo. */
const MAX_ATTEMPTS = 3;

/**
 * Quanto tempo uma linha pode ficar em `processing` antes de ser considerada
 * órfã. Folga larga sobre o `maxDuration` da function, pra nunca competir com
 * uma execução ainda viva.
 */
const PROCESSING_ORPHAN_MINUTES = 10;

export interface InboundRow extends Record<string, unknown> {
  id: string;
  message_id: string;
  from_phone: string;
  group_id: string | null;
  kind: string;
  text: string | null;
  media_url: string | null;
  mime_type: string | null;
  sender_name: string | null;
  reply_to_message_id: string | null;
  timestamp_ms: string | number | null;
  button_payload: string | null;
  attempts: number;
  reply_text: string | null;
  dispatch_fence?: DispatchFence | null;
  control_org_id?: string | null;
  control_version?: number | null;
  /** Turno da ficha de crédito: `reply_text` está redigido (migration 021). */
  sensivel?: boolean;
  /** O envio COMEÇOU numa tentativa (ver migration 007). */
  last_send_started_at: string | Date | null;
}

export type EnqueueInboundResult =
  | { status: "queued"; id: string }
  | { status: "duplicate"; id: string | null };

/**
 * Aceita a mensagem. `ON CONFLICT DO NOTHING` + `RETURNING`: a linha só volta
 * quando FOI inserida agora, então conflito é exatamente a reentrega da Z-API.
 *
 * Este INSERT é o dedupe — não existe mais um `inbound_seen` paralelo dizendo a
 * mesma coisa por outro caminho.
 */
export async function enqueueInbound(
  msg: InboundMessage
): Promise<EnqueueInboundResult> {
  const id = randomUUID();
  const dispatchFence=await captureDispatchFence(msg.fromPhone);
  const inserted = await withCapturedPrivacy(dispatchFence,async(client)=>{
    const result=await client.query<{id:string}>(
    `INSERT INTO inbound_queue
       (id, message_id, from_phone, group_id, kind, text, media_url, mime_type,
        sender_name, reply_to_message_id, timestamp_ms, button_payload,dispatch_fence)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
     ON CONFLICT (message_id) DO NOTHING
     RETURNING id`,
    [
      id,
      msg.messageId,
      msg.fromPhone,
      msg.groupId,
      msg.kind,
      msg.text,
      msg.mediaUrl,
      msg.mimeType,
      msg.senderName,
      msg.replyToMessageId,
      msg.timestampMs,
      msg.buttonPayload ?? null,
      JSON.stringify(dispatchFence),
    ]
  );
    if(result.rows.length)await abrirJanela(msg,client);
    return result;
  });
  const rows=inserted.rows;

  if (rows.length === 0) {
    const existing = await query<{ id: string }>(
      `SELECT id FROM inbound_queue WHERE message_id = $1`,
      [msg.messageId]
    );
    return { status: "duplicate", id: existing[0]?.id ?? null };
  }
  return { status: "queued", id };
}

const CLAIM_COLUMNS = `id, message_id, from_phone, group_id, kind, text,
  media_url, mime_type, sender_name, reply_to_message_id, timestamp_ms,
  button_payload, attempts, reply_text, sensivel, last_send_started_at, control_org_id, control_version, dispatch_fence`;

/**
 * Dá pra responder agora?
 *
 * Mesma armadilha do outbox, e o mesmo motivo pra checar ANTES do claim: numa
 * instância desemparelhada o `send-text` responde 200 com um `messageId` que
 * não chega a ninguém, e a linha viraria `done` com `reply_message_id` — o
 * registro afirmando que a pessoa foi respondida quando não foi.
 *
 * Antes do claim porque reivindicar incrementa `attempts`: uma queda de vinte
 * minutos queimaria as três tentativas e marcaria como `failed` mensagens que
 * só precisavam esperar o canal voltar.
 *
 * Aqui a checagem economiza mais que no outbox — sem ela o grafo rodaria e o
 * modelo seria PAGO para produzir uma resposta que morre no envio.
 *
 * Falha ABERTA: não conseguir perguntar não é estar desconectado.
 */
async function podeResponder(): Promise<boolean> {
  try {
    const status = await connectionStatus();
    if (!status.connected) {
      // Inoperante (assinatura/credencial) e desemparelhada param a fila do
      // mesmo jeito; o que muda é o texto, porque o conselho é outro.
      console.error(
        (status.inoperante
          ? `[inbound] INSTÂNCIA INOPERANTE (${status.inoperante.motivo}) — `
          : `[inbound] INSTÂNCIA DESEMPARELHADA — `) +
          `nada processado, a fila espera. Estado: ` +
          (status.inoperante ? status.inoperante.detalhe : JSON.stringify(status.raw))
      );
      return false;
    }
    return true;
  } catch (err) {
    console.warn(
      "[inbound] não deu pra checar a instância:",
      err instanceof Error ? err.message : String(err)
    );
    return true;
  }
}

/**
 * "Já tem outro turn rodando para este telefone agora?"
 *
 * Fragmento reusado pelos dois claims. Órfão (parado além da janela) NÃO conta:
 * ele já é elegível para reprocessamento, e deixá-lo bloquear travaria a
 * conversa até alguém intervir.
 *
 * ── Por que isto existe ──────────────────────────────────────────────────
 * Duas mensagens em segundos abrem duas invocações de function. Cada uma
 * reivindica a SUA linha — o compare-and-swap abaixo só impede que a mesma linha
 * seja pega duas vezes, não que duas linhas do mesmo telefone rodem juntas. E as
 * duas fazem `invoke` no MESMO `thread_id`, com o mesmo checkpointer.
 *
 * Antes da Fase 3 o prejuízo era histórico perdido (uma escrita de checkpoint
 * sobrescrevendo a outra). Com escrita de verdade no grafo, passa a ser criar
 * dois formulários: a pessoa manda "cria um form" e emenda "sim" antes de o
 * primeiro turn terminar, e os dois turns leem `pendingAction` do mesmo
 * checkpoint pré-confirmação.
 *
 * A serialização mora na FILA, e não num lock novo, porque a fila já é a única
 * verdade sobre o que entrou — um lock à parte seria a segunda verdade que a
 * `inbound_seen` ensinou a não criar.
 */
/**
 * Prefiltro — **não** é a garantia de serialização.
 *
 * A garantia é o índice único parcial da migration 006
 * (`inbound_queue_um_processing_por_telefone`). Esta subquery é uma leitura sem
 * lock: sob READ COMMITTED ela não enxerga escrita não-commitada de outra
 * transação, então duas invocações concorrentes reivindicando linhas DIFERENTES
 * do mesmo telefone passariam as duas. Era assim que estava, e era check-then-act.
 *
 * Ela fica porque evita a maioria das colisões antes de chegarem ao índice —
 * violação de unicidade é mais cara que um `NOT EXISTS` que já filtrou.
 *
 * Sem exceção para órfão, de propósito: uma linha parada em `processing` pode
 * ter um processo vivo do outro lado, e "provavelmente morreu" não é base para
 * rodar um segundo turn no mesmo thread. O órfão volta a rodar porque o
 * candidato mais antigo do telefone é ele mesmo — reivindicá-lo de novo não
 * muda o `status` e não toca no índice.
 */
function semOutroTurnDoMesmoTelefone(alias: string): string {
  return `NOT EXISTS (
    SELECT 1 FROM inbound_queue outro
     WHERE outro.from_phone = ${alias}.from_phone
       AND outro.id <> ${alias}.id
       AND outro.status = 'processing'
  )`;
}

/** Violação de unique no Postgres. */
const UNIQUE_VIOLATION = "23505";

function ehColisaoDeTelefone(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    (err as { code?: string }).code === UNIQUE_VIOLATION
  );
}

/** Linha que pode ser reivindicada: nunca processada, ou claim órfão. */
function reivindicavel(alias: string, orphan: string): string {
  return `(${alias}.status = 'pending'
           OR (${alias}.status = 'processing'
               AND ${alias}.last_attempt_at < now() - (${orphan} || ' minutes')::interval))`;
}

/**
 * Reivindica UMA linha específica — o caminho rápido, logo depois do webhook.
 *
 * O `status` entra no `WHERE`, então isto é compare-and-swap: se o cron já
 * pegou esta linha, o update não casa e devolve vazio. Não é otimização, é o
 * que impede os dois caminhos de responderem a mesma mensagem.
 */
async function claimById(id: string): Promise<InboundRow | null> {
  try {
    const rows = await query<InboundRow>(
      `UPDATE inbound_queue
          SET status = 'processing', attempts = attempts + 1, last_attempt_at = now()
        WHERE id = $1
          AND ${reivindicavel("inbound_queue", "$2")}
          AND ${semOutroTurnDoMesmoTelefone("inbound_queue")}
        RETURNING ${CLAIM_COLUMNS}`,
      [id, String(PROCESSING_ORPHAN_MINUTES)]
    );
    return rows[0] ?? null;
  } catch (err) {
    // O índice da 006 recusou: outra invocação ganhou a corrida e já está
    // rodando um turn deste telefone. Não é erro — é a serialização
    // funcionando. A linha continua `pending` e o cron a pega depois.
    if (ehColisaoDeTelefone(err)) return null;
    throw err;
  }
}

/**
 * Reivindica um lote — o cron.
 *
 * Mesma correção da migration 002 do outbox: o claim MUDA O ESTADO. `FOR UPDATE
 * SKIP LOCKED` sozinho só vale dentro do statement, e entre o claim e o turn a
 * linha voltaria a ser elegível pra execução seguinte.
 *
 * `processing` vencido entra no conjunto porque claim órfão precisa voltar —
 * morrer entre o claim e a resposta é justamente o silêncio a evitar.
 */
/**
 * Reivindica um lote — o cron. Escolhe candidatos e reivindica UM DE CADA VEZ.
 *
 * Um único UPDATE em lote seria mais curto e está errado aqui: com o índice da
 * 006, uma linha em colisão aborta o STATEMENT inteiro, e um telefone
 * conflitante derrubaria a varredura toda. Reivindicando linha a linha, a
 * colisão isola quem colidiu e o resto do lote segue.
 */
async function selectCandidates(limit: number): Promise<Array<{ id: string }>> {
  return query<{ id: string }>(
    `SELECT elegiveis.id FROM (
       -- Uma linha por TELEFONE, a mais antiga de cada um. Dois turns da mesma
       -- pessoa em paralelo escreveriam no mesmo thread do checkpointer; e a
       -- segunda mensagem dela quase sempre depende da resposta da primeira,
       -- então processar fora de ordem também responderia errado.
       SELECT DISTINCT ON (fila.from_phone) fila.id, fila.created_at
         FROM inbound_queue fila
        WHERE ${reivindicavel("fila", "$2")}
          AND ${semOutroTurnDoMesmoTelefone("fila")}
        ORDER BY fila.from_phone, fila.created_at
     ) elegiveis
     -- O DISTINCT ON ordena por telefone; reordenar por chegada devolve a
     -- justiça que o LIMIT precisa. Sem isto, com mais telefones que o limite,
     -- quem tem número "maior" nunca seria atendido.
     ORDER BY elegiveis.created_at
     LIMIT $1`,
    [limit, String(PROCESSING_ORPHAN_MINUTES)]
  );
}

function toInboundMessage(row: InboundRow): InboundMessage {
  return {
    messageId: row.message_id,
    fromPhone: row.from_phone,
    groupId: row.group_id,
    kind: row.kind as InboundMessage["kind"],
    text: row.text,
    mediaUrl: row.media_url,
    mimeType: row.mime_type,
    timestampMs: row.timestamp_ms == null ? null : Number(row.timestamp_ms),
    senderName: row.sender_name,
    replyToMessageId: row.reply_to_message_id,
    buttonPayload: row.button_payload ?? null,
  };
}

export type SettleStatus = "done" | "failed" | "retry";

/**
 * Roda o turn de uma linha já reivindicada e liquida o estado.
 *
 * A ordem importa: `reply_text` é gravado ASSIM QUE o grafo responde, antes de
 * tentar enviar. Se o envio falhar, a retentativa encontra o texto pronto e só
 * reenvia — não re-invoca o grafo, que já gravou o turn no checkpoint e faria a
 * fala da pessoa aparecer duas vezes na thread.
 */
export const TEXTO_BOTAO_ANTIGO =
  "Esse botão é de uma mensagem anterior. Use os botões da última mensagem ou digite a resposta.";

/**
 * Toque em opção (`op:`) de mensagem que NÃO é a última resposta do Max.
 *
 * A Meta deixa botões antigos tocáveis para sempre. Digitar SIM é um ato no
 * contexto atual; tocar o SIM de uma pergunta de ontem confirmaria a pendência
 * de HOJE, que a pessoa pode nem ter lido. Por isso o toque só vale quando
 * `context.id` é a resposta mais recente enviada a esse telefone. Sem
 * `context.id`, fail-closed.
 */
async function toqueEmMensagemAntiga(row: InboundRow): Promise<boolean> {
  if (!row.button_payload?.startsWith(PREFIXO_OPCAO)) return false;
  const [ultima] = await query<{ reply_message_id: string }>(
    `SELECT reply_message_id FROM inbound_queue
      WHERE from_phone = $1 AND id <> $2 AND reply_message_id IS NOT NULL
      ORDER BY created_at DESC LIMIT 1`,
    [row.from_phone, row.id]
  );
  return !row.reply_to_message_id || row.reply_to_message_id !== ultima?.reply_message_id;
}

export const TEXTO_REENVIO_SENSIVEL =
  "Tive um problema para enviar sua resposta. Mande *RESUMO* para ver a ficha de novo.";

/** Turno que leu um documento: não há "ficha" a pedir de volta; reenviar o documento ou digitar resolve. */
export const TEXTO_REENVIO_DOCUMENTO =
  "Tive um problema para enviar a resposta sobre o documento. Mande o documento de novo ou digite os dados.";

/** A frase fixa do reenvio de uma linha sensível: a de documento quando o `reply_text` é o marcador dele. */
export function textoDeReenvioSensivel(replyGravado: string | null): string {
  return replyGravado === MARCADOR_DOCUMENTO_LIDO ? TEXTO_REENVIO_DOCUMENTO : TEXTO_REENVIO_SENSIVEL;
}

/** O que a pessoa lê no lugar do marcador `[link enviado]` quando só o texto gravado é reenviado. */
const FRASE_LINK_NAO_REENVIADO = "(o link não é reenviado; peça o documento de novo)";

/**
 * O marcador e, se vier colada logo abaixo, a linha que fala da validade do link (`O link vale por 10 minutos.`
 * do download; `Válido até <data>.` das certidões): sem o link, a promessa de validade não pode ir à pessoa.
 */
const LINK_GRAVADO_E_VALIDADE = new RegExp(
  `${MARCADOR_LINK_ENVIADO.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:\\nO link vale por 10 minutos\\.|\\nVálido até [^\\n]*)?`,
  "g"
);

/** O ruído do fim de uma entrega de anexo: o desfecho só vai ao log, nunca ao banco nem à pessoa. */
type DesfechoDoAnexo = "anexado" | "link" | "parar";

/**
 * Anexa cada arquivo à conversa, na ordem, DEPOIS do texto da resposta (a linha já está `done`).
 *
 * Cada item é preparado FORA do cinto e só o envio roda no seu próprio cinto de transporte (`withTransportFence`:
 * privacidade, controle da conversa e trava da linha), igual ao `sendText`. Na Meta, preparar é download + upload
 * (segundos de I/O fora do cinto) e o cinto segura só o `POST /messages`. No bridge do Newton o motor não baixa
 * nada: preparar é só validar o link, e o cinto envolve o `POST /api/send` INTEIRO, que espera o bridge baixar e
 * entregar o arquivo. Por desenho, então, o cinto do bridge segura uma conexão do pool e as travas por até
 * `NEWTON_BRIDGE_DOCUMENT_TIMEOUT_MS` (45 s; menos se o orçamento do turno apertar). Qualquer `{ fallback: "link" }` ou exceção vira UM segundo texto curto com o link DAQUELE item. Nunca
 * marca a linha como falha e nunca lança: a pessoa já recebeu a resposta. O segundo texto não é gravado (o link é
 * credencial de 10 minutos) e `TransportAcceptedCommitError` conta como entregue (o provedor aceitou).
 *
 * O cinto recusa (`execution_revoked`/`control_conflict`) = privacidade apagada ou humano assumiu a conversa: para
 * tudo, sem mandar link nenhum.
 *
 * Orçamento de tempo (`orcamento-turno.ts`): os anexos saem em série dentro de uma function de 60 s. O prazo final
 * é `inicioDoTurnoMs + orçamento - margem do commit`; o passo do ANEXO acaba antes dele, com o teto do texto do
 * transporte + 2 s reservados ao link de fallback (que ganha prazo próprio, `timeoutMs`). Cada passo de rede usa o
 * menor entre o seu teto e o que resta, e sem tempo útil o anexo é PULADO e o link sai na hora. Cada item recebe o arquivo ou o seu link, nunca os dois por
 * escolha nossa e nunca nenhum dos dois. `inicioDoTurnoMs` vem de quem iniciou a function (`processInboundNow`,
 * `sweepInbound`); sem ele vale o início desta chamada.
 */
async function entregarAnexos(
  row: InboundRow,
  fence: DispatchFence,
  anexos: AnexoDeSaida[],
  inicioDoTurnoMs: number = Date.now()
): Promise<void> {
  const prazoFinalMs = prazoFinalDosAnexosMs(inicioDoTurnoMs);
  // O passo do ANEXO acaba antes do prazo final: o resto é reservado ao texto do link de fallback (teto do texto do
  // transporte + folga), senão um anexo lento deixaria a pessoa sem o arquivo E sem o link.
  const textoMs = tetoDoTextoMs();
  const prazoDoAnexoMs = prazoDoPassoDoAnexoMs(prazoFinalMs, textoMs);
  const cinto = <T>(fn: () => Promise<T>) =>
    withTransportFence({ table: "inbound_queue", id: row.id, phone: row.from_phone, fence }, fn);
  const parar = (err: unknown) =>
    err instanceof Error && ["execution_revoked", "control_conflict"].includes(err.message);
  for (const a of anexos) {
    let desfecho: DesfechoDoAnexo = "link";
    // O que o envio devolveu DENTRO do cinto: se o COMMIT falhar depois, `TransportAcceptedCommitError` só vale
    // como "anexado" quando o provedor aceitou de fato (não foi `{ fallback }`, que não entregou nada).
    let dentro: Awaited<ReturnType<typeof sendDocument>> | undefined;
    try {
      // Sem tempo útil no orçamento do turno: nem tenta anexar, o link deste item sai agora (e os seguintes idem).
      if (restanteAteOPrazoMs(prazoDoAnexoMs) < PASSO_MINIMO_MS) {
        log.warn("inbound.anexo_sem_tempo", { messageId: row.message_id, rowId: row.id });
        desfecho = "link";
      } else {
        // Meta: só o `POST /messages` roda no cinto. Bridge do Newton: o cinto envolve o POST ao bridge inteiro.
        const r = await sendDocument(
          {
            to: row.from_phone,
            url: a.url,
            filename: a.nome,
            mime: a.mime,
            ...(a.legenda ? { caption: a.legenda } : {}),
            quoteMessageId: row.message_id,
            inboundAtMs: row.timestamp_ms == null ? null : Number(row.timestamp_ms),
            prazoFinalMs: prazoDoAnexoMs,
          },
          (enviar) => cinto(async () => (dentro = await enviar()))
        );
        desfecho = "fallback" in r ? "link" : "anexado";
      }
    } catch (err) {
      if (err instanceof TransportAcceptedCommitError) desfecho = dentro && !("fallback" in dentro) ? "anexado" : "link";
      else if (parar(err)) desfecho = "parar";
      // Só o tipo do erro: a mensagem pode carregar o caminho do link.
      else log.warn("inbound.anexo_falhou", { messageId: row.message_id, rowId: row.id, motivo: err instanceof Error ? err.name : "erro" });
    }
    if (desfecho === "parar") return;
    if (desfecho === "anexado") continue;
    try {
      await cinto(() =>
        sendText({
          to: row.from_phone,
          body: `Não consegui anexar "${nomeNaConversa(a.nome)}". Aqui está o link:\n${a.url}\nO link vale por 10 minutos.`,
          quoteMessageId: row.message_id,
          // Prazo próprio: o menor entre o teto do texto e o que resta até o prazo final (piso de 1 s).
          timeoutMs: tetoDoLinkMs(textoMs, prazoFinalMs),
        })
      );
    } catch (err) {
      if (parar(err)) return;
      if (!(err instanceof TransportAcceptedCommitError)) {
        log.warn("inbound.anexo_link_falhou", { messageId: row.message_id, rowId: row.id, motivo: err instanceof Error ? err.name : "erro" });
      }
    }
  }
}

/**
 * Envia o plano de um turno com saídas ricas (estúdio pelo WhatsApp, PR-C): texto/interativo, imagem avulsa e documento,
 * na ordem. O marcador at-most-once já foi gravado por quem chama. Cada passo roda no seu cinto de transporte.
 *
 * Falha do PRIMEIRO passo LANÇA (quem chama limpa o marcador e a retentativa reenvia o `reply_text`, que é a forma texto
 * do turno). Falha de um passo POSTERIOR nunca lança: a pessoa já recebeu o começo, repetir tudo duplicaria; o passo é
 * registrado no log e o resto segue (uma imagem que falha não impede a legenda nem o link). `execution_revoked` e
 * `control_conflict` encerram o envio. Imagem que não sai (sem tempo no orçamento, fora da lista, provedor sem suporte)
 * vira o `falhaTexto` do passo, com o link do estúdio. Devolve o id da mensagem que carrega os botões (é a que o toque
 * em botão antigo compara) ou, sem botões, o da primeira.
 */
async function enviarPassos(row: InboundRow, fence: DispatchFence, passos: Passo[], inicioDoTurnoMs: number): Promise<string | null> {
  const prazoFinalMs = prazoFinalDosAnexosMs(inicioDoTurnoMs);
  const textoMs = tetoDoTextoMs();
  const prazoDoAnexoMs = prazoDoPassoDoAnexoMs(prazoFinalMs, textoMs);
  const cinto = <T>(fn: () => Promise<T>) =>
    withTransportFence({ table: "inbound_queue", id: row.id, phone: row.from_phone, fence }, fn);
  const parar = (err: unknown) => err instanceof Error && ["execution_revoked", "control_conflict"].includes(err.message);
  /** Texto de substituição de uma mídia que não saiu: uma vez por texto, com prazo próprio (o link tem reserva). */
  const avisarSemImagem = async (texto: string, quoteMessageId: string | undefined) => {
    if (avisosEnviados.has(texto)) return;
    avisosEnviados.add(texto);
    const r = await cinto(() =>
      sendText({ to: row.from_phone, body: texto, ...(quoteMessageId ? { quoteMessageId } : {}), timeoutMs: tetoDoLinkMs(textoMs, prazoFinalMs) })
    );
    if (!primeiroId) primeiroId = r.messageId;
  };
  let primeiroId: string | null = null;
  let interativoId: string | null = null;
  const inboundAtMs = row.timestamp_ms == null ? null : Number(row.timestamp_ms);
  // Textos de "não consegui anexar" já enviados: várias imagens da mesma arte que falham viram UM aviso só.
  const avisosEnviados = new Set<string>();
  for (let i = 0; i < passos.length; i++) {
    const passo = passos[i];
    const quoteMessageId = i === 0 ? row.message_id : undefined;
    try {
      let id: string | null = null;
      let entregue = true;
      if (passo.via === "texto") {
        let { corpo, interativo } = passo;
        if (interativo?.tipo === "botoes" && interativo.imagemUrl && passo.semImagem) {
          // Imagem do estúdio no cabeçalho: sobe à Meta ANTES (fora do cinto), para a falha aparecer aqui e não depois
          // do aceite. Sem imagem (download, tipo, tamanho, upload, sem tempo): sai SEM cabeçalho e com o link do
          // estúdio no corpo dos botões e no texto reserva.
          const cab =
            i > 0 && restanteAteOPrazoMs(prazoDoAnexoMs) < PASSO_MINIMO_MS
              ? ({ fallback: "link" } as const)
              : await prepararImagemDeCabecalho({ to: row.from_phone, url: interativo.imagemUrl, prazoFinalMs: prazoDoAnexoMs });
          const { imagemUrl: _url, ...semCabecalho } = interativo;
          void _url;
          if ("imagemId" in cab) interativo = { ...semCabecalho, imagemId: cab.imagemId };
          else {
            log.warn("inbound.cabecalho_sem_imagem", { messageId: row.message_id, rowId: row.id });
            interativo = { ...semCabecalho, corpo: corpoComAviso(interativo.corpo, passo.semImagem) };
            corpo = `${passo.corpo}\n${passo.semImagem}`;
          }
        }
        const r = await cinto(() =>
          sendText({
            to: row.from_phone,
            body: corpo,
            ...(quoteMessageId ? { quoteMessageId } : {}),
            ...(interativo ? { interativo } : {}),
            // Sem prazo para o texto inteiro, o link de fallback ainda sai (nunca silêncio depois de arte cobrada).
            ...(i > 0 ? { timeoutMs: tetoDoLinkMs(textoMs, prazoFinalMs) } : {}),
          })
        );
        id = r.messageId;
        if (interativo) interativoId = r.messageId;
      } else if (restanteAteOPrazoMs(prazoDoAnexoMs) < PASSO_MINIMO_MS && i > 0) {
        log.warn("inbound.saida_sem_tempo", { messageId: row.message_id, rowId: row.id });
        entregue = false;
      } else {
        // Imagem e documento: o provedor prepara FORA do cinto (download + upload) e só a entrega roda DENTRO dele.
        let dentro: Awaited<ReturnType<typeof sendDocument>> | undefined;
        try {
          const r =
            passo.via === "imagem"
              ? await sendImage(
                  {
                    to: row.from_phone,
                    url: passo.url,
                    ...(passo.legenda ? { legenda: passo.legenda } : {}),
                    ...(quoteMessageId ? { quoteMessageId } : {}),
                    inboundAtMs,
                    prazoFinalMs: prazoDoAnexoMs,
                  },
                  (enviar) => cinto(async () => (dentro = await enviar()))
                )
              : await sendDocument(
                  {
                    to: row.from_phone,
                    url: passo.url,
                    filename: passo.nome,
                    mime: passo.mime,
                    ...(passo.legenda ? { caption: passo.legenda } : {}),
                    ...(quoteMessageId ? { quoteMessageId } : {}),
                    inboundAtMs,
                    prazoFinalMs: prazoDoAnexoMs,
                  },
                  (enviar) => cinto(async () => (dentro = await enviar()))
                );
          if ("fallback" in r) entregue = false;
          else id = r.messageId;
        } catch (err) {
          // O provedor aceitou e só o commit falhou: entregue. Qualquer outra falha segue o caminho comum.
          if (err instanceof TransportAcceptedCommitError && dentro && !("fallback" in dentro)) id = dentro.messageId;
          else throw err;
        }
      }
      const falhaTexto = passo.via === "texto" ? undefined : passo.falhaTexto;
      if (i === 0 && !entregue && !falhaTexto) {
        // Nada saiu e não há texto de substituição: a linha ficaria muda. Deixa a retentativa reenviar o `reply_text`.
        throw new Error("saida_sem_entrega");
      }
      if (id && !primeiroId) primeiroId = id;
      if (!entregue && falhaTexto) await avisarSemImagem(falhaTexto, quoteMessageId);
    } catch (err) {
      if (i === 0) throw err;
      if (parar(err)) break;
      if (err instanceof TransportAcceptedCommitError) continue;
      log.warn("inbound.saida_falhou", { messageId: row.message_id, rowId: row.id, passo: i, via: passo.via, motivo: err instanceof Error ? err.name : "erro" });
      // A mídia falhou no meio (erro de rede, prazo, Meta recusou): o link do estúdio sai, nunca silêncio depois de arte cobrada.
      if (passo.via !== "texto" && passo.falhaTexto) {
        try {
          await avisarSemImagem(passo.falhaTexto, undefined);
        } catch (err2) {
          if (parar(err2)) break;
        }
      }
    }
  }
  return interativoId ?? primeiroId;
}

export async function runQueued(row: InboundRow, inicioDoTurnoMs: number = Date.now()): Promise<SettleStatus> {
  if (process.env.MAX_OUTBOUND_KILL === "true") {
    await query(`UPDATE inbound_queue SET status='pending',attempts=GREATEST(attempts-1,0),last_error='outbound_disabled: held without attempt' WHERE id=$1`,[row.id]);
    return "retry";
  }
  try {
    let reply = row.reply_text;
    let dispatchFence:DispatchFence;
    if(row.dispatch_fence)dispatchFence=DispatchFenceSchema.parse(row.dispatch_fence);
    else {dispatchFence=await captureDispatchFence(row.from_phone);if(dispatchFence.privacyEpoch>0)throw new Error("execution_revoked");}
    let control = row.control_org_id && row.control_version != null ? { orgId: row.control_org_id, controlVersion: row.control_version } : undefined;
    /**
     * Trabalho pós-resposta do turn — hoje, a extração de memória.
     *
     * Fica `undefined` na retentativa que só reenvia: o grafo não rodou de
     * novo, então não há turn novo do qual aprender. Extrair ali gravaria os
     * mesmos fatos uma segunda vez, com uma segunda chamada de modelo paga.
     */
    let afterReply: (() => Promise<void>) | undefined;
    // Arquivos a anexar depois do texto (`enviar_documento`). SÓ existem no turno que rodou o grafo: a retentativa
    // que reenvia `reply_text` não os tem (ver o aviso no ponto da retentativa, mais abaixo).
    let anexos: AnexoDeSaida[] = [];
    // Saídas ricas do turno (estúdio pelo WhatsApp). Também só existem no turno que rodou o grafo: a retentativa
    // reenvia o `reply_text`, que é a forma texto delas.
    let saidas: SaidaDoTurno[] = [];

    if (reply == null) {
      // "Lida + digitando…" ANTES do modelo (que leva segundos). Fire-and-forget:
      // não segura o turn, e `markReadTyping` nunca lança. Só na primeira
      // tentativa (`attempts` já foi incrementado pelo claim): retentativa não
      // repete, e a linha duplicada nem chega aqui (o INSERT a descarta).
      // Só para remetente já conhecido (consulta local, fail-closed): número
      // desconhecido não pode ver "lida" e ficar sem resposta.
      if (row.attempts <= 1 && await remetenteConhecido(row.from_phone)) void markReadTyping(row.message_id).catch(() => {});
      const turn: TurnResult = (await toqueEmMensagemAntiga(row))
        ? { reply: TEXTO_BOTAO_ANTIGO, dispatchFence, afterReply: async () => {} }
        : await runTurn(toInboundMessage(row),{dispatchFence});
      reply = turn.reply;
      control = turn.control;
      if(turn.dispatchFence){if(turn.dispatchFence.personDigest!==dispatchFence.personDigest||turn.dispatchFence.privacyEpoch!==dispatchFence.privacyEpoch)throw new Error("execution_revoked");dispatchFence=turn.dispatchFence;}
      else if(control)dispatchFence={...dispatchFence,orgId:control.orgId,controlVersion:control.controlVersion};
      afterReply = turn.afterReply;
      anexos = turn.anexos ?? [];
      saidas = turn.saidas ?? [];
      // Grava mesmo quando é null: "o grafo decidiu não responder" é resultado,
      // e sem persistir isso a retentativa rodaria o modelo de novo à toa.
      //
      // M1 (PII): só a cópia GRAVADA é redigida (CPF/CNPJ/e-mail — mesma
      // decisão do `turnlog.ts`). `reply`, em memória, segue intacto: é ele
      // que vai pro `sendText` daqui a pouco, e a pessoa precisa receber o
      // próprio CPF de volta quando pedir confirmação.
      // Turno da ficha de crédito: a fala (CPF, renda) sai da fila — o texto
      // foi gravado no INSERT, antes de se saber — e a resposta vai sem valores.
      await withDeliveryFence({table:'inbound_queue',id:row.id,phone:row.from_phone,fence:dispatchFence},async(client)=>{
        await client.query(`UPDATE inbound_queue SET text=CASE WHEN $3 THEN NULL ELSE text END,sensivel=$3,reply_text=$2,dispatch_fence=$4,control_org_id=$5,control_version=$6 WHERE id=$1`,[row.id,reply?(turn.replyGravado??(turn.sensivel?redigirCredito(reply):redigir(reply,CAMPOS_DA_AUDITORIA))):reply,!!turn.sensivel,JSON.stringify(dispatchFence),control?.orgId??null,control?.controlVersion??null]);
      });
    } else if (row.last_send_started_at != null) {
      /**
       * Resposta pronta E envio já iniciado: a tentativa anterior morreu ENTRE
       * o `sendText` e o UPDATE final (se o envio tivesse falhado, o marcador
       * teria sido limpo). Reenviar aqui era o bug: a pessoa recebia a mesma
       * resposta duas vezes. At-most-once — liquida sem reenviar; o raro caso
       * "começou e não saiu" vira nota na linha, e a reconciliação de entrega
       * (Fase 4) passa a confirmar o desfecho.
       */
      await query(
        `UPDATE inbound_queue
            SET status = 'done', settled_at = now(),
                last_error = 'envio anterior provavelmente concluído — não reenviado'
          WHERE id = $1`,
        [row.id]
      );
      return "done";
    }

    // Retentativa de turno de crédito: o `reply_text` gravado está redigido
    // ("⟨VALOR⟩") e não pode ir à pessoa. Vai a frase fixa.
    if (afterReply === undefined && row.sensivel && reply) reply = textoDeReenvioSensivel(row.reply_text ?? null);

    /**
     * LIMITAÇÃO CONHECIDA (envio de documento): a retentativa reenvia SÓ o `reply_text`. Os anexos e o link assinado
     * não são gravados (o link é credencial de 10 minutos e a cópia gravada traz `[link enviado]` no lugar), então
     * uma resposta que só foi reenviada chega sem o arquivo e sem o link; quem precisa pede o documento de novo. O
     * marcador cru nunca vai à pessoa: troca-se por uma frase neutra.
     */
    if (afterReply === undefined && reply?.includes(MARCADOR_LINK_ENVIADO)) {
      reply = reply.replace(LINK_GRAVADO_E_VALIDADE, FRASE_LINK_NAO_REENVIADO);
    }

    let replyMessageId: string | null = null;
    if (reply) {
      let res;
      try {
        if (process.env.MAX_OUTBOUND_KILL === "true") throw new Error("outbound_disabled");
        // Commit the at-most-once marker before calling the provider. A crash after
        // delivery must not roll it back and authorize a duplicate on replay.
        await withDeliveryFence({table:'inbound_queue',id:row.id,phone:row.from_phone,fence:dispatchFence},async(client)=>{
          await client.query(`UPDATE inbound_queue SET last_send_started_at=now() WHERE id=$1`,[row.id]);
        });
        if (saidas.length > 0) {
          // O plano depende do provedor valendo (Meta: botões com imagem; Newton: texto + documento; sem nada: texto).
          res = { messageId: await enviarPassos(row, dispatchFence, planejarSaidas(saidas, capacidadesDeSaida()), inicioDoTurnoMs) };
        } else
        res=await withTransportFence({table:'inbound_queue',id:row.id,phone:row.from_phone,fence:dispatchFence},()=>
          sendText({to:row.from_phone,body:reply!,quoteMessageId:row.message_id,...comInterativo(reply!,row.message_id)}));
        descartarFlowDoTurno(row.message_id);
      } catch (err) {
        if(err instanceof TransportAcceptedCommitError)throw err;
        /**
         * Envio FALHOU: limpa o marcador para que a retentativa reenvie de
         * verdade — sem isto ela concluiria "provavelmente enviado" e calaria
         * uma falha CONHECIDA (a janela do at-most-once é morrer entre o send
         * e o UPDATE final, nunca um erro de envio). Por isso a limpeza tem
         * retry e a falha dupla é log de erro, não warn engolido.
         */
        const limpar = () =>
          query(
            `UPDATE inbound_queue SET last_send_started_at = NULL WHERE id = $1`,
            [row.id]
          );
        await limpar().catch(async () => {
          await new Promise((r) => setTimeout(r, 500));
          await limpar().catch((e) =>
            console.error(
              `[inbound] MARCADOR NÃO LIMPO após envio falho (${row.id}) — ` +
                `a retentativa vai liquidar sem reenviar. Intervenção manual: ` +
                `SET last_send_started_at = NULL. Motivo: ` +
                (e instanceof Error ? e.message : String(e))
            )
          );
        });
        throw err;
      }
      replyMessageId = res.messageId;
    }

    await query(
      `UPDATE inbound_queue
          SET status = 'done', settled_at = now(),
              reply_message_id = $2, last_error = NULL
        WHERE id = $1`,
      [row.id, replyMessageId]
    );

    // Anexos DEPOIS de a linha liquidada: nada do que acontecer aqui reenvia o texto (a falha vira link em texto).
    if (anexos.length > 0) await entregarAnexos(row, dispatchFence, anexos, inicioDoTurnoMs);

    // Fecha o laço no log: quem buscar pelo messageId vê a conversa inteira,
    // do aceite no webhook até o id da resposta que saiu.
    log.info("inbound.respondido", {
      messageId: row.message_id,
      rowId: row.id,
      phone: row.from_phone,
      sentMessageId: replyMessageId,
      respondeu: Boolean(reply),
    });

    /**
     * Só agora. A pessoa já recebeu a resposta e a linha já está liquidada —
     * daqui pra frente nada do que acontecer pode atrasar a conversa nem
     * reabrir o que já fechou.
     *
     * `catch` próprio, e não dentro do `try` de cima: uma falha na memória não
     * pode reverter um turn que deu certo pra `pending` e fazer o cron reenviar
     * a MESMA resposta.
     */
    if (afterReply) {
      await afterReply().catch((err) =>
        console.warn(
          "[inbound] memória não gravada (turn já respondido):",
          err instanceof Error ? err.message : String(err)
        )
      );
    }

    return "done";
  } catch (err) {
    if(err instanceof TransportAcceptedCommitError){
      await query(`UPDATE inbound_queue SET status='done',settled_at=now(),last_error=$2 WHERE id=$1`,[row.id,err.message]);
      return "done";
    }
    if(err instanceof Error&&['execution_revoked','control_conflict'].includes(err.message)){
      await query(`UPDATE inbound_queue SET status='done',settled_at=now(),last_error=$2 WHERE id=$1`,[row.id,err.message]);
      return "done";
    }
    /**
     * O CANAL recusou (400 de assinatura, 401/403), não a resposta. Mesma
     * regra do outbox: a tentativa é devolvida e a linha espera o canal — a
     * resposta já está em `reply_text`, então a retentativa só reenvia, sem
     * pagar o modelo de novo. E a máquina de estado é informada por `envio`,
     * porque o `podeResponder` de um minuto atrás leu um `/status` defasado.
     */
    const inop = inoperanciaDoErro(err);
    if (inop) {
      await query(
        `UPDATE inbound_queue
            SET status = 'pending',
                attempts = GREATEST(attempts - 1, 0),
                last_error = $2
          WHERE id = $1`,
        [row.id, `instancia z-api inoperante (${inop.motivo}) — resposta pronta, aguardando o canal`]
      );
      log.error("inbound.canal_inoperante", {
        messageId: row.message_id,
        rowId: row.id,
        phone: row.from_phone,
        motivo: inop.motivo,
      });
      await observeConnection({ connected: false, fonte: "envio", motivo: inop.motivo });
      return "retry";
    }

    const message = err instanceof Error ? err.message : String(err);
    if (falhaDaMensagemMeta(err) === "restricao_meta") {
      await query(
        `UPDATE inbound_queue
            SET status = 'failed', last_error = $2, settled_at = now()
          WHERE id = $1`,
        [row.id, message.slice(0, 500)]
      );
      log.error("inbound.meta_restricao", {
        messageId: row.message_id,
        rowId: row.id,
        phone: row.from_phone,
        erro: message.slice(0, 200),
      });
      return "failed";
    }
    // Esgotou → `failed`, terminal e visível. Ainda tem crédito → volta pra
    // `pending` e o próximo cron pega.
    const exhausted = row.attempts >= MAX_ATTEMPTS;
    await query(
      `UPDATE inbound_queue
          SET status = $2,
              last_error = $3,
              settled_at = CASE WHEN $2 = 'failed' THEN now() ELSE NULL END
        WHERE id = $1`,
      [row.id, exhausted ? "failed" : "pending", message.slice(0, 500)]
    );
    log.error("inbound.turn_falhou", {
      messageId: row.message_id,
      rowId: row.id,
      phone: row.from_phone,
      attempts: row.attempts,
      terminal: exhausted,
      erro: message.slice(0, 200),
    });
    return exhausted ? "failed" : "retry";
  }
}

/**
 * Caminho rápido: processa a linha recém-aceita, sem esperar o cron.
 *
 * Nunca lança — é chamado de `waitUntil`, onde uma exceção não teria quem a
 * pegasse e a linha ficaria em `processing` até virar órfã.
 */
/**
 * Cutoff para REIVINDICAR mais uma linha. O deadline é conferido antes do
 * claim, nunca no meio de um turn: linha reivindicada e não processada ficaria
 * em `processing` até virar órfã — 10 minutos de silêncio.
 *
 * 20s, não mais: o que decide o valor é o pior caso do turn DEPOIS do último
 * claim permitido. Um turn típico fecha em ~10-15s, mas os tetos somados
 * (transcrição 45s ou LLM 45s + envio 10s) passam disso — com claim aos 19.9s,
 * o caso comum cabe nos 60s do `maxDuration` com folga, e o estouro só
 * acontece quando um upstream já está no próprio teto (cenário em que o turn
 * ia falhar de qualquer forma). Subir este número reabre o achado do review:
 * function morta no meio do turn, exatamente o que a fila existe para evitar.
 */
const EXECUTION_BUDGET_MS = 20_000;

export async function processInboundNow(id: string): Promise<void> {
  // Início da function: é a referência do orçamento de 60 s dos anexos (`orcamento-turno.ts`).
  const inicioMs = Date.now();
  const deadline = inicioMs + EXECUTION_BUDGET_MS;
  try {
    if (!(await podeResponder())) return; // a linha fica pending; o cron retoma
    const row = await claimById(id);
    if (!row) return; // o cron chegou primeiro, ou há outro turn deste telefone
    const resultado = await runQueued(row, inicioMs);

    /**
     * Drena o que ficou represado DESTE telefone — só se ESTE turn fechou.
     *
     * Igual ao `sweepInbound`. Sem a condição, uma recusa do canal (que
     * devolve a linha a `pending` com `attempts = 0`) fazia o dreno reivindicar
     * a MESMA mensagem de novo, como se fosse nova, e bater no canal morto uma
     * segunda vez dentro do mesmo request (achado do code review).
     */
    if (resultado !== "done") return;

    /**
     * Drena o que ficou represado DESTE telefone.
     *
     * A serialização por telefone tem um efeito colateral: a mensagem que chega
     * enquanto a anterior está sendo respondida não é reivindicada, e sem isto
     * esperaria o próximo cron — até um minuto de silêncio, bem no meio de uma
     * conversa (é exatamente o caso "cria um form" seguido de "sim").
     *
     * Uma linha por vez e em série, que é o ponto: drenar em paralelo desfaria
     * a serialização que acabou de ser criada. Só até o deadline: o que sobrar
     * é atraso de até um minuto (cron), nunca perda.
     */
    await drenarTelefone(row.from_phone, deadline, inicioMs);
  } catch (err) {
    console.error(
      "[inbound] caminho rápido falhou:",
      err instanceof Error ? err.message : String(err)
    );
  }
}

/**
 * Teto de linhas drenadas numa execução do caminho rápido.
 *
 * Não é sobre volume, é sobre o orçamento da function: cada turn chama modelo, e
 * uma rajada longa estouraria o `maxDuration` no meio de um turn. O que sobrar
 * fica `pending` e o cron pega — atraso, nunca perda.
 */
const DRENO_MAX = 5;

async function drenarTelefone(phone: string, deadline: number, inicioMs: number): Promise<void> {
  for (let i = 0; i < DRENO_MAX; i++) {
    // Antes de REIVINDICAR, nunca no meio: sem tempo para mais um turn, o que
    // resta fica `pending` para o cron.
    if (Date.now() > deadline) return;
    /**
     * A MAIS ANTIGA pendente, com `attempts` junto — e as duas coisas importam.
     *
     * Só drena se ela nunca foi tentada. Duas razões distintas:
     *
     * 1. **Não repescar o que acabou de falhar.** A linha que falhou voltou a
     *    `pending`; retentá-la aqui queimaria as três tentativas em segundos e
     *    anularia a espera pelo cron, que existe pra dar tempo de o problema
     *    passar.
     * 2. **Não furar a ordem.** Filtrar por `attempts = 0` na query — em vez de
     *    olhar a mais antiga e parar — faria o dreno PULAR uma mensagem que
     *    falhou e responder a seguinte. Numa conversa isso inverte o sentido:
     *    se "cria um formulário" falhou e "sim" passa na frente, o "sim" chega
     *    sem proposta pendente e é absorvido como conversa fiada; depois a
     *    primeira é retentada e propõe algo que ninguém mais espera confirmar.
     */
    const proxima = await query<{ id: string; attempts: number }>(
      `SELECT id, attempts FROM inbound_queue
        WHERE from_phone = $1 AND status = 'pending'
        ORDER BY created_at
        LIMIT 1`,
      [phone]
    );
    const id = proxima[0]?.id;
    if (!id || proxima[0].attempts > 0) return;

    const row = await claimById(id);
    if (!row) return; // o cron pegou, ou outro turn deste telefone começou
    // Falhou → para de drenar. A linha voltou a `pending` (com ou sem
    // tentativa contada) e o cron a retoma; insistir aqui — sobretudo quando
    // o canal acabou de recusar — só repetiria o mesmo erro cinco vezes.
    if ((await runQueued(row, inicioMs)) !== "done") return;
  }
  log.warn("inbound.dreno_estourou", { phone, limite: DRENO_MAX });
}

export interface InboundTotals {
  claimed: number;
  done: number;
  failed: number;
  retry: number;
  /**
   * Havia o que responder mas a instância está fora — nada foi tentado.
   * Campo próprio pelo mesmo motivo do outbox: "o canal caiu" não é "a
   * mensagem tem problema", e só o primeiro precisa acordar alguém.
   */
  blocked: number;
}

/**
 * Varredura do cron: pega o que o caminho rápido não fechou.
 *
 * Limitada por TEMPO, não só por contagem: 20 turns em série não cabem nos 60s
 * do cron — cada um chama modelo. O deadline é conferido antes de cada claim;
 * o que não coube fica `pending` e a próxima varredura (1 min) continua.
 */
export async function sweepInbound(limit = 20): Promise<InboundTotals> {
  const inicioMs = Date.now();
  const deadline = inicioMs + EXECUTION_BUDGET_MS;
  const totals: InboundTotals = {
    claimed: 0,
    done: 0,
    failed: 0,
    retry: 0,
    blocked: 0,
  };

  // Só paga a consulta de status quando há o que responder — a maioria das
  // execuções não acha nada.
  const [{ due }] = await query<{ due: number }>(
    `SELECT count(*)::int AS due FROM inbound_queue
      WHERE status = 'pending'
         OR (status = 'processing'
             AND last_attempt_at < now() - ($1 || ' minutes')::interval)`,
    [String(PROCESSING_ORPHAN_MINUTES)]
  );
  if (due > 0 && !(await podeResponder())) {
    totals.blocked = due;
    return totals;
  }

  const candidatos = await selectCandidates(limit);
  for (const { id } of candidatos) {
    if (Date.now() > deadline) break;
    // `claimById` refaz o compare-and-swap: entre o SELECT e o UPDATE, outro
    // cron pode ter pego a linha. Devolver `null` ali é o caso normal.
    const row = await claimById(id);
    if (!row) continue;
    totals.claimed += 1;
    const r = await runQueued(row, inicioMs);
    totals[r] += 1;
    // O caminho rápido pode ter morrido antes de drenar: a rajada deste
    // telefone também é responsabilidade da varredura.
    if (r === "done") await drenarTelefone(row.from_phone, deadline, inicioMs);
  }
  return totals;
}

/**
 * Retenção da fila (M2): `text` e `reply_text` de linhas liquidadas há mais de
 * 30 dias viram NULL — a linha (status, tentativas, entrega) fica. Sem DELETE,
 * mesmo padrão do `pruneOldTurns`. Chamado pelo cron `/api/cron/inbound`.
 */
export async function podarTextoDaFila(dias = 30): Promise<number> {
  const rows = await query<{ id: string }>(
    `UPDATE inbound_queue
        SET text = NULL, reply_text = NULL
      WHERE created_at < now() - ($1 || ' days')::interval
        AND status NOT IN ('pending', 'processing')
        AND (text IS NOT NULL OR reply_text IS NOT NULL)
      RETURNING id`,
    [String(dias)]
  );
  return rows.length;
}

/**
 * Botões/lista para a resposta, quando ela é um "Responda SIM" ou um menu
 * numerado (`lib/interativo.ts`). Só entra no envio quando existe, para que
 * a chamada sem botão continue idêntica à de antes.
 *
 * Revisão v2 no Max (T11): o condutor deixa o Flow do passo num cache por `messageId` (`meta-flow.ts`).
 * O cache NUNCA é a fonte: só vale se o `corpo` do Flow é exatamente a resposta que vai sair (se o
 * grafo trocou o `reply` depois do condutor, o Flow antigo não carrega a resposta nova), e é só lido
 * aqui; sai do cache quando o envio é aceito (`descartarFlowDoTurno`), para a retentativa de uma
 * falha ainda o achar. Sem cache (outro processo, vencido) a revisão sai em texto, com botões/lista
 * derivados como sempre.
 */
export function comInterativo(reply: string, messageId?: string): { interativo?: NonNullable<ReturnType<typeof derivarInterativo>> | InterativoFlow } {
  const flow = messageId ? espiarFlowDoTurno(messageId) : undefined;
  if (flow && flow.corpo === reply) return { interativo: flow };
  const interativo = derivarInterativo(reply);
  return interativo ? { interativo } : {};
}
