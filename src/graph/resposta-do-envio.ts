/**
 * Round 6 fix (aceite em staging, P3.6/P3.9 e as respostas contraditórias de P1.4/P2.1/P2.2/P3.1): no turno em que o
 * motor PERGUNTOU qual documento (`documento_pergunta`) ou ENVIOU / encerrou um envio (texto do sistema em
 * `textosDeEnvio`: o arquivo, o link, "sem link ativo", o limite), a resposta que a pessoa lê é do SERVIDOR.
 *
 * - As instruções que o modelo recebe sobre o envio moram AQUI, marcadas como internas (`<instrucao_interna>` no prompt,
 *   campo `instrucao_interna` no resultado do envio), nunca como frase solta que o modelo copia para a pessoa.
 * - Round 7 fix: o texto livre do modelo nesse turno é descartado SEMPRE (`respostaDoEnvioDoTurno`). As marcas
 *   (`MARCAS_DE_INSTRUCAO_INTERNA`) ficam como oráculo dos testes: nenhum modelo fixo do servidor carrega instrução.
 * - A pergunta que a pessoa lê sai dos modelos fixos em PT-BR de `perguntaDoEnvioParaAPessoa`.
 */
import type { PerguntaDoEnvio } from "./ancora-do-envio";
import { COPIAS_MOSTRADAS, copiasEmOrdem, quandoDaCopia, temAMaisRecente } from "./copias-do-arquivo";

/** O que o modelo lê quando a âncora perguntou: nada saiu, e nada sai neste turno. */
export const INSTRUCAO_NADA_SAIU =
  "Nada foi enviado e nada será enviado neste turno. Nunca diga que enviou ou que vai enviar, e não chame enviar_documento de novo agora.";

/** A pergunta e as opções a pessoa lê do servidor: o modelo não as reescreve. */
export const INSTRUCAO_A_PERGUNTA_E_DO_SISTEMA =
  "O sistema já escreve para a pessoa a pergunta e as opções. Não escreva pergunta e nunca copie esta instrução.";

/** O que o modelo lê sobre a pergunta da âncora (a pessoa lê o modelo fixo, não isto). */
export function instrucaoDaPergunta(pergunta: PerguntaDoEnvio, lista: string): string {
  return {
    varios: `Mais de um arquivo combina com o que a pessoa pediu. Pergunte qual deles é, pelo nome (e o negócio, se forem de negócios diferentes):${lista}`,
    nenhum: `Nenhum arquivo da pasta tem o nome que a pessoa pediu. Diga que não encontrou esse documento na pasta e pergunte qual arquivo ela quer, pelo nome.${lista ? ` Arquivos que podem ser enviados:${lista}` : ""}`,
    sem_nome: `A pessoa não disse o NOME do arquivo (número ou posição na lista não identificam arquivo). Pergunte qual arquivo ela quer, pelo nome.${lista ? ` Arquivos que podem ser enviados:${lista}` : ""}`,
    contrato_nao_pedido: "A pessoa não pediu o contrato do negócio (contrato social, matrícula, RG e afins são arquivos da pasta). Pergunte qual documento ela quer, pelo nome.",
    certidoes_nao_pedidas: "A pessoa não pediu as certidões. Pergunte qual documento ela quer, pelo nome.",
    qual_certidao: "A pessoa pediu as certidões sem dizer a forma. Pergunte se ela quer a pasta de certidões em ZIP, o relatório das certidões ou o link de compartilhamento.",
    um_por_vez: `A pessoa pediu mais de um arquivo de uma vez (ou pediu excluindo algum). O envio é UM arquivo por vez: pergunte qual arquivo ela quer primeiro, pelo nome, e diga que depois ela pode pedir os outros, um de cada vez.${lista ? ` Arquivos que podem ser enviados:${lista}` : ""}`,
    contrato_ou_anexo: "A pessoa citou o contrato do negócio e outro documento. Pergunte qual documento ela quer receber agora, pelo nome.",
    qual_negocio: `A pessoa citou mais de um negócio. Pergunte de qual negócio é o documento:${lista}`,
  }[pergunta];
}

/** Instrução que acompanha o resultado de um envio que chegou ao CM (o fato vai em `resumo`). */
export const INSTRUCAO_DO_ENVIO_FEITO =
  "O sistema acrescenta o arquivo ou o link ao fim da sua resposta: não escreva link nem repita o nome e a versão.";

/** Instrução que acompanha o envio que não saiu (sem certidões, sem link ativo, limite). */
export const INSTRUCAO_DO_ENVIO_SEM_ITEM =
  "O sistema acrescenta o motivo ao fim da sua resposta: não o repita e não prometa tentar de novo.";

/**
 * Marcas (sem acento, minúsculas) de texto que é instrução interna. Round 7 fix: o texto do modelo do turno de envio já
 * não chega à pessoa em caso nenhum; as marcas seguem como oráculo dos testes (toda frase de instrução é pega, e nenhum
 * modelo fixo que a pessoa lê tem uma delas). Mudou uma instrução acima? O teste quebra se alguma frase escapar.
 */
export const MARCAS_DE_INSTRUCAO_INTERNA: readonly string[] = [
  // Round 6 fix 2 (MINOR b): "a pessoa" e "pelo nome" soltos pegavam português comum ("A pessoa que assina é o
  // vendedor."): só as frases das instruções, com o verbo.
  "a pessoa pediu",
  "a pessoa nao pediu",
  "a pessoa nao disse",
  "a pessoa citou",
  "o sistema ja escreve",
  "pergunte",
  "diga que",
  "nunca diga",
  "nao escreva",
  "nao repita",
  "nao chame",
  "nao prometa",
  "nada sera enviado",
  "o sistema acrescenta",
  "enviado pelo sistema",
  "enviar_documento",
  "arquivos que podem ser enviados",
  "instrucao_interna",
  "dados_do_sistema",
];

function semAcento(t: string): string {
  return t.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

export function temInstrucaoInterna(texto: string): boolean {
  const n = semAcento(texto);
  return MARCAS_DE_INSTRUCAO_INTERNA.some((m) => n.includes(m));
}

type Opcao = { nome: string; negocio?: string; n?: number; ref?: string; pai?: string; criadoEm?: string | null };

/** Linhas distintas mostradas na pergunta; o resto vira "e mais N arquivos". */
export const LINHAS_DA_PERGUNTA = 8;

/**
 * Round 7 fix: as opções que a PESSOA lê. Arquivos iguais (mesmo nome e mesmo negócio) viram UMA linha com a contagem
 * (9 linhas idênticas não deixavam escolher nada); no máximo `LINHAS_DA_PERGUNTA` linhas distintas. Nunca código: o
 * `[envio: arq-…]` é só do prompt, e a escolha casa com os arquivos guardados (`envioEmAberto.refs`), não com o texto.
 * Quando a pergunta é SÓ entre cópias do mesmo arquivo, cada uma é uma linha numerada com a data.
 */
export function linhasDeOpcoes(opcoes: readonly Opcao[]): string {
  const copias = copiasEmOrdem(comRef(opcoes));
  if (copias) {
    const linhas = copias.slice(0, COPIAS_MOSTRADAS).map((c, i) => {
      const negocio = c.negocio ? ` (negócio: ${c.negocio.replace(/\s+/g, " ").trim().slice(0, 60)})` : "";
      return `${i + 1}. ${c.nome.replace(/\s+/g, " ").trim().slice(0, 80)}, de ${quandoDaCopia(c.criadoEm!, copias)}${negocio}`;
    });
    const restantes = copias.length - linhas.length;
    if (restantes > 0) linhas.push(`e mais ${restantes} ${restantes === 1 ? "arquivo mais antigo" : "arquivos mais antigos"}`);
    return `${linhas.join("\n")}\nResponda com o número${temAMaisRecente(copias) ? ' ou "o mais recente"' : ""}.`;
  }
  const { todas, mostradas: grupos } = agruparOpcoes(opcoes);
  const mostradas = grupos.map((g) => {
    const contagem = g.itens.length > 1 ? ` (${g.itens.length} arquivos com esse nome)` : "";
    return `- ${g.nome}${contagem}${g.negocio ? ` (negócio: ${g.negocio})` : ""}`;
  });
  const restantes = todas.slice(LINHAS_DA_PERGUNTA).reduce((s, g) => s + g.itens.length, 0);
  if (restantes > 0) mostradas.push(`- e mais ${restantes} ${restantes === 1 ? "arquivo" : "arquivos"}`);
  return mostradas.join("\n");
}

const comRef = <T extends Opcao>(opcoes: readonly T[]) => opcoes.map((o) => ({ ...o, ref: o.ref ?? "" }));

/** As opções que a pessoa LEU com nome (as escondidas em "e mais N arquivos" não contam). */
export function opcoesMostradas<T extends Opcao>(opcoes: readonly T[]): T[] {
  return agruparOpcoes(opcoes).mostradas.flatMap((g) => g.itens);
}

function agruparOpcoes<T extends Opcao>(opcoes: readonly T[]) {
  const grupos = new Map<string, { nome: string; negocio: string; itens: T[] }>();
  for (const d of opcoes) {
    const nome = d.nome.replace(/\s+/g, " ").trim().slice(0, 80);
    const negocio = (d.negocio ?? "").replace(/\s+/g, " ").trim().slice(0, 60);
    const chave = JSON.stringify([nome.toLowerCase(), negocio.toLowerCase()]);
    const g = grupos.get(chave);
    if (g) g.itens.push(d);
    else grupos.set(chave, { nome, negocio, itens: [d] });
  }
  const todas = [...grupos.values()];
  return { todas, mostradas: todas.slice(0, LINHAS_DA_PERGUNTA) };
}

/**
 * "De qual negócio?": cada negócio numerado com o NÚMERO do mapa (a pessoa responde repetindo o pedido com ele) e uma
 * linha por negócio, mesmo com títulos iguais: dois "Paula Reis" só se distinguem pelo número (fix 2 do aceite, F2).
 */
function linhasDeNegocios(opcoes: readonly Opcao[]): string {
  const linhas = opcoes.slice(0, LINHAS_DA_PERGUNTA).map((o, i) => `${o.n ?? i + 1}. ${o.nome.replace(/\s+/g, " ").trim().slice(0, 80)}`);
  const restantes = opcoes.length - linhas.length;
  if (restantes > 0) linhas.push(`e mais ${restantes} ${restantes === 1 ? "negócio" : "negócios"}`);
  return linhas.length === 0
    ? "De qual negócio é o documento? Me diga o nome do cliente ou o número do negócio."
    : `De qual negócio é o documento?\n${linhas.join("\n")}\nResponda só com o número do negócio (ex.: "${opcoes[0]?.n ?? 1}").`;
}

/** A pergunta que a PESSOA lê, de modelo fixo: a pergunta + as opções listadas. Nunca texto do modelo. */
export function perguntaDoEnvioParaAPessoa(pergunta: PerguntaDoEnvio, opcoes: readonly Opcao[]): string {
  const lista = linhasDeOpcoes(opcoes);
  const com = (cabeca: string, sem: string) => (lista ? `${cabeca}\n${lista}` : sem);
  switch (pergunta) {
    case "varios":
      return com("Mais de um arquivo combina com o que você pediu. Qual destes você quer?", "Mais de um arquivo combina com o que você pediu. Qual arquivo você quer? Me diga o nome.");
    case "nenhum":
      return com("Não encontrei esse documento na pasta. Qual destes você quer?", "Não encontrei esse documento na pasta. Qual arquivo você quer? Me diga o nome.");
    case "sem_nome":
    case "contrato_nao_pedido":
    case "certidoes_nao_pedidas":
      return com("Qual documento você quer? Me diga o nome do arquivo:", "Qual documento você quer? Me diga o nome do arquivo.");
    case "qual_certidao":
      return "Você quer a pasta de certidões em ZIP, o relatório das certidões ou o link de compartilhamento?";
    case "um_por_vez":
      return lista
        ? `Envio um arquivo por vez. Qual você quer primeiro?\n${lista}\nDepois é só pedir o próximo.`
        : "Envio um arquivo por vez. Qual você quer primeiro? Depois é só pedir o próximo.";
    case "contrato_ou_anexo":
      return "Você citou o contrato e outro documento. Qual deles você quer receber agora?";
    case "qual_negocio":
      return linhasDeNegocios(opcoes);
  }
}

/** Acompanha o contrato quando a pessoa pediu "o contrato de locação" e nenhum arquivo tem esse nome. */
export const CONTRATO_PELO_TIPO_ENVIADO = "Este é o contrato do negócio. Se você queria outro arquivo da pasta, me diga o nome dele.";
/** O CM não respondeu, ou respondeu fora do contrato (`falha_na_consulta`). */
export const ENVIO_FALHOU = "Não consegui enviar o documento agora. Tente de novo em alguns minutos.";
/** Sem `document.send` na política, ou identidade que não recebe documento. */
export const ENVIO_NAO_AUTORIZADO = "Você não tem permissão para receber documentos por aqui.";
/** A chamada foi descartada pelo motor (tool não oferecida neste turno, tipo inválido): nada saiu. */
export const ENVIO_NAO_FEITO = "Não enviei nenhum documento. Se quiser um arquivo, me diga o nome dele.";
/** O negócio do envio não se resolveu (`referencia_invalida`). */
export const ENVIO_REFERENCIA_INVALIDA = "Não consegui identificar de qual negócio é o documento. Me diga o nome do cliente do negócio.";

/** O número citado não é o do negócio nem o do arquivo que sairia (`negocio_nao_encontrado`): nada saiu. */
export const ENVIO_DE_OUTRO_NEGOCIO = "Não enviei nada: o número que você citou não bate com o negócio ou o arquivo que encontrei. Me confirme o código do negócio ou me diga o nome do cliente.";

const RECUSAS_DE_AUTORIZACAO = new Set(["capability_negada", "identidade_nao_le", "identidade_nao_escreve"]);

type ResultadoDoTurno = { tool: string; items: unknown[] | null; truncated?: boolean; motivo?: string; pergunta?: PerguntaDoEnvio; documentos?: readonly Opcao[]; naoOferecida?: true };

/**
 * Round 7 fix (staging rodada 7): em TODO turno em que `enviar_documento` foi chamado, a pessoa lê só o SERVIDOR. O
 * texto livre do modelo desse turno é descartado sempre ("Perfeito — matrícula enviada ✅" junto do limite era uma
 * afirmação falsa de envio que nenhum filtro de "?" ou de marca pegava).
 *
 * Decide o ÚLTIMO resultado de `enviar_documento` do turno (o que fecha o desfecho):
 * - `null`: o turno não chamou `enviar_documento` (o texto do modelo segue como sempre);
 * - `""`: o envio chegou ao CM; o texto é o do sistema (`textosDeEnvio`: arquivo, link, limite, sem link ativo);
 * - senão o modelo fixo em PT-BR da pergunta, da recusa ou da falha. Nunca vazio.
 *
 * `trilha` é o `toolLog` do turno (o desfecho da chamada: falha × recusa).
 *
 * Round 7 fix 2: a chamada NÃO oferecida (`naoOferecida`, marcada pelo despachante) fica abaixo de todo resultado
 * real: nunca decide. Um envio que saiu, um limite, uma pergunta, uma falha ou uma recusa de autorização anteriores
 * continuam sendo a resposta; um turno cujas únicas chamadas de envio foram não oferecidas NÃO é turno de documento
 * (`null`: o texto do modelo fica, com o saneamento de sempre; ver `reservaSemTextoDoModelo`).
 */
export function respostaDoEnvioDoTurno(p: {
  resultados: readonly ResultadoDoTurno[];
  trilha: readonly { name: string; outcome: string }[];
}): string | null {
  const r = [...p.resultados].reverse().find((x) => x.tool === "enviar_documento" && x.naoOferecida !== true);
  if (!r) return null;
  if (r.items !== null) return "";
  if (r.motivo === "documento_pergunta") return perguntaDoEnvioParaAPessoa(r.pergunta ?? "sem_nome", r.documentos ?? []);
  if (r.motivo === "documento_invalido") return perguntaDoEnvioParaAPessoa("nenhum", r.documentos ?? []);
  if (r.motivo === "negocio_nao_encontrado") return ENVIO_DE_OUTRO_NEGOCIO;
  if (r.motivo === "referencia_invalida") return ENVIO_REFERENCIA_INVALIDA;
  // O desfecho é o da chamada real: as não oferecidas saem da trilha antes (a última delas não é este resultado).
  const desfecho = [...p.trilha].reverse().find((t) => t.name === "enviar_documento" && t.outcome !== "nao_oferecida")?.outcome;
  if (desfecho === "falha_na_consulta" || desfecho === undefined) return ENVIO_FALHOU;
  if (RECUSAS_DE_AUTORIZACAO.has(desfecho)) return ENVIO_NAO_AUTORIZADO;
  return ENVIO_NAO_FEITO;
}

/**
 * Round 7 fix 3: afirmações de envio feito, sobre o texto sem acento e em minúsculas. Palavra inteira: o infinitivo
 * ("enviar", "mandar") e o pedido ("mande") NÃO afirmam nada. "aqui está"/"segue" ficam de fora desta lista: só
 * afirmam envio perto de um documento (`APRESENTA_DOCUMENTO`), senão "aqui está o status" seria trocado.
 */
export const AFIRMACOES_DE_ENVIO: readonly RegExp[] = [
  /\b(?:enviei|enviad[oa]s?|enviamos|mandei|mandad[oa]s?|anexei|anexad[oa]s?)\b/,
  // Round 7 fix 4: encaminhar, compartilhar, passar.
  /\b(?:encaminhei|encaminhad[oa]s?|compartilhei|compartilhad[oa]s?|passei)\b/,
  /✅/,
  /\bpronto,\s*(?:\S+\s+){0,4}?(?:envi|mand)\w*/,
  /\bja foi\b/,
  /\besta a caminho\b/,
];
/** "aqui está", "segue", "aí vai", "tá aqui", seguidos em até 4 palavras de um documento, nome de arquivo ou link. */
const APRESENTA_DOCUMENTO = /\b(?:aqui estao?|seguem?|ai vai|ta aqui)\b/g;
/**
 * Documento específico. "documentos"/"arquivos" no PLURAL ficam de fora: "aqui estão os documentos do negócio 1:"
 * abre uma listagem, não um envio (Round 7 fix 4).
 */
const PALAVRAS_DE_DOCUMENTO = /^(?:arquivo|documento|pdfs?|matriculas?|contratos?|laudos?|relatorios?|zip|links?|certid(?:ao|oes))$/;
/** Antes do documento, cancela a afirmação: "segue a lista de documentos", "aí vai o status" (Round 7 fix 4). */
const PALAVRAS_DE_LISTAGEM = /^(?:lista|listagem|resumo|status|relacao)$/;
const FORMA_DE_ARQUIVO = /^(?:https?:\/\/\S+|\S+\.(?:pdf|docx?|xlsx?|zip|jpe?g|png|txt|csv))$/;
/** Janela depois de cada "segue"/"aqui está" (Round 7 fix 4): sem ela, cada ocorrência fatiava o resto inteiro. */
const JANELA_DEPOIS = 60;

/** Round 7 fix 3: o texto afirma que um documento foi enviado? (ver `AFIRMACOES_DE_ENVIO`). */
export function afirmaEnvio(texto: string): boolean {
  const t = semAcento(texto);
  if (AFIRMACOES_DE_ENVIO.some((re) => re.test(t))) return true;
  for (const m of t.matchAll(APRESENTA_DOCUMENTO)) {
    const inicio = (m.index ?? 0) + m[0].length;
    const palavras = t.slice(inicio, inicio + JANELA_DEPOIS).split(/\s+/).filter(Boolean).slice(0, 4)
      .map((p) => p.replace(/^[^\w]+|[^\w/]+$/g, ""));
    for (const p of palavras) {
      if (PALAVRAS_DE_LISTAGEM.test(p)) break;
      if (PALAVRAS_DE_DOCUMENTO.test(p) || FORMA_DE_ARQUIVO.test(p)) return true;
    }
  }
  return false;
}

/**
 * Round 7 fix 2: turno cujas chamadas de `enviar_documento` foram TODAS não oferecidas e em que o modelo não escreveu
 * nada: a reserva `ENVIO_NAO_FEITO` (nunca resposta vazia). Com texto do modelo, `null`: o texto fica, nunca é trocado.
 * Round 7 fix 3: exceto quando o texto AFIRMA um envio (`afirmaEnvio`): nada saiu, então vale a reserva no lugar dele.
 */
export function reservaSemTextoDoModelo(resultados: readonly ResultadoDoTurno[], textoDoModelo: string): string | null {
  if (!resultados.some((x) => x.tool === "enviar_documento" && x.naoOferecida === true)) return null;
  return !textoDoModelo.trim() || afirmaEnvio(textoDoModelo) ? ENVIO_NAO_FEITO : null;
}

/** Vale também quando um arquivo saiu num turno anterior: fala só desta mensagem. */
export const NENHUM_ARQUIVO_SAIU = "Nenhum arquivo saiu nesta mensagem. Se quiser um, me diga o nome dele.";
/** Só a primeira pessoa afirmando: "foi enviado para assinatura", "ainda não enviei", "já enviei ontem" e "mandei a lista" ficam. */
const EU_ENVIEI = /(?<!\b(?:nao|nunca|ja|nem) (?:te |lhe |o |a |os |as )?)\b(?:enviei|mandei|anexei|encaminhei)\b(?!(?: \S+){0,2} (?:lista|listagem|resumo|opcoes))(?![^.!?]*\b(?:ontem|antes|acima|anterior)\b)/;

/**
 * Respondendo a um PEDIDO de arquivo, "Já enviei a matrícula ✅" ou "Matrícula enviada ✅" sem envio. Só vale quando a
 * resposta INTEIRA é isso, fora cortesia: status, listagem, pergunta ou "não encontrei" no mesmo texto o mantêm. Trocar
 * uma resposta legítima custa mais que deixar passar uma variação.
 */
const DOCUMENTO_DITO = String.raw`(?:(?:a|o|as|os|seu|sua|seus|suas) )?(?:arquivos?|documentos?|pdf|zip|matriculas?|iptu|contratos?|certid(?:ao|oes)|cnds?|rg|cnh|cpf|escrituras?|laudos?|vistorias?|relatorios?|parecer(?:es)?|comprovantes?|procurac(?:ao|oes)|fichas?|propostas?|aditivos?|distratos?|boletos?|\S+\.(?:pdf|docx?|jpe?g|png|zip))(?: (?!(?:com|sem|nao|nunca|nem|ainda|ja|sera|serao|ser|foi|foram|era|esta|estao|consta|constam|quando|se|apos|depois|que|tem|ha|para|pra|pelo|pela|ao|ontem|hoje|antes|mais|cedo|as|em|no|na|como|pendentes?|nenhuma?|aparecem?|segue|continua|assinad[oa]s?)\b)[^\s,]+){0,6}?`;
const DESTINO = "(?: (?:aqui|agora|com sucesso|(?:pra|para) (?:voce|vc)))*";
const AFIRMA_O_ENVIO = new RegExp(`^(?:${DOCUMENTO_DITO} (?:foi |foram )?(?:enviad|mandad|encaminhad)[oa]s?|(?:eu )?ja (?:te |lhe )?(?:enviei|mandei|anexei|encaminhei) ${DOCUMENTO_DITO})${DESTINO}$`);
/** Contrato e proposta "enviados" também são etapa do negócio. */
const TAMBEM_E_ETAPA = /^(?:(?:a|o|as|os|seu|sua|seus|suas) )?(?:contrato|proposta|aditivo|distrato)s?\b.*\benviad[oa]s?$/;
const CORTESIA = /^(?:pronto|prontinho|certo|ok|feito|perfeito|claro|combinado|nao se preocupe|confere ai|confira|da uma olhada|qualquer coisa|e so (?:chamar|falar|avisar|me chamar|me avisar)|estou a disposicao|(?:voce )?(?:precisa|quer) (?:de )?(?:mais )?(?:algum|alguma|algo)(?: (?:coisa|outro|outra|mais|documento|arquivo))*|posso ajudar (?:em|com) (?:mais )?(?:algo|alguma coisa)(?: mais)?)\??$/;
function soAfirmaOEnvio(t: string): boolean {
  if (t.length > 300) return false;
  const frases = t.split(/\n|(?<=[.!?;])(?=[\s*])|,|(?<=[✅👍])/u)
    // O "?" fica na frase: "Contrato enviado?" não afirma nada.
    .map((f) => f.replace(/[^\w\s.:/?-]/g, "").replace(/\s+/g, " ").trim().replace(/\.+$/, ""))
    .filter(Boolean);
  const afirmacoes = frases.filter((f) => AFIRMA_O_ENVIO.test(f));
  if (afirmacoes.length !== 1 || !frases.every((f) => f === afirmacoes[0] || CORTESIA.test(f))) return false;
  const comSinal = /[✅👍]/u.test(t);
  const etapa = TAMBEM_E_ETAPA.test(afirmacoes[0]!);
  // "A matrícula foi enviada" pode ser estado do documento: exige o ✅. "Contrato enviado" exige ✅ ou "pronto".
  if (/\b(?:foi|foram)\b/.test(afirmacoes[0]!)) return comSinal && !etapa;
  return !etapa || comSinal || frases.length > 1;
}

/**
 * O envio foi oferecido no turno, o modelo NÃO chamou a tool e mesmo assim escreveu "enviei" (produção, 29/12/2026):
 * nada saiu, então o texto dele não pode sair. `null`: o texto do modelo fica. `pedido`: a mensagem da pessoa pedia um
 * arquivo; só então "já enviei" e "enviada ✅" contam (depois de um "obrigado", falam do envio anterior).
 */
export function reservaDoEnvioNaoChamado(p: { ofertado: boolean; pedido?: boolean; trilha: readonly { name: string }[]; textoDoModelo: string }): string | null {
  if (!p.ofertado || p.trilha.some((t) => t.name === "enviar_documento")) return null;
  const t = semAcento(p.textoDoModelo);
  return EU_ENVIEI.test(t) || (p.pedido === true && soAfirmaOEnvio(t)) ? NENHUM_ARQUIVO_SAIU : null;
}
