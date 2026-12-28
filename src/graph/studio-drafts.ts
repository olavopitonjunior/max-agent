import { imobproBase } from "@/lib/http";
import { textoDasSaidas, urlDeImagemPermitida, type SaidaDoTurno } from "@/lib/transport/saidas";
import type { OpcaoInterativa } from "@/lib/transport/types";
import type { MarketingPending } from "./marketing";
import { RECUSA_SEM_VOLTA, ecoDaPeca, pecaPedida, type PecaLayout } from "./studio-pecas";

interface PropertyChoice {
  id: string;
  tipo?: string;
  bairro?: string;
  cidade?: string;
  finalidade?: string;
  dormitorios?: number;
  area?: number | string;
}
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
  /** A forma rica do turno (botões com imagem, imagens). `reply` é o texto dele. */
  saidas?: SaidaDoTurno[];
};

/** Validade da escolha de proposta e da revisão (o corretor pensa, olha a foto, volta). */
const VALIDADE_DO_ESTUDIO_MS = 30 * 60000;
/** Visita aberta e lançamento só se criam no estúdio: o Max não coleta nada dessas peças e não escreve. */
const FRASE_NO_ESTUDIO = "Essa peça precisa de data e horário (ou dos dados do registro) e se cria no estúdio, não por aqui.";
const NOMES_DA_COMPOSICAO: Record<string, string> = { price: "Preço", photo: "Foto", headline: "Frase" };
const CORPO_MAXIMO = 1000;
const COMANDO_CANCELAR = /^(?:cancelar|cancela|cancele)$/;
const COMANDO_GERAR =
  /^(?:(?:sim|ok|pode|claro)[\s,]+)?(?:gerar|gera|gere|pode gerar)(?:\s+(?:a\s+)?(?:arte|assim|isso))?$|^(?:sim|pode|pode sim|confirmo)$/;
/** O "sim" que cria uma peça nova: inequívoco. "ok", "pode", "claro" e o resto NÃO criam (a pendência é descartada). */
const SIM_DA_CONFIRMACAO = /^(?:sim|pode sim|confirmo|pode criar)$/;
const NAO_DA_CONFIRMACAO = /^(?:cancelar|cancela|cancele|nao|nao,? obrigad[oa]|nao quero(?: mais)?|desisto|deixa pra la(?: mesmo)?|deixa quieto|esquece)$/;
const COMANDO_AJUSTAR = /^(?:quero\s+)?(?:ajustar|ajusta|ajuste)$/;
const COMANDO_NUMERO = /^(?:opcao\s*)?([123])$/;
/** Escolha de proposta: "2", "a 2", "opção 2", "proposta 2", "a proposta 2", "quero a 2", "a 2 mesmo". */
const ESCOLHA_NUMERADA =
  /^(?:(?:quero|prefiro|fico com|vou de|pode ser)\s+)?(?:(?:a|o)\s+)?(?:(?:opcao|proposta|numero)\s*)?([123])(?:\s+mesmo)?$/;
/** "a primeira", "segunda", "terceira" (e no masculino). */
const ESCOLHA_ORDINAL =
  /^(?:(?:quero|prefiro|fico com|vou de|pode ser)\s+)?(?:(?:a|o)\s+)?(primeir[ao]|segund[ao]|terceir[ao])(?:\s+(?:opcao|proposta))?(?:\s+mesmo)?$/;
const CODIGO_DE_NEGOCIO = /\b[A-Z]{2,6}-\d{4}-\d{2,6}\b/;
/** Texto que começa com verbo de edição da peça ("troca a foto", "tira o preço", "deixa a frase mais curta"). */
const VERBO_DE_EDICAO =
  /^(?:troc(?:a|ar|que)|mud(?:a|ar|e)|coloc(?:a|ar|que)|poe|ponha|tir(?:a|ar|e)|remov(?:e|er|a)|deix(?:a|ar|e)|aument(?:a|ar|e)|diminu(?:i|ir|a)|encurt(?:a|ar|e)|destac(?:a|ar)|destaque|us(?:a|ar|e))\b/;
/** Vocabulário da peça: quem cita isto (fora de pergunta) está pedindo uma edição. */
const VOCABULARIO_DA_PECA = /\b(?:fotos?|frases?|titulos?|textos?|precos?|chamadas?|composicao|composicoes|legendas?)\b|\bmais curt[oa]s?\b/;
const QUERO_COM_A_PECA = /^(?:quero|prefiro)\b.*\b(?:foto|frase|titulo|texto|preco|chamada|composicao|legenda|fundo|imagem)\b/;
/** Pergunta ou pedido de consulta: citar "preço" ali não é editar a peça. */
const PERGUNTA = /\?\s*$|^(?:qual|quais|quanto|quando|como|onde|quem|o que|que|porque|por que|me|mostr\w+|list\w+|ver)\b/;

/** Minúsculas, sem acento, sem pontuação final e sem vocativo: o texto que os comandos do estúdio comparam. */
function comandoDe(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/^(?:(?:max|por favor)[\s,!]+)+/, "")
    .replace(/[.!?\s]+$/, "")
    .trim();
}
function corta(s: string, n: number): string {
  const cs = Array.from(s);
  return cs.length > n ? cs.slice(0, n - 1).join("") + "…" : s;
}
/** Domínio sem esquema: `www.x`, ou `algo.tld/...` com um TLD de verdade (não "visita.Agende"). */
const DOMINIO_SEM_ESQUEMA =
  /\bwww\.\S+|\b(?:[a-z0-9-]+\.)+(?:com|net|org|io|app|dev|ai|ly|gl|link|xyz|site|online|store|info|biz|tv|br|ia|page|click|shop|me)\b(?:\/\S*)?/gi;
/**
 * Texto vindo do CM que vai ao corretor: sem link (o do estúdio é montado aqui), nem `https://...` nem domínio sem
 * esquema, e com tamanho de mensagem. NÃO se aplica à legenda (`caption`), que é do próprio corretor.
 */
function textoDoCm(raw: unknown, n: number): string {
  return typeof raw === "string"
    ? corta(raw.replace(/https?:\/\/\S+/gi, "").replace(DOMINIO_SEM_ESQUEMA, "").replace(/\s+/g, " ").trim(), n)
    : "";
}
/** Pedido de peça NOVA no meio do estúdio (o card de sempre ou uma das cinco peças novas): recomeça o fluxo. */
function ehPecaNova(text: string, comando: string): boolean {
  return PECA_NOVA.test(comando) || pecaPedida(text) !== null;
}
function estudioPendente(p: MarketingPending | null): boolean {
  return p?.phase === "studio_proposals" || p?.phase === "studio_review";
}
/** A confirmação do "sim" (resultados, recrutamento, depoimento escolhido) e a lista de depoimentos. */
function confirmacaoDePeca(p: MarketingPending | null): boolean {
  return p?.phase === "studio_peca" || p?.phase === "studio_depoimento";
}
/**
 * A pendência de confirmação NUNCA prende a conversa: só um "sim" claro (ou, na lista, o número de um depoimento dela) e
 * o cancelamento ("não", "não quero mais", "deixa pra lá", "cancela") são dela, e só enquanto vale (30 min). Qualquer outra
 * mensagem, ou qualquer uma depois de vencida, descarta a pendência e o turno segue o caminho normal.
 */
function respondeConfirmacao(p: MarketingPending, text: string, now: number): boolean {
  if (p.expiresAt <= now) return false;
  const comando = comandoDe(text);
  if (NAO_DA_CONFIRMACAO.test(comando)) return true;
  // "sim?" também é da pendência, mas é pergunta: o passo repete a confirmação e não cria (`ehSimComDuvida`).
  if (p.phase === "studio_peca") return SIM_DA_CONFIRMACAO.test(comando);
  const n = NUMERO_DO_DEPOIMENTO.exec(comando)?.[1];
  return !!n && !!p.depoimentos?.[Number(n) - 1];
}
/** "sim?", "pode sim?": um "sim" com interrogação é dúvida e nunca cria. */
function ehSimComDuvida(text: string): boolean {
  return text.includes("?") && SIM_DA_CONFIRMACAO.test(comandoDe(text));
}
const NUMERO_DO_DEPOIMENTO = /^(?:(?:o|a)\s+)?(?:(?:numero|depoimento)\s*)?(\d{1,2})$/;
/** Nº da proposta escolhida (1..3) por "2", "a 2", "opção 2", "proposta 2", "segunda"...; `null` = não é escolha. */
function escolhaDeProposta(comando: string): number | null {
  const n = ESCOLHA_NUMERADA.exec(comando)?.[1];
  if (n) return Number(n);
  const o = ESCOLHA_ORDINAL.exec(comando)?.[1];
  return o ? { p: 1, s: 2, t: 3 }[o[0] as "p" | "s" | "t"] : null;
}
/** Consultas que o `studioDraftStep` atende COM a pendência aberta (link de rascunho, pauta, lista de rascunhos). */
function consultaDoEstudio(text: string): boolean {
  return requestedDraft(text) !== undefined || (RESUME_RASCUNHO.test(text) && RESUME_ESTUDIO.test(text)) || PAUTA.test(text) || RESUMO_DE_RASCUNHOS.test(text);
}
/** Uma edição CLARA da peça (verbo de edição no começo, ou vocabulário da peça fora de pergunta). */
function ehEdicaoDaPeca(comando: string): boolean {
  if (VERBO_DE_EDICAO.test(comando) || QUERO_COM_A_PECA.test(comando)) return true;
  return VOCABULARIO_DA_PECA.test(comando) && !PERGUNTA.test(comando);
}
/** Comandos do estúdio (os que a pendência SEMPRE atende, também vencida: respondem que o tempo acabou). */
function ehComandoDoEstudio(pending: MarketingPending, comando: string): boolean {
  return (
    COMANDO_CANCELAR.test(comando) ||
    COMANDO_GERAR.test(comando) ||
    COMANDO_AJUSTAR.test(comando) ||
    (pending.phase === "studio_proposals" ? escolhaDeProposta(comando) !== null : COMANDO_NUMERO.test(comando))
  );
}
/** Respostas curtas sem conteúdo ("ok", "oi", "sim"...): a pendência repete o pedido em vez de chamar o backend ou o Max. */
function conversaCurta(comando: string): boolean {
  return CONVERSA_SOLTA.test(comando) || comando.length < 3;
}
/**
 * A pendência do estúdio (propostas ou revisão) não sequestra a conversa. O que decide um texto:
 *  - `null`: é da pendência (comando, escolha, edição da peça, resposta curta, pedido de peça nova, consulta de
 *    rascunhos): o passo do estúdio atende;
 *  - `"vencida"`: a pendência venceu e o texto não é um comando dela: solta e o turno segue o caminho normal;
 *  - `"outro"`: com a pendência viva, o texto não é comando nem edição da peça: o turno segue o caminho normal do Max
 *    SEM a pendência (e sem chamar o backend do estúdio). Quem chama decide se ela continua viva até vencer.
 * Em `studio_review` o texto livre só é edição quando a mensagem anterior foi "ajustar" (`aguardandoAjuste`) ou
 * quando ele é claramente uma edição (`ehEdicaoDaPeca`). Não há lista de "outros assuntos": só o que é do estúdio fica.
 */
export function desvioDoEstudio(pending: MarketingPending | null, text: string, now: number): "vencida" | "outro" | "descartada" | null {
  if (!pending) return null;
  if (confirmacaoDePeca(pending)) return respondeConfirmacao(pending, text, now) ? null : "descartada";
  if (!estudioPendente(pending)) return null;
  const comando = comandoDe(text);
  const doEstudio = ehComandoDoEstudio(pending, comando);
  if (pending.expiresAt <= now) return doEstudio ? null : "vencida";
  if (doEstudio || consultaDoEstudio(text) || ehPecaNova(text, comando) || conversaCurta(comando)) return null;
  if (pending.phase === "studio_proposals") return "outro";
  if (CODIGO_DE_NEGOCIO.test(text)) return "outro";
  return pending.aguardandoAjuste || ehEdicaoDaPeca(comando) ? null : "outro";
}

/**
 * Depois de um turno que seguiu o caminho normal por causa de `desvioDoEstudio`: a pendência é solta (`true`) ou
 * continua viva até vencer (`false`, para o corretor voltar e dizer "gerar")? Vencida: solta. "Outro assunto": continua
 * viva, MENOS se o próprio turno abriu uma etapa (confirmação, fluxo, Google) ou mostrou uma lista numerada: o "sim" ou
 * o "2" seguinte seria dela, e nunca pode gerar (e cobrar) a arte nem aplicar uma proposta por engano.
 */
export function soltaPendenciaDoEstudio(
  desvio: "vencida" | "outro" | "descartada",
  turno: { pendingAction?: unknown; googlePending?: unknown; fluxo?: unknown; referencias?: unknown; googleRefs?: unknown },
): boolean {
  if (desvio === "vencida" || desvio === "descartada") return true;
  return !!(turno.pendingAction || turno.googlePending || turno.fluxo || turno.referencias || turno.googleRefs);
}

/** Estas conversas curtas não são instrução de ajuste: não gastam a cota de IA do corretor. */
const CONVERSA_SOLTA = /^(?:oi|ola|opa|obrigad[oa]|valeu|blz|beleza|tudo bem|bom dia|boa tarde|boa noite|ok|certo|entendi|hum|hmm|nao|talvez)$/;
/** Pedido de peça NOVA no meio da revisão (não é ajuste): solta a pendência e segue o fluxo de criação. */
const PECA_NOVA = /^(?:crie|cria|monte|monta|prepare|prepara|gere|gera|quero criar)\s+(?:um|uma|outro|outra|novo|nova)\s+(?:novo\s+|nova\s+|outro\s+|outra\s+)?(?:card|arte|carrossel|post|anuncio|peca)\b/;
const RESUME_RASCUNHO = /\b(rascunho[s]?|retom(?:ar|e))\b/i;
const RESUME_ESTUDIO = /\b(marketing|artes?|cards?|posts?|carrossel|est[uú]dio)\b/i;
const PAUTA =
  /(?:pr[oó]xim[ao]s?|minhas?) pautas?|pautas? (?:editoriais|editorial|de marketing)|cronograma editorial|calend[aá]rio editorial/i;
const RESUMO_DE_RASCUNHOS = /^(?:(?:max|por favor)[\s,!]+)*(?:mostr\w+|list\w+|retom\w+|abr\w+|ver|quais)\b.*\brascunhos?\b/i;

function imagemValida(url: unknown, nome: string): { url: string; nome: string } | undefined {
  const ok = urlDeImagemPermitida(url);
  return ok ? { url: ok, nome } : undefined;
}
function botoesDe(titulos: { id: string; titulo: string }[]): OpcaoInterativa[] {
  return titulos.map(({ id, titulo }) => ({ id, titulo: corta(titulo, 20) }));
}
/** Posição do item indicado em `recommended` (número do CM, ou lista dele), 0 quando não bate. */
function indicada(recommended: unknown, items: { n?: unknown }[]): number {
  const alvo = Array.isArray(recommended) ? recommended[0] : recommended;
  const porN = items.findIndex((it) => it.n === alvo);
  if (porN >= 0) return porN;
  return typeof alvo === "number" && Number.isInteger(alvo) && alvo >= 1 && alvo <= items.length ? alvo - 1 : 0;
}

/** A revisão: prévia + "Gerar" / "Ajustar" (uma arte da cota do corretor só sai no "Gerar"). */
function revisao(
  draftId: string,
  previewUrl: unknown,
  corpo: string,
  now: number,
  event: string,
  peca?: PecaLayout,
): Result {
  const link = studioLink(draftId);
  // As peças novas não têm "ajustar" por instrução (a plataforma recusa): só gerar ou cancelar.
  const corpoCurto = corta(corpo, CORPO_MAXIMO);
  const imagem = imagemValida(previewUrl, "previa.jpg");
  const segunda = peca ? { id: "op:cancelar", titulo: "Cancelar" } : { id: "op:ajustar", titulo: "Ajustar" };
  const saidas: SaidaDoTurno[] = [
    {
      tipo: "botoes",
      corpo: corpoCurto,
      opcoes: botoesDe([{ id: "op:gerar", titulo: "Gerar" }, segunda]),
      semBotao: `${corpoCurto}\nResponda gerar ou ${peca ? "cancelar" : "ajustar"}.`,
      ...(imagem ? { imagem } : {}),
      ...(link ? { semImagem: `Veja a prévia no estúdio:\n${link}` } : {}),
    },
  ];
  return {
    reply: textoDasSaidas(saidas),
    saidas,
    event,
    pending: {
      phase: "studio_review",
      draftId,
      ...(peca ? { peca } : {}),
      summary: "",
      briefId: "",
      confirmationDigest: "",
      expiresAt: now + VALIDADE_DO_ESTUDIO_MS,
    },
  };
}

function nomeDaProposta(it: Record<string, unknown>, peca: PecaLayout | undefined): string {
  if (peca === "results-card") {
    if (it.resultsDesign === "portrait") return "Retrato";
    if (it.resultsDesign === "numbers") return "Números";
  }
  if (peca === "testimonial-card") return "Trecho";
  if (peca === "recruit-card") return "Frase";
  return NOMES_DA_COMPOSICAO[String(it.composition)] ?? textoDoCm(it.label, 14);
}
const chave = (t: string): string => t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
/** O primeiro trecho da legenda que as outras propostas não têm; vazio quando ela não diferencia. Hashtag não conta. */
function trechoDaLegenda(items: Record<string, unknown>[], i: number): string {
  const trechos = (raw: unknown) =>
    (typeof raw === "string" ? raw.split(/\n+|(?<=[.!?])\s+/) : [])
      .map((t) => textoDoCm(t, 80))
      .filter((t) => /\p{L}{2}/u.test(t) && !t.startsWith("#"));
  const outras = new Set(items.flatMap((it, j) => (j === i ? [] : trechos(it.caption).map(chave))));
  return trechos(items[i].caption).find((t) => !outras.has(chave(t))) ?? "";
}
/** Começo do texto em palavras inteiras, para caber no botão ("1 · " + 16 caracteres). */
function comecoDe(texto: string): string {
  const MAXIMO = 16;
  const limpo = texto.replace(/^[^\p{L}\p{N}]+/u, "").replace(/[.!?,;:\s]+$/, "");
  if (Array.from(limpo).length <= MAXIMO) return limpo;
  let r = "";
  for (const palavra of limpo.split(" ")) {
    if (Array.from(`${r} ${palavra}`.trim()).length > MAXIMO - 1) break;
    r = `${r} ${palavra}`.trim();
  }
  return r ? `${r.replace(/[,;:]+$/, "")}…` : corta(limpo, MAXIMO);
}
/**
 * Como o corretor diferencia as propostas lendo, sem abrir a imagem. Testemunho e frase de recrutamento aparecem
 * escritos; quando o texto (ou o desenho dos resultados) se repete, entra o começo da legenda, que é o que muda.
 * Os botões só trocam de nome quando os nomes de sempre se repetem.
 */
function descreve(items: Record<string, unknown>[], peca: PecaLayout | undefined): { nomes: string[]; textos: string } {
  const padrao = items.map((it) => nomeDaProposta(it, peca) || "Opção");
  const repete = (lista: string[], i: number) => lista.filter((t) => chave(t) === chave(lista[i])).length > 1;
  if (!peca) return { nomes: padrao, textos: "" };
  const campo = peca === "testimonial-card" ? "quote" : peca === "recruit-card" ? "phrase" : "";
  const escritos = items.map((it) => (campo ? textoDoCm(it[campo], 110) : ""));
  const bases = campo ? escritos : padrao;
  const legendas = items.map((_, i) => (repete(bases, i) ? trechoDaLegenda(items, i) : ""));
  const fontes = items.map((_, i) => (repete(padrao, i) ? (repete(bases, i) ? legendas[i] : escritos[i]) : ""));
  const curtos = fontes.map((t, i) => comecoDe(t) || padrao[i]);
  // Começos iguais ("Vendi 3 imóveis em…"): pula as palavras em comum e mostra onde os textos se separam.
  const nomes = curtos.map((nome, i) => {
    const iguais = fontes.filter((t, j) => t && chave(curtos[j]) === chave(nome)).map((t) => t.split(" "));
    if (!fontes[i] || iguais.length < 2) return nome;
    const palavras = fontes[i].split(" ");
    // O maior começo em comum com QUALQUER outro: com três textos, o par mais parecido também se separa.
    const emComum = (q: string[]) => palavras.findIndex((p, n) => chave(q[n] ?? "") !== chave(p));
    const k = Math.max(...iguais.map(emComum));
    return (k > 0 && comecoDe(palavras.slice(k).join(" "))) || nome;
  });
  const linhas = items.flatMap((_, i) => {
    const partes = [
      escritos[i] ? `“${escritos[i]}”` : !campo && legendas.some(Boolean) ? padrao[i] : "",
      legendas[i] ? `legenda: “${legendas[i]}”` : "",
    ].filter(Boolean);
    return partes.length ? [`${i + 1}. ${partes.join(" · ")}`] : [];
  });
  return { nomes, textos: linhas.length ? `\n${linhas.join("\n")}` : "" };
}
/** Propostas em imagem (uma folha com as 3) + 3 botões. `null` = resposta sem o que precisa (cai no link). */
function propostas(draftId: string, body: Record<string, unknown>, now: number, peca?: PecaLayout): Result | null {
  if (body.outcome !== "proposals" || !Array.isArray(body.items)) return null;
  const items = body.items
    .filter((it): it is Record<string, unknown> => !!it && typeof it === "object" && typeof (it as { token?: unknown }).token === "string" && !!(it as { token: string }).token)
    .slice(0, 3);
  if (!items.length) return null;
  const link = studioLink(draftId);
  const rec = indicada(body.recommended, items);
  const motivo = textoDoCm(items[rec].reason, 220);
  const { nomes, textos } = descreve(items, peca);
  const corpo = corta(
    `Montei ${items.length} propostas.\nIndico a ${rec + 1}${motivo ? `: ${motivo}` : "."}${textos}`,
    CORPO_MAXIMO,
  );
  const titulos = nomes.map((nome, i) => ({ id: `op:${i + 1}`, titulo: `${i + 1} · ${nome}` }));
  const opcoes = botoesDe(titulos);
  const imagem = imagemValida(body.sheetUrl, "propostas.jpg");
  const saidas: SaidaDoTurno[] = [
    {
      tipo: "botoes",
      corpo,
      opcoes,
      semBotao: `${corpo}\n${opcoes.map((o) => o.titulo).join("\n")}\nResponda ${items.length > 1 ? items.map((_, i) => i + 1).slice(0, -1).join(", ") + " ou " + items.length : "1"}.`,
      ...(imagem ? { imagem } : {}),
      ...(link ? { semImagem: `Veja as propostas no estúdio:\n${link}` } : {}),
    },
  ];
  return {
    reply: textoDasSaidas(saidas),
    saidas,
    event: "studio_proposals",
    pending: {
      phase: "studio_proposals",
      draftId,
      ...(peca ? { peca } : {}),
      tokens: items.map((it) => String(it.token)),
      rotulos: items.map((it) => textoDoCm(it.label, 40)),
      summary: "",
      briefId: "",
      confirmationDigest: "",
      expiresAt: now + VALIDADE_DO_ESTUDIO_MS,
    },
  };
}

/** As imagens da arte final em ordem: card, páginas do carrossel, story. Só URLs do CM. */
function imagensDaArte(raw: unknown, semImagem?: string): { saida: SaidaDoTurno }[] {
  if (!Array.isArray(raw)) return [];
  const validas = raw.flatMap((im) => {
    if (!im || typeof im !== "object") return [];
    const { kind, n, url } = im as { kind?: unknown; n?: unknown; url?: unknown };
    const pos = typeof n === "number" && Number.isFinite(n) ? n : 0;
    const nome = kind === "story" ? "arte-story.jpg" : kind === "page" ? `arte-pagina-${pos || 1}.jpg` : kind === "card" ? "arte-feed.jpg" : null;
    const imagem = nome ? imagemValida(url, nome) : undefined;
    if (!imagem) return [];
    const ordem = kind === "card" ? 0 : kind === "page" ? 1 : 2;
    return [{ ordem, pos, saida: { tipo: "imagem", imagem, ...(kind === "story" ? { legenda: "Story" } : {}), ...(semImagem ? { semImagem } : {}) } as SaidaDoTurno }];
  });
  return validas.sort((a, b) => a.ordem - b.ordem || a.pos - b.pos).slice(0, 10).map(({ saida }) => ({ saida }));
}

/**
 * Passo da pendência do estúdio (propostas -> revisão -> arte). `undefined` = esta mensagem é um pedido de peça nova e
 * segue o fluxo normal de criação. `null` = não é do estúdio (outro assunto): nada é feito aqui, o turno segue o
 * caminho normal do Max e NENHUM verbo do backend é chamado. Cada chamada que cobra ou escreve leva `messageId` como chave: um clique, uma chamada;
 * depois de falha de `draft_render` NUNCA se reenvia com outra chave (a pendência é encerrada), exceto na recusa 4xx
 * com motivo (cota, cadastro): a pendência fica e o próximo "gerar" é um clique novo; a plataforma não cobra duas vezes.
 */
async function passoDoEstudio(
  turn: Turn,
  action: Action,
  previous: MarketingPending,
  finish: (reply: string, event: string, pending?: MarketingPending | null) => Result,
): Promise<Result | undefined | null> {
  const draftId = previous.draftId ?? "";
  const link = studioLink(draftId);
  const noEstudio = link ? `\n${link}` : "";
  const comando = comandoDe(turn.text);
  const manter = (reply: string, event: string) => finish(reply, event, previous);
  if (previous.expiresAt <= turn.now)
    return finish(`O tempo para responder acabou. O rascunho continua no estúdio.${noEstudio}`, "studio_expired");
  if (COMANDO_CANCELAR.test(comando))
    return finish(`Parei por aqui. O rascunho continua no estúdio.${noEstudio}`, "studio_cancelled");
  if (!link) return finish("Não encontrei o rascunho. Consulte seus rascunhos no estúdio.", "studio_unconfirmed");

  if (previous.phase === "studio_proposals") {
    const escolha = escolhaDeProposta(comando);
    if (escolha === null) {
      if (ehPecaNova(turn.text, comando)) return undefined;
      // Só o que é da escolha (sim, ajustar, ok, oi...) repete o pedido; qualquer outro texto é de outro assunto.
      if (COMANDO_GERAR.test(comando) || COMANDO_AJUSTAR.test(comando) || conversaCurta(comando))
        return manter("Escolha 1, 2 ou 3, ou diga cancelar.", "studio_proposals_retry");
      return null;
    }
    const token = previous.tokens?.[escolha - 1];
    if (!token) return manter("Escolha 1, 2 ou 3, ou diga cancelar.", "studio_proposals_retry");
    const result = await action("marketing.draft_apply", { token }, turn.messageId);
    const id = result && result.status < 400 && typeof result.body.id === "string" ? result.body.id : null;
    if (!id || id !== draftId) {
      // Resposta que o motor recusou (4xx): a proposta não vale mais, encerra. Sem resposta ou 5xx: pode tentar de novo.
      if (result && result.status >= 400 && result.status < 500) {
        const motivo = textoDoCm(result.body.message, 300);
        return finish(`${motivo || "Não consegui aplicar essa proposta."} Siga pelo estúdio:${noEstudio}`, "studio_apply_failed");
      }
      return manter("Não consegui aplicar agora. Escolha de novo, ou diga cancelar.", "studio_apply_unavailable");
    }
    return revisao(draftId, result?.body.previewUrl, "Ficou assim. Gero a arte? Usa 1 arte da sua cota do mês.", turn.now, "studio_applied", previous.peca);
  }

  // studio_review
  if (COMANDO_GERAR.test(comando)) {
    const result = await action("marketing.draft_render", { draftId }, turn.messageId);
    const ok = !!result && result.status === 200 && result.body.outcome === "ready";
    if (!ok) {
      const motivo = result && result.status >= 400 && result.status < 500 ? textoDoCm(result.body.message, 300) : "";
      // Depoimento retirado, peça que a gestão não liberou: não adianta esperar outro "gerar"; a pendência encerra.
      if (RECUSA_SEM_VOLTA.test(String(result?.body.error ?? "")))
        return finish(`${motivo || "Não dá para gerar esta peça."}\nO rascunho continua no estúdio:${noEstudio}`, "studio_render_refused");
      // Recusa com motivo (cota, cadastro): o passo continua aberto. Sem isso o "gerar" seguinte, já com a cota
      // liberada, caía no modelo geral e o corretor recebia uma resposta improvisada (visto em produção, 24/12).
      return motivo
        ? finish(
            `${motivo}\nQuando estiver liberado, responda gerar. O rascunho continua no estúdio:${noEstudio}`,
            "studio_render_refused",
            { ...previous, expiresAt: turn.now + 30 * 60000 },
          )
        : finish(`Não consegui gerar agora. Abra no estúdio para gerar e baixar:${noEstudio}`, "studio_render_failed");
    }
    const body = (result as { body: Record<string, unknown> }).body;
    // Imagem que não chega (download, tipo, tamanho, prazo do turno): UM texto com o link do estúdio, nunca silêncio.
    const imagens = imagensDaArte(body.images, `A arte foi gerada, mas não consegui anexar a imagem.\nBaixe no estúdio:${noEstudio}`).map((x) => x.saida);
    const legenda = typeof body.caption === "string" ? body.caption.trim().slice(0, 2000) : "";
    const saidas: SaidaDoTurno[] = [
      ...(imagens.length
        ? imagens
        : [{ tipo: "texto", corpo: `A arte foi gerada, mas não consegui anexar a imagem.\nBaixe no estúdio:${noEstudio}` } as SaidaDoTurno]),
      ...(legenda ? [{ tipo: "texto", corpo: `Legenda para copiar:\n${legenda}` } as SaidaDoTurno] : []),
      { tipo: "texto", corpo: `Para o vídeo ou para editar com calma, abra no estúdio:${noEstudio}` },
    ];
    return { reply: textoDasSaidas(saidas), saidas, event: "studio_rendered", pending: null };
  }
  // As peças novas não aceitam ajuste por instrução (a plataforma responde 422): nada de chamar o CM nem gastar IA.
  const semAjuste = () =>
    manter(`Esta peça não aceita ajuste por aqui. Diga gerar para seguir com esta versão, mude pelo estúdio ou diga cancelar.${noEstudio}`, "studio_adjust_unsupported");
  if (previous.peca && COMANDO_AJUSTAR.test(comando)) return semAjuste();
  if (COMANDO_AJUSTAR.test(comando))
    return finish("Diga o que mudar. Ex.: frase mais curta, outra foto, preço em destaque.", "studio_adjust_prompt", {
      ...previous,
      aguardandoAjuste: true,
    });
  if (ehPecaNova(turn.text, comando)) return undefined;
  if (COMANDO_NUMERO.test(comando) || conversaCurta(comando))
    return manter("Diga o que mudar, gerar para seguir com esta versão, ou cancelar.", "studio_review_retry");
  // Texto livre só é instrução de ajuste (cota de IA) depois de "ajustar" ou quando é claramente uma edição da peça.
  if (desvioDoEstudio(previous, turn.text, turn.now) === "outro") return null;
  if (previous.peca) return semAjuste();
  // A marca de "ajustar" vale para UM ajuste: qualquer desfecho abaixo a desliga.
  const { aguardandoAjuste: _marca, ...semMarca } = previous;
  void _marca;

  const result = await action(
    "marketing.draft_adjust",
    { draftId, instruction: corta(turn.text.trim(), 300) },
    turn.messageId,
  );
  const erro = typeof result?.body.error === "string" ? result.body.error : "";
  if (result && (result.status === 429 || erro === "marketing_limite_edicao_ia"))
    return finish(`Você chegou ao limite de ajustes com IA por agora. Dá para seguir pelo estúdio:${noEstudio}`, "studio_adjust_limit");
  if (!result || result.status >= 400)
    return finish(
      result?.status === 503 || erro === "edicao_ia_indisponivel"
        ? `O ajuste com IA não está disponível agora. Diga gerar para seguir com esta versão, ou ajuste pelo estúdio:${noEstudio}`
        : "Não consegui ajustar agora. Tente de novo, diga gerar para seguir com esta versão, ou cancelar.",
      "studio_adjust_unavailable",
      semMarca,
    );
  const mensagem = textoDoCm(result.body.message, 400);
  if (result.body.outcome === "applied")
    return revisao(
      draftId,
      result.body.previewUrl,
      `${mensagem ? mensagem + "\n" : ""}Gero assim? Usa 1 arte da sua cota do mês.`,
      turn.now,
      "studio_adjusted",
    );
  return finish(
    mensagem || "Não consegui fazer essa mudança. Diga de outro jeito, ou gerar para seguir.",
    "studio_adjust_refused",
    semMarca,
  );
}

/** Códigos da plataforma em que o problema é o imóvel escolhido, não o corretor nem o sistema. */
const RECUSA_DO_IMOVEL = /^(?:imovel_|fotos?_|aluguel_sem_valor$|preco_oculto_no_anuncio$)/;
function propertyPage(raw: unknown): PropertyChoice[] {
  return Array.isArray(raw)
    ? raw.filter((p: PropertyChoice) => typeof p?.id === "string").slice(0, 10)
    : [];
}
const FINALIDADE: Record<string, string> = { venda: "venda", locacao: "aluguel", venda_locacao: "venda e aluguel" };
/**
 * "Apartamento · 3 dorm. · 98 m² · Centro, Piracicaba · venda": o corretor distingue dois imóveis do mesmo bairro e vê
 * se o imóvel está à venda ou para alugar (a peça depende disso). Só campos que a plataforma já devolve.
 */
export function rotuloDoImovel(p: PropertyChoice): string {
  const txt = (v: unknown) => (typeof v === "string" ? textoDoCm(v, 40) : "");
  const tipoBruto = txt(p.tipo);
  const tipo = !tipoBruto || /^outros?$/i.test(tipoBruto) ? "Imóvel" : tipoBruto.charAt(0).toUpperCase() + tipoBruto.slice(1);
  const dorm = typeof p.dormitorios === "number" && p.dormitorios > 0 ? `${p.dormitorios} dorm.` : "";
  const areaN = typeof p.area === "number" ? p.area : typeof p.area === "string" ? Number(p.area.replace(",", ".")) : NaN;
  const area = Number.isFinite(areaN) && areaN > 0 ? `${Math.round(areaN)} m²` : "";
  const local = [txt(p.bairro), txt(p.cidade)].filter(Boolean).join(", ");
  const finalidade = FINALIDADE[String(p.finalidade)] ?? "";
  return [tipo, dorm, area, local, finalidade].filter(Boolean).join(" · ");
}
function propertyPrompt(items: PropertyChoice[], more: boolean) {
  return `Qual imóvel você quer divulgar?\n${items.map((p, i) => `${i + 1}. ${rotuloDoImovel(p)}`).join("\n")}${more ? "\nResponda com o número, ou diga mais imóveis para ver outros." : ""}`;
}
function linkDoEstudio(): string {
  return new URL("/marketing", imobproBase()).toString();
}
function studioLink(id: unknown): string | null {
  if (typeof id !== "string" || !/^[\w-]{1,160}$/.test(id)) return null;
  const url = new URL("/marketing", imobproBase());
  url.searchParams.set("draft", id);
  return url.toString();
}
/** undefined means a general request, null means an unusable link. */
function requestedDraft(text: string): string | null | undefined {
  if (!/^(?:(?:max|por favor)[\s,!]+)*(?:(?:quero|pode)\s+)?(?:retom(?:e|ar)|abra|abrir)\b/i.test(text))
    return undefined;
  if (!/\b(?:rascunho|carrossel|card|marketing|est[uú]dio)\b/i.test(text))
    return undefined;

  const links = text.match(/https?:\/\/[^\s<>]+/gi);
  if (!links) return text.match(/\bc[a-z0-9]{24}\b/i)?.[0];
  if (links.length !== 1) return null;
  try {
    const url = new URL(links[0].replace(/[).,!?]+$/, ""));
    const ids = url.searchParams.getAll("draft");
    if (url.origin !== new URL(imobproBase()).origin || url.pathname !== "/marketing" ||
        url.username || url.password || ids.length !== 1 || !/^[\w-]{1,160}$/.test(ids[0])) return null;
    return ids[0];
  } catch {
    return null;
  }
}
/** Only explicit requests start a draft. Questions about marketing have no effects. */
function requestsCreation(text: string): boolean {
  const command = text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/^(?:(?:oi|ola|max|por favor)[\s,!]+)+/, "")
    .trim();
  if (
    /^(?:nao|nunca|jamais|talvez|explica|explique|ensina|ensine)\b|\bnao (?:quero|crie|gere|faca|monte|prepare)\b/.test(
      command,
    )
  )
    return false;
  return /^(?:(?:eu )?(?:quero|preciso de|gostaria de) (?:que (?:voce )?)?(?:(?:criar|gerar|montar|preparar|fazer) )?(?:um[a]? |o |a |esse |essa )?(?:card|arte|imagem|carrossel|anuncio|post|peca)\b|(?:crie|cria|gere|gera|monte|monta|prepare|prepara|faca|faz)\b|pode (?:criar|gerar|montar|preparar|fazer)\b)/.test(
    command,
  );
}
export async function studioDraftStep(
  turn: Turn,
  action: Action,
): Promise<Result | null> {
  const text = turn.text.trim();
  const novaPeca = pecaPedida(text);
  let previous = turn.pending;
  // A confirmação das peças novas e a lista de depoimentos não prendem a conversa: só o "sim" claro, o número da lista e o
  // cancelamento são delas; qualquer outra mensagem (ou uma pendência vencida) a descarta e o turno segue normal.
  if (previous && confirmacaoDePeca(previous) && !respondeConfirmacao(previous, text, turn.now)) previous = null;
  // Pedido de peça nova no meio da escolha do imóvel: recomeça.
  if (novaPeca && previous?.phase === "studio_property") previous = null;
  const finish = (
    reply: string,
    event: string,
    pending: MarketingPending | null = null,
  ) => ({ reply, event, pending });
  const selection = previous?.phase === "studio_property";
  const confirmando = confirmacaoDePeca(previous);
  const emEstudio = estudioPendente(previous);
  if (previous && !selection && !confirmando && !emEstudio && previous.phase !== "tracking") return null;
  const target = requestedDraft(text);
  const resume = RESUME_RASCUNHO.test(text) && RESUME_ESTUDIO.test(text);
  const agenda = PAUTA.test(text);
  const artwork =
    (/\b(arte|card|an[uú]ncio|post|carrossel)\b/i.test(text) ||
      /(?:imagem|peça).*(?:marketing|divulg|im[oó]vel|public|institucional|educativ)/i.test(
        text,
      )) &&
    !/\bv[ií]deo\b/i.test(text);
  // A pendência do estúdio responde a 1/2/3, gerar, ajustar, cancelar e texto livre; só o link de rascunho, a pauta
  // e o pedido explícito de lista seguem para os ramos antigos.
  const estudioAtivo = emEstudio && target === undefined && !agenda && !RESUMO_DE_RASCUNHOS.test(text);
  if (!selection && !confirmando && !estudioAtivo && target === undefined && !resume && !agenda && !artwork && !novaPeca) return null;
  if (!turn.policy.includes("marketing.read"))
    return finish("Marketing não está liberado para você.", "studio_denied");
  if (estudioAtivo && previous) {
    if (!turn.canWrite || !turn.policy.includes("marketing.generate"))
      return finish("A criação de peças não está liberada para você.", "studio_denied");
    const passo = await passoDoEstudio(turn, action, previous, finish);
    if (passo) return passo;
    // Outro assunto: nada do estúdio, o turno segue o caminho normal (a pendência fica como está).
    if (passo === null) return null;
  }
  if (target !== undefined) {
    if (!target) return finish("Envie o link de um rascunho do seu estúdio.", "studio_invalid_link");
    const result = await action("marketing.draft_get", { draftId: target });
    if (!result || result.status !== 200 || result.body.id !== target)
      return finish("Não consegui abrir esse rascunho na sua conta.", "studio_resume_unavailable");
    // Depoimento que o cliente retirou: o rascunho fica só para leitura, e o aviso é o da plataforma, não o nosso.
    if (result.body.depoimentoRevogado === true)
      return finish(
        `${textoDoCm(result.body.aviso, 300) || "O cliente retirou a autorização deste depoimento. O rascunho fica só para leitura."}\n${studioLink(target)}`,
        "studio_resume_revoked",
      );
    return finish(`Abra seu rascunho no estúdio.\n${studioLink(target)}`, "studio_resume");
  }
  if (agenda || resume) {
    const result = await action(
      agenda ? "marketing.editorial_list" : "marketing.draft_list",
      {},
    );
    if (!result || result.status >= 400 || !Array.isArray(result.body.items))
      return finish(
        "Não consegui consultar seu estúdio agora.",
        "studio_query_failed",
      );
    const rows = result.body.items
      .slice(0, 8)
      .flatMap((item: unknown, i: number) => {
        if (!item || typeof item !== "object") return [];
        if (
          agenda &&
          "title" in item &&
          "date" in item &&
          typeof item.title === "string" &&
          typeof item.date === "string"
        ) {
          const link = studioLink("draftId" in item ? item.draftId : undefined);
          return [
            `${item.date.slice(0, 10)} · ${item.title}${link ? "\n" + link : ""}`,
          ];
        }
        const link = studioLink("id" in item ? item.id : undefined);
        return link
          ? [
              `${i + 1}. ${"format" in item && item.format === "carousel" ? "Carrossel" : "Card"} · versão ${"version" in item ? item.version : "atual"}\n${link}`,
            ]
          : [];
      });
    return finish(
      rows.length
        ? rows.join("\n\n")
        : agenda
          ? "Você ainda não tem pautas pendentes."
          : "Você ainda não tem rascunhos.",
      "studio_list",
    );
  }
  if (!turn.canWrite || !turn.policy.includes("marketing.generate"))
    return finish(
      "A criação de peças não está liberada para você.",
      "studio_denied",
    );
  // Visita aberta e lançamento só se criam no estúdio: nenhuma pergunta, nenhuma escrita, nenhuma pendência.
  if (novaPeca === "open-house-card" || novaPeca === "launch-card")
    return finish(`${FRASE_NO_ESTUDIO}\n${linkDoEstudio()}`, "studio_peca_no_estudio");
  /** Motivo que a plataforma mandou para o corretor (4xx com `message`); vazio quando não há. */
  const motivoDe = (r: { status: number; body: Record<string, unknown> } | null) =>
    r && r.status >= 400 && r.status < 500 ? textoDoCm(r.body.message, 300) : "";
  async function create(brief: string, propertyId?: string, selecao?: MarketingPending) {
    const result = await action(
      "marketing.draft_create",
      {
        brief,
        format: /carrossel/i.test(brief) ? "carousel" : "card",
        ...(propertyId ? { propertyId } : {}),
      },
      turn.messageId,
    );
    const link =
      result && result.status < 400 ? studioLink(result.body.id) : null;
    const recusa = motivoDe(result);
    if (recusa) {
      // Recusa por causa do IMÓVEL (fora de venda, sem foto, sem aluguel): a lista continua aberta para outro número.
      const doImovel = RECUSA_DO_IMOVEL.test(String(result?.body.error ?? ""));
      return selecao && doImovel
        ? finish(`${recusa}\nEscolha outro número ou diga cancelar.`, "studio_property_refused", {
            ...selecao,
            expiresAt: turn.now + 10 * 60000,
          })
        : finish(recusa, "studio_create_refused");
    }
    // Card com imóvel: propostas em imagem (PR-C). Só aqui; carrossel e peça sem imóvel seguem com o link.
    // Com `MAX_PAID_KILL` as propostas (modelo de IA no servidor) nem são pedidas: resposta de sempre, com o link.
    if (link && propertyId && !/carrossel/i.test(brief) && result && typeof result.body.id === "string" && process.env.MAX_PAID_KILL !== "true") {
      const proposals = await action("marketing.draft_proposals", {
        draftId: result.body.id,
        instruction: corta(brief, 300),
      });
      const montadas =
        proposals && proposals.status === 200 ? propostas(result.body.id, proposals.body, turn.now) : null;
      if (montadas) return montadas;
      const semProposta = motivoDe(proposals);
      if (semProposta)
        return finish(`${semProposta}\nO rascunho ficou no estúdio:\n${link}`, "studio_proposals_refused");
    }
    return link
      ? finish(
          `Seu rascunho está no estúdio. Entre com sua conta para revisar, editar e baixar a peça.\n${link}`,
          "studio_prepared",
        )
      : finish(
          "Não consegui criar o rascunho agora. Tente de novo em instantes ou crie pelo estúdio.",
          "studio_unconfirmed",
        );
  }
  /** O eco antes do "sim" (resultados, recrutamento, depoimento escolhido): nada é criado antes dele. */
  function confirma(peca: PecaLayout, brief: string, testimonialId?: string): Result {
    const eco = ecoDaPeca(peca);
    const saidas: SaidaDoTurno[] = [
      {
        tipo: "botoes",
        corpo: eco,
        opcoes: botoesDe([{ id: "op:sim", titulo: "Sim" }, { id: "op:cancelar", titulo: "Cancelar" }]),
        semBotao: eco,
      },
    ];
    const pending: MarketingPending = {
      phase: "studio_peca",
      peca,
      ...(testimonialId ? { testimonialId } : {}),
      summary: brief,
      briefId: "",
      confirmationDigest: "",
      expiresAt: turn.now + VALIDADE_DO_ESTUDIO_MS,
    };
    return { reply: textoDasSaidas(saidas), saidas, event: "studio_peca_confirm", pending };
  }
  /**
   * Cria o rascunho de resultados, recrutamento ou depoimento e pede as propostas. A escrita só chega aqui depois do "sim".
   * A recusa da plataforma volta como ela mandou (4xx com `message`).
   */
  async function criaPeca(peca: PecaLayout, brief: string, testimonialId?: string) {
    const result = await action(
      "marketing.draft_create",
      { brief: corta(brief, 1000), format: "card", layout: peca, ...(testimonialId ? { testimonialId } : {}) },
      turn.messageId,
    );
    const recusa = motivoDe(result);
    // Contractmaker anterior às peças novas: não conhece `layout` e devolve 400 sem motivo. Frase clara, sem o "não consegui" genérico.
    if (!recusa && result?.status === 400 && !result.body.message)
      return finish(
        `Esta versão do estúdio ainda não cria esta peça por aqui. Crie pela tela do estúdio:\n${linkDoEstudio()}`,
        "studio_layout_unsupported",
      );
    if (recusa) return finish(recusa, "studio_create_refused");
    const id = result && result.status < 400 && typeof result.body.id === "string" ? result.body.id : null;
    const link = id ? studioLink(id) : null;
    if (id && link && process.env.MAX_PAID_KILL !== "true") {
      const proposals = await action("marketing.draft_proposals", { draftId: id, instruction: corta(brief, 300) });
      const montadas = proposals && proposals.status === 200 ? propostas(id, proposals.body, turn.now, peca) : null;
      if (montadas) return montadas;
      const semProposta = motivoDe(proposals);
      if (semProposta) return finish(`${semProposta}\nO rascunho ficou no estúdio:\n${link}`, "studio_proposals_refused");
    }
    return link
      ? finish(`Seu rascunho está no estúdio. Entre com sua conta para revisar, editar e baixar a peça.\n${link}`, "studio_prepared")
      : finish("Não consegui criar o rascunho agora. Tente de novo em instantes ou crie pelo estúdio.", "studio_unconfirmed");
  }
  /** Depoimento: só da lista dos AUTORIZADOS e ativos do corretor. Não existe caminho para cadastrar um pelo WhatsApp. */
  async function listaDeDepoimentos(brief: string): Promise<Result> {
    const r = await action("marketing.testimonial_list", {});
    const itens =
      r && r.status === 200 && Array.isArray(r.body.items)
        ? r.body.items
            .filter((it): it is Record<string, unknown> => !!it && typeof it === "object" && /^[\w-]{1,160}$/.test(String((it as { id?: unknown }).id ?? "")))
            .slice(0, 8)
        : null;
    if (!itens) return finish("Não consegui consultar seus depoimentos agora. Tente de novo em instantes.", "studio_depoimento_unavailable");
    if (!itens.length) {
      const aviso = textoDoCm(r?.body.message, 300) || "Você ainda não tem depoimento autorizado. Registre no estúdio, em Depoimentos.";
      return finish(`${aviso}\n${linkDoEstudio()}`, "studio_depoimento_empty");
    }
    const linhas = itens.map((it, i) => {
      const quem = [it.nome, it.relacao, it.bairro, it.cidade].map((v) => textoDoCm(v, 40)).filter(Boolean).join(", ");
      return `${i + 1}. “${textoDoCm(it.frase, 90)}”${quem ? ` — ${quem}` : ""}`;
    });
    return finish(`Qual depoimento você quer usar?\n${linhas.join("\n")}\nResponda com o número, ou diga cancelar.`, "studio_depoimento_list", {
      phase: "studio_depoimento",
      peca: "testimonial-card",
      depoimentos: itens.map((it) => String(it.id)),
      summary: brief,
      briefId: "",
      confirmationDigest: "",
      expiresAt: turn.now + VALIDADE_DO_ESTUDIO_MS,
    });
  }
  // Daqui em diante `previous` só existe nestas duas fases se a mensagem é dela (sim, número da lista, cancelamento).
  if (previous?.phase === "studio_depoimento" || previous?.phase === "studio_peca") {
    const comando = comandoDe(text);
    if (NAO_DA_CONFIRMACAO.test(comando)) return finish("Tudo bem, não criei nada.", "studio_cancelled");
    if (previous.phase === "studio_depoimento") {
      const id = previous.depoimentos?.[Number(NUMERO_DO_DEPOIMENTO.exec(comando)?.[1]) - 1];
      // Escolher da lista ainda não é o "sim": o eco antes de criar, como em toda escrita.
      return id ? confirma("testimonial-card", previous.summary, id) : finish("Seleção encerrada.", "studio_cancelled");
    }
    // Repete o eco com o prazo ORIGINAL: a dúvida não renova a pendência.
    if (ehSimComDuvida(text)) {
      const eco = confirma(previous.peca ?? "results-card", previous.summary, previous.testimonialId);
      return { ...eco, pending: { ...eco.pending!, expiresAt: previous.expiresAt } };
    }
    return criaPeca(previous.peca ?? "results-card", previous.summary, previous.testimonialId);
  }
  if (selection && previous) {
    if (previous.expiresAt <= turn.now || /^cancelar$/i.test(text))
      return finish("Seleção encerrada.", "studio_cancelled");
    if (/mais im[oó]veis/i.test(text) && previous.cursor) {
      const more = await action("property.list", {
        limite: 10,
        cursor: previous.cursor,
      });
      const items =
        more && more.status < 400 ? propertyPage(more.body.items) : [];
      const cursor =
        typeof more?.body.nextCursor === "string"
          ? more.body.nextCursor
          : undefined;
      return items.length
        ? finish(propertyPrompt(items, !!cursor), "studio_selection", {
            ...previous,
            properties: items,
            cursor,
          })
        : finish(
            "Não consegui consultar outra página agora.",
            "studio_selection",
            previous,
          );
    }
    if (!/^\d+$/.test(text) || !previous.properties?.[Number(text) - 1])
      return finish(
        "Escolha o número do imóvel ou diga cancelar.",
        "studio_selection",
        previous,
      );
    const escolhido = previous.properties[Number(text) - 1];
    return create(previous.summary, escolhido.id, previous);
  }
  // Resultados, recrutamento e o depoimento escolhido da lista não passam pela carteira.
  if (novaPeca === "testimonial-card") return listaDeDepoimentos(text);
  if (novaPeca) return confirma(novaPeca, text);
  if (!novaPeca && !requestsCreation(text))
    return finish(
      "Para preparar uma peça, diga por exemplo “crie um card educativo sobre visitas” ou “crie uma arte para um imóvel da minha carteira”.",
      "studio_help",
    );
  if (/educativ|institucional|marketing pessoal|sem im[oó]vel/i.test(text))
    return create(text);
  const properties = await action("property.list", { limite: 10 });
  if (
    !properties ||
    properties.status >= 400 ||
    !Array.isArray(properties.body.items)
  ) {
    return finish(
      "Não consegui consultar sua carteira agora. Tente novamente ou abra a ficha no estúdio.",
      "studio_query_failed",
    );
  }
  const items = propertyPage(properties.body.items);
  const cursor =
    typeof properties?.body.nextCursor === "string"
      ? properties.body.nextCursor
      : undefined;
  if (!items.length)
    return finish(
      "Não encontrei imóveis disponíveis na sua carteira. Para conteúdo sem imóvel, peça um card educativo ou institucional.",
      "studio_no_properties",
    );
  return finish(propertyPrompt(items, !!cursor), "studio_selection", {
    phase: "studio_property",
    properties: items,
    cursor,
    summary: text,
    briefId: "",
    confirmationDigest: "",
    expiresAt: turn.now + 10 * 60000,
  });
}
