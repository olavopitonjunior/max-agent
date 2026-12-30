import { normalizar } from "./ancora-do-envio";

/**
 * Cópias: arquivos de MESMO nome no MESMO negócio. A pergunta "qual destes?" juntava todas numa linha "(3 arquivos com
 * esse nome)" e nenhuma resposta escolhia uma. Aqui cada cópia vira uma linha numerada com a data, da mais nova à mais
 * antiga, e a resposta ("2", "o mais recente", "o de 12/12") é lida contra a MESMA ordem que a pessoa viu.
 */
type Copia = { ref: string; nome: string; negocio?: string; pai?: string; criadoEm?: string | null };

/** Linhas numeradas mostradas; o número só vale para elas. */
export const COPIAS_MOSTRADAS = 8;
const FUSO = "America/Sao_Paulo";

const partesDaData = (iso: string) => {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", { timeZone: FUSO, day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" })
      .formatToParts(new Date(iso))
      .map((x) => [x.type, x.value])
  );
  return { dia: Number(p.day), mes: Number(p.month), ano: Number(p.year), hora: Number(p.hour), minuto: Number(p.minute), segundo: Number(p.second), data: `${p.day}/${p.month}/${p.year}`, hm: `${p.hour}:${p.minute}`, hms: `${p.hour}:${p.minute}:${p.second}` };
};
const ateOMinuto = (iso: string): string => {
  const p = partesDaData(iso);
  return `${p.data} às ${p.hm}`;
};
/** Data da cópia como a pessoa lê. Os segundos só aparecem quando outra cópia é do mesmo minuto. */
export const quandoDaCopia = (iso: string, todas: readonly Copia[] = []): string => {
  const doMinuto = todas.filter((c) => c.criadoEm && ateOMinuto(c.criadoEm) === ateOMinuto(iso)).length;
  const p = partesDaData(iso);
  return doMinuto > 1 ? `${p.data} às ${p.hms}` : ateOMinuto(iso);
};
/** "O mais recente" só decide quando há UMA cópia mais nova. */
export const temAMaisRecente = (copias: readonly Copia[]): boolean => quandoDaCopia(copias[0]?.criadoEm ?? "", copias) !== quandoDaCopia(copias[1]?.criadoEm ?? "", copias);

const limpo = (t: string | undefined) => (t ?? "").replace(/\s+/g, " ").trim().toLowerCase();

/**
 * As cópias, da mais nova à mais antiga, se TODOS os itens são cópias do mesmo arquivo. No mesmo
 * minuto, a linha mostra os segundos. `null`: lista mista, negócios diferentes, item sem data ou todas do mesmo segundo.
 */
export function copiasEmOrdem<T extends Copia>(itens: readonly T[]): T[] | null {
  if (itens.length < 2) return null;
  const chave = (i: T) => JSON.stringify([limpo(i.nome), limpo(i.negocio), i.pai ?? ""]);
  if (itens.some((i) => chave(i) !== chave(itens[0]!) || !i.ref || !i.criadoEm || Number.isNaN(Date.parse(i.criadoEm)))) return null;
  // Com o horário idêntico ao segundo, linhas numeradas iguais não ajudam a escolher.
  if (new Set(itens.map((i) => Math.floor(Date.parse(i.criadoEm!) / 1000))).size < 2) return null;
  return [...itens].sort((a, b) => Date.parse(b.criadoEm!) - Date.parse(a.criadoEm!) || a.ref.localeCompare(b.ref));
}

const ORDINAIS = ["primeir", "segund", "terceir", "quart", "quint", "sext", "setim", "oitav"];
const MESES = ["janeiro", "fevereiro", "marco", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
/** Palavras que podem acompanhar a escolha. Lista fechada: qualquer outra ("não", "do Bruno", "está certa") a desfaz. */
const EM_VOLTA = new Set(
  ("a o as os e de do da dos das em no na um uma sim ok pode ser me quero queria prefiro manda mandar mande envia enviar envie passa passar baixa baixar " +
    "por favor pf pfv favor agora obrigado obrigada numero opcao arquivo documento anexo copia versao pdf esse essa este esta dia as").split(" ")
);

/**
 * Lê a resposta à lista numerada de cópias. `{ ref }`: escolheu uma; `"em_duvida"`: fala da escolha e não aponta uma só
 * ("1 e 2", "a última", "9"); `null`: não é escolha de cópia (segue a leitura de sempre).
 */
export function escolhaDaCopia(texto: string, copias: readonly Copia[]): { ref: string } | "em_duvida" | null {
  // `normalizar` faz "é" virar "e": "a 1 é do Bruno" é comentário.
  // "ñ quero a 2" e "n quero a 2" são "não quero": o "n" só vale colado ao número ("nº 2").
  if (/(?<!\p{L})[éñ](?!\p{L})/iu.test(texto.normalize("NFC"))) return null;
  let t = ` ${texto.normalize("NFD").replace(/\p{M}+/gu, "").toLowerCase().replace(/(\d)\s*[ºª°]/g, "$1 ").replace(/\b(\d)[oa]\b/g, "$1 ").replace(/\bn(?:[º°.]|\s)*(?=\d)/g, " ")} `;
  // A data copiada da lista ("12/12/2026 às 12:30"): o "às" aqui não é hora de compromisso.
  t = t.replace(/(\d{1,2}\/\d{1,2}(?:\/\d{2,4})?)\s+as\s+(?=\d{1,2}\s*(?::|h))/g, "$1 ");
  // "A do 2", "a do negócio 2": pode ser o negócio 2, não a cópia 2.
  if (/\bd[oa]\s+(?:(?:negocio|item|cod|codigo)\s+)?\d{1,3}\b(?!\s*[/:h]|\s+de\s+[a-z])/.test(t)) return null;
  // "Pode ser na segunda" é o dia da semana; "às 14h30" sozinho é hora de compromisso ("a das 14:30" é a cópia).
  const diaDaSemana = /\b(?:n[ao]|ser)\s+(?:segund|quart|quint|sext)a\b/.test(t) || (/\b(?:mand|envi|pass)[a-z]*\b/.test(t) && /(?<!\b[ao]\s+)\b(?:segund|quart|quint|sext)a\b/.test(t));
  if (diaDaSemana || /\bas\s+\d{1,2}\s*(?::|h)/.test(t)) return null;
  // "Me manda no dia 1", "pode mandar 12/12", "em 1 de outubro": quando mandar, não qual cópia.
  if (/\bdia\s+\d/.test(t) && !/\bd[oa]\s+dia\s+\d/.test(t) && !/^\s*[oa]?\s*dia\s+\d{1,2}[\s.!]*$/.test(t)) return null;
  if (/\b(?:em|no|(?:mand|envi|pass)[a-z]*)\s+(?:(?:em|no)\s+)?\d{1,2}\s*(?:\/|:|h|de\s)/.test(t)) return null;
  // "As 2", "os 2": as duas, não a de número 2.
  if (/\b[ao]s\s+\d{1,2}\b/.test(t)) return "em_duvida";
  const datas = copias.map((c) => (c.criadoEm ? partesDaData(c.criadoEm) : null));
  const criterios: ((i: number) => boolean)[] = [];
  let ambigua = false;
  const tirar = (re: RegExp, usar: (m: string[]) => void) => {
    t = t.replace(re, (...m) => {
      usar(m as string[]);
      return " ";
    });
  };
  tirar(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{4}|\d{2}))?\b/g, (m) => {
    const ano = m[3] ? Number(m[3].length === 2 ? `20${m[3]}` : m[3]) : null;
    criterios.push((i) => datas[i]?.dia === Number(m[1]) && datas[i]?.mes === Number(m[2]) && (ano === null || datas[i]?.ano === ano));
  });
  tirar(new RegExp(`\\b(\\d{1,2}) de (${MESES.join("|")})(?: de (\\d{4}))?\\b`, "g"), (m) =>
    criterios.push((i) => datas[i]?.dia === Number(m[1]) && datas[i]?.mes === MESES.indexOf(m[2]!) + 1 && (!m[3] || datas[i]?.ano === Number(m[3]))));
  tirar(/\bdia (\d{1,2})\b/g, (m) => criterios.push((i) => datas[i]?.dia === Number(m[1])));
  tirar(/\b(\d{1,2})(?::|h)(\d{2})(?::(\d{2}))?\b/g, (m) =>
    criterios.push((i) => datas[i]?.hora === Number(m[1]) && datas[i]?.minuto === Number(m[2]) && (!m[3] || datas[i]?.segundo === Number(m[3]))));
  tirar(/\bmais (?:recente|nov[oa]|atual|atualizad[oa])\b|\brecente\b/g, () => criterios.push((i) => i === 0 && temAMaisRecente(copias)));
  tirar(/\bmais (?:antig[oa]|velh[oa])\b/g, () => criterios.push((i) => i === copias.length - 1 && copias[i - 1]?.criadoEm !== copias[i]?.criadoEm));
  // "A última" pode ser a mais nova ou a do fim da lista.
  tirar(/\bultim[oa]\b/g, () => (ambigua = true));
  tirar(new RegExp(`\\b(${ORDINAIS.join("|")})[oa]\\b`, "g"), (m) => criterios.push((i) => i === ORDINAIS.indexOf(m[1]!)));

  const doNome = new Set(copias.flatMap((c) => normalizar(c.nome).split(" ")));
  const palavras = normalizar(t).split(" ").filter(Boolean);
  const citaONome = palavras.some((w) => !/\d/.test(w) && w.length > 2 && doNome.has(w) && !EM_VOLTA.has(w));
  for (const w of palavras) {
    if (/^\d+$/.test(w)) {
      // "A matrícula 2" com "Matricula 2.pdf": o 2 é do nome, não da lista.
      if (citaONome && doNome.has(w)) continue;
      if (w.length > 2) return null;
      criterios.push((i) => i === Number(w) - 1 && i < COPIAS_MOSTRADAS);
    } else if (!EM_VOLTA.has(w) && !doNome.has(w)) return null;
  }
  if (criterios.length === 0 && !ambigua) return null;
  const apontadas = copias.filter((_, i) => criterios.every((c) => c(i)));
  return !ambigua && apontadas.length === 1 ? { ref: apontadas[0]!.ref } : "em_duvida";
}
