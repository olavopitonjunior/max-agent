import {captureDispatchFence,DispatchFenceSchema,withCapturedPrivacy,withDeliveryFence,withTransportFence,TransportAcceptedCommitError,type DispatchFence} from "./runtime/delivery-fence";
import { randomUUID } from "node:crypto";
import { query } from "./db";
import { nextDeliveryTime } from "./window";
import { sendText, sendTemplate, connectionStatus, capabilities, interativoDisponivel, type ConnectionState } from "./transport";
import { janelaAberta } from "./janela24h";
import { reservarAvisoNeutro } from "./atividades-pendentes";
import { seedNotification } from "@/graph/graph";
import { abrirCorpo, estaSelado, PREFIXO_DO_SELO } from "@/graph/formularios/selo";
import { MARCADOR_DOCUMENTO_LIDO } from "@/graph/formularios/midia";
import { featureEnabledForAnyOrg } from "./runtime/rollout";
import { log } from "./log";
import { resolveIdentity } from "./identity";
import { deployProfile } from "./deploy-profile";
import { escaparMarkdownWa } from "./aviso/escapar";
import { perguntaDaDecisao } from "./aviso/decisao-proposta";
import { renderAvisoTexto } from "./aviso/render";
import { interativoDoAviso, PREFIXO_AVISO } from "./aviso/interativo";
import { avisoParaAudiencia, groupKeyDoAviso, type Aviso } from "./aviso/schema";
import {
  acaoDeLinkDoResumo,
  atrasoDeAgrupamento,
  interativoDoResumo,
  resumoDaRajada,
  RESUMO_CORPO_INTERATIVO_MAX,
} from "./aviso/agrupar";
import {
  inoperanciaDoErro,
  falhaDaMensagemMeta,
  MetaHttpError,
  type Inoperancia,
} from "./transport/erro";
import {
  audienciaPermitidaParaKind,
  entregaPorAceite,
  botoesEmOrdem,
  templatesDoKind,
  textoDoAvisoDeCredito,
  templateUsavel,
  parametroObrigatorioFaltando,
  parametrosDoCorpo,
  type TemplateDef,
} from "./templates/catalog";
import type { BotaoEnviado, Interativo } from "./transport";
import { templatesAprovados } from "./templates/aprovacao";

/**
 * Prefixos de `last_error` que significam "o CANAL estava fora, a mensagem não
 * tem defeito". Constantes porque quem carimba (aqui) e quem lê a tabela à mão
 * precisam concordar.
 */
export const MARCA_CANAL_DESEMPARELHADA = "instancia z-api desemparelhada";
export const MARCA_CANAL_INOPERANTE = "instancia z-api inoperante";
/** Meta: fora da janela de 24h, texto livre não sai — espera template. */
export const MARCA_REQUER_TEMPLATE = "requer_template: fora da janela de 24h da Meta";
/**
 * Janela fechada E o template deste `kind` ainda não está `APPROVED` em
 * `wa_template` (submissão pendente, rejeitada, ou nem submetida). Marcador
 * PRÓPRIO, distinto de `MARCA_REQUER_TEMPLATE`: aqui a mensagem tem template
 * definido no catálogo, só falta a Meta aprovar — o painel e o alerta podem
 * dar um conselho diferente ("aguarde a aprovação") de "escreva pra pessoa".
 */
/**
 * Janela fechada e o `kind` está FORA DA RÉGUA — não tem template (régua do
 * Olavo, 01/10/2026). Terminal: esperar não resolve, e represar para sempre
 * era o defeito do genérico. O aviso já foi por e-mail; pelo WhatsApp só
 * sairia como texto livre, e a pessoa não falou com o Max nas últimas 24h.
 */
export const MARCA_FORA_DA_REGUA =
  "fora_da_regua: tipo sem template e janela de 24h fechada — não enviado";

/**
 * Igual ao `fora_da_regua` acima — falha terminal, janela fechada, nenhum
 * template usável — mas a causa é outra: o `kind` TEM template(s), só que
 * nenhum candidato tem o parâmetro obrigatório desta linha (`paramsObrigatorios`
 * em `templates/catalog.ts`). Marca PRÓPRIA, com o nome do parâmetro, porque o
 * conselho é diferente: aqui falta o EMISSOR mandar o `params`, não aprovar
 * template nenhum. Hoje é o caso das notificações de proposta — o
 * contractmaker ainda não manda `proposta`/`quem` (PR separado).
 */
export function marcaParametroAusente(param: string): string {
  return `parametro_ausente: ${param} — falta o parâmetro obrigatório do template, não enviado`;
}

/**
 * Atividades agendadas, janela fechada: o telefone JÁ recebeu o aviso neutro
 * (`max_atividades_pendentes`) e a pessoa não escreveu desde então. Terminal e
 * `dropped`, não `failed`: não é falha, é omissão deliberada (decisão do
 * Olavo, 14/10/2026) — o sino e o e-mail já cobriram, e `failed` seria
 * reportado ao contractmaker como "falhou". Rearma 24h depois do último aviso.
 */
export const MARCA_ATIVIDADES_JA_AVISADAS =
  "atividades_ja_avisadas: aviso neutro de atividades pendentes já enviado a este telefone e a janela de 24h segue fechada — não enviado";

/** Não deu para reservar o aviso neutro (banco): volta a `pending` sem queimar tentativa; na dúvida não envia. */
export const MARCA_RESERVA_AVISO_FALHOU =
  "reserva_aviso_neutro_falhou: não foi possível checar o aviso neutro de atividades — tenta de novo";

/**
 * Botões na ordem do template, preenchidos para ESTA linha. O id da linha é o
 * que o redirecionador `/r/<id>` resolve e o que volta no payload do toque.
 */
export function botoesDaLinha(def: TemplateDef, rowId: string): BotaoEnviado[] {
  return botoesEmOrdem(def.botao).map((b) => {
    if (b.tipo === "url") return { tipo: "url", param: rowId };
    if (b.tipo === "quick_reply") return { tipo: "quick_reply", payload: `${b.prefixo}:${rowId}` };
    // Família V5 (M9): o toque volta como `av:<id>:<ação>` e vai ao roteador do M6.
    if (b.tipo === "quick_reply_aviso") return { tipo: "quick_reply", payload: `${PREFIXO_AVISO}${rowId}:${b.acao}` };
    // `quick_reply_acao`: o payload que o toque devolve no webhook
    // (`acao:<id>:<ação>`, interceptado em `lib/aceite.ts`).
    return { tipo: "quick_reply", payload: `acao:${rowId}:${b.acao}` };
  });
}

/**
 * Link do cabeçalho de imagem do template (M9), ou `undefined` quando o
 * template não tem cabeçalho. `templateUsavel` já garantiu o `imagemUrl` https
 * antes de o template ser escolhido.
 */
export function imagemCabecalhoDaLinha(
  def: TemplateDef,
  row: { aviso?: Aviso | null }
): string | undefined {
  if (def.cabecalho?.tipo !== "imagem") return undefined;
  return row.aviso?.imagemUrl || undefined;
}

/** A Meta recusou o template na hora do envio (132xxx: parâmetro, pausa…). */
export const MARCA_TEMPLATE_INVALIDO = "template_invalido: a Meta recusou o template no envio";

export const MARCA_TEMPLATE_PENDENTE =
  "template_pendente: sem template aprovado para este tipo — aguardando aprovação da Meta";

/**
 * Represado há mais de `HORAS_PARA_EXPIRAR` sem template aprovado: vira
 * `dropped` e não sai mais (decisão do Olavo, 05/10/2026). Antes ficava
 * pendente sem prazo e, quando a Meta aprovava dias depois, saía tudo de uma
 * vez — inclusive aviso de algo que já tinha acontecido.
 */
export const HORAS_PARA_EXPIRAR = 72;
export const MARCA_EXPIRADO =
  `expirado: ${HORAS_PARA_EXPIRAR}h sem template aprovado fora da janela de 24h — não enviado`;

/**
 * Timeout no envio de TEMPLATE: a Meta pode ter aceitado e só a resposta
 * demorou. Reenviar arriscava a pessoa receber o aviso duas vezes, pago em
 * dobro; a decisão do Olavo (05/10/2026) é não duplicar.
 *
 * Liquida como a órfã com envio iniciado: `sent`, sem `wamid`, com esta marca
 * à vista. `failed` seria pior nas duas pontas — o OK de uma mensagem que
 * chegou não acharia o texto (o aceite só entrega `sent`), e o ImobPro
 * mostraria "falhou" e convidaria a reenviar. Sem o `wamid` o webhook de
 * entrega não acha a linha; a reconciliação a marca `unconfirmed`, que é a
 * verdade.
 */
export const MARCA_ENVIO_INCERTO =
  "envio_incerto: timeout no envio do template — não reenviado para não duplicar";

/**
 * Resumo de rajada cujo envio foi revogado (privacidade/identidade mudou entre
 * o claim e o envio). Nada saiu: as linhas vão a `dropped`, nunca a `sent`.
 */
export const MARCA_ENVIO_REVOGADO =
  "envio_revogado: privacidade ou identidade mudou antes do envio — resumo não enviado";

/** Marca do resumo na linha: o `provider_message_id` quando a transportadora não devolve um. */
const marcaDoResumo = (primeiraLinhaId: string) => `resumo:${primeiraLinhaId}`;

/**
 * Fila de saída das notificações proativas.
 *
 * Existe porque o ImobPro passou a entregar a qualquer hora: os call-sites de
 * lá só checam a janela 7h–22h no caminho do Newton, que não tem fila. Aqui, a
 * mensagem fora da janela é AGENDADA, não descartada — antes disso, tudo que
 * nascia de madrugada no motor de deal-events era perdido em silêncio.
 */

export interface EnqueueParams {
  orgId: string;
  dedupeKey: string;
  audience: string;
  phone: string;
  recipientName: string;
  title: string;
  body: string;
  linkUrl: string | null;
  dealId: string | null;
  orgName: string;
  /** Tipo da notificação (ver migration 016). Sem template no catálogo = fora da régua. */
  kind?: string | null;
  /** Variáveis do template, já limpas pelo /notify. */
  params?: Record<string, string> | null;
  /** Contrato `aviso` v1 (migration 027). Para `deal_party` é regravado sem ações/imagem. */
  aviso?: Aviso | null;
  /**
   * Quando pode sair, no lugar do próximo horário de janela (`nextDeliveryTime`).
   * Para agendar de propósito, como o "me lembra amanhã" do botão do aviso (M6).
   */
  deliverAfter?: Date;
}

export type EnqueueResult =
  | { status: "queued"; id: string; deliverAfter: Date }
  | { status: "duplicate"; id: string };

/** Linha derrubada porque o autor a cancelou antes de sair (ex.: ficha do formulário, mensagem nova chegou). */
export const MARCA_CANCELADO_PELO_AUTOR = "cancelado: o autor da linha a retirou antes do envio";

/**
 * Cancela as linhas AINDA pendentes cujo `dedupe_key` começa com `prefixo`
 * (cancelamento por chave, D2 dos formulários: a ficha agendada some quando chega
 * mensagem nova). Só `pending`: o que já foi reivindicado/enviado não é tocado.
 * Prefixo vazio não faz nada (nunca varre a fila). Devolve quantas linhas derrubou.
 */
export async function cancelarPendentesPorPrefixo(prefixo: string): Promise<number> {
  if (!prefixo) return 0;
  const r = await query<{ id: string }>(
    // `body = ''`: a ficha derrubada não deixa valor de documento para trás (I5).
    `UPDATE outbox
        SET status = 'dropped', last_error = $2, send_started_at = NULL, body = ''
      WHERE status = 'pending' AND starts_with(dedupe_key, $1)
      RETURNING id`,
    [prefixo, MARCA_CANCELADO_PELO_AUTOR]
  );
  return r.length;
}

const LOTE_DA_VARREDURA_DE_SELADOS = 200;

/**
 * Carência de uma linha `sent` antes de zerar o corpo selado. O 131047 assíncrono (delivery.ts,
 * `applyFalhaDeEnvio`) devolve a linha `sent` a `pending` para o reenvio por template; com o corpo
 * já zerado, o reenvio sairia sem a ficha. A Meta entrega esse `failed` em segundos a minutos, então
 * uma hora cobre com folga (o corpo segue cifrado, nunca em claro, durante a carência).
 */
const CARENCIA_DO_131047 = "1 hour";

/**
 * I5: zera o corpo SELADO (ficha com valor de documento) das linhas que já não vão
 * mais sair (`sent`, `dropped`, `failed`). Nunca toca `pending`/`sending`. Roda no
 * início de cada despacho; devolve quantas linhas limpou.
 */
export async function limparCorposSelados(): Promise<number> {
  // Gate fail-closed (mesmo resolvedor do rollout): sem nenhuma org com `formularios_v2`, nada
  // foi selado e a varredura nem toca o banco (ela roda a cada minuto). Se a flag for desligada
  // depois, o que já estava selado fica como cifra (nunca em claro) até ela voltar.
  if (!featureEnabledForAnyOrg("formularios_v2")) return 0;
  // Predicado LITERAL e idêntico ao do índice parcial `outbox_ficha_selada_idx` (migration 030),
  // senão o planner não prova a implicação; lote limitado, linhas travadas puladas.
  const r = await query<{ id: string }>(
    `UPDATE outbox
        SET body = ''
      WHERE id IN (
        SELECT id FROM outbox
         WHERE status IN ('sent', 'dropped', 'failed') AND starts_with(body, '${PREFIXO_DO_SELO}')
           AND (status <> 'sent' OR sent_at IS NULL OR sent_at < now() - interval '${CARENCIA_DO_131047}')
         LIMIT ${LOTE_DA_VARREDURA_DE_SELADOS}
         FOR UPDATE SKIP LOCKED
      )
      RETURNING id`
  );
  return r.length;
}

/** Corpo mostrado quando a ficha selada não pode ser aberta (chave rotacionada, linha copiada). */
export const TEXTO_FICHA_INDISPONIVEL = "Tem uma ficha do seu rascunho esperando. Mande *ficha* para ver.";

/**
 * Texto que vai para o thread (semente) de uma linha enviada: corpo selado = valor de
 * documento, então entra só o marcador (nunca o valor), como no resto do fluxo.
 */
export function textoDeSemente(row: Parameters<typeof renderMessage>[0]): string {
  return estaSelado(row.body) ? MARCADOR_DOCUMENTO_LIDO : renderMessage(row);
}

/**
 * A linha com esta chave EXATA foi enviada? (C1 dos formulários: só a ficha que saiu
 * prova que o corretor a viu; pendente, derrubada ou falha não provam nada.)
 */
export async function linhaEnviada(dedupeKey: string): Promise<boolean> {
  if (!dedupeKey) return false;
  const r = await query<{ id: string }>(
    `SELECT id FROM outbox WHERE dedupe_key = $1 AND status = 'sent' LIMIT 1`,
    [dedupeKey]
  );
  return r.length > 0;
}

export async function enqueue(p: EnqueueParams): Promise<EnqueueResult> {
  // O Newton só fala com usuário interno, e o transporte dele não tem
  // template nem janela: aviso para parte do negócio sairia como texto livre.
  if (p.audience === "deal_party" && deployProfile().agentKey === "newton") {
    throw new Error("audience_nao_permitida_no_perfil");
  }
  // Segunda trava dos avisos do check-in (a primeira é o /notify): só vão para
  // usuário da plataforma, nunca para cliente.
  if (!audienciaPermitidaParaKind(p.kind, p.audience)) {
    throw new Error("audience_nao_permitida_no_kind");
  }
  const id = randomUUID();
  const dispatchFence=await captureDispatchFence(p.phone);
  // Segunda trava (a primeira é o /notify): quem enfileirar direto também não
  // leva ação nem imagem para parte do negócio.
  const aviso = avisoParaAudiencia(p.audience, p.aviso);
  const groupKey = groupKeyDoAviso(p.dealId, aviso);
  let deliverAfter = p.deliverAfter ?? nextDeliveryTime();
  // Agrupamento (M8): um irmão (mesmo telefone e negócio) enviado há menos de
  // 10 min segura este aviso até `sent_at + 10 min`, para sair no resumo. Roda
  // DEPOIS do horário 7h–22h (`nextDeliveryTime(atraso)` empurra para as 7h se o
  // prazo cair fora da janela), e nunca para parte do negócio.
  if (p.audience !== "deal_party") {
    const atraso = await atrasoDeAgrupamento(p.phone, groupKey, aviso?.nivel ?? null);
    if (atraso && atraso.getTime() > deliverAfter.getTime()) deliverAfter = nextDeliveryTime(atraso);
  }

  // `ON CONFLICT DO NOTHING` + RETURNING: a linha só volta quando FOI inserida
  // agora. Conflito devolve zero linhas, e aí a chave já existia — que é
  // exatamente a definição de duplicata que o ImobPro espera ver como 409.
  const inserted = await withCapturedPrivacy(dispatchFence,(client)=>client.query<{id:string}>(
    `INSERT INTO outbox
       (id, org_id, dedupe_key, audience, phone, recipient_name,
        title, body, link_url, deal_id, org_name, deliver_after, kind, params, dispatch_fence,
        aviso, group_key)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
     ON CONFLICT (dedupe_key) DO NOTHING
     RETURNING id`,
    [
      id,
      p.orgId,
      p.dedupeKey,
      p.audience,
      p.phone,
      p.recipientName,
      p.title,
      p.body,
      p.linkUrl,
      p.dealId,
      p.orgName,
      deliverAfter,
      p.kind ?? null,
      p.params ? JSON.stringify(p.params) : null,
      JSON.stringify(dispatchFence),
      aviso ? JSON.stringify(aviso) : null,
      groupKey,
    ]
  ));
  const rows=inserted.rows;

  if (rows.length === 0) {
    const existing = await query<{ id: string }>(
      `SELECT id FROM outbox WHERE dedupe_key = $1`,
      [p.dedupeKey]
    );
    return { status: "duplicate", id: existing[0]?.id ?? "" };
  }

  return { status: "queued", id, deliverAfter };
}

/**
 * Texto que vai pro WhatsApp.
 *
 * O ImobPro manda título, corpo e link SEPARADOS justamente para que a forma
 * final seja decidida aqui, onde se sabe qual é o transporte. Com Z-API não há
 * template nem limite de variáveis, então dá pra montar algo legível: negrito
 * no título (markdown do WhatsApp), assinatura da imobiliária, link inteiro.
 */
export function renderMessage(row: {
  title: string;
  body: string;
  link_url: string | null;
  org_name: string;
  recipient_name: string;
  kind?: string | null;
  params?: Record<string, string> | null;
  /** Contrato `aviso` v1: quando existe, o texto é todo dele (title/body ficam de reserva). */
  aviso?: Aviso | null;
  /** AAD do corpo selado (I5): `org_id|phone`. Sem eles, um corpo selado não abre. */
  org_id?: string;
  phone?: string;
}): string {
  // I5: ficha selada (valor de documento) só abre aqui, na hora do envio. Falhou = texto genérico.
  if (estaSelado(row.body)) {
    let aberto: string | null = null;
    try {
      if (row.org_id && row.phone) aberto = abrirCorpo(row.body, `${row.org_id}|${row.phone}`);
    } catch {
      aberto = null;
    }
    row = { ...row, body: aberto ?? TEXTO_FICHA_INDISPONIVEL };
  }
  if (row.aviso) {
    return renderAvisoTexto(row.aviso, {
      recipientName: row.recipient_name,
      orgName: row.org_name,
      modo: interativoDisponivel() ? "interativo" : "numerado",
      // Este é o texto inteiro (Newton, MAX_INTERACTIVE=off) e também a reserva
      // do interativo recusado: o link precisa ficar nele. O corpo dos botões é
      // montado em `interativoDaLinha`, com o link no botão.
      linkNoBotao: false,
      // O roteador do número existe (M7, `aviso/numero.ts`), e usa o MESMO critério
      // de modo (`interativoDisponivel`): o texto só pede "Responda" onde o número é tratado.
      respondaNumerado: true,
    });
  }
  // Aviso de crédito (M3): texto fixo com o link; sem os params, o formato genérico.
  if (row.kind === "credit_result") {
    const aviso = textoDoAvisoDeCredito(row.params, row.link_url);
    if (aviso) return aviso;
  }
  const first = row.recipient_name.trim().split(/\s+/)[0] ?? "";
  const hello = first ? `Oi, ${first}! ` : "";
  const parts = [`${hello}*${row.title}*`, row.body];
  // Avisos de proposta já chegam com a URL no corpo; repetir duplicava o link.
  if (row.link_url && !row.body.includes(row.link_url)) parts.push(row.link_url);
  // Decisão do corretor após a assinatura do proponente: pergunta fixa com o código da proposta
  // (fatos do emissor; sem modelo). É também o que fica semeado no thread quando sai por template.
  const pergunta = perguntaDaDecisao(row.kind, row.params);
  if (pergunta) parts.push(pergunta);
  if (row.org_name) parts.push(`_${escaparMarkdownWa(row.org_name)}_`);
  return parts.filter(Boolean).join("\n\n");
}

/**
 * Botões/lista do aviso (M5) para esta linha, ou `null` = só texto. Só onde o
 * provedor sabe e `MAX_INTERACTIVE` não está `off`, e NUNCA para `deal_party`
 * (parte do negócio não ganha botão nem imagem).
 *
 * O corpo interativo dispensa a linha 👉 quando o link vem num botão; o `body`
 * de `renderMessage` (com o link) segue como texto de reserva se a Meta recusar
 * a forma.
 */
export function interativoDaLinha(row: {
  id: string;
  audience: string;
  org_name: string;
  recipient_name: string;
  aviso?: Aviso | null;
}): Interativo | null {
  if (!row.aviso || row.audience === "deal_party" || !interativoDisponivel()) return null;
  const corpo = renderAvisoTexto(row.aviso, {
    recipientName: row.recipient_name,
    orgName: row.org_name,
    modo: "interativo",
    linkNoBotao: true,
  });
  return interativoDoAviso(row.aviso, row.id, corpo);
}

export interface DispatchTotals {
  claimed: number;
  sent: number;
  failed: number;
  /**
   * Havia fila mas a instância estava desemparelhada — nada foi tentado.
   *
   * Campo próprio e não `failed`: a diferença é entre "a mensagem tem problema"
   * e "o CANAL está fora". Somar os dois faria uma queda de instância parecer
   * um lote de mensagens ruins, e é a queda que precisa acordar alguém.
   */
  blocked: number;
  /**
   * O `send-text` RECUSOU por assinatura/credencial no meio do despacho —
   * o `/status` tinha dito "conectada" e estava defasado. As linhas voltaram
   * a `pending` sem contar tentativa; quem chama informa a máquina de estado
   * (fonte `envio`).
   */
  inoperante?: Inoperancia;
  /**
   * Linhas que esperam template: provedor Meta, janela de 24h fechada. Não é
   * falha nem queda de canal — a mensagem está boa, só não pode sair como
   * texto livre agora.
   */
  held: number;
  /** Represados que passaram de `HORAS_PARA_EXPIRAR` e viraram `dropped`. */
  expired: number;
  /** Avisos de atividade omitidos porque o telefone já recebeu o aviso neutro (viraram `dropped`). */
  coalesced: number;
}

interface OutboxRow extends Record<string, unknown> {
  id: string;
  dispatch_fence?:DispatchFence|null;
  org_id: string;
  audience: string;
  phone: string;
  title: string;
  body: string;
  link_url: string | null;
  org_name: string;
  recipient_name: string;
  attempts: number;
  /** O envio COMEÇOU numa tentativa anterior (ver migration 007). */
  send_started_at: string | Date | null;
  /** Tipo da notificação (migration 016). Sem template no catálogo = fora da régua. */
  kind: string | null;
  /** Variáveis do fato, já limpas pelo /notify — jsonb, o driver devolve objeto. */
  params: Record<string, string> | null;
  /** Contrato `aviso` v1 (migration 027) — jsonb, o driver devolve objeto. */
  aviso: Aviso | null;
  /** Negócio da linha — o `reenviar_link` dos templates V5 precisa dele (`templateUsavel`). */
  deal_id: string | null;
  /** `dealId` quando o aviso agrupa por negócio (nível ≠ C); `null` caso contrário. */
  group_key: string | null;
  /** Desfecho da tentativa anterior — diz qual template a Meta acabou de recusar. */
  last_error: string | null;
  /** Quando o aviso nasceu — conta o prazo do represado (`HORAS_PARA_EXPIRAR`). */
  created_at: string | Date;
}

/**
 * Máximo de tentativas antes de desistir. Erro de Z-API costuma ser de rede ou
 * rate limit (transitório) ou número inválido (permanente) — três tentativas
 * separam um do outro sem encher a fila de zumbi.
 */
const MAX_ATTEMPTS = 3;

/**
 * Quanto tempo uma linha pode ficar em `sending` antes de ser considerada
 * órfã. Folga larga sobre o `maxDuration` do cron (60s), pra nunca disputar
 * com uma execução ainda viva.
 */
const SENDING_ORPHAN_MINUTES = 10;

/**
 * Quantas mensagens estão ESPERANDO agora — vencidas e não despachadas.
 *
 * Uma função só, em vez de duas cópias da mesma query: este número aparece em
 * dois lugares que precisam concordar sempre — o `blocked` do despacho e o
 * `represadas` do e-mail de alerta (`lib/connection.ts`). Duas cópias
 * divergiriam no primeiro ajuste de predicado, e o e-mail passaria a dizer um
 * número que o log não confirma.
 *
 * Inclui o órfão em `sending` (execução que morreu entre o claim e o envio)
 * porque ele também está parado esperando, não sendo entregue.
 */
export async function contarVencidas(): Promise<number> {
  const [{ due }] = await query<{ due: number }>(
    `SELECT count(*)::int AS due FROM outbox
      WHERE (status = 'pending' AND deliver_after <= now())
         OR (status = 'sending'
             AND last_attempt_at < now() - ($1 || ' minutes')::interval)`,
    [String(SENDING_ORPHAN_MINUTES)]
  );
  return due;
}

/**
 * Despacha o que está vencido. Chamado pelo cron.
 *
 * **O claim MUDA O ESTADO para `sending`, e é isso que impede o envio duplo.**
 * `FOR UPDATE SKIP LOCKED` sozinho não basta: ele segura o lock só enquanto o
 * statement roda, e como claim e envio são statements separados, entre um e
 * outro a linha voltaria a ficar `pending` e vencida — elegível de novo pra
 * segunda execução do cron. Medido: duas passadas concorrentes despachavam a
 * mesma linha (`attempts` chegava a 2).
 *
 * `sending` é transitório. Quem morrer entre o claim e o envio deixa a linha
 * presa nele — daí a recuperação por `last_attempt_at`, que devolve o órfão ao
 * conjunto reivindicável depois de `SENDING_ORPHAN_MINUTES`.
 *
 * `statusConhecido`: o chamador JÁ perguntou o estado da instância e passa a
 * resposta adiante, para não perguntar duas vezes no mesmo minuto. É o caso do
 * cron, que desde a F7 pergunta SEMPRE (antes só perguntava com fila vencida,
 * e por isso uma queda com a fila vazia era invisível para ele).
 *
 *  - objeto  → usa esta resposta, não chama a Z-API.
 *  - `null`  → o chamador perguntou e a chamada FALHOU. Segue (fail-open),
 *              sem perguntar de novo: repetir a pergunta que acabou de falhar
 *              só gasta o orçamento da function.
 *  - ausente → comportamento antigo, pergunta por conta própria.
 */
/** Colunas que o despacho lê de cada linha reivindicada. */
const COLUNAS_OUTBOX = `id, org_id, audience, phone, title, body, link_url, org_name,
                recipient_name, attempts, send_started_at, kind, params, last_error,
                created_at, dispatch_fence, aviso, group_key, deal_id`;

/** Teto de irmãos puxados por rajada; o resto da fila segue no próximo despacho. */
const IRMAOS_MAX = 50;

/**
 * Pode entrar em resumo? Só aviso de gente da casa (nunca `deal_party`), com
 * chave de grupo (nível ≠ C, o marco), na 1ª tentativa (linha que já falhou
 * sai sozinha, para um erro do resumo não se repetir em laço), sem envio
 * iniciado (a órfã é liquidada individualmente) e com `dispatch_fence` (é ele
 * que diz que a pessoa continua apta a receber).
 */
function podeAgrupar(r: OutboxRow): boolean {
  return (
    r.group_key != null &&
    r.audience !== "deal_party" &&
    r.aviso != null &&
    r.aviso.nivel !== "C" &&
    r.kind !== "support_handoff" &&
    r.send_started_at == null &&
    r.attempts === 1 &&
    r.dispatch_fence != null
  );
}

/** Mesma fence = mesma pessoa, mesma época de privacidade e mesmo controle de conversa. */
function mesmaFence(a: DispatchFence, b: DispatchFence): boolean {
  const norm = (f: DispatchFence) => JSON.stringify(Object.entries(f).sort(([x], [y]) => x.localeCompare(y)));
  return norm(a) === norm(b);
}

/**
 * As outras linhas DEVIDAS do mesmo (org, telefone, negócio), reivindicadas
 * agora com a mesma regra do claim principal (`FOR UPDATE SKIP LOCKED`): uma
 * linha só é de uma instância, então duas `dispatchDue` concorrentes nunca
 * põem o mesmo aviso em dois lugares.
 */
async function reivindicarIrmaos(r: OutboxRow, jaReivindicadas: string[]): Promise<OutboxRow[]> {
  return query<OutboxRow>(
    `UPDATE outbox
        SET status = 'sending', attempts = attempts + 1, last_attempt_at = now()
      WHERE id IN (
        SELECT id FROM outbox
         WHERE status = 'pending' AND deliver_after <= now()
           AND org_id = $1 AND phone = $2 AND group_key = $3
           AND audience <> 'deal_party'
           AND aviso IS NOT NULL AND aviso->>'nivel' <> 'C'
           AND dispatch_fence IS NOT NULL AND send_started_at IS NULL AND attempts = 0
           AND id <> ALL($4::text[])
         ORDER BY created_at, id
         LIMIT ${IRMAOS_MAX}
         FOR UPDATE SKIP LOCKED
      )
      RETURNING ${COLUNAS_OUTBOX}`,
    [r.org_id, r.phone, r.group_key, jaReivindicadas]
  );
}

/**
 * Agrupa as linhas reivindicadas por (org, telefone, negócio). Onde há janela de
 * 24h (Meta) e ela está fechada, NÃO agrupa: texto livre fora da janela é
 * recusado, e cada linha segue o caminho de template. Os irmãos devidos que o
 * claim principal não trouxe são reivindicados aqui e acrescentados a `rows`
 * (que o laço percorre e que as devoluções por canal inoperante cobrem).
 *
 * Devolve os lotes (2+ linhas, mesma fence) indexados pela PRIMEIRA linha deles
 * na ordem do laço, e o conjunto das demais, que o laço pula.
 */
async function montarLotes(
  rows: OutboxRow[],
  temJanela24h: boolean
): Promise<{ lotes: Map<string, OutboxRow[]>; emLote: Set<string> }> {
  const lotes = new Map<string, OutboxRow[]>();
  const emLote = new Set<string>();

  const porChave = new Map<string, OutboxRow[]>();
  for (const r of rows) {
    if (!podeAgrupar(r)) continue;
    const chave = `${r.org_id}\u0000${r.phone}\u0000${r.group_key}`;
    porChave.set(chave, [...(porChave.get(chave) ?? []), r]);
  }

  for (const membros of porChave.values()) {
    const ref = membros[0];
    if (temJanela24h && !(await janelaAberta(ref.phone))) continue;
    const irmaos = await reivindicarIrmaos(
      ref,
      rows.map((r) => r.id)
    ).catch((err) => {
      console.warn(
        "[outbox] irmãos de agrupamento não reivindicados — segue sem eles:",
        err instanceof Error ? err.message : String(err)
      );
      return [] as OutboxRow[];
    });
    rows.push(...irmaos);

    const refFence = DispatchFenceSchema.parse(ref.dispatch_fence);
    const lote = [...membros, ...irmaos.filter(podeAgrupar)]
      .filter((r) => mesmaFence(DispatchFenceSchema.parse(r.dispatch_fence), refFence))
      .sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime()); // estável: empate no ms mantém a ordem do claim
    if (lote.length < 2) continue;

    const ids = new Set(lote.map((r) => r.id));
    const primeira = rows.find((r) => ids.has(r.id))!;
    lotes.set(primeira.id, lote);
    for (const r of lote) if (r.id !== primeira.id) emLote.add(r.id);
  }
  return { lotes, emLote };
}

/**
 * Manda UM resumo no lugar das linhas do lote e as liquida juntas: todas
 * `sent`, com o mesmo `sent_at` e o mesmo `provider_message_id`.
 *
 * Mesmas travas do envio individual: `send_started_at` em TODAS antes do envio
 * (a retomada de órfã liquida cada uma como `sent` sem reenviar), a fence da
 * linha no `withTransportFence`, e o `MAX_OUTBOUND_KILL` no próprio transporte.
 *
 * Falha do envio do resumo NÃO derruba o aviso: cada linha volta a `pending`
 * com o backoff de sempre, e como já gastou a 1ª tentativa deixa de ser elegível
 * a resumo (`podeAgrupar`), saindo sozinha.
 */
async function despacharResumo(p: {
  lote: OutboxRow[];
  totals: DispatchTotals;
  /** Linhas deste ponto do laço em diante: voltam a `pending` se o canal estiver inoperante. */
  restantes: string[];
  semear: (texto?: string) => Promise<void>;
}): Promise<"seguir" | "parar"> {
  const { lote, totals } = p;
  const ids = lote.map((r) => r.id);
  const ref = lote[0];
  const fence = DispatchFenceSchema.parse(ref.dispatch_fence);
  const avisos = lote.map((r) => r.aviso as Aviso);
  const link = avisos.find((a) => a.link)?.link?.url ?? lote.find((r) => r.link_url)?.link_url ?? null;

  const marca = marcaDoResumo(ref.id);

  // Texto de reserva (e do transporte sem botão): com a linha 👉 e sem bloco "Responda:".
  const texto = resumoDaRajada(avisos, { orgName: ref.org_name, link });
  // Meta com botões: o link vai no botão, e o corpo cabe em 1024.
  const alvo =
    link && interativoDisponivel()
      ? acaoDeLinkDoResumo(lote.map((r) => ({ id: r.id, aviso: r.aviso as Aviso })))
      : null;
  const interativo = alvo
    ? interativoDoResumo(
        resumoDaRajada(avisos, { orgName: ref.org_name, link: null, max: RESUMO_CORPO_INTERATIVO_MAX }),
        alvo
      )
    : null;

  try {
    // O marcador do resumo entra JUNTO com `send_started_at`, antes do envio: a
    // retomada de órfã e o envio incerto liquidam sem mexer em `provider_message_id`,
    // e o `numero.ts` precisa reconhecer um resumo mesmo quando o Newton não devolve
    // `messageId` (null) ou quando a liquidação final não chegou a gravar.
    await query(
      `UPDATE outbox SET send_started_at = now(), template_name = NULL, provider_message_id = $2
        WHERE id = ANY($1::text[])`,
      [ids, marca]
    );
    const res = await withTransportFence({ table: "outbox", id: ref.id, phone: ref.phone, fence }, () =>
      sendText({ to: ref.phone, body: texto, interativo })
    );
    log.info("outbox.enviado_resumo", {
      rowIds: ids,
      orgId: ref.org_id,
      phone: ref.phone,
      sentMessageId: res.messageId,
      audience: ref.audience,
      avisos: ids.length,
    });
    const settle = () =>
      query(
        `UPDATE outbox
            SET status = 'sent', sent_at = now(), provider_message_id = $2,
                template_name = NULL, last_error = NULL
          WHERE id = ANY($1::text[])`,
        [ids, res.messageId ?? marca]
      );
    await settle().catch(async () => {
      await new Promise((r) => setTimeout(r, 500));
      // Segunda falha NÃO sobe (subir limparia o marcador e o reenvio voltaria):
      // as linhas ficam `sending` com marcador e a retomada de órfã as liquida.
      await settle().catch((e) =>
        console.warn(
          `[outbox] resumo enviado mas não liquidado (${ids.join(",")}) — a retomada fecha:`,
          e instanceof Error ? e.message : String(e)
        )
      );
    });
    await p.semear(texto);
    totals.sent += ids.length;
    return "seguir";
  } catch (err) {
    if (err instanceof TransportAcceptedCommitError) {
      await query(`UPDATE outbox SET last_error = $2 WHERE id = ANY($1::text[])`, [ids, err.message]);
      totals.sent += ids.length;
      return "seguir";
    }
    if (err instanceof Error && err.message === "execution_revoked") {
      // Nada foi enviado: limpa o marcador (senão a retomada de órfã liquidaria como
      // `sent` um aviso que nunca saiu) e encerra as linhas em `dropped`.
      await query(
        `UPDATE outbox
            SET status = 'dropped', last_error = $2, send_started_at = NULL, provider_message_id = NULL
          WHERE id = ANY($1::text[]) AND status = 'sending'`,
        [ids, MARCA_ENVIO_REVOGADO]
      ).catch((e) =>
        console.error(
          `[outbox] revogação do resumo ${ids.join(",")} NÃO registrada — linhas em 'sending'; intervenção manual necessária:`,
          e instanceof Error ? e.message : String(e)
        )
      );
      log.warn("outbox.resumo_revogado", { rowIds: ids, orgId: ref.org_id });
      totals.blocked += ids.length;
      return "seguir";
    }

    // A janela de 24h fechou entre a checagem e o envio: volta como faria a linha sozinha.
    const falhaMsg = falhaDaMensagemMeta(err);
    if (falhaMsg === "requer_template" || falhaMsg === "template_invalido") {
      await query(
        `UPDATE outbox
            SET status = 'pending', attempts = GREATEST(attempts - 1, 0), send_started_at = NULL,
                provider_message_id = NULL,
                deliver_after = now() + interval '5 minutes', last_error = $2
          WHERE id = ANY($1::text[]) AND status = 'sending'`,
        [ids, MARCA_REQUER_TEMPLATE]
      ).catch((e) =>
        console.error(
          `[outbox] resumo ${ids.join(",")} preso em 'sending' após ${falhaMsg} — a retomada de órfã o pega:`,
          e instanceof Error ? e.message : String(e)
        )
      );
      totals.held += ids.length;
      return "seguir";
    }

    // O canal recusou: este lote e tudo que falta voltam a `pending` sem gastar tentativa.
    const inop = inoperanciaDoErro(err);
    if (inop) {
      await query(
        `UPDATE outbox
            SET status = 'pending', attempts = GREATEST(attempts - 1, 0), send_started_at = NULL,
                provider_message_id = NULL, last_error = $2
          WHERE id = ANY($1::text[]) AND status = 'sending'`,
        [p.restantes, `${MARCA_CANAL_INOPERANTE} (${inop.motivo}) — envio recusado, tentativa não contada`]
      ).catch((e) =>
        console.error(
          `[outbox] ${p.restantes.length} linha(s) presas em 'sending' após recusa do canal — a retomada de órfã as pega em 10 min:`,
          e instanceof Error ? e.message : String(e)
        )
      );
      totals.blocked += p.restantes.length;
      totals.inoperante = inop;
      console.error(
        `[outbox] INSTÂNCIA INOPERANTE (${inop.motivo}) no ENVIO — ` +
          `${p.restantes.length} linha(s) devolvida(s) a pending sem contar tentativa. ${inop.detalhe}`
      );
      return "parar";
    }

    if (falhaMsg === "restricao_meta") {
      const codigo = err instanceof MetaHttpError ? err.code : null;
      const detalhe = err instanceof Error ? err.message.slice(0, 500) : String(err).slice(0, 500);
      await query(
        `UPDATE outbox
            SET status = 'failed', error_code = $2, last_error = $3, send_started_at = NULL,
                provider_message_id = NULL, reported_at = NULL
          WHERE id = ANY($1::text[]) AND status = 'sending'`,
        [ids, codigo, detalhe]
      ).catch((e) =>
        console.error(
          `[outbox] recusa Meta ${codigo ?? "?"} NÃO REGISTRADA (${ids.join(",")}) — linhas ainda em 'sending'; intervenção manual necessária:`,
          e instanceof Error ? e.message : String(e)
        )
      );
      totals.failed += ids.length;
      return "seguir";
    }

    // Qualquer outro erro: cada linha trata como se fosse dela (backoff por tentativa; esgotou, `failed`).
    const message = err instanceof Error ? err.message : String(err);

    // Timeout: o resumo pode ter saído. Devolver as N linhas ao backoff individual
    // reenviaria os N avisos (a pessoa já pode ter recebido o resumo). Liquida como
    // envio incerto, como o template (ver MARCA_ENVIO_INCERTO); a marca do resumo fica.
    if (/^timeout de \d+ms em /.test(message)) {
      const incerto = () =>
        query(
          `UPDATE outbox
              SET status = 'sent', sent_at = now(), provider_message_id = $3,
                  last_error = $2, send_started_at = NULL
            WHERE id = ANY($1::text[])`,
          [ids, MARCA_ENVIO_INCERTO, marca]
        );
      await incerto().catch(async () => {
        await new Promise((r) => setTimeout(r, 500));
        await incerto().catch((e) =>
          console.error(
            `[outbox] envio incerto do resumo NÃO registrado (${ids.join(",")}) — a retomada de órfã ` +
              `liquida como 'sent' sem reenviar:`,
            e instanceof Error ? e.message : String(e)
          )
        );
      });
      log.warn("outbox.envio_incerto_resumo", { rowIds: ids, orgId: ref.org_id });
      totals.sent += ids.length;
      return "seguir";
    }
    const falhar = () =>
      query(
        `UPDATE outbox
            SET status = CASE WHEN attempts >= $3 THEN 'failed' ELSE 'pending' END,
                last_error = $2,
                send_started_at = NULL,
                provider_message_id = NULL,
                deliver_after = CASE WHEN attempts >= $3 THEN deliver_after
                                     ELSE now() + ((attempts * 5)::text || ' minutes')::interval END
          WHERE id = ANY($1::text[])`,
        [ids, message.slice(0, 500), MAX_ATTEMPTS]
      );
    await falhar().catch(async () => {
      await new Promise((r) => setTimeout(r, 500));
      await falhar().catch((e) =>
        console.error(
          `[outbox] FALHA DO RESUMO NÃO REGISTRADA (${ids.join(",")}) — linhas seguem 'sending' com marcador; ` +
            `intervenção: SET send_started_at = NULL, status = 'pending'. Motivo: ` +
            (e instanceof Error ? e.message : String(e))
        )
      );
    });
    totals.failed += ids.length;
    return "seguir";
  }
}

/** O que o despacho precisa saber da instância — o `raw` é só para o log. */
type StatusDaInstancia = Pick<ConnectionState, "connected" | "inoperante"> & {
  raw?: unknown;
};

export async function dispatchDue(
  limit = 50,
  statusConhecido?: StatusDaInstancia | null,
  /** `Date.now()` do início da requisição — âncora do prazo de seed. */
  iniciadoEm?: number
): Promise<DispatchTotals> {
  const totals: DispatchTotals = { claimed: 0, sent: 0, failed: 0, blocked: 0, held: 0, expired: 0, coalesced: 0 };
  if (process.env.MAX_OUTBOUND_KILL === "true") return totals;
  // I5: nenhuma linha que já não vai sair guarda ficha selada (best-effort; nunca trava o despacho).
  try {
    await limparCorposSelados();
  } catch (err) {
    log.warn("outbox.limpar_selados_falhou", { erro: err instanceof Error ? err.message : String(err) });
  }
  // Transporte mal configurado lança AQUI, antes do claim: depois dele, cada
  // linha reivindicada queimaria uma tentativa e ficaria presa em `sending`.
  const caps = capabilities();

  /**
   * ── A checagem que faltava ─────────────────────────────────────────────
   *
   * `send-text` numa instância DESEMPARELHADA responde 200 com um `messageId`
   * que nunca chega a lugar nenhum. Sem conferir o estado, a linha virava
   * `sent`, com id de provedor e sem erro — e o log dizia "4 enviadas, 0
   * falhas" enquanto ninguém recebia nada. Aconteceu em 2026-08-04, com quatro
   * mensagens reais.
   *
   * `connectionStatus()` já existia neste arquivo, com um comentário dizendo
   * que era "o ÚNICO jeito de saber se as mensagens estão mesmo saindo", e
   * nunca era chamado.
   *
   * ANTES do claim, de propósito: reivindicar incrementa `attempts`, e uma
   * instância fora do ar por vinte minutos queimaria as três tentativas de toda
   * a fila e marcaria como `failed` mensagens que não têm defeito nenhum.
   *
   * Quando o chamador passa `statusConhecido`, esta pergunta já foi feita lá
   * fora e não se repete — ver o doc do parâmetro.
   */
  const due = await contarVencidas();

  if (due > 0) {
    const status: StatusDaInstancia =
      statusConhecido !== undefined
        ? // `null` = o chamador perguntou e falhou. Fail-open, igual ao catch
          // abaixo: não conseguir PERGUNTAR não é estar desconectado.
          (statusConhecido ?? { connected: true, raw: null })
        : await connectionStatus().catch((err) => {
            // Não conseguir PERGUNTAR não é o mesmo que estar desconectado.
            // Seguir é o comportamento antigo, que ao menos entrega quando
            // está tudo bem.
            console.warn(
              "[outbox] não deu pra checar a instância:",
              err instanceof Error ? err.message : String(err)
            );
            return { connected: true, raw: null };
          });

    if (!status.connected) {
      totals.blocked = due;
      /**
       * Duas causas, dois textos — porque o conselho é diferente:
       *
       *  · desemparelhada: sessão do WhatsApp caiu, repareie por QR;
       *  · INOPERANTE (assinatura/credencial): a Z-API respondeu que NÃO vai
       *    enviar. Até 12/09 isso era exceção e caía no fail-open abaixo — o
       *    `send-text` recusava, três tentativas queimavam e a linha virava
       *    `failed` para sempre, sem alerta. Represar é o comportamento certo
       *    pelo mesmo motivo do desemparelhamento: o problema é do CANAL, e o
       *    canal volta.
       *
       * Ruidoso de propósito: é a única linha que distingue "ninguém tinha o
       * que receber" de "o canal caiu e a fila está represada".
       */
      const inop = status.inoperante;
      console.error(
        (inop
          ? `[outbox] INSTÂNCIA INOPERANTE (${inop.motivo}) — `
          : `[outbox] INSTÂNCIA DESEMPARELHADA — `) +
          `${due} mensagem(ns) represada(s), nada enviado. ` +
          `A fila não é perdida: volta a sair quando a instância voltar. ` +
          `Estado: ${inop ? inop.detalhe : JSON.stringify(status.raw)}`
      );
      /**
       * Carimba o motivo nas linhas vencidas SEM tocar em status nem attempts:
       * quem for olhar a tabela precisa achar a explicação ali, não só no log.
       *
       * `IS DISTINCT FROM`: durante uma queda isto roda a cada minuto, e
       * reescrever o mesmo texto é uma tupla nova por linha por passada. E
       * NUNCA por cima da trilha do reprocesso (`reprocessada em …`): ela é o
       * único rastro de que a linha voltou de `failed`, e o envio bem-sucedido
       * já vai zerar `last_error` depois.
       */
      await query(
        `UPDATE outbox SET last_error = $1
          WHERE status = 'pending' AND deliver_after <= now()
            AND last_error IS DISTINCT FROM $1
            AND (last_error IS NULL OR last_error NOT LIKE 'reprocessada em %')`,
        [
          inop
            ? `${MARCA_CANAL_INOPERANTE} (${inop.motivo}) — nada foi enviado`
            : `${MARCA_CANAL_DESEMPARELHADA} — nada foi enviado`,
        ]
      );
      return totals;
    }
  }

  const rows = await query<OutboxRow>(
    `UPDATE outbox
        SET status = 'sending', attempts = attempts + 1, last_attempt_at = now()
      WHERE id IN (
        SELECT id FROM outbox
         WHERE (status = 'pending' AND deliver_after <= now())
            OR (status = 'sending'
                AND last_attempt_at < now() - ($2 || ' minutes')::interval)
         ORDER BY deliver_after
         LIMIT $1
         FOR UPDATE SKIP LOCKED
      )
      RETURNING ${COLUNAS_OUTBOX}`,
    [limit, String(SENDING_ORPHAN_MINUTES)]
  );

  // Agrupamento (M8): as outras devidas do mesmo telefone+negócio entram neste
  // despacho, e 2 ou mais viram um resumo. Depois do filtro de janela/horário
  // (só há `due` o que `deliver_after` já liberou) e do opt-out (feito no /notify).
  const { lotes, emLote } = await montarLotes(rows, caps.window24h);
  totals.claimed = rows.length;

  /**
   * Prazo do trabalho OPCIONAL do loop (a semeadura de thread): os envios em
   * si seguem até o fim, mas seed depois do orçamento é pulado — o contexto
   * perdido custa menos que a function morta com linhas presas em `sending`.
   *
   * **Medido do início da REQUISIÇÃO, não daqui**, quando o chamador informa
   * `iniciadoEm`. Desde a F7 o cron gasta tempo antes de chamar esta função —
   * `connectionStatus()` (até 10s) e, na passada da reconexão, um alerta com
   * teto de 25s. Ancorar o prazo no início do despacho ignorava esses 35s e
   * podia somar 75s num `maxDuration` de 60: a function morre no meio do laço
   * e deixa linhas presas em `sending` por 10 minutos, com uma tentativa já
   * queimada — justamente na passada com a maior fila represada.
   */
  const seedDeadline = (iniciadoEm ?? Date.now()) + 40_000;

  for (const [indice, row] of rows.entries()) {
    // Membro de um resumo já despachado no primeiro da rajada: nada a fazer aqui.
    if (emLote.has(row.id)) continue;
    let deliveryFence:DispatchFence|undefined;
    // Declarado aqui (e não perto da janela de 24h) porque `semear`, definido
    // logo abaixo, lê esta variável: chamá-lo antes da declaração cairia na TDZ.
    let envioTemplate: TemplateDef | null = null;
    /**
     * O que saiu no WhatsApp vira turno do assistente no thread — para que
     * "o que é isso?" tenha contexto. DEPOIS do envio, com catch próprio, e
     * SÓ quando o thread certo existe (achados do code review):
     *
     *  - `deal_party` nunca conversa com o Max (identidade `unknown` não abre
     *    thread) — semear criaria checkpoint com PII que nenhum caminho lê,
     *    compacta ou expira.
     *  - Corretor em DUAS orgs com escolha salva na org A: notificação da org
     *    B semeada em `B:fone` nunca seria lida (a conversa dele vive em
     *    `A:fone`) — e semear em `A:fone` misturaria dado da org B no thread
     *    da A, furando o isolamento por construção do thread_id. Só semeia
     *    quando a identidade RESOLVIDA aponta para a MESMA org da notificação.
     *  - Turn em voo no mesmo telefone: o `updateState` é read-copy-write sem
     *    lock — concorrer com um `invoke` pode perder o turno de alguém. O
     *    check de `processing` estreita a janela de ~15s para milissegundos;
     *    o residual é aceito e está documentado aqui.
     */
    const semear = async (texto?: string) => {
      try {
        if (Date.now() > seedDeadline) return;
        if (row.audience === "deal_party") return;
        // Repasse de dúvida: o corpo é a dúvida de OUTRA pessoa — no thread
        // do time viraria contexto que o esquecimento dela não alcança.
        if (row.kind === "support_handoff") return;
        // Saiu como "tem uma mensagem — responda OK": a pessoa ainda não viu
        // o texto, e semeá-lo faria o Max "lembrar" do que não foi entregue.
        // Inclui o aviso de atividade que saiu pelo v2 (botão `ok`): a lista só
        // chega no toque. O v1 (botão de URL) segue semeado como sempre.
        if (envioTemplate && entregaPorAceite(row.kind, envioTemplate.name)) return;

        const identity = await resolveIdentity(row.phone);
        if (identity.kind !== "resolved") return;
        if (identity.candidate.orgId !== row.org_id) return;

        const emVoo = await query<{ um: number }>(
          `SELECT 1 AS um FROM inbound_queue
            WHERE from_phone = $1 AND status = 'processing' LIMIT 1`,
          [row.phone]
        );
        if (emVoo.length > 0) return;

        await seedNotification(row.org_id, row.phone, texto ?? textoDeSemente(row),{id:row.id,fence:deliveryFence??await captureDispatchFence(row.phone),subject:identity.candidate.kind==='user'?{kind:'user',userId:identity.candidate.userId}:{kind:'broker',splitRecipientId:identity.candidate.splitRecipientId}});
      } catch (err) {
        console.warn(
          `[outbox] thread não semeado (${row.id}) — o envio ficou de pé:`,
          err instanceof Error ? err.message : String(err)
        );
      }
    };

    /**
     * Órfã COM envio iniciado: a execução anterior morreu entre o `send-text`
     * e o UPDATE final (falha de envio limpa o marcador). Reenviar duplicaria
     * a notificação — liquida como `sent` com a ressalva na linha; a
     * reconciliação de entrega (Fase 4) confirma o desfecho.
     */
    if (row.send_started_at != null) {
      await query(
        `UPDATE outbox
            SET status = 'sent', sent_at = now(),
                last_error = 'envio anterior provavelmente concluído — não reenviado'
          WHERE id = $1`,
        [row.id]
      );
      // SEM semear aqui, de propósito: o caminho normal pode ter semeado antes
      // de a liquidação falhar (seria o segundo turno idêntico no thread), e no
      // caso "falha não registrada" a mensagem nem chegou — semear afirmaria
      // contexto de uma mensagem que não existe. (achado do code review)
      totals.sent += 1;
      continue;
    }

    /**
     * ── Rajada: 2 ou mais avisos do mesmo negócio saem como UM resumo ───────
     * `montarLotes` só monta lote com a janela de 24h aberta (ou transporte sem
     * janela): fora dela cada linha segue o caminho do template, logo abaixo.
     */
    const lote = lotes.get(row.id);
    if (lote) {
      deliveryFence = DispatchFenceSchema.parse(lote[0].dispatch_fence);
      const desfecho = await despacharResumo({
        lote,
        totals,
        restantes: rows.slice(indice).map((r) => r.id),
        semear,
      });
      if (desfecho === "parar") break;
      continue;
    }

    /**
     * ── Janela de 24h da Meta ──────────────────────────────────────────────
     *
     * Na Cloud API, texto livre fora da janela é aceito com 200 e recusado
     * DEPOIS, no webhook (131047) — a linha viraria `sent` e só então
     * `failed`, queimando uma notificação que um template entregaria. Então
     * pergunta antes: janela fechada, olha se o template do `kind` desta
     * linha já está `APPROVED` (catálogo em `templates/catalog.ts`,
     * aprovação em `templates/aprovacao.ts`) — se estiver, sai por ELE; senão
     * represa com a tentativa devolvida e o motivo à vista no painel. Quem
     * libera é a pessoa escrevendo de novo, a Meta aprovando o template, ou
     * (se nenhum dos dois) o alerta chegando à mão do Olavo. Só vale para
     * provedor com janela (`capabilities().window24h`, hoje só a Meta): sem
     * janela, sai texto livre sempre.
     */
    if (caps.window24h && !(await janelaAberta(row.phone))) {
      const candidatosDoKind = templatesDoKind(row.kind);
      if (candidatosDoKind.length === 0) {
        await query(
          `UPDATE outbox
              SET status = 'failed', last_error = $2, send_started_at = NULL,
                  reported_at = NULL
            WHERE id = $1 AND status = 'sending'`,
          [row.id, MARCA_FORA_DA_REGUA]
        );
        log.info("outbox.fora_da_regua", { rowId: row.id, orgId: row.org_id, kind: row.kind });
        totals.failed += 1;
        continue;
      }
      // Candidatos cujo `paramsObrigatorios` está satisfeito por ESTA linha
      // (`templateUsavel`) — sem isso o template nem entra na disputa por "o
      // aprovado", e NUNCA sai com um fallback genérico (ver `catalog.ts`).
      const candidatos = candidatosDoKind.filter((c) => templateUsavel(c, row));
      if (candidatos.length === 0) {
        // Qualquer versão pode ser a que não coube (o V5 sai por falta de `aviso`, não de
        // parâmetro): procura o parâmetro faltante em TODAS, não só na primeira.
        const faltando = candidatosDoKind.map((c) => parametroObrigatorioFaltando(c, row)).find((p) => !!p) ?? "?";
        const marca = marcaParametroAusente(faltando);
        await query(
          `UPDATE outbox
              SET status = 'failed', last_error = $2, send_started_at = NULL,
                  reported_at = NULL
            WHERE id = $1 AND status = 'sending'`,
          [row.id, marca]
        );
        log.info("outbox.parametro_ausente", {
          rowId: row.id,
          orgId: row.org_id,
          kind: row.kind,
          param: faltando,
        });
        totals.failed += 1;
        continue;
      }
      // Entre as versões do kind ([v4, v3, v2, v1]), o APROVADO — de preferência o que a Meta não
      // classificou como MARKETING (limite de frequência por pessoa, 131049).
      // O template que a Meta acabou de recusar NESTA linha (marca
      // `template_invalido` com o nome) fica de fora enquanto houver outro:
      // sem isso o v2 pausado se repetia de 5 em 5 minutos com o v1 aprovado
      // ao lado. Fail-closed: erro de leitura = nenhum aprovado.
      let leituraFalhou = false;
      const aprovados = await templatesAprovados(candidatos.map((c) => c.name)).catch((err) => {
        leituraFalhou = true;
        console.warn(
          `[outbox] não deu pra checar aprovação dos templates de ${row.kind}:`,
          err instanceof Error ? err.message : String(err)
        );
        return new Map<string, string>();
      });
      const recusadoAgora = (c: TemplateDef) =>
        !!row.last_error?.startsWith(MARCA_TEMPLATE_INVALIDO) && row.last_error.includes(`, ${c.name})`);
      const usaveis = candidatos.filter((c) => aprovados.has(c.name));
      const semRecusa = usaveis.filter((c) => !recusadoAgora(c));
      const pool = semRecusa.length > 0 ? semRecusa : usaveis;
      const def: TemplateDef | null = pool.find((c) => aprovados.get(c.name) !== "MARKETING") ?? pool[0] ?? null;
      if (!def) {
        const idadeMs = Date.now() - new Date(row.created_at).getTime();
        // Só expira com a leitura de aprovação BEM-SUCEDIDA (falha transitória
        // não é "nenhum aprovado") e nunca a linha que o operador acabou de
        // reprocessar — ela nasce velha de propósito.
        const reprocessada = !!row.last_error?.startsWith("reprocessada em ");
        if (!leituraFalhou && !reprocessada && idadeMs > HORAS_PARA_EXPIRAR * 3_600_000) {
          await query(
            `UPDATE outbox
                SET status = 'dropped', last_error = $2, send_started_at = NULL
              WHERE id = $1 AND status = 'sending'`,
            [row.id, MARCA_EXPIRADO]
          );
          log.info("outbox.expirado", { rowId: row.id, orgId: row.org_id, kind: row.kind });
          totals.expired += 1;
          continue;
        }
        await query(
          `UPDATE outbox
              SET status = 'pending',
                  attempts = GREATEST(attempts - 1, 0),
                  deliver_after = now() + interval '1 hour',
                  last_error = $2
            WHERE id = $1 AND status = 'sending'`,
          [row.id, MARCA_TEMPLATE_PENDENTE]
        );
        log.info("outbox.aguarda_aprovacao_template", {
          rowId: row.id,
          orgId: row.org_id,
          templates: candidatos.map((c) => c.name).join(","),
        });
        totals.held += 1;
        continue;
      }
      /**
       * ── Aviso neutro: um por janela (atividades pendentes) ───────────────
       * Só depois de escolher o template APROVADO: template ainda pendente
       * continua represando/expirando como sempre. A decisão e a reserva são
       * atômicas por telefone (`reservarAvisoNeutro`, advisory lock): sem
       * isso, duas invocações do cron mandavam o template em dobro.
       */
      if (def.umPorJanela) {
        const reservado = await reservarAvisoNeutro({
          rowId: row.id,
          phone: row.phone,
          templateName: def.name,
        }).catch((err) => {
          log.warn("outbox.reserva_aviso_neutro_falhou", {
            rowId: row.id,
            orgId: row.org_id,
            error: err instanceof Error ? err.message : String(err),
          });
          return null;
        });
        if (reservado === null) {
          await query(
            `UPDATE outbox
                SET status = 'pending',
                    attempts = GREATEST(attempts - 1, 0),
                    send_started_at = NULL,
                    deliver_after = now() + interval '5 minutes',
                    last_error = $2
              WHERE id = $1 AND status = 'sending'`,
            [row.id, MARCA_RESERVA_AVISO_FALHOU]
          );
          totals.held += 1;
          continue;
        }
        if (!reservado) {
          await query(
            `UPDATE outbox
                SET status = 'dropped', last_error = $2, send_started_at = NULL
              WHERE id = $1 AND status = 'sending'`,
            [row.id, MARCA_ATIVIDADES_JA_AVISADAS]
          );
          log.info("outbox.atividades_ja_avisadas", { rowId: row.id, orgId: row.org_id, kind: row.kind });
          totals.coalesced += 1;
          continue;
        }
      }
      envioTemplate = def;
    }

    try {
      // Marcador ANTES do send — é ele que a retomada de órfã consulta acima.
      // O template vai junto: a órfã liquidada como `sent` precisa dizer que
      // saiu por template, senão o OK de uma mensagem da imobiliária não a
      // acha (`lib/aceite.ts` só entrega o que saiu por template). Tentativa
      // que falha deixa o nome da última tentativa; a próxima o sobrescreve.
      await query(
        `UPDATE outbox SET send_started_at = now(), template_name = $2 WHERE id = $1`,
        [row.id, envioTemplate?.name ?? null]
      );
      deliveryFence=row.dispatch_fence?DispatchFenceSchema.parse(row.dispatch_fence):await captureDispatchFence(row.phone);
      if(!row.dispatch_fence&&deliveryFence.privacyEpoch>0)throw new Error('execution_revoked');
      const res=await withTransportFence({table:'outbox',id:row.id,phone:row.phone,fence:deliveryFence},()=>envioTemplate
        ? sendTemplate({to:row.phone,name:envioTemplate.name,lang:envioTemplate.lang,bodyParams:parametrosDoCorpo(envioTemplate,row),botoes:botoesDaLinha(envioTemplate,row.id),imagemCabecalho:imagemCabecalhoDaLinha(envioTemplate,row)})
        : sendText({to:row.phone,body:renderMessage(row),interativo:interativoDaLinha(row)}));
      log.info(envioTemplate ? "outbox.enviado_template" : "outbox.enviado", {
        rowId: row.id,
        orgId: row.org_id,
        phone: row.phone,
        sentMessageId: res.messageId,
        audience: row.audience,
        ...(envioTemplate ? { template: envioTemplate.name } : {}),
      });
      /**
       * O UPDATE final ganha um retry local: falhar AQUI (blip do Neon) com a
       * mensagem já entregue deixaria a linha órfã — e era o reenvio duplicado.
       * Duas tentativas curtas resolvem o blip; se ambas falharem, o marcador
       * acima garante que a retomada não reenvia.
       *
       * `template_name` grava o template com que a linha SAIU (NULL = texto
       * livre) — é o que o painel e a auditoria de custo (Meta cobra
       * template) precisam distinguir.
       */
      const settle = () =>
        query(
          `UPDATE outbox
              SET status = 'sent', sent_at = now(), provider_message_id = $2,
                  template_name = $3, last_error = NULL
            WHERE id = $1`,
          [row.id, res.messageId, envioTemplate?.name ?? null]
        );
      await settle().catch(async () => {
        await new Promise((r) => setTimeout(r, 500));
        // Segunda falha NÃO sobe: subir cairia no catch de envio, que limpa o
        // marcador — e o reenvio duplicado voltaria. A linha fica `sending`
        // com o marcador, e a retomada de órfã a liquida sem reenviar.
        await settle().catch((e) =>
          console.warn(
            `[outbox] enviado mas não liquidado (${row.id}) — a retomada fecha:`,
            e instanceof Error ? e.message : String(e)
          )
        );
      });
      await semear();
      totals.sent += 1;
    } catch (err) {
      if(err instanceof TransportAcceptedCommitError){
        // Leave the committed send marker and sending reservation for orphan
        // recovery; a local COMMIT error cannot turn provider acceptance into retry.
        await query(`UPDATE outbox SET last_error=$2 WHERE id=$1`,[row.id,err.message]);
        totals.sent+=1;continue;
      }
      if(err instanceof Error&&err.message==='execution_revoked'){totals.blocked+=1;continue;}
      /**
       * ── Corrida rara: a Meta recusou por 131047, ou o TEMPLATE mudou de
       * estado entre a checagem e o `send` ────────────────────────────────
       *
       * `envioTemplate` só é `null` aqui quando a checagem ACIMA achou a
       * janela aberta — e ela fechou entre a checagem e o `send`. Com
       * `envioTemplate` preenchido, é o próprio template que deixou de ser
       * usável nesse intervalo (pausado, desativado, parâmetro — ver
       * `transport/erro.ts`). Nenhum dos dois é falha da MENSAGEM: representa
       * igual ao caminho normal, sem contar tentativa nem derrubar o canal —
       * retentar o mesmo template imediatamente só repetiria o erro.
       */
      const falhaMsg = falhaDaMensagemMeta(err);
      if (falhaMsg === "requer_template" || falhaMsg === "template_invalido") {
        // Template recusado no envio leva marca PRÓPRIA com o código da Meta:
        // misturado ao "aguardando aprovação", um template quebrado em loop
        // passava por pendente — e a métrica de falha de template (G1) zerava.
        const codigo = err instanceof MetaHttpError ? err.code : null;
        const marca =
          falhaMsg === "template_invalido" && envioTemplate
            ? `${MARCA_TEMPLATE_INVALIDO} (#${codigo ?? "?"}, ${envioTemplate.name})`
            : envioTemplate
              ? MARCA_TEMPLATE_PENDENTE
              : MARCA_REQUER_TEMPLATE;
        const devolverTemplate = () =>
          query(
            `UPDATE outbox
                SET status = 'pending',
                    attempts = GREATEST(attempts - 1, 0),
                    send_started_at = NULL,
                    deliver_after = now() + interval '5 minutes',
                    last_error = $2,
                    -- O código da Meta fica: \`last_error\` é sobrescrito pelo
                    -- próximo desfecho, e a métrica de falha de template (G1)
                    -- precisa do histórico.
                    error_code = COALESCE($3, error_code)
              WHERE id = $1 AND status = 'sending'`,
            [row.id, marca, falhaMsg === "template_invalido" ? codigo : null]
          );
        await devolverTemplate().catch((e) =>
          console.error(
            `[outbox] linha ${row.id} presa em 'sending' após ${falhaMsg} na corrida — a retomada de órfã a pega:`,
            e instanceof Error ? e.message : String(e)
          )
        );
        totals.held += 1;
        continue;
      }
      /**
       * ── O canal recusou, não a mensagem ─────────────────────────────────
       *
       * 400 de assinatura ou 401/403 no `send-text` é a Z-API dizendo que não
       * envia NADA — e o `/status` de um minuto atrás disse "conectada" porque
       * estava defasado (a cobrança caiu entre a checagem e o envio, ou o
       * provedor demora a refletir). Contar tentativa aqui é o que fez as 16
       * linhas de 10/09 virarem `failed`: três passadas e acabou.
       *
       * Então: esta linha e TODAS as que ainda não foram tentadas voltam a
       * `pending` com a tentativa devolvida, o laço para (as seguintes
       * tomariam o mesmo 400), e o chamador informa a máquina de estado
       * (fonte `envio`) — é isso que faz o e-mail sair mesmo com o `/status`
       * mentindo "conectada" a cada minuto.
       */
      const inop = inoperanciaDoErro(err);
      if (inop) {
        const restantes = rows.slice(indice).map((r) => r.id);
        const devolver = () =>
          query(
            `UPDATE outbox
                SET status = 'pending',
                    attempts = GREATEST(attempts - 1, 0),
                    send_started_at = NULL,
                    last_error = $2
              WHERE id = ANY($1::text[]) AND status = 'sending'`,
            [restantes, `${MARCA_CANAL_INOPERANTE} (${inop.motivo}) — envio recusado, tentativa não contada`]
          );
        await devolver().catch(async () => {
          await new Promise((r) => setTimeout(r, 500));
          await devolver().catch((e) =>
            console.error(
              `[outbox] ${restantes.length} linha(s) presas em 'sending' com tentativa ` +
                `contada após recusa do canal — a retomada de órfã as pega em 10 min. Motivo: ` +
                (e instanceof Error ? e.message : String(e))
            )
          );
        });
        totals.blocked += restantes.length;
        totals.inoperante = inop;
        console.error(
          `[outbox] INSTÂNCIA INOPERANTE (${inop.motivo}) no ENVIO — ` +
            `${restantes.length} linha(s) devolvida(s) a pending sem contar tentativa. ${inop.detalhe}`
        );
        break;
      }

      // 131048 é restrição de volume/qualidade do número; 131049 é recusa de
      // entrega para este destinatário. Nenhum dos dois autoriza repetir a
      // mesma mensagem no backoff genérico de 5 minutos.
      if (falhaMsg === "restricao_meta") {
        const codigo = err instanceof MetaHttpError ? err.code : null;
        const detalhe = err instanceof Error ? err.message.slice(0, 500) : String(err).slice(0, 500);
        const liquidarRecusa = () =>
          query(
            `UPDATE outbox
                SET status = 'failed', error_code = $2, last_error = $3,
                    send_started_at = NULL, reported_at = NULL
              WHERE id = $1 AND status = 'sending'`,
            [row.id, codigo, detalhe]
          );
        await liquidarRecusa().catch(async () => {
          await new Promise((r) => setTimeout(r, 500));
          await liquidarRecusa().catch((e) =>
            console.error(
              `[outbox] recusa Meta ${codigo ?? "?"} NÃO REGISTRADA (${row.id}) — ` +
                `linha ainda em 'sending'; intervenção manual necessária. Motivo: ` +
                (e instanceof Error ? e.message : String(e))
            )
          );
        });
        totals.failed += 1;
        continue;
      }

      const message = err instanceof Error ? err.message : String(err);
      // Template + timeout: pode ter saído. Não reenvia (ver MARCA_ENVIO_INCERTO).
      if (envioTemplate && /^timeout de \d+ms em /.test(message)) {
        const incerto = () =>
          query(
            `UPDATE outbox
                SET status = 'sent', sent_at = now(), provider_message_id = NULL,
                    last_error = $2, send_started_at = NULL
              WHERE id = $1`,
            [row.id, MARCA_ENVIO_INCERTO]
          );
        await incerto().catch(async () => {
          await new Promise((r) => setTimeout(r, 500));
          await incerto().catch((e) =>
            console.error(
              `[outbox] envio incerto NÃO registrado (${row.id}) — a retomada de órfã ` +
                `liquida como 'sent' sem reenviar:`,
              e instanceof Error ? e.message : String(e)
            )
          );
        });
        log.warn("outbox.envio_incerto", { rowId: row.id, orgId: row.org_id, template: envioTemplate.name });
        totals.sent += 1;
        continue;
      }
      // Esgotou as tentativas → `failed` (terminal, visível no painel). Ainda
      // tem crédito → volta pra `pending` com backoff, e o próximo cron pega.
      const exhausted = row.attempts >= MAX_ATTEMPTS;
      const settleFailure = () =>
        query(
          `UPDATE outbox
              SET status = $2,
                  last_error = $3,
                  -- Envio FALHOU: limpa o marcador, a retentativa deve reenviar.
                  send_started_at = NULL,
                  deliver_after = CASE WHEN $2 = 'pending'
                                       THEN now() + ($4 || ' minutes')::interval
                                       ELSE deliver_after END
            WHERE id = $1`,
          [row.id, exhausted ? "failed" : "pending", message.slice(0, 500), String(row.attempts * 5)]
        );
      /**
       * Guardado com retry próprio: se este UPDATE subisse, derrubaria o
       * `dispatchDue` inteiro (as linhas seguintes ficariam `sending` até a
       * janela de órfã) E deixaria o marcador na linha — que a retomada
       * liquidaria como `sent` sem ter enviado (achado do code review).
       */
      await settleFailure().catch(async () => {
        await new Promise((r) => setTimeout(r, 500));
        await settleFailure().catch((e) =>
          console.error(
            `[outbox] FALHA NÃO REGISTRADA (${row.id}) — linha segue 'sending' com ` +
              `marcador; a retomada vai marcá-la 'sent' SEM envio. Intervenção: ` +
              `SET send_started_at = NULL, status = 'pending'. Motivo: ` +
              (e instanceof Error ? e.message : String(e))
          )
        );
      });
      totals.failed += 1;
    }
  }

  return totals;
}
