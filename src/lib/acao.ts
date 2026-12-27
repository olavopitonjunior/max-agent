import { importMarketingEvents } from "./runtime/marketing-events";
import { currentExecution, runEvent } from "./runtime/context";
import { executeIntent } from "./runtime/store";
import { executableTool, isWriteVerb } from "./runtime/catalog";
import { contentDigest } from "./runtime/contracts";
import { assertBotWrite } from "./runtime/handoff";
import { orgById } from "./orgs";
import { normalizeBrPhone } from "./phone";
import {
  fetchWithTimeout, imobproBase, IMOBPRO_TIMEOUT_MS, IMOBPRO_PROPOSAL_SEND_TIMEOUT_MS, IMOBPRO_CREDIT_REQUEST_TIMEOUT_MS,
  captacaoSendTimeoutMs, IMOBPRO_DOCUMENT_READ_TIMEOUT_MS, IMOBPRO_TEXT_EDIT_TIMEOUT_MS,
  IMOBPRO_ESTUDIO_IA_TIMEOUT_MS, IMOBPRO_ESTUDIO_APPLY_TIMEOUT_MS, IMOBPRO_ESTUDIO_RENDER_TIMEOUT_MS,
} from "./http";
import type { ScopeSubject } from "@/graph/scope-contract";

/**
 * Cliente do `POST /api/agents/scope-action` — as ESCRITAS e consultas de fluxo
 * do Max (proposta e formulário de negócio).
 *
 * Mesmo desenho do `scope.ts`: o Max não decide escopo nem autorização. O
 * servidor refaz telefone→sujeito, aplica a política do Max e o papel da
 * pessoa, e devolve código FIXO em vez de mensagem crua (D4 do PR 1b2). Este
 * cliente só transporta e devolve `{ status, body }` — quem traduz o código em
 * frase é o template do fluxo (`fluxos.ts`), nunca o modelo.
 *
 * `null` = não houve resposta utilizável (org sem token, telefone impossível,
 * rede, timeout). Quem chama diz "não consegui agora" — e, numa escrita, NÃO
 * afirma que ela aconteceu.
 */

export const VERBOS_DE_ACAO = [
  "google.availability", "google.activities", "google.propose", "google.confirm",
  "proposal.list",
  "proposal.status",
  "proposal.create",
  "proposal.update",
  // Testemunhas da proposta v2 (PR-D/T13, par do contractmaker PR3, max.md §18.13.12.1): ESCRITA,
  // `x-idempotency-key` = a `messageId` do primeiro "sim". Capability `proposal.create` (catalog).
  "proposal.witnesses.set",
  "proposal.options",
  "proposal.preflight",
  "proposal.send",
  "proposal.cancel",
  // Lembrar os signatários pendentes (Passo 4, 25/10): capability `proposal.send`, RBAC `PROPOSAL_RESEND`.
  "proposal.remind",
  // Enviar a via ao proprietário depois que o proponente assinou (14/11/2026): reusa a capability
  // `proposal.send` (sem capability nova), RBAC `PROPOSAL_SEND`. Mesma posição no contractmaker.
  "proposal.send_owner",
  "proposal.recreate",
  "proposal.convert",
  "proposal.complete",
  "proposal.delete",
  "proposal.duplicate",
  "form.options",
  "form.create",
  // Crédito Upestate (M2): leitura (`credit.read`) e a ficha (`credit.request`).
  "credit.preflight",
  "credit.status",
  "lead.upsert",
  // M3: envio síncrono da análise (até 20 s no servidor).
  "credit.request",
  // Captação (P9): `captacao.create` (capability do mesmo nome) cobre options/create/preflight;
  // `send` e `list` têm a sua. Escritas (create, send) levam `x-idempotency-key`.
  "captacao.options",
  "captacao.create",
  "captacao.preflight",
  "captacao.send",
  "captacao.list",
  // Autorização de reaproveitamento (v2/PR7, par do contractmaker#1863): `pedir` e
  // `decidir` levam `x-idempotency-key` (a `messageId` do "sim"); `listar` não.
  "captacao.autorizacao.pedir",
  "captacao.autorizacao.listar",
  "captacao.autorizacao.decidir",
  "marketing.options",
  "marketing.library",
  "marketing.draft_create",
  "marketing.draft_get",
  "marketing.draft_list",
  // Estúdio pelo WhatsApp (PR-C): propostas em imagem, escolha, ajuste e arte final. Todos exigem `marketing.generate`.
  // `draft_proposals` só LÊ (sem chave); `apply` e `adjust` são escritas (chave = `messageId`); `render` cobra a
  // cota do corretor (chave = `messageId`, nunca reenviada com outra depois de falha) e é coberto por `MAX_PAID_KILL`.
  "marketing.draft_proposals",
  // Peças novas (par do Contractmaker): lista os depoimentos AUTORIZADOS e ativos do próprio corretor (só o que a
  // plataforma projeta: id, frase, nome, relação, lugar). Leitura, sem chave, `marketing.read`. O depoimento só é
  // escolhido desta lista: não existe verbo para cadastrar um.
  "marketing.testimonial_list",
  "marketing.draft_apply",
  "marketing.draft_adjust",
  "marketing.draft_render",
  "marketing.editorial_list",
  "marketing.prepare",
  "marketing.generate",
  "marketing.status",
  // Dossiê do corretor para o proprietário (WhatsApp): `dossie.create` é ESCRITA (capability `marketing.generate`,
  // `x-idempotency-key` = `messageId` da confirmação); `dossie.list` é leitura (`marketing.read`). Sem capability nova:
  // as posições do catálogo são espelhadas com a plataforma. Atrás do rollout `marketing`.
  "dossie.create",
  "dossie.list",
  // Atividades v2 (M1, par do contractmaker PR11): as quatro escritas levam `x-idempotency-key`
  // (a `messageId` do "sim"); capability `activity.write`. A leitura `activity.get` é scope-query.
  "activity.create",
  "activity.comment",
  "activity.complete",
  "activity.refuse",
  // Botões do aviso (M6, par do contractmaker P4): reenviar o link do formulário
  // (capability `form.create`) e adiar a atividade em 1 dia (`activity.write`).
  // Escritas: levam `x-idempotency-key` (a `messageId` do toque).
  "form.remind",
  "activity.postpone",
  // Leitura de documento (PR-B/T8, par do contractmaker PR5, max.md §18.13.13): OCR da
  // mídia que o corretor mandou, campos SUGERIDOS para conferir. Leitura (nunca grava),
  // mas exige `x-idempotency-key` (a `messageId` da mídia): a resposta é cacheada e o OCR custa.
  "document.read",
  // Correção de texto por IA (PR-E, par do contractmaker §18.13.14): quatro ESCRITAS com capability
  // `document.text.edit` (catalog), `x-idempotency-key` obrigatória (o fluxo guarda a chave pendente).
  // `suggest` NUNCA altera o documento; `apply` só roda com SIM explícito do corretor.
  "proposal.text.suggest",
  "proposal.text.apply",
  "captacao.text.suggest",
  "captacao.text.apply",
  // Desempenho pelo WhatsApp (fatia 6c, par do contractmaker `VERBOS_DE_DESEMPENHO`, max.md §18.15): quatro ESCRITAS,
  // cada uma com a capability de MESMO NOME (OFF por padrão, só usuário), `x-idempotency-key` = a `messageId` do "SIM".
  // Só declaradas aqui; a conversa que resume o que vai gravar e espera o "SIM" é das tarefas seguintes.
  "desempenho.checkin.responder",
  "desempenho.checkin.lembrar",
  "desempenho.um_a_um.agendar",
  "desempenho.combinado.concluir",
] as const;
export type VerboDeAcao = (typeof VERBOS_DE_ACAO)[number];

/** Os quatro verbos de escrita do Desempenho (capability de mesmo nome cada). Espelha `VERBOS_DE_DESEMPENHO` do CM. */
export const VERBOS_DE_DESEMPENHO = [
  "desempenho.checkin.responder",
  "desempenho.checkin.lembrar",
  "desempenho.um_a_um.agendar",
  "desempenho.combinado.concluir",
] as const satisfies readonly VerboDeAcao[];
export type VerboDeDesempenho = (typeof VERBOS_DE_DESEMPENHO)[number];

/** Os quatro verbos da correção de texto por IA (capability `document.text.edit`). */
export function ehVerboDeTexto(verb: string): boolean {
  return verb === "proposal.text.suggest" || verb === "proposal.text.apply" || verb === "captacao.text.suggest" || verb === "captacao.text.apply";
}

/** Envio de proposta, de análise de crédito e de captação esperam mais; o resto, o teto comum. */
export function timeoutDoVerbo(verb: VerboDeAcao): number {
  // `proposal.remind` notifica cada signatário na ClickSign: espera como o envio.
  // `proposal.send_owner` cria envelope/libera a assinatura na ClickSign: espera como o envio.
  if (verb === "proposal.send" || verb === "proposal.remind" || verb === "proposal.send_owner") return IMOBPRO_PROPOSAL_SEND_TIMEOUT_MS;
  // `desempenho.checkin.lembrar` entrega o aviso em até 3 canais (sistema, e-mail, WhatsApp): espera como o envio.
  if (verb === "desempenho.checkin.lembrar") return IMOBPRO_PROPOSAL_SEND_TIMEOUT_MS;
  if (verb === "captacao.send") return captacaoSendTimeoutMs();
  if (verb === "marketing.draft_render") return IMOBPRO_ESTUDIO_RENDER_TIMEOUT_MS;
  if (verb === "marketing.draft_proposals" || verb === "marketing.draft_adjust") return IMOBPRO_ESTUDIO_IA_TIMEOUT_MS;
  if (verb === "marketing.draft_apply") return IMOBPRO_ESTUDIO_APPLY_TIMEOUT_MS;
  if (verb === "credit.request") return IMOBPRO_CREDIT_REQUEST_TIMEOUT_MS;
  // OCR de PDF: o teto comum de 8 s cortaria justo a leitura que o servidor termina e cobra.
  if (verb === "document.read") return IMOBPRO_DOCUMENT_READ_TIMEOUT_MS;
  if (ehVerboDeTexto(verb)) return IMOBPRO_TEXT_EDIT_TIMEOUT_MS;
  return IMOBPRO_TIMEOUT_MS;
}

export interface RespostaDeAcao {
  status: number;
  body: Record<string, unknown>;
}

async function executarAcaoDireta(params: {
  orgId: string;
  rawPhone: string;
  subject: ScopeSubject;
  verb: VerboDeAcao;
  args: Record<string, unknown>;
  /** Obrigatória nas escritas: a `messageId` que confirmou. */
  idempotencyKey?: string;
}): Promise<RespostaDeAcao | null> {
  const org = await orgById(params.orgId);
  if (!org) return null;
  const e164 = normalizeBrPhone(params.rawPhone);
  if (!e164) return null;

  try {
    const res = await fetchWithTimeout(
      `${imobproBase()}/api/agents/scope-action`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${org.apiToken}`,
          "content-type": "application/json",
          ...(params.idempotencyKey ? { "x-idempotency-key": params.idempotencyKey } : {}),
        },
        body: JSON.stringify({
          verb: params.verb,
          subject: params.subject,
          phone: e164,
          args: params.args,
        }),
      },
      timeoutDoVerbo(params.verb)
    );
    const body = (await res.json().catch(() => ({}))) as unknown;
    // 503 `notConfigured` do crédito (M3) é resposta de NEGÓCIO ("indisponível"), não falha de rede.
    const naoConfigurado = res.status === 503 && !!body && typeof body === "object" && (body as Record<string, unknown>).notConfigured === true;
    // `captacao.send` 502 `falha_envio` é desfecho CANÔNICO (o envio falhou e a captação ficou
    // em "falha no envio"), não queda de rede: o fluxo o traduz e nunca reenvia sozinho.
    const falhaDeEnvio = params.verb === "captacao.send" && res.status === 502 && !!body && typeof body === "object" &&
      (body as Record<string, unknown>).error === "falha_envio";
    // Desfechos CANÔNICOS do lembrete e do cancelamento (código fixo no corpo, status intocado):
    // `proposal.remind` 502 `lembrete_recusado` (a ClickSign falhou e ninguém foi lembrado) e
    // `proposal.cancel` `cancelamento_falhou` (a ClickSign não cancelou, a proposta ficou como estava).
    // Tratá-los como "sem resposta" prenderia a pessoa num "ainda não confirmei" eterno, porque a
    // recusa fica no cache de idempotência da chave e o replay devolve o mesmo 5xx.
    const erroDoCorpo = body && typeof body === "object" ? (body as Record<string, unknown>).error : undefined;
    // `document.read` 502 `leitura_indisponivel` (o OCR falhou): o chamador o traduz e repete UMA
    // vez com chave nova; tratá-lo como "sem resposta" perderia a distinção do retry.
    const recusaCanonica = (params.verb === "proposal.remind" && erroDoCorpo === "lembrete_recusado") ||
      // `desempenho.checkin.lembrar` 502 `falha_na_entrega`: nenhum canal entregou e o servidor LIBERA a reserva.
      // É desfecho final ("não consegui entregar"); tratá-lo como incerto faria cada SIM reenviar e falhar de novo.
      (params.verb === "desempenho.checkin.lembrar" && erroDoCorpo === "falha_na_entrega") ||
      (params.verb === "proposal.cancel" && erroDoCorpo === "cancelamento_falhou") ||
      (params.verb === "document.read" && erroDoCorpo === "leitura_indisponivel") ||
      // Correção de texto (§18.13.14): 502 `documento_indisponivel` (o Google não respondeu), 502
      // `redacao_indisponivel` (o modelo não respondeu) e 503 `nao_configurado` são frases FIXAS do
      // fluxo, sem retry automático; tratá-los como "sem resposta" apagaria a distinção.
      (ehVerboDeTexto(params.verb) &&
        (erroDoCorpo === "documento_indisponivel" || erroDoCorpo === "redacao_indisponivel" || erroDoCorpo === "nao_configurado"));
    if (res.status >= 500 && !naoConfigurado && !falhaDeEnvio && !recusaCanonica) {
      console.warn(`[acao] ${params.verb} ${res.status} na org ${params.orgId}`);
      return null;
    }
    if (!res.ok) {
      // 4xx é resposta de NEGÓCIO (pendências, sem permissão, duplicado) — o
      // fluxo traduz. Log em nível de aviso para correlacionar com a auditoria.
      console.warn(`[acao] ${params.verb} ${res.status} na org ${params.orgId}`);
    }
    if (params.verb.startsWith("marketing.")) importMarketingEvents(body);
    return {
      status: res.status,
      body: body && typeof body === "object" ? (body as Record<string, unknown>) : {},
    };
  } catch (err) {
    console.warn(
      `[acao] ${params.verb} falhou na org ${params.orgId}:`,
      err instanceof Error ? err.message : String(err)
    );
    // `document.read` estourou o prazo: o servidor pode ter terminado (e cobrado) a leitura e
    // guarda a resposta pela chave. Devolver `null` levaria o corretor a "tentar de novo" com
    // outra `messageId` (segundo OCR pago); o desfecho canônico diz "ainda processando".
    if (params.verb === "document.read" && err instanceof Error && /^timeout de \d+ms em /.test(err.message)) {
      return { status: 504, body: { error: "processando" } };
    }
    return null;
  }
}

/** Shared gateway used by deterministic flows, marketing and future adapters. */
export async function executarAcao(params: Parameters<typeof executarAcaoDireta>[0]): Promise<RespostaDeAcao | null> {
  if (!executableTool(params.verb,undefined,params.orgId)) return { status: 403, body: { error: "capability_disabled" } };
  const e = currentExecution();
  if (e && (e.context.orgId !== params.orgId || contentDigest(e.context.subject) !== contentDigest(params.subject))) throw new Error("execution_tenant_mismatch");
  runEvent("tool.started", params.verb);
  if (e?.context.mode === "simulation") { runEvent("tool.simulated", params.verb); return { status: 409, body: { error: "simulation_effect_denied", simulated: true } }; }
  if (!isWriteVerb(params.verb)) {
    // M5: `document.read` é leitura (sem confirmação), mas custa OCR (Gemini): o kill switch de gasto o cobre.
    // `marketing.draft_proposals` (estúdio pelo WhatsApp) também usa modelo de IA no servidor: mesmo kill de gasto.
    if ((params.verb === "document.read" || params.verb === "marketing.draft_proposals") && process.env.MAX_PAID_KILL === "true") return { status: 503, body: { error: "paid_disabled" } };
    return executarAcaoDireta(params);
  }
  if (process.env.MAX_WRITES_KILL === "true" || ((params.verb === "marketing.generate" || params.verb === "marketing.draft_render" || params.verb === "credit.request") && process.env.MAX_PAID_KILL === "true")) return { status: 503, body: { error: "writes_disabled" } };
  if (e) {
    await assertBotWrite(e.context, params.rawPhone);
    if (!params.idempotencyKey) return { status: 400, body: { error: "idempotency_required" } };
    return executeIntent({ verb: params.verb, key: params.idempotencyKey, args: params.args }, () => executarAcaoDireta(params));
  }
  return executarAcaoDireta(params);
}
