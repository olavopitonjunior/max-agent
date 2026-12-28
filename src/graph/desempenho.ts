import { consultarEscopo } from "@/lib/scope";
import { limpo } from "./documentos";
import type { SecaoDoDesempenho } from "./scope-contract";

/**
 * `desempenho.get` (fatia 6c, entrega 2, par do contractmaker `docs/max.md` §12.6): o Desempenho da PRÓPRIA pessoa
 * (metas do mês, check-in da semana, combinados do 1:1, posição no ranking) e, só para quem lidera, a lista do time.
 *
 * SÓ LEITURA. O texto sai deste módulo, montado por CÓDIGO a partir de `items[0]` (nenhuma chamada de modelo): o
 * modelo não faz conta, não escolhe a pessoa gramatical nem repete o que o texto não escreve.
 *
 * ── Projeção por AUSÊNCIA (regra 5) ────────────────────────────────────────────────────────────────────────────
 * A projeção que vale é a do servidor; aqui o item é LIDO campo a campo (o que o contrato não descreve não passa,
 * chave nova e benigna é descartada) e dois nomes derrubam a resposta inteira (`null`, que vira
 * `falha_na_consulta`): `anotacaoReservada` em qualquer nível (nota reservada do gestor) e `linhas` fora de
 * `metas` (lista de colegas no ranking ou no time). O ranking sai como posição, total e o próprio número, nunca
 * nome ou valor de colega. A seção `time` só existe no texto se a resposta a trouxer.
 *
 * ── Dado ausente não é zero ────────────────────────────────────────────────────────────────────────────────────
 * "Sem resposta" no check-in é `valor: null` e sai como "Sem resposta ainda", nunca 0. O indicador informado pela
 * pessoa nunca é somado ao contado: o texto não faz conta entre check-in e metas.
 *
 * `chave` (pergunta do check-in), `ref` (combinado, liderado) e `podeConcluir`/`podeLembrar` ficam no objeto lido,
 * para os resumos de escrita (Tarefa 10), e NUNCA no texto.
 */

export const ESTADOS_DE_CHECKIN = ["pendente", "respondido", "dispensado", "sem_resposta", "sem_checkin"] as const;
export type EstadoDeCheckin = (typeof ESTADOS_DE_CHECKIN)[number];

export const ESTADOS_DE_COMBINADO = ["aberto", "atrasado", "feito"] as const;
export type EstadoDeCombinado = (typeof ESTADOS_DE_COMBINADO)[number];

export interface MetaLida {
  indicador: string;
  unidade: "quantidade" | "reais";
  alvo: number;
  feito: number;
  falta: number;
  estimado: boolean;
}

export interface PerguntaDeCheckinLida {
  /** O que o agente devolve em `desempenho.checkin.responder`. Nunca no texto. */
  chave: string;
  nome: string;
  pergunta: string;
  /** `null` = sem resposta (nunca 0). */
  valor: number | null;
}

export interface CombinadoLido {
  /** O que o agente devolve em `desempenho.combinado.concluir`. Nunca no texto. */
  ref: string;
  texto: string;
  prazo: string;
  estado: EstadoDeCombinado;
  podeConcluir: boolean;
}

export interface RankingLido {
  mes: string;
  indicador: string;
  posicao: number;
  de: number;
  meuValor: number;
  estimado: boolean;
}

export interface LiderLido {
  /** O `corretorId` de `lembrar` e `agendar`. Nunca no texto. */
  ref: string;
  nome: string;
  checkinAberto: boolean;
  podeLembrar: boolean;
}

export interface DesempenhoLido {
  metas?: { mes: string; linhas: MetaLida[] };
  checkin?: {
    estado: EstadoDeCheckin;
    aberto: boolean;
    periodoInicio: string | null;
    periodoFim: string | null;
    fechaEm: string | null;
    perguntas: PerguntaDeCheckinLida[];
  };
  combinados?: CombinadoLido[];
  ranking?: RankingLido | { semDados: true };
  time?: LiderLido[];
}

const ehObjeto = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const textoNaoVazio = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
const numeroFinito = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const naoNegativo = (v: unknown): v is number => numeroFinito(v) && v >= 0;
const inteiroPositivo = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 1;
const MES = /^\d{4}-(0[1-9]|1[0-2])$/;
const DIA = /^\d{4}-\d{2}-\d{2}$/;
const diaOuNulo = (v: unknown): v is string | null => v === null || (typeof v === "string" && DIA.test(v));
const instanteOuNulo = (v: unknown): v is string | null =>
  v === null || (typeof v === "string" && !Number.isNaN(new Date(v).getTime()));

/**
 * `anotacaoReservada` em qualquer nível, ou `linhas` fora de `metas`: o servidor nunca manda, e se mandar a
 * projeção quebrou do outro lado (a resposta inteira é descartada, nada é repassado).
 */
function temCampoProibido(v: unknown, pai: string | null = null): boolean {
  if (Array.isArray(v)) return v.some((x) => temCampoProibido(x, pai));
  if (!ehObjeto(v)) return false;
  return Object.entries(v).some(([chave, valor]) => {
    if (chave === "anotacaoReservada") return true;
    if (chave === "linhas" && pai !== "metas") return true;
    return temCampoProibido(valor, chave);
  });
}

function lerMetas(v: unknown): DesempenhoLido["metas"] | null {
  if (!ehObjeto(v) || typeof v.mes !== "string" || !MES.test(v.mes) || !Array.isArray(v.linhas)) return null;
  const linhas: MetaLida[] = [];
  for (const l of v.linhas) {
    if (!ehObjeto(l) || !textoNaoVazio(l.indicador)) return null;
    if (l.unidade !== "quantidade" && l.unidade !== "reais") return null;
    if (!(naoNegativo(l.alvo) && naoNegativo(l.feito) && naoNegativo(l.falta) && typeof l.estimado === "boolean")) return null;
    linhas.push({ indicador: l.indicador, unidade: l.unidade, alvo: l.alvo, feito: l.feito, falta: l.falta, estimado: l.estimado });
  }
  return { mes: v.mes, linhas };
}

function lerCheckin(v: unknown): DesempenhoLido["checkin"] | null {
  if (!ehObjeto(v) || !ESTADOS_DE_CHECKIN.includes(v.estado as EstadoDeCheckin) || typeof v.aberto !== "boolean") return null;
  if (!(diaOuNulo(v.periodoInicio) && diaOuNulo(v.periodoFim) && instanteOuNulo(v.fechaEm) && Array.isArray(v.perguntas))) return null;
  const perguntas: PerguntaDeCheckinLida[] = [];
  for (const q of v.perguntas) {
    if (!ehObjeto(q) || !textoNaoVazio(q.chave) || !textoNaoVazio(q.nome) || typeof q.pergunta !== "string") return null;
    if (q.valor !== null && !(typeof q.valor === "number" && Number.isInteger(q.valor) && q.valor >= 0)) return null;
    perguntas.push({ chave: q.chave, nome: q.nome, pergunta: q.pergunta, valor: q.valor });
  }
  return {
    estado: v.estado as EstadoDeCheckin,
    aberto: v.aberto,
    periodoInicio: v.periodoInicio,
    periodoFim: v.periodoFim,
    fechaEm: v.fechaEm,
    perguntas,
  };
}

function lerCombinados(v: unknown): CombinadoLido[] | null {
  if (!Array.isArray(v)) return null;
  const lista: CombinadoLido[] = [];
  for (const c of v) {
    if (!ehObjeto(c) || !textoNaoVazio(c.ref) || typeof c.texto !== "string" || typeof c.prazo !== "string" || !DIA.test(c.prazo)) return null;
    if (!ESTADOS_DE_COMBINADO.includes(c.estado as EstadoDeCombinado) || typeof c.podeConcluir !== "boolean") return null;
    lista.push({ ref: c.ref, texto: c.texto, prazo: c.prazo, estado: c.estado as EstadoDeCombinado, podeConcluir: c.podeConcluir });
  }
  return lista;
}

function lerRanking(v: unknown): DesempenhoLido["ranking"] | null {
  if (!ehObjeto(v)) return null;
  if (v.semDados === true) return { semDados: true };
  if (typeof v.mes !== "string" || !MES.test(v.mes) || !textoNaoVazio(v.indicador)) return null;
  if (!(inteiroPositivo(v.posicao) && inteiroPositivo(v.de) && v.posicao <= v.de && numeroFinito(v.meuValor) && typeof v.estimado === "boolean")) return null;
  return { mes: v.mes, indicador: v.indicador, posicao: v.posicao, de: v.de, meuValor: v.meuValor, estimado: v.estimado };
}

function lerTime(v: unknown): LiderLido[] | null {
  if (!Array.isArray(v)) return null;
  const lista: LiderLido[] = [];
  for (const p of v) {
    if (!ehObjeto(p) || !textoNaoVazio(p.ref) || typeof p.nome !== "string") return null;
    if (typeof p.checkinAberto !== "boolean" || typeof p.podeLembrar !== "boolean") return null;
    lista.push({ ref: p.ref, nome: p.nome, checkinAberto: p.checkinAberto, podeLembrar: p.podeLembrar });
  }
  return lista;
}

/** Lê UM item (`items[0]`) pelo contrato; `null` = fora do contrato (a resposta inteira vira falha). */
export function lerDesempenho(item: unknown): DesempenhoLido | null {
  if (!ehObjeto(item) || temCampoProibido(item)) return null;
  const lido: DesempenhoLido = {};
  if (item.metas !== undefined) {
    const m = lerMetas(item.metas);
    if (!m) return null;
    lido.metas = m;
  }
  if (item.checkin !== undefined) {
    const c = lerCheckin(item.checkin);
    if (!c) return null;
    lido.checkin = c;
  }
  if (item.combinados !== undefined) {
    const c = lerCombinados(item.combinados);
    if (!c) return null;
    lido.combinados = c;
  }
  if (item.ranking !== undefined) {
    const r = lerRanking(item.ranking);
    if (!r) return null;
    lido.ranking = r;
  }
  if (item.time !== undefined) {
    const t = lerTime(item.time);
    if (!t) return null;
    lido.time = t;
  }
  return lido;
}

// ─── Render (WhatsApp) ──────────────────────────────────────────────────────

/** Vazio, módulo desligado, sem permissão e fora da janela chegam iguais (`{items:[]}`): o texto não os distingue. */
export const SEM_DESEMPENHO = "Não encontrei metas nem check-in para você.";

const FUSO = "America/Sao_Paulo";
const MESES = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];

/** "2026-12" -> "dezembro de 2026". */
function rotuloDoMes(mes: string): string {
  const [ano, m] = mes.split("-");
  return `${MESES[Number(m) - 1]} de ${ano}`;
}

/** "2026-12-21" -> "21/12" (dia civil, sem fuso). */
function diaMes(dia: string): string {
  const [, m, d] = dia.split("-");
  return `${d}/${m}`;
}

/** Instante ISO -> "28/12 às 12:00", no horário de Brasília. */
function instanteLocal(iso: string): string {
  const d = new Date(iso);
  const dia = d.toLocaleDateString("pt-BR", { timeZone: FUSO, day: "2-digit", month: "2-digit" });
  const hora = d.toLocaleTimeString("pt-BR", { timeZone: FUSO, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  return `${dia} às ${hora}`;
}

const numero = (n: number): string => n.toLocaleString("pt-BR", { maximumFractionDigits: 2 });
const reais = (n: number): string => `R$ ${n.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const valorDaUnidade = (n: number, unidade: MetaLida["unidade"]): string => (unidade === "reais" ? reais(n) : numero(n));

function blocoDeMetas(m: NonNullable<DesempenhoLido["metas"]>): string {
  if (m.linhas.length === 0) return `Metas: você não tem metas definidas para ${rotuloDoMes(m.mes)}.`;
  const linhas = m.linhas.map((l) => {
    const nota = l.falta > 0 ? `faltam ${valorDaUnidade(l.falta, l.unidade)}${l.estimado ? ", valor estimado" : ""}` : `meta batida${l.estimado ? ", valor estimado" : ""}`;
    return `- ${limpo(l.indicador)}: ${valorDaUnidade(l.feito, l.unidade)} de ${valorDaUnidade(l.alvo, l.unidade)} (${nota})`;
  });
  return [`Metas de ${rotuloDoMes(m.mes)}:`, ...linhas].join("\n");
}

function blocoDeCheckin(c: NonNullable<DesempenhoLido["checkin"]>): string {
  if (c.estado === "sem_checkin") return "Check-in: não há check-in aberto para você nesta semana.";
  const periodo = c.periodoInicio && c.periodoFim ? ` (${diaMes(c.periodoInicio)} a ${diaMes(c.periodoFim)})` : "";
  const cabeca = `Check-in da semana${periodo}:`;
  if (c.estado === "respondido") return `${cabeca} já respondido.`;
  if (c.estado === "dispensado") return `${cabeca} dispensado.`;
  if (c.estado === "sem_resposta") return `${cabeca} fechou sem resposta.`;
  // pendente
  if (!c.aberto) return `${cabeca} ainda não respondido, mas a janela já fechou.`;
  const prazo = c.fechaEm ? `, fecha em ${instanteLocal(c.fechaEm)}` : "";
  const perguntas = c.perguntas.map((q) => {
    const resposta = q.valor === null ? "Sem resposta ainda." : `Resposta: ${numero(q.valor)}.`;
    const pergunta = limpo(q.pergunta);
    return `- ${limpo(q.nome)}: ${pergunta ? `${pergunta} ` : ""}${resposta}`;
  });
  return [`${cabeca} ainda não respondido${prazo}.`, ...perguntas].join("\n");
}

const ESTADO_DO_COMBINADO: Record<EstadoDeCombinado, string> = { aberto: "em aberto", atrasado: "atrasado", feito: "feito" };

function blocoDeCombinados(lista: CombinadoLido[]): string {
  if (lista.length === 0) return "Combinados do 1:1: você não tem nenhum combinado em aberto.";
  const linhas = lista.map((c) => `- ${limpo(c.texto)} (prazo ${diaMes(c.prazo)}, ${ESTADO_DO_COMBINADO[c.estado]})`);
  return ["Combinados do 1:1:", ...linhas].join("\n");
}

/** Só posição, total e o próprio número: nunca nome, linha nem valor de colega. */
function blocoDeRanking(r: NonNullable<DesempenhoLido["ranking"]>, metas: DesempenhoLido["metas"]): string {
  if ("semDados" in r) return "Ainda não há ranking com dados para você.";
  // O ranking não traz a unidade: se o mesmo indicador está nas metas da resposta, vale a unidade de lá.
  const unidade = metas?.linhas.find((l) => l.indicador === r.indicador)?.unidade ?? "quantidade";
  const estimado = r.estimado ? " (valor estimado)" : "";
  return `Ranking de ${limpo(r.indicador)} em ${rotuloDoMes(r.mes)}: você está em ${r.posicao}º de ${r.de}, com ${valorDaUnidade(r.meuValor, unidade)}${estimado}.`;
}

function blocoDoTime(time: LiderLido[]): string {
  if (time.length === 0) return "Não há liderados no seu alcance.";
  const linhas = time.map((p) => `- ${limpo(p.nome) || "Sem nome"}${p.checkinAberto ? " (check-in pendente)" : ""}`);
  return ["Seu time:", ...linhas].join("\n");
}

/**
 * Último bloco do resumo quando há metas, check-in ou combinados: sem ele o modelo trata as frases de vazio como
 * falta de dado e pergunta mês ou semana (medido em produção).
 */
export const FECHO_DO_DESEMPENHO = "Estes são todos os dados de Desempenho desta pessoa agora; não é preciso informar mês, semana ou período.";

/** O que a pessoa pediu (os args já limpos de `desempenho.get`): é o que decide a frase quando não há nada a mostrar. */
export type PedidoDeDesempenho = { secao?: SecaoDoDesempenho; mes?: string };

/** Pediu o time e a resposta não traz `time`: o servidor só o manda a quem lidera. */
export const SEM_TIME = "Você não acompanha ninguém por aqui, então não há time para mostrar.";

/**
 * A frase de "nada a mostrar", pelo que foi PEDIDO: o time de quem não lidera e um mês sem dados não são "não
 * encontrei metas nem check-in", que não responde a nenhuma das duas perguntas.
 */
export function semDesempenho(pedido?: PedidoDeDesempenho): string {
  if (pedido?.secao === "time") return SEM_TIME;
  if (pedido?.mes && MES.test(pedido.mes)) return `Não encontrei dados de ${rotuloDoMes(pedido.mes)} para você.`;
  return SEM_DESEMPENHO;
}

/**
 * O resumo do Desempenho para a conversa: PT-BR, sem negrito (`**`), sem id, sem ref, só as seções que vieram, na
 * ordem do contrato (metas, check-in, combinados, ranking, time). Recebe o item JÁ lido por `lerDesempenho`.
 * Item sem seção nenhuma vira a frase de `semDesempenho(pedido)`; `secao: "time"` sem `time` na resposta diz que a
 * pessoa não acompanha ninguém (nunca "sem metas").
 */
export function renderDesempenho(d: DesempenhoLido, pedido?: PedidoDeDesempenho): string {
  const blocos: string[] = [];
  if (d.metas) blocos.push(blocoDeMetas(d.metas));
  if (d.checkin) blocos.push(blocoDeCheckin(d.checkin));
  if (d.combinados) blocos.push(blocoDeCombinados(d.combinados));
  if (d.ranking) blocos.push(blocoDeRanking(d.ranking, d.metas));
  if (d.time) blocos.push(blocoDoTime(d.time));
  else if (pedido?.secao === "time") blocos.push(SEM_TIME);
  if (blocos.length === 0) return semDesempenho(pedido);
  // O fecho diz ao modelo que as seções vazias acima são respostas completas, e não pedem mês nem semana.
  // Só vale sem `secao` ou com "ranking" (a leitura padrão soma metas, check-in e combinados): com outra seção o servidor
  // lê só aquela, e "todos os dados" seria falso.
  if ((d.metas || d.checkin || d.combinados) && (!pedido?.secao || pedido.secao === "ranking")) blocos.push(FECHO_DO_DESEMPENHO);
  return blocos.join("\n\n");
}

/**
 * A leitura do Desempenho da PRÓPRIA pessoa, reutilizável (os resumos de escrita da Tarefa 10 leem o check-in, os
 * combinados e o time por aqui). `ok: true` com `desempenho: null` = sem dado (lista vazia: negado, módulo desligado,
 * sem permissão ou fora da janela chegam iguais); `ok: false` = o servidor não respondeu ou respondeu fora do
 * contrato. Só usuário da plataforma: o sujeito é sempre `{ kind: "user", userId }`.
 */
export async function buscarDesempenho(params: {
  orgId: string;
  rawPhone: string;
  userId: string;
  args?: { secao?: SecaoDoDesempenho; mes?: string; indicador?: string };
}): Promise<{ ok: true; desempenho: DesempenhoLido | null } | { ok: false }> {
  const r = await consultarEscopo({
    orgId: params.orgId,
    rawPhone: params.rawPhone,
    subject: { kind: "user", userId: params.userId },
    verb: "desempenho.get",
    args: params.args ?? {},
  });
  if (!r) return { ok: false };
  if (r.items.length === 0) return { ok: true, desempenho: null };
  const lido = lerDesempenho(r.items[0]);
  if (!lido) {
    // Sem o conteúdo do item no log: é dado da pessoa e de colegas.
    console.error(`[desempenho] desempenho.get fora do contrato na org ${params.orgId}`);
    return { ok: false };
  }
  return { ok: true, desempenho: lido };
}
