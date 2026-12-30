import type { LlmToolCall } from "@/lib/llm";
import type { Candidate } from "@/lib/identity";
import { consultarEscopo, descartarSeVazou, subjectDe } from "@/lib/scope";
import { lerPreferencias } from "@/lib/cm";
import {
  lerDealDetalhado,
  INDICADOR_DO_DESEMPENHO_MAX,
  MES_DO_DESEMPENHO,
  PERIODOS_DE_METRICA,
  QUEBRAS_DE_METRICA,
  SECOES_DO_DESEMPENHO,
  type SecaoDoDesempenho,
  type DealDetalhadoBroker,
  type DealDetalhadoUser,
} from "./scope-contract";
import { linkSeguro, texto } from "./notificacao-projecao";
import type { ToolLogEntry } from "@/lib/turnlog";
import type { Capability } from "./policy";
import {
  buscarNoRegistro,
  capabilityDaCriacao,
  lerFinalidade,
  lerNatureza,
  lerTipo,
  podeEscrever,
  type EntradaDeLeitura,
  type EntradaDeTool,
  type PendingAction,
} from "./tools";
import { ITENS_POR_LISTA, REFERENCIA_TTL_MS, resolverReferencia, numerarLista, acrescentarReferencias, documentosEnviaveis, resolverDocumento, arquivosEnviaveis, rotulosDeNegocio, negociosDoMapa, type MapaDeReferencias } from "./referencias";
import { normalizar as normalizarTexto, pedeOContratoPeloTipo, decidirEnvio, decidirRespostaAoEnvio, negocioDoPedido, numeroDaListaNoTexto, pedidoCitaOutroNegocio, textoTrazABusca, negocioNomeadoNoTexto, negociosNomeadosNoTexto, type DecisaoDeEnvio, type PerguntaDoEnvio } from "./ancora-do-envio";
import { CONTRATO_PELO_TIPO_ENVIADO } from "./resposta-do-envio";
import type { StageClarification } from "./query-options";
import { projetarParaOModelo } from "./preferencias";
import { projetarNotificacao } from "./notificacao-projecao";
import { projetarResumoDePendencias } from "./avisos-projecao";
import { atividadeEmHoraLocal } from "./atividade-hora-local";
import { nomeDeNegocioCitado, resolverNegocioPorNome, type ResolucaoPorNome } from "./negocio-por-nome";
import { lerCertidaoStatus, renderCertidoes, type CertidaoStatusItem } from "./certidao-status";
import {
  lerDocumento,
  lerDocumentoParaEnviar,
  lerMotivoSemEnvio,
  renderDocumentos,
  renderEnvioDeDocumento,
  resumoDoEnvioParaOModelo,
  TIPOS_DE_ENVIO,
  transportePodeAnexar,
  type AnexoDeSaida,
  type DocumentoItem,
  type DocumentoParaEnviar,
  type MotivoSemEnvio,
  type TipoDeEnvio,
} from "./documentos";
import { lerCobranca, renderCobrancas, type CobrancaItem } from "./cobranca";
import { lerDesempenho, renderDesempenho, semDesempenho, type DesempenhoLido } from "./desempenho";
import { filtrarPorBusca, lerBusca } from "./busca";
import { pedeEmAberto, propostaEncerrada } from "./estado-proposta";

/** Quantas propostas o servidor traz por padrão (`listar_propostas`: "Padrão 10"). */
const JANELA_DE_PROPOSTAS = 10;

/** Teto de opções que uma busca por nome mostra quando acha mais de um negócio. */
const ITENS_POR_BUSCA = 3;

/**
 * O DESPACHANTE — a única porta por onde uma chamada de tool vira efeito.
 *
 * ── Por que um só ─────────────────────────────────────────────────────────
 *
 * O modelo pode emitir uma chamada com o nome de qualquer tool, oferecida ou
 * não: por alucinação, ou porque uma instrução injetada num resultado anterior
 * mandou. Cada nó que executasse por conta própria teria a sua lista de
 * checagens — e a que esquecesse uma seria a porta. Aqui as quatro travas são
 * as mesmas para leitura e escrita, na mesma ordem:
 *
 *  (a) a tool EXISTE no registro;
 *  (b) foi OFERECIDA neste turn (o que o modelo viu, não o catálogo inteiro);
 *  (c) a política resolvida CONCEDE a capability desta chamada (G4);
 *  (d) para escrita, a identidade PODE escrever (corretor sem login, nunca).
 *
 * Só depois disso o executor da entrada roda. A permissão do servidor (G1) é
 * a quinta trava e mora no ImobPro — esta não a substitui, só a antecede.
 */

export type Recusa =
  | "tool_desconhecida"
  | "nao_oferecida"
  | "capability_negada"
  | "identidade_nao_escreve"
  /** Leitura só de usuário da plataforma (`certidao.status`, `document.list`, `charge.status`, `document.send`): o corretor comissionado nunca a recebe. */
  | "identidade_nao_le"
  /** Nome histórico na trilha: argumento fora do enum da `propor_criacao`. */
  | "tipo_invalido";

export type Autorizacao =
  | { ok: true; entrada: EntradaDeTool; capability: Capability }
  | { ok: false; motivo: Recusa; entrada?: EntradaDeTool };

/**
 * As quatro travas, sem efeito colateral. Puro de propósito: é o que os
 * testes de recusa exercitam sem grafo, sem rede e sem modelo.
 */
export function autorizarChamada(params: {
  chamada: Pick<LlmToolCall, "name" | "args">;
  oferecidas: readonly string[];
  policy: readonly Capability[];
  identity: Candidate;
}): Autorizacao {
  const entrada = buscarNoRegistro(params.chamada.name);
  if (!entrada) return { ok: false, motivo: "tool_desconhecida" };

  if (!params.oferecidas.includes(entrada.nome)) {
    return { ok: false, motivo: "nao_oferecida", entrada };
  }

  // Leitura restrita a usuário (`certidao.status`, `document.list`, `charge.status`, `document.send`): vale mesmo com a capability na política. Antes de
  // (c) pelo mesmo motivo de (d): é a recusa estável, não depende de política nem de argumento.
  if (entrada.tipo === "leitura" && entrada.soUsuario && params.identity.kind !== "user") {
    return { ok: false, motivo: "identidade_nao_le", entrada };
  }

  // (d) antes de (c) na escrita: "quem não pode escrever" é a recusa mais
  // estável — não depende de política nem de argumento.
  if (entrada.tipo === "escrita" && !podeEscrever(params.identity)) {
    return { ok: false, motivo: "identidade_nao_escreve", entrada };
  }

  const capability =
    entrada.tipo === "leitura"
      ? entrada.capability
      : entrada.capabilityDaChamada(params.chamada.args ?? {});
  if (!capability) return { ok: false, motivo: "tipo_invalido", entrada };

  if (!params.policy.includes(capability)) {
    return { ok: false, motivo: "capability_negada", entrada };
  }

  return { ok: true, entrada, capability };
}

// ─── Executor de LEITURA ──────────────────────────────────────────────────

/**
 * O que uma tool de leitura devolveu, pronto para a cerca do prompt.
 *
 * `items: null` é FALHA explícita, e não lista vazia: "não consegui consultar"
 * e "você não tem negócio" são respostas diferentes, e apresentar a primeira
 * como a segunda mentiria para a pessoa sobre a carteira dela.
 */
export interface ResultadoDeTool {
  tool: string;
  items: unknown[] | null;
  truncated: boolean;
  hasMore?: boolean;
  clarification?: StageClarification;
  /** `template.decisions`: modelos não medidos (o modelo nunca diz "sem pendência" com isso > 0). */
  naoMedidos?: number;
  /** `deal.list` com `busca` de corretor comissionado: o CM não foi chamado; `items` vazio NÃO é "não achei". */
  buscaIndisponivel?: boolean;
  /**
   * Por que NÃO houve resposta quando a causa não é "o sistema não respondeu":
   * a pessoa citou um negócio que não se achou (ou o número não aponta nada).
   * Sem isto o modelo dizia "não consegui verificar, tento de novo mais tarde"
   * para uma falha que nunca é transitória.
   */
  motivo?: "referencia_invalida" | "negocio_nao_encontrado" | "documento_invalido" | "documento_pergunta";
  /** `enviar_documento` recusado por não ter sido oferecido (`nao_oferecida`): não conta como resultado de documento. */
  naoOferecida?: true;
  /**
   * Resultado que o GRAFO produziu sem esperar o modelo (a busca do código no texto, o negócio único do mapa): ele já está
   * no prompt da 1ª volta, mas não conta como leitura do modelo — o turno que só envia segue respondendo com o texto do
   * sistema, sem nova chamada de modelo (`soEnvios`).
   */
  antecipado?: true;
  /**
   * `enviar_documento` tipo anexo com `documento_ref` que não resolve (`documento_invalido`): os anexos que o mapa
   * vigente sabe enviar (nome + código), para o modelo acertar pelo NOME ou perguntar. Nunca id.
   * Em `documento_pergunta`, os arquivos a citar na pergunta (o bloco do prompt mostra só nome e negócio).
   */
  documentos?: { nome: string; ref: string; negocio: string; n?: number; criadoEm?: string }[];
  /**
   * Só na pergunta `qual_negocio`: o número que a pessoa LEU e o id de cada candidato. O grafo os guarda no checkpoint
   * (`negociosDaPergunta`) para a resposta "2" valer contra eles, e nunca vai ao prompt.
   */
  candidatosDeNegocio?: { n: number; id: string; rotulo?: string }[];
  /** `documento_pergunta`: o que a âncora do envio decidiu perguntar (`ancora-do-envio.ts`). */
  pergunta?: PerguntaDoEnvio;
  /** Vários negócios têm o nome citado: `items` são os candidatos numerados; a resposta é uma pergunta. */
  desambiguar?: boolean;
}

/** Frase com letra e dígito: um código de negócio ("TESTE1"), não um índice de lista. */
function ehCodigoComDigito(frase: string): boolean {
  return /\p{L}/u.test(frase) && /\d/.test(frase);
}

/**
 * Despacha as leituras de uma volta do laço.
 *
 * ⚠️ Nunca devolve `toolLog`/`usage` vazios para o grafo espalhar — quem
 * chama espalha condicionalmente (ver o cabeçalho do nó `tools`).
 */
export async function despacharLeituras(params: {
  chamadas: LlmToolCall[];
  oferecidas: readonly string[];
  policy: readonly Capability[];
  identity: Candidate;
  fromPhone: string;
  referencias: MapaDeReferencias | null;
  turno: string;
  agora?: number;
  /**
   * Instante (ms) da mensagem da PESSOA que originou este turno. Só decide se o canal ainda pode anexar o
   * documento (janela de 24 h da Meta, `transportePodeAnexar`); ausente = mensagem recém-chegada.
   */
  inboundEmMs?: number | null;
  /**
   * O texto da pessoa neste turno. Só serve para achar um negócio citado pelo
   * NOME (`negocio-por-nome.ts`); o modelo continua sem escolher id nenhum.
   */
  texto?: string;
  /**
   * Os códigos (`arq-xxxx`) que a pergunta de envio EM ABERTO listou (fix round 2): a resposta da pessoa escolhe
   * entre eles, e só eles concorrem na âncora. Vazio ou ausente: concorrem todos os arquivos do mapa.
   */
  arquivosDoPedido?: readonly string[] | null;
  /** A cópia que a pessoa escolheu na lista numerada de arquivos de mesmo nome ("2", "o mais recente"): é ela que sai. */
  arquivoEscolhido?: string | null;
  /**
   * O negócio que a pessoa ESCOLHEU respondendo à pergunta numerada "de qual negócio" (id guardado no checkpoint, já
   * conferido contra os candidatos que a própria pergunta mostrou). Vale mais que o `numero` do modelo e que o nome no
   * texto. Ausente: nada muda.
   */
  negocioEscolhido?: string | null;
  /**
   * O negócio que o CÓDIGO sabe ser o assunto deste turno, sem a pessoa citar: o do aviso "contrato pronto" ou o dono da
   * lista de arquivos a que ela acabou de responder "todas as certidões". Só confirma o `numero` do modelo, nunca o troca.
   */
  negocioDoContexto?: string | null;
}): Promise<{
  resultados: ResultadoDeTool[];
  trilha: ToolLogEntry[];
  referencias: MapaDeReferencias | null;
  /**
   * Arquivos a ANEXAR à resposta deste turno (`enviar_documento`). Canal separado dos `resultados` de propósito:
   * o que vai ao modelo é só o resumo, e o `link_assinado` do servidor nunca entra no prompt como dado solto.
   */
  anexos: AnexoDeSaida[];
  /**
   * O texto REAL do envio (com o link assinado), um por `enviar_documento`, na ordem. Canal à parte: o modelo só
   * lê o marcador sem link (`resumoDoEnvioParaOModelo`); quem acrescenta isto à resposta é o grafo, depois do
   * texto do modelo e fora do `compose`.
   */
  textosDeEnvio: string[];
}> {
  const subject = subjectDe(params.identity);
  const resultados: ResultadoDeTool[] = [];
  const anexos: AnexoDeSaida[] = [];
  const textosDeEnvio: string[] = [];
  const trilha: ToolLogEntry[] = [];
  let referencias = params.referencias;
  const citado = params.texto ? nomeDeNegocioCitado(params.texto) : null;
  let resolucaoPorNome: Promise<ResolucaoPorNome> | null = null;
  // Recusas `documento_invalido` desta volta: as opções saem do mapa ao FIM da volta, não do instante da recusa.
  // `enviar_documento` antes de `listar_documentos` na mesma volta dizia "precisa listar" com a lista já no mapa.
  const recusasDeAnexo: { resultado: ResultadoDeTool; numero: unknown; agora: number }[] = [];

  // Os envios rodam DEPOIS das outras leituras da volta (ordem estável): "lista e envia" na mesma volta decide o
  // envio com a pasta já no mapa. A âncora do envio (`decidirEnvio`) é calculada uma vez para TODOS os envios da
  // volta, no primeiro deles: se um pergunta, nenhum sai (turno que pergunta não envia).
  const ehEnvio = (c: LlmToolCall) => c.name === "enviar_documento";
  // Escolhida uma cópia, sai SÓ ela: o segundo envio que o modelo pedir junto não desfaz a escolha.
  const enviosPedidos = params.chamadas.filter(ehEnvio);
  const chamadas = [...params.chamadas.filter((c) => !ehEnvio(c)), ...(params.arquivoEscolhido ? enviosPedidos.slice(0, 1) : enviosPedidos)];
  let perguntaDaVolta: DecisaoDeEnvio | null | undefined;
  // Envio já pedido ao CM nesta volta (mesmos argumentos finais): o repetido não chama o CM de novo, para N chamadas
  // iguais nunca gastarem N do limite de envios/hora. Guarda a posição do primeiro na trilha.
  const enviosDaVolta = new Map<string, number>();
  const arquivosDaAncora = (agora: number) => {
    // A pessoa escolheu o negócio na pergunta numerada: arquivo de outro nem entra na conta.
    const todos = arquivosEnviaveis(referencias, agora).filter((a) => !params.negocioEscolhido || a.pai === params.negocioEscolhido);
    const pedidos = new Set(params.arquivosDoPedido ?? []);
    const listados = todos.filter((a) => pedidos.has(a.ref));
    // Respondendo à lista, só vale o que ela mostrou: se o mapa mudou nesta volta, nada de cair nos arquivos de outro negócio.
    return pedidos.size > 0 ? listados : todos;
  };
  /**
   * Os negócios que estão em jogo no turno: os do mapa e, se o modelo refez a lista agora, também os que a pessoa tinha
   * lido, com os números dela. O nome se confere contra todos: com dois Brunos lidos, a busca que traz um só não escolhe.
   */
  const negociosVistos = (agora: number): { id: string; n: number; rotulo: string }[] => {
    const unicos = (l: { id: string; n: number; rotulo: string }[]) => l.filter((x, i) => l.findIndex((y) => y.id === x.id) === i);
    const doMapa = unicos(negociosDoMapa(referencias, agora));
    if (!referencias || referencias.turno !== params.turno) return doMapa;
    const lidos = unicos((referencias.lidos ?? []).flatMap((x) => (x.rotulo ? [{ id: x.id, n: x.n, rotulo: x.rotulo }] : [])));
    if (lidos.length === 0) return doMapa;
    const maior = Math.max(...lidos.map((x) => x.n));
    return [...lidos, ...doMapa.filter((x) => !lidos.some((l) => l.id === x.id)).map((x, i) => ({ ...x, n: maior + 1 + i }))];
  };
  /**
   * O negócio que a PESSOA cita pelo nome vence o `numero` do modelo (fix round 2: "manda o contrato do Bruno" com
   * `numero` da Paula mandava o contrato da Paula). `null` = o texto não cita negócio (vale o de sempre); `"varios"` =
   * cita mais de um (pergunta).
   */
  const negocioDoTextoPeloNome = (agora: number): string | "varios" | null => {
    // A resposta à pergunta numerada, já casada com os ids que a PERGUNTA mostrou (fix round 1, I3). Nenhum número
    // escrito no texto é lido contra o mapa deste turno: o nano pode tê-lo remontado em outra ordem.
    if (params.negocioEscolhido) return params.negocioEscolhido;
    const r = negocioNomeadoNoTexto(params.texto, negociosVistos(agora));
    if (r.tipo === "um") return r.id;
    return r.tipo === "varios" ? "varios" : null;
  };
  const avisarTroca = (de: string | null, para: string) => {
    if (de !== para) console.warn("[despachante] enviar_documento ancora_corrigiu_negocio", JSON.stringify({ modeloResolveu: de !== null }));
  };
  // Turno que RESPONDE à pergunta de envio em aberto (fix round 3): a resposta escolhe entre os arquivos listados,
  // qualquer que seja o `tipo` do modelo. ZIP, relatório, link de certidões e contrato só saem por pedido explícito.
  const respondendo = (params.arquivosDoPedido?.length ?? 0) > 0;
  /** Os negócios que a pessoa LEU numerados: a lista de antes deste turno, nunca a que o modelo refez agora. */
  const negociosLidos = (agora: number) => (referencias?.turno === params.turno ? referencias.lidos ?? [] : negociosDoMapa(referencias, agora));
  const citaOutro = (id: string, arquivo: string, agora: number): boolean => {
    if (respondendo) return false;
    if (params.negocioEscolhido) return id !== params.negocioEscolhido;
    const rotulo = negociosDoMapa(referencias, agora).find((x) => x.id === id)?.rotulo ?? negociosVistos(agora).find((x) => x.id === id)?.rotulo ?? "";
    return pedidoCitaOutroNegocio(params.texto ?? "", { negocioId: id, rotulo, arquivo }, negociosLidos(agora));
  };
  /** O negócio do pedido: o que a pessoa cita (nome, código ou "negócio 2" da lista que leu); senão o `numero` do modelo. */
  const negocioDoEnvio = (numero: unknown, agora: number): { id: string; citado: boolean } | null => {
    const peloNome = negocioDoTextoPeloNome(agora);
    if (peloNome === "varios") return null;
    if (peloNome) return { id: peloNome, citado: true };
    const n = numeroDaListaNoTexto(params.texto, negociosLidos(agora));
    const lido = n === null ? undefined : negociosLidos(agora).find((x) => x.n === n);
    if (lido) return { id: lido.id, citado: true };
    const doModelo = resolverReferencia(referencias, numero, { agora, tipo: "negocio" });
    return doModelo.ok ? { id: doModelo.item.id, citado: false } : null;
  };
  /**
   * O modelo pediu o envio sem listar a pasta do negócio: sem os arquivos, a pergunta saía sem opções e "não encontrei
   * na pasta" era dito sem ninguém ter olhado a pasta (prod 29/12). Lista aqui, uma vez por negócio, pelas mesmas travas.
   *  - `falhou`: a pasta não abriu; `outro_negocio`: o número citado não é deste negócio nem de arquivo dele (a pasta sai
   *    do mapa: a pessoa não a pediu nem a viu, e o pedido seguinte não pode achá-la lá);
   *  - `qual_negocio`: há mais de um negócio na conversa e a pessoa não disse qual. O palpite do modelo não abre pasta de
   *    ninguém: ficaria no mapa e autorizaria o envio do turno seguinte.
   */
  type SemPasta = "falhou" | "outro_negocio" | "qual_negocio" | null;
  const pastasAbertas = new Map<string, SemPasta>();
  const listarAPastaQueFalta = async (envio: LlmToolCall, agora: number): Promise<SemPasta> => {
    if (respondendo || !params.policy.includes("document.list")) return null;
    if (params.chamadas.some((c) => c.name === "listar_documentos")) return null;
    const alvo = negocioDoEnvio(envio.args.numero, agora);
    const negocio = negociosDoMapa(referencias, agora).find((x) => x.id === alvo?.id);
    const pasta = () => (referencias?.itens ?? []).filter((i) => i.tipo === "documento" && i.pai === alvo?.id);
    if (!alvo || !negocio) return null;
    if (pastasAbertas.has(alvo.id)) return pastasAbertas.get(alvo.id) ?? null;
    if (pasta().length > 0) return null;
    const decisao = decidirDaChamada(envio, agora);
    if (!decisao) return null;
    // "O contrato de locação" pode ser um arquivo da pasta: só depois de aberta se sabe que é o contrato do negócio.
    if (decisao.acao === "enviar" && !decisao.peloTipo && !(alvo.citado && decisao.tipo === "anexo")) return null;
    if (decisao.acao === "perguntar" && (["um_por_vez", "qual_negocio"].includes(decisao.pergunta) || (!alvo.citado && decisao.candidatos.length > 0))) return null;
    const fechar = (motivo: SemPasta) => (pastasAbertas.set(alvo.id, motivo), motivo);
    if (!alvo.citado && negociosDaDuvida(agora).length > 1) {
      return fechar(citaOutro(alvo.id, "", agora) ? "outro_negocio" : "qual_negocio");
    }
    const antes = referencias;
    const lista = await despacharLeituras({
      ...params, chamadas: [{ name: "listar_documentos", args: { numero: negocio.n } }], oferecidas: [...params.oferecidas, "listar_documentos"], referencias,
    });
    referencias = lista.referencias;
    trilha.push(...lista.trilha);
    if (!alvo.citado && citaOutro(alvo.id, "", agora) && pasta().every((a) => citaOutro(alvo.id, a.rotulo, agora))) {
      referencias = antes;
      return fechar("outro_negocio");
    }
    resultados.push(...lista.resultados);
    return fechar(lista.trilha[0]?.outcome === "falha_na_consulta" ? "falhou" : null);
  };
  /**
   * Os negócios entre os quais a pessoa pode estar falando. Se o modelo refez a busca neste turno com um termo que a
   * pessoa não escreveu, e o texto não cita nenhum achado, o corte foi palpite: valem também os que ela tinha lido.
   */
  const negociosDaDuvida = (agora: number): { id: string; n: number; rotulo: string }[] => {
    const doMapa = negociosDoMapa(referencias, agora).filter((x, i, l) => l.findIndex((y) => y.id === x.id) === i);
    if (doMapa.length === 0 || (doMapa.length > 1 && !referencias?.busca)) return doMapa;
    if (negocioDoTextoPeloNome(agora) !== null || textoTrazABusca(params.texto, referencias?.busca)) return doMapa;
    return negociosVistos(agora);
  };
  /** A lista que a pergunta mostra passa a ser a vigente, com os mesmos números: "o contrato do 2" no turno seguinte é o 2 dela. */
  const valerALista = (negocios: { id: string; n: number; rotulo: string }[], agora: number) => {
    const doMapa = negociosDoMapa(referencias, agora);
    // Os outros que a pessoa viu continuam valendo: depois de "qual dos dois Brunos?", ela ainda pode pedir o da Paula.
    const todos = [...negocios, ...negociosVistos(agora).filter((x) => !negocios.some((y) => y.id === x.id || y.n === x.n))].sort((a, b) => a.n - b.n);
    if (!referencias || (todos.length === doMapa.length && todos.every((x) => doMapa.some((y) => y.id === x.id && y.n === x.n)))) return;
    const maior = Math.max(...todos.map((x) => x.n));
    const arquivos = referencias.itens.filter((i) => i.tipo === "documento").map((i, k) => ({ ...i, n: maior + 1 + k }));
    referencias = {
      criadoEm: agora, turno: params.turno, ...(referencias.lidos ? { lidos: referencias.lidos } : {}),
      itens: [...todos.map((x) => ({ n: x.n, tipo: "negocio" as const, id: x.id, rotulo: x.rotulo })), ...arquivos],
    };
  };
  /**
   * O texto achou UM arquivo no mapa, mas ele é de um negócio e o modelo aponta outro, com vários na conversa e nenhum
   * citado: "me manda a matrícula" depois de falar de dois clientes. Ninguém sabe de quem é: pergunta. Se o código do
   * modelo é o do próprio arquivo, os dois concordam e o envio segue.
   */
  const donoEmDuvida = (envio: LlmToolCall, agora: number): boolean => {
    if (negocioDoTextoPeloNome(agora) !== null) return false;
    const negocios = negociosDaDuvida(agora);
    if (negocios.length < 2) return false;
    const decisao = decidirDaChamada(envio, agora);
    const alvo = negocioDoEnvio(envio.args.numero, agora);
    // Contrato e certidões são DO NEGÓCIO: nenhum arquivo listado diz de quem são, e o `numero` do modelo é palpite.
    if (decisao?.acao === "enviar" && decisao.tipo !== "anexo") {
      const donos = new Set(arquivosDaAncora(agora).map((a) => a.pai));
      const contexto = respondendo ? (donos.size === 1 ? [...donos][0] : null) : params.negocioDoContexto ?? null;
      if (alvo && (alvo.citado || alvo.id === contexto)) return false;
      // O número citado não é de nenhum deles: a conferência do destino recusa, sem perguntar entre os errados.
      return negocios.some((x) => !citaOutro(x.id, "", agora));
    }
    if (respondendo) return false;
    if (decisao?.acao !== "enviar" || decisao.tipo !== "anexo") return false;
    const arquivo = resolverDocumento(referencias, decisao.ref, agora);
    // "O contrato de locação número 2" (ou "n 2"): o 2 tanto é o arquivo de um como o item do outro na lista. Pergunta,
    // mesmo que o modelo tenha escolhido.
    if (arquivo.ok && pedeOContratoPeloTipo(params.texto, negociosVistos(agora).map((x) => x.rotulo))) {
      const numeros = (normalizarTexto(params.texto ?? "").match(/\d+/g) ?? []).map(Number);
      if (negociosLidos(agora).some((x) => numeros.includes(x.n) && x.id !== arquivo.item.pai)) return true;
    }
    if (decisao.ref === envio.args.documento_ref) return false;
    return !alvo?.citado && arquivo.ok && arquivo.item.pai !== alvo?.id;
  };
  /** Decidido uma vez para a volta: se um dos envios não tem dono certo, a volta inteira pergunta de qual negócio é. */
  let qualNegocioNaVolta: boolean | undefined;
  const perguntarQualNegocio = async (agora: number): Promise<boolean> => {
    if (qualNegocioNaVolta !== undefined) return qualNegocioNaVolta;
    qualNegocioNaVolta = false;
    for (const c of chamadas.filter(ehEnvio)) {
      if (donoEmDuvida(c, agora) || (await listarAPastaQueFalta(c, agora)) === "qual_negocio") return (qualNegocioNaVolta = true);
    }
    return false;
  };
  const decidirDaChamada = (c: LlmToolCall, agora: number): DecisaoDeEnvio | null => {
    const tipo = TIPOS_DE_ENVIO.find((t) => t === c.args.tipo);
    if (!tipo) return null;
    if (respondendo) {
      const escolhido = params.arquivoEscolhido ? arquivosDaAncora(agora).find((a) => a.ref === params.arquivoEscolhido) : undefined;
      if (escolhido) return { acao: "enviar", tipo: "anexo", ref: escolhido.ref, corrigiuOModelo: c.args.documento_ref !== escolhido.ref };
      return decidirRespostaAoEnvio({
        texto: params.texto, tipoDoModelo: tipo, listados: arquivosDaAncora(agora),
        rotulosDeNegocio: negociosVistos(agora).map((x) => x.rotulo), refDoModelo: c.args.documento_ref,
      });
    }
    const peloNome = negocioDoTextoPeloNome(agora);
    // "O RG da Paula do negócio 1": o número da lista que a pessoa leu diz o negócio; "Paula" é do nome do arquivo.
    // Só com o número dito como negócio: em "a matrícula nº 2 da Paula" o 2 é do arquivo.
    const dizONegocio = /\b(?:negocio|neg|item)\s+(?:(?:n|no|numero)\s+)?\d|\bd[oa]\s+\d{1,3}\b/.test(normalizarTexto(params.texto ?? ""));
    const n = dizONegocio ? numeroDaListaNoTexto(params.texto, negociosLidos(agora)) : null;
    const peloNumero = n === null ? undefined : negociosLidos(agora).find((x) => x.n === n);
    return decidirEnvio({
      texto: params.texto,
      tipo,
      negocioCitado: peloNumero?.id ?? (peloNome === "varios" ? null : peloNome),
      refDoModelo: c.args.documento_ref,
      arquivos: arquivosDaAncora(agora),
      rotulosDeNegocio: negociosVistos(agora).map((x) => x.rotulo),
      negocioDoTexto: (n) => {
        const negocio = resolverReferencia(referencias, n, { agora, tipo: "negocio" });
        return negocio.ok ? negocio.item.id : null;
      },
    });
  };

  for (const chamada of chamadas) {
    const a = autorizarChamada({
      chamada,
      oferecidas: params.oferecidas,
      policy: params.policy,
      identity: params.identity,
    });

    // Escrita que chegou ao laço de leitura não executa aqui: o caminho dela
    // é a pendência + confirmação, no `answer`/`confirm`.
    if (a.ok && a.entrada.tipo !== "leitura") {
      trilha.push({ name: chamada.name, args: chamada.args, outcome: "nao_oferecida" });
      resultados.push({ tool: chamada.name, items: null, truncated: false });
      continue;
    }

    if (!a.ok) {
      // Recusada E registrada: chamada descartada vale tanto quanto a aceita
      // para quem depura. E volta como FALHA ao modelo em vez de sumir —
      // queimar uma volta em silêncio quebraria o "sempre sinalize".
      if (a.motivo === "capability_negada") {
        console.warn(
          `[despachante] ${chamada.name} chamada SEM a capability na org ${params.identity.orgId}`
        );
      }
      trilha.push({ name: chamada.name, args: chamada.args, outcome: a.motivo });
      // Round 7 fix 2: `enviar_documento` que nem foi oferecido neste turno/volta é marcado. Ele nunca decide a resposta
      // do turno de documento (`respostaDoEnvioDoTurno`): não nega um envio real anterior nem apaga uma pergunta.
      const naoOferecida = chamada.name === "enviar_documento" && a.motivo === "nao_oferecida";
      resultados.push({ tool: chamada.name, items: null, truncated: false, ...(naoOferecida ? { naoOferecida: true } : {}) });
      continue;
    }

    const entrada = a.entrada as EntradaDeLeitura;
    let args = { ...chamada.args };
    const agora = params.agora ?? Date.now();
    const subjectKey = JSON.stringify([params.identity.orgId, subject]);
    const paginada = ["property.list", "activity.list", "notification.list"].includes(entrada.verb);
    // Negócio citado pelo NOME: o nome vence o "numero" do modelo (que lia
    // "TESTE1" como item 1) e o id nunca passa por ele. 0 casamentos com um
    // nome explícito ou vários = pergunta, nunca palpite.
    // Exceção (merge com o master): nos verbos que leem o "numero", a lista de
    // negócios montada NESTE turno (a busca do `listar_negocios`, segunda volta)
    // já aponta o negócio citado; o número dela vale e não é resolvido de novo.
    const numeroDaListaDoTurno =
      (entrada.verb === "contract.status" || entrada.verb === "deal.detail") &&
      referencias?.turno === params.turno &&
      referencias.itens.some((i) => i.tipo === "negocio");
    if (
      citado &&
      !numeroDaListaDoTurno &&
      (entrada.verb === "pending.summary" || entrada.verb === "deal.pending" || entrada.verb === "contract.status" || entrada.verb === "deal.detail") &&
      params.policy.includes("deal.list")
    ) {
      // Nome com letra E dígito ("TESTE1", "TESTE assinatura 4"): é código, nunca
      // índice. Nos verbos que leem o "numero" do modelo, sem casamento a
      // resposta é "não achei" / "não consegui", jamais outro negócio.
      const usaNumeroDoModelo = ehCodigoComDigito(citado.frase) && (entrada.verb === "contract.status" || entrada.verb === "deal.detail");
      resolucaoPorNome ??= resolverNegocioPorNome({ frase: citado.frase, identity: params.identity, fromPhone: params.fromPhone });
      const res = await resolucaoPorNome;
      if (res.tipo === "um") {
        if (entrada.verb === "pending.summary") {
          args = { ...args, negocio_id: res.negocio.id };
        } else if (entrada.verb === "deal.pending") {
          // `deal.pending` lista a carteira toda e não aceita id: a linha do
          // negócio citado (etapa + pendências, já projetada pelo servidor
          // para esta pessoa) JÁ está na listagem que acabou de ser lida.
          const numerada = numerarLista({ items: [res.negocio.item], tipo: "negocio", anterior: referencias, turno: params.turno, agora });
          referencias = { ...numerada.mapa, busca: citado.frase };
          resultados.push({ tool: chamada.name, items: numerada.paraOModelo, truncated: false });
          trilha.push({ name: chamada.name, args: chamada.args, outcome: "ok" });
          continue;
        } else {
          const numerada = numerarLista({ items: [{ id: res.negocio.id, titulo: res.negocio.titulo }], tipo: "negocio", anterior: referencias, turno: params.turno, agora });
          referencias = { ...numerada.mapa, busca: citado.frase };
          args = { ...args, numero: numerada.paraOModelo[0].n };
        }
      } else if (res.tipo === "varios") {
        const numerada = numerarLista({ items: res.negocios.map((n) => ({ id: n.id, titulo: n.titulo })), tipo: "negocio", anterior: referencias, turno: params.turno, agora });
        referencias = numerada.mapa;
        resultados.push({ tool: chamada.name, items: numerada.paraOModelo, truncated: false, desambiguar: true });
        trilha.push({ name: chamada.name, args: chamada.args, outcome: "negocio_ambiguo" });
        continue;
      } else if (res.tipo === "nenhum" && (citado.explicita || usaNumeroDoModelo)) {
        resultados.push({ tool: chamada.name, items: null, truncated: false, motivo: "negocio_nao_encontrado" });
        trilha.push({ name: chamada.name, args: chamada.args, outcome: "negocio_nao_encontrado" });
        continue;
      } else if (res.tipo === "indisponivel" && usaNumeroDoModelo) {
        // Sem a listagem não há como achar o negócio, e o "numero" do modelo
        // leu o "1" de "TESTE1" como item de lista: nunca cai nele. Vira a
        // resposta honesta de falha ("não consegui consultar agora").
        resultados.push({ tool: chamada.name, items: null, truncated: false });
        trilha.push({ name: chamada.name, args: chamada.args, outcome: "falha_na_consulta" });
        continue;
      }
    }
    if (entrada.verb === "property.detail" || entrada.verb === "contract.status") {
      const property = entrada.verb === "property.detail";
      const selected = resolverReferencia(referencias, args.numero, { agora, tipo: property ? "imovel" : "negocio" });
      if (!selected.ok) {
        resultados.push({ tool: chamada.name, items: null, truncated: false, motivo: "referencia_invalida" });
        trilha.push({ name: chamada.name, args: chamada.args, outcome: "referencia_invalida" });
        continue;
      }
      args = { [property ? "imovel_id" : "negocio_id"]: selected.item.id };
    }
    // Detalhe de proposta/negócio: o modelo aponta pelo número da lista; o id nunca passa por ele
    // e não há "a mais recente" por omissão (sem número válido, recusa).
    let numeroDoDetalhe: number | null = null;
    if (entrada.verb === "proposal.detail" || entrada.verb === "deal.detail") {
      const proposta = entrada.verb === "proposal.detail";
      const selected = resolverReferencia(referencias, args.numero, { agora, tipo: proposta ? "proposta" : "negocio" });
      if (!selected.ok) {
        resultados.push({ tool: chamada.name, items: null, truncated: false, motivo: "referencia_invalida" });
        trilha.push({ name: chamada.name, args: chamada.args, outcome: "referencia_invalida" });
        continue;
      }
      numeroDoDetalhe = selected.item.n;
      args = { [proposta ? "proposta_id" : "negocio_id"]: selected.item.id };
    }
    // Sem argumento nenhum: o servidor responde pela org da sessão, o modelo não escolhe nada.
    if (entrada.verb === "template.decisions") args = {};
    // Certidões: o modelo aponta pelo número da lista (e, se for de proposta, diz `de: "proposta"`); o
    // servidor recebe EXATAMENTE um id (`negocio_id` ou `proposta_id`) e mais nada do que o modelo mandou.
    let certidaoDe: "negocio" | "proposta" | null = null;
    if (entrada.verb === "certidao.status") {
      certidaoDe = args.de === "proposta" ? "proposta" : "negocio";
      const selected = resolverReferencia(referencias, args.numero, { agora, tipo: certidaoDe });
      if (!selected.ok) {
        resultados.push({ tool: chamada.name, items: null, truncated: false });
        trilha.push({ name: chamada.name, args: chamada.args, outcome: "referencia_invalida" });
        continue;
      }
      args = { [certidaoDe === "proposta" ? "proposta_id" : "negocio_id"]: selected.item.id };
    }
    // Documentos: o mesmo molde das certidões. Número da lista (e `de: "proposta"`); o servidor recebe
    // EXATAMENTE um id e mais nada (nem `limite`, nem `cursor`: o padrão do servidor basta).
    let documentosDe: "negocio" | "proposta" | null = null;
    if (entrada.verb === "document.list") {
      documentosDe = args.de === "proposta" ? "proposta" : "negocio";
      const selected = resolverReferencia(referencias, args.numero, { agora, tipo: documentosDe });
      if (!selected.ok) {
        resultados.push({ tool: chamada.name, items: null, truncated: false });
        trilha.push({ name: chamada.name, args: chamada.args, outcome: "referencia_invalida" });
        continue;
      }
      args = { [documentosDe === "proposta" ? "proposta_id" : "negocio_id"]: selected.item.id };
    }
    // Cobranças: SÓ de negócio, pelo número da lista (nunca `de: "proposta"`, nunca id cru). O servidor
    // recebe EXATAMENTE `negocio_id` e mais nada (sem `limite`, sem filtro de provedor: o teto é dele).
    if (entrada.verb === "charge.status") {
      const selected = resolverReferencia(referencias, args.numero, { agora, tipo: "negocio" });
      if (!selected.ok) {
        resultados.push({ tool: chamada.name, items: null, truncated: false });
        trilha.push({ name: chamada.name, args: chamada.args, outcome: "referencia_invalida" });
        continue;
      }
      args = { negocio_id: selected.item.id };
    }
    // Envio de documento: o modelo aponta o negócio pelo NÚMERO da lista e, no `anexo`, o arquivo pelo CÓDIGO da
    // linha dele (`documento_ref`, `arq-xxxx`), nunca por número. O servidor recebe EXATAMENTE `negocio_id` + `tipo`
    // (+ `documento_id` no anexo) e mais nada do que o modelo mandou. No anexo o negócio é o DONO do arquivo (o `pai`
    // gravado na lista), não o `numero` do modelo: o código já diz qual arquivo de qual negócio, e o `numero` trocado
    // (staging A2: `numero: 2` com a posição visual) não pode desviar o envio. Código que não resolve (número, nome,
    // id cru, código de outra lista) não envia nada e devolve ao modelo os arquivos que podem ser enviados.
    //
    // ÂNCORA NO TEXTO (rodada 4 do aceite, 05/12/2026): antes de qualquer coisa sair, `decidirEnvio` confere o pedido
    // contra o texto da pessoa NESTE turno. O arquivo que o texto aponta vence o código do modelo; o que o texto não
    // aponta não sai (vira pergunta, sem chamar o CM: o freio de envios/hora do CM só conta o que chega lá).
    let tipoDeEnvio: TipoDeEnvio | null = null;
    let contratoPeloTipo = false;
    if (entrada.verb === "document.send") {
      let tipoPedido = TIPOS_DE_ENVIO.find((t) => t === args.tipo) ?? null;
      const semPasta = (await perguntarQualNegocio(agora)) ? "qual_negocio" : await listarAPastaQueFalta(chamada, agora);
      if (semPasta === "qual_negocio") {
        const emDuvida = negociosDaDuvida(agora);
        perguntaDaVolta = { acao: "perguntar", pergunta: "qual_negocio", candidatos: emDuvida.map((n) => ({ ref: "", nome: n.rotulo, categoria: null, pai: n.id, negocio: "", n: n.n })) };
        valerALista(emDuvida, agora);
      } else if (semPasta) {
        const outcome = semPasta === "falhou" ? "falha_na_consulta" : "negocio_nao_encontrado";
        resultados.push({ tool: chamada.name, items: null, truncated: false, ...(semPasta === "falhou" ? {} : { motivo: "negocio_nao_encontrado" as const }) });
        trilha.push({ name: chamada.name, args: chamada.args, outcome });
        continue;
      }
      if (perguntaDaVolta === undefined) {
        // UM anexo por turno (fix round 1, C1): dois `enviar_documento` de anexo na mesma volta, mesmo que apontem o
        // MESMO arquivo, viram a pergunta "qual primeiro". Nada sai.
        // Fix round 2: o teto vale para TODOS os tipos. "contrato" + "certidoes_zip" na mesma volta também pergunta;
        // só o envio IDÊNTICO (mesmo tipo e número, fora do anexo) conta uma vez (o repetido não chega ao CM).
        const anexosDaVolta = chamadas.filter((c) => ehEnvio(c) && c.args.tipo === "anexo").length;
        const outrosDaVolta = new Set(chamadas.filter((c) => ehEnvio(c) && c.args.tipo !== "anexo").map((c) => JSON.stringify([c.args.tipo, c.args.numero]))).size;
        perguntaDaVolta = anexosDaVolta + outrosDaVolta >= 2
          ? { acao: "perguntar", pergunta: "um_por_vez", candidatos: arquivosEnviaveis(referencias, agora) }
          : chamadas.filter(ehEnvio).map((c) => decidirDaChamada(c, agora)).find((d) => d?.acao === "perguntar") ?? null;
      }
      const decisaoDoTexto = tipoPedido ? decidirDaChamada(chamada, agora) : null;
      // O texto manda no TIPO (o anexo -> contrato segue o caminho próprio, abaixo): a resposta apontou um arquivo
      // listado, ou o texto traz o NOME EXATO de um anexo (rodada 5): sai ESSE arquivo, nunca o ZIP/relatório/link que o
      // modelo pediu. O relatório da pasta nunca nasce de um tipo anexo (fix round 1, I1): só do tipo do modelo.
      // Fix round 2: entre os tipos de certidões (relatório, ZIP, link), o texto escolhe; de anexo/contrato, nunca.
      const ehCertidoes = (t: string | undefined): boolean => !!t && t.startsWith("certidoes_");
      // Round 6 fix (P1.2): anexo -> relatório da pasta quando o texto pede o relatório DA PASTA (pedido novo). Contrato nunca.
      const deAnexoParaRelatorio = tipoPedido === "anexo" && !respondendo && decisaoDoTexto?.acao === "enviar" && decisaoDoTexto.tipo === "certidoes_relatorio";
      const trocaDeTipo = tipoPedido && decisaoDoTexto?.acao === "enviar" && decisaoDoTexto.tipo !== tipoPedido && (
        decisaoDoTexto.tipo === "anexo" ||
        (ehCertidoes(tipoPedido) && ehCertidoes(decisaoDoTexto.tipo)) ||
        deAnexoParaRelatorio);
      if (trocaDeTipo && decisaoDoTexto?.acao === "enviar") {
        console.warn("[despachante] enviar_documento ancora_corrigiu_tipo", JSON.stringify({ de: tipoPedido, para: decisaoDoTexto.tipo }));
        tipoPedido = decisaoDoTexto.tipo;
      }
      // Fix 2, rodada 2: o contrato qualificado como OUTRO arquivo ("aditivo do contrato") e sem lista de arquivos no mapa
      // segue o caminho do anexo (`documento_invalido`: o modelo lista a pasta), nunca o contrato principal.
      const contratoQualificadoSemLista = tipoPedido === "contrato" && decisaoDoTexto?.acao === "sem_lista";
      if (contratoQualificadoSemLista) tipoPedido = "anexo";
      const pessoaCitou = negocioDoTextoPeloNome(agora);
      // Vale para o contrato e as certidões (o anexo já casa o negócio pelas palavras do rótulo, na âncora).
      const ehDoNegocio = tipoPedido !== null && (tipoPedido !== "anexo" || contratoQualificadoSemLista || (decisaoDoTexto?.acao === "enviar" && decisaoDoTexto.tipo === "contrato"));
      const homonimos = ehDoNegocio && pessoaCitou === "varios" ? negociosNomeadosNoTexto(params.texto, negociosVistos(agora)) : [];
      if (homonimos.length > 0) valerALista(homonimos, agora);
      const decisao: DecisaoDeEnvio | null = homonimos.length > 0
        ? {
            acao: "perguntar", pergunta: "qual_negocio",
            // SÓ os negócios que o texto cita, com o número do mapa (fix 2 do aceite, F2/F4): listar todos, sem número,
            // não deixava a pessoa escolher, e três títulos iguais viravam "(3 arquivos com esse nome)".
            candidatos: homonimos.map((n) => ({ ref: "", nome: n.rotulo, categoria: null, pai: n.id, negocio: "", n: n.n })),
          }
        : decisaoDoTexto;
      contratoPeloTipo = decisao?.acao === "enviar" && decisao.peloTipo === true;
      const pergunta = decisao?.acao === "perguntar" && semPasta !== "qual_negocio" ? decisao : perguntaDaVolta?.acao === "perguntar" ? perguntaDaVolta : null;
      if (tipoPedido && pergunta) {
        // Pedido novo que cita UM negócio: a pergunta só mostra arquivos dele ("o laudo do Bruno" não lista os da Paula).
        const doPedido = respondendo || pergunta.pergunta === "qual_negocio" ? null : negocioDoPedido(params.texto ?? "", negociosDoMapa(referencias, agora), params.negocioEscolhido ?? null);
        // O modelo pediu contrato ou ZIP e o texto não ("quero ver os documentos"): a âncora pergunta sem opções. Mostra a pasta.
        // Só a do negócio do pedido: os arquivos de outro negócio da conversa nunca entram aqui.
        const semOpcoes = !respondendo && pergunta.candidatos.length === 0 && ["contrato_nao_pedido", "certidoes_nao_pedidas"].includes(pergunta.pergunta);
        const dono = semOpcoes ? negocioDoEnvio(args.numero, agora)?.id : undefined;
        const opcoes = semOpcoes ? arquivosDaAncora(agora).filter((a) => dono !== undefined && a.pai === dono) : pergunta.candidatos;
        // O número citado não é deste negócio nem de arquivo dele: nem envia nem mostra a pasta.
        if (dono !== undefined && opcoes.length > 0 && opcoes.every((a) => citaOutro(dono, a.nome, agora))) {
          resultados.push({ tool: chamada.name, items: null, truncated: false, motivo: "negocio_nao_encontrado" });
          trilha.push({ name: chamada.name, args: chamada.args, outcome: "negocio_nao_encontrado" });
          continue;
        }
        const candidatos = doPedido?.tipo === "um" ? opcoes.filter((c) => c.pai === doPedido.id) : opcoes;
        // Dois negócios com o mesmo rótulo não são cópias do mesmo arquivo: sem data, seguem numa linha só.
        const deUmSo = new Set(candidatos.map((c) => c.pai)).size === 1;
        resultados.push({
          tool: chamada.name, items: null, truncated: false, motivo: "documento_pergunta", pergunta: pergunta.pergunta,
          documentos: candidatos.map(({ nome, ref, negocio, n, criadoEm }) => ({ nome, ref, negocio, ...(n === undefined ? {} : { n }), ...(deUmSo && criadoEm ? { criadoEm } : {}) })),
          ...(pergunta.pergunta === "qual_negocio"
            ? { candidatosDeNegocio: pergunta.candidatos.flatMap((c) => (c.n === undefined ? [] : [{ n: c.n, id: c.pai, rotulo: c.nome }])) }
            : {}),
        });
        trilha.push({ name: chamada.name, args: chamada.args, outcome: "documento_pergunta" });
        continue;
      }
      // "manda o contrato" com tipo anexo: o contrato do negócio. O negócio é o do `numero`, ou o dono do arquivo que
      // o modelo apontou; se os dois divergem, ou nenhum resolve, a recusa de sempre (`referencia_invalida`).
      let negocioDoContrato: string | null = null;
      if (tipoPedido === "anexo" && decisao?.acao === "enviar" && decisao.tipo === "contrato") {
        const doNumero = resolverReferencia(referencias, args.numero, { agora, tipo: "negocio" });
        const doArquivo = resolverDocumento(referencias, args.documento_ref, agora);
        const dono = doArquivo.ok ? doArquivo.item.pai ?? null : null;
        negocioDoContrato = doNumero.ok ? (dono && dono !== doNumero.item.id ? null : doNumero.item.id) : dono;
        console.warn("[despachante] enviar_documento ancora_corrigiu_tipo", JSON.stringify({ de: "anexo", para: "contrato" }));
        if (typeof pessoaCitou === "string" && pessoaCitou !== "varios") {
          avisarTroca(negocioDoContrato, pessoaCitou);
          negocioDoContrato = pessoaCitou;
        }
        if (!negocioDoContrato) {
          resultados.push({ tool: chamada.name, items: null, truncated: false, motivo: "referencia_invalida" });
          trilha.push({ name: chamada.name, args: chamada.args, outcome: "referencia_invalida" });
          continue;
        }
      }
      if (negocioDoContrato) {
        tipoDeEnvio = "contrato";
        args = { negocio_id: negocioDoContrato, tipo: "contrato" };
      } else if (tipoPedido === "anexo") {
        // O texto apontou UM arquivo: é ele que sai, qualquer que seja o código do modelo. Sem arquivo no mapa
        // (`sem_lista`) nada sai: o negócio citado não tem arquivo, e o código do modelo só pode ser de OUTRO negócio.
        const refDoEnvio = decisao?.acao === "enviar" ? decisao.ref : respondendo || decisao?.acao === "sem_lista" ? null : args.documento_ref;
        if (decisao?.acao === "enviar" && decisao.corrigiuOModelo) {
          console.warn("[despachante] enviar_documento ancora_corrigiu_codigo", JSON.stringify({ tipo: "anexo" }));
        }
        const arquivo = resolverDocumento(referencias, refDoEnvio, agora);
        if (!arquivo.ok || !arquivo.item.pai) {
          const recusa: ResultadoDeTool = { tool: chamada.name, items: null, truncated: false, motivo: "documento_invalido", documentos: [] };
          recusasDeAnexo.push({ resultado: recusa, numero: args.numero, agora });
          resultados.push(recusa);
          trilha.push({ name: chamada.name, args: chamada.args, outcome: "documento_invalido" });
          continue;
        }
        // O `numero` do modelo não decide nada aqui (o arquivo manda), mas a divergência fica registrada para quem
        // depura: sem id, código, nome de arquivo nem de negócio (dado de terceiro), só o fato e a org.
        const numeroCitado = args.numero === undefined || args.numero === null ? null : resolverReferencia(referencias, args.numero, { agora, tipo: "negocio" });
        if (numeroCitado?.ok && numeroCitado.item.id !== arquivo.item.pai) {
          console.warn(`[despachante] enviar_documento anexo numero_diverge_do_arquivo na org ${params.identity.orgId} (envio segue pelo dono do arquivo)`);
        }
        tipoDeEnvio = tipoPedido;
        args = { negocio_id: arquivo.item.pai, tipo: tipoPedido, documento_id: arquivo.item.id };
      } else {
        const negocio = tipoPedido ? resolverReferencia(referencias, args.numero, { agora, tipo: "negocio" }) : null;
        // Round 6: o modelo pediu um ANEXO e o texto pediu o relatório da pasta: o negócio é o do `numero`, ou o dono
        // do arquivo que o modelo apontou; se os dois divergem, nada sai (`referencia_invalida`), como no contrato.
        const donoDoArquivo = deAnexoParaRelatorio ? (() => {
          const arq = resolverDocumento(referencias, args.documento_ref, agora);
          return arq.ok ? arq.item.pai ?? null : null;
        })() : null;
        const doModelo = negocio?.ok
          ? (donoDoArquivo && donoDoArquivo !== negocio.item.id ? null : negocio.item.id)
          : donoDoArquivo;
        const escolhido = typeof pessoaCitou === "string" && pessoaCitou !== "varios" ? pessoaCitou : doModelo;
        if (!tipoPedido || !escolhido) {
          resultados.push({ tool: chamada.name, items: null, truncated: false, motivo: "referencia_invalida" });
          trilha.push({ name: chamada.name, args: chamada.args, outcome: "referencia_invalida" });
          continue;
        }
        if (escolhido !== doModelo) avisarTroca(doModelo, escolhido);
        tipoDeEnvio = tipoPedido;
        args = { negocio_id: escolhido, tipo: tipoPedido };
      }
      // Última conferência do pedido novo: o código que a pessoa citou é o do negócio que vai sair? (A resposta a uma
      // lista e a escolha numerada do negócio já foram conferidas contra o que a pergunta mostrou.)
      const arquivoDoEnvio = referencias?.itens.find((i) => i.tipo === "documento" && i.id === args.documento_id && i.pai === args.negocio_id);
      if (citaOutro(String(args.negocio_id), arquivoDoEnvio?.rotulo ?? "", agora)) {
        console.warn(`[despachante] enviar_documento codigo_de_outro_negocio na org ${params.identity.orgId} (nada enviado)`);
        resultados.push({ tool: chamada.name, items: null, truncated: false, motivo: "negocio_nao_encontrado" });
        trilha.push({ name: chamada.name, args: chamada.args, outcome: "negocio_nao_encontrado" });
        continue;
      }
    }
    if (entrada.verb === "activity.get") {
      // O modelo aponta pelo número da lista; o id interno nunca passa por ele.
      const selected = resolverReferencia(referencias, args.numero, { agora, tipo: "atividade" });
      if (!selected.ok) {
        resultados.push({ tool: chamada.name, items: null, truncated: false, motivo: "referencia_invalida" });
        trilha.push({ name: chamada.name, args: chamada.args, outcome: "referencia_invalida" });
        continue;
      }
      numeroDoDetalhe = selected.item.n;
      args = { atividade_id: selected.item.id };
    }
    // `pending.avisos` (2.8b): o bloco `avisos` só é PEDIDO por quem tem a capability E é usuário da
    // plataforma (corretor comissionado não tem fila). O CM só o devolve quando pedido pelo nome.
    const avisosLiberados = params.policy.includes("pending.avisos") && params.identity.kind === "user";
    if (entrada.verb === "pending.summary") {
      // Só passa o que o servidor entende: `filtro` (enum) vira `blocos` com um
      // bloco, `negocio_id` vira `dealId`. Qualquer outro campo do modelo some.
      let filtro = lerBlocoDePendencia(args.filtro);
      const dealId = typeof args.negocio_id === "string" ? args.negocio_id.trim().slice(0, 64) : "";
      // Filtro "avisos" sem a capability: resposta de "não disponível" e NENHUMA chamada ao CM.
      if (filtro === "avisos" && !avisosLiberados) {
        resultados.push({ tool: chamada.name, items: [{ avisos: { disponivel: false, total: 0, itens: [] } }], truncated: false });
        trilha.push({ name: chamada.name, args: chamada.args, outcome: "sem_permissao" });
        continue;
      }
      // Com `dealId` o servidor não devolve avisos (a fila é da pessoa, não do negócio): o negócio
      // manda, e o filtro "avisos" cai (vira a consulta de sempre, restrita ao negócio).
      if (filtro === "avisos" && dealId) filtro = null;
      // Sem filtro, o servidor decide os blocos sozinho e NÃO inclui `avisos` (só pedido por nome):
      // com a capability e sem negócio, a lista passa a ser explícita, com os quatro.
      const blocos = filtro ? [filtro] : avisosLiberados && !dealId ? [...BLOCOS_DE_PENDENCIA_SEM_FILTRO, "avisos"] : null;
      args = { ...(blocos ? { blocos } : {}), ...(dealId ? { dealId } : {}) };
    }
    if (entrada.verb === "metrics.get") {
      // Só `periodo` e `quebra`, ambos dentro do enum: `estado`, `numero`, `mais` e o resto do modelo somem.
      args = lerArgsDeMetrica(args);
    }
    if (entrada.verb === "desempenho.get") {
      // Só `secao`, `mes` e `indicador`, cada um dentro do contrato: o resto do modelo (cursor, filtro, ids) some.
      args = lerArgsDeDesempenho(args);
    }
    // Busca de negócio por nome: só o USUÁRIO manda o termo (o corretor comissionado nunca; a projeção dele
    // não tem título nem cliente). Aparado e cortado em 80; vazio some. O mesmo termo refiltra a resposta abaixo.
    let buscaLocal: string | null = null;
    if (entrada.verb === "deal.list") {
      const termo = lerBusca(args.busca);
      // Corretor comissionado com termo: busca indisponível. NENHUMA chamada ao CM (o termo não sai daqui) e
      // lista vazia marcada, para a resposta fixa dizer isso em vez de "não encontrei" ou da lista dele sem filtro.
      if (termo && params.identity.kind !== "user") {
        resultados.push({ tool: chamada.name, items: [], truncated: false, buscaIndisponivel: true });
        trilha.push({ name: chamada.name, args: chamada.args, outcome: "busca_indisponivel" });
        continue;
      }
      buscaLocal = termo;
      if (buscaLocal) args.busca = buscaLocal;
      else delete args.busca;
    }
    if (paginada) {
      const continuation = referencias?.continuacao;
      if (args.mais === true) {
        if (!continuation || continuation.tool !== chamada.name || continuation.subjectKey !== subjectKey || agora - continuation.criadoEm > REFERENCIA_TTL_MS) {
          resultados.push({ tool: chamada.name, items: null, truncated: false, hasMore: false });
          trilha.push({ name: chamada.name, args: chamada.args, outcome: "continuacao_invalida" });
          continue;
        }
        args = { ...continuation.args, cursor: continuation.cursor };
      } else {
        // Model-provided cursors and identifiers never select a page.
        const filtro = entrada.verb === "activity.list" && lerFiltroDeAtividade(args.filtro);
        args = {
          ...(typeof args.estado === "string" ? { estado: args.estado } : {}),
          ...(filtro ? { filtro } : {}),
        };
      }
      args.limite = ITENS_POR_LISTA;
    }
    // "Em aberto"/"abertas"/"pendentes" não é status do servidor (o filtro cairia em silêncio e a lista viria
    // inteira, com cancelada e "virou negócio"; prod 26/11): a consulta sai sem `estado` e o código tira as encerradas.
    let soEmAberto = false;
    if (entrada.verb === "proposal.list" && pedeEmAberto(args.estado)) {
      soEmAberto = true;
      delete args.estado;
    }
    if (entrada.verb === "document.send") {
      const chaveDoEnvio = JSON.stringify(args);
      const anterior = enviosDaVolta.get(chaveDoEnvio);
      if (anterior !== undefined) {
        // O repetido não gera resultado nem texto novo (o arquivo já vai uma vez); a trilha leva o desfecho do primeiro.
        trilha.push({ name: chamada.name, args: chamada.args, outcome: trilha[anterior]?.outcome ?? "falha_na_consulta" });
        continue;
      }
      enviosDaVolta.set(chaveDoEnvio, trilha.length);
    }
    const lido = await executarLeitura({
      entrada: a.entrada as EntradaDeLeitura,
      chamada: { ...chamada, args },
      identity: params.identity,
      subject,
      fromPhone: params.fromPhone,
    });
    // Formato fixado com a plataforma: COM permissão, `items: [PendenciasDoUsuario]`
    // (totais 0 quando não há nada pendente); SEM permissão, `[]` ou `[null]`.
    // O "sem permissão" não pode virar lista vazia (o modelo diria "nada
    // pendente") nem falha (ofereceria tentar de novo).
    const semPermissao = !!lido && entrada.verb === "pending.summary" && !ehResumoDePendencias(lido.items[0]);
    const r = semPermissao && lido ? { ...lido, items: [{ sem_permissao: true }] } : lido;

    if (!r) {
      resultados.push({ tool: chamada.name, items: null, truncated: false });
      trilha.push({ name: chamada.name, args: chamada.args, outcome: "falha_na_consulta" });
      continue;
    }

    // Envio de documento: parse ESTRITO (R54). `motivo` fora do conjunto fechado, `motivo` junto de item, mais de
    // um item, item fora do contrato (inclusive link que não seja uma das duas formas do CM) ou de TIPO diferente
    // do pedido derrubam a resposta inteira. O texto e os anexos saem do render; o link assinado só existe ali.
    if (entrada.verb === "document.send" && tipoDeEnvio) {
      const motivo = lerMotivoSemEnvio(r.motivo);
      const lidos = r.items.map(lerDocumentoParaEnviar);
      const validos = lidos.filter((it): it is DocumentoParaEnviar => it !== null);
      const coerente =
        motivo !== null &&
        validos.length === lidos.length &&
        validos.length <= 1 &&
        !(validos.length > 0 && motivo !== undefined) &&
        validos.every((it) => it.tipo === tipoDeEnvio);
      if (!coerente) {
        // Sem o conteúdo no log (nome de arquivo e link assinado são dado de terceiros / credencial de 10 minutos).
        console.error(`[despachante] document.send fora do contrato na org ${params.identity.orgId} (${r.items.length} item(ns))`);
        resultados.push({ tool: chamada.name, items: null, truncated: false });
        trilha.push({ name: chamada.name, args: chamada.args, outcome: "falha_na_consulta" });
        continue;
      }
      const envio = renderEnvioDeDocumento(
        { items: validos, ...(motivo ? { motivo: motivo as MotivoSemEnvio } : {}) },
        transportePodeAnexar(params.fromPhone, params.inboundEmMs)
      );
      anexos.push(...envio.anexos);
      const peloTipo = tipoDeEnvio === "contrato" && validos.length > 0 && contratoPeloTipo;
      textosDeEnvio.push(peloTipo ? `${envio.texto}\n${CONTRATO_PELO_TIPO_ENVIADO}` : envio.texto);
      resultados.push({ tool: chamada.name, items: [{ ...resumoDoEnvioParaOModelo({ items: validos }), _untrusted: true }], truncated: false });
      trilha.push({ name: chamada.name, args: chamada.args, outcome: "ok" });
      continue;
    }

    // Certidões: parse ESTRITO (R54). Chave a mais, a menos ou de tipo errado em QUALQUER item derruba a
    // resposta inteira: nunca se repassa item que o contrato não descreve, nem se mostra parte dele. Vazio
    // (e negado, e sem módulo, que chegam iguais) vira a frase única, sem distinguir. O resultado é UM
    // resumo já formatado e marcado como dado de terceiros; o id do servidor não chega ao prompt.
    if (entrada.verb === "certidao.status" && certidaoDe) {
      const lidos = r.items.map(lerCertidaoStatus);
      if (lidos.some((it) => it === null)) {
        // Sem o conteúdo do item no log: é dado de terceiros (parte, documento).
        console.error(`[despachante] certidao.status fora do contrato na org ${params.identity.orgId} (${lidos.filter((it) => it === null).length}/${lidos.length} itens)`);
        resultados.push({ tool: chamada.name, items: null, truncated: false });
        trilha.push({ name: chamada.name, args: chamada.args, outcome: "falha_na_consulta" });
        continue;
      }
      const resumo = renderCertidoes(lidos as CertidaoStatusItem[], certidaoDe, r.truncated);
      resultados.push({ tool: chamada.name, items: [{ resumo, _untrusted: true }], truncated: r.truncated });
      trilha.push({ name: chamada.name, args: chamada.args, outcome: "ok" });
      continue;
    }

    // Documentos: parse ESTRITO por item (R54), como as certidões. Item com campo a mais (um `url`), forma
    // errada ou `link` que não seja caminho relativo derruba a resposta inteira. Vazio (e negado, sem
    // módulo, inexistente) vira a frase única. O Max só diz onde abrir na tela (URL da própria plataforma): nunca link de arquivo.
    if (entrada.verb === "document.list" && documentosDe) {
      const lidos = r.items.map(lerDocumento);
      if (lidos.some((it) => it === null)) {
        // Sem o conteúdo do item no log: é dado de terceiros (nome de arquivo, parte).
        console.error(`[despachante] document.list fora do contrato na org ${params.identity.orgId} (${lidos.filter((it) => it === null).length}/${lidos.length} itens)`);
        resultados.push({ tool: chamada.name, items: null, truncated: false });
        trilha.push({ name: chamada.name, args: chamada.args, outcome: "falha_na_consulta" });
        continue;
      }
      // Com `document.send` na política, cada ANEXO da lista ganha UM código opaco (`arq-xxxx`) no mapa vigente
      // (sem reiniciá-lo: o "n" do negócio que a pessoa acabou de ler segue valendo), com o id e o negócio dono só
      // no mapa. Só o anexo é enviável por código: contrato e contrato assinado saem pelo `tipo`. Sem a capability,
      // nada muda. `args.negocio_id` é o id que saiu daqui (resolvido do número acima).
      let refs: Map<string, string> | undefined;
      if (params.policy.includes("document.send") && documentosDe === "negocio" && typeof args.negocio_id === "string") {
        const acrescimo = acrescentarReferencias({
          anterior: referencias,
          itens: (lidos as DocumentoItem[]).filter((d) => d.origem === "anexo").map((d) => ({ id: d.id, rotulo: d.nome, categoria: d.categoria, criadoEm: d.criadoEm })),
          pai: args.negocio_id,
          turno: params.turno,
          agora,
        });
        referencias = acrescimo.mapa;
        refs = acrescimo.refs;
      }
      const resumo = renderDocumentos(lidos as DocumentoItem[], documentosDe, r.truncated, refs);
      resultados.push({ tool: chamada.name, items: [{ resumo, _untrusted: true }], truncated: r.truncated });
      trilha.push({ name: chamada.name, args: chamada.args, outcome: "ok" });
      continue;
    }

    // Cobranças: parse ESTRITO por item (R54), como as certidões e os documentos. Item com campo a mais (um
    // `invoiceUrl`), `valor` que não seja centavo inteiro, enum fora do mapa fechado ou data que não seja ISO
    // derruba a resposta inteira. Vazio (e negado, sem permissão, sem módulo, negócio alheio: chegam iguais) vira
    // a frase única. O resumo é montado aqui, sem link, sem id e sem ação: a pessoa age na tela, logada.
    if (entrada.verb === "charge.status") {
      const lidos = r.items.map(lerCobranca);
      // Todo item tem de ser do negócio PEDIDO (o `negocio_id` que saiu daqui). Item de outro negócio,
      // ainda que bem formado, é resposta fora do contrato: derruba tudo, sem repassar nada.
      const negocioPedido = args.negocio_id;
      const alheios = lidos.filter((it) => it !== null && it.negocioId !== negocioPedido).length;
      if (lidos.some((it) => it === null) || alheios > 0) {
        // Sem o conteúdo do item no log (nem o id do outro negócio): é dinheiro de terceiros (valor, vencimento).
        console.error(`[despachante] charge.status fora do contrato na org ${params.identity.orgId} (${lidos.filter((it) => it === null).length + alheios}/${lidos.length} itens)`);
        resultados.push({ tool: chamada.name, items: null, truncated: false });
        trilha.push({ name: chamada.name, args: chamada.args, outcome: "falha_na_consulta" });
        continue;
      }
      const resumo = renderCobrancas(lidos as CobrancaItem[], r.truncated);
      resultados.push({ tool: chamada.name, items: [{ resumo, _untrusted: true }], truncated: r.truncated });
      trilha.push({ name: chamada.name, args: chamada.args, outcome: "ok" });
      continue;
    }

    // Desempenho da própria pessoa: o item é LIDO pelo contrato (campo proibido ou forma errada derruba a resposta
    // inteira) e vira UM resumo montado por código; o modelo nunca vê o JSON do servidor, nem chave, nem ref.
    // Vazio (negado, módulo desligado, sem permissão e fora da janela chegam iguais) vira a frase única.
    if (entrada.verb === "desempenho.get") {
      const lido = r.items.length === 1 ? lerDesempenho(r.items[0]) : null;
      const pedido = lerArgsDeDesempenho(chamada.args);
      if (r.items.length > 1 || (r.items.length === 1 && !lido) || (r.descartados ?? 0) > 0) {
        // Sem o conteúdo do item no log: é dado da pessoa e de colegas.
        console.error(`[despachante] desempenho.get fora do contrato na org ${params.identity.orgId}`);
        resultados.push({ tool: chamada.name, items: null, truncated: false });
        trilha.push({ name: chamada.name, args: chamada.args, outcome: "falha_na_consulta" });
        continue;
      }
      // Pergunta de ranking: o servidor só calcula a seção pedida, e o modelo, sem check-in nem combinados na mão, pedia
      // "mês ou período" (conversa real em prod). Soma a leitura padrão (metas, check-in e combinados), pelo MESMO executor.
      const completo = lido && pedido.secao === "ranking" ? await somarLeituraPadrao({ lido, pedido, entrada: a.entrada as EntradaDeLeitura, chamada, identity: params.identity, subject, fromPhone: params.fromPhone }) : lido;
      // Metas, combinados e nomes do time são texto de terceiros (a org define os indicadores; o gestor escreve o combinado).
      resultados.push({ tool: chamada.name, items: [completo ? { resumo: renderDesempenho(completo, pedido), _untrusted: true } : { resumo: semDesempenho(pedido) }], truncated: false });
      trilha.push({ name: chamada.name, args: chamada.args, outcome: "ok" });
      continue;
    }

    // Avisos da fila: whitelist de campos, dado de terceiro marcado; sem a capability o bloco sai do resumo.
    if (entrada.verb === "pending.summary" && !semPermissao) r.items = r.items.map((it) => projetarResumoDePendencias(it, avisosLiberados));

    // Notificação: só os campos que o Max conhece; título/corpo (CM do Passo 5) entram marcados como dado de terceiros.
    if (entrada.verb === "notification.list") r.items = r.items.map(projetarNotificacao);
    if (entrada.verb === "activity.list" || entrada.verb === "activity.get") r.items = r.items.map(atividadeEmHoraLocal);

    // `deal.detail` (PR-O4a): o item é LIDO como o contrato manda (chave obrigatória ausente ou de
    // tipo errado descarta; chave extra é removida) e vira um resumo pronto em PT-BR. O modelo nunca vê o JSON do servidor, só o
    // texto que este módulo montou — e o que o render não escreve, ele não pode repetir.
    if (entrada.verb === "deal.detail") {
      const sujeito = params.identity.kind;
      const idPedido = args.negocio_id;
      const lidos = r.items.map((it) => lerDealDetalhado(it, sujeito));
      const validos = lidos.filter((d): d is NonNullable<typeof d> => d !== null && d.id === idPedido);
      // Item que não confere com o contrato (ou com o id pedido) NÃO vira "sem acesso": é falha, e alta.
      // O que `descartarSeVazou` já removeu (broker com campo proibido) também é falha: sem isso o
      // item sumia e a resposta virava "Não encontrei... ou sem acesso", escondendo a regressão do servidor.
      const barrados = r.descartados ?? 0;
      if (barrados > 0 || validos.length !== r.items.length) {
        console.error(`[despachante] deal.detail fora do contrato na org ${params.identity.orgId}: ${barrados + r.items.length - validos.length} item(ns) descartado(s)`);
        resultados.push({ tool: chamada.name, items: null, truncated: false });
        trilha.push({ name: chamada.name, args: chamada.args, outcome: "falha_na_consulta" });
        continue;
      }
      const resumo = validos.length > 0 ? renderDealDetalhado(validos[0], sujeito) : NEGOCIO_NAO_ENCONTRADO;
      resultados.push({
        tool: chamada.name,
        // `_untrusted`: o resumo carrega título, nome de cliente e de parte, digitados por terceiros.
        items: [validos.length > 0 ? { n: numeroDoDetalhe, _untrusted: true, resumo } : { n: numeroDoDetalhe, resumo }],
        truncated: false,
      });
      trilha.push({ name: chamada.name, args: chamada.args, outcome: "ok" });
      continue;
    }

    // Negado no servidor volta `{items:[]}` SEM `naoMedidos`; vazio de verdade sempre o traz.
    // Sem ele, o modelo diria "não há pendência" a quem só não tem acesso.
    if (entrada.verb === "template.decisions" && r.naoMedidos === undefined) {
      resultados.push({ tool: chamada.name, items: null, truncated: false });
      trilha.push({ name: chamada.name, args: chamada.args, outcome: "falha_na_consulta" });
      continue;
    }

    if (r.clarification) {
      resultados.push({ tool: chamada.name, items: null, truncated: false, clarification: r.clarification });
      trilha.push({ name: chamada.name, args: chamada.args, outcome: chamada.args.opcoes_etapas === true ? "opcoes_consulta" : "filtro_invalido" });
      continue;
    }

    if (soEmAberto) {
      // O servidor só trouxe a janela padrão das mais recentes: se ela veio cheia, pode haver outras em aberto além dela.
      const janela = typeof args.limite === "number" && args.limite > 0 ? args.limite : JANELA_DE_PROPOSTAS;
      const cheia = r.items.length >= janela;
      r.items = r.items.filter((p) => !propostaEncerrada((p ?? {}) as { status?: unknown; estado?: unknown }));
      if (cheia) r.truncated = true;
    }

    // Fail-closed contra CM antigo: ele descarta `busca` em silêncio e devolve a lista inteira. Só o que casa
    // por título ou cliente segue; o resto sai ANTES de numerar e nunca ganha número.
    if (buscaLocal) {
      r.items = filtrarPorBusca(r.items, buscaLocal);
      // Busca por nome ambígua: no máximo 3 opções para a pessoa escolher (o 4º em diante é cortado ANTES de
      // numerar, e o corte se declara em `truncated`). Um achado só segue direto para a leitura com numero=1.
      if (r.items.length > ITENS_POR_BUSCA) {
        r.items = r.items.slice(0, ITENS_POR_BUSCA);
        r.truncated = true;
      }
    }

    // G2: o código numera, o modelo vê só número + rótulo. Leitura que não
    // declara o que produz passa como veio (nenhuma hoje).
    // Detalhe apontado por número não é lista: renumerar trocaria a numeração vigente por um item só,
    // e o próximo "cancela a 1" cairia em outra atividade.
    const produz = (a.entrada as EntradaDeLeitura).refs?.produz;
    if (produz && numeroDoDetalhe === null) {
      const numerada = numerarLista({
        items: r.items,
        tipo: produz,
        anterior: referencias,
        turno: params.turno,
        agora: params.agora ?? Date.now(),
      });
      referencias = buscaLocal ? { ...numerada.mapa, busca: buscaLocal } : numerada.mapa;
      if (paginada && r.nextCursor) {
        const { cursor: _cursor, ...filters } = args;
        referencias.continuacao = { tool: chamada.name, cursor: r.nextCursor, args: filters, subjectKey, criadoEm: agora };
      }
      resultados.push({
        tool: chamada.name,
        items: numerada.paraOModelo,
        // Corte NOSSO (teto de 5) também se declara: lista cortada não pode
        // passar por completa.
        truncated: r.truncated || numerada.cortados > 0,
        ...(paginada ? { hasMore: !!r.nextCursor } : {}),
      });
    } else if (numeroDoDetalhe !== null) {
      // Detalhe: o `id` do servidor fica fora do prompt; o modelo vê o MESMO número que a pessoa usou.
      const semId = r.items.map((it) => {
        if (!it || typeof it !== "object") return it;
        const { id: _id, ...resto } = it as Record<string, unknown>;
        return { n: numeroDoDetalhe, ...resto };
      });
      resultados.push({ tool: chamada.name, items: semId, truncated: r.truncated });
    } else {
      resultados.push({ tool: chamada.name, items: r.items, truncated: r.truncated, ...(r.naoMedidos !== undefined ? { naoMedidos: r.naoMedidos } : {}) });
    }
    trilha.push({ name: chamada.name, args: chamada.args, outcome: semPermissao ? "sem_permissao" : "ok" });
  }

  for (const { resultado, numero, agora } of recusasDeAnexo) {
    // Negócio que a pessoa citou ou escolheu, de pasta vazia: nenhuma opção, nunca as de outro negócio.
    const alvo = negocioDoEnvio(numero, agora);
    const temPasta = !alvo?.citado || (referencias?.itens ?? []).some((i) => i.tipo === "documento" && i.pai === alvo.id);
    resultado.documentos = temPasta ? documentosEnviaveis(referencias, agora, alvo?.id ?? null) : [];
  }

  return { resultados, trilha, referencias, anexos, textosDeEnvio };
}

/**
 * Vazio de `deal.detail`: o servidor responde `{items:[]}` igual para "sem a capability", "fora do
 * escopo", "outra org" e "não existe" (de propósito: não distingue). O Max também não distingue,
 * e não inventa negócio.
 */
export const NEGOCIO_NAO_ENCONTRADO = "Não encontrei esse negócio, ou você não tem acesso a ele.";

const FUSO_DO_NEGOCIO = "America/Sao_Paulo";

/** "2026-10-20T12:00:00.000Z" -> "20/10/2026" (horário de Brasília); inválida -> null. */
function dataLocal(iso: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString("pt-BR", { timeZone: FUSO_DO_NEGOCIO, day: "2-digit", month: "2-digit", year: "numeric" });
}

/**
 * Texto de terceiro dentro de uma linha de WhatsApp: sem controle/bidi/quebra (`texto`) e sem `*`,
 * que fecharia ou forjaria um negrito. Vazio vira `null` (a linha some).
 */
function limpo(v: string | null): string | null {
  const t = texto(v);
  const sem = t ? t.replace(/\*+/g, "").replace(/\s+/g, " ").trim() : "";
  return sem || null;
}

const ESTADO_DO_CONTRATO: Record<string, string> = {
  rascunho: "em rascunho",
  aprovado: "aprovado",
  assinado: "assinado",
  revogado: "revogado",
};
const ESTADO_DO_ENVELOPE: Record<string, string> = {
  running: "em andamento",
  closed: "concluída",
  canceled: "cancelada",
  failed: "com falha",
};
/** Estado conhecido vira PT-BR; desconhecido sai como veio (limpo), nunca inventado. */
function rotulo(mapa: Record<string, string>, estado: string): string | null {
  return mapa[estado] ?? limpo(estado.replace(/_/g, " ").toLowerCase());
}

const plural = (n: number, um: string, varios: string) => `${n} ${n === 1 ? um : varios}`;

/** "1 de 3 assinadas, 1 recusada, 1 pendente": zero some, singular/plural certo. */
function contagemDeAssinaturas(a: { total: number; assinadas: number; recusadas: number; pendentes: number }): string {
  const partes = [`${a.assinadas} de ${a.total} assinadas`];
  if (a.recusadas > 0) partes.push(plural(a.recusadas, "recusada", "recusadas"));
  if (a.pendentes > 0) partes.push(plural(a.pendentes, "pendente", "pendentes"));
  return partes.join(", ");
}

const MAX_PENDENCIAS_NO_RESUMO = 10;

/**
 * O resumo de UM negócio, pronto para a conversa: PT-BR, formato WhatsApp (`*negrito*`, nunca
 * `**`), sem id interno e sem `n=`.
 *
 * **Só escreve o que veio.** Campo `null` (ou lista vazia) não vira frase: a linha some. O que o
 * corretor comissionado não recebe do servidor este render não tem de onde tirar (a forma dele é
 * outra), e o teste afirma a AUSÊNCIA de título, cliente, valor, nome, link e proposta no texto.
 * Recebe o item já LIDO por `lerDealDetalhado`, nunca o JSON cru.
 */
export function renderDealDetalhado(item: DealDetalhadoUser, sujeito: "user"): string;
export function renderDealDetalhado(item: DealDetalhadoBroker, sujeito: "broker"): string;
export function renderDealDetalhado(item: DealDetalhadoUser | DealDetalhadoBroker, sujeito: "user" | "broker"): string;
export function renderDealDetalhado(item: DealDetalhadoUser | DealDetalhadoBroker, sujeito: "user" | "broker"): string {
  const linhas: string[] = [];
  const user = sujeito === "user" ? (item as DealDetalhadoUser) : null;
  const broker = sujeito === "broker" ? (item as DealDetalhadoBroker) : null;

  const titulo = limpo(user ? user.titulo : (broker as DealDetalhadoBroker).referencia);
  if (titulo) linhas.push(user ? `*${titulo}* (${user.tipo === "locacao" ? "locação" : "venda"})` : `*${titulo}*`);

  const etapa = limpo(item.etapa);
  if (etapa) linhas.push(`Etapa: ${etapa}`);

  if (user) {
    const cliente = limpo(user.cliente);
    if (cliente) linhas.push(`Cliente: ${cliente}`);
    if (user.valor !== null) {
      linhas.push(`Valor: ${new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(user.valor).replace(/ /g, " ")}`);
    }
    const partes = user.partes.map((p) => [limpo(p.papel), limpo(p.nome)].filter(Boolean).join(" ")).filter(Boolean);
    if (partes.length > 0) linhas.push(`Partes: ${partes.join("; ")}`);

    if (user.contrato) {
      const estado = rotulo(ESTADO_DO_CONTRATO, user.contrato.estado);
      const em = dataLocal(user.contrato.atualizadoEm);
      if (estado) linhas.push(`Contrato: ${estado}, versão ${user.contrato.versao}${em ? ` (atualizado em ${em})` : ""}`);
    }
    if (user.proposta) {
      const estado = rotulo({}, user.proposta.estado);
      const codigo = limpo(user.proposta.codigo);
      if (codigo) linhas.push(`Proposta: ${codigo}${estado ? ` (${estado})` : ""}`);
      else if (estado) linhas.push(`Proposta: ${estado}`);
    }
  } else {
    const b = broker as DealDetalhadoBroker;
    const papeis = b.partes.map((p) => limpo(p.papel)).filter(Boolean);
    if (papeis.length > 0) linhas.push(`Partes: ${papeis.join(", ")}`);
    if (b.contrato) {
      const estado = rotulo(ESTADO_DO_CONTRATO, b.contrato.estado);
      if (estado) linhas.push(`Contrato: ${estado}`);
    }
  }

  const assinatura = item.assinatura;
  if (assinatura) {
    // total 0 = nenhum signatário: "0 de 0 assinadas" seria uma frase sem fato por trás.
    if (assinatura.total > 0) linhas.push(`Assinaturas: ${contagemDeAssinaturas(assinatura)}`);
    const situacao = rotulo(ESTADO_DO_ENVELOPE, assinatura.estado);
    if (situacao) {
      let fim = "";
      if (user?.assinatura) {
        const concluida = assinatura.estado === "closed" ? dataLocal(user.assinatura.concluidoEm) : null;
        const enviada = dataLocal(user.assinatura.enviadoEm);
        fim = concluida ? ` em ${concluida}` : enviada ? ` (enviada em ${enviada})` : "";
      }
      linhas.push(`Situação da assinatura: ${situacao}${fim}`);
    }
  }

  const pendencias = item.pendencias.map((p) => limpo(p)).filter((p): p is string => !!p);
  if (pendencias.length === 0) {
    linhas.push("Pendências: nenhuma");
  } else {
    const mostradas = pendencias.slice(0, MAX_PENDENCIAS_NO_RESUMO);
    const resto = pendencias.length - mostradas.length;
    linhas.push(`Pendências: ${mostradas.join("; ")}${resto > 0 ? `; e mais ${resto}` : ""}`);
  }

  const atualizado = dataLocal(item.atualizadoEm);
  if (atualizado) linhas.push(`Atualizado em ${atualizado}`);

  if (user) {
    const link = linkSeguro(user.link);
    if (link) linhas.push(`Link: ${link}`);
  }
  return linhas.join("\n");
}

/** Os blocos que o servidor devolve em `pending.summary` quando nenhum é pedido (sem `avisos`). */
export const BLOCOS_DE_PENDENCIA_SEM_FILTRO = ["formularios", "propostas", "atividades"] as const;

/** Blocos que o servidor aceita em `pending.summary`. Valor fora da lista some (todos os blocos). */
export function lerBlocoDePendencia(v: unknown): "formularios" | "propostas" | "atividades" | "avisos" | null {
  return v === "formularios" || v === "propostas" || v === "atividades" || v === "avisos" ? v : null;
}

/**
 * Os argumentos que o servidor entende em `metrics.get`: `periodo` e `quebra`, cada um dentro do
 * seu enum. Valor fora da lista (ou outra chave) some; sem nada válido, `{}` (totais de agora).
 */
export function lerArgsDeMetrica(args: Record<string, unknown> | undefined): { periodo?: (typeof PERIODOS_DE_METRICA)[number]; quebra?: (typeof QUEBRAS_DE_METRICA)[number] } {
  const periodo = PERIODOS_DE_METRICA.find((p) => p === args?.periodo);
  const quebra = QUEBRAS_DE_METRICA.find((q) => q === args?.quebra);
  return { ...(periodo ? { periodo } : {}), ...(quebra ? { quebra } : {}) };
}

/**
 * Os argumentos que o servidor entende em `desempenho.get`: `secao` (enum do contrato), `mes` (`YYYY-MM` real) e
 * `indicador` (texto de 1 a 80). Valor fora do contrato (ou outra chave) some e o servidor assume o padrão (metas,
 * check-in e combinados do mês corrente). A mesma regra de `limparArgs`, aqui para o despachante dizer o que sai.
 */
export function lerArgsDeDesempenho(args: Record<string, unknown> | undefined): { secao?: SecaoDoDesempenho; mes?: string; indicador?: string } {
  const secao = typeof args?.secao === "string" ? SECOES_DO_DESEMPENHO.find((s) => s === (args.secao as string).trim()) : undefined;
  const mes = typeof args?.mes === "string" && MES_DO_DESEMPENHO.test(args.mes.trim()) ? args.mes.trim() : undefined;
  const indicador = typeof args?.indicador === "string" ? args.indicador.trim().slice(0, INDICADOR_DO_DESEMPENHO_MAX).trim() : "";
  return { ...(secao ? { secao } : {}), ...(mes ? { mes } : {}), ...(indicador ? { indicador } : {}) };
}

/**
 * `secao: "ranking"` devolve só o ranking; a pergunta quase sempre vem junto de check-in e combinados. Faz a leitura
 * padrão (sem `secao` nem `indicador`, que é do ranking; só o `mes`) pelo mesmo `executarLeitura` da primeira (mesmo
 * sujeito, mesma rede de segurança) e junta metas, check-in e combinados ao ranking lido. Falha, vazio, resposta
 * fora do contrato ou com item descartado: o ranking sai sozinho, como antes. Nada além dessas três seções é aproveitado.
 * A segunda leitura é sequencial (custa até o timeout de uma consulta), e o ranking nunca se perde por ela.
 */
async function somarLeituraPadrao(params: {
  lido: DesempenhoLido;
  pedido: { mes?: string };
  entrada: EntradaDeLeitura;
  chamada: LlmToolCall;
  identity: Candidate;
  subject: ReturnType<typeof subjectDe>;
  fromPhone: string;
}): Promise<DesempenhoLido> {
  try {
    const r = await executarLeitura({
      entrada: params.entrada,
      chamada: { ...params.chamada, args: params.pedido.mes ? { mes: params.pedido.mes } : {} },
      identity: params.identity,
      subject: params.subject,
      fromPhone: params.fromPhone,
    });
    if (!r) {
      console.error(`[despachante] desempenho.get (leitura padrão do ranking) sem resposta na org ${params.identity.orgId}`);
      return params.lido;
    }
    if (r.items.length === 0) {
      console.warn(`[despachante] desempenho.get (leitura padrão do ranking) veio vazia na org ${params.identity.orgId}`);
      return params.lido;
    }
    if (r.items.length > 1 || (r.descartados ?? 0) > 0) {
      console.error(`[despachante] desempenho.get (leitura padrão do ranking) fora do contrato na org ${params.identity.orgId}`);
      return params.lido;
    }
    const padrao = lerDesempenho(r.items[0]);
    if (!padrao) {
      console.error(`[despachante] desempenho.get (leitura padrão do ranking) fora do contrato na org ${params.identity.orgId}`);
      return params.lido;
    }
    return {
      ...(padrao.metas ? { metas: padrao.metas } : {}),
      ...(padrao.checkin ? { checkin: padrao.checkin } : {}),
      ...(padrao.combinados ? { combinados: padrao.combinados } : {}),
      ...(params.lido.ranking ? { ranking: params.lido.ranking } : {}),
    };
  } catch {
    console.error(`[despachante] desempenho.get (leitura padrão do ranking) falhou na org ${params.identity.orgId}`);
    return params.lido;
  }
}

/** O item de `pending.summary` é o resumo (objeto), e não o `null` de "sem permissão". */
function ehResumoDePendencias(v: unknown): boolean {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

/** Recortes que o servidor aceita em `activity.list`. Valor fora da lista some (sem filtro). */
export function lerFiltroDeAtividade(v: unknown): "minhas" | "atrasadas" | "hoje" | null {
  return v === "minhas" || v === "atrasadas" || v === "hoje" ? v : null;
}

/** O executor de leitura: `scope-query` no servidor + a rede da regra 5. */
async function executarLeitura(params: {
  entrada: EntradaDeLeitura;
  chamada: LlmToolCall;
  identity: Candidate;
  subject: ReturnType<typeof subjectDe>;
  fromPhone: string;
}): Promise<{ items: unknown[]; truncated: boolean; nextCursor?: string; clarification?: StageClarification; naoMedidos?: number; descartados?: number; motivo?: string } | null> {
  // Preferências de aviso (M3): rota própria, sempre da PRÓPRIA pessoa (telefone do turn). Só usuário
  // da plataforma tem preferência; qualquer outra identidade volta como "sem permissão", nunca como lista vazia.
  if (params.entrada.verb === "prefs.get") {
    if (params.identity.kind !== "user") return { items: [{ sem_permissao: true }], truncated: false };
    const view = await lerPreferencias({ orgId: params.identity.orgId, rawPhone: params.fromPhone });
    return view ? { items: [projetarParaOModelo(view)], truncated: false } : null;
  }
  const r = await consultarEscopo({
    orgId: params.identity.orgId,
    rawPhone: params.fromPhone,
    subject: params.subject,
    verb: params.entrada.verb,
    args: params.chamada.args,
  });
  if (!r) return null;
  // Rede de segurança da regra 5 — a projeção que VALE é a do servidor.
  const seguros = descartarSeVazou(r.items, params.identity.kind, params.entrada.verb);
  // `descartados`: quantos itens a rede removeu. Só o `deal.detail` lê (vazio por vazamento é FALHA, não "sem acesso").
  return { items: seguros, descartados: r.items.length - seguros.length, truncated: r.truncated, nextCursor: r.nextCursor, ...(r.clarification ? { clarification: r.clarification } : {}), ...(r.naoMedidos !== undefined ? { naoMedidos: r.naoMedidos } : {}), ...(r.motivo !== undefined ? { motivo: r.motivo } : {}) };
}

// ─── Executor de ESCRITA (proposta, nunca execução) ───────────────────────

/**
 * A `propor_criacao` autorizada vira os argumentos da pendência.
 *
 * Não executa: a entrada declara `confirmacao: true`, e o que este executor
 * produz é o que a pessoa vai CONFIRMAR. Nome do cliente cortado em 80 e
 * argumentos fora do enum descartados — valor estranho não vira locação.
 */
export function argsDaCriacao(
  args: Record<string, unknown>,
  /** Quem está falando com o Max. O cliente nunca é ele. */
  falante?: string | null
): PendingAction["args"] | null {
  const tipo = lerTipo(args.tipo);
  if (!tipo) return null;
  const bruto = args.nome_cliente;
  const nome =
    typeof bruto === "string" && bruto.trim() ? bruto.trim().slice(0, 80) : undefined;
  // Medido em 2026-10-06 (eval-conversa-criacao): o nano punha o nome de QUEM
  // FALA como cliente ("Olavo") mesmo com "compradora Letícia" na mensagem — o
  // nome da pessoa está no prompt e é o mais à mão. Nome que coincide com o do
  // falante some: proposta sem nome é recuperável na tela; com o nome do
  // corretor no lugar do comprador, não é percebida.
  const nomeCliente = nome && !mesmaPessoa(nome, falante) ? nome : undefined;
  return {
    tipo,
    nomeCliente,
    natureza: lerNatureza(args.natureza),
    finalidade: lerFinalidade(args.finalidade),
  };
}

/**
 * O nome dado é o do FALANTE? Todo token do nome precisa estar no nome dele:
 * "Olavo" e "Olavo Piton" caem contra "Olavo Piton"; "Maria Souza" contra
 * "Maria Silva" passa — xará é cliente legítimo (code review do #55).
 */
function mesmaPessoa(nome: string, falante?: string | null): boolean {
  if (!falante) return false;
  const tokens = (t: string) =>
    t.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().split(/[^a-z]+/).filter(Boolean);
  const doFalante = new Set(tokens(falante));
  const doNome = tokens(nome);
  return doNome.length > 0 && doNome.every((t) => doFalante.has(t));
}

/**
 * A pendência AINDA pode executar? Reconferida no turn do "sim".
 *
 * A política é resolvida por turn no `gate`; entre "posso criar?" e "sim" ela
 * pode ter mudado (papel rebaixado, org que tirou `form.create`, perfil fora
 * do ar). Executar com a autorização do turn anterior seria a política de
 * ontem decidindo a escrita de hoje. A trava (b) não se aplica aqui: a oferta
 * foi no turn da proposta, e é a pendência — não o modelo — que pede.
 */
export function autorizarPendencia(params: {
  pending: PendingAction;
  policy: readonly Capability[];
  identity: Candidate;
}): { ok: true } | { ok: false; motivo: Recusa } {
  if (!podeEscrever(params.identity)) return { ok: false, motivo: "identidade_nao_escreve" };
  const cap = capabilityDaCriacao(params.pending.args.tipo);
  if (!cap) return { ok: false, motivo: "tipo_invalido" };
  if (!params.policy.includes(cap)) return { ok: false, motivo: "capability_negada" };
  return { ok: true };
}
