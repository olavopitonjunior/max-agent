import type { MarketingPending } from "./marketing";
import { textoDasSaidas, type SaidaDoTurno } from "@/lib/transport/saidas";
import { linkSeguro } from "./notificacao-projecao";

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
type DadosDoDossie = NonNullable<MarketingPending["dossie"]>;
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
/** Assunto de OUTRO fluxo (imóvel, crédito, documentos, venda, comprador, cliente, captação, contrato...): "dossiê do comprador" não é o do corretor. */
const DOSSIE_DE_OUTRO_ASSUNTO =
  /\bdossies?\s+(?:\w+\s+){0,2}?(?:imovel|imoveis|credito|financiamento|documentos?|documentacao|venda|vendas|compra|comprador\w*|cliente\w*|captacao|contratos?|locacao|negocios?|propostas?|banco|caixa|laudo|escritura|processo|ficha|inquilin\w*|locatari\w*|fiador\w*|garantia|seguradora|seguro|aprovacao|cartorio|juridico|advogad\w*)\b/;
/** Anexar/enviar/juntar um dossiê é mexer em documento; excluir, ver ou perguntar se chegou é consulta. Nada disso cria o dossiê do corretor. */
const MEXER_EM_DOCUMENTO = /\b(?:anex\w*|envi\w*|mand\w*|junt\w*|sub[ae]\w*|carreg\w*|upload|exclu\w*|apag\w*|delet\w*|remov\w*)\b[^.?!]*\bdossies?\b/;
const CONSULTA_DE_STATUS = /\b(?:ver|olhar|abrir|consultar|saber|status|andamento|chegou|chegaram|pronto|prontos|recebeu|recebi|cade|situacao)\b/;
/** "me manda meu dossiê": o possessivo deixa claro que é o do corretor, mesmo com verbo de envio. */
const MEU_DOSSIE = /\bmeu dossie\b/;
/** Verbo de criar COLADO em "dossiê" ("quero meu dossiê", "faz um dossiê pro Roberto"); verbo longe ("faz o aviso, o dossiê eu vejo depois") não conta. */
const VERBO_DE_CRIAR =
  /\b(?:quero|queria|gostaria de|preciso|criar?|cria|crie|gerar?|gera|gere|fazer|faz|faca|montar?|monta|monte|prepar\w+|elabor\w+)\s+(?:(?:de|do|d[eo] um)\s+)?(?:(?:um|o|meu|novo|outro|um novo|o meu)\s+)?dossies?\b/;
/** Assunto de documentação ou de negócio em QUALQUER ponto da frase: o dossiê pedido ali não é o do corretor. */
const FORA_DO_DOSSIE =
  /\b(?:documento\w*|documentacao|certid\w*|matricul\w*|bancos?|caixa|itau|bradesco|santander|cartorio|proposta\w*|contrato\w*|assin\w*|credito|financi\w*|inventario|escritura|laudo|fichas?|processo|juridico|advogad\w*|inquilin\w*|locatari\w*|fiador\w*|comprador\w*|seguradora|garantia)\b/;
/** A palavra sozinha, com ou sem verbo de criar na frente: "dossiê", "quero um dossiê", "preciso de um dossiê novo". */
const DOSSIE_SOZINHO =
  /^(?:(?:eu\s+)?(?:quero|queria|gostaria de|preciso|criar?|cria|crie|gerar?|gera|gere|fazer|faz|faca|montar?|monta|monte|prepar\w+|elabor\w+)\s+)?(?:(?:de|do)\s+)?(?:(?:um|o|meu|novo|outro|um novo|o meu|seu)\s+)?dossies?(?:\s+(?:novo|agora|hoje|por favor|pf|pfv))?$/;
/** Quem recebe: proprietário(a)(s), dono(a), "seu/dona/dr. Nome" ou nome próprio (maiúscula no texto original, conferida à parte). */
const CRIAR =
  /^(?:(?:um|o|meu|seu)\s+)?dossies?$|\bmeu dossie\b|\bdossie\s+d[eo]\s+corretor\b|\bdossies?\s+(?:(?:novo|de apresentacao)\s+)?(?:para|pra|pro|p\/)\s+(?:o\s+|a\s+|os\s+|as\s+|um\s+|uma\s+)?(?:proprietari|locador\w*|don[oa]s?\b|seu\s|dona\s|sr\b|sra\b|dr\b|dra\b|casal\b)|\bme apresent\w*\s+(?:pro|para|pra|ao|aos|a)\s+(?:o\s+|os\s+|a\s+|as\s+)?(?:proprietari|don[oa]s?\b|seu\s|dona\s)|\bapresentacao\s+(?:minha|pessoal|do corretor)\b[^.?!,]*\bproprietari/;
/** "dossiê pra Ana", "Dossiê para a Helena no Jardim" (só com para/pra/pro: "dossiê da Helena" pode ser a pasta de documentos dela): nome próprio logo depois (maiúscula no texto como o corretor escreveu). */
const DOSSIE_PARA_NOME = /\b[Dd]ossi[eêEÊ]s?\s+(?:para|pra|pro|p\/)\s+(?:(?:o|a|os|as)\s+)?[A-ZÀ-Ý][a-zà-ÿ]+/;

/**
 * `"criar"`: pedido de dossiê; `"listar"`: "meus dossiês"; `null`: não é do dossiê. Exige intenção explícita (verbo de
 * criar colado em "dossiê", "meu dossiê", "dossiê do corretor", "dossiê para o proprietário/<Nome>", a palavra sozinha)
 * e deixa de fora o dossiê de outro assunto (imóvel, crédito, documentos, inquilino...), o envio/exclusão de documento
 * e a consulta de status. Na dúvida NÃO abre: o turno segue o caminho normal.
 */
export function pedidoDeDossie(texto: string): "criar" | "listar" | null {
  const n = norm(texto);
  if (!n || ARTE_OU_ESTUDO.test(n) || NEGACAO.test(n) || DOSSIE_DE_OUTRO_ASSUNTO.test(n)) return null;
  const meu = MEU_DOSSIE.test(n);
  if (!meu && MEXER_EM_DOCUMENTO.test(n)) return null;
  if (FORA_DO_DOSSIE.test(n)) return null;
  if (LISTAR.test(n)) return "listar";
  const pergunta = /\?\s*$/.test(texto.trim());
  if (PERGUNTA_SOBRE.test(n) && pergunta) return null;
  if (CONSULTA_DE_STATUS.test(n)) return null;
  // Pergunta sobre o andamento de um dossiê ("o dossiê do João tá pronto?") não é pedido de criar.
  if (pergunta && !VERBO_DE_CRIAR.test(n)) return null;
  // Só formas aceitas abrem: a palavra sozinha (com ou sem verbo de criar), "meu dossiê", "dossiê do corretor",
  // "dossiê para o proprietário/dona Fulana" e "dossiê pra <Nome>". Verbo + "dossiê" seguido de outra coisa
  // ("dossiê completo do apartamento") não basta.
  return DOSSIE_SOZINHO.test(n) || CRIAR.test(n) || DOSSIE_PARA_NOME.test(texto) ? "criar" : null;
}

// ---------------------------------------------------------------------------------------------------------------------
// Extração de nome, bairro e cidade
// ---------------------------------------------------------------------------------------------------------------------

const PARTICULAS = new Set(["e", "de", "da", "do", "das", "dos", "em", "na", "no"]);
function limpa(s: string): string {
  const r = s
    .replace(/\s+/g, " ")
    .replace(/^[\s,.;:!?"'\-]+|[\s,.;:!?"'\-]+$/g, "")
    .trim();
  // Parêntese só sai da ponta quando está sem par: "Roberto e Helena (herdeiros)" fica inteiro, "(Jardim" perde o "(".
  const abre = (r.match(/\(/g) ?? []).length;
  const fecha = (r.match(/\)/g) ?? []).length;
  // "(Jardim)": o texto inteiro entre um único par perde o par.
  if (abre === 1 && fecha === 1 && r.startsWith("(") && r.endsWith(")")) return r.slice(1, -1).trim();
  if (abre === fecha) return r;
  return r.replace(/^[\s(),.;:]+|[\s(),.;:]+$/g, "").trim();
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
  /^(?:(?:o|os|a|as|um|uma|uns|umas|algum|alguma|meu|minha|meus|minhas|seu|sua|seus|suas)\s+)?(?:(?:novo|nova|outro|outra)\s+)?(?:propriet[aá]ri[oa]s?|locador(?:a|es|as)?|vendedor(?:a|es|as)?|don[oa]s?|clientes?|pessoa|algu[eé]m|ele|ela|eles|elas|dele|dela)(?:\s+d[oa]\s+im[oó]vel)?$/i;
const DOSSIE_E_APRESENTACAO =
  /^.*?(?:dossi[eê]s?|me\s+apresent\w*|apresenta[cç][aã]o\s+(?:minha|pessoal|do\s+corretor))/i;

/** O que vem depois de "para", do artigo e do título ("o proprietário Roberto") até o nome. */
function nomeSemEnfeite(s: string): string {
  let r = limpa(s);
  r = r.replace(/^(?:d[oe]\s+(?:corretor|apresenta\w+)\s*)/i, "");
  r = r.replace(/^(?:pra|para|pro|p\/|ao|aos|d[oa]s?)\s+/i, "");
  // "um proprietário", "uma cliente", "meu cliente": artigo indefinido e possessivo saem junto, senão o genérico vira nome.
  if (GENERICO.test(r)) return "";
  r = r.replace(/^(?:o|a|os|as|um|uma|meu|minha|meus|minhas|seu|sua|seus|suas|dona|sr\.?|sra\.?|senhor|senhora)\s+/i, "");
  r = r.replace(/^(?:propriet[aá]ri[oa]s?|locador(?:a|es|as)?|vendedor(?:a|es|as)?|don[oa]s?|clientes?)\s+(?:d[oa]\s+im[oó]vel\s+)?/i, "");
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

/** Dentro das perguntas, quem responde "não, é outra coisa" ou "esquece isso" está desistindo: nunca vira nome nem bairro. */
const DESISTENCIA =
  /^(?:nao\b|esquec\w*|deixa\b|cancel(?:a|ar|e|ei|o)?\b|errado\b|errei\b|nada\b|desist\w*|mudei de ideia|melhor nao|agora nao|ah nao|pode (?:cancelar|esquecer|deixar)\b|ignora\w*|e outra coisa|era outra coisa|foi sem querer|sem dossie|depois\b|pera+i?\b)|^(?:para|pare|parar)$|\bnao$/;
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
  // Na confirmação, texto bem curto que parece nome ou bairro ("Ipiranga, São Paulo") é correção: o passo do dossiê
  // explica UMA vez como corrigir. Na segunda, ou com frase mais longa, o texto é de outro assunto e a pendência é solta.
  if (pending.phase === "dossie_confirmacao")
    return !pending.dossie?.avisou && pareceResposta(text) && n.split(/\s+/).length <= 4 ? null : "outro";
  return pareceResposta(text) ? null : "outro";
}

// ---------------------------------------------------------------------------------------------------------------------
// Saídas
// ---------------------------------------------------------------------------------------------------------------------

function pendente(fase: FasePendente, dossie: DadosDoDossie, now: number): MarketingPending {
  return { phase: fase, dossie, summary: "", briefId: "", confirmationDigest: "", expiresAt: now + VALIDADE_DO_DOSSIE_MS };
}
function paraQuem(d: Campos): string {
  return `${d.destinatarios}, no ${d.bairro}${d.cidade ? `, ${d.cidade}` : ""}`;
}
function confirmacao(d: DadosDoDossie, now: number, evento: string, aviso?: string): Result {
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

/** A URL do dossiê vem do CM autenticado, mas só segue https, sem credencial e na origem da plataforma (`imobproBase()`). */
function urlSegura(raw: unknown): string | null {
  return linkSeguro(raw);
}
/** Link que o corretor ou a plataforma digitaram num texto livre (com esquema, "www." ou domínio nu): sai do texto. */
const LINK_EM_TEXTO =
  /\b(?:https?:\/\/|www\.)\S+|\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|net|org|io|app|me|ly|link|gov|edu|br|co|info|xyz|dev|site|online)\b\S*/gi;
const semLink = (s: string) => s.replace(LINK_EM_TEXTO, "").replace(/\s+/g, " ").trim();
/** Mensagem da plataforma (até 300 caracteres, sem link nem travessão); vazia se não houver. */
function mensagemDaPlataforma(body: Record<string, unknown>): string {
  const bruta = typeof body.message === "string" ? body.message : "";
  const limpo = semTravessao(semLink(bruta)).replace(/\s+/g, " ").trim();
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

/** O acompanhamento de peça guardado dentro da pendência do dossiê (ou `null`). Quem solta a pendência do dossiê o devolve. */
export function acompanhamentoGuardado(p: MarketingPending | null | undefined): MarketingPending | null {
  const r = dossiePendente(p) ? (p?.dossie?.retomar ?? null) : null;
  return r && r.expiresAt > Date.now() ? r : null;
}
const mesmosDados = (a: Campos | undefined, b: Campos | undefined) =>
  !!a && !!b && a.destinatarios === b.destinatarios && a.bairro === b.bairro && (a.cidade ?? "") === (b.cidade ?? "");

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
      const nome = typeof x.destinatarios === "string" ? semLink(semTravessao(x.destinatarios)) : "";
      const url = urlSegura(x.url);
      if (!nome || !url) return [];
      const bairro = typeof x.bairro === "string" ? semLink(semTravessao(x.bairro)) : "";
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
    // O acompanhamento de uma peça já gerada (`tracking`, com o `jobId`) fica guardado dentro da pendência do dossiê e volta
    // quando ele termina, é cancelado ou vence: pedir o dossiê nunca faz o corretor perder o fio da peça.
    const retomar = previous?.phase === "tracking" ? previous : previous?.dossie?.retomar;
    const novo = avancar({ ...(retomar ? { retomar } : {}) }, extrairCampos(texto, { gatilho: true }), turn.now);
    // Os mesmos destinatários e bairro de uma confirmação ainda viva (ex.: a anterior ficou sem resposta): mesma chave, o servidor
    // devolve o MESMO dossiê em vez de criar outro.
    const antigo = previous?.dossie;
    if (emDossie && antigo?.chave && (previous?.expiresAt ?? 0) > turn.now && novo.pending?.dossie && mesmosDados(antigo, novo.pending.dossie))
      novo.pending.dossie.chave = antigo.chave;
    return novo;
  }

  const p = previous as MarketingPending;
  const d = p.dossie ?? {};
  const volta = acompanhamentoGuardado(p);
  const comando = norm(texto);
  if (p.expiresAt <= turn.now)
    return finish("O tempo para responder acabou. Peça o dossiê de novo quando quiser.", "dossie_expired", volta);
  if (COMANDO_CANCELAR.test(comando) && !(p.phase !== "dossie_confirmacao" && comando === "2"))
    return finish("Tudo bem, não gerei o dossiê.", "dossie_cancelled", volta);
  if (!turn.canWrite || !turn.policy.includes("marketing.generate")) return finish(SEM_PERMISSAO, "dossie_denied", volta);

  if (p.phase === "dossie_destinatarios") {
    if (CONVERSA_SOLTA.test(comando) || comando.length < 3) return finish(PERGUNTA_DESTINATARIOS, "dossie_ask_destinatarios", p);
    if (DESISTENCIA.test(comando)) return finish("Tudo bem, não gerei o dossiê.", "dossie_cancelled", volta);
    if (!pareceResposta(texto)) return null;
    const campos = extrairCampos(texto, { nomeNu: true });
    if (!campos.destinatarios)
      return finish(`Não entendi o nome. ${PERGUNTA_DESTINATARIOS}`, "dossie_ask_destinatarios", p);
    return avancar(d, campos, turn.now);
  }
  if (p.phase === "dossie_bairro") {
    if (CONVERSA_SOLTA.test(comando) || comando.length < 3) return finish(PERGUNTA_BAIRRO, "dossie_ask_bairro", p);
    if (DESISTENCIA.test(comando)) return finish("Tudo bem, não gerei o dossiê.", "dossie_cancelled", volta);
    if (!pareceResposta(texto)) return null;
    const campos = parseLocal(texto);
    if (!campos.bairro) return finish(`Não entendi o bairro. ${PERGUNTA_BAIRRO}`, "dossie_ask_bairro", p);
    return avancar(d, campos, turn.now);
  }

  // dossie_confirmacao
  if (!COMANDO_GERAR.test(comando)) {
    if (CONVERSA_SOLTA.test(comando) || comando.length < 3) return confirmacao(d, turn.now, "dossie_confirm_retry");
    // Texto curto que parece nome ou bairro: o corretor está corrigindo, não mudando de assunto. Sem adivinhar qual
    // dos dois ele quis trocar, a confirmação fica aberta e diz como corrigir.
    if (!d.avisou && pareceResposta(texto) && comando.split(/\s+/).length <= 4) {
      const r = confirmacao({ ...d, avisou: true }, turn.now, "dossie_confirm_hint", "Para trocar o nome ou o bairro, cancele e peça o dossiê de novo.");
      // O aviso não renova o prazo: a confirmação vence na hora em que já ia vencer.
      if (r.pending) r.pending.expiresAt = p.expiresAt;
      return r;
    }
    return null;
  }
  if (!d.destinatarios || !d.bairro)
    return finish(PERGUNTA_DESTINATARIOS, "dossie_ask_destinatarios", pendente("dossie_destinatarios", volta ? { retomar: volta } : {}, turn.now));
  // A mesma chave em toda retentativa da mesma confirmação: se a primeira chegou, o servidor devolve o MESMO dossiê.
  const chave = d.chave ?? turn.messageId;
  const r = await action(
    "dossie.create",
    { destinatarios: d.destinatarios, bairro: d.bairro, ...(d.cidade ? { cidade: d.cidade } : {}) },
    chave,
  );
  /** A pendência volta com a chave guardada: a retentativa (ou um pedido novo com os mesmos dados) reusa a mesma. */
  const comChave = (reply: string, evento: string): Result => ({
    ...confirmacao({ ...d, chave }, turn.now, evento),
    reply: `${reply}\nResponda 1 para tentar de novo ou 2 para cancelar.`,
    saidas: undefined,
  });
  if (!r || r.status >= 500) return comChave(FALHA_GENERICA, "dossie_create_unconfirmed");
  if (r.status === 403) return finish(SEM_PERMISSAO, "dossie_denied", volta);
  // 409 (limite, conflito, execução em andamento; a simulação não cria nada e segue como erro comum): não vira uma segunda criação. A chave fica, e "1" só repete a MESMA.
  // Limite de dossiês: tentar de novo não muda nada; encerra com a mensagem da plataforma.
  if (r.status === 409 && r.body.error === "limite") return finish(mensagemDaPlataforma(r.body) || FALHA_GENERICA, "dossie_create_limit", volta);
  if (r.status === 409 && r.body.error !== "simulation_effect_denied") return comChave(mensagemDaPlataforma(r.body) || FALHA_GENERICA, "dossie_create_conflict");
  const url = urlSegura(r.body.url);
  const pdf = urlSegura(r.body.pdfUrl);
  if (r.status >= 400 || typeof r.body.id !== "string" || !url) {
    // Validação (4xx): a chave não vale mais.
    const msg = r.status >= 400 && r.status < 500 ? mensagemDaPlataforma(r.body) : "";
    return finish(msg || FALHA_GENERICA, "dossie_create_failed", volta);
  }
  return finish(
    `Pronto, seu dossiê para ${d.destinatarios} está no ar:\n${url}\n\n${pdf ? `PDF para enviar: ${pdf}\n\n` : ""}Você vê em Meu perfil quando ele for aberto.`,
    "dossie_created",
    volta,
  );

  /** Junta o que já se sabe com o que chegou e pergunta UMA coisa por vez, ou confirma. A chave só sobrevive a dados iguais. */
  function avancar(atual: DadosDoDossie, novos: Campos, now: number): Result {
    const dossie: DadosDoDossie = { ...atual, ...novos };
    if (dossie.chave && !mesmosDados(atual, dossie)) delete dossie.chave;
    if (!dossie.destinatarios) return { reply: PERGUNTA_DESTINATARIOS, event: "dossie_ask_destinatarios", pending: pendente("dossie_destinatarios", dossie, now) };
    if (!dossie.bairro) return { reply: PERGUNTA_BAIRRO, event: "dossie_ask_bairro", pending: pendente("dossie_bairro", dossie, now) };
    return confirmacao(dossie, now, "dossie_confirm");
  }
}
