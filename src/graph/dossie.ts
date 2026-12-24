import type { MarketingPending } from "./marketing";
import { textoDasSaidas, type SaidaDoTurno } from "@/lib/transport/saidas";

/**
 * Dossiê do corretor para o proprietário, pelo WhatsApp (Max e Newton). Determinístico, sem modelo: o `action` é o CM.
 *
 * Verbos do CM (`/api/agents/scope-action`), atrás do rollout `marketing` e SEM capability nova (as posições do catálogo
 * são espelhadas com a plataforma): `dossie.create` usa `marketing.generate` e `dossie.list` usa `marketing.read`.
 *
 * Fluxo: gatilho por texto -> pergunta UMA coisa por vez (quem é o proprietário, depois o bairro; a cidade é opcional e
 * vem junto, "Jardim, Santo André") -> confirmação curta (botões Gerar/Cancelar; sem botão, "Responda 1 ... ou 2 ...")
 * -> `dossie.create` com a chave de idempotência derivada do `messageId` do turno. O agente só fala com o corretor: o
 * dossiê nunca é enviado a terceiros por aqui, só devolve o link e o PDF para ELE encaminhar.
 */

type Action = (
  verb: string,
  args: Record<string, unknown>,
  key?: string,
) => Promise<{ status: number; body: Record<string, unknown> } | null>;
type Turn = {
  text: string;
  messageId: string;
  now: number;
  canWrite: boolean;
  policy: readonly string[];
  pending: MarketingPending | null;
};
type Result = {
  reply: string;
  pending: MarketingPending | null;
  event: string;
  saidas?: SaidaDoTurno[];
};
type Campos = { destinatarios?: string; bairro?: string; cidade?: string };
type FasePendente = "dossie_destinatarios" | "dossie_bairro" | "dossie_confirmacao";

/** O corretor pensa, vai ver o imóvel, volta: 10 minutos por etapa. */
const VALIDADE_DO_DOSSIE_MS = 10 * 60000;
const DESTINATARIOS_MAX = 120;
const BAIRRO_MAX = 80;
const CIDADE_MAX = 80;
const PERGUNTA_DESTINATARIOS = "Para quem é o dossiê? Me diga o nome do proprietário (ou dos proprietários).";
const PERGUNTA_BAIRRO = "Em qual bairro fica o imóvel dele?";
const SEM_PERMISSAO = "Dossiê não está liberado para você.";
const FALHA_GENERICA = "Não consegui gerar o dossiê agora. Tente de novo ou gere em Meu perfil.";

export function dossiePendente(p: MarketingPending | null | undefined): boolean {
  return p?.phase === "dossie_destinatarios" || p?.phase === "dossie_bairro" || p?.phase === "dossie_confirmacao";
}

function norm(texto: string): string {
  return texto
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/^(?:(?:max|por favor)[\s,!]+)+/, "")
    .replace(/[.!?\s]+$/, "")
    .trim();
}
const semTravessao = (s: string) => s.replace(/\s*[\u2014\u2013]\s*/g, ", ");

// ---------------------------------------------------------------------------------------------------------------------
// Gatilhos
// ---------------------------------------------------------------------------------------------------------------------

/** Arte/estúdio e estudo de mercado são de outro passo: o dossiê nunca os rouba. */
const ARTE_OU_ESTUDO =
  /\b(?:arte|card|post|carrossel|anuncio|estudio|rascunhos?|marketing|estudo de mercado|analise de mercado|avaliacao de mercado|comparativo de mercado|pesquisa de mercado|acm)\b/;
const NEGACAO = /^(?:nao|nunca|jamais|talvez|explica|explique|ensina|ensine)\b|\bnao (?:quero|crie|cria|gere|gera|faca|faz|monte|prepare)\b/;
const PERGUNTA_SOBRE = /^(?:o que|como|qual|quais|por que|pra que|para que|quanto|quando)\b(?!.*\bmeus?\b)/;
const LISTAR =
  /\b(?:meus|minhas|quais|ultimos|lista\w*|mostr\w*|ver)\b[^.?!]*\bdossies\b|\bdossies\b[^.?!]*\b(?:abertos?|abriram|gerei|criei|tenho)\b|\b(?:quais|ultimo|ultimos)\b[^.?!]*\bdossie\b|\bdossie\b[^.?!]*\b(?:foi aberto|ja abriram|abriu)\b|^(?:meus?\s+)?dossies$/;
const CRIAR =
  /\bdossies?\b|\bme apresent\w*\s+(?:pro|para|pra|ao|aos)\s+(?:o\s+|os\s+)?proprietari|\bapresentacao\s+(?:minha|pessoal|do corretor)\b[^.?!]*\bproprietari/;

/** `"criar"`: pedido de dossiê; `"listar"`: "meus dossiês"; `null`: não é do dossiê. */
export function pedidoDeDossie(texto: string): "criar" | "listar" | null {
  const n = norm(texto);
  if (!n || ARTE_OU_ESTUDO.test(n) || NEGACAO.test(n)) return null;
  if (LISTAR.test(n)) return "listar";
  if (PERGUNTA_SOBRE.test(n) && /\?\s*$/.test(texto.trim())) return null;
  return CRIAR.test(n) ? "criar" : null;
}

// ---------------------------------------------------------------------------------------------------------------------
// Extração de nome, bairro e cidade
// ---------------------------------------------------------------------------------------------------------------------

const PARTICULAS = new Set(["e", "de", "da", "do", "das", "dos", "em", "na", "no"]);
function limpa(s: string): string {
  return s
    .replace(/\s+/g, " ")
    .replace(/^[\s,.;:!?"'()\-]+|[\s,.;:!?"'()\-]+$/g, "")
    .trim();
}
/** "roberto e helena" -> "Roberto e Helena". Texto que já tem maiúscula fica como o corretor escreveu. */
function capitaliza(s: string): string {
  if (s !== s.toLowerCase()) return s;
  return s
    .split(" ")
    .map((p, i) => (i > 0 && PARTICULAS.has(p) ? p : p.charAt(0).toUpperCase() + p.slice(1)))
    .join(" ");
}
const GENERICO =
  /^(?:(?:o|os|a|as|seu|sua|seus|suas)\s+)?(?:propriet[aá]ri[oa]s?|donos?|clientes?|ele|ela|eles|elas|dele|dela)(?:\s+d[oa]\s+im[oó]vel)?$/i;
const DOSSIE_E_APRESENTACAO =
  /^.*?(?:dossi[eê]s?|me\s+apresent\w*|apresenta[cç][aã]o\s+(?:minha|pessoal|do\s+corretor))/i;

/** O que vem depois de "para", do artigo e do título ("o proprietário Roberto") até o nome. */
function nomeSemEnfeite(s: string): string {
  let r = limpa(s);
  r = r.replace(/^(?:d[oe]\s+(?:corretor|apresenta\w+)\s*)/i, "");
  r = r.replace(/^(?:pra|para|pro|p\/|ao|aos|d[oa]s?)\s+/i, "");
  r = r.replace(/^(?:o|a|os|as|seu|sua|seus|suas|dona|sr\.?|sra\.?|senhor|senhora)\s+/i, "");
  r = r.replace(/^(?:propriet[aá]ri[oa]s?|donos?|clientes?)\s+(?:d[oa]\s+im[oó]vel\s+)?/i, "");
  return limpa(r);
}

/** "no Jardim", "bairro Jardim, Santo André", "Jardim em Santo André" -> bairro e cidade. */
function parseLocal(texto: string): { bairro?: string; cidade?: string } {
  let r = limpa(semTravessao(texto));
  r = r.replace(/^(?:(?:ele\s+)?(?:fica|[ée]|esta|est[aá])\s+)?(?:(?:no|na|em|d[oa])\s+)?(?:(?:o\s+)?bairro\s+(?:d[oa]s?\s+)?)?/i, "");
  r = r.replace(/^(?:(?:no|na|em)\s+)/i, "");
  const partes = r.split(/\s*,\s*|\s+-\s+|\s+\/\s+|\s+em\s+/i).map(limpa).filter(Boolean);
  if (!partes.length) return {};
  const bairro = partes[0];
  const cidade = (partes[1] ?? "").replace(/^(?:(?:em|na|no|de|da|do)\s+)/i, "");
  return {
    ...(bairro && bairro.length <= BAIRRO_MAX && /\p{L}/u.test(bairro) && !/\d/.test(bairro) ? { bairro: capitaliza(bairro) } : {}),
    ...(cidade && cidade.length <= CIDADE_MAX && /\p{L}/u.test(cidade) && !/\d/.test(cidade) ? { cidade: capitaliza(cidade) } : {}),
  };
}

const MARCADOR_DE_LOCAL =
  /^(.*?)(?:,\s*|\s+)(?:(?:que\s+)?(?:fica\s+)?(?:no|na|em)\s+(?:o\s+|a\s+)?bairro\s+(?:d[oa]s?\s+)?|bairro\s+(?:d[oa]s?\s+)?|(?:que\s+)?(?:fica\s+)?(?:no|na)\s+|em\s+)(.+)$/i;

/**
 * Extrai nome (e, se vier, bairro e cidade) de um texto. Com `gatilho`, tira antes tudo até a palavra "dossiê" ("me
 * apresenta"...); com `nomeNu`, o texto sem marcador é o próprio nome (resposta à pergunta).
 */
export function extrairCampos(texto: string, modo: { gatilho?: boolean; nomeNu?: boolean }): Campos {
  // Travessão que o corretor digitou não volta para ele no texto do agente.
  let resto = semTravessao(texto).trim();
  if (modo.gatilho) resto = resto.replace(DOSSIE_E_APRESENTACAO, "");
  resto = limpa(resto);
  if (!resto) return {};
  let nomeBruto = resto;
  let local: { bairro?: string; cidade?: string } = {};
  // "dossiê no Jardim": sem nome, só o local.
  const soLocal = /^(?:(?:que\s+)?(?:fica\s+)?(?:no|na)\s+|em\s+|bairro\s+)(.+)$/i.exec(resto);
  if (soLocal) return parseLocal(soLocal[1]);
  const m = MARCADOR_DE_LOCAL.exec(resto);
  if (m) {
    nomeBruto = m[1];
    local = parseLocal(m[2]);
  }
  const nome = nomeSemEnfeite(nomeBruto);
  const destinatarios =
    nome && !GENERICO.test(nome) && nome.length <= DESTINATARIOS_MAX && /\p{L}/u.test(nome) && !/\d/.test(nome) ? capitaliza(nome) : undefined;
  return { ...(destinatarios ? { destinatarios } : {}), ...local };
}

// ---------------------------------------------------------------------------------------------------------------------
// Comandos e desvio
// ---------------------------------------------------------------------------------------------------------------------

const COMANDO_GERAR =
  /^(?:(?:sim|ok|claro|pode|isso)[\s,]+)*(?:gerar|gera|gere|pode gerar|pode|sim|ok|claro|confirmo|confirmar|vai|manda ver|1)$/;
const COMANDO_CANCELAR = /^(?:cancelar|cancela|cancele|nao|nao quero|deixa|deixa pra la|esquece|2)$/;
const CONVERSA_SOLTA = /^(?:oi|ola|opa|obrigad[oa]|valeu|blz|beleza|tudo bem|bom dia|boa tarde|boa noite|ok|certo|entendi|hum+|sim|talvez)$/;
/** Começo de outro pedido: com a pendência aberta, o texto não é resposta dela. */
const OUTRO_PEDIDO =
  /^(?:quero|preciso|queria|gostaria|me\s|mostr\w*|list\w*|qual|quais|quanto\w*|como|onde|quando|por\s*que|cri[ea]\w*|ger[ea]\w*|envi\w*|mand\w*|abr\w*|ver\b|consult\w*|cadastr\w*|atualiz\w*|conclu\w*|tenho|minhas?|meus?)\b/;

/** Dentro das perguntas, o texto é uma resposta (nome ou bairro) ou é de outro assunto? */
function pareceResposta(texto: string): boolean {
  const n = norm(texto);
  if (!n || /\?\s*$/.test(texto.trim()) || /\d/.test(n)) return false;
  if (n.split(/\s+/).length > 8 || OUTRO_PEDIDO.test(n)) return false;
  return true;
}

/**
 * A pendência do dossiê não prende a conversa. `null`: o passo do dossiê atende; `"vencida"`: venceu e o texto não é
 * comando dela; `"outro"`: com a pendência viva o texto é de outro assunto. Nos dois casos o turno segue o caminho
 * normal SEM a pendência, e ela é solta (um "sim" ou "2" seguinte nunca pode gerar o dossiê por engano).
 */
export function desvioDoDossie(pending: MarketingPending | null, text: string, now: number): "vencida" | "outro" | null {
  if (!pending || !dossiePendente(pending)) return null;
  const n = norm(text);
  const comando = COMANDO_GERAR.test(n) || COMANDO_CANCELAR.test(n);
  if (pending.expiresAt <= now) return comando ? null : "vencida";
  if (pedidoDeDossie(text) !== null || comando || CONVERSA_SOLTA.test(n) || n.length < 3) return null;
  if (pending.phase === "dossie_confirmacao") return "outro";
  return pareceResposta(text) ? null : "outro";
}

// ---------------------------------------------------------------------------------------------------------------------
// Saídas
// ---------------------------------------------------------------------------------------------------------------------

function pendente(fase: FasePendente, dossie: NonNullable<MarketingPending["dossie"]>, now: number): MarketingPending {
  return { phase: fase, dossie, summary: "", briefId: "", confirmationDigest: "", expiresAt: now + VALIDADE_DO_DOSSIE_MS };
}
function paraQuem(d: Campos): string {
  return `${d.destinatarios}, no ${d.bairro}${d.cidade ? `, ${d.cidade}` : ""}`;
}
function confirmacao(d: NonNullable<MarketingPending["dossie"]>, now: number, evento: string, aviso?: string): Result {
  const corpo = `${aviso ? aviso + "\n" : ""}Vou gerar seu dossiê para ${paraQuem(d)}. Posso gerar?`;
  const saidas: SaidaDoTurno[] = [
    {
      tipo: "botoes",
      corpo,
      opcoes: [
        { id: "op:gerar", titulo: "Gerar" },
        { id: "op:cancelar", titulo: "Cancelar" },
      ],
      semBotao: `${corpo}\nResponda 1 para gerar ou 2 para cancelar.`,
    },
  ];
  return { reply: textoDasSaidas(saidas), saidas, event: evento, pending: pendente("dossie_confirmacao", d, now) };
}

/** A URL do dossiê vem do CM autenticado, mas só segue http(s) sem credencial. */
function urlSegura(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  try {
    const u = new URL(raw);
    return (u.protocol === "https:" || u.protocol === "http:") && !u.username && !u.password ? u.href : null;
  } catch {
    return null;
  }
}
/** Mensagem da plataforma (até 300 caracteres, sem link nem travessão); vazia se não houver. */
function mensagemDaPlataforma(body: Record<string, unknown>): string {
  const bruta = typeof body.message === "string" ? body.message : "";
  const limpo = semTravessao(bruta.replace(/https?:\/\/\S+/gi, "")).replace(/\s+/g, " ").trim();
  return Array.from(limpo).slice(0, 300).join("");
}
const dataCurta = new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "2-digit", timeZone: "America/Sao_Paulo" });
function abertoEm(raw: unknown): string {
  const t = typeof raw === "string" ? Date.parse(raw) : NaN;
  return Number.isFinite(t) ? `aberto em ${dataCurta.format(new Date(t))}` : "ainda não aberto";
}

// ---------------------------------------------------------------------------------------------------------------------
// O passo
// ---------------------------------------------------------------------------------------------------------------------

export async function dossieStep(turn: Turn, action: Action): Promise<Result | null> {
  const previous = turn.pending;
  const emDossie = dossiePendente(previous);
  // Só roda com a conversa livre (sem pendência), com o acompanhamento de uma peça ou com a pendência do próprio dossiê.
  if (previous && !emDossie && previous.phase !== "tracking") return null;
  const texto = turn.text.trim();
  const pedido = pedidoDeDossie(texto);
  if (!pedido && !emDossie) return null;
  // Quem pede só consulta ou é negado não perde o que já estava aberto.
  const mantida = previous ?? null;
  const finish = (reply: string, event: string, pending: MarketingPending | null = null): Result => ({ reply, event, pending });

  if (pedido === "listar") {
    if (!turn.canWrite || !turn.policy.includes("marketing.read")) return finish(SEM_PERMISSAO, "dossie_denied", mantida);
    const r = await action("dossie.list", {});
    if (r?.status === 403) return finish(SEM_PERMISSAO, "dossie_denied", mantida);
    if (!r || r.status >= 400 || !Array.isArray(r.body.dossies))
      return finish("Não consegui consultar seus dossiês agora. Tente de novo ou veja em Meu perfil.", "dossie_list_failed", mantida);
    const linhas = r.body.dossies.slice(0, 5).flatMap((d: unknown) => {
      if (!d || typeof d !== "object") return [];
      const x = d as Record<string, unknown>;
      const nome = typeof x.destinatarios === "string" ? semTravessao(x.destinatarios).trim() : "";
      const url = urlSegura(x.url);
      if (!nome || !url) return [];
      const bairro = typeof x.bairro === "string" && x.bairro.trim() ? semTravessao(x.bairro).trim() : "";
      return [`${[nome, bairro, abertoEm(x.abertoEm)].filter(Boolean).join(" · ")}\n${url}`];
    });
    return finish(
      linhas.length ? `Seus últimos dossiês:\n\n${linhas.join("\n\n")}` : "Você ainda não gerou nenhum dossiê. Diga \"dossiê\" para criar o primeiro.",
      "dossie_list",
      mantida,
    );
  }

  // Pedido novo (ou refeito no meio de uma pendência do dossiê): recomeça com o que vier no próprio texto.
  if (pedido === "criar") {
    if (!turn.canWrite || !turn.policy.includes("marketing.generate")) return finish(SEM_PERMISSAO, "dossie_denied", mantida);
    return avancar({}, extrairCampos(texto, { gatilho: true }), turn.now);
  }

  const p = previous as MarketingPending;
  const d = p.dossie ?? {};
  const comando = norm(texto);
  if (p.expiresAt <= turn.now)
    return finish("Essa etapa venceu. Peça o dossiê de novo quando quiser.", "dossie_expired");
  if (COMANDO_CANCELAR.test(comando) && !(p.phase !== "dossie_confirmacao" && comando === "2"))
    return finish("Tudo bem, não gerei o dossiê.", "dossie_cancelled");
  if (!turn.canWrite || !turn.policy.includes("marketing.generate")) return finish(SEM_PERMISSAO, "dossie_denied");

  if (p.phase === "dossie_destinatarios") {
    if (CONVERSA_SOLTA.test(comando) || comando.length < 3) return finish(PERGUNTA_DESTINATARIOS, "dossie_ask_destinatarios", p);
    if (!pareceResposta(texto)) return null;
    const campos = extrairCampos(texto, { nomeNu: true });
    if (!campos.destinatarios)
      return finish(`Não entendi o nome. ${PERGUNTA_DESTINATARIOS}`, "dossie_ask_destinatarios", p);
    return avancar(d, campos, turn.now);
  }
  if (p.phase === "dossie_bairro") {
    if (CONVERSA_SOLTA.test(comando) || comando.length < 3) return finish(PERGUNTA_BAIRRO, "dossie_ask_bairro", p);
    if (!pareceResposta(texto)) return null;
    const campos = parseLocal(texto);
    if (!campos.bairro) return finish(`Não entendi o bairro. ${PERGUNTA_BAIRRO}`, "dossie_ask_bairro", p);
    return avancar(d, campos, turn.now);
  }

  // dossie_confirmacao
  if (!COMANDO_GERAR.test(comando)) {
    if (CONVERSA_SOLTA.test(comando) || comando.length < 3) return confirmacao(d, turn.now, "dossie_confirm_retry");
    return null;
  }
  if (!d.destinatarios || !d.bairro) return finish(PERGUNTA_DESTINATARIOS, "dossie_ask_destinatarios", pendente("dossie_destinatarios", {}, turn.now));
  // A mesma chave em toda retentativa da mesma confirmação: se a primeira chegou, o servidor devolve o MESMO dossiê.
  const chave = d.chave ?? turn.messageId;
  const r = await action(
    "dossie.create",
    { destinatarios: d.destinatarios, bairro: d.bairro, ...(d.cidade ? { cidade: d.cidade } : {}) },
    chave,
  );
  if (!r || r.status >= 500) {
    const novo = { ...d, chave };
    return {
      ...confirmacao(novo, turn.now, "dossie_create_unconfirmed"),
      reply: `${FALHA_GENERICA}\nResponda 1 para tentar de novo ou 2 para cancelar.`,
      saidas: undefined,
    };
  }
  if (r.status === 403) return finish(SEM_PERMISSAO, "dossie_denied");
  const url = urlSegura(r.body.url);
  const pdf = urlSegura(r.body.pdfUrl);
  if (r.status >= 400 || typeof r.body.id !== "string" || !url) {
    const msg = r.status >= 400 && r.status < 500 ? mensagemDaPlataforma(r.body) : "";
    return finish(msg || FALHA_GENERICA, "dossie_create_failed");
  }
  return finish(
    `Pronto, seu dossiê para ${d.destinatarios} está no ar:\n${url}\n\n${pdf ? `PDF para enviar: ${pdf}\n\n` : ""}Você vê em Meu perfil quando ele for aberto.`,
    "dossie_created",
  );

  /** Junta o que já se sabe com o que chegou e pergunta UMA coisa por vez, ou confirma. */
  function avancar(atual: NonNullable<MarketingPending["dossie"]>, novos: Campos, now: number): Result {
    const dossie = { ...atual, ...novos };
    if (!dossie.destinatarios) return { reply: PERGUNTA_DESTINATARIOS, event: "dossie_ask_destinatarios", pending: pendente("dossie_destinatarios", dossie, now) };
    if (!dossie.bairro) return { reply: PERGUNTA_BAIRRO, event: "dossie_ask_bairro", pending: pendente("dossie_bairro", dossie, now) };
    return confirmacao(dossie, now, "dossie_confirm");
  }
}
