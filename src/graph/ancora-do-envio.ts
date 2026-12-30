import type { TipoDeEnvio } from "./documentos";

/**
 * Âncora do envio de documento no TEXTO da pessoa (`enviar_documento`, rodada 4 do aceite em staging, 05/12/2026).
 *
 * O modelo (gpt-5.4-nano) escolhia o arquivo errado mesmo com o código `[envio: arq-xxxx]` na linha certa: mandava o
 * Relatório para "o 2º documento", o `TESTE-cndt-sem-cpf.pdf` para "o laudo" e para "o contrato", o `teste-cndt-marcos`
 * para "o contrato social", e perguntava e enviava no mesmo turno. Texto de prompt não resolve isso. A garantia
 * passa a ser este módulo: PURO, sem modelo, roda em TODO `enviar_documento` antes de o pedido sair para o CM.
 *
 * Regra: só sai o que o texto da pessoa NESTE turno aponta, e UM arquivo por vez.
 *  - Negação ou exclusão no texto ("menos", "exceto", "sem", "não", "tirando", "fora"), "tudo"/"todos", ou dois
 *    documentos nomeados ("a matrícula e o laudo", "o contrato e o RG"): nada sai; pergunta qual arquivo primeiro
 *    (`um_por_vez`). A resposta da pessoa com UM nome envia.
 *  - `anexo`: candidato é o arquivo em que TODA palavra que identifica (tirando vazias, verbos, genéricas, números
 *    e ordinais) aparece como palavra inteira no nome, na categoria ou no rótulo do negócio dono. UM candidato: é
 *    ele que sai, mesmo que o código do modelo aponte outro. Vários: pergunta qual (com o negócio). Nenhum: diz que
 *    não achou e pergunta. Sem palavra que identifique ("o 2º", "documento 4"): pergunta pelo nome. Pedido do
 *    CONTRATO com tipo `anexo` vira o contrato do negócio, nunca um anexo.
 *  - `contrato`: só quando o texto pede o contrato ("contrato" que não seja "contrato social") e não nomeia anexo.
 *  - certidões (`certidoes_zip`, `certidoes_relatorio`, `certidoes_link`): só com certidão, CND, zip ou pasta.
 * Na dúvida: pergunta. Nunca "o mais parecido".
 */

/**
 * Nomes de arquivo da pasta do negócio que a pessoa pede pelo nome ("manda a matrícula", "o RG", "o contrato social").
 * UMA lista para os dois prefiltros (`listar_documentos` e `enviar_documento`, em `tools.ts`) e para esta âncora.
 */
export const NOMES_DE_SEMPRE = "matr[ií]cula|\\brg\\b|\\bcnh\\b|escritura|comprovante|\\biptu\\b|laudo|procura[cç][aã]o|contrato social|habite|\\bos?\\s+parecer(?:es)?\\b|\\bparecer(?:es)?\\s+jur[ií]dico";
/**
 * Documentos que também aparecem em conversa sobre OUTRO assunto ("envia a da Letícia pra assinatura, a apólice já
 * saiu"): oferecem a ferramenta, mas só contam como pedido de arquivo quando são o objeto do verbo (`pedeDocumento`).
 */
export const NOMES_SO_COMO_OBJETO = "\\bantecedentes\\b|\\breceita federal\\b|\\bimposto de renda\\b|\\birpf\\b|\\bholerites?\\b|\\bcontracheques?\\b|\\balvar[aá]s?(?![a-z])|\\bestatutos?\\b|\\bap[oó]lices?\\b";
export const NOMES_DE_ANEXO = `${NOMES_DE_SEMPRE}|${NOMES_SO_COMO_OBJETO}`;

/**
 * "Gera o relatório de certidões (e me manda)": o relatório sai pronto do envio, então vale como "manda o relatório"
 * (prod 30/12/2026). Lista POSITIVA: só este documento, só no começo da frase (depois de saudação, "pode", "me"...) e
 * nunca para outra pessoa. "Não gera", "quem pode gerar", "ele gera" e "o que falta para gerar" ficam como estão.
 */
const GERA_O_RELATORIO = new RegExp(
  "(^|[.!?,;:\\n])\\s*(?:(?:oi|ol[aá]|bom|boa|dia|tarde|noite|newton|max|ent[aã]o|agora|ok|sim|e|a[ií]|por|favor|pf|pfv|me|voc[eê]|vc|pode|poderia|consegue|conseguiria|d[aá]\\s+p(?:a?ra)|tem\\s+como|(?:quero|preciso)\\s+que)[\\s,]+)*" +
    "ger(a|e|ar)\\s+(?:(?:a[ií]|pra|para|mim|me|agora|de|novo|novamente|o|um|outro)\\s+)*relat[oó]rio" +
    "(?=\\s+(?:(?:de|das?|com|as|todas)\\s+)*(?:certid|cnds?\\b|pasta\\b))" +
    "(?![^]*(?:\\b(?:pro|pros|pra|para|ao|aos)|(?<![a-zà-ú])às?)\\s+(?!(?:mim|eu|n[oó]s|c[aá]|o\\s+neg[oó]cio|a\\s+gente)(?![a-zà-ú])))",
  "gi"
);
/** O pedido como o envio o lê: "gera (de novo) o relatório de certidões" vira "manda o relatório de certidões". */
export const comoPedidoDeEnvio = (texto: string): string =>
  texto.replace(GERA_O_RELATORIO, (_, antes: string, fim: string) => `${antes} mand${fim.toLowerCase()} o relatorio`.trimStart());

/** Um anexo que o mapa vigente sabe enviar. `ref` é o código `arq-xxxx`; `pai`, o id do negócio dono (nunca vai ao prompt). */
export interface ArquivoEnviavel {
  ref: string;
  nome: string;
  categoria?: string | null;
  pai: string;
  /** O rótulo do negócio dono, para a pergunta distinguir dois "Matricula.pdf". */
  negocio: string;
  /** Só na pergunta `qual_negocio`: o número do negócio no mapa vigente (a pessoa responde repetindo o pedido com ele). */
  n?: number;
  /** Quando o arquivo entrou na pasta (ISO): distingue as cópias de mesmo nome (`copias-do-arquivo.ts`). */
  criadoEm?: string | null;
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
  /** Tipo de certidões sem a pessoa falar de certidão, CND, zip ou pasta. */
  | "certidoes_nao_pedidas"
  /** A pessoa pediu as certidões sem dizer a forma (fix round 2): ZIP da pasta, relatório ou link. */
  | "qual_certidao"
  /** Mais de um documento pedido, "tudo", ou negação/exclusão: um arquivo por vez, a pessoa diz qual primeiro. */
  | "um_por_vez"
  /** O texto cita o contrato do negócio E outro documento ("já recebi o contrato, manda a matrícula"): qual enviar agora. */
  | "contrato_ou_anexo"
  /** O texto cita mais de um negócio pelo nome: de qual negócio. Os candidatos levam o rótulo do negócio no `nome`. */
  | "qual_negocio";

export type DecisaoDeEnvio =
  /** Envia. No anexo, `ref` é o arquivo que o TEXTO apontou; `corrigiuOModelo` diz se o modelo tinha mandado outro. */
  // `peloTipo`: a pessoa disse "o contrato de locação", nenhum arquivo tem esse nome e vai o contrato do negócio.
  | { acao: "enviar"; tipo: TipoDeEnvio; ref?: string; corrigiuOModelo: boolean; peloTipo?: true }
  /** Não envia nada neste turno: pergunta. `candidatos` são os arquivos a citar na pergunta (pode ser vazio). */
  | { acao: "perguntar"; pergunta: PerguntaDoEnvio; candidatos: ArquivoEnviavel[] }
  /** Anexo sem nenhum arquivo enviável no mapa: é preciso listar os documentos antes (o caminho `documento_invalido`). */
  | { acao: "sem_lista" };

/**
 * Minúsculas, sem acento (NFKD também abre o "º" em "o"), tudo que não é letra ou dígito vira espaço, e letra colada
 * em dígito se separa ("IPTU2025" vira "iptu 2025").
 */
export function normalizar(texto: string): string {
  return texto
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/([a-z])(\d)/g, "$1 $2")
    .replace(/(\d)([a-z])/g, "$1 $2")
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
    "ja agora tambem so favor pf pfv pfvr porfavor porfa obrigado obrigada valeu ok sim por oi ola bom boa dia tarde " +
    // Prod 17/12 (Cód 21673): "Manda as certidões tbm" virou pergunta de arquivo. Abreviações de chat não identificam arquivo.
    "tbm tb tmb tbem agr obg obgd vlw blz pls plz msm " +
    "noite max cliente resto outro outra " +
    // Fix round 2 (MINOR 2): pressa e cortesia não identificam arquivo.
    "hoje rapido rapidinho urgente logo gentileza asap " +
    "quero queria preciso precisava pode podia poderia consegue gostaria da de " +
    "manda mande mandar mandaria envia envie enviar envio passa passe passar baixa baixe baixar encaminha encaminhe " +
    "encaminhar compartilha compartilhe mostra mostre ver " +
    "documento arquivo anexo anexado anexada item numero n whatsapp zap copia versao ultima ultimo " +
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

/**
 * Minúsculas, sem acento, tudo que não é letra ou dígito vira espaço, SEM separar letra de dígito: a forma em que o
 * nome do arquivo e o texto se comparam inteiros (hífen, sublinhado e espaço equivalem).
 */
function normalizarNome(texto: string): string {
  return texto
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * Tokens letra+dígito colados ("v2", "iptu2025") são palavra que identifica, inteira (rodada 5: o "v2" de
 * "teste-cndt-marcos-v2.pdf" era jogado fora). Dígito antes da letra ("2º" vira "2o") é ordinal e não conta; nem a
 * letra vazia ("n2", "item2", "doc3").
 */
function compostos(texto: string): string[] {
  return normalizarNome(texto)
    .split(" ")
    .filter((t) => /^[a-z]+\d+$/.test(t) && !VAZIAS.has(radical(t.replace(/\d+$/, ""))));
}

function palavras(texto: string): string[] {
  const simples = normalizar(texto)
    .split(" ")
    .filter((p) => p.length >= 2 && !/\d/.test(p))
    .map(radical)
    .filter((p) => !VAZIAS.has(p));
  return [...simples, ...compostos(texto)];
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

/**
 * Palavras que fazem do pedido OUTRO arquivo, mesmo com "contrato" na frase: "aditivo do contrato", "distrato",
 * "minuta", "versão anterior" (o `contrato` do servidor é só a ÚLTIMA versão), "contrato de financiamento".
 */
const OUTRO_ARQUIVO_DO_CONTRATO =
  /\b(?:aditiv\w*|aditament\w*|distrat\w*|rescis\w*|minutas?|termos?|recibos?|fichas?|gavetas?|financiament\w*|administrac\w*|versao|versoes|anterior|anteriores|antig[oa]s?|velh[oa]s?)\b/;

/**
 * "contrato de/do/da/em/com/para ..." seguido de qualquer coisa que NOMEIE um tipo ("de financiamento", "de locação",
 * "do Joao Silva"). Só passam como referência nua: "do/de/da NEGÓCIO ..." ("o contrato do negócio 21658"), "deste/desse"
 * (uma palavra só) e "para assinatura".
 */
const CONTRATO_QUALIFICADO = new RegExp(
  "\\bcontratos?\\s+(?:d[eoa]s?|em|com|sem|para|pra|p|no|na|nos|nas|sobre|entre|referente|relativo|alem)\\b" +
    "(?!\\s+(?:(?:o|a|este|esse|esta|essa)\\s+)?(?:negocios?|item|itens)\\b)" +
    "(?!\\s+(?:a\\s+)?assinatura\\b)"
);

/**
 * O texto qualifica o "contrato" como OUTRO arquivo ("aditivo do contrato", "contrato de financiamento", "a versão
 * anterior do contrato", "o contrato do Joao Silva"). A régua ÚNICA do que NÃO é a referência nua: `pedeSoOContrato`
 * e o tipo `contrato` do modelo (`decidirEnvio`) a usam, para o contrato principal nunca sair no lugar de outro arquivo.
 */
export function qualificaOContratoComoOutroArquivo(texto: string | undefined): boolean {
  const n = normalizar(texto ?? "");
  return OUTRO_ARQUIVO_DO_CONTRATO.test(n) || CONTRATO_QUALIFICADO.test(n);
}

/**
 * O texto pede SÓ o contrato do negócio, pela referência NUA ("o contrato", "o pdf deste contrato", "o último contrato
 * enviado para assinatura", "o contrato assinado", "o contrato do negócio 21658"): nenhum anexo nomeado, nem certidão,
 * relatório, ZIP, pasta, nem a palavra genérica "documento/arquivo/anexo", e nenhum qualificador que nomeie OUTRO
 * arquivo (aditivo, distrato, minuta, "contrato de financiamento/administração/locação", "do Fulano"). Nesse pedido o
 * tipo é `contrato`, nunca anexo, e a lista de arquivos da pasta não serve para nada. Qualquer dúvida devolve `false`:
 * a lista segue oferecida e o tipo do modelo segue valendo (fix 2 do aceite, F3; fix round 1, C1).
 */
export function pedeSoOContrato(texto: string | undefined): boolean {
  const n = normalizar(texto ?? "");
  return (
    pedeOContratoDoNegocio(texto) &&
    !SUBSTANTIVOS_DE_ANEXO.some((r) => r.test(n)) &&
    !new RegExp(NOMES_SO_COMO_OBJETO).test(n) &&
    !CERTIDAO_NO_TEXTO.test(n) &&
    !/\b(?:relatorios?|zip|pasta|documentos?|arquivos?|anexos?|downloads?|links?)\b/.test(n) &&
    !qualificaOContratoComoOutroArquivo(texto)
  );
}

/** O contrato PRINCIPAL dito pelo tipo do negócio. "De financiamento", "de administração" e os outros não entram. */
const CONTRATO_PELO_TIPO = /\bcontrato de (?:locacao|aluguel|compra e venda|venda e compra|compra|venda)(?: (?:residencial|comercial))?\b/;
/** O que pode acompanhar "o contrato" sem virar outro documento. */
const DO_CONTRATO_PRINCIPAL = /\b(?:assinad[oa]|enviado|assinatura|ultimo)\b/g;

/**
 * "O contrato de locação", "o contrato de compra e venda": o contrato do negócio dito pelo tipo, e nada mais no texto.
 * Régua fechada: qualquer palavra que sobre ("do Carlos", "aditivo", "modelo de", "outro") devolve `false`.
 */
const ENTORNO_DO_CONTRATO_PELO_TIPO = new Set(
  ("o a os as de do da em no na me pra para mim por favor pf pfv pfvr oi ola bom boa dia tarde noite newton max pode podes poderia consegue conseguiria quero queria " +
    "preciso precisava gostaria receber ver agora aqui ai so somente apenas tambem e pdf esse este desse deste nesse neste negocio neg cod codigo item numero imovel cliente").split(" ")
);
export function pedeOContratoPeloTipo(texto: string | undefined, rotulosDeNegocio: readonly string[] = []): boolean {
  const n = normalizar(texto ?? "");
  if (!CONTRATO_PELO_TIPO.test(n) || /\bum contrato\b/.test(n)) return false;
  const resto = n.replace(CONTRATO_PELO_TIPO, " ").replace(DO_CONTRATO_PRINCIPAL, " ");
  return (
    !/\bcontratos?\b/.test(resto) && !OUTRO_ARQUIVO_DO_CONTRATO.test(resto) && !QUALIFICADOR.test(resto) && !NEGACAO.test(resto) &&
    !CERTIDAO_NO_TEXTO.test(resto) && !/\b(?:relatorios?|zip|pasta|downloads?|links?)\b/.test(resto) &&
    soPedeOContrato(resto, rotulosDeNegocio)
  );
}

/** Lista fechada: "já está assinado?", "obrigado pelo", "de 2024", "os documentos do" não são o pedido do contrato. */
function soPedeOContrato(resto: string, rotulosDeNegocio: readonly string[]): boolean {
  const doRotulo = new Set(rotulosDeNegocio.flatMap((r) => normalizar(r).split(" ")));
  const semCortesia = VERBO_DE_ENVIO.test(resto) ? resto.replace(/\b(?:muito )?obrigad[oa]\s*$/, " ") : resto;
  return semCortesia
    .replace(/\b(?:d[oa]|negocio|neg|cod|codigo|item|numero|n) \d{1,3}\b/g, " ")
    .split(" ")
    .filter(Boolean)
    .every((w) => ENTORNO_DO_CONTRATO_PELO_TIPO.has(w) || doRotulo.has(w) || /^(?:mand|envi|pass|baix|encaminh|compartilh)(?:a|e|o|ar|ie|ia|em|am)?r?$/.test(w));
}

/** "Locacao assinado.pdf" é o contrato; "Proposta de locacao.pdf" não: sem "contrato" no nome, o resto dele é neutro. */
function soOTipoDoContrato(a: ArquivoEnviavel, nome: string): boolean {
  if (familiaDoContrato(nome) === null) return false;
  const doNegocio = new Set(normalizar(a.negocio).split(" "));
  return nome.replace(/\b(?:locacao|aluguel|compra|venda|de|do|da|e|assinad[oa]|final|residencial|comercial|apto|ap|apartamento|casa|sala|loja|unidade|bloco|v|pdf|docx?|\d+)\b/g, " ")
    .split(" ").filter(Boolean).every((w) => doNegocio.has(w));
}

/** De que contrato o nome fala: "locacao", "venda" ou nenhum dos dois. */
function familiaDoContrato(texto: string): "locacao" | "venda" | null {
  const n = normalizar(texto);
  return /\b(?:locacao|aluguel)\b/.test(n) ? "locacao" : /\b(?:compra|venda)\b/.test(n) ? "venda" : null;
}

/** "item 2", "negócio 2" escrito pela PESSOA: o número do negócio na lista. "documento número 2" não conta. */
export function numeroDoNegocioNoTexto(texto: string | undefined): number | null {
  const m = normalizar(semPontoDeMilhar(texto ?? "")).match(/\b(?:item|negocio)\s+(\d{1,3})\b/);
  return m ? Number(m[1]) : null;
}

/** Certidões só com palavra inteira de certidão: "link do RG" e "relatório de vistoria" não liberam o envio. */
export const PEDE_CERTIDOES = /\b(?:certidao|certidoes|cnd|cnds|zip|pasta|downloads?)\b/;

/** Negação ou exclusão: "manda tudo menos o laudo" nunca vira um envio. */
/** "N quero", "ñ manda" (o "ñ" chega como "n"): só colado a um verbo, senão "matrícula n 123", "s/n" e "n do contrato" virariam negação. */
const NEGACAO =
  /\b(?:menos|exceto|sem|nao|naum|nunca|tirando|fora)\b|(?<!\bs )\bn (?:(?:me|te|se|o|a|os|as|vou|vai|estou|to|precisa|pode) )*(?:quer(?:o|ia|emos)?|precis(?:o|a|ava|amos)|mand(?:a|e|ar|em)|envi(?:a|e|ar|em)|pass(?:a|e|ar)|encaminh(?:a|e|ar)|compartilh(?:a|e|ar)|baix(?:a|e|ar)|ped(?:i|iu|imos)|era|eh|e)\b/;
const TUDO = /\b(?:tudo|todos|todas)\b/;

/** Os nomes de anexo (`NOMES_DE_ANEXO`) como substantivos distintos, sobre o texto normalizado. */
const SUBSTANTIVOS_DE_ANEXO: readonly RegExp[] = [
  /\bmatriculas?\b/, /\brg\b/, /\bcnh\b/, /\bescrituras?\b/, /\bcomprovantes?\b/, /\biptu\b/, /\blaudos?\b/,
  /\bprocuracao\b|\bprocuracoes\b/, /\bcontratos? socia/, /\bhabite\b/, /\bparecer(?:es)? juridicos?\b|\bos? parecer(?:es)?\b/,
];

const CERTIDAO_NO_TEXTO = /\b(?:certidao|certidoes|cnd|cnds|cndt)\b/;

/**
 * O ZIP da pasta de certidões como PEDIDO (fix round 1 da rodada 5, I3): "o zip", "a pasta (de certidões)". "Da/na
 * pasta" é LUGAR ("o relatório da pasta", "a matrícula que está na pasta"), não pedido da pasta.
 */
function pedeOZip(n: string): boolean {
  return /\bzip\b/.test(n) || (/\bpasta\b/.test(n) && !/\b(?:da|na|de|nessa|dessa|desta|nesta)\s+pasta\b/.test(n));
}

/** "Relatório" como documento próprio; "relatório do laudo/da matrícula" é o próprio anexo, contado uma vez só. */
function pedeUmRelatorio(n: string): boolean {
  return /\brelatorios?\b/.test(n) && !/\brelatorios?\s+(?:de|do|da|dos|das)\s+(?:laudo|matricula|iptu|escritura|rg|cnh)/.test(n);
}

/**
 * Quantos documentos DIFERENTES o texto nomeia. O contrato do negócio conta como um; as certidões contam só ao lado
 * do contrato ("o contrato e as certidões", fix round 2): "a certidão de matrícula" segue sendo UM documento. O ZIP e o
 * relatório contam cada um (fix round 1 da rodada 5, I3: "o zip e o relatório" pergunta qual primeiro).
 */
function documentosNomeados(texto: string): number {
  const n = normalizar(texto);
  const contrato = pedeOContratoDoNegocio(texto);
  return (
    SUBSTANTIVOS_DE_ANEXO.filter((r) => r.test(n)).length +
    new Set(n.match(new RegExp(NOMES_SO_COMO_OBJETO, "g")) ?? []).size +
    (contrato ? 1 : 0) +
    (contrato && CERTIDAO_NO_TEXTO.test(n) ? 1 : 0) +
    (pedeOZip(n) ? 1 : 0) +
    (pedeUmRelatorio(n) ? 1 : 0)
  );
}

/**
 * Qualificador de versão ou de escolha ("nova", "atualizado", "antigo", "outro", "segundo"): depois de um nome exato,
 * diz que a pessoa talvez queira OUTRO arquivo parecido (fix round 1 da rodada 5, I2). Vários estão em `VAZIAS` (não
 * apontam arquivo), por isso a régua própria.
 */
const QUALIFICADOR = /\b(?:outr[oa]s?|segund[oa]|terceir[oa]|ultim[oa]|penultim[oa]|anterior|antig[oa]s?|velh[oa]s?|nov[oa]s?|atualizad[oa]s?|recente|corrigid[oa]s?|original)\b/;

/** Pede mais de um documento de uma vez, ou exclui algum: a resposta é perguntar qual primeiro. */
export function pedeVariosOuExclui(texto: string | undefined): boolean {
  const n = normalizar(texto ?? "");
  // "todas as certidões" é a pasta em ZIP (um documento só), não "tudo" (fix round 2).
  return NEGACAO.test(n) || TUDO.test(n.replace(/\btodas as certidoes\b/g, "")) || documentosNomeados(texto ?? "") >= 2;
}

/** Sigla de certidão no nome do arquivo ("teste-cndt-marcos.pdf") também é "certidão" para quem pede. */
const SIGLAS_DE_CERTIDAO = new Set(["cnd", "cndt", "cnda"]);

/** As palavras inteiras do NOME e da categoria do arquivo (sem o rótulo do negócio). */
function palavrasDoNome(a: ArquivoEnviavel): Set<string> {
  const tem = new Set([...palavras(a.nome), ...palavras((a.categoria ?? "").replace(/_/g, " "))]);
  if ([...tem].some((w) => SIGLAS_DE_CERTIDAO.has(w))) tem.add("certidao");
  return tem;
}

/** As palavras inteiras do arquivo: nome, categoria e o rótulo do negócio dono. */
function palavrasDoArquivo(a: ArquivoEnviavel): Set<string> {
  return new Set([...palavrasDoNome(a), ...palavras(a.negocio)]);
}

/** O nome do arquivo sem a extensão, na forma de comparar inteiro. */
function nomeSemExtensao(nome: string): string {
  return normalizarNome(nome.replace(/\.[a-z0-9]{1,5}$/i, ""));
}

type NomeExato =
  | { tipo: "um"; arquivo: ArquivoEnviavel }
  | { tipo: "varios"; arquivos: ArquivoEnviavel[] }
  | { tipo: "um_por_vez"; arquivos: ArquivoEnviavel[] };

/**
 * O NOME COMPLETO de um arquivo escrito no texto (rodada 5: nem "o teste-cndt-marcos-v2.pdf" resolvia). Caixa, acento,
 * extensão opcionais; hífen, sublinhado e espaço equivalem. Só vale nome de 2+ palavras ("Matricula.pdf" é uma palavra
 * genérica e segue a régua das palavras). Um nome contido dentro de outro nome achado no mesmo trecho ("teste cndt
 * marcos" dentro de "teste cndt marcos v2") não conta. `null`: o texto não traz nome completo nenhum.
 *  - dois nomes diferentes, ou o nome mais outro documento, negação ou "tudo" no RESTO do texto: `um_por_vez`;
 *  - o mesmo nome em vários arquivos (homônimos): a palavra do negócio no texto desempata; senão `varios`.
 */
function nomeExatoNoTexto(texto: string, arquivos: readonly ArquivoEnviavel[], rotulosDeNegocio: readonly string[]): NomeExato | null {
  const t = ` ${normalizarNome(texto)} `;
  const achados: { arquivo: ArquivoEnviavel; nome: string; trechos: [number, number][] }[] = [];
  for (const arquivo of arquivos) {
    const nome = nomeSemExtensao(arquivo.nome);
    if (nome.split(" ").length < 2) continue;
    const trechos: [number, number][] = [];
    for (let i = t.indexOf(` ${nome} `); i >= 0; i = t.indexOf(` ${nome} `, i + 1)) trechos.push([i + 1, i + 1 + nome.length]);
    if (trechos.length > 0) achados.push({ arquivo, nome, trechos });
  }
  const dentroDeOutro = (x: [number, number], nome: string) =>
    achados.some((o) => o.nome !== nome && o.nome.length > nome.length && o.trechos.some(([a, b]) => a <= x[0] && x[1] <= b));
  const valem = achados.filter((c) => c.trechos.some((x) => !dentroDeOutro(x, c.nome)));
  if (valem.length === 0) return null;

  let resto = t;
  for (const c of achados) for (const [a, b] of c.trechos) resto = resto.slice(0, a) + " ".repeat(b - a) + resto.slice(b);
  const arquivosAchados = valem.map((c) => c.arquivo);
  const nomes = new Set(valem.map((c) => c.nome));
  const doAchado = new Set(arquivosAchados.flatMap((a) => [...palavrasDoNome(a)]));
  const restoNormal = normalizar(resto);
  const outroDocumento =
    SUBSTANTIVOS_DE_ANEXO.some((r) => r.test(restoNormal) && !palavras(restoNormal.match(r)![0]).every((w) => doAchado.has(w))) ||
    // Fix round 1 (I3): o ZIP ou um relatório ao lado do nome exato ("o zip e o teste-cndt-marcos.pdf") é outro pedido.
    pedeOZip(restoNormal) ||
    (pedeUmRelatorio(restoNormal) && !doAchado.has("relatorio"));
  if (nomes.size > 1 || NEGACAO.test(restoNormal) || TUDO.test(restoNormal) || pedeOContratoDoNegocio(resto) || outroDocumento) {
    return { tipo: "um_por_vez", arquivos: arquivosAchados };
  }
  const doNegocio = new Set(rotulosDeNegocio.flatMap(palavras));
  // Fix round 1 (I2): achado UM arquivo, o resto do texto não pode trazer palavra que identifique outra coisa ("da
  // versão nova", "atualizado", "e o do comprador"): aí pergunta, com o citado e os vizinhos de nome.
  const comSobra = (a: ArquivoEnviavel): NomeExato | null => {
    const cobre = palavrasDoArquivo(a);
    const sobra = palavras(resto).filter((w) => !cobre.has(w) && !doNegocio.has(w));
    if (sobra.length === 0 && !QUALIFICADOR.test(restoNormal)) return null;
    const nome = nomeSemExtensao(a.nome);
    const vizinhos = arquivos.filter((o) => {
      if (o.ref === a.ref) return false;
      const outro = nomeSemExtensao(o.nome);
      return ` ${outro} `.includes(` ${nome} `) || ` ${nome} `.includes(` ${outro} `);
    });
    return { tipo: "varios", arquivos: [a, ...vizinhos] };
  };
  if (arquivosAchados.length === 1) return comSobra(arquivosAchados[0]!) ?? { tipo: "um", arquivo: arquivosAchados[0]! };
  // Homônimos: só a palavra do negócio citada no texto (rótulo do dono) desempata.
  const citadas = palavras(texto).filter((w) => doNegocio.has(w));
  const doCitado = citadas.length > 0 ? arquivosAchados.filter((a) => citadas.every((w) => palavras(a.negocio).includes(w))) : [];
  if (doCitado.length === 1) return comSobra(doCitado[0]!) ?? { tipo: "um", arquivo: doCitado[0]! };
  return { tipo: "varios", arquivos: doCitado.length > 1 ? doCitado : arquivosAchados };
}

/** As palavras que "o relatório da pasta de certidões" pode ter sem apontar outra coisa (verbo de lugar incluso). */
const DO_RELATORIO_DA_PASTA = new Set(
  // Round 6 fix 2 (MINOR c): "downloads" é a pasta ("o relatório que fica na pasta de downloads").
  ["relatorio", "certidao", "cnd", "cndt", "cnda", "pasta", "download", "fica", "ficam", "esta", "estao", "tem", "dentro", "gerado"].map(radical)
);

/**
 * Forma de nome de arquivo (a mesma de `NOME_DE_ARQUIVO` em tools.ts): palavras unidas por `_`/`-` ou com extensão.
 * Round 6 fix 2 (I1): quem escreve assim pede um ANEXO, nunca o relatório da pasta.
 */
const FORMA_DE_NOME_DE_ARQUIVO = /(?:[\w-]*[a-z0-9][-_][a-z0-9][\w.-]*|\S+\.(?:pdf|docx?|jpe?g|png|heic|zip))/i;

/** Palavras que um pedido de ZIP ou link das certidões pode ter sem apontar outra coisa (fix round 2). */
const DAS_CERTIDOES = new Set([...DO_RELATORIO_DA_PASTA, ...["zip", "link", "certidao", "todas", "baixa", "compartilha"].map(radical)]);

/**
 * "As certidões e o relatório" (ou "o relatório e as certidões"): as duas coisas ligadas por e/com/mais/vírgula, no
 * plural. "O relatório das certidões", "o relatório que fica na pasta de certidões" seguem sendo só o relatório.
 */
function pedeAsCertidoesAlemDoRelatorio(n: string): boolean {
  // A vírgula some na normalização ("as certidões, o relatório"): o artigo que abre o segundo item já liga os dois.
  const lig = "(?:\\s+(?:e|com|mais|alem de)\\s+|\\s+(?=(?:o|um|as|todas)\\s)|\\s*\\+\\s*)";
  const certidoes = "(?:todas\\s+)?(?:as\\s+)?(?:certidoes|cnds)";
  const relatorio = "(?:(?:o|um|seu)\\s+)?relatorios?";
  return new RegExp(`\\b${certidoes}${lig}${relatorio}\\b|\\b${relatorio}${lig}${certidoes}\\b`).test(n);
}

/**
 * Os tipos de certidões que o TEXTO nomeia, por palavra inteira (fix round 2): relatório -> relatório; zip, pasta (não
 * como lugar), "todas as certidões" -> ZIP; link -> link. "Baixar" (ZIP) e "compartilhar" (link) só contam quando o
 * texto não nomeia tipo nenhum ("baixa o relatório" é o relatório).
 */
function tiposDeCertidoesNoTexto(n: string): TipoDeEnvio[] {
  const tipos: TipoDeEnvio[] = [];
  // Fix 2 do aceite (F2): "as certidões e o relatório" pede as certidões E o relatório. O ZIP da pasta traz as duas
  // coisas (o relatório vai dentro dele), então é o ZIP; "o relatório das certidões" segue sendo só o relatório.
  if (/\brelatorios?\b/.test(n) && pedeAsCertidoesAlemDoRelatorio(n)) return ["certidoes_zip"];
  if (/\brelatorios?\b/.test(n)) tipos.push("certidoes_relatorio");
  if (pedeOZip(n) || /\btodas as certidoes\b/.test(n)) tipos.push("certidoes_zip");
  if (/\blinks?\b/.test(n)) tipos.push("certidoes_link");
  if (tipos.length === 0 && /\bbaix\w*/.test(n)) tipos.push("certidoes_zip");
  if (tipos.length === 0 && /\bcompartilh\w*/.test(n)) tipos.push("certidoes_link");
  return tipos;
}

/**
 * "o relatório das certidões", "o relatório da pasta", "relatório da CND": o relatório DA PASTA de certidões. Fix round
 * 1 (I1): só quando NADA mais identifica (fora as vazias e as palavras dos negócios): "o relatório de vistoria da pasta"
 * é um anexo, e "o zip e o relatório" são dois pedidos.
 */
function pedeORelatorioDaPasta(texto: string, rotulosDeNegocio: readonly string[]): boolean {
  // Round 6 fix 2 (I1): texto com forma de NOME DE ARQUIVO ("Relatorio_certidoes_1.pdf") pede um anexo, nunca a pasta.
  if (FORMA_DE_NOME_DE_ARQUIVO.test(texto)) return false;
  const n = normalizar(texto);
  if (!/\brelatorios?\b/.test(n) || !/\b(?:certidao|certidoes|cnd|cnds|cndt|pasta|downloads?)\b/.test(n)) return false;
  if (FALA_DE_ANEXO.test(n) || /\bzip\b/.test(n) || QUALIFICADOR.test(n) || pedeOContratoDoNegocio(texto)) return false;
  return palavrasDoPedido(texto, rotulosDeNegocio).every((w) => DO_RELATORIO_DA_PASTA.has(w));
}

/** A pessoa diz que quer o ANEXO ("o relatório anexado", "o anexo do relatório"): os anexos concorrem. */
const FALA_DE_ANEXO = /\b(?:anexos?|anexad[oa]s?)\b/;

/**
 * Palavras de rótulo que não identificam negócio (marcadores de teste, siglas curtas). "cod"/"codigo": os títulos
 * Newcore começam com "Cód 21658 - ...", e "Cód" no texto da pessoa não aponta negócio nenhum (o NÚMERO aponta).
 */
const ROTULO_GENERICO = new Set([
  "teste", "testes", "cod", "codigo",
  // Palavras de título de imóvel/negócio: não identificam NINGUÉM ("contrato de venda do Joao Silva" com os dois Joao
  // Silva pergunta, em vez de escolher o "Joao Silva - Venda Rua X" porque "venda" está no texto).
  "venda", "vendas", "locacao", "aluguel", "contrato", "proposta", "negocio", "cliente", "comprador", "vendedor",
  "locatario", "locador", "financiamento", "administracao",
  "rua", "avenida", "alameda", "travessa", "centro", "bairro", "jardim", "vila", "casa", "apartamento", "apto",
  // Documento e o estado dele, não nome de gente: "o contrato assinado" casava o negócio "Carla - assinado".
  "contratos", "certidao", "certidoes", "relatorio", "documento", "documentos", "arquivo", "arquivos", "anexo", "anexos", "link", "zip", "pdf", "pasta",
  "pendente", "pendentes",
  "assinado", "assinada", "assinados", "assinadas", "novo", "nova", "atualizado", "atualizada", "completo", "completa", "final", "original", "urgente",
  "imovel", "terreno", "sala", "loja", "comercial", "residencial", "condominio", "edificio",
]);

/** Código do título ("Cód 21658"): 5+ dígitos. Mais curto é número de lista ou ano, nunca código. */
const CODIGO_DE_TITULO = /^\d{5,}$/;

/**
 * Os negócios do mapa que o texto da pessoa cita pelo NOME ou pelo CÓDIGO do título, na ordem do mapa.
 *
 * Cada negócio casa por palavra inteira do rótulo (3+ letras, sem dígito, sem vazias, sem marcador de teste, sem
 * "cód") ou pelo código de 5+ dígitos que o rótulo traz. Fix 2 do aceite (F4): entre os que casam, o que casou um
 * CONJUNTO MENOR de palavras que o de outro negócio perde ("Carlos QA Almeida" casa "Carlos" e "Almeida"; o "Carlos
 * Souza" só casa "Carlos": o nome mais completo escolhe). Empate (mesmo conjunto, inclusive títulos IGUAIS) fica:
 * não há como escolher por nome, e quem chama pergunta, com os candidatos numerados.
 */
export function negociosNomeadosNoTexto<T extends { id: string; rotulo: string }>(
  texto: string | undefined,
  negocios: readonly T[]
): T[] {
  const doTexto = new Set(normalizar(semPontoDeMilhar(texto ?? "")).split(" "));
  const casados = negocios
    .map((n) => ({
      n,
      palavras: new Set(
        normalizar(n.rotulo)
          .split(" ")
          .filter((w) =>
            CODIGO_DE_TITULO.test(w)
              ? doTexto.has(w)
              : w.length >= 3 && !/\d/.test(w) && !VAZIAS.has(w) && !ROTULO_GENERICO.has(w) && doTexto.has(w)
          )
      ),
    }))
    .filter((c) => c.palavras.size > 0);
  const ehSubconjuntoEstrito = (a: Set<string>, b: Set<string>) => a.size < b.size && [...a].every((w) => b.has(w));
  return casados
    .filter((c) => !casados.some((o) => ehSubconjuntoEstrito(c.palavras, o.palavras)))
    .map((c) => c.n);
}

/**
 * O negócio que o texto da pessoa cita pelo nome ou pelo código, entre os negócios do mapa vigente (ver
 * `negociosNomeadosNoTexto`). Um negócio: `um`; mais de um: `varios`; nenhum: o texto não cita negócio.
 */
export function negocioNomeadoNoTexto(
  texto: string | undefined,
  negocios: readonly { id: string; rotulo: string }[]
): { tipo: "um"; id: string } | { tipo: "varios" } | { tipo: "nenhum" } {
  const ids = [...new Set(negociosNomeadosNoTexto(texto, negocios).map((n) => n.id))];
  if (ids.length === 1) return { tipo: "um", id: ids[0]! };
  return ids.length > 1 ? { tipo: "varios" } : { tipo: "nenhum" };
}

/**
 * Os negócios que a pergunta "de qual negócio é o documento?" MOSTROU (número que a pessoa leu + id), guardados no
 * checkpoint junto com o pedido que a abriu. A resposta ("2", "o negócio 2") vale contra ESTES ids, nunca contra uma
 * lista que o modelo remontou neste turno (`numerarLista` recomeça do 1 a cada turno). Fix round 1 do fix 2, I3.
 */
export interface NegociosDaPergunta {
  itens: { n: number; id: string; rotulo?: string }[];
  /** O pedido de arquivo que abriu a pergunta: é ele que ancora o tipo do envio quando a resposta chega. */
  pedido: string;
  criadoEm: number;
}

/** Palavras que cercam a resposta à pergunta "de qual negócio" sem dizer qual: "o do Bruno", "me manda o 2, por favor". */
const EM_VOLTA_DA_ESCOLHA = new Set(
  ("o a e do da de dos das pelo pela no na negocio cliente cod codigo item opcao numero nro por favor pf pfv porfavor porfa isso esse sim " +
    "quero queria entao me manda mande mandar envia envie enviar pode ser mesmo so em pdf").split(" ")
);
const AGRADECE = new Set(["obrigado", "obrigada", "valeu", "obg"]);

/** A pessoa escreveu o termo que a busca do modelo usou? "Contrato" e afins não contam: não dizem de quem é. */
export function textoTrazABusca(texto: string | undefined, busca: string | undefined): boolean {
  const palavras = (t: string) => normalizar(semPontoDeMilhar(t)).split(" ").filter(Boolean);
  const doTexto = new Set(palavras(texto ?? ""));
  return palavras(busca ?? "").some((w) => w.length >= 3 && doTexto.has(w) && !ROTULO_GENERICO.has(w) && !VAZIAS.has(w) && !DO_PEDIDO.has(w));
}

/**
 * A mensagem é SÓ a escolha de um dos candidatos que a pergunta mostrou? Tirando as palavras que não escolhem nada e as do
 * próprio pedido que abriu a pergunta ("me manda o contrato do 2"), tem de sobrar um número da pergunta, ou só o nome ou o
 * código de um deles. Devolve o id dele. Qualquer outra coisa (outro documento, negação, dois números, número que a
 * pergunta não mostrou, pergunta vencida) devolve `null`: a pergunta cai e nada que a pessoa escreveu troca o negócio.
 * `repeteOPedido`: a resposta já diz o documento ("o contrato da Paula"); é ela, e não o pedido antigo, que ancora o tipo.
 * Se ela só abrevia ("o relatório do 2", para "o relatório de certidões"), vale o pedido antigo.
 */
export function escolhaDoNegocioDaPergunta(
  texto: string | undefined,
  pergunta: NegociosDaPergunta | null | undefined,
  agora: number,
  ttlMs: number
): { id: string; repeteOPedido: boolean } | null {
  if (!pergunta || pergunta.criadoEm > agora || agora - pergunta.criadoEm > ttlMs) return null;
  // "Não é o 2" e "os 2" não escolhem um.
  if (/\b(?:nao|nem|menos|exceto|os \d|as \d)/.test(normalizar(texto ?? ""))) return null;
  const documentos = (t: string) => new Set((normalizar(t).match(/\b(?:certid|cnd|relatorio|contrato|documento|arquivo|anexo|zip|link)/g) ?? []));
  const daResposta = documentos(texto ?? "");
  const doOriginal = documentos(pergunta.pedido);
  const abrevia = daResposta.size < doOriginal.size && [...daResposta].every((d) => doOriginal.has(d));
  // "O contrato do 2" depois de "o contrato social" perdeu o que dizia QUAL contrato: vale o pedido antigo.
  const qualifica = (t: string) => {
    const n = normalizar(t);
    return OUTRO_ARQUIVO_DO_CONTRATO.test(n) || /\bcontratos? de [a-z]/.test(n) || SUBSTANTIVOS_DE_ANEXO.some((r) => r.test(n));
  };
  const perdeuQual = qualifica(pergunta.pedido) && !qualifica(texto ?? "");
  // Pediu dois documentos de uma vez: a resposta que nomeia um deles já é a escolha.
  const repeteOPedido = daResposta.size > 0 && (pedeVariosOuExclui(pergunta.pedido) || !(abrevia || perdeuQual));
  const palavras = (t: string) => normalizar(semPontoDeMilhar(t)).split(" ").filter(Boolean);
  const doPedido = new Set(palavras(pergunta.pedido).filter((w) => !/\d/.test(w) && !ORDINAIS.includes(w)));
  // "2, obrigado" agradece a escolha; "obrigado, Lima" encerra a conversa.
  const naoEscolhe = (w: string, k: number) => EM_VOLTA_DA_ESCOLHA.has(w) || (k > 0 && AGRADECE.has(w));
  const escritas = palavras(texto ?? "").filter((w, k) => !naoEscolhe(w, k));
  const resto = escritas.filter((w) => !doPedido.has(w));
  if (resto.length === 1) {
    const ordinal = numeradaDesdeOUm(pergunta.itens) ? ORDINAIS.indexOf(resto[0]!) + 1 : 0;
    const n = ordinal || (/^\d{1,3}$/.test(resto[0]!) ? Number(resto[0]) : null);
    if (n !== null && n !== 0) {
      const item = pergunta.itens.find((i) => i.n === n);
      return item ? { id: item.id, repeteOPedido } : null;
    }
  }
  const comRotulo = pergunta.itens.map((i) => ({ id: i.id, rotulo: i.rotulo ?? "" }));
  const nomeado = negocioNomeadoNoTexto(escritas.join(" "), comRotulo);
  if (nomeado.tipo !== "um") return null;
  const item = pergunta.itens.find((i) => i.id === nomeado.id)!;
  // O número do próprio item cabe: é a linha da pergunta copiada ("2. Cód 21000 - Bruno").
  const doItem = new Set([...normalizar(item.rotulo ?? "").split(" "), String(item.n)]);
  return resto.every((w) => doItem.has(w)) ? { id: item.id, repeteOPedido } : null;
}

/** Verbo de envio no texto: é pedido NOVO, não resposta à pergunta em aberto. */
const VERBO_DE_ENVIO = /\b(?:mand|envi|pass|baix|encaminh|compartilh)\w*/;
/** O texto fala de documento (mesmo sem casar arquivo nenhum): é resposta, não assunto novo. */
const FALA_DE_DOCUMENTO = /\b(?:documentos?|anexos?|arquivos?|pdf|certid\w*|cnd\w*|relatorios?|contratos?)\b/;

/**
 * Respostas curtas à lista de arquivos (Newton em produção, 28/12/2026: "Todos" caía como outro assunto, a lista era
 * descartada e o modelo negava o envio). Só a mensagem INTEIRA vale: "todos os negócios" e "tudo bem?" são outro assunto.
 */
const PEDIDO_CURTO = "(?:(?:sim|ok|pode|pode ser|me|quero|queria|mand[ae]r?|envi[ae]r?|baix[ae]r?) )*";
const CORTESIA = "(?: (?:por favor|pf|pfv|favor))?";
const PEDE_TODOS = new RegExp(`^${PEDIDO_CURTO}(?:tudo|(?:todos|todas)(?: (?:eles|elas|os (?:arquivos|documentos|anexos)))?|(?:os|as) (?:dois|duas|tres|quatro)(?: (?:arquivos|documentos|anexos))?)(?: ai)?${CORTESIA}$`);
const PEDE_SO_A_PASTA = new RegExp(`^${PEDIDO_CURTO}(?:todas as certidoes|(?:o )?zip(?: das certidoes)?|a pasta(?: (?:de|das) certidoes)?)${CORTESIA}$`);
const SO_O_FORMATO = new RegExp(`^${PEDIDO_CURTO}(?:o |em )?pdf${CORTESIA}$`);

/** "21.700" é 21700, no texto da pessoa e nos nomes. */
const semPontoDeMilhar = (t: string) => t.replace(/(\d)\.(?=\d{3}(?!\d))/g, "$1");

/**
 * A resposta traz um número que aponta negócio e que nenhum listado tem, no rótulo do negócio nem no nome do arquivo:
 * "a matrícula do 21700" com a lista do 21000 aberta é de OUTRO negócio. A âncora ignora números; aqui não pode.
 * "Do outro negócio", sem número, também. Conta o número anunciado ("cód 700", "negócio 2", "do 2045") e o de 4+ dígitos que não é ano ("a matrícula de 2024").
 */
export function citaNumeroForaDaLista(texto: string, listados: readonly ArquivoEnviavel[]): boolean {
  const nomes = listados.map((a) => `${a.negocio} ${a.nome}`);
  const conhecidos = new Set([...nomes, ...nomes.map(semPontoDeMilhar)].flatMap((t) => t.match(/\d+/g) ?? []));
  const n = normalizar(semPontoDeMilhar(texto));
  if (/\boutros? (?:negocios?|codigos?|cod)\b/.test(n)) return true;
  const anunciados = [...n.matchAll(/\b(?:cod|codigo|negocio|neg|numero)\s+(?:(?:n|no|numero)\s+)?(\d+)/g), ...n.matchAll(/\bd[oa]\s+(\d{3,})/g)].map((m) => m[1]!);
  const soltos = (n.match(/\d{4,}/g) ?? []).filter((x) => !/^(?:19|20)\d{2}$/.test(x));
  return [...anunciados, ...soltos].some((x) => !conhecidos.has(x));
}

const ORDINAIS = ["primeiro", "segundo", "terceiro", "quarto", "quinto"];
/** "O segundo" é a posição, e só é também o número 2 quando a lista mostrada vai de 1 a N. */
const numeradaDesdeOUm = (itens: readonly { n: number }[]): boolean => itens.every((x) => x.n >= 1 && x.n <= itens.length);
const FIM_DO_PEDIDO = "(?=(?: (?:em|pdf|zip|por|favor|pf|pfv|agora|hoje|obrigad[oa]|ai|pra|para|mim|gente|da|lista|me|mand[ae]r?|envi[ae]r?|o|a|as|os|contrato|certidoes|matricula|documentos?))*$)";
/**
 * As formas de dizer o número da LISTA viram "negocio N": "negócio nº 2", "2º negócio", "do segundo negócio", e, só
 * quando a lista lida tem o N, "número 2", "nº 2", "#2", "cód 2" e "o contrato do 2" no fim da frase. "A matrícula número
 * 2" é o arquivo quando o 2 está no nome dele. "Arquivo número 3" é posição de
 * arquivo e valor em dinheiro não é código: os dois saem da conta.
 */
function comNumeroDaListaPorExtenso(texto: string, lidos: readonly { n: number }[], noNomeDoArquivo: readonly string[]): string {
  const seExiste = (inteiro: string, n: string) => (lidos.some((x) => x.n === Number(n)) ? `negocio ${n}` : inteiro);
  return normalizar(semPontoDeMilhar(texto.replace(/r\$\s*[\d.,]+/gi, " ").replace(/#\s*(?=\d)/g, " numero ").replace(/\bn(?:\s*[º°]|\.)\s*(?=\d)/gi, " nro ")))
    .replace(new RegExp(`\\b(?:${ORDINAIS.join("|")})(?:(?= (?:negocio|item)\\b)|${FIM_DO_PEDIDO})`, "g"), (o) => String(ORDINAIS.indexOf(o) + 1))
    .replace(/\b(\d{1,2})(?: [oa])? (?:negocio|item)\b(?! \d)/g, "negocio $1")
    .replace(/\b(negocio|item) (?:n|no|nro|numero) (\d{1,3})\b/g, "$1 $2")
    .replace(/\b(?:arquivo|documento|anexo) (?:(?:n|no|nro|numero) )?\d{1,2}\b/g, " ")
    .replace(/\b(d[oa] )?(numero|nro|neg|cod|codigo) (\d{1,3})\b/g, (inteiro, de: string | undefined, rotulo: string, x: string) =>
      // "A matrícula número 2" pode ser o nome do arquivo; "a matrícula DO número 2" é sempre o negócio.
      !de && /^n/.test(rotulo) && rotulo !== "neg" && noNomeDoArquivo.includes(x) ? " " : seExiste(inteiro, x))
    .replace(/\b(d[oa]) nro (?=\d)/g, "$1 numero ")
    .replace(new RegExp(`\\bd[oa] (\\d{1,2})(?: [oa])?${FIM_DO_PEDIDO}`), seExiste)
    .replace(/ +/g, " ")
    .trim();
}

/**
 * O número da lista que a pessoa LEU, em qualquer das formas de dizer: "negócio 2", "do 2", "nº 2". "Do segundo" não basta
 * para enviar: depois de uma pergunta que mostrou só o 2 e o 3, o segundo é o 3. Aí quem chama pergunta.
 */
export function numeroDaListaNoTexto(texto: string | undefined, lidos: readonly { n: number }[]): number | null {
  const semOrdinal = (texto ?? "").replace(new RegExp(`\\b(?:${ORDINAIS.join("|")})\\b`, "gi"), " ");
  return numeroDoNegocioNoTexto(comNumeroDaListaPorExtenso(semOrdinal, lidos, []));
}

/**
 * Pedido NOVO que cita um código ou número que NÃO é do negócio nem do arquivo que vai sair ("a matrícula do 21700" com só
 * o 21000 na conversa). A âncora ignora números; aqui, a última conferência antes do CM, não pode. O número citado tem de
 * estar no `destino`, e não em qualquer item do mapa. "Negócio 2" vale quando o 2 da lista que a pessoa LEU (`lidos`,
 * nunca a que o modelo refez neste turno) é o próprio destino. O número interno de um ARQUIVO não conta: a pessoa nunca o
 * vê, e "a matrícula do negócio 4" casava com o arquivo que por acaso ganhou o 4.
 */
export function pedidoCitaOutroNegocio(
  texto: string,
  destino: { negocioId: string; rotulo: string; arquivo: string },
  lidos: readonly { id: string; n: number }[]
): boolean {
  const alvo: ArquivoEnviavel = { ref: "", nome: destino.arquivo, categoria: null, pai: destino.negocioId, negocio: destino.rotulo };
  const lido = (n: number) => lidos.find((x) => x.n === n)?.id;
  const limpo = comNumeroDaListaPorExtenso(texto, lidos, numerosDe(destino.arquivo));
  const n = numeroDoNegocioNoTexto(limpo);
  if (n === null) return citaNumeroForaDaLista(limpo, [alvo]);
  const apontado = lido(n);
  if (apontado !== undefined ? apontado !== destino.negocioId : !numerosDe(destino.rotulo).includes(String(n))) return true;
  return citaNumeroForaDaLista(semNumeroDoNegocio(limpo), [alvo]);
}

/** Palavras de pedido que podem acompanhar o nome do próximo arquivo ("agora a matrícula", "e o RG?"). */
const DO_PROXIMO_PEDIDO = new Set(
  ("a o as os e de do da dos das um uma em agora depois entao tambem tbm tb falta faltou outro outra sim pode ser me " +
    "manda mandar mande envia enviar envie passa passar baixa baixar quero queria preciso so por favor pf pfv favor aqui " +
    "todos todas tudo eles elas dois duas tres quatro arquivo arquivos documento documentos anexo anexos pdf certidao certidoes cod codigo negocio").split(" ")
);

/**
 * O negócio que o PEDIDO de arquivo cita: o escolhido na pergunta numerada, o nome ou código do rótulo, ou "negócio 2"
 * (número do mapa). `varios` também quando o número citado não existe: na dúvida não é de nenhum.
 */
export function negocioDoPedido(
  texto: string,
  negocios: readonly { id: string; rotulo: string; n: number }[],
  escolhido: string | null = null
): { tipo: "um"; id: string } | { tipo: "varios" } | { tipo: "nenhum" } {
  if (escolhido) return { tipo: "um", id: escolhido };
  const peloNome = negocioNomeadoNoTexto(texto, negocios);
  if (peloNome.tipo !== "nenhum") return peloNome;
  const n = numeroDoNegocioNoTexto(texto);
  if (n === null) return { tipo: "nenhum" };
  const id = negocios.find((x) => x.n === n)?.id;
  return id ? { tipo: "um", id } : { tipo: "varios" };
}

/** Palavras comuns de um pedido de arquivo que não são nome de gente nem de negócio. */
const DO_PEDIDO = new Set(
  ("pasta imovel vistoria casamento nascimento endereco residencia renda identidade venda compra locacao contrato contratos juridico juridica " +
    "tecnico tecnica atualizada atualizado social federal estadual municipal trabalhista negativa onus debitos matricula parecer pareceres laudo " +
    "escritura comprovante iptu rg cnh procuracao habite relatorio relatorios cnd cndt cnds zip item numero oi ola bom boa dia tarde noite newton max " +
    "gostaria consegue pode poderia podia voce vc tem ai la isso esse essa este esta desse dessa deste desta no na nos nas pra para mim gente obrigado obrigada qual quais").split(" ")
);
const APONTA_OUTRO_NEGOCIO = /\boutr[oa]s?\b|\b(?:item|negocio) (?:um|dois|duas|tres|quatro)\b/;
/**
 * O pedido tem alguma palavra ou número que o motor não reconhece ("do negócio Carlos", "para o Zé", "apto 1203")? Pode ser
 * de outro negócio. Régua fechada: basta uma palavra fora do vocabulário, dos arquivos e dos negócios do mapa.
 */
export function pedidoTemPalavraDesconhecida(texto: string, arquivos: readonly ArquivoEnviavel[]): boolean {
  const palavras = (t: string) => normalizar(semPontoDeMilhar(t)).split(" ").filter(Boolean);
  const conhecidas = new Set(arquivos.flatMap((a) => palavras(`${a.negocio} ${a.nome} ${a.categoria ?? ""}`)));
  // "do outro", "do negócio um": palavras conhecidas que apontam um negócio que o motor não resolve.
  if (APONTA_OUTRO_NEGOCIO.test(normalizar(texto))) return true;
  return palavras(texto).some((w) => !conhecidas.has(w) && !DO_PROXIMO_PEDIDO.has(w) && !DO_PEDIDO.has(w));
}

/** O texto sem o "negócio 2" que já foi resolvido contra o mapa: o 2 não é código de fora. */
export const semNumeroDoNegocio = (texto: string) => normalizar(semPontoDeMilhar(texto)).replace(/\b(?:item|negocio) \d{1,3}\b/, " ").trim();

/**
 * Depois de um envio, a lista só continua se a mensagem é SÓ a escolha do próximo: palavras de pedido e palavras dos
 * arquivos listados. Qualquer outra ("obrigado pela matrícula", "a matrícula é do cliente") é comentário ou assunto novo.
 * Régua fechada de propósito: na dúvida nada sai, e a pessoa pede de novo com o verbo.
 */
export function soEscolheOProximo(texto: string, listados: readonly ArquivoEnviavel[]): boolean {
  // `normalizar` faz "é" virar "e": "a matrícula é do Bruno" é comentário.
  if (/(?<!\p{L})é(?!\p{L})/iu.test(texto.normalize("NFC"))) return false;
  const dosArquivos = new Set(listados.flatMap((a) => normalizar(semPontoDeMilhar(`${a.negocio} ${a.nome} ${a.categoria ?? ""}`)).split(" ")));
  return normalizar(semPontoDeMilhar(texto)).split(" ").every((w) => DO_PROXIMO_PEDIDO.has(w) || dosArquivos.has(w));
}

/** Documentos que a pessoa pede pelo nome e que não são nome de arquivo comum da pasta. */
const OUTROS_DOCUMENTOS = new Set(
  ("antecedentes antecedente criminal criminais certificado certificados declaracao declaracoes imposto renda irpf holerite holerites contracheque " +
    "extrato extratos balanco alvara convencao condominio ata estatuto recibo recibos averbacao inteiro teor apolice quitacao aditivo distrato " +
    "passaporte ctps protesto protestos planta memorial descritivo cadastral casamento nascimento obito residencia").split(" ")
);
const NOMEIA_OUTRO_DOCUMENTO = /\b(?:antecedentes?|certificados?|declarac(?:ao|oes)|imposto de renda|irpf|holerites?|contracheques?|extratos?|balanco|alvara|convencao|ata|estatuto|recibos?|averbacao|inteiro teor|apolice|quitacao|aditivo|distrato|passaporte|ctps|protestos?|planta|memorial)\b/;
/**
 * A mensagem é SÓ o nome de um documento que a lista não tem ("antecedentes criminais", "e o imposto de renda?"): responde
 * à lista, não é assunto novo. Régua fechada: uma palavra de fora ("como tiro", "do Carlos") e vale a regra de sempre.
 */
export function soNomeiaOutroDocumento(texto: string, listados: readonly ArquivoEnviavel[]): boolean {
  const n = normalizar(texto);
  // "falta a quitação" comenta; "quero um aditivo" pede para FAZER o documento.
  if (/\b(?:falt\w+|uma?)\b/.test(n)) return false;
  if (!NOMEIA_OUTRO_DOCUMENTO.test(n) || COMENTA_OU_ENTREGA.test(n)) return false;
  const resto = n.split(" ").filter((w) => !OUTROS_DOCUMENTOS.has(w)).join(" ");
  return resto === "" || soEscolheOProximo(resto, listados);
}

/** "a matricula e do Bruno" (é sem acento), "aqui a matrícula", "a matrícula em anexo": quem fala está comentando ou entregando. */
const COMENTA_OU_ENTREGA = /\be (?:do|da|de|dos|das)\b|\b(?:aqui|em|anexos?)\b/;
/** "a outra matrícula": pede um arquivo que não é o que casou (com uma só na lista, reenviaria a mesma). */
const PEDE_OUTRO = /\boutr[oa]s?\b/;
const numerosDe = (t: string): string[] => normalizar(semPontoDeMilhar(t)).match(/\d+/g) ?? [];
/**
 * Régua do envio que o MOTOR faz sozinho, sem o modelo chamar a tool: mais fechada que `soEscolheOProximo`, porque
 * aqui não há segunda leitura. Na dúvida, o envio só é oferecido ao modelo.
 */
export function escolheSemDuvida(texto: string, listados: readonly ArquivoEnviavel[], rotulosDeNegocio: readonly string[], vistos: readonly string[]): boolean {
  const n = normalizar(texto);
  if (!soEscolheOProximo(texto, listados) || COMENTA_OU_ENTREGA.test(n) || PEDE_OUTRO.test(n)) return false;
  const d = decidirEnvio({ texto, tipo: "anexo", refDoModelo: null, arquivos: listados, rotulosDeNegocio, relatorioDaPasta: false });
  const escolhido = d.acao === "enviar" && d.tipo === "anexo" ? listados.find((a) => a.ref === d.ref) : undefined;
  if (!escolhido || !vistos.includes(escolhido.ref)) return false;
  // "a matrícula 777" com a "Matricula 555" na lista: todo número da mensagem tem de estar no arquivo escolhido.
  const doEscolhido = new Set(numerosDe(`${escolhido.negocio} ${escolhido.nome}`));
  return numerosDe(texto).every((x) => doEscolhido.has(x));
}

/**
 * A mensagem que responde à pergunta de envio em aberto ("qual arquivo primeiro?", fix round 2), casada com os
 * arquivos que a pergunta LISTOU (nome, categoria e rótulo do negócio), pela mesma régua estrita da âncora.
 *  - `enviar`: aponta UM arquivo listado (ou o contrato): o envio volta a ser oferecido e a âncora manda esse.
 *  - `perguntar`: fala de documento mas não aponta um só; `candidatos` é a lista estreitada (ou a lista inteira).
 *    `umPorVez`: pediu vários ("todos"); `soFormato`: só disse "PDF". Nenhum dos dois é nome que não casou.
 *    `foraDaLista`: só nomeou um documento que a lista não tem ("antecedentes criminais").
 *  - `fora`: pedido novo (tem verbo de envio) ou outro assunto: a pergunta em aberto cai. `pedeAPasta`: o pedido novo é
 *    a pasta de certidões em ZIP ("todas as certidões"), que não está na lista mas pode ser enviada.
 */
export function respostaAoEnvioEmAberto(
  texto: string | undefined,
  listados: readonly ArquivoEnviavel[],
  rotulosDeNegocio: readonly string[]
):
  | { acao: "enviar" }
  | { acao: "perguntar"; candidatos: ArquivoEnviavel[]; umPorVez?: true; soFormato?: true; foraDaLista?: true }
  | { acao: "fora"; pedeAPasta?: true } {
  const n = normalizar(comoPedidoDeEnvio(texto ?? ""));
  if (PEDE_SO_A_PASTA.test(n)) return { acao: "fora", pedeAPasta: true };
  if (PEDE_TODOS.test(n)) return { acao: "perguntar", candidatos: [...listados], umPorVez: true };
  if (SO_O_FORMATO.test(n)) return { acao: "perguntar", candidatos: [...listados], soFormato: true };
  if (VERBO_DE_ENVIO.test(n)) return { acao: "fora" };
  const d = decidirEnvio({ texto, tipo: "anexo", refDoModelo: null, arquivos: listados, rotulosDeNegocio, relatorioDaPasta: false });
  // "o contrato" responde à pergunta mas não é um dos listados (fix round 3): pergunta de novo, sem modelo.
  if (d.acao === "enviar" && d.tipo === "contrato") return { acao: "perguntar", candidatos: [...listados] };
  if (d.acao === "enviar") {
    // "a matrícula 777" com "Matricula 555" e "Laudo 777": o número é de OUTRO listado. Pergunta, nunca adivinha.
    const escolhido = listados.find((a) => d.tipo === "anexo" && a.ref === d.ref);
    const doEscolhido = new Set(escolhido ? numerosDe(`${escolhido.negocio} ${escolhido.nome}`) : []);
    const contradiz = !!escolhido && numerosDe(texto ?? "").some((x) => !doEscolhido.has(x) && listados.some((a) => numerosDe(a.nome).includes(x)));
    return contradiz ? { acao: "perguntar", candidatos: [...listados] } : { acao: "enviar" };
  }
  if (d.acao === "sem_lista") return { acao: "fora" };
  if (d.pergunta === "varios") return { acao: "perguntar", candidatos: d.candidatos };
  const falaDeDocumento = FALA_DE_DOCUMENTO.test(n) || SUBSTANTIVOS_DE_ANEXO.some((r) => r.test(n));
  if (d.pergunta === "nenhum" && soNomeiaOutroDocumento(texto ?? "", listados)) return { acao: "perguntar", candidatos: [...listados], foraDaLista: true };
  if (!falaDeDocumento) return { acao: "fora" };
  // "a matrícula e o parecer": vários nomeados, não um nome que faltou na lista.
  const varios = d.pergunta === "um_por_vez" && !NEGACAO.test(n);
  return { acao: "perguntar", candidatos: [...listados], ...(varios ? { umPorVez: true as const } : {}) };
}

/** A pasta inteira de certidões pedida por palavra inteira: "o zip", "a pasta", "todas as certidões", "relatório da pasta". */
const PEDE_A_PASTA = /\b(?:zip|pasta)\b|\btodas as certidoes\b/;

/**
 * O `enviar_documento` de um turno que RESPONDE à pergunta de envio em aberto (fix round 3). A resposta escolhe entre os
 * arquivos LISTADOS, qualquer que seja o `tipo` do modelo: "a certidão do Marcos" com `certidoes_zip` mandava o ZIP
 * inteiro (a palavra "certidão" passava pela régua das certidões).
 *  - aponta UM listado: vira o anexo desse arquivo (`tipo: "anexo"`);
 *  - tipo de certidões e a resposta pede a pasta por palavra inteira (`PEDE_A_PASTA`) sem nomear um listado: segue o
 *    tipo do modelo;
 *  - o resto pergunta (o contrato nunca sai de uma resposta; na dúvida, pergunta), com os listados como candidatos.
 */
export function decidirRespostaAoEnvio(p: {
  texto: string | undefined;
  tipoDoModelo: TipoDeEnvio;
  listados: readonly ArquivoEnviavel[];
  rotulosDeNegocio?: readonly string[];
  /** O `documento_ref` do modelo, só para registrar se o motor o corrigiu. */
  refDoModelo?: unknown;
}): DecisaoDeEnvio {
  const refDoModelo = p.tipoDoModelo === "anexo" ? p.refDoModelo ?? null : null;
  const comoAnexo = decidirEnvio({ texto: p.texto, tipo: "anexo", refDoModelo, arquivos: p.listados, rotulosDeNegocio: p.rotulosDeNegocio, relatorioDaPasta: false });
  if (comoAnexo.acao === "enviar" && comoAnexo.tipo === "anexo") return comoAnexo;
  // Rodada 5 (2) + fix round 1 (I1): "o relatório das certidões" (sem UM listado só) é o relatório da pasta SÓ quando o
  // modelo escolheu certidoes_relatorio e nada mais no texto identifica. Do tipo anexo, nunca.
  // Fix round 2: com tipo de certidões, o texto escolhe entre relatório, ZIP e link pela mesma régua do pedido novo.
  const n = normalizar(p.texto ?? "");
  const ehCertidoes = p.tipoDoModelo !== "anexo" && p.tipoDoModelo !== "contrato";
  if (ehCertidoes && (PEDE_A_PASTA.test(n) || tiposDeCertidoesNoTexto(n).length > 0)) {
    const d = decidirEnvio({ texto: p.texto, tipo: p.tipoDoModelo, refDoModelo: null, arquivos: p.listados, rotulosDeNegocio: p.rotulosDeNegocio });
    if (d.acao === "enviar" && d.tipo !== "anexo" && d.tipo !== "contrato") return d;
    if (d.acao === "perguntar" && d.candidatos.length > 0) return d;
  }
  if (comoAnexo.acao === "perguntar" && comoAnexo.candidatos.length > 0) return comoAnexo;
  return { acao: "perguntar", pergunta: "nenhum", candidatos: [...p.listados] };
}

export function decidirEnvio(entrada: {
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
  /** O negócio que a pessoa citou (nome, código ou número): arquivo de outro negócio só concorre se o NOME dele traz o citado. */
  negocioCitado?: string | null;
  /** Round 6: `false` impede o tipo anexo de virar o relatório da pasta (turno que responde a uma pergunta). */
  relatorioDaPasta?: boolean;
}): DecisaoDeEnvio {
  const texto = comoPedidoDeEnvio(entrada.texto ?? "");
  entrada = { ...entrada, texto };
  if (!entrada.negocioCitado) return decidirEntreOsArquivos(entrada);
  // Citado o negócio, só os arquivos DELE concorrem: "o contrato de locação da Paula" com a pasta do Bruno aberta mandava
  // o arquivo do Bruno. Só quando a pasta da Paula não tem o pedido vale "CND Paula.pdf", guardada na do Bruno: o NOME do
  // arquivo tem de trazer o citado.
  const doCitado = decidirEntreOsArquivos({ ...entrada, arquivos: entrada.arquivos.filter((a) => a.pai === entrada.negocioCitado) });
  const naoTem = doCitado.acao === "sem_lista" || (doCitado.acao === "perguntar" && doCitado.pergunta === "nenhum");
  if (!naoTem) return doCitado;
  const doRotulo = new Set((entrada.rotulosDeNegocio ?? []).flatMap(palavras));
  const citadas = palavras(texto).filter((w) => doRotulo.has(w));
  const peloNome = entrada.arquivos.filter((a) => a.pai !== entrada.negocioCitado && citadas.length > 0 && citadas.every((w) => palavrasDoNome(a).has(w)));
  if (peloNome.length === 0) return doCitado;
  const deFora = decidirEntreOsArquivos({ ...entrada, arquivos: peloNome });
  return (deFora.acao === "enviar" && deFora.tipo === "anexo") || (deFora.acao === "perguntar" && deFora.pergunta === "varios") ? deFora : doCitado;
}

function decidirEntreOsArquivos(p: Parameters<typeof decidirEnvio>[0]): DecisaoDeEnvio {
  const texto = p.texto ?? "";
  const umPorVez = (candidatos: readonly ArquivoEnviavel[]): DecisaoDeEnvio => ({ acao: "perguntar", pergunta: "um_por_vez", candidatos: [...candidatos] });
  const doModelo = typeof p.refDoModelo === "string" ? p.refDoModelo.trim().toLowerCase() : null;

  // "item N" / "negócio N" escrito pela pessoa: só os arquivos daquele negócio concorrem.
  const citado = numeroDoNegocioNoTexto(texto);
  const paiCitado = citado !== null && p.negocioDoTexto ? p.negocioDoTexto(citado) : null;
  const daPessoa = paiCitado ? p.arquivos.filter((a) => a.pai === paiCitado) : [];
  const concorrentes = daPessoa.length > 0 ? daPessoa : p.arquivos;

  // Rodada 5 (a): o NOME COMPLETO de um anexo no texto vence tudo, inclusive o tipo de certidões do modelo. O contrato
  // segue a régua dele (um anexo chamado "Contrato ..." nunca desvia o pedido do contrato do negócio).
  if (p.tipo !== "contrato") {
    const exato = nomeExatoNoTexto(texto, concorrentes, p.rotulosDeNegocio ?? []);
    if (exato?.tipo === "um") return { acao: "enviar", tipo: "anexo", ref: exato.arquivo.ref, corrigiuOModelo: doModelo !== exato.arquivo.ref };
    if (exato?.tipo === "varios") return { acao: "perguntar", pergunta: "varios", candidatos: exato.arquivos };
    if (exato?.tipo === "um_por_vez") return umPorVez(exato.arquivos);
  }

  if (pedeVariosOuExclui(texto)) {
    // O contrato e outro documento, sem negação nem "tudo": pergunta qual dos dois (não é "um por vez" da pasta).
    const n = normalizar(texto);
    if (!NEGACAO.test(n) && !TUDO.test(n) && pedeOContratoDoNegocio(texto)) return { acao: "perguntar", pergunta: "contrato_ou_anexo", candidatos: [] };
    return umPorVez(p.tipo === "anexo" ? p.arquivos : []);
  }
  // Fix 2 do aceite (F3): "o pdf do contrato" pede o CONTRATO; o modelo que o chamou de anexo é corrigido aqui.
  if (p.tipo === "anexo" && pedeSoOContrato(texto)) return { acao: "enviar", tipo: "contrato", corrigiuOModelo: true };
  if (p.tipo === "contrato") {
    // Só o contrato: "já recebi o contrato, manda a matrícula" nomeia um anexo e não manda o contrato.
    const nomeiaAnexo = SUBSTANTIVOS_DE_ANEXO.some((r) => r.test(normalizar(texto)));
    if (!pedeOContratoDoNegocio(texto) || nomeiaAnexo) return { acao: "perguntar", pergunta: "contrato_nao_pedido", candidatos: [] };
    // Fix 2, rodada 2 (caso 7 do aceite): "o aditivo do contrato" com `tipo: "contrato"` do modelo mandava o contrato
    // PRINCIPAL. O contrato qualificado como OUTRO arquivo segue a régua do anexo (a mesma do `tipo: "anexo"`): o arquivo de
    // nome casado sai, senão pergunta qual, senão lista a pasta (`sem_lista`). Só sobra o contrato quando nada do que
    // qualifica nomeia arquivo ("o contrato do Joao Silva": o nome é do negócio).
    if (qualificaOContratoComoOutroArquivo(texto)) return decidirEnvio({ ...p, tipo: "anexo", relatorioDaPasta: false });
    return { acao: "enviar", tipo: "contrato", corrigiuOModelo: false };
  }
  if (p.tipo !== "anexo") {
    const nt = normalizar(texto);
    // Rodada 5 (2): "o relatório ANEXADO": os anexos concorrem (e nunca o relatório da pasta).
    if (FALA_DE_ANEXO.test(nt) && /\brelatorios?\b/.test(nt)) {
      const comoAnexo = decidirEnvio({ ...p, tipo: "anexo", relatorioDaPasta: false });
      return comoAnexo.acao === "enviar" && comoAnexo.tipo !== "anexo"
        ? { acao: "perguntar", pergunta: "nenhum", candidatos: [...p.arquivos] }
        : comoAnexo;
    }
    if (!PEDE_CERTIDOES.test(nt)) return { acao: "perguntar", pergunta: "certidoes_nao_pedidas", candidatos: [] };
    // Fix round 2: entre relatório, ZIP e link, o TEXTO escolhe (como escolhe o negócio e o arquivo). Dois tipos no
    // texto: pergunta qual primeiro. Nenhum: só o ZIP (a pasta, o padrão) segue; relatório/link perguntam qual.
    const tipos = tiposDeCertidoesNoTexto(nt);
    if (tipos.length > 1) return umPorVez([]);
    const tipo: TipoDeEnvio | null = tipos[0] ?? (p.tipo === "certidoes_zip" ? "certidoes_zip" : null);
    if (!tipo) return { acao: "perguntar", pergunta: "qual_certidao", candidatos: [] };
    // Fix round 1 (I1) + round 2: sobrou palavra que identifica outra coisa ("o relatório de vistoria da pasta", "o zip
    // das certidões atualizado"): pergunta (entre os anexos que o texto aponta, ou a pasta toda). A palavra do NEGÓCIO
    // não sobra: ela escolhe o negócio.
    const sobra = tipo === "certidoes_relatorio"
      ? !pedeORelatorioDaPasta(texto, p.rotulosDeNegocio ?? [])
      : QUALIFICADOR.test(nt) || !palavrasDoPedido(texto, p.rotulosDeNegocio).every((w) => DAS_CERTIDOES.has(w));
    if (sobra) {
      const comoAnexo = decidirEnvio({ ...p, tipo: "anexo", relatorioDaPasta: false });
      return comoAnexo.acao === "perguntar" && comoAnexo.candidatos.length > 0
        ? comoAnexo
        : { acao: "perguntar", pergunta: "nenhum", candidatos: [...p.arquivos] };
    }
    return { acao: "enviar", tipo, corrigiuOModelo: tipo !== p.tipo };
  }

  // Round 6 fix (P1.2 em staging): com tipo anexo, o texto que pede o relatório DA PASTA ("me manda o relatório que
  // fica na pasta de certidões") é o relatório da pasta: relatório + certidões/pasta/CND, sem palavra que identifique
  // outra coisa, sem "anexo", e sem o nome exato de um anexo (esse já saiu acima). No turno que RESPONDE a uma
  // pergunta (`relatorioDaPasta: false`) a pessoa escolhe entre os listados, e nada muda.
  if (p.relatorioDaPasta !== false && pedeORelatorioDaPasta(texto, p.rotulosDeNegocio ?? [])) {
    return { acao: "enviar", tipo: "certidoes_relatorio", corrigiuOModelo: true };
  }
  const doArquivo = palavrasDoPedido(texto, p.rotulosDeNegocio);
  // "manda o contrato" com tipo anexo (rodada 4, D): o contrato do negócio, nunca um anexo qualquer.
  // Fix 2, rodada 2: "a versão do contrato" (todas as palavras são vazias) é outro arquivo, não a referência nua.
  if (doArquivo.length === 0 && pedeOContratoDoNegocio(texto) && !OUTRO_ARQUIVO_DO_CONTRATO.test(normalizar(texto))) {
    return { acao: "enviar", tipo: "contrato", corrigiuOModelo: true };
  }
  // "O contrato de locação": "contrato" não aponta arquivo e "locação" sozinha mandaria o "Laudo de locação". Só concorre
  // arquivo que é o contrato no NOME ("Contrato de Locação versão final", "Locacao assinado"); sem nenhum, é o do negócio.
  const peloTipo = pedeOContratoPeloTipo(texto, p.rotulosDeNegocio);
  const donoCitado = p.negocioCitado ?? paiCitado;
  const daVez = peloTipo
    ? (donoCitado ? p.arquivos.filter((a) => a.pai === donoCitado) : concorrentes)
        .filter((a) => {
          const nome = normalizar(a.nome).replace(/\bversao\b/g, " ");
          return (/\bcontrato\b/.test(nome) || soOTipoDoContrato(a, nome)) && !OUTRO_ARQUIVO_DO_CONTRATO.test(nome) && !SUBSTANTIVOS_DE_ANEXO.some((r) => r.test(nome));
        })
    : concorrentes;
  const oContrato: DecisaoDeEnvio = { acao: "enviar", tipo: "contrato", corrigiuOModelo: true, peloTipo: true };
  if (peloTipo && daVez.length === 0) return oContrato;
  if (p.arquivos.length === 0) return { acao: "sem_lista" };
  // Só o negócio ("o da Paula") ou nada que identifique ("o 2º"): pergunta pelo nome.
  if (doArquivo.length === 0) return { acao: "perguntar", pergunta: "sem_nome", candidatos: [...p.arquivos] };

  // TODA palavra que identifica, inclusive a do negócio ("a matrícula do Bruno"), tem de estar no arquivo.
  const doNegocio = new Set((p.rotulosDeNegocio ?? []).flatMap(palavras));
  const doNegocioNoTexto = [...new Set(palavras(texto).filter((w) => doNegocio.has(w)))];
  const pedido = [...new Set([...doArquivo, ...doNegocioNoTexto])];

  const cobertura = daVez.map((arquivo) => {
    const tem = palavrasDoArquivo(arquivo);
    return { arquivo, cobre: pedido.filter((w) => tem.has(w)) };
  });
  let candidatos = cobertura.filter((c) => c.cobre.length === pedido.length).map((c) => c.arquivo);
  // Rodada 5 (c): a palavra do negócio ("Marcos" de "Paula Reis / Marcos Lima") casa TODO arquivo daquele negócio pelo
  // rótulo; ela só estreita entre negócios. Dentro do empate, ficam os arquivos que a têm no próprio NOME, se houver.
  if (candidatos.length > 1 && doNegocioNoTexto.length > 0) {
    const noNome = (a: ArquivoEnviavel) => {
      const nome = palavrasDoNome(a);
      return doNegocioNoTexto.filter((w) => nome.has(w)).length;
    };
    const maximo = Math.max(...candidatos.map(noNome));
    if (maximo > 0) candidatos = candidatos.filter((c) => noNome(c) === maximo);
  }
  if (candidatos.length === 1) {
    const escolhido = candidatos[0]!;
    return { acao: "enviar", tipo: "anexo", ref: escolhido.ref, corrigiuOModelo: doModelo !== escolhido.ref };
  }
  // Fix round 1 (I1): com tipo anexo, "o relatório das certidões" NUNCA vira o relatório da pasta aqui (só o tipo
  // certidoes_relatorio escolhido pelo modelo o manda): os homônimos perguntam, como na base.
  if (candidatos.length === 0) {
    if (peloTipo) {
      // Pediu o de venda e a pasta só tem o de locação: não se sabe qual é o do negócio, pergunta.
      const pedida = familiaDoContrato(texto);
      const deOutroTipo = daVez.filter((a) => { const f = familiaDoContrato(a.nome); return f !== null && f !== pedida; });
      return deOutroTipo.length > 0 ? { acao: "perguntar", pergunta: "nenhum", candidatos: deOutroTipo } : oContrato;
    }
    // Cada palavra está em ALGUM arquivo, mas nenhum tem todas: são dois pedidos ("a vistoria e o vendedor").
    const parciais = cobertura.filter((c) => c.cobre.length > 0);
    const cobertas = new Set(parciais.flatMap((c) => c.cobre));
    if (parciais.length >= 2 && pedido.every((w) => cobertas.has(w))) return umPorVez(parciais.map((c) => c.arquivo));
    return { acao: "perguntar", pergunta: "nenhum", candidatos: [...p.arquivos] };
  }
  return { acao: "perguntar", pergunta: "varios", candidatos };
}
