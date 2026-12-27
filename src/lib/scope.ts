import { contentDigest } from "./runtime/contracts";
import { executableTool } from "./runtime/catalog";
import { currentExecution, runEvent } from "./runtime/context";
import { orgById } from "./orgs";
import { normalizeBrPhone } from "./phone";
import { fetchWithTimeout, imobproBase, IMOBPRO_TIMEOUT_MS, IMOBPRO_DOCUMENT_SEND_TIMEOUT_MS } from "./http";
import {
  CAMPOS_PROIBIDOS_AO_BROKER,
  CAMPOS_PROIBIDOS_POR_VERBO,
  ESTADOS_DE_PROPOSTA,
  INDICADOR_DO_DESEMPENHO_MAX,
  MES_DO_DESEMPENHO,
  SECOES_DO_DESEMPENHO,
  type ScopeQueryVerb,
  type ScopeSubject,
} from "@/graph/scope-contract";
import { lerBusca } from "@/graph/busca";
import type { Candidate } from "./identity";
import { readStageClarification, type StageClarification } from "@/graph/query-options";

/**
 * Cliente do `POST /api/agents/scope-query` — a leitura de negócio do Max.
 *
 * A rota está em produção desde 2026-08-28 (contractmaker#439). Este arquivo é
 * o consumidor que faltava; o contrato e o vetor fixo já estão em
 * `@/graph/scope-contract`.
 *
 * ── O que este cliente NÃO faz, e é o ponto ───────────────────────────────
 *
 * **Não decide escopo, não filtra campo e não conhece papel.** Quem decide o
 * que volta é o servidor: ele refaz o vínculo telefone→sujeito, aplica
 * `dealScopeWhere`/`proposalScopeWhere` no `where`, e PROJETA por tipo de
 * sujeito. Reimplementar qualquer pedaço disso aqui criaria a segunda
 * autoridade que diverge em silêncio — o modo de falha que `docs/max.md` §11.5
 * descreve.
 *
 * O `phone` vai junto do `subject` de propósito: o Max **não é acreditado** a
 * afirmar quem é a pessoa. Divergência entre os dois é 403 no servidor, e aqui
 * vira `null`.
 */

export interface ResultadoDeLeitura {
  items: unknown[];
  truncated: boolean;
  nextCursor?: string;
  clarification?: StageClarification;
  /** Só `template.decisions`: modelos sem relatório de regras ("não medidos", nunca "sem pendência"). */
  naoMedidos?: number;
  /**
   * Só `document.send`: por que NÃO houve arquivo (`items` vazio). Texto cru do servidor, SEM validar aqui:
   * quem conhece o conjunto fechado é `documentos.ts` (R54). Ausente com `items` vazio = negado ou sujeito
   * que não é usuário (o servidor não distingue de propósito).
   */
  motivo?: string;
}

/**
 * O teto de rede de cada verbo. Todos pelo comum (8 s), menos o que o servidor faz demorar de verdade.
 * `document.send` monta o arquivo (PDF, ZIP de certidões) dentro da própria chamada, e 8 s cortava
 * exatamente o envio que o servidor ia concluir; o teto é 30 s porque a function do motor tem
 * `maxDuration` 60 (ver `IMOBPRO_DOCUMENT_SEND_TIMEOUT_MS`).
 */
export function timeoutDaLeitura(verb: ScopeQueryVerb): number {
  return verb === "document.send" ? IMOBPRO_DOCUMENT_SEND_TIMEOUT_MS : IMOBPRO_TIMEOUT_MS;
}

/**
 * `null` é resultado NORMAL e fail-closed: telefone que não resolve, sujeito
 * que não confere, org fora do ar, 5xx, timeout.
 *
 * Quem chama transforma isso em "não consegui consultar agora" — nunca em
 * lista vazia apresentada como fato, que seria mentir para a pessoa sobre a
 * carteira dela.
 */
export async function consultarEscopo(params: {
  orgId: string;
  rawPhone: string;
  subject: ScopeSubject;
  verb: ScopeQueryVerb;
  args?: Record<string, unknown>;
}): Promise<ResultadoDeLeitura | null> {
  if (!executableTool(params.verb,undefined,params.orgId)) return null;
  const execution = currentExecution();
  if (execution && (execution.context.orgId !== params.orgId || contentDigest(execution.context.subject) !== contentDigest(params.subject))) throw new Error("execution_tenant_mismatch");
  runEvent("tool.started", params.verb);
  if (currentExecution()?.context.mode === "simulation") { runEvent("tool.simulated", params.verb); return { items: [], truncated: false }; }
  const org = await orgById(params.orgId);
  if (!org) return null;
  const e164 = normalizeBrPhone(params.rawPhone);
  if (!e164) return null;

  try {
    const res = await fetchWithTimeout(
      `${imobproBase()}/api/agents/scope-query`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${org.apiToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          verb: params.verb,
          subject: params.subject,
          phone: e164,
          args: argsParaOServidor(params.args, params.verb, params.subject),
        }),
      },
      timeoutDaLeitura(params.verb)
    );

    if (!res.ok) {
      // 403 é "o sujeito não confere com o telefone" — o servidor recusando
      // uma afirmação que o Max não podia fazer. Merece log alto: ou é bug de
      // resolução de identidade, ou é o sinal de ataque que o 403 existe para
      // não esconder.
      console.warn(
        `[scope] ${params.verb} ${res.status} na org ${params.orgId}`
      );
      return null;
    }

    const r = (await res.json()) as { items?: unknown; truncated?: unknown; nextCursor?: unknown; clarification?: unknown; naoMedidos?: unknown; motivo?: unknown };
    if (r.clarification !== undefined) {
      const clarification = readStageClarification(r.clarification);
      if (params.verb !== "deal.list" || !clarification || !Array.isArray(r.items) || r.items.length !== 0) return null;
      runEvent("tool.needs_input", params.verb, { field: "estado", optionCount: clarification.options.length });
      return { items: [], truncated: false, clarification };
    }
    if (!Array.isArray(r.items)) return null;
    // `document.send`: `motivo` ausente OU string; qualquer outro tipo (null, número) é resposta fora do contrato.
    if (params.verb === "document.send" && r.motivo !== undefined && typeof r.motivo !== "string") return null;
    runEvent("tool.completed", params.verb, { count: r.items.length, truncated: r.truncated === true });
    return { items: descartarSeVazou(r.items, params.subject.kind, params.verb), truncated: r.truncated === true, ...(typeof r.nextCursor === "string" ? { nextCursor: r.nextCursor } : {}), ...(Number.isInteger(r.naoMedidos) && (r.naoMedidos as number) >= 0 ? { naoMedidos: r.naoMedidos as number } : {}), ...(params.verb === "document.send" && typeof r.motivo === "string" ? { motivo: r.motivo } : {}) };
  } catch (err) {
    console.warn(
      `[scope] ${params.verb} falhou na org ${params.orgId}:`,
      err instanceof Error ? err.message : String(err)
    );
    return null;
  }
}

/**
 * Os argumentos do modelo, sem o que ele preencheu "por preencher".
 *
 * O nano manda o filtro opcional VAZIO em vez de omiti-lo
 * (`{"estado":"","limite":10}`, 12 de 12 tentativas em 2026-10-06), e o
 * `bodySchema` do servidor recusa `estado: ""` (`min(1)`) com 400 — o pedido
 * inteiro cai e o Max responde "não consegui" para a pergunta mais básica.
 * Vazio aqui significa "sem filtro", que é o que a pessoa pediu. Pelo mesmo
 * motivo, `limite` que não é inteiro positivo (nem o "5" em texto) some (o servidor aplica o padrão).
 *
 * Só LIMPA: não inventa valor. A única checagem de domínio é a do `estado` de
 * PROPOSTA: lá o servidor não recusa valor inventado ("todas", "pendente"),
 * devolve lista vazia — e "você não tem propostas" seria mentira. Fora da
 * lista, o filtro some e a pessoa recebe todas. O `estado` de negócio é nome
 * de etapa (texto livre por org) e segue intocado.
 */
/**
 * Chaves que cada verbo de lista fechada aceita do modelo/despachante (verbos de proposta e `desempenho.get`). Verbo
 * fora daqui: sem lista (comportamento antigo).
 *
 * `desempenho.get`: o zod da rota do ContractMaker não é estrito e descarta em silêncio o que não conhece (a
 * consulta voltaria vazia, lida como "não tenho metas"), e valor de chave que ele conhece fora da forma é 400. Só
 * `secao`, `mes` e `indicador` seguem; `filtro`, `cursor`, `limite`, `mais`, `corretorId` e o resto somem.
 */
const ARGS_POR_VERBO: Partial<Record<ScopeQueryVerb, readonly string[]>> = {
  "proposal.list": ["estado", "limite"],
  "proposal.detail": ["proposta_id"],
  "desempenho.get": ["secao", "mes", "indicador"],
};

export function limparArgs(
  args: Record<string, unknown> | undefined,
  verb?: ScopeQueryVerb
): Record<string, unknown> {
  const limpos: Record<string, unknown> = {};
  // Verbos de proposta levam SÓ o que a tool declara. O despacho não impõe o
  // `additionalProperties:false` do schema da tool, e o `bodySchema` do servidor
  // recusa (400) valor fora da forma em chaves que ele conhece (`filtro` fora do
  // enum, `cursor` > 512, `blocos`...): um campo "por preencher" do modelo derrubava a
  // consulta inteira, que voltava como `falha_na_consulta`.
  const permitidas = verb ? ARGS_POR_VERBO[verb] : undefined;
  for (const [chave, valor] of Object.entries(args ?? {})) {
    if (permitidas && !permitidas.includes(chave)) continue;
    if (valor === null || valor === undefined) continue;
    // `estado` é string no servidor (`z.string().min(1)`); lista/objeto/número do modelo seria 400.
    if (chave === "estado" && typeof valor !== "string") continue;
    if (chave === "limite") {
      if (Number.isInteger(valor) && (valor as number) > 0) limpos[chave] = valor;
      continue;
    }
    // Só o `deal.list` conhece `busca`; o termo vai aparado e cortado em 80 (vazio some).
    if (chave === "busca") {
      const termo = lerBusca(valor);
      if (termo && (!verb || verb === "deal.list")) limpos[chave] = termo;
      continue;
    }
    // `desempenho.get`: o zod da rota recusa (400) seção fora do enum e mês que não é `YYYY-MM`, e derrubaria a consulta
    // inteira; o que não está no contrato some e o servidor assume o padrão (metas, check-in e combinados do mês corrente).
    if (chave === "secao") {
      if (typeof valor === "string" && (SECOES_DO_DESEMPENHO as readonly string[]).includes(valor.trim())) limpos[chave] = valor.trim();
      continue;
    }
    if (chave === "mes") {
      if (typeof valor === "string" && MES_DO_DESEMPENHO.test(valor.trim())) limpos[chave] = valor.trim();
      continue;
    }
    if (chave === "indicador") {
      const t = typeof valor === "string" ? valor.trim().slice(0, INDICADOR_DO_DESEMPENHO_MAX).trim() : "";
      if (t) limpos[chave] = t;
      continue;
    }
    if (typeof valor === "string") {
      const t = valor.trim();
      if (t) limpos[chave] = t;
      continue;
    }
    limpos[chave] = valor;
  }
  if (verb?.startsWith("proposal.") && typeof limpos.estado === "string") {
    const estado = limpos.estado.toLowerCase().replace(/\s+/g, "_");
    if ((ESTADOS_DE_PROPOSTA as readonly string[]).includes(estado)) limpos.estado = estado;
    else delete limpos.estado;
  }
  return limpos;
}

/**
 * `limparArgs` + a regra do sujeito: o corretor comissionado NUNCA manda `busca` ao CM (a projeção dele não
 * tem título nem cliente, e o termo é dado da conversa). Este é o único funil de saída do `scope-query`, então
 * a trava mora aqui e vale mesmo para um chamador que a esqueça.
 */
function argsParaOServidor(
  args: Record<string, unknown> | undefined,
  verb: ScopeQueryVerb,
  subject: ScopeSubject
): Record<string, unknown> {
  const limpos = limparArgs(args, verb);
  if (subject.kind === "broker") delete limpos.busca;
  return limpos;
}

/** O `subject` que o servidor vai reconferir, derivado da identidade do turn. */
export function subjectDe(identity: Candidate): ScopeSubject {
  return identity.kind === "user"
    ? { kind: "user", userId: identity.userId }
    : { kind: "broker", splitRecipientId: identity.splitRecipientId };
}

/**
 * Rede de segurança de defesa em profundidade — regra 5 da governança.
 *
 * A projeção que vale é a do SERVIDOR, e esta função **não a substitui**: ela
 * não sabe o que deveria vir, só o que nunca pode vir. Existe porque o custo
 * de errar aqui é assimétrico: se o ImobPro regredir a projeção, o campo
 * proibido chega, entra no prompt e o modelo pode repeti-lo — e nenhum teste
 * deste repo pegaria, porque todos mockam a resposta.
 *
 * Descarta a linha inteira em vez de podar o campo. Podar produziria um item
 * meio-certo que parece correto no log; descartar produz uma ausência que
 * alguém investiga. E o `console.error` é deliberadamente alto: se isto
 * disparar, a projeção do outro lado quebrou.
 */
export function descartarSeVazou(
  items: unknown[],
  kind: "user" | "broker",
  /** O verbo da consulta: acrescenta os campos proibidos DELE (`CAMPOS_PROIBIDOS_POR_VERBO`). Sem verbo, só a lista geral. */
  verb?: ScopeQueryVerb
): unknown[] {
  if (kind !== "broker") return items;
  const proibidos: readonly string[] = [...CAMPOS_PROIBIDOS_AO_BROKER, ...((verb && CAMPOS_PROIBIDOS_POR_VERBO[verb]) || [])];
  /**
   * Varre em PROFUNDIDADE, não só o topo.
   *
   * A projeção de hoje é plana, então a varredura rasa bastaria — mas esta
   * função existe justamente para pegar regressão do servidor que ela não pode
   * prever, e `deal.detail`/`proposal.detail` (PR 6b) são os verbos mais
   * propensos a aninhar dado de cliente sob um sub-objeto. Rasa, ela passaria
   * a mentir exatamente quando começasse a importar.
   */
  const achaProibido = (v: unknown): string[] => {
    if (!v || typeof v !== "object") return [];
    if (Array.isArray(v)) return v.flatMap(achaProibido);
    const aqui = proibidos.filter((c) => Object.hasOwn(v, c));
    return [...aqui, ...Object.values(v).flatMap(achaProibido)];
  };

  return items.filter((it) => {
    if (!it || typeof it !== "object") return true;
    const vazou = achaProibido(it);
    if (vazou.length > 0) {
      console.error(
        `[scope] REGRESSÃO DE PROJEÇÃO: item do broker trouxe ${vazou.join(", ")} — descartado`
      );
      return false;
    }
    return true;
  });
}
