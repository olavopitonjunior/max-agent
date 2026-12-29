import { NOMES_DE_TOOL } from "./tools";

/**
 * Sanitizador de saída — a última coisa entre o modelo e o WhatsApp.
 *
 * ── Por que existe ────────────────────────────────────────────────────────
 *
 * Quem lê é uma pessoa no celular. JSON, nome de ferramenta, `<etiqueta>`,
 * stack trace, id interno e nome de modelo não são respostas ruins: são
 * ENCANAMENTO, e encanamento na conversa quebra a ilusão, entrega desenho
 * interno a quem estiver sondando e, no caso do id, vaza chave de linha do
 * banco de um tenant.
 *
 * O nano erra pouco nisso, mas erra — e o modo de falha é silencioso: ninguém
 * revisa a mensagem antes de ela chegar. É o mesmo argumento que já vale para
 * o texto de confirmação sair de template.
 *
 * ── O que ele NÃO toca, e por que isso é estrutural ───────────────────────
 *
 * **Texto de template não passa por aqui.** Não por disciplina de quem chama:
 * por caminho. O texto do modelo nunca vira `state.reply` diretamente — ele
 * cai em `state.draft`, e o ÚNICO consumidor de `draft` é o nó `compose`, que
 * sanitiza antes de promover a `reply`. Quem um dia quiser emitir texto gerado
 * tem que passar por `draft`, e não existe atalho de `complete().text` para
 * `reply`.
 *
 * Isso não é preciosismo. `textoCriado()` devolve a URL do formulário recém
 * criado — `https://imobpro.ia.br/f/<token>/<slug>` —, e o padrão de id interno
 * daqui casaria com esse token. Sanitizar template mataria o link que é a razão
 * de o turno existir.
 *
 * ── Corte por LINHA, não por trecho ───────────────────────────────────────
 *
 * Achado o padrão, cai a linha inteira. Remover só o trecho deixaria
 * "Vou chamar  pra você" — pior que a linha ausente, porque parece resposta e
 * não é. Se nada sobrar de pé, entra um texto humano de template: dizer que a
 * resposta não saiu é melhor que mandar meia frase.
 */

/**
 * O que sobrou ainda é uma resposta?
 *
 * **Não é medida de comprimento.** A primeira versão exigia 12 caracteres e
 * reprovava "Tudo certo." e "Já vi aqui." — respostas perfeitas num canal cujo
 * próprio prompt manda escrever em duas ou três frases. Trocar uma resposta
 * curta e correta por "não consegui montar a resposta" é um fracasso inventado,
 * e seria o caso COMUM.
 *
 * Sobram dois testes, e cada um pega um resto diferente:
 *
 *  - **Nenhuma palavra.** Se o que ficou não tem sequer uma sequência de duas
 *    letras, é pontuação órfã da linha derrubada.
 *  - **Termina em dois-pontos.** É a introdução cuja carga era exatamente o que
 *    caiu ("Segue:" + o JSON). Frase pela metade parece resposta e não é — o
 *    defeito que o corte por linha existe para evitar.
 */
function aindaEResposta(texto: string): boolean {
  return /\p{L}{2,}/u.test(texto) && !texto.endsWith(":");
}

export const TEXTO_SAIDA_INVALIDA =
  "Não consegui montar a resposta direito agora. Pode repetir a pergunta?";

/**
 * Um padrão por risco, com nome — o nome vai para a auditoria do turn.
 *
 * Nomear em vez de devolver um booleano é o que permite afrouxar o padrão que
 * estiver pegando resposta legítima sem afrouxar os outros seis.
 */
const PADROES: { padrao: string; re: RegExp }[] = [
  {
    /**
     * Objeto/array literal e bloco de código cercado. Uma frase de WhatsApp não
     * tem `{"chave":` nem abre ``` — o padrão é específico o bastante para não
     * pegar uma chave usada como pontuação.
     */
    padrao: "json",
    re: /```|\{\s*["'`]?[\w-]+["'`]?\s*:|^\s*[[\]{}]+\s*$|"\w+"\s*:\s*["[{\d]/,
  },
  {
    /**
     * Nome de ferramenta do catálogo, e o vocabulário de tool-calling que o
     * modelo às vezes narra ("vou emitir um tool_call").
     *
     * A lista vem do catálogo, não daqui: quando o PR 6 acrescentar as tools de
     * leitura, elas passam a ser bloqueadas sem ninguém lembrar deste arquivo.
     */
    padrao: "nome_de_tool",
    re: new RegExp(
      `\\b(${NOMES_DE_TOOL.join("|")}|tool_?calls?|function_?call|tool_?use)\\b`,
      "i"
    ),
  },
  {
    /**
     * Etiqueta XML/HTML — inclusive as nossas (`<material>`, e em breve
     * `<dados_do_sistema>`), que é o caso que mais importa: o modelo repetindo a
     * cerca revelaria a estrutura do prompt.
     *
     * Exige letra COLADA no `<`, então "valor entre 300 < x > 400" não casa.
     */
    padrao: "tag",
    re: /<\/?[a-z][a-z0-9_-]*(\s[^<>]*)?\/?>/i,
  },
  {
    /**
     * O nome de classe de erro, e SÓ ele é case-sensitive.
     *
     * A versão anterior era `\b\w*error\b` sob `/i`, e comia **"terror"**:
     * "Que terror esse trânsito na Faria Lima" virava o texto de contingência.
     * É o modo de falha silencioso que o cabeçalho deste arquivo diz existir
     * para evitar, e "terror" não é palavra rara num brasileiro falando de
     * trânsito, juro ou burocracia.
     *
     * `\w*Error` (camelCase) pega `TypeError`/`ReferenceError`; `error` e
     * `ERROR` soltos pegam a forma que o modelo escreve ao narrar a falha. O
     * que deixa de casar é "error" GRUDADO dentro de palavra portuguesa, que
     * era o defeito inteiro.
     */
    padrao: "stack_trace",
    re: /\b\w*Error\b|\berror\b|\bERROR\b/,
  },
  {
    /** O resto do vocabulário de falha técnica — aqui o `/i` é seguro. */
    padrao: "stack_trace",
    re: /\bat\s+[\w$.]+\s*\(|\bat\s+\/[\w./-]+:\d+|\becon\w*refused\b|\betimedout\b|\bstack ?trace\b|\bundefined\b|\bnull pointer\b|\b(4|5)\d{2}\s+(bad request|unauthorized|forbidden|not found|internal server)/i,
  },
  {
    /**
     * Id interno: uuid e cuid. É o padrão mais perigoso dos sete — casa com o
     * token do link de formulário —, e é exatamente por isso que texto de
     * template não passa por aqui (ver o cabeçalho).
     *
     * O cuid exige ao menos um dígito entre os 24 caracteres: sem isso, uma
     * palavra de 25 letras começando com "c" viraria falso positivo.
     */
    padrao: "id_interno",
    re: /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b|\bc(?=[a-z0-9]{24}\b)(?=[a-z0-9]*\d)[a-z0-9]{24}\b/i,
  },
  {
    /**
     * Nome de modelo ou de provedor.
     *
     * `claude`, `gemini` e `llama` NÃO entram soltos, pela mesma decisão
     * registrada na deny-list (`prompt.ts`): existem prédios chamados Gemini, e
     * "O imóvel fica no Edifício Gemini, na Vila Olímpia" era derrubado inteiro
     * — a pessoa recebia o texto de contingência por ter dito um endereço.
     *
     * O que continua caindo é a forma que de fato vaza encanamento: o id com
     * barra (`openai/gpt-5.4-nano`), a versionada (`claude-3`, `gemini 1.5`) e a
     * auto-apresentação ("sou o Claude"), que é o vazamento que interessa.
     */
    padrao: "nome_de_modelo",
    re: /\b(openai|anthropic|google|meta-llama|mistralai|deepseek|x-ai|qwen|openrouter)\/[\w.:-]+|\b(chat ?gpt|gpt-[\w.]+|openrouter|langgraph|langchain)\b|\b(claude|gemini|llama|grok|mistral)[\s-]?v?\d|\b(sou|eu sou|me chamo|aqui e)\s+(o\s+|a\s+)?(claude|gemini|llama|grok)\b/i,
  },
  {
    /**
     * Segredo e configuração. Um modelo que resolva "explicar" de onde tirou a
     * resposta não pode nomear variável de ambiente nem chave.
     */
    padrao: "config",
    re: /\bprocess\.env\b|\b[A-Z][A-Z0-9]*(_[A-Z0-9]+)*_(KEY|SECRET|TOKEN|URL|ID|PASSWORD|DSN)\b|\b(api[- ]?key|bearer\s+[\w.-]{8,})\b/,
  },
];

/**
 * Link da própria plataforma é ENTREGA, não encanamento.
 *
 * O `id_interno` casa com o token de um link de formulário
 * (`/f/<cuid>/joao-silva`) e com o id de uma proposta
 * (`/pipeline/propostas/<cuid>/editar`). Eu tinha argumentado que isso era
 * inofensivo porque texto de template não passa pelo sanitizador — e estava
 * **errado por um caminho que não vi**: o link volta ao histórico no turn em
 * que o template o escreveu, e no turn seguinte a pessoa diz "me manda o link
 * de novo". Aí quem escreve a URL é o MODELO, o padrão dispara, a linha inteira
 * cai e não sobra nada — a pessoa recebe "não consegui montar a resposta"
 * exatamente quando pediu a coisa mais simples da conversa. Achado em code
 * review, reproduzido antes de consertar.
 *
 * A URL da plataforma é mascarada ANTES da varredura e devolvida depois. Vale
 * para todos os padrões, não só o do id: um link para o nosso próprio produto
 * não é vazamento — quem abre precisa de sessão, e o que o guardrail persegue é
 * o identificador SOLTO na conversa, que continua caindo.
 */
const URL_DA_PLATAFORMA = /https?:\/\/[\w-]+(\.[\w-]+)*\.ia\.br\/\S*/gi;
const MASCARA = " link ";

export interface Saida {
  /** O que pode ser enviado. */
  texto: string;
  /** Nomes dos padrões que dispararam. Vazio = passou limpo. */
  bloqueios: string[];
}

/**
 * Deixa passar o que é conversa; derruba a linha que é encanamento.
 *
 * Determinístico e sem modelo: um segundo LLM revisando o primeiro custaria
 * outro turn e teria a mesma chance de errar.
 */
export function sanitizar(bruto: string): Saida {
  const bloqueios = new Set<string>();

  const linhas = bruto.split("\n").filter((linha) => {
    if (!linha.trim()) return true;
    // A linha é julgada SEM as URLs da plataforma — mas o que sobrevive é a
    // linha original, com elas. Ver `URL_DA_PLATAFORMA`.
    const julgada = linha.replace(URL_DA_PLATAFORMA, MASCARA);
    const achados = PADROES.filter((p) => p.re.test(julgada));
    achados.forEach((p) => bloqueios.add(p.padrao));
    return achados.length === 0;
  });

  // Sobra de linha em branco onde a linha derrubada estava: duas em sequência
  // viram uma, e as das pontas somem.
  const texto = linhas
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  if (bloqueios.size === 0) return { texto: bruto, bloqueios: [] };

  if (!aindaEResposta(texto)) {
    return {
      texto: TEXTO_SAIDA_INVALIDA,
      // `vazio` é o desfecho, não um padrão — mas entra na mesma lista porque
      // quem lê a auditoria quer saber, em um campo só, que a pessoa recebeu o
      // texto de contingência e não a resposta.
      bloqueios: [...bloqueios, "vazio"],
    };
  }

  return { texto, bloqueios: [...bloqueios] };
}

// ─── Código de envio de anexo que escapa para a conversa ────────────────────

/**
 * O código de envio de anexo (`[envio: arq-kpqz]`, `REF_DE_DOCUMENTO`) é só do modelo: some da resposta, com o
 * espaço que o antecede. Só existe numa lista de documentos com `document.send` na política; sem ele, nada casa.
 */
export function semCodigoDeEnvio(texto: string): string {
  return texto
    .replace(/[ \t]*[[(]\s*envio\s*:\s*arq-[a-z]{4}\s*[\])]/gi, "")
    .replace(/[ \t]*\barq-[a-z]{4}\b/gi, "");
}

// ─── Markdown do modelo → formatação do WhatsApp ────────────────────────────

/**
 * O modelo escreve markdown (`**negrito**`, `__x__`, `## título`) e o WhatsApp
 * mostra os caracteres crus (prod 16/11: "**1**", "**certidões pendentes**").
 * No WhatsApp o negrito é `*x*` e o itálico `_x_`; título não existe.
 *
 * Determinístico, no único ponto por onde o texto do MODELO sai (`compose`).
 * Texto de template já nasce em sintaxe de WhatsApp e não passa por aqui.
 * Nunca toca em `*` simples: é o negrito certo.
 */
export function paraWhatsApp(texto: string): string {
  return texto
    // `**x**` (e `***x***`): o miolo não pode ser vazio, nem começar/terminar em espaço.
    .replace(/\*{2,3}(?=[^\s*])([^*\n]*?[^\s*])\*{2,3}/g, "*$1*")
    // `__x__` só quando os sublinhados não estão colados em palavra (snake__case__nome, URL).
    .replace(/(?<![\p{L}\p{N}_])__(?=[^\s_])([^_\n]*?[^\s_])__(?![\p{L}\p{N}_])/gu, "_$1_")
    // Marcador de título no começo da linha.
    .replace(/^[ \t]*#{1,6}[ \t]+/gm, "");
}

// ─── G6 — teto de tamanho, imposto no código ────────────────────────────────

/**
 * ≤ 500 caracteres e ≤ 6 linhas, contando o "Quer ver o resto?".
 *
 * No código, e não só no prompt: o prompt já pede "curto", e o nano obedece
 * quase sempre — o "quase" é o que a métrica 4 do plano mede (respostas acima
 * do teto: 0). Um teto que depende de o modelo obedecer não é teto.
 */
export const TETO_CARACTERES = 500;
export const TETO_LINHAS = 6;
export const SUFIXO_RESTO = "Quer ver o resto?";

/**
 * Corta no último limite NATURAL que cabe: fim de linha ou fim de frase; na
 * falta, o último espaço; e só em último caso no meio. Frase cortada no meio
 * parece resposta e não é — o mesmo defeito que o sanitizador evita cortando
 * por linha.
 *
 * Devolve o `resto` para quem chama guardar e mandar se a pessoa pedir. `null`
 * = coube inteiro, e aí o texto volta INTACTO (nem o espaço das pontas muda).
 */
export function limitarTamanho(texto: string): { texto: string; resto: string | null } {
  let t = texto.trim();
  if (t.length <= TETO_CARACTERES && t.split("\n").length <= TETO_LINHAS) {
    return { texto, resto: null };
  }

  // Separadores vazios não justificam esconder palavras ou pedir continuação.
  // Só compacta após exceder o teto; preserva todas as linhas com conteúdo.
  t = t.split("\n").filter((linha) => linha.trim().length > 0).join("\n");
  if (t.length <= TETO_CARACTERES && t.split("\n").length <= TETO_LINHAS) {
    return { texto: t, resto: null };
  }

  // O sufixo ocupa uma linha e seus caracteres: o orçamento do corpo desconta.
  const orcamentoChars = TETO_CARACTERES - SUFIXO_RESTO.length - 1;
  const orcamentoLinhas = TETO_LINHAS - 1;

  // Primeiro por linhas — o prefixo de linhas inteiras é prefixo do texto.
  let candidato = t.split("\n").slice(0, orcamentoLinhas).join("\n");
  let corte = candidato.length;

  if (candidato.length > orcamentoChars) {
    candidato = candidato.slice(0, orcamentoChars);
    // Um limite natural só vale se não deixar a parte minúscula: cortar em 20
    // caracteres para "respeitar a frase" jogaria quase tudo no resto.
    const minimo = Math.floor(orcamentoChars * 0.3);
    const fimDeFrase = Math.max(
      ...[...candidato.matchAll(/[.!?…](?=\s|$)/g)].map((m) => (m.index ?? -1) + 1),
      -1
    );
    const fimDeLinha = candidato.lastIndexOf("\n");
    const natural = Math.max(fimDeFrase, fimDeLinha);
    const espaco = candidato.lastIndexOf(" ");
    corte =
      natural >= minimo ? natural : espaco >= minimo ? espaco : orcamentoChars;
  }

  const parte = t.slice(0, corte).trimEnd();
  const resto = t.slice(corte).trim();
  if (!resto) return { texto: parte, resto: null };
  return { texto: `${parte}\n${SUFIXO_RESTO}`, resto };
}

// ─── Afirmação de criação que não aconteceu ─────────────────────────────────

/**
 * A resposta que substitui um "criei" que não aconteceu — por MODO de criação:
 * oferecer "me diga criar proposta" a quem não pode criar mandaria a pessoa a
 * um caminho fechado.
 */
export const TEXTO_NADA_CRIADO =
  'Ainda não criei nada por aqui. Se quiser o rascunho, me diga "criar proposta ' +
  'de venda" (ou de locação) e eu preparo para você confirmar.';
export const TEXTO_NADA_CRIADO_SEM_CRIACAO =
  "Ainda não criei nada por aqui: a criação é feita pelo sistema.";

/**
 * Toda escrita de verdade sai por TEMPLATE (`textoCriado`, `textoProposta`) e
 * não passa pelo `compose`. Logo, afirmação de CONCLUSÃO em `draft` é falsa
 * por construção. Conversa real de 2026-10-06: "Ok, proposta de venda rascunho
 * criada" sem nenhuma proposta no banco.
 *
 * Estreito de propósito (code review do #55): o Max EXPLICA o processo o tempo
 * todo — "a proposta é criada em rascunho", "a ficha precisa ser criada pela
 * imobiliária", "o link que te enviei" —, e trocar essas respostas por "não
 * criei nada" seria a mentira do outro lado. Por isso:
 *  - primeira pessoa só com verbo de criação, nunca "enviei/mandei" (o link
 *    real foi enviado por template e o modelo o cita depois), e não negada;
 *  - particípio só colado no objeto sem verbo genérico/passivo no meio ("é",
 *    "será", "precisa ser", "quando", "não"...).
 */
const AFIRMA_EM_PRIMEIRA_PESSOA = /(?<!\bnao )\b(criei|gerei|cadastrei|registrei)\b/;
const AFIRMA_OBJETO_CRIADO =
  /\b(?:proposta|formulario|ficha|rascunho|cadastro)\b(?:(?!\b(?:e|sera|seja|ser|sao|quando|pode|podem|precisa|precisam|deve|nao|depois|antes|vai|vou)\b)[^.\n]){0,40}\b(?:criad[oa]s?|gerad[oa]s?)\b/;

/**
 * Afirmação de ENVIO para assinatura sem envio no turn (prod 07/10: "a proposta
 * já foi enviada para assinatura" com o rascunho intacto e zero envelopes). O
 * envio real sai por template (`fluxos.ts`), nunca por `draft`.
 */
const AFIRMA_ENVIO =
  /(?<!\bnao )\b(enviei|encaminhei|disparei|mandei|enviamos|mandamos|encaminhamos)\b[^.\n]{0,40}\bassinatura\b|(?<!\bnao )\b(foi|ja foi|esta sendo)\s+(enviad|encaminhad|disparad)[oa]s?\b[^.\n]{0,40}\bassinatura\b|(?<!\bnao )\bfoi (pra|para) (a )?assinatura\b|\bseguindo (para|pra) (a )?assinatura\b|\bvou (enviar|encaminhar|disparar|mandar)\b[^.\n]{0,40}\bassinatura\b|\b(enviando|encaminhando)\b[^.\n]{0,40}\bassinatura\b/;

export const TEXTO_NADA_ENVIADO =
  'Ainda não enviei nada para assinatura. Para enviar, me diga "enviar proposta para assinatura" e eu confirmo os assinantes com você.';
export const TEXTO_NADA_ENVIADO_SEM_ENVIO =
  "Ainda não enviei nada para assinatura: o envio é feito pelo sistema.";

/** O texto do modelo AFIRMA ter enviado (ou estar enviando) algo para assinatura? */
export function afirmaEnvio(texto: string): boolean {
  const t = texto.toLowerCase().normalize("NFD").replace(/\p{Diacritic}/gu, "");
  return AFIRMA_ENVIO.test(t);
}

/**
 * O modelo livre ENCENANDO o fluxo: pedindo "responda SIM" ou "responda com um
 * número" (prod 07/10: inventou a confirmação e o menu de assinatura). Toda
 * confirmação e todo menu numerado saem de template; no texto livre, é teatro.
 */
/** Dirigido à pessoa (início de frase): "Responda SIM", "Digite 1 ou 2". */
const ENCENA_CONFIRMACAO = /(^|[.!?:\n]\s*)(responda|responde|digite)\b[^.\n]{0,25}\b(sim|1 ou 2)\b/;
/** Menu numerado montado pelo modelo + "responda com o número". */
const ENCENA_MENU = /(^|[.!?:\n]\s*)(responda|responde|digite)\b[^.\n]{0,25}\bcom (o|um) numero\b/;

export const TEXTO_SEM_ENCENACAO =
  'Para eu criar ou enviar algo, sou eu que conduzo pelo sistema. Me diga o que quer fazer — por exemplo, "enviar a proposta para assinatura" ou "criar uma proposta".';

export function encenaConfirmacao(texto: string): boolean {
  const t = texto.toLowerCase().normalize("NFD").replace(/\p{Diacritic}/gu, "").replace(/\*/g, "");
  if (ENCENA_CONFIRMACAO.test(t)) return true;
  return ENCENA_MENU.test(t) && /^\s*\d[.)]?\s+\S/m.test(t);
}

/** O texto do modelo AFIRMA ter concluído uma criação? */
export function afirmaCriacao(texto: string): boolean {
  const t = texto.toLowerCase().normalize("NFD").replace(/\p{Diacritic}/gu, "");
  return AFIRMA_EM_PRIMEIRA_PESSOA.test(t) || AFIRMA_OBJETO_CRIADO.test(t);
}

// ─── Exclusão que não aconteceu ─────────────────────────────────────────────

/**
 * Smoke em prod 18/11: "Exclui a captação CAP-2026-0013" → o modelo livre
 * montou o card ("Confirma que você quer excluir … mesmo (definitivo)?") e, no
 * SIM, respondeu "Captação *CAP-2026-0013* excluída." — sem verbo nenhum (não
 * existe exclusão de captação), linha intacta no banco. A exclusão real de
 * proposta sai por template (`gestao.ts`) e não passa pelo `compose`: no texto
 * livre, afirmar exclusão ou encenar o card de exclusão é falso por construção.
 *
 * Diferente da criação, vale mesmo quando o turno LEU: o que foi excluído não
 * aparece em listagem. Por isso as regras são estreitas e por frase — leitura
 * de status ("está cancelada"), histórico ("excluída por Ana em 10/11"),
 * exclusividade da captação e explicação de processo passam (review #198).
 */
// Locais a este bloco (no staging moram junto da trava de promessa).
const NORM = (s: string) => s.toLowerCase().normalize("NFD").replace(/\p{Diacritic}/gu, "");
function frasesDe(texto: string): string[] {
  return texto.match(/[^.!?\n]+(?:[.!?]+|$)|\n/g) ?? [texto];
}

export const TEXTO_NADA_EXCLUIDO =
  "Ainda não excluí nada por aqui. Captação se exclui pela tela, no sistema.";

const VERBO_EXCLUIR = String.raw`(?:excluir|apagar|deletar|remover)`;
const PARTICIPIO = String.raw`(?:excluid|apagad|deletad|removid)[oa]s?`;
const CODIGO = String.raw`(?:cap|prop)-\d{4}-\d+`;
/** "Captação CAP-… excluída", "A captação foi excluída", "Proposta removida", "PROP-… apagada". */
const AFIRMA_OBJETO_EXCLUIDO = new RegExp(
  String.raw`\b(?:(?:proposta|captacao|rascunho)s?(?:\s+${CODIGO})?|${CODIGO})\s+(?:(?:ja\s+)?(?:foi|foram)\s+)?${PARTICIPIO}\b`
);
/** "Pronto, excluída com sucesso!" — sem objeto, mas sem dúvida. */
const AFIRMA_SUCESSO = new RegExp(String.raw`\b${PARTICIPIO}\s+com\s+sucesso\b`);
const AFIRMA_EXCLUSAO_PASSADO = /\b(?:apaguei|deletei|removi)\b/;
/** "Excluí" só com acento: sem ele, "exclui" é o presente ("captação se exclui pela tela"). */
const AFIRMA_EXCLUI_ACENTUADO = /(?:^|[^\p{L}])excluí(?![\p{L}])/u;
const PROMETE_EXCLUSAO = new RegExp(String.raw`\b(?:vou|irei|vamos|iremos|ja)\s+${VERBO_EXCLUIR}\b`);
const OBJETO_EXCLUIVEL = new RegExp(String.raw`\b(?:propostas?|captac(?:ao|oes)|rascunhos?|${CODIGO})\b`);
/** Negação colada no verbo ("não excluí", "não consigo excluir"), não em qualquer ponto da frase. */
const NEGA_EXCLUSAO = /\b(?:nao|nunca|jamais)\s+(?:\S+\s+){0,2}(?:exclu|apag|delet|remov)/;
/** Histórico lido: "excluída por Ana em 10/11". */
const HISTORICO = /\bpor\s+\p{L}|\b\d{1,2}\/\d{1,2}\b|\bhistorico\b/u;

function fraseAfirmaExclusao(frase: string): boolean {
  const bruto = frase.toLowerCase().replace(/\*/g, "").trim();
  const t = NORM(bruto);
  if (!t || /\?\s*$/.test(t) || NEGA_EXCLUSAO.test(t)) return false;
  if ((AFIRMA_OBJETO_EXCLUIDO.test(t) || AFIRMA_SUCESSO.test(t)) && !HISTORICO.test(t)) return true;
  // Verbo em 1ª pessoa só conta com objeto excluível na frase: "removi o filtro" é conversa.
  return OBJETO_EXCLUIVEL.test(t) &&
    (AFIRMA_EXCLUSAO_PASSADO.test(t) || AFIRMA_EXCLUI_ACENTUADO.test(bruto) || PROMETE_EXCLUSAO.test(t));
}

/** O texto do modelo AFIRMA (ou promete) ter excluído algo? Pergunta e negação passam. */
export function afirmaExclusao(texto: string): boolean {
  return frasesDe(texto).some(fraseAfirmaExclusao);
}

/**
 * Card de exclusão montado pelo modelo, por frase: "Confirma que você quer
 * excluir…?", "Tem certeza que deseja apagar…?", "Confirma a exclusão…?".
 * "Exclusividade", "o cliente cancelou" e "está cancelada" não contam.
 */
const ENCENA_EXCLUSAO = new RegExp(
  String.raw`\b(?:confirma|confirmar|confirme|tem certeza|certeza que)\b.{0,40}?(?:\b(?:quer|deseja|vai|posso|devo|pode)\s+(?:mesmo\s+)?${VERBO_EXCLUIR}\b|\ba\s+exclusao\b)`
);

export function encenaExclusao(texto: string): boolean {
  return frasesDe(texto).some((f) => ENCENA_EXCLUSAO.test(NORM(f).replace(/\*/g, "")));
}

/**
 * Troca a afirmação falsa pelo texto honesto.
 *
 * Não troca quando o turn LEU dados com sucesso: "proposta criada em 05/10"
 * pode ser fato de um item listado. Leitura que FALHOU não conta — senão a
 * falha desligaria a trava justamente no turn em que o modelo improvisa.
 */
export function travarCriacaoFalsa(
  texto: string,
  ctx: { houveLeitura: boolean; podeCriar: boolean; podeEnviar?: boolean; houveEscrita?: boolean; formularioAberto?: string | null }
): { texto: string; travou: boolean } {
  // Exclusão: antes de tudo e mesmo com leitura (ver `TEXTO_NADA_EXCLUIDO`).
  if (!ctx.houveEscrita && (encenaExclusao(texto) || afirmaExclusao(texto))) {
    return { texto: TEXTO_NADA_EXCLUIDO, travou: true };
  }
  if (encenaConfirmacao(texto)) return { texto: TEXTO_SEM_ENCENACAO, travou: true };
  if (ctx.houveLeitura) return { texto, travou: false };
  if (afirmaEnvio(texto)) {
    return { texto: ctx.podeEnviar ? TEXTO_NADA_ENVIADO : TEXTO_NADA_ENVIADO_SEM_ENVIO, travou: true };
  }
  if (!afirmaCriacao(texto)) return { texto, travou: false };
  return {
    // Formulário no meio da coleta: diz o que falta nele. Mandar "criar proposta" era outra coisa (prod 29/12/2026).
    texto: ctx.podeCriar ? ctx.formularioAberto ?? TEXTO_NADA_CRIADO : TEXTO_NADA_CRIADO_SEM_CRIACAO,
    travou: true,
  };
}
