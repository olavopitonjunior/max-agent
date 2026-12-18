import { NOMES_DE_ANEXO, PEDE_CERTIDOES, negociosNomeadosNoTexto, normalizar, numeroDoNegocioNoTexto, pedeOContratoDoNegocio } from "./ancora-do-envio";
import { nomeDeNegocioCitado } from "./negocio-por-nome";
import { negociosDoMapa, type MapaDeReferencias } from "./referencias";
import { pedidoQueAbreOEnvio } from "./tools";

/**
 * O negócio do pedido de documento, achado SEM esperar o modelo (latência do turno de documento, prod 17/12: "Manda o
 * contrato 21673" gastava uma volta inteira de modelo só para chamar `listar_negocios busca=21673`, e "Manda as
 * certidões tbm" buscava de novo um negócio que o mapa da conversa já tinha).
 *
 * Este módulo é PURO: só decide SE e COM O QUÊ. Quem executa é o grafo, pelo mesmo caminho do nó `tools`
 * (`despacharLeituras`), de modo que o resultado, a trilha e o mapa de referências são os de uma chamada do modelo.
 */

/** O texto pede o ARQUIVO de um negócio (contrato, certidões, pasta, anexo pelo nome): pedido de envio, nunca pergunta. */
export function pedeDocumentoDoNegocio(texto: string | undefined): boolean {
  const t = texto ?? "";
  if (!pedidoQueAbreOEnvio(t)) return false;
  const n = normalizar(t);
  return (
    pedeOContratoDoNegocio(t) ||
    PEDE_CERTIDOES.test(n) ||
    new RegExp(NOMES_DE_ANEXO, "i").test(n) ||
    /\b(?:documentos?|arquivos?|anexos?|relatorios?|links?)\b/.test(n)
  );
}

/**
 * Número de 4 a 6 dígitos solto no texto, fora de telefone, CPF, data, moeda e "nº do item". "Item 2" e "negócio 2"
 * (1 a 3 dígitos) são o número do mapa e nunca chegam aqui: o código do título Newcore tem 5 dígitos (`CODIGO_DE_TITULO`);
 * 4 dígitos só valem com a palavra que o anuncia ("cód 2150", "negócio 2150", "#2150").
 */
const NUMERO_SOLTO = /(?<![\d.,/-])(?<!r\$\s?)\d{4,6}(?![\d/-]|[.,]\d)/gi;
const ANUNCIO_DO_CODIGO = /\b(?:cod|codigo|negocio|neg|n|no|numero)\s+(\d{4})\b/g;
const CODIGO_COM_JOGO_DA_VELHA = /#\s*(\d{4})(?!\d)/g;
const ANO = /^(?:19|20)\d{2}$/;

/**
 * O código do negócio que a pessoa escreveu ("21673", "cód 21673", "o do negócio 21673"), ou `null` quando não há
 * nenhum, ou há mais de um DIFERENTE (nunca palpite). Sobre o texto cru da pessoa.
 */
export function codigoDeNegocioNoTexto(texto: string | undefined): string | null {
  const cru = texto ?? "";
  const achados = new Set<string>();
  for (const m of cru.matchAll(NUMERO_SOLTO)) if (m[0].length >= 5) achados.add(m[0]);
  const n = normalizar(cru);
  // `normalizar` apaga o "#", então ele é lido no texto cru.
  const quatroDigitos = [...n.matchAll(ANUNCIO_DO_CODIGO), ...cru.matchAll(CODIGO_COM_JOGO_DA_VELHA)].map((m) => m[1]!);
  for (const quatro of quatroDigitos) if (!ANO.test(quatro)) achados.add(quatro);
  return achados.size === 1 ? [...achados][0]! : null;
}

/** Palavras de pedido e de documento que, escritas com maiúscula, não são nome de gente nem de negócio. */
const PALAVRAS_DO_PEDIDO = new Set(
  (
    "manda mande mandar envia envie enviar me pode quero queria preciso passa passe baixa baixar puxa puxar " +
    "contrato contratos certidao certidoes cnd cnds cndt zip pasta pdf rg cnh iptu matricula laudo escritura " +
    "comprovante procuracao habite se documento documentos arquivo arquivos anexo anexos relatorio link links " +
    "tambem tbm tb tmb ok por favor pf pfv obrigado obrigada max newton oi ola bom boa dia tarde noite tudo ai aqui"
  ).split(" ")
);

/**
 * O texto PODE estar falando de um negócio pelo nome? Palavra com maiúscula fora da primeira posição que não é palavra
 * do pedido ("Manda o contrato do Pedro", "o Costa e Cancilleri"). Falha para o lado de buscar: na dúvida o negócio
 * do mapa NÃO é reaproveitado.
 */
function podeCitarNegocioPeloNome(texto: string): boolean {
  const palavras = texto.split(/\s+/).filter(Boolean);
  return palavras.slice(1).some((p) => {
    const limpa = p.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
    return /^\p{Lu}/u.test(limpa) && !PALAVRAS_DO_PEDIDO.has(normalizar(limpa));
  });
}

/**
 * O negócio que o pedido de documento SEM código nem nome continua: o ÚNICO negócio do mapa vigente (TTL do mapa). Mapa
 * vazio, vencido ou com vários negócios: `null` (o modelo segue o fluxo de sempre e busca). O texto que cita código ou
 * nome de qualquer negócio que não seja esse também devolve `null`.
 */
export function negocioDoMapaParaOPedido(params: {
  texto: string | undefined;
  mapa: MapaDeReferencias | null | undefined;
  agora: number;
}): { id: string; rotulo: string; n: number } | null {
  const texto = params.texto ?? "";
  if (!pedeDocumentoDoNegocio(texto)) return null;
  const doMapa = negociosDoMapa(params.mapa, params.agora);
  if (doMapa.length !== 1) return null;
  const unico = doMapa[0]!;
  // Qualquer número de 4+ dígitos é código de negócio em potencial (inclusive um que o `codigoDeNegocioNoTexto` recusou
  // por ambiguidade): vai ao modelo.
  if (/\d{4,}/.test(texto) || codigoDeNegocioNoTexto(texto) !== null) return null;
  // "Item 2", "negócio 2": a pessoa já apontou o número da lista, e é esse número que o despachante resolve.
  if (numeroDoNegocioNoTexto(texto) !== null) return null;
  // Citou o negócio pelo nome: só vale se for o do mapa.
  const nomeados = negociosNomeadosNoTexto(texto, doMapa);
  if (nomeados.length > 0) return nomeados.length === 1 && nomeados[0]!.id === unico.id ? unico : null;
  // Frase de nome ("contrato do Fulano", "negócio X") que não casou com o do mapa: é OUTRO negócio.
  if (nomeDeNegocioCitado(texto) !== null) return null;
  if (podeCitarNegocioPeloNome(texto)) return null;
  return unico;
}

/**
 * A mesma regra da etapa que o nó `tools` aplica a um `listar_negocios` sem `estado`: "na etapa X", "em andamento". Com
 * indício de etapa o `tools` consulta as opções de etapa antes de buscar; a busca antecipada NÃO tenta imitar isso e
 * deixa o turno com o modelo.
 */
export function indicioDeEtapa(texto: string): { strongStageHint: boolean; stageHint: boolean } {
  const filterText = texto.replace(/\bem\s+(?:(?:um|uma)\s+)?(?:tabela|lista|listagem|formato|detalhes|ordem|texto|resumo|t[oó]picos|json)\b/gi, "");
  // Affirmative filter phrases exclude projections such as "a etapa atual".
  const strongStageHint = /\b(?:na|pela)\s+(?:etapa|fase)\b|\b(?:etapa|fase)\s*:/i.test(texto);
  const stageHint = strongStageHint || /\bem\s+\S/i.test(filterText);
  return { strongStageHint, stageHint };
}
