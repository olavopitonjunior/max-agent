import { nomeDoAgente } from "@/lib/deploy-profile";
import type { Capability } from "./policy";
import { normalizar } from "./tools";
import { envioLigado } from "./credito";
import { captacaoEnvioLigado, captacaoLigada } from "./captacao-flags";

/**
 * O que o Max faz — dito pelo SISTEMA, a partir da política deste turn, e não
 * pelo modelo (decisão do Olavo, 09/10/2026).
 *
 * Prod 09/10: "O que vc pode fazer agora?" → o nano respondeu "coleta de dados
 * pendentes e emissão das etapas de certidões e cobrança de comissão" — duas
 * coisas que o Max não faz, tiradas do texto-base do prompt. Capacidade
 * prometida é capacidade cobrada: a lista sai do que a política concede.
 */

/**
 * Ancorado na frase inteira e com o "você" explícito (review 09/10): "o que
 * pode atrasar a assinatura?" e "o que fazer agora?" são perguntas do
 * processo, não sobre o Max.
 */
const PEDE_CAPACIDADES = new RegExp(
  String.raw`^(?:e\s+)?(?:(?:o\s*que|oq|q)\s+(?:mais\s+)?(?:que\s+)?(?:vc|voce|tu|o max)\s+(?:pode|sabe|consegue|faz)(?:\s+fazer)?(?:\s+(?:agora|por mim|aqui|pra mim|por aqui))?` +
    String.raw`|como\s+(?:vc|voce)\s+(?:pode\s+)?(?:me\s+)?ajudar|quais\s+(?:sao\s+)?(?:as\s+)?suas\s+funcoes)\s*[?.!]*$`
);

/** "O que você pode fazer?", "o que vc faz?", "como você pode me ajudar?". */
export function pedeCapacidades(texto: string): boolean {
  const t = normalizar(texto).replace(/^max\b[\s,:-]*/, "");
  return PEDE_CAPACIDADES.test(t.trim());
}

/**
 * Tipos de assinatura e resumo do processo — UMA fonte para Max e Newton.
 *
 * Template, sem modelo: no perfil Newton "quais os tipos de assinatura?" caía
 * em "Isso foge do que eu faço por aqui" (o modelo julgava fora do escopo).
 * Processo e assinatura SÃO escopo de qualquer perfil. Quais tipos ficam
 * liberados é da imobiliária (o CM devolve `metodos` no envio), por isso o
 * texto diz isso e não promete nenhum.
 */
export const TIPOS_DE_ASSINATURA = [
  { rotulo: "E-mail (ClickSign)", descricao: "o assinante recebe o link por e-mail." },
  { rotulo: "WhatsApp (ClickSign)", descricao: "o assinante recebe o link por WhatsApp, se o plano da imobiliária permitir." },
] as const;

/**
 * O Aceite NÃO é tipo de assinatura do contrato principal (docs do CM:
 * contratos-diversos.md e clicksign-v3.md, Caminho D): vale para propostas e
 * documentos diversos; na captação, vai no mesmo envio da ClickSign.
 */
export const TEXTO_ACEITE = "O Aceite por WhatsApp vale para propostas e documentos diversos, não para o contrato.";

export const TEXTO_TIPOS_DE_ASSINATURA =
  "O contrato é assinado pela ClickSign, de um destes jeitos:\n" +
  TIPOS_DE_ASSINATURA.map((t, i) => `${i + 1}. ${t.rotulo}: ${t.descricao}`).join("\n") +
  `\n${TEXTO_ACEITE} Na captação, o aceite vai no mesmo envio da ClickSign.` +
  "\nNo envio eu mostro as opções liberadas para a sua imobiliária.";

export function textoDoProcesso(): string {
  return (
    "O caminho é proposta, contrato e assinatura:\n" +
    "1. Proposta: colho os dados, gero o rascunho e envio para assinatura.\n" +
    "2. Contrato: com a proposta fechada, vira negócio; o contrato é feito e aprovado na tela do negócio.\n" +
    "3. Assinatura: o contrato aprovado vai para assinatura pela tela do negócio.\n" +
    `Tipos de assinatura do contrato: ${TIPOS_DE_ASSINATURA.map((t) => t.rotulo).join(", ")}. ${TEXTO_ACEITE}`
  );
}

/**
 * Ancorado na frase inteira (curta), como `pedeCapacidades`: "como funciona o
 * prompt do sistema?" e "quem falta assinar a proposta da Ana?" não são este
 * pedido. Devolve qual texto responder.
 */
const PEDE_TIPOS = new RegExp(
  String.raw`^(?:e\s+)?(?:(?:o\s*)?max[\s,:-]*)?(?:(?:quais|que|qual)\s+(?:sao\s+)?(?:os\s+|as\s+)?(?:tipos?|formas?|modos?|metodos?|opcoes)\s+de\s+assinatura(?:\s+(?:existem|tem|ha|temos|posso usar|voce (?:faz|tem)))?)\s*[?.!]*$`
);
const PEDE_PROCESSO = new RegExp(
  String.raw`^(?:e\s+)?(?:(?:o\s*)?max[\s,:-]*)?como\s+(?:funciona|e|eh)\s+(?:a\s+assinatura(?:\s+d[aeo]s?\s+(?:proposta|contrato)s?)?|o\s+processo(?:\s+de\s+(?:assinatura|proposta|contrato))?)\s*[?.!]*$`
);

export function pedeProcessoDeAssinatura(texto: string): "tipos" | "processo" | null {
  const t = normalizar(texto).replace(/[?!]+$/g, "").trim();
  if (PEDE_TIPOS.test(t)) return "tipos";
  if (PEDE_PROCESSO.test(t)) return "processo";
  return null;
}

export function textoDeCapacidades(policy: readonly Capability[], podeEscrever: boolean, credito = false, captacao = false, autorizacao = false): string {
  const tem = (c: Capability) => policy.includes(c);
  const linhas: string[] = [];
  const proposta: string[] = [];
  if (podeEscrever && tem("proposal.create")) proposta.push("criar e ajustar");
  if (podeEscrever && tem("proposal.send")) proposta.push("enviar para assinatura");
  if (tem("proposal.list")) proposta.push("achar pelo nome do cliente ou código e ver o status");
  if (podeEscrever && tem("proposal.create")) proposta.push("duplicar");
  if (podeEscrever && tem("proposal.delete")) proposta.push("excluir");
  // Lembrar e cancelar a assinatura usam a capability do envio (o servidor ainda confere o papel).
  if (podeEscrever && tem("proposal.send") && tem("proposal.list")) proposta.push("lembrar quem falta assinar", "cancelar proposta enviada");
  if (proposta.length) linhas.push(`- Propostas: ${proposta.join(", ")}.`);
  if (podeEscrever && tem("proposal.create")) linhas.push("- Converter proposta assinada em negócio, com o link do formulário.");
  const negocio: string[] = [];
  if (podeEscrever && tem("form.create")) negocio.push("criar o formulário");
  if (tem("deal.list") || tem("deal.pending")) negocio.push("consultar negócios e pendências");
  if (negocio.length) linhas.push(`- Negócios: ${negocio.join(", ")}.`);
  // Preferências de aviso (M3): só usuário da plataforma (`podeEscrever`) e com `prefs.self` na política.
  if (podeEscrever && tem("prefs.self")) linhas.push("- Avisos: ver e mudar o seu relatório da manhã e o lembrete antes do vencimento.");
  // Crédito só com a flag `MAX_CREDITO` E a política da org.
  if (credito && podeEscrever && tem("credit.request")) {
    // M3: com `MAX_CREDITO_ENVIO`, o envio também é pelo Max (sempre com a confirmação).
    const envio = envioLigado();
    linhas.push(`- Análise de crédito (Upestate): preencher a ficha do pretendente${envio ? ", enviar com a sua confirmação" : ""} e ver o status.`);
  }
  // Captação só com a flag `MAX_CAPTACAO` E a política da org (capability nasce desligada).
  if (captacao) {
    if (podeEscrever && tem("captacao.create")) {
      const envio = captacaoEnvioLigado() && tem("captacao.send");
      linhas.push(`- Captação (contrato de captação): criar o rascunho, completar, conferir o que falta${envio ? ", enviar para assinatura com a sua confirmação" : ""} e ver o status.`);
    } else if (tem("captacao.list")) {
      linhas.push("- Captação: consultar e ver o status.");
    }
  }
  // Fila de autorização (v2/PR7): só pra quem decide (gerente/admin), e só com a flag ligada.
  if (autorizacao && tem("captacao.autorizacao.decidir")) {
    linhas.push("- Autorização de captação: listar pedidos pendentes, aprovar e negar.");
  }
  if (!linhas.length) return "Por aqui eu tiro dúvidas sobre o processo da imobiliária. Para o resto, fale com a imobiliária.";
  linhas.push("Contrato e cobrança são pela tela do negócio no sistema.");
  return `Pelo WhatsApp eu consigo:\n${linhas.join("\n")}`;
}

/**
 * Pergunta de LEITURA de algo que o Max faz mas que a política deste usuário não
 * concede. Smoke 26/10: "Quais minhas atividades para hoje?" sem `activity.list`
 * caía no modelo, sem tool, e saía "Isso foge do que eu faço por aqui" — falso:
 * o Max faz, só não está liberado para esta pessoa. Determinístico, como a recusa
 * de contrato/cobrança. Só vale com as consultas ligadas na org (sem elas a
 * capability nem é oferecida, e o motivo da recusa seria outro) e com a política
 * disponível (política indisponível não é "não liberado").
 */
const LEITURAS: { area: "atividades"; capability: Capability; assunto: RegExp }[] = [
  { area: "atividades", capability: "activity.list", assunto: /\b(?:atividades?|tarefas?|agenda)\b/ },
];
const PEDIDO_DE_LEITURA =
  /\b(?:quais|qual|minhas?|meus?|mostr\w*|list\w*|ver|veja|tenho|tem|pendentes?|atrasad\w*|de hoje|para hoje|pra hoje|da semana)\b/;
const ESCRITA_OU_AJUDA = /^(?:como|por que|porque|o que e|o que sao|quando|onde)\b|\b(?:cri\w+|registr\w+|agend\w+|conclu\w+|coment\w+|recus\w+|apag\w+|exclu\w+|cadastr\w+)\b/;

export function pedeLeituraNaoLiberada(
  texto: string,
  policy: readonly Capability[],
  opts: { consultasLigadas: boolean; politicaIndisponivel?: boolean }
): "atividades" | null {
  if (!opts.consultasLigadas || opts.politicaIndisponivel) return null;
  const t = normalizar(texto).replace(/^max\b[\s,:-]*/, "");
  if (ESCRITA_OU_AJUDA.test(t) || !PEDIDO_DE_LEITURA.test(t)) return null;
  return LEITURAS.find((l) => l.assunto.test(t) && !policy.includes(l.capability))?.area ?? null;
}

export const TEXTO_LEITURA_NAO_LIBERADA = "Isso não está liberado para você por aqui; peça a um administrador da imobiliária.";

/**
 * O verbo age DIRETO sobre o contrato ("manda o contrato", "gera o contrato do
 * João") — review 09/10: verbo solto casava "converte a proposta… pra gerar o
 * contrato" (conversão, que o Max faz), "faz uma proposta, contrato de 30
 * meses" e "o contrato já foi enviado?".
 */
const VERBO_NO_CONTRATO = String.raw`(?:ger[ae]r?|emit[ae]r?|emiti|edit[ae]r?|alter[ae]r?|corrij[ae]|corrig(?:e|ir)|aprov[ae]r?|envi[ae]r?|mand[ae]r?|dispar[ae]r?|faz(?:er)?|fa[cç]a|cri[ae]r?|assin[ae]r?|mud[ae]r?|troc[ae]r?|ajust[ae]r?|revis[ae]r?)`;
/**
 * Também a PARTE do contrato ("edita a cláusula do contrato", "muda o prazo do
 * contrato da X") e a minuta — teste 09/10: caía no modelo, que recusava mas
 * perguntava "venda ou locação?" à toa.
 */
const ACAO_NO_CONTRATO_BASE = new RegExp(
  String.raw`\b${VERBO_NO_CONTRATO}\s+(?:o\s+|um\s+|esse\s+|este\s+|meu\s+)?contrato\b` +
  String.raw`|\b${VERBO_NO_CONTRATO}\s+(?:a\s+|as\s+|o\s+|os\s+|essa\s+|esta\s+)?(?:clausulas?|texto|prazo|redacao|vigencia|reajuste|multa|valor|data|paragrafo|item)\s+(?:do|no|desse|deste|da)\s+contrato\b` +
  String.raw`|\b${VERBO_NO_CONTRATO}\s+(?:a\s+|essa\s+|esta\s+)?minuta\b` +
  String.raw`|\bcontrato\s+(?:pra|para)\s+(?:assinatura|assinar)\b`
);
/**
 * "Faz o contrato de captação da Rua X" é do fluxo de captação (P9), não do "contrato eu
 * não gero". A exceção vale só com `MAX_CAPTACAO` ligada: sem ela, o Max segue dizendo que
 * contrato é pela tela (comportamento de antes do P9, capability fail-closed).
 */
const VERBO_DA_CAPTACAO = String.raw`(?:fa[cz]\w*|fa[cç]a|cri[ae]r?|ger[ae]r?|abr\w+|mont\w+|prepar\w+|elabor\w+|envi\w+|mand\w+|inici\w+|comec\w+)`;
const CONTRATO_DE_CAPTACAO = new RegExp(
  String.raw`\b${VERBO_DA_CAPTACAO}\s+(?:o\s+|um\s+|uma\s+|esse\s+|este\s+|meu\s+|a\s+)?(?:contrato|minuta)\s+de\s+captacao\b`
);
const ACAO_NO_CONTRATO = {
  test: (t: string) => ACAO_NO_CONTRATO_BASE.test(t) && !(captacaoLigada() && CONTRATO_DE_CAPTACAO.test(t)),
};
const COBRANCA = /\bcobrancas?\b|\b(?:ger[ae]r?|emit[ae]r?|mand[ae]r?|envi[ae]r?|cri[ae]r?)\s+(?:o\s+|um\s+|a\s+|uma\s+)?(?:boleto|cobranca)\b/;
const PERGUNTA = /^(como|quando|onde|por que|porque|o que|qual|quais|quanto)\b/;
const NEGACAO = /\b(nao|nunca|jamais)\b/;

/**
 * Smoke em prod 18/11: "Exclui a captação CAP-2026-0013" caía no modelo livre,
 * que encenou o card e respondeu "excluída" sem verbo nenhum. Não existe
 * exclusão de captação pelo agente: resposta fixa. O verbo age DIRETO sobre a
 * captação ("exclui o proprietário da captação" é outra coisa).
 */
const EXCLUSAO_DE_CAPTACAO =
  /\b(?:exclu\w*|apag\w*|delet\w*|remov\w*|cancel\w*|descart\w*|tir[ae]r?|arquiv\w*)\s+(?:a\s+|essa\s+|esta\s+|minha\s+|aquela\s+)?(?:captacao\b|cap-\d)/;

export type ForaDoMax = "contrato" | "cobranca" | "captacao_exclusao";

/**
 * Pedido de fazer algo com o CONTRATO (gerar, editar, enviar, aprovar) ou de
 * cobrança. O Max não faz nenhum dos dois (decisão do Olavo, 09/10): responde
 * com o caminho, nunca deixa o modelo improvisar. Pergunta (inclusive com "?"
 * no fim) e negação seguem para o atendimento normal. Quem chama avalia antes
 * continuidade e gestão: "converte… pra gerar o contrato" é conversão.
 */
export function pedeAcaoForaDoMax(texto: string, opcoes?: { envioDeDocumento?: boolean }): ForaDoMax | null {
  const t = normalizar(texto).replace(/^max\b[\s,:-]*/, "");
  if (PERGUNTA.test(t) || /\?\s*$/.test(texto) || NEGACAO.test(t)) return null;
  if (EXCLUSAO_DE_CAPTACAO.test(t)) return "captacao_exclusao";
  if (COBRANCA.test(t)) return "cobranca";
  if (ACAO_NO_CONTRATO.test(t)) {
    // Exceção estreita (PR3 do envio de documentos): com `document.send` na política efetiva, "me manda o contrato
    // do negócio 1" pede o ARQUIVO do contrato, que o Max envia só para quem pediu. Gerar, editar, mandar para
    // assinatura e mandar a terceiro seguem recusados. Capacidade desligada: nada muda.
    if (opcoes?.envioDeDocumento && pedeSoOArquivoDoContrato(t)) return null;
    return "contrato";
  }
  return null;
}

/** Verbo de envio sobre o contrato, com os rodeios de "para mim" ("manda pra mim o PDF do contrato"). */
const ENVIO_DO_ARQUIVO_DO_CONTRATO = new RegExp(
  String.raw`\b(?:mand(?:a|e|ar)|envi(?:a|e|ar)|pass(?:a|e|ar)|baix(?:a|e|ar))\s+(?:(?:pra|para)\s+mim\s+|me\s+)?` +
  String.raw`(?:(?:o|um|esse|este|meu|a\s+ultima\s+versao\s+do)\s+)?(?:(?:pdf|arquivo|documento)\s+(?:do|desse|deste)\s+)?contrato\b`,
  "g"
);
/** Qualquer sinal de assinatura: "para assinar", "pra assinatura", "o cliente assina". ("assinado" é o arquivo e passa.) */
const SINAL_DE_ASSINATURA = /\bassinatura\b|\bassinar\b|\bassina\b|\bassine\b|\bassinem\b|\bassinando\b/;
/** Destinatário que não é quem pede: "pro cliente", "para o comprador", "para o João", e-mail, telefone, canal. */
const DESTINATARIO_DE_TERCEIRO =
  /\b(?:pro|pra|pros|pras|para|ao|aos)\s+(?!(?:mim|min|eu|me|aqui)\b)\w|@|\d{8,}|\b(?:e-?mail|whatsapp|zap|telefone|celular)\b/;

/**
 * Verbo de gerar/editar/aprovar/assinar/cancelar EM QUALQUER POSIÇÃO ("gera e manda o contrato", "altera o prazo e
 * manda o contrato", "manda o contrato e aprova"): o `ACAO_NO_CONTRATO_BASE` só vê verbo colado em "contrato", e
 * depois de tirada a frase de envio nada sobra para ele. Radical com limite de palavra; na dúvida, recusa
 * (falso negativo é aceito, falso positivo no pedido simples de envio não). Os particípios "assinado/aprovado"
 * descrevem o ARQUIVO ("manda o contrato assinado") e passam.
 */
const VERBO_DE_ACAO_EM_QUALQUER_POSICAO = new RegExp(
  String.raw`\b(?:ger(?:a|e|ar|am|em|ei|o|ou|ad[oa]s?)|emit\w*|edit\w*|alter\w*|corrig\w*|aprov(?!ad[oa]s?\b)\w*|desaprov\w*|` +
  String.raw`(?:re)?faz\w*|fez|(?:re)?fac(?:a|o|am)|feit[oa]s?|cri(?:a|e|ar|am|em|ei|o|ou|ad[oa]s?)|mud\w*|troc\w*|ajust\w*|revis\w*|` +
  String.raw`assin(?!ad[oa]s?\b)\w*|preench\w*|atualiz\w*|renov\w*|cancel\w*|exclu\w*|apag\w*|delet\w*|reabr\w*|` +
  String.raw`modific\w*|inclu\w*|adicion\w*|prepar\w*|escrev\w*|escrit[oa]s?|redig\w*|elabor\w*|substitu\w*|remov\w*)\b`
);

/**
 * Só o ARQUIVO do contrato, para quem pediu: verbo de envio + contrato, e NADA mais que seja ação no contrato
 * (nenhum verbo de gerar/editar/aprovar/assinar em qualquer posição do texto; retiradas as frases de envio, o resto
 * não pode ainda casar com a ação colada em "contrato"), sem sinal de assinatura e sem destinatário de terceiro.
 * Na dúvida, é recusa (o texto antigo).
 */
function pedeSoOArquivoDoContrato(t: string): boolean {
  if (!new RegExp(ENVIO_DO_ARQUIVO_DO_CONTRATO.source).test(t)) return false;
  if (SINAL_DE_ASSINATURA.test(t) || DESTINATARIO_DE_TERCEIRO.test(t)) return false;
  if (VERBO_DE_ACAO_EM_QUALQUER_POSICAO.test(t)) return false;
  return !ACAO_NO_CONTRATO_BASE.test(t.replace(ENVIO_DO_ARQUIVO_DO_CONTRATO, " "));
}

/** `linkDoNegocio`: o negócio de que a conversa acabou de tratar, quando há. */
export function textoForaDoMax(tipo: ForaDoMax, linkDoNegocio?: string | null): string {
  if (tipo === "captacao_exclusao") {
    return `Por aqui eu não excluo nem cancelo captação. Se você tiver permissão, faça isso pela tela da captação, no sistema.`;
  }
  const tela = linkDoNegocio ? `pela tela do negócio: ${linkDoNegocio}` : "pela tela do negócio, no sistema.";
  if (tipo === "cobranca") return `Cobrança não é feita pelo ${nomeDoAgente()}. Se você tiver permissão, faça ${tela}`;
  return `Contrato eu não gero, não edito nem envio para assinatura. Se você tiver permissão, faça ${tela}\n` +
    "Quando o contrato for assinado por todos, eu te aviso por aqui (se o aviso estiver ligado na sua imobiliária).";
}

/**
 * Pergunta pelo ANDAMENTO do contrato ("o contrato da Letícia já foi
 * enviado?", "quem falta assinar o contrato?"). O Max não lê o contrato por
 * aqui — eval de 09/10: o modelo respondia "ainda não enviei nada; me diga
 * 'enviar proposta para assinatura'", confundindo com o envio da proposta.
 * Pergunta de PROCESSO ("como funciona o contrato?") segue para o atendimento.
 */
const STATUS_DO_CONTRATO =
  /\b(?:ja (?:foi|esta|ta|saiu|assinou|assinaram)|foi (?:enviad|assinad|gerad|aprovad|pra assinatura)\w*|status|situacao|andamento|como (?:esta|anda|ta|vai)|saiu|esta pronto|ta pronto|falta(?:m)? assinar|quem (?:falta|ja assinou)|assinaram|ja assinad\w*)/;

export function perguntaDoContrato(texto: string): boolean {
  const t = normalizar(texto).replace(/^max\b[\s,:-]*/, "");
  if (!/\bcontratos?\b/.test(t) || /\bpropostas?\b/.test(t)) return false;
  const pergunta = /\?\s*$/.test(texto) || PERGUNTA.test(t) || /^(?:e\s+)?(?:o\s+)?contrato\b/.test(t);
  return pergunta && STATUS_DO_CONTRATO.test(t);
}

export function textoDoAndamentoDoContrato(linkDoNegocio?: string | null): string {
  const tela = linkDoNegocio ? `na tela do negócio: ${linkDoNegocio}` : "na tela do negócio, no sistema.";
  return `O andamento do contrato (envio e assinaturas) eu ainda não consulto por aqui: veja ${tela}\n` +
    "Quando o contrato for assinado por todos, eu te aviso por aqui (se o aviso estiver ligado na sua imobiliária).";
}

/**
 * "Não exclui a proposta X", "ainda não envia", "não precisa duplicar": a
 * pessoa está dizendo o que NÃO fazer. Eval de 09/10: o modelo respondia "eu
 * não consigo excluir proposta" — falso, e alarmante. Resposta do sistema:
 * nada foi feito. Pergunta ("não exclui a proposta?") segue para o atendimento.
 */
const NEGA_ACAO = new RegExp(
  String.raw`^(?:(?:ok|tudo bem|calma|espera|pera|opa)[,!.\s]+)?(?:ainda\s+)?(?:nao|nunca)\s+` +
  String.raw`(?:(?:precisa(?:\s+mais)?|e\s+pra|eh\s+pra|quero\s+que\s+(?:voce\s+|vc\s+)?|vai|pode|deve|mais)\s+)?` +
  String.raw`(exclu|apag|delet|remov|duplic|clon|envi|mand|dispar|convert|transform|cancel|edit|mud|alter|troc|corrig|ger|cri)\w*`
);
const ACAO_NEGADA: Record<string, string> = {
  exclu: "excluir", apag: "excluir", delet: "excluir", remov: "excluir", duplic: "duplicar", clon: "duplicar",
  envi: "enviar", mand: "enviar", dispar: "enviar", convert: "converter", transform: "converter", cancel: "cancelar",
  edit: "alterar", mud: "alterar", alter: "alterar", troc: "alterar", corrig: "alterar", ger: "criar", cri: "criar",
};
const OBJETO_DO_MAX = /\b(propostas?|prop-\d|rascunho|negocio|formulario|contrato|ela|essa|esta|isso|ainda|agora|nada)\b/;

/** A ação que a pessoa disse para NÃO fazer ("excluir", "enviar"…), ou null. */
export function negaAcao(texto: string): string | null {
  if (/\?\s*$/.test(texto)) return null;
  const t = normalizar(texto).replace(/^max\b[\s,:-]*/, "").trim();
  const m = NEGA_ACAO.exec(t);
  if (!m) return null;
  if (!OBJETO_DO_MAX.test(t) && t.split(/\s+/).length > 4) return null;
  return ACAO_NEGADA[m[1]!] ?? null;
}

export function textoDaNegacao(acao: string, texto: string): string {
  const codigo = texto.match(/\bPROP-\d{4}-\d+\b/i)?.[0].toUpperCase();
  if (/\bcontrato\b/.test(normalizar(texto))) return "Certo, nada foi alterado. Contrato, de todo modo, é pela tela do negócio.";
  return `Certo, não vou ${acao} nada. ${codigo ? `A proposta ${codigo} continua como está.` : "Nada foi alterado."}`;
}
