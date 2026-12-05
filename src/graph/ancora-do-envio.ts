import type { TipoDeEnvio } from "./documentos";

/**
 * Âncora do envio de documento no TEXTO da pessoa (`enviar_documento`, rodada 4 do aceite em staging, 05/12/2026).
 *
 * O modelo (gpt-5.4-nano) escolhia o arquivo errado mesmo com o código `[envio: arq-xxxx]` na linha certa: mandava o
 * Relatório para "o 2º documento", o `TESTE-cndt-sem-cpf.pdf` para "o laudo" e para "o contrato", o `teste-cndt-marcos`
 * para "o contrato social", e perguntava e enviava no mesmo turno. Texto de prompt não resolve isso. A garantia
 * passa a ser este módulo: PURO, sem modelo, roda em TODO `enviar_documento` antes de o pedido sair para o CM.
 *
 * Regra: só sai o que o texto da pessoa NESTE turno aponta.
 *  - `anexo`: os candidatos são os arquivos do mapa cujo nome (ou categoria) tem as palavras do pedido. UM candidato
 *    com mais palavras em comum: é ele que sai, mesmo que o código do modelo aponte outro. Empate: pergunta qual.
 *    Nenhum: diz que não achou e pergunta. Sem palavra nenhuma (só ordinal ou número, "o 2º", "documento 4"):
 *    pergunta pelo nome. Pedido do CONTRATO com tipo `anexo` vira o contrato do negócio, nunca um anexo.
 *  - `contrato`: só quando o texto pede o contrato ("contrato" que não seja "contrato social").
 *  - certidões (`certidoes_zip`, `certidoes_relatorio`, `certidoes_link`): só quando o texto fala de certidão,
 *    relatório, zip ou link.
 * Qualquer outra coisa: pergunta. Nunca "o mais parecido".
 */

/**
 * Nomes de arquivo da pasta do negócio que a pessoa pede pelo nome ("manda a matrícula", "o RG", "o contrato social").
 * UMA lista para os dois prefiltros (`listar_documentos` e `enviar_documento`, em `tools.ts`) e para esta âncora.
 */
export const NOMES_DE_ANEXO = "matr[ií]cula|\\brg\\b|\\bcnh\\b|escritura|comprovante|\\biptu\\b|laudo|procura[cç][aã]o|contrato social|habite";

/** Um anexo que o mapa vigente sabe enviar. `ref` é o código `arq-xxxx`; `pai`, o id do negócio dono (nunca vai ao prompt). */
export interface ArquivoEnviavel {
  ref: string;
  nome: string;
  categoria?: string | null;
  pai: string;
  /** O rótulo do negócio dono, para a pergunta distinguir dois "Matricula.pdf". */
  negocio: string;
}

export type PerguntaDoEnvio =
  /** Vários arquivos casam o que a pessoa disse. */
  | "varios"
  /** A pessoa nomeou algo, e nenhum arquivo da lista tem esse nome. */
  | "nenhum"
  /** O texto não nomeia arquivo nenhum (ordinal, número, "o documento"). */
  | "sem_nome"
  /** `tipo: contrato` sem a pessoa pedir o contrato do negócio. */
  | "contrato_nao_pedido"
  /** Tipo de certidões sem a pessoa falar de certidão, relatório, zip ou link. */
  | "certidoes_nao_pedidas";

export type DecisaoDeEnvio =
  /** Envia. No anexo, `ref` é o arquivo que o TEXTO apontou; `corrigiuOModelo` diz se o modelo tinha mandado outro. */
  | { acao: "enviar"; tipo: TipoDeEnvio; ref?: string; corrigiuOModelo: boolean }
  /** Não envia nada neste turno: pergunta. `candidatos` são os arquivos a citar na pergunta (pode ser vazio). */
  | { acao: "perguntar"; pergunta: PerguntaDoEnvio; candidatos: ArquivoEnviavel[] }
  /** Anexo sem nenhum arquivo enviável no mapa: é preciso listar os documentos antes (o caminho `documento_invalido`). */
  | { acao: "sem_lista" };

/** Minúsculas, sem acento (NFKD também abre o "º" em "o"), e tudo que não é letra ou dígito vira espaço. */
export function normalizar(texto: string): string {
  return texto
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * Palavras que nunca apontam arquivo: artigos, preposições, pronomes, o verbo do pedido, os nomes genéricos
 * ("documento", "arquivo", "anexo", "pdf", "item", "número"), extensões e ordinais por extenso. Já normalizadas e no
 * radical (`radical`).
 */
const VAZIAS = new Set(
  (
    "o a os as um uma uns umas de do da dos das no na nos nas em ao aos a pra pro para por pelo pela com sem e ou que se " +
    "me mim eu voce vc voces meu minha seu sua esse essa isso este esta isto aquele aquela ele ela eles elas la aqui ai ali " +
    "ja agora tambem so favor pf pfv porfavor obrigado ok sim por " +
    "quero queria preciso precisava pode podia poderia consegue gostaria da de " +
    "manda mande mandar mandaria envia envie enviar envio passa passe passar baixa baixe baixar encaminha encaminhe " +
    "encaminhar compartilha compartilhe mostra mostre ver " +
    "documento arquivo anexo item numero n whatsapp zap copia versao ultima ultimo " +
    "pdf doc docx jpg jpeg png heic " +
    "primeiro primeira segundo segunda terceiro terceira quarto quarta quinto quinta sexto sexta setimo setima oitavo " +
    "oitava nono nona decimo decima penultimo penultima " +
    "negocio imovel"
  )
    .split(/\s+/)
    .map(radical)
);

/** Plural simples para o singular, igual dos dois lados (texto e nome do arquivo). */
function radical(p: string): string {
  if (p.length > 4 && (p.endsWith("oes") || p.endsWith("aes"))) return `${p.slice(0, -3)}ao`;
  if (p.length > 3 && p.endsWith("s") && !p.endsWith("ss")) return p.slice(0, -1);
  return p;
}

function palavras(texto: string): string[] {
  return normalizar(texto)
    .split(" ")
    .filter((p) => p.length >= 2 && !/\d/.test(p))
    .map(radical)
    .filter((p) => !VAZIAS.has(p));
}

/**
 * As palavras do pedido que podem apontar um arquivo: sem as vazias, sem número (nem ordinal "2º"), sem as palavras do
 * rótulo dos negócios do mapa ("a matrícula da Paula Reis": "paula" e "reis" apontam o negócio, não o arquivo) e sem
 * "contrato" (o contrato do negócio sai pelo `tipo`; "contrato social" segue apontado por "social").
 */
export function palavrasDoPedido(texto: string | undefined, rotulosDeNegocio: readonly string[] = []): string[] {
  const doNegocio = new Set(rotulosDeNegocio.flatMap(palavras));
  const vistas = new Set<string>();
  for (const p of palavras(texto ?? "")) {
    if (p === "contrato" || doNegocio.has(p)) continue;
    vistas.add(p);
  }
  return [...vistas];
}

/** O texto pede o CONTRATO do negócio: "contrato(s)" que não seja "contrato social". */
export function pedeOContratoDoNegocio(texto: string | undefined): boolean {
  return /\bcontratos?\b(?!\s+socia)/.test(normalizar(texto ?? ""));
}

/** "item 2", "negócio 2" escrito pela PESSOA: o número do negócio na lista. "documento número 2" não conta. */
export function numeroDoNegocioNoTexto(texto: string | undefined): number | null {
  const m = normalizar(texto ?? "").match(/\b(?:item|negocio)\s+(\d{1,3})\b/);
  return m ? Number(m[1]) : null;
}

const PEDE_CERTIDOES = /\bcertid|\brelatorio|\bzip\b|\blink\b/;

function palavrasDoArquivo(a: ArquivoEnviavel): Set<string> {
  return new Set([...palavras(a.nome), ...palavras((a.categoria ?? "").replace(/_/g, " "))]);
}

export function decidirEnvio(p: {
  texto: string | undefined;
  tipo: TipoDeEnvio;
  /** O `documento_ref` que o modelo mandou. Só serve para saber se o motor o corrigiu (e registrar). */
  refDoModelo: unknown;
  /** Os anexos que o mapa vigente sabe enviar (ver `arquivosEnviaveis`). */
  arquivos: readonly ArquivoEnviavel[];
  /** Rótulos dos negócios do mapa: as palavras deles não apontam arquivo. */
  rotulosDeNegocio?: readonly string[];
  /**
   * O id do negócio de número `n` no mapa vigente (ou null). Usado só quando a PESSOA escreve "item N" ou "negócio N":
   * aí só os arquivos daquele negócio concorrem. O `numero` do modelo nunca entra aqui.
   */
  negocioDoTexto?: (n: number) => string | null;
}): DecisaoDeEnvio {
  const texto = p.texto ?? "";
  if (p.tipo === "contrato") {
    return pedeOContratoDoNegocio(texto)
      ? { acao: "enviar", tipo: "contrato", corrigiuOModelo: false }
      : { acao: "perguntar", pergunta: "contrato_nao_pedido", candidatos: [] };
  }
  if (p.tipo !== "anexo") {
    return PEDE_CERTIDOES.test(normalizar(texto))
      ? { acao: "enviar", tipo: p.tipo, corrigiuOModelo: false }
      : { acao: "perguntar", pergunta: "certidoes_nao_pedidas", candidatos: [] };
  }

  const pedido = palavrasDoPedido(texto, p.rotulosDeNegocio);
  // "manda o contrato" com tipo anexo (rodada 4, D): o contrato do negócio, nunca um anexo qualquer.
  if (pedido.length === 0 && pedeOContratoDoNegocio(texto)) return { acao: "enviar", tipo: "contrato", corrigiuOModelo: true };
  if (p.arquivos.length === 0) return { acao: "sem_lista" };
  if (pedido.length === 0) return { acao: "perguntar", pergunta: "sem_nome", candidatos: [...p.arquivos] };

  const citado = numeroDoNegocioNoTexto(texto);
  const pai = citado !== null && p.negocioDoTexto ? p.negocioDoTexto(citado) : null;
  const daPessoa = pai ? p.arquivos.filter((a) => a.pai === pai) : [];
  const concorrentes = daPessoa.length > 0 ? daPessoa : p.arquivos;

  let melhor = 0;
  let candidatos: ArquivoEnviavel[] = [];
  for (const arquivo of concorrentes) {
    const doArquivo = palavrasDoArquivo(arquivo);
    const pontos = pedido.filter((w) => doArquivo.has(w)).length;
    if (pontos === 0 || pontos < melhor) continue;
    if (pontos > melhor) {
      melhor = pontos;
      candidatos = [];
    }
    candidatos.push(arquivo);
  }
  if (candidatos.length === 0) return { acao: "perguntar", pergunta: "nenhum", candidatos: [...p.arquivos] };
  if (candidatos.length > 1) return { acao: "perguntar", pergunta: "varios", candidatos };
  const escolhido = candidatos[0]!;
  const doModelo = typeof p.refDoModelo === "string" ? p.refDoModelo.trim().toLowerCase() : null;
  return { acao: "enviar", tipo: "anexo", ref: escolhido.ref, corrigiuOModelo: doModelo !== escolhido.ref };
}
