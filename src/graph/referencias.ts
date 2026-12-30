import { createHash } from "node:crypto";
import type { TipoDeReferencia } from "./tools";
import type { ArquivoEnviavel } from "./ancora-do-envio";

/**
 * G2 — referências numeradas, não IDs.
 *
 * ── Por que o CÓDIGO numera, e não o modelo ───────────────────────────────
 *
 * Até aqui o resultado de uma leitura entrava no prompt com o `id` de cada
 * linha, e o nano era quem decidia como chamar cada item. Dois problemas, e o
 * segundo é o que importa para o PR 6:
 *
 *  - o `id` é chave de linha do banco de um tenant. O sanitizador derruba o
 *    cuid que escapar na resposta, mas o melhor id vazado é o que o modelo
 *    nunca viu;
 *  - "envia a 2" só é uma ação segura se "2" significar a MESMA proposta para
 *    a pessoa e para o código. Se quem numerasse fosse o modelo, a lista que a
 *    pessoa leu e o alvo que o código executa poderiam divergir em silêncio —
 *    e a ação seguinte é paga (ClickSign cobra por signatário).
 *
 * Então: o código numera 1..N, guarda número → id no estado da conversa com
 * TTL, e o modelo recebe só número + rótulo. Referência fora do mapa vigente é
 * recusada AQUI (`resolverReferencia`), nunca "a mais parecida".
 */

/** No máximo isto por lista — é também o teto de itens de lista da G6. */
export const ITENS_POR_LISTA = 5;

/** Mesmo prazo da pendência de escrita: meia hora depois, a lista já saiu da conversa. */
export const REFERENCIA_TTL_MS = 30 * 60 * 1000;

export interface ItemReferenciado {
  /** O número que a pessoa vê e usa. Começa em 1. */
  n: number;
  tipo: TipoDeReferencia;
  /** O id real. NUNCA vai para o prompt nem para a resposta. */
  id: string;
  /** O que a pessoa leu ao lado do número (título, código ou referência). */
  rotulo: string;
  /**
   * Só no `documento`: o código opaco (`arq-xxxx`, `REF_DE_DOCUMENTO`) que o modelo lê na linha do arquivo e
   * devolve em `documento_ref`. O `n` do documento é interno (unicidade no mapa) e NUNCA aponta arquivo.
   */
  ref?: string;
  /** Só no `documento`: o id do negócio dono do arquivo (o CM exige o par negócio + arquivo). Nunca vai ao prompt. */
  pai?: string;
  /** Só no `documento`, quando o CM a manda: a categoria da pasta ("rg", "matricula"). A âncora do envio a lê. */
  categoria?: string;
  /** Só no `documento`: quando entrou na pasta (ISO). Distingue as cópias de mesmo nome. */
  criadoEm?: string;
}

export interface MapaDeReferencias {
  /** Epoch ms de quando a lista foi montada. Base do TTL. */
  criadoEm: number;
  /**
   * `messageId` do turn que montou o mapa. Duas listas no MESMO turn
   * (negócios e propostas) continuam a numeração em vez de reiniciar — senão
   * "o 1" teria dois donos.
   */
  turno: string;
  itens: ItemReferenciado[];
  /** Os negócios da lista que a pessoa tinha lido ANTES de o turno refazer a numeração: é a eles que o "negócio 2" dela se refere. */
  lidos?: { id: string; n: number; rotulo?: string }[];
  /** O termo da busca que montou a lista de negócios: um achado só vale como escolha da pessoa se ela escreveu esse termo. */
  busca?: string;
  /** Opaque server continuation; never included in model results. */
  continuacao?: { tool: string; cursor: string; args: Record<string, unknown>; subjectKey: string; criadoEm: number };
}

/**
 * O rótulo que identifica o item para a pessoa, por ordem de preferência.
 *
 * O corretor comissionado não recebe `titulo` (carrega endereço) — recebe
 * `referencia`, e é ela que vira o rótulo dele. Sem nenhum dos campos, o
 * rótulo é genérico: inventar um nome seria pior que não ter.
 *
 * ⚠️ Exceção DELIBERADA a "id nunca aparece" (aceita no review de segurança do
 * PR 2, D7): a `referencia` do servidor é "Negócio #<6 ÚLTIMOS caracteres
 * do id, em maiúsculas>" (`referenciaDoNegocio` no ImobPro). É um sufixo curto, não a
 * chave — não abre nada sozinho, e é o único jeito de o corretor sem acesso
 * ao endereço dizer DE QUAL negócio fala ao gerente.
 */
function rotuloDe(item: Record<string, unknown>, tipo: TipoDeReferencia): string {
  for (const campo of ["titulo", "codigo", "referencia"]) {
    const v = item[campo];
    if (typeof v === "string" && v.trim()) return v.trim().slice(0, 80);
  }
  return ({proposta:"Proposta",negocio:"Negócio",imovel:"Imóvel",atividade:"Atividade",notificacao:"Notificação",contrato:"Contrato",documento:"Documento"})[tipo];
}

/**
 * Numera uma lista que uma leitura devolveu.
 *
 * Devolve:
 *  - `paraOModelo`: os itens com `n` no lugar do `id` — é só isso que entra
 *    no prompt;
 *  - `mapa`: o mapa vigente, já com estes itens somados (ou reiniciado, se o
 *    anterior era de outro turn);
 *  - `cortados`: quantos ficaram de fora pelo teto de `ITENS_POR_LISTA` — o
 *    chamador declara o truncamento, para o modelo dizer que há mais.
 *
 * Item sem `id` string não entra no mapa nem na lista: um número que não
 * aponta para nada é exatamente a referência inventada que a G2 proíbe.
 */
export function numerarLista(params: {
  items: unknown[];
  tipo: TipoDeReferencia;
  anterior: MapaDeReferencias | null;
  turno: string;
  agora: number;
}): { paraOModelo: Record<string, unknown>[]; mapa: MapaDeReferencias; cortados: number } {
  // "Mesmo turn" é o mesmo `messageId`. Uma retentativa da fila reprocessa o
  // mesmo `messageId` e CONTINUA a numeração do mapa gravado (ex.: 6..10 em
  // vez de 1..5). Cosmético e aceito (D8 do review): os números continuam
  // únicos e o mapa continua sendo a verdade.
  const base =
    params.anterior && params.anterior.turno === params.turno
      ? params.anterior
      : { criadoEm: params.agora, turno: params.turno, itens: [] };

  // Busca que não achou nada (ou lista de outra coisa) não apaga os negócios que a pessoa leu antes dela.
  const negociosDeAntes = (params.anterior?.itens ?? []).filter((i) => i.tipo === "negocio").map((i) => ({ id: i.id, n: i.n, rotulo: i.rotulo }));
  const lidos = params.anterior?.turno === params.turno || negociosDeAntes.length === 0 ? params.anterior?.lidos : negociosDeAntes;

  const validos = params.items.filter(
    (it): it is Record<string, unknown> =>
      !!it && typeof it === "object" && typeof (it as { id?: unknown }).id === "string"
  );
  const mostrados = validos.slice(0, ITENS_POR_LISTA);

  let proximo = base.itens.reduce((m, i) => Math.max(m, i.n), 0) + 1;
  const novos: ItemReferenciado[] = [];
  const paraOModelo = mostrados.map((item) => {
    const n = proximo++;
    novos.push({ n, tipo: params.tipo, id: item.id as string, rotulo: rotuloDe(item, params.tipo) });
    // `n` primeiro, e o `id` FORA: é o que o modelo usa para se referir ao
    // item, e não existe outro identificador para ele repetir.
    const resto = Object.fromEntries(Object.entries(item).filter(([k]) => k !== "id"));
    return { n, ...resto };
  });

  return {
    paraOModelo,
    mapa: { criadoEm: base.criadoEm, turno: base.turno, itens: [...base.itens, ...novos], ...(lidos?.length ? { lidos } : {}) },
    cortados: validos.length - mostrados.length,
  };
}

/**
 * O código de envio de UM anexo: `arq-` + 4 letras minúsculas sem as confundíveis (i, l, o). Sem dígito de
 * propósito: a posição na lista ("o 2º"), o número do negócio ("item 1") e o número que a pessoa disse nunca
 * se parecem com ele, e um número passado no lugar dele é recusado, nunca "o mais parecido".
 */
export const REF_DE_DOCUMENTO = /^arq-[a-hjkmnp-z]{4}$/;
const LETRAS_DA_REF = "abcdefghjkmnpqrstuvwxyz";

/**
 * O código sai do negócio dono + id do arquivo: remontar o mapa (outra lista de negócios na mesma volta) devolve o MESMO
 * código ao mesmo arquivo, e a pergunta em aberto continua apontando só o que ela mostrou. Colisão: tenta o seguinte.
 */
function novaRef(pai: string, id: string, usadas: ReadonlySet<string>): string {
  for (let tentativa = 0; ; tentativa++) {
    const h = createHash("sha256").update(JSON.stringify([pai, id, tentativa])).digest();
    let r = "arq-";
    for (let i = 0; i < 4; i++) r += LETRAS_DA_REF[h.readUInt32BE(i * 4) % LETRAS_DA_REF.length];
    if (!usadas.has(r)) return r;
  }
}

/** Teto de anexos com código por lista: o mesmo `DOCUMENTOS_LIMITE_PADRAO` do CM (a lista inteira que ele devolve). */
export const DOCUMENTOS_COM_CODIGO = 30;

/**
 * Soma os ANEXOS de um negócio ao mapa vigente SEM reiniciá-lo, mesmo que ele seja de outro turno (`numerarLista`
 * reiniciaria, e a lista de negócios que a pessoa acabou de ler deixaria de valer). O instante e o turno do mapa
 * ficam os mesmos (o TTL é o da lista original) e o `id` real nunca sai daqui.
 *
 * Cada anexo ganha UM código opaco (`ref`, ver `REF_DE_DOCUMENTO`) e guarda o negócio dono (`pai`). Listar de novo
 * o mesmo negócio REAPROVEITA a entrada e o código (o código que o modelo já leu continua apontando o mesmo arquivo).
 * Item sem `id` string fica de fora; o teto é o `limite`. Devolve o código de cada id para o render.
 */
export function acrescentarReferencias(params: {
  anterior: MapaDeReferencias | null;
  itens: readonly { id: unknown; rotulo: string; categoria?: string | null; criadoEm?: string | null }[];
  /** O id do negócio dono dos arquivos. */
  pai: string;
  turno: string;
  agora: number;
  limite?: number;
}): { mapa: MapaDeReferencias; refs: Map<string, string> } {
  const base = params.anterior ?? { criadoEm: params.agora, turno: params.turno, itens: [] };
  let proximo = base.itens.reduce((m, i) => Math.max(m, i.n), 0) + 1;
  const usadas = new Set(base.itens.map((i) => i.ref).filter((r): r is string => !!r));
  const refs = new Map<string, string>();
  const novos: ItemReferenciado[] = [];
  const datas = new Map<string, string>();
  for (const it of params.itens) {
    if (typeof it.id !== "string" || !it.id || refs.has(it.id)) continue;
    if (refs.size >= (params.limite ?? DOCUMENTOS_COM_CODIGO)) break;
    const existente = base.itens.find((i) => i.tipo === "documento" && i.id === it.id && i.pai === params.pai && i.ref);
    if (existente?.ref) {
      refs.set(it.id, existente.ref);
      if (it.criadoEm && !existente.criadoEm) datas.set(existente.ref, it.criadoEm);
      continue;
    }
    const ref = novaRef(params.pai, it.id, usadas);
    usadas.add(ref);
    refs.set(it.id, ref);
    const categoria = typeof it.categoria === "string" && it.categoria.trim() ? it.categoria.trim().slice(0, 40) : null;
    novos.push({ n: proximo++, tipo: "documento", id: it.id, rotulo: it.rotulo.trim().slice(0, 80) || "Documento", ref, pai: params.pai, ...(categoria ? { categoria } : {}), ...(it.criadoEm ? { criadoEm: it.criadoEm } : {}) });
  }
  // Mapa gravado antes de a data existir: a nova leitura da pasta a completa.
  const antigos = datas.size === 0 ? base.itens : base.itens.map((i) => (i.ref && datas.has(i.ref) ? { ...i, criadoEm: datas.get(i.ref)! } : i));
  return { mapa: { ...base, itens: [...antigos, ...novos] }, refs };
}

/** Os anexos que o mapa vigente sabe enviar, como o modelo os lê (nome + código). Mapa vencido ou sem lista: nenhum. */
export function documentosEnviaveis(
  mapa: MapaDeReferencias | null | undefined,
  agora: number,
  negocioId?: string | null,
): { nome: string; ref: string; negocio: string }[] {
  if (!mapa || agora - mapa.criadoEm > REFERENCIA_TTL_MS) return [];
  // O rótulo do negócio dono ao lado de cada arquivo: dois negócios podem ter um "Matricula.pdf" (review de 2c11aa9).
  const rotuloDoNegocio = new Map(mapa.itens.filter((i) => i.tipo === "negocio").map((i) => [i.id, i.rotulo]));
  const todos = mapa.itens
    .filter((i) => i.tipo === "documento" && i.ref && i.pai)
    .map((i) => ({ nome: i.rotulo, ref: i.ref!, negocio: rotuloDoNegocio.get(i.pai!) ?? "", pai: i.pai! }));
  // Com o negócio citado (o `numero` que resolveu), só os arquivos DELE; se ele não tem anexo no mapa, todos.
  const doNegocio = negocioId ? todos.filter((d) => d.pai === negocioId) : [];
  return (doNegocio.length > 0 ? doNegocio : todos).map(({ nome, ref, negocio }) => ({ nome, ref, negocio }));
}

/**
 * Os anexos do mapa vigente como a âncora do envio os lê (`ancora-do-envio.ts`): código, nome, categoria, negócio dono
 * e o rótulo dele. Mapa vencido ou sem lista: nenhum. Nunca vai ao prompt (tem o id do negócio).
 */
export function arquivosEnviaveis(mapa: MapaDeReferencias | null | undefined, agora: number): ArquivoEnviavel[] {
  if (!mapa || agora - mapa.criadoEm > REFERENCIA_TTL_MS) return [];
  const rotuloDoNegocio = new Map(mapa.itens.filter((i) => i.tipo === "negocio").map((i) => [i.id, i.rotulo]));
  return mapa.itens
    .filter((i) => i.tipo === "documento" && i.ref && i.pai)
    .map((i) => ({ ref: i.ref!, nome: i.rotulo, categoria: i.categoria ?? null, pai: i.pai!, negocio: rotuloDoNegocio.get(i.pai!) ?? "", ...(i.criadoEm ? { criadoEm: i.criadoEm } : {}) }));
}

/** Os negócios do mapa vigente (id e rótulo), para achar o negócio que a pessoa cita pelo nome. Vencido: nenhum. */
export function negociosDoMapa(mapa: MapaDeReferencias | null | undefined, agora: number): { id: string; rotulo: string; n: number }[] {
  if (!mapa || agora - mapa.criadoEm > REFERENCIA_TTL_MS) return [];
  return mapa.itens.filter((i) => i.tipo === "negocio").map((i) => ({ id: i.id, rotulo: i.rotulo, n: i.n }));
}

/** Os rótulos dos negócios do mapa vigente (as palavras deles apontam o negócio, não o arquivo). */
export function rotulosDeNegocio(mapa: MapaDeReferencias | null | undefined): string[] {
  return (mapa?.itens ?? []).filter((i) => i.tipo === "negocio").map((i) => i.rotulo);
}

/**
 * O código `arq-xxxx` → o anexo do mapa vigente, ou recusa. Igualdade EXATA do código (aparado, em minúsculas):
 * número, nome de arquivo, id cru ou código que não está no mapa são recusados, nunca aproximados.
 */
export function resolverDocumento(mapa: MapaDeReferencias | null | undefined, ref: unknown, agora: number): Resolucao {
  if (!mapa || mapa.itens.length === 0) return { ok: false, motivo: "sem_lista" };
  if (agora - mapa.criadoEm > REFERENCIA_TTL_MS) return { ok: false, motivo: "expirada" };
  const codigo = typeof ref === "string" ? ref.trim().toLowerCase() : "";
  if (!REF_DE_DOCUMENTO.test(codigo)) return { ok: false, motivo: "fora_da_lista" };
  const item = mapa.itens.find((i) => i.tipo === "documento" && i.ref === codigo && !!i.pai);
  return item ? { ok: true, item } : { ok: false, motivo: "fora_da_lista" };
}

export type Resolucao =
  | { ok: true; item: ItemReferenciado }
  | { ok: false; motivo: "sem_lista" | "expirada" | "fora_da_lista" | "tipo_errado" };

/**
 * "A 2" → o item 2 da lista vigente, ou recusa.
 *
 * Sem consumidor em produção ainda (D9 do review, aceito): quem resolve "a 2"
 * em ação é o PR 6. A função e a recusa já ficam aqui, testadas, para a ação
 * nascer em cima delas e não de um parse novo.
 *
 * Recusa em vez de aproximar, sempre: número que não está no mapa, mapa
 * vencido, número não inteiro, ou um item de outro tipo ("envia a proposta 2"
 * quando o 2 é um negócio). O PR 6 transforma a recusa em "qual delas?" com a
 * lista de novo — o que nunca pode acontecer é executar sobre o vizinho.
 */
export function resolverReferencia(
  mapa: MapaDeReferencias | null | undefined,
  n: unknown,
  opts: { agora?: number; tipo?: TipoDeReferencia } = {}
): Resolucao {
  if (!mapa || mapa.itens.length === 0) return { ok: false, motivo: "sem_lista" };
  const agora = opts.agora ?? Date.now();
  if (agora - mapa.criadoEm > REFERENCIA_TTL_MS) return { ok: false, motivo: "expirada" };

  const numero = typeof n === "string" && /^\s*\d+\s*$/.test(n) ? Number(n) : n;
  if (typeof numero !== "number" || !Number.isInteger(numero)) {
    return { ok: false, motivo: "fora_da_lista" };
  }
  const item = mapa.itens.find((i) => i.n === numero);
  if (!item) return { ok: false, motivo: "fora_da_lista" };
  if (opts.tipo && item.tipo !== opts.tipo) return { ok: false, motivo: "tipo_errado" };
  return { ok: true, item };
}

/**
 * A lista como a pessoa lê: "1. Rótulo". Uma linha por item, no máximo
 * `ITENS_POR_LISTA` — por construção, porque o mapa nunca guarda mais que
 * isso por lista. É o texto que o PR 6 usa para perguntar "qual delas?".
 */
export function renderizarLista(itens: ItemReferenciado[]): string {
  return itens
    .slice(0, ITENS_POR_LISTA)
    .map((i) => `${i.n}. ${i.rotulo}`)
    .join("\n");
}

/** Menu selection repeats only projected facts, with the reference map's numbers. */
export function renderizarNegociosSelecionados(items: unknown[], mapa: MapaDeReferencias | null, truncated: boolean): string {
  const rows: ItemReferenciado[] = [];
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const projected = item as Record<string, unknown>;
    const ref = mapa?.itens.find(entry => entry.tipo === "negocio" && entry.n === projected.n);
    if (!ref) continue;
    const stage = typeof projected.etapa === "string" && projected.etapa.trim() ? projected.etapa.trim() : "não informada";
    rows.push({ ...ref, rotulo: `${ref.rotulo} — Etapa: ${stage}` });
  }
  if (rows.length !== items.length) return "Não consegui apresentar os negócios desta consulta. Tente novamente mais tarde.";
  return renderizarLista(rows) + (truncated ? "\nHá mais negócios nesta consulta." : "");
}
