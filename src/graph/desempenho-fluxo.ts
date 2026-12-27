import { nomeDoAgente } from "@/lib/deploy-profile";
import type { VerboDeDesempenho } from "@/lib/acao";
import type { ContextoDoTurno, DepsDoFluxo, PassoDoFluxo } from "./fluxos";
import type { CombinadoLido, DesempenhoLido, LiderLido, PerguntaDeCheckinLida } from "./desempenho";
import type { SecaoDoDesempenho } from "./scope-contract";
import { limpo } from "./documentos";
import { lerConfirmacao, normalizar } from "./tools";

/**
 * Desempenho pelo WhatsApp, a ESCRITA (fatia 6c, entrega 2, par do contractmaker `docs/max.md` §18.15).
 *
 * Quatro verbos: responder o check-in da semana, lembrar um liderado do check-in, agendar o 1:1 e marcar um
 * combinado como feito. Mesmo desenho do fluxo de atividades (`atividades.ts`): o modelo só PEDE (a tool nomeia o
 * indicador, a pessoa ou o combinado); quem conduz é este fluxo determinístico. Lê o Desempenho (`desempenho.get`),
 * casa o que a pessoa disse com um item da LEITURA, monta o resumo por CÓDIGO (nenhuma chamada de modelo), espera o
 * "SIM" e só então chama o verbo, com a `messageId` do "SIM" como `x-idempotency-key`.
 *
 * ── Regras que este módulo mantém ──────────────────────────────────────────────────────────────────────────────
 *  - Só o "SIM" grava. QUALQUER outra resposta cancela e avisa que nada foi alterado.
 *  - Quem age é sempre a própria pessoa (o sujeito do turn). Só `lembrar` e `agendar` levam `corretorId`, e ele sai
 *    do `ref` de um item da seção `time` da leitura, nunca de texto livre. O `ref`/`chave` nunca vai ao texto.
 *  - Dois liderados que casam com o que a pessoa disse (mesmo primeiro nome): PERGUNTA qual, nunca escolhe.
 *  - Agendar em dia/hora que já passou é recusado ANTES do resumo, com a pergunta de volta.
 *  - Nada aqui diz "cobrança": ao gestor o resumo diz "lembrar"; ao liderado só chega o aviso do sistema.
 *  - Não há "Desfazer" pelo WhatsApp: o check-in se corrige respondendo de novo; o 1:1 e o combinado se desfazem na tela.
 *
 * ── Idempotência ───────────────────────────────────────────────────────────────────────────────────────────────
 * A chave é a `messageId` do "SIM" (cada "SIM" novo tem id novo; a reentrega do MESMO "SIM" pela Meta é barrada na
 * entrada, antes do grafo). O servidor guarda a resposta por chave, 4xx inclusive: por isso uma recusa limpa o
 * fluxo (o pedido seguinte nasce com outro "SIM" e outra chave) e só a resposta INCERTA (sem resposta, 5xx,
 * `em_andamento`) mantém a chave, para o próximo "SIM" repetir o MESMO pedido sem duplicá-lo.
 */

export interface FluxoDesempenho {
  kind: "desempenho";
  /** `resumo`: o próximo SIM só reapresenta. `confirmacao`: o SIM escreve. */
  etapa: "resumo" | "confirmacao";
  verbo: VerboDeDesempenho;
  /** Os args do verbo, exatamente como o servidor os espera (já validados e resolvidos pela leitura). */
  args: Record<string, unknown>;
  /** O texto do resumo mostrado (para reapresentar). */
  resumo: string;
  /** Texto legível do alvo para a frase final: nome da pessoa, texto do combinado ou os indicadores. Sem id. */
  alvo: string;
  /** Quando (agendar): "30/12 às 10h". */
  quando?: string;
  chave?: { verbo: string; valor: string };
  /** responder: quando o check-in lido fecha (ms). Os args não levam a semana; o servidor usa a do momento do SIM. */
  fechaEm?: number;
  atualizadoEm: number;
}

type Resposta = Extract<PassoDoFluxo, { reply: string }>;

function resposta(f: FluxoDesempenho | null, reply: string, evento: string): Resposta {
  return { fluxo: f, reply, evento };
}

// ─── Textos fixos ─────────────────────────────────────────────────────────

export const textoDesempenhoNaoLiberado = (): string =>
  `Usar o Desempenho pelo ${nomeDoAgente()} não está liberado para você. Nada foi alterado; faça pela tela de Desempenho do sistema.`;
export const TEXTO_DESEMPENHO_SEM_VERIFICAR = "Não consegui validar sua permissão agora. Nada foi alterado; tente de novo em instantes.";
export const TEXTO_DESEMPENHO_SEM_LEITURA = "Não consegui consultar o seu Desempenho agora. Nada foi alterado; tente de novo em instantes.";
export const TEXTO_DESEMPENHO_CONFERIR =
  "Responda SIM para eu conferir o pedido anterior antes de começar outro. Ele pode já ter sido registrado; não vou repetir a escrita.";
export const TEXTO_DESEMPENHO_INCERTO = "Ainda não confirmei o resultado. Responda SIM para verificar o mesmo pedido, sem repeti-lo.";
export const TEXTO_DESEMPENHO_CANCELADO = "Cancelei: nada foi alterado. Se ainda quiser, é só pedir de novo.";
/** O SIM chegou depois do fechamento e havia tentativa anterior sem resposta: pode ter gravado. */
export const TEXTO_DESEMPENHO_FECHOU_SEM_CONFIRMAR =
  "A janela desta semana já fechou e não consegui confirmar se a sua resposta anterior foi registrada. Confira no sistema.";
/** Nenhum canal entregou o lembrete (502 `falha_na_entrega`): desfecho final, o servidor libera a reserva. */
export const TEXTO_DESEMPENHO_LEMBRETE_NAO_ENTREGUE = "Não consegui entregar o lembrete agora. Tente de novo mais tarde.";
/** Falha genérica: nunca expõe código de erro nem id. */
export const TEXTO_DESEMPENHO_FALHA = "O sistema não conseguiu concluir o pedido agora. Nada foi alterado; tente de novo em instantes.";

const PEDE_SIM = "Confirma? Responda SIM; qualquer outra resposta cancela.";

// ─── Utilidades ───────────────────────────────────────────────────────────

/** Minúsculas, sem acento, só letras e dígitos separados por espaço: o que se compara. */
function norm(t: string): string {
  return t.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function texto(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

/** Texto de terceiro (nome, combinado) para o resumo: sem formatação forjada, sem quebra de linha, com teto. */
function curto(t: string, max = 100): string {
  const l = limpo(t);
  return l.length > max ? `${l.slice(0, max - 1)}…` : l;
}

/** Como `limpo`, mas SEM o teto de 280 de `texto()`: a observação é mostrada e gravada inteira (até 500). */
function limpoInteiro(t: string): string {
  return t.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ").replace(/[*_~`]+/g, "").replace(/\s+/g, " ").trim();
}

function listar(nomes: string[]): string {
  const lista = nomes.slice(0, 5);
  const resto = nomes.length - lista.length;
  const base = lista.length <= 1 ? lista.join("") : `${lista.slice(0, -1).join(", ")} ou ${lista[lista.length - 1]}`;
  return resto > 0 ? `${lista.join(", ")} (e mais ${resto})` : base;
}

const FUSO = "America/Sao_Paulo";

/** Agora (ms) → `{ dia: "2026-12-27", hora: "09:41", ano: 2026 }` no horário de Brasília. */
function agoraEmSP(agora: number): { dia: string; hora: string; ano: number } {
  const p = new Intl.DateTimeFormat("en-CA", { timeZone: FUSO, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(new Date(agora))
    .reduce<Record<string, string>>((acc, x) => ((acc[x.type] = x.value), acc), {});
  return { dia: `${p.year}-${p.month}-${p.day}`, hora: `${p.hour}:${p.minute}`, ano: Number(p.year) };
}

const DIA_ISO = /^(\d{4})-(\d{2})-(\d{2})$/;
const HORA = /^([01]\d|2[0-3]):([0-5]\d)$/;

function diaExiste(dia: string): boolean {
  const m = DIA_ISO.exec(dia);
  if (!m) return false;
  const [a, mes, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(a, mes - 1, d));
  return dt.getUTCFullYear() === a && dt.getUTCMonth() === mes - 1 && dt.getUTCDate() === d;
}

/** "2026-12-30" → "30/12" (com o ano quando não é o corrente). */
function diaLegivel(dia: string, anoCorrente: number): string {
  const m = DIA_ISO.exec(dia)!;
  return Number(m[1]) === anoCorrente ? `${m[3]}/${m[2]}` : `${m[3]}/${m[2]}/${m[1]}`;
}

/** "10:00" → "10h"; "10:30" → "10h30". */
function horaLegivel(hora: string): string {
  const [h, m] = hora.split(":");
  return m === "00" ? `${Number(h)}h` : `${Number(h)}h${m}`;
}

// ─── Capability ───────────────────────────────────────────────────────────

/** A política deste turn concede ESTE verbo? Fail-closed: política indisponível = não. */
export function desempenhoPermitido(ctx: Pick<ContextoDoTurno, "policy" | "politicaIndisponivel">, verbo: VerboDeDesempenho): boolean {
  return !ctx.politicaIndisponivel && ctx.policy.includes(verbo);
}

function recusaDePermissao(ctx: Pick<ContextoDoTurno, "politicaIndisponivel">): Resposta {
  return ctx.politicaIndisponivel
    ? resposta(null, TEXTO_DESEMPENHO_SEM_VERIFICAR, "desempenho_politica_indisponivel")
    : resposta(null, textoDesempenhoNaoLiberado(), "desempenho_sem_politica");
}

// ─── Entrada: o pedido vira resumo (ou pergunta) ──────────────────────────

export type PedidoDeEscritaDeDesempenho =
  | { verbo: "desempenho.checkin.responder"; respostas?: unknown; observacao?: unknown }
  | { verbo: "desempenho.checkin.lembrar"; pessoa?: unknown }
  | { verbo: "desempenho.um_a_um.agendar"; pessoa?: unknown; dia?: unknown; hora?: unknown }
  | { verbo: "desempenho.combinado.concluir"; combinado?: unknown };

const VERBO_DA_TOOL: Record<string, VerboDeDesempenho> = {
  responder_checkin: "desempenho.checkin.responder",
  lembrar_checkin: "desempenho.checkin.lembrar",
  agendar_um_a_um: "desempenho.um_a_um.agendar",
  concluir_combinado: "desempenho.combinado.concluir",
};

/** O pedido da tool (nome + args do modelo) → o pedido do fluxo; `null` = não é tool de escrita do Desempenho. */
export function pedidoDeEscritaDeDesempenho(nome: string, args: Record<string, unknown>): PedidoDeEscritaDeDesempenho | null {
  const verbo = Object.hasOwn(VERBO_DA_TOOL, nome) ? VERBO_DA_TOOL[nome] : undefined;
  if (!verbo) return null;
  switch (verbo) {
    case "desempenho.checkin.responder":
      return { verbo, respostas: args.respostas, observacao: args.observacao };
    case "desempenho.checkin.lembrar":
      return { verbo, pessoa: args.pessoa };
    case "desempenho.um_a_um.agendar":
      return { verbo, pessoa: args.pessoa, dia: args.dia, hora: args.hora };
    case "desempenho.combinado.concluir":
      return { verbo, combinado: args.combinado };
  }
}

/** Leitura do Desempenho da própria pessoa, só na seção pedida. Injetada pelo grafo (`buscarDesempenho`). */
export type LerDesempenho = (args: { secao: SecaoDoDesempenho }) => Promise<{ ok: true; desempenho: DesempenhoLido | null } | { ok: false }>;

const SECAO_DO_VERBO: Record<VerboDeDesempenho, SecaoDoDesempenho> = {
  "desempenho.checkin.responder": "checkin",
  "desempenho.checkin.lembrar": "time",
  "desempenho.um_a_um.agendar": "time",
  "desempenho.combinado.concluir": "combinados",
};

export async function iniciarDesempenho(pedido: PedidoDeEscritaDeDesempenho, ctx: ContextoDoTurno, deps: DepsDoFluxo): Promise<Resposta> {
  if (!desempenhoPermitido(ctx, pedido.verbo)) return recusaDePermissao(ctx);

  // O que se resolve sem ler: data do 1:1 (já passada ou inexistente é pergunta, não leitura nem resumo).
  let quando: { dia: string; hora?: string } | null = null;
  if (pedido.verbo === "desempenho.um_a_um.agendar") {
    const q = lerQuando(pedido.dia, pedido.hora, ctx.agora);
    if (!q.ok) return resposta(null, q.reply, "desempenho_pergunta");
    quando = q.quando;
  }

  const ler = deps.desempenho?.ler;
  if (!ler) return resposta(null, TEXTO_DESEMPENHO_SEM_LEITURA, "desempenho_sem_leitura");
  const lido = await ler({ secao: SECAO_DO_VERBO[pedido.verbo] });
  if (!lido.ok) return resposta(null, TEXTO_DESEMPENHO_SEM_LEITURA, "desempenho_sem_leitura");
  const d = lido.desempenho;

  switch (pedido.verbo) {
    case "desempenho.checkin.responder":
      return montarResposta(pedido, d, ctx);
    case "desempenho.checkin.lembrar":
      return montarLembrete(pedido, d, ctx);
    case "desempenho.um_a_um.agendar":
      return montarAgendamento(pedido, d, quando!, ctx);
    case "desempenho.combinado.concluir":
      return montarConclusao(pedido, d, ctx);
  }
}

function abrir(f: Omit<FluxoDesempenho, "kind" | "etapa" | "resumo"> & { frase: string }): Resposta {
  const { frase, ...base } = f;
  const resumo = `${frase} ${PEDE_SIM}`;
  return resposta({ kind: "desempenho", etapa: "confirmacao", resumo, ...base }, resumo, "desempenho_resumo");
}

// ── responder ──

const MAX_RESPOSTAS = 5;
const MAX_OBSERVACAO = 500;

function lerValor(v: unknown): number | null {
  if (typeof v === "number") return Number.isInteger(v) && v >= 0 && v <= 9999 ? v : null;
  if (typeof v === "string" && /^\d{1,4}$/.test(v.trim())) return Number(v.trim());
  return null;
}

function montarResposta(pedido: Extract<PedidoDeEscritaDeDesempenho, { verbo: "desempenho.checkin.responder" }>, d: DesempenhoLido | null, ctx: ContextoDoTurno): Resposta {
  const c = d?.checkin;
  if (!c || c.estado === "sem_checkin") return resposta(null, "Você não tem check-in nesta semana. Nada foi registrado.", "desempenho_sem_checkin");
  if (c.estado === "dispensado") return resposta(null, "Seu check-in desta semana foi dispensado, então não há o que registrar.", "desempenho_checkin_dispensado");
  if (!c.aberto) return resposta(null, "A janela do check-in desta semana já fechou. Nada foi registrado.", "desempenho_checkin_fechado");
  // Sem `fechaEm` não dá para saber até quando o SIM vale: não há check-in aberto para registrar.
  const fechaEm = c.fechaEm ? Date.parse(c.fechaEm) : Number.NaN;
  if (Number.isNaN(fechaEm)) return resposta(null, "Não encontrei um check-in aberto para você nesta semana. Nada foi registrado.", "desempenho_sem_checkin");
  if (ctx.agora >= fechaEm) return resposta(null, "A janela do check-in desta semana já fechou. Nada foi registrado.", "desempenho_checkin_fechado");

  const nomes = c.perguntas.map((p) => curto(p.nome, 60));
  const lista = nomes.length ? `Os indicadores do seu check-in são: ${nomes.join(", ")}.` : "";
  const itens = Array.isArray(pedido.respostas) ? (pedido.respostas as unknown[]) : [];
  if (itens.length === 0) {
    return resposta(null, `Quais números você quer registrar no check-in? ${lista}`.trim(), "desempenho_pergunta");
  }
  if (itens.length > MAX_RESPOSTAS) {
    return resposta(null, `Cada check-in aceita até ${MAX_RESPOSTAS} indicadores por vez. Mande alguns agora e os outros depois; nada foi registrado.`, "desempenho_pergunta");
  }

  const escolhidas: Array<{ pergunta: PerguntaDeCheckinLida; valor: number }> = [];
  for (const it of itens) {
    const reg = it && typeof it === "object" ? (it as Record<string, unknown>) : {};
    const quem = texto(reg.indicador);
    const alvo = norm(quem);
    // Nome que normaliza para vazio ("***") nunca casa: `"x".includes("")` é verdadeiro e casaria com qualquer fala.
    const comNome = c.perguntas.filter((p) => norm(p.nome) !== "");
    const achadas = alvo ? comNome.filter((p) => norm(p.nome) === alvo) : [];
    const candidatas = achadas.length ? achadas : alvo ? comNome.filter((p) => norm(p.nome).includes(alvo) || alvo.includes(norm(p.nome))) : [];
    if (candidatas.length === 0) {
      return resposta(null, `Não achei ${quem ? `o indicador "${curto(quem, 40)}"` : "esse indicador"} no seu check-in desta semana. ${lista} Qual deles você quer registrar?`.replace(/\s+/g, " "), "desempenho_pergunta");
    }
    if (candidatas.length > 1) {
      return resposta(null, `"${curto(quem, 40)}" pode ser ${listar(candidatas.map((p) => curto(p.nome, 60)))}. Qual deles?`, "desempenho_pergunta");
    }
    const valor = lerValor(reg.valor);
    if (valor === null) {
      return resposta(null, `O valor de ${curto(candidatas[0]!.nome, 60)} precisa ser um número inteiro de 0 a 9999. Qual é o número? Nada foi registrado.`, "desempenho_pergunta");
    }
    if (escolhidas.some((e) => e.pergunta.chave === candidatas[0]!.chave)) {
      return resposta(null, `${curto(candidatas[0]!.nome, 60)} apareceu mais de uma vez. Qual é o número certo?`, "desempenho_pergunta");
    }
    escolhidas.push({ pergunta: candidatas[0]!, valor });
  }

  const bruta = texto(pedido.observacao);
  if (bruta.length > MAX_OBSERVACAO) {
    return resposta(null, `A observação passou de ${MAX_OBSERVACAO} caracteres. Encurte e peça de novo; nada foi registrado.`, "desempenho_pergunta");
  }
  // O resumo mostra a observação INTEIRA e é exatamente ela que vai nos args (sem formatação forjada nos dois).
  const obs = limpoInteiro(bruta);
  const alvo = escolhidas.map((e) => `${curto(e.pergunta.nome, 60)} ${e.valor}`).join(", ");
  return abrir({
    verbo: pedido.verbo,
    args: { respostas: escolhidas.map((e) => ({ chave: e.pergunta.chave, valor: e.valor })), ...(obs ? { observacao: obs } : {}) },
    alvo,
    fechaEm,
    frase: `Vou registrar: ${alvo}${obs ? `, com a observação «${obs}»` : ""}.`,
    atualizadoEm: ctx.agora,
  });
}

// ── lembrar / agendar: a pessoa do time ──

type Achado<T> = { ok: true; item: T } | { ok: false; reply: string };

function acharLiderado(consulta: unknown, time: LiderLido[], acao: string): Achado<LiderLido> {
  const q = norm(texto(consulta));
  if (!q) return { ok: false, reply: `De quem você quer ${acao}? Diga o nome de uma pessoa do seu time.` };
  const exatos = time.filter((p) => norm(p.nome) === q);
  const tokens = q.split(" ");
  const porPrefixo = time.filter((p) => {
    const nomes = norm(p.nome).split(" ");
    return tokens.every((t) => nomes.some((n) => n.startsWith(t)));
  });
  // Nome exato só vence sem perguntar quando a pessoa o escreveu COMPLETO (duas palavras ou mais): "Ana" não escolhe a
  // pessoa "Ana" se existe "Ana Souza", mas "Ana Souza" (a resposta à pergunta "qual delas?") não gera pergunta em laço.
  const candidatos = exatos.length > 0 && tokens.length > 1 ? exatos : porPrefixo;
  if (candidatos.length === 0) {
    return { ok: false, reply: `Não encontrei "${curto(texto(consulta), 40)}" entre as pessoas que você acompanha. Nada foi alterado. Confira o nome e diga de novo.` };
  }
  if (candidatos.length > 1) {
    const iguais = new Set(candidatos.map((p) => norm(p.nome))).size === 1;
    if (iguais) {
      return { ok: false, reply: "Há mais de uma pessoa com esse mesmo nome no seu time, e não consigo distinguir por aqui. Faça pela tela do sistema; nada foi alterado." };
    }
    const pergunta = `Qual delas: ${listar(candidatos.map((p) => curto(p.nome, 60)))}? Responda com o nome completo.`;
    // O nome digitado é idêntico ao de uma pessoa E prefixo de outras: quem procura a de nome idêntico não tem como
    // desempatar por aqui (repetir o mesmo nome volta à pergunta), então a saída é a tela.
    if (exatos.length > 0) {
      return { ok: false, reply: `${pergunta} Se for a pessoa cadastrada só como "${curto(texto(consulta), 40)}", faça pela tela do sistema: por aqui não consigo distingui-la da outra. Nada foi alterado.` };
    }
    return { ok: false, reply: pergunta };
  }
  return { ok: true, item: candidatos[0]! };
}

function montarLembrete(pedido: Extract<PedidoDeEscritaDeDesempenho, { verbo: "desempenho.checkin.lembrar" }>, d: DesempenhoLido | null, ctx: ContextoDoTurno): Resposta {
  if (!d?.time) return resposta(null, "Você não acompanha ninguém por aqui, então não há quem lembrar. Nada foi enviado.", "desempenho_sem_time");
  const a = acharLiderado(pedido.pessoa, d.time, "lembrar do check-in");
  if (!a.ok) return resposta(null, a.reply, "desempenho_pergunta");
  const nome = curto(a.item.nome, 60);
  if (!a.item.podeLembrar) {
    return resposta(null, `${nome} não tem check-in pendente para lembrar agora. Nada foi enviado.`, "desempenho_sem_pendente");
  }
  return abrir({
    verbo: pedido.verbo,
    args: { corretorId: a.item.ref },
    alvo: nome,
    frase: `Vou lembrar ${nome} do check-in desta semana.`,
    atualizadoEm: ctx.agora,
  });
}

/** Dia (ISO) e hora (HH:MM) do 1:1: existentes e NÃO passados (no horário de Brasília). */
function lerQuando(diaBruto: unknown, horaBruta: unknown, agora: number): { ok: true; quando: { dia: string; hora?: string } } | { ok: false; reply: string } {
  const dia = texto(diaBruto);
  if (!dia) return { ok: false, reply: "Para qual dia você quer agendar o 1:1? Se quiser, diga também a hora. Nada foi agendado." };
  if (!diaExiste(dia)) return { ok: false, reply: "Não entendi essa data. Diga o dia de novo (por exemplo, 30/12). Nada foi agendado." };
  const hora = texto(horaBruta);
  if (hora && !HORA.test(hora)) return { ok: false, reply: "Não entendi a hora. Diga de novo (por exemplo, 10h ou 14h30). Nada foi agendado." };
  const hoje = agoraEmSP(agora);
  if (dia < hoje.dia || (dia === hoje.dia && hora && hora < hoje.hora)) {
    return { ok: false, reply: `Essa data${dia === hoje.dia ? " e hora" : ""} já passou (${diaLegivel(dia, hoje.ano)}${hora ? ` às ${horaLegivel(hora)}` : ""}). Para qual dia${hora ? " e hora" : ""} você quer agendar o 1:1? Nada foi agendado.` };
  }
  return { ok: true, quando: { dia, ...(hora ? { hora } : {}) } };
}

function montarAgendamento(
  pedido: Extract<PedidoDeEscritaDeDesempenho, { verbo: "desempenho.um_a_um.agendar" }>,
  d: DesempenhoLido | null,
  quando: { dia: string; hora?: string },
  ctx: ContextoDoTurno
): Resposta {
  if (!d?.time) return resposta(null, "Você não acompanha ninguém por aqui, então não há 1:1 para agendar. Nada foi agendado.", "desempenho_sem_time");
  const a = acharLiderado(pedido.pessoa, d.time, "agendar o 1:1");
  if (!a.ok) return resposta(null, a.reply, "desempenho_pergunta");
  const nome = curto(a.item.nome, 60);
  const legivel = `${diaLegivel(quando.dia, agoraEmSP(ctx.agora).ano)}${quando.hora ? ` às ${horaLegivel(quando.hora)}` : ""}`;
  return abrir({
    verbo: pedido.verbo,
    args: { corretorId: a.item.ref, dia: quando.dia, ...(quando.hora ? { hora: quando.hora } : {}) },
    alvo: nome,
    quando: legivel,
    frase: `Vou agendar o 1:1 com ${nome} para ${legivel}.`,
    atualizadoEm: ctx.agora,
  });
}

// ── concluir ──

function montarConclusao(pedido: Extract<PedidoDeEscritaDeDesempenho, { verbo: "desempenho.combinado.concluir" }>, d: DesempenhoLido | null, ctx: ContextoDoTurno): Resposta {
  const abertos: CombinadoLido[] = (d?.combinados ?? []).filter((c) => c.podeConcluir && c.estado !== "feito");
  if (abertos.length === 0) return resposta(null, "Não há combinado seu em aberto para marcar como feito. Nada foi alterado.", "desempenho_sem_combinado");

  const q = norm(texto(pedido.combinado));
  let candidatos: CombinadoLido[];
  if (!q) {
    candidatos = abertos;
  } else {
    const exatos = abertos.filter((c) => norm(c.texto) === q);
    if (exatos.length) candidatos = exatos;
    else {
      const tokens = q.split(" ");
      candidatos = abertos.filter((c) => {
        const t = norm(c.texto);
        return t.includes(q) || tokens.every((x) => t.split(" ").includes(x));
      });
    }
  }
  if (candidatos.length === 0) {
    return resposta(null, `Não achei esse combinado entre os seus em aberto. Eles são: ${abertos.slice(0, 5).map((c) => `«${curto(c.texto, 60)}»`).join("; ")}. Qual deles você fez?`, "desempenho_pergunta");
  }
  if (candidatos.length > 1) {
    return resposta(null, `Qual combinado você fez: ${candidatos.slice(0, 5).map((c) => `«${curto(c.texto, 60)}»`).join("; ")}? Responda com as palavras dele.`, "desempenho_pergunta");
  }
  const c = candidatos[0]!;
  const t = curto(c.texto, 120);
  return abrir({
    verbo: pedido.verbo,
    args: { ref: c.ref },
    alvo: t,
    frase: `Vou marcar como feito: «${t}».`,
    atualizadoEm: ctx.agora,
  });
}

// ─── Erros do servidor → frase legível ────────────────────────────────────

function objetos(v: unknown): Array<Record<string, unknown>> {
  return Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x)) : [];
}

/**
 * Recusas do servidor → frase fixa. Nada aqui afirma que a operação aconteceu, nenhuma frase expõe código de erro nem
 * id, e código desconhecido cai na frase genérica de falha. 5xx/timeout em geral não chegam aqui: `acao.ts` os devolve
 * como `null` (escrita incerta, tratada em `conduzirDesempenho`). Exceção: o 502 `falha_na_entrega` do `lembrar` é
 * desfecho final e chega com o corpo, por isso tem frase própria abaixo.
 */
export function textoDoErroDeDesempenho(verbo: VerboDeDesempenho, status: number, body: Record<string, unknown>): string {
  const erro = String(body.error ?? "");
  const razao = String(body.reason ?? "");
  const nada = verbo === "desempenho.checkin.responder" ? "Nada foi registrado." : verbo === "desempenho.checkin.lembrar" ? "Nada foi enviado." : "Nada foi alterado.";

  if (status === 502 && verbo === "desempenho.checkin.lembrar" && erro === "falha_na_entrega") return TEXTO_DESEMPENHO_LEMBRETE_NAO_ENTREGUE;
  if (status === 403) {
    if (erro === "capability_disabled" || razao === "politica_nao_concede") return `${textoDesempenhoNaoLiberado()}`;
    if (razao === "verbo_requer_sujeito_usuario") return `Isso só vale para quem tem acesso ao sistema com login. ${nada}`;
    if (razao === "modulo_desligado") return `O Desempenho não está ativo na sua imobiliária. ${nada}`;
    if (razao === "nao_responde_checkin") return `O seu perfil não responde check-in. ${nada}`;
    if (razao === "fora_do_escopo") {
      return verbo === "desempenho.combinado.concluir"
        ? `O seu perfil não permite marcar esse combinado como feito. ${nada}`
        : `Você não acompanha essa pessoa. ${nada}`;
    }
    return TEXTO_DESEMPENHO_FALHA;
  }
  if (status === 404) {
    if (erro === "sem_checkin") {
      return verbo === "desempenho.checkin.lembrar"
        ? `Essa pessoa não tem check-in pendente para lembrar agora. ${nada}`
        : `Você não tem check-in nesta semana. ${nada}`;
    }
    if (erro === "nao_encontrado") {
      return verbo === "desempenho.combinado.concluir"
        ? `Esse combinado não está mais disponível. ${nada}`
        : `Não encontrei essa pessoa entre as que você acompanha. ${nada}`;
    }
    return TEXTO_DESEMPENHO_FALHA;
  }
  if (status === 409) {
    if (erro === "checkin_fechado") return `A janela desta semana já fechou. ${nada} Se precisar, fale com o seu gestor.`;
    if (erro === "conflito") return `Já existe um 1:1 agendado com essa pessoa. ${nada} Para mudar, use a tela do sistema.`;
    if (erro === "canais_desligados") return `Os canais de aviso dessa pessoa estão desligados, então o lembrete não foi enviado. ${nada}`;
    if (erro === "cancelado") return `Esse combinado foi cancelado. ${nada}`;
    if (erro === "ja_concluido") return `Esse combinado já estava marcado como feito. ${nada}`;
    return TEXTO_DESEMPENHO_FALHA;
  }
  if (status === 400) {
    if (erro === "pergunta_invalida") {
      const nomes = objetos(body.indicadores).map((i) => curto(String(i.nome ?? ""), 60)).filter(Boolean);
      return nomes.length
        ? `Algum indicador que você citou não está no seu check-in desta semana. Os indicadores são: ${nomes.join(", ")}. Diga de novo quais números registrar. ${nada}`
        : `As perguntas do seu check-in mudaram. Peça de novo para eu consultar os indicadores atuais. ${nada}`;
    }
    if (erro === "data_invalida" || razao === "data_invalida") return `O sistema não aceitou essa data. Diga o dia de novo (por exemplo, 30/12). ${nada}`;
    return TEXTO_DESEMPENHO_FALHA;
  }
  return TEXTO_DESEMPENHO_FALHA;
}

const CANAL: Record<string, string> = { sistema: "pelo sistema", email: "por e-mail", whatsapp: "por WhatsApp" };

function textoDeSucesso(f: FluxoDesempenho, body: Record<string, unknown>): string {
  switch (f.verbo) {
    case "desempenho.checkin.responder": {
      // O estado completo volta do servidor (inclui o que já estava salvo): é ele que o texto mostra, se vier.
      const linhas = objetos(body.respostas)
        .filter((r) => typeof r.nome === "string" && typeof r.valor === "number")
        .map((r) => `${curto(String(r.nome), 60)} ${r.valor}`);
      return `Check-in registrado: ${linhas.length ? linhas.join(", ") : f.alvo}. Para corrigir, é só me mandar os números certos de novo.`;
    }
    case "desempenho.checkin.lembrar": {
      // Com `repetido` o lembrete já tinha sido enviado antes: `canais` não diz por onde esse pedido chegou.
      if (body.repetido === true) return `O lembrete do check-in para ${f.alvo} já tinha sido enviado.`;
      const canais = Array.isArray(body.canais) ? (body.canais as unknown[]).map((c) => CANAL[String(c)]).filter(Boolean) : [];
      return canais.length ? `Lembrete do check-in enviado para ${f.alvo} (${canais.join(" e ")}).` : `Lembrete do check-in enviado para ${f.alvo}.`;
    }
    case "desempenho.um_a_um.agendar":
      return `1:1 com ${f.alvo} agendado para ${f.quando}. Para desfazer ou mudar, use a tela do sistema.`;
    case "desempenho.combinado.concluir":
      return `Combinado marcado como feito: «${f.alvo}». Para desfazer, use a tela do sistema.`;
  }
}

// ─── Condução ─────────────────────────────────────────────────────────────

/**
 * Só estas palavras valem como SIM numa escrita do Desempenho (a lista estreita W46). "ok", "blz", "beleza", "certo",
 * "👍", "claro" e afins são conversa, não autorização. A `lerConfirmacao` do ramo de produção ainda é a antiga, que
 * aceita esses vagos como "sim"; por isso a trava fica aqui e não depende de a lista global ser estreitada.
 */
const SIM_ESTRITO = /^(sim|s|confirmo|confirmado|pode (criar|mandar|enviar|fazer)|manda|isso( mesmo)?|✅)$/;

export async function conduzirDesempenho(f: FluxoDesempenho, ctx: ContextoDoTurno, deps: DepsDoFluxo): Promise<PassoDoFluxo> {
  const lida = lerConfirmacao(ctx.texto);
  const confirmacao = lida === "sim" && !SIM_ESTRITO.test(normalizar(ctx.texto)) ? "nenhum" : lida;

  // A política é reconferida a cada turn: entre o resumo e o SIM ela pode ter mudado.
  if (!desempenhoPermitido(ctx, f.verbo)) {
    if (ctx.politicaIndisponivel) return resposta({ ...f, etapa: "resumo" }, TEXTO_DESEMPENHO_SEM_VERIFICAR, "desempenho_politica_indisponivel");
    return resposta(null, textoDesempenhoNaoLiberado(), "desempenho_sem_politica");
  }

  // Só o SIM grava; qualquer outra resposta cancela e avisa. Com escrita incerta pendente (chave), o fluxo fica:
  // o pedido pode já ter passado, e só um SIM (ou a conferência na tela) fecha o assunto.
  if (confirmacao !== "sim") {
    return f.chave
      ? resposta({ ...f, etapa: "confirmacao", atualizadoEm: ctx.agora }, TEXTO_DESEMPENHO_CONFERIR, "desempenho_cancelado")
      : resposta(null, TEXTO_DESEMPENHO_CANCELADO, "desempenho_cancelado");
  }

  // O `responder` não leva a semana nos args: o servidor usa o check-in vigente NO MOMENTO do SIM. Em todo SIM
  // (primeiro ou repetido) a janela lida precisa ainda estar aberta; senão o registro cairia na semana seguinte.
  // NUNCA reenvia depois do fechamento: sem a resposta guardada o servidor pegaria o check-in da semana NOVA. Se
  // havia tentativa incerta (chave), ela pode ter gravado: a frase não afirma nem que gravou nem que não gravou.
  if (f.verbo === "desempenho.checkin.responder" && f.fechaEm !== undefined && ctx.agora >= f.fechaEm) {
    return f.chave
      ? resposta(null, TEXTO_DESEMPENHO_FECHOU_SEM_CONFIRMAR, "desempenho_checkin_fechado_incerto")
      : resposta(null, textoDoErroDeDesempenho(f.verbo, 409, { error: "checkin_fechado" }), "desempenho_erro_409");
  }

  // `resumo` (rebaixado por interrupção): o SIM só reapresenta, nunca escreve. Com a chave em mãos (escrita incerta)
  // o SIM SEMPRE reconcilia: mesma chave, o servidor devolve a resposta guardada.
  if (f.etapa === "resumo" && !f.chave) return resposta({ ...f, etapa: "confirmacao", atualizadoEm: ctx.agora }, f.resumo, "desempenho_resumo");

  const chave = f.chave ?? { verbo: f.verbo, valor: ctx.messageId };
  const r = await deps.acao(chave.verbo, f.args, chave.valor);

  // `lembrar` 502 `falha_na_entrega`: nenhum canal entregou e o servidor libera a reserva. É desfecho FINAL: um novo SIM
  // reenviaria e falharia de novo, e renovar o fluxo a cada SIM o prenderia para sempre.
  if (f.verbo === "desempenho.checkin.lembrar" && r?.status === 502 && r.body.error === "falha_na_entrega") {
    return resposta(null, TEXTO_DESEMPENHO_LEMBRETE_NAO_ENTREGUE, "desempenho_erro_502");
  }

  // Sem resposta (rede/5xx) ou "em andamento": incerto. A mesma chave é reusada no próximo SIM.
  if (!r || r.status >= 500 || (r.status === 409 && r.body.error === "em_andamento")) {
    return resposta({ ...f, chave, etapa: "confirmacao", atualizadoEm: ctx.agora }, TEXTO_DESEMPENHO_INCERTO, "desempenho_incerta");
  }
  if (r.status === 200 || r.status === 201) return resposta(null, textoDeSucesso(f, r.body), `desempenho_${f.verbo.split(".").pop()}`);
  return resposta(null, textoDoErroDeDesempenho(f.verbo, r.status, r.body), `desempenho_erro_${r.status}`);
}

/** Interrupção do turn: o SIM seguinte não pode escrever sem o resumo ser mostrado de novo. */
export function rebaixarDesempenho(f: FluxoDesempenho): FluxoDesempenho {
  return f.chave ? f : { ...f, etapa: "resumo" };
}
