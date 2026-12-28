/**
 * As peças novas do estúdio pelo WhatsApp (par do Contractmaker, `docs/max.md` §marketing). O Max CRIA três: resultados,
 * recrutamento e depoimento (escolhido da lista). Visita aberta e lançamento só se criam no estúdio: o Max não coleta
 * dia, hora, número, nome, preço, registro nem cartório por conversa. Regras PURAS, sem modelo e sem rede.
 * A Dica de visita (`tipItems`) NÃO é deste par.
 */

export type PecaLayout = "results-card" | "open-house-card" | "testimonial-card" | "recruit-card" | "launch-card";

/** Minúsculas, sem acento. */
const norm = (text: string): string => text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();

/**
 * Gramática POSITIVA e curta, sem lista de bloqueio. A frase inteira tem de ser, colada:
 *   [saudação] + verbo de criar + objeto de marketing + ligação (de/do/com/para/sobre + artigo) + assunto.
 * "quero/preciso de" só valem colados ao objeto; "para postar/publicar/divulgar" sozinho não basta; tarefa, lembrete,
 * proposta, contrato e cadastro nunca batem porque não são objeto. O que sobra segue o fluxo normal do Max.
 */
const SAUDACAO = "(?:(?:oi|ola|max|bom dia|boa tarde|boa noite|por favor)[\\s,!.]+)*";
const PEDIDO =
  "(?:(?:pode\\s+)?(?:me\\s+)?(?:crie|cria|criar|faz|faca|fazer|monta|monte|montar|gere|gera|gerar|prepara|prepare|preparar)|(?:quero|queria|preciso\\s+de|gostaria\\s+de)(?:\\s+(?:criar|fazer|montar|gerar|preparar))?)";
const OBJETO = "(?:(?:um|uma|o|a|outro|outra|novo|nova)\\s+)*(?:cards?|artes?|posts?|stor(?:y|ies)|pecas?|anuncios?|banners?)";
const LIGACAO = "\\s+(?:de|do|da|dos|das|com|para|pra|sobre)\\s+(?:(?:o|a|os|as|um|uma|meu|minha|meus|minhas|nosso|nossa)\\s+)*";
const ASSUNTO: [string, PecaLayout][] = [
  ["recrut\\w*|(?:captar|atrair|contratar)\\s+(?:novos\\s+)?corretores|novos\\s+corretores", "recruit-card"],
  ["depoimentos?", "testimonial-card"],
  ["lancamentos?", "launch-card"],
  ["visitas?\\s+abertas?|open\\s*house|casa\\s+aberta", "open-house-card"],
  ["resultados?|vendas", "results-card"],
];
/** Resultados/vendas: o assunto TERMINA a frase ou só leva estes acabamentos; "vendas do apartamento 302" é da carteira. */
const ACABAMENTO_DOS_RESULTADOS =
  "(?:\\s+(?:meus|minhas|do\\s+corretor|do\\s+ano|dos\\s+ultimos\\s+\\d{1,2}\\s+meses))*[\\s.!]*$";
const GRAMATICA = ASSUNTO.map(
  ([assunto, layout]) =>
    [
      new RegExp(
        `^${SAUDACAO}${PEDIDO}\\s+${OBJETO}${LIGACAO}(?:${assunto})${layout === "results-card" ? ACABAMENTO_DOS_RESULTADOS : "\\b"}`,
      ),
      layout,
    ] as const,
);

/** A peça nova que o texto PEDE; `null` = não é pedido de peça (segue o fluxo normal). */
export function pecaPedida(text: string): PecaLayout | null {
  const t = norm(text);
  return GRAMATICA.find(([re]) => re.test(t))?.[1] ?? null;
}

/** O eco antes do "sim" das três peças que o Max cria: nada digitado por ele, só o que a plataforma entrega. */
export const CONFIRMA = "Confirma? Responda sim para criar, ou cancelar.";
export function ecoDaPeca(peca: PecaLayout): string {
  const o =
    peca === "results-card"
      ? "Vou criar o card de resultados com as suas vendas fechadas. Os números vêm da plataforma; eu não digito nenhum."
      : peca === "recruit-card"
        ? "Vou criar a peça de recrutamento de corretores. As frases vêm do catálogo da plataforma e você escolhe uma antes de gerar."
        : "Vou criar o card com o depoimento que você escolheu na lista (só depoimentos autorizados pelo cliente).";
  return `${o}\n${CONFIRMA}`;
}

/** Recusas sem volta: a peça não existe para este corretor ou este depoimento (encerra a pendência). */
export const RECUSA_SEM_VOLTA = /^(?:recrutamento_so_gestao|depoimento_revogado|depoimento_nao_encontrado)$/;
