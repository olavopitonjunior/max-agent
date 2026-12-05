import { capabilities } from "../lib/transport";
import {
  formaDoLinkDeDownloadValida,
  janelaDeAnexoAbertaPorInstante,
  LIMITE_PADRAO_DE_ANEXO_BYTES,
  limiteDeAnexoBytes,
  nomeDeArquivoSeguro,
} from "../lib/transport/documento";
import { linkSeguro, texto } from "./notificacao-projecao";
import { INSTRUCAO_DO_ENVIO_FEITO, INSTRUCAO_DO_ENVIO_SEM_ITEM } from "./resposta-do-envio";

// Fonte única em `lib/transport/documento.ts` (o transporte também as usa); reexportadas por quem sempre as leu daqui.
export { LIMITE_PADRAO_DE_ANEXO_BYTES, limiteDeAnexoBytes, nomeDeArquivoSeguro };

/**
 * `document.list` (PR-O4c-MA, par do contractmaker PR-O4c-CM, `docs/max.md` §19.5): os documentos
 * de UM negócio ou de UMA proposta.
 *
 * Só leitura, só metadado. O Max diz QUE o documento existe e ONDE ele mora na tela; quem abre é a
 * pessoa, logada. Este módulo nunca produz link de arquivo: o `link` do contrato é um caminho
 * RELATIVO da tela, e qualquer coisa que não seja isso derruba a resposta. Na conversa o caminho
 * sai ABSOLUTO, resolvido por `linkSeguro` (mesma origem de `imobproBase()`, https), para ser
 * clicável no WhatsApp: é sempre uma tela da plataforma, nunca blob, S3 nem ClickSign.
 *
 * ── Parse ESTRITO (R54), o mesmo do `certidao.status` ───────────────────────
 *
 * O conjunto de chaves do item é EXATO: chave a mais (um `url` que apareça um dia), chave a menos,
 * tipo errado, `origem` fora do enum ou `link` que não seja caminho relativo derrubam o item, e um
 * item inválido derruba a resposta inteira (`falha_na_consulta`, ver o despachante). O objeto
 * devolvido é montado campo a campo.
 */

export const ORIGENS_DE_DOCUMENTO = ["anexo", "contrato_assinado", "contrato"] as const;
export type OrigemDeDocumento = (typeof ORIGENS_DE_DOCUMENTO)[number];

export interface DocumentoItem {
  id: string;
  origem: OrigemDeDocumento;
  /** Só o último trecho do nome do arquivo; o servidor já cortou em 120 caracteres. */
  nome: string;
  /** Categoria do catálogo da pasta (ex.: "rg"); `null` quando não tem. */
  categoria: string | null;
  /** Só o contrato aprovado traz a versão; os demais, `null`. */
  versao: number | null;
  criadoEm: string;
  /** Caminho RELATIVO da tela logada. Nunca URL de arquivo. */
  link: string;
}

/** Chaves do item, na ordem do contrato (`docs/max.md` §19.5). */
export const CHAVES_DE_DOCUMENTO = ["id", "origem", "nome", "categoria", "versao", "criadoEm", "link"] as const;

const ehObjeto = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** As chaves do objeto são EXATAMENTE estas (sem sobra, sem falta), em qualquer ordem. */
function chavesExatas(o: Record<string, unknown>, esperadas: readonly string[]): boolean {
  const reais = Object.keys(o);
  return reais.length === esperadas.length && esperadas.every((c) => Object.hasOwn(o, c));
}

const textoNaoVazio = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
const ehInstante = (v: unknown): v is string => textoNaoVazio(v) && !Number.isNaN(new Date(v).getTime());

/**
 * WHITELIST FECHADA de caminhos de tela. Vem do CM: `dealHref` (`/deals/<id>` e `/locacao/deals/<id>`,
 * com `?tab=<aba>` opcional) e `/pipeline/propostas/<id>` (`docs/max.md` §19.5,
 * `scope-query-documentos.ts`). Não há outro formato: rota desconhecida, `%`, `..`, `//`, `://`,
 * parâmetro a mais, fragmento, espaço e quebra de linha (forjariam linha de lista) ficam de fora,
 * e o item inteiro cai (a resposta vira `falha_na_consulta`). O id é `[A-Za-z0-9_-]+` (um cuid pode
 * conter "http"; por isso não se procura essa palavra no texto). Se o CM criar um formato novo,
 * este lado precisa ser aberto de propósito: nada passa por semelhança.
 */
const CAMINHO_DE_TELA = /^\/(deals|locacao\/deals|pipeline\/propostas)\/[A-Za-z0-9_-]+(\?tab=[a-z0-9_-]+)?$/;
function ehCaminhoRelativo(v: unknown): v is string {
  return typeof v === "string" && CAMINHO_DE_TELA.test(v);
}

/** Lê UM item pelo contrato; `null` = fora do contrato (a resposta inteira vira falha). */
export function lerDocumento(item: unknown): DocumentoItem | null {
  if (!ehObjeto(item) || !chavesExatas(item, CHAVES_DE_DOCUMENTO)) return null;
  if (!(textoNaoVazio(item.id) && textoNaoVazio(item.nome) && ehInstante(item.criadoEm))) return null;
  if (!ORIGENS_DE_DOCUMENTO.includes(item.origem as OrigemDeDocumento)) return null;
  if (!(item.categoria === null || textoNaoVazio(item.categoria))) return null;
  if (!ehCaminhoRelativo(item.link)) return null;
  // O render o resolve contra a origem da plataforma; se o `linkSeguro` o recusa (longo demais,
  // origem estranha), o item está fora do contrato e a resposta vira `falha_na_consulta`.
  if (linkSeguro(item.link) === null) return null;
  // `versao`: número inteiro ≥ 1 SÓ no contrato aprovado; a chave existe em todos, `null` nos demais.
  if (item.versao !== null && !(typeof item.versao === "number" && Number.isInteger(item.versao) && item.versao >= 1)) return null;
  if ((item.origem === "contrato") !== (item.versao !== null)) return null;

  return {
    id: item.id,
    origem: item.origem as OrigemDeDocumento,
    nome: item.nome,
    categoria: item.categoria,
    versao: item.versao,
    criadoEm: item.criadoEm,
    link: item.link,
  };
}

// ─── Render (WhatsApp) ──────────────────────────────────────────────────────

/** Vazio, negado, outra org, sem módulo e inexistente chegam iguais (`{items:[]}`): o Max não distingue, e não vaza. */
export const SEM_DOCUMENTOS_NEGOCIO = "Não encontrei documentos nesse negócio.";
export const SEM_DOCUMENTOS_PROPOSTA = "Não encontrei documentos nessa proposta.";
/** Nome de reserva quando o nome vindo do servidor some depois da limpeza. */
const NOME_DE_RESERVA = "Documento";

/**
 * Texto vindo do servidor dentro de uma linha de WhatsApp: sem controle, sem os marcadores de
 * formatação (`*` negrito, `_` itálico, `~` riscado, crase monoespaçado: forjariam formatação) e
 * sem sobra de espaço. Mesma regra do `certidao-status.ts`.
 */
export function limpo(v: string): string {
  return (texto(v) ?? "").replace(/[*_~`]+/g, "").replace(/\s+/g, " ").trim();
}

const FUSO = "America/Sao_Paulo";

/** Instante ISO -> "17/10/2026" no horário de Brasília. */
function dataLocal(iso: string): string | null {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString("pt-BR", { timeZone: FUSO, day: "2-digit", month: "2-digit", year: "numeric" });
}

/** A origem como a pessoa lê. Nunca o código (`contrato_assinado`). */
function origemLegivel(d: DocumentoItem): string {
  if (d.origem === "contrato") return `Contrato aprovado v${d.versao}`;
  if (d.origem === "contrato_assinado") return "Contrato assinado";
  return "Anexo";
}

function linhaDoDocumento(d: DocumentoItem, ref?: string): string {
  const nome = limpo(d.nome) || NOME_DE_RESERVA;
  // A categoria dos contratos repete a origem (`contrato`, `contrato_assinado`): só o anexo a mostra.
  // O sublinhado do código vira espaço ANTES da limpeza (`contrato_assinado` -> "contrato assinado").
  const categoria = d.origem === "anexo" && d.categoria ? limpo(d.categoria.replace(/_/g, " ")) : "";
  const quando = dataLocal(d.criadoEm);
  const origem = `${origemLegivel(d)}${categoria ? ` (${categoria})` : ""}${quando ? `, ${quando}` : ""}`;
  // O código de envio vem logo depois do nome, UMA vez, e só no anexo: é o único jeito de apontar o arquivo.
  return `- ${nome}${ref ? ` [envio: ${ref}]` : ""} — ${origem} — abra no sistema: ${linkSeguro(d.link)}`;
}

/**
 * O resumo dos documentos de UM negócio/proposta, pronto para a conversa: uma linha por documento,
 * PT-BR, sem negrito (nada de `**`), sem id, sem link de arquivo (só a URL da tela). Recebe itens JÁ lidos por `lerDocumento`,
 * nunca o JSON cru. O arquivo nunca sai daqui: o caminho é da tela, onde a pessoa abre logada.
 */
export function renderDocumentos(
  itens: readonly DocumentoItem[],
  origem: "negocio" | "proposta",
  truncado: boolean,
  /**
   * O código de envio (`arq-xxxx`, `REF_DE_DOCUMENTO`) que o CÓDIGO deu a cada documento que pode ser ENVIADO
   * (`anexo`), pelo id: com `document.send` na política a linha dele ganha `[envio: arq-xxxx]` logo depois do nome,
   * e é esse código (nunca uma posição nem um número) que vai em `documento_ref`. Toda linha continua com "-": a
   * lista não tem número que se confunda com o do negócio. Ausente (padrão), a saída é byte a byte a de sempre.
   */
  refs?: ReadonlyMap<string, string>
): string {
  if (itens.length === 0) return origem === "proposta" ? SEM_DOCUMENTOS_PROPOSTA : SEM_DOCUMENTOS_NEGOCIO;
  const linhas = [origem === "proposta" ? "Documentos da proposta:" : "Documentos do negócio:", ...itens.map((d) => linhaDoDocumento(d, refs?.get(d.id)))];
  if (truncado) linhas.push(`Mostrando os ${itens.length} mais recentes.`);
  return linhas.join("\n");
}

// ─── Envio de documento (`document.send`, PR3 do envio de documentos) ─────────
//
// Par do contractmaker (`docs/max.md` §19.5.1, `scope-query-documento-envio.ts`). O CM valida escopo e
// permissão da tela, monta o arquivo e devolve UM link assinado de 10 minutos (5 downloads) para ele, nunca
// URL de armazenamento. Este lado decide a ENTREGA: anexo no WhatsApp quando o canal puder, senão o link em
// texto, com o aviso de validade. O link vive no anexo OU no texto, nunca nos dois.
//
// Parse ESTRITO (R54), como o resto do arquivo: chave a mais ou a menos, tipo fora do enum, `versao` fora do
// lugar, link que não seja uma das duas formas do CM, ou `motivo` fora do conjunto fechado derrubam a
// resposta inteira (`falha_na_consulta`). Nada passa por semelhança.

export const TIPOS_DE_ENVIO = ["contrato", "certidoes_zip", "certidoes_relatorio", "certidoes_link", "anexo"] as const;
export type TipoDeEnvio = (typeof TIPOS_DE_ENVIO)[number];

/**
 * A regra ÚNICA de como o modelo escolhe o código `[envio: arq-xxxx]` de um anexo. Vai, com o mesmo texto, na
 * descrição de `enviar_documento`, no prompt do sistema e no bloco de recusa `documento_invalido` (review de
 * 2c11aa9: a descrição mandava mapear "o 2º" para uma linha e o prompt mandava perguntar; o modelo ficava com as
 * duas). As linhas de documento não são numeradas, então um ordinal sozinho nunca aponta arquivo.
 */
export const REGRA_DO_CODIGO_DE_ENVIO =
  "O código [envio: arq-xxxx] só se copia da linha cujo NOME (ou descrição) de arquivo a pessoa identificou. " +
  "Um ordinal ou número sozinho (\"o 2º\", \"item 1\", \"documento 4\") não basta para escolher código, a não ser que a lista " +
  "mostrada à pessoa tenha sido numerada exatamente assim. Na dúvida, não envie: pergunte qual arquivo, pelo nome.";

export const MOTIVOS_SEM_ENVIO = ["nao_encontrado", "sem_versao", "sem_certidoes", "sem_link_ativo", "limite_excedido"] as const;
export type MotivoSemEnvio = (typeof MOTIVOS_SEM_ENVIO)[number];

/** Chaves do item, na ordem do contrato (`docs/max.md` §19.5.1). */
export const CHAVES_DE_ENVIO = ["tipo", "nome", "mime", "tamanho_bytes", "versao", "link_assinado", "expira_em"] as const;

export interface DocumentoParaEnviar {
  tipo: TipoDeEnvio;
  /** Texto de terceiro (nome do arquivo na pasta): só sai pelo `nomeDeArquivoSeguro`. */
  nome: string;
  mime: string;
  /** `0` no `certidoes_link` (é página, não arquivo). */
  tamanhoBytes: number;
  /** Só o contrato traz a versão; os demais, `null`. */
  versao: number | null;
  /** O link assinado do CM (`/api/public/max-documento?t=<token>`) ou, no `certidoes_link`, a página `/s/certidoes/<token>`. */
  linkAssinado: string;
  expiraEm: string;
}

/** Um arquivo para o canal anexar ao WhatsApp. `url` é o `link_assinado` do CM: o motor o baixa e o link nunca vai à conversa. */
export interface AnexoDeSaida {
  url: string;
  /** Nome do arquivo, já limpo (`nomeDeArquivoSeguro`). */
  nome: string;
  mime: string;
  tamanhoBytes: number;
  legenda?: string;
}

/**
 * As duas formas de link que o CM emite, e só elas: https, sem credencial, sem porta, sem fragmento, sem espaço.
 * O DOWNLOAD é `/api/public/max-documento?t=<token>` (caminho exato e a query só com o `t`, ver
 * `formaDoLinkDeDownloadValida`); a forma antiga em path é recusada. O `certidoes_link` é `/s/certidoes/<token>`
 * sem query. A origem NÃO é fixada na do `CONTRACTMAKER_API_URL`: o CM monta o link com a URL pública dele
 * (`NEXTAUTH_URL`), que pode diferir da que o motor usa para chamá-lo (subdomínio de rede, staging), e fixar a
 * origem faria TODO envio virar `falha_na_consulta` em silêncio. O que segura o link é a assinatura do CM (HMAC,
 * 10 min, 5 downloads) e este caminho fechado.
 */
const LIMITE_LINK_DE_ENVIO = 600;
const CAMINHO_DAS_CERTIDOES = /^\/s\/certidoes\/[A-Za-z0-9_-]{4,}$/;

function linkDeEnvioValido(v: unknown, tipo: TipoDeEnvio): v is string {
  if (typeof v !== "string" || v.length > LIMITE_LINK_DE_ENVIO || /[\s\p{Cc}\p{Cf}]/u.test(v)) return false;
  let url: URL;
  try {
    url = new URL(v);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port) return false;
  // Host com ponto final não é o que o CM emite.
  if (url.hostname.endsWith(".")) return false;
  // `#` vazio some do `url.hash` mas fica no literal: recusa pelo texto recebido.
  if (v.includes("#")) return false;
  // `URL` normaliza (`..`, `%2e`, caixa do host): o que se confere é o que o navegador abriria, e tem de ser o literal recebido.
  if (url.toString() !== v) return false;
  if (tipo === "certidoes_link") return !url.search && CAMINHO_DAS_CERTIDOES.test(url.pathname);
  return formaDoLinkDeDownloadValida(url);
}

/** Lê UM item pelo contrato; `null` = fora do contrato (a resposta inteira vira falha). */
export function lerDocumentoParaEnviar(item: unknown): DocumentoParaEnviar | null {
  if (!ehObjeto(item) || !chavesExatas(item, CHAVES_DE_ENVIO)) return null;
  if (!TIPOS_DE_ENVIO.includes(item.tipo as TipoDeEnvio)) return null;
  const tipo = item.tipo as TipoDeEnvio;
  if (!(textoNaoVazio(item.nome) && textoNaoVazio(item.mime) && ehInstante(item.expira_em))) return null;
  if (!(typeof item.tamanho_bytes === "number" && Number.isSafeInteger(item.tamanho_bytes) && item.tamanho_bytes >= 0)) return null;
  // `versao`: inteiro >= 1 SÓ no contrato; a chave existe em todos, `null` nos demais.
  if (item.versao !== null && !(typeof item.versao === "number" && Number.isInteger(item.versao) && item.versao >= 1)) return null;
  if ((tipo === "contrato") !== (item.versao !== null)) return null;
  if (!linkDeEnvioValido(item.link_assinado, tipo)) return null;
  return {
    tipo,
    nome: item.nome,
    mime: item.mime,
    tamanhoBytes: item.tamanho_bytes,
    versao: item.versao as number | null,
    linkAssinado: item.link_assinado,
    expiraEm: item.expira_em,
  };
}

/** `motivo` do servidor: do conjunto fechado, ou `undefined` (ausente). Qualquer outra coisa = `null` (fora do contrato). */
export function lerMotivoSemEnvio(v: unknown): MotivoSemEnvio | undefined | null {
  if (v === undefined) return undefined;
  return MOTIVOS_SEM_ENVIO.includes(v as MotivoSemEnvio) ? (v as MotivoSemEnvio) : null;
}

/**
 * O transporte deste deploy anexa documento a ESTA conversa AGORA? Só se TODAS valem:
 *  - o adapter ativo declara `capabilities().documents` (Meta sempre; o bridge do Newton só com
 *    `NEWTON_BRIDGE_DOCUMENTOS=true`; o transporte `log` não);
 *  - o kill switch `MAX_OUTBOUND_KILL` está desligado;
 *  - a janela de 24 h da Meta está aberta para a pessoa (com 1 h de folga: 23 h, ver `JANELA_DE_ANEXO_MS`).
 *    Numa resposta a uma mensagem que acabou de chegar a janela está aberta por definição (`inboundEmMs`
 *    ausente). Numa linha da fila processada tarde, quem chama passa o instante da mensagem recebida
 *    (`timestamp_ms` da linha) e mais de 23 h conta como fechada. Sem a decisão do banco aqui (síncrono): o
 *    `sendDocument` do transporte reconfere a janela ao enviar e cai no link se ela fechou.
 *
 * O TAMANHO é decidido por item no `renderEnvioDeDocumento` (`tamanhoBytes <= limiteDeAnexoBytes()`): acima do
 * teto o envio fica como link em texto.
 */
export function transportePodeAnexar(_telefone?: string, inboundEmMs?: number | null): boolean {
  if (process.env.MAX_OUTBOUND_KILL === "true") return false;
  try {
    if (!capabilities().documents) return false;
  } catch {
    // Transporte mal configurado (`transport_log_em_producao`, perfil inválido): sem anexo, só o link.
    return false;
  }
  return janelaDeAnexoAbertaPorInstante(inboundEmMs);
}

/**
 * Os links do CM que são credencial nunca vão ao banco nem à auditoria: a cópia que se grava traz este marcador no
 * lugar. São dois: o de DOWNLOAD (`/api/public/max-documento?t=<token>`, 10 minutos; a forma antiga em path também
 * é coberta, por defesa) e o de COMPARTILHAMENTO das
 * certidões (`/s/certidoes/<token>`, bearer de longa duração que vai em `reply_text` e na auditoria se ficar no
 * texto). A pessoa recebe o link inteiro na mensagem do WhatsApp; só a cópia salva é redigida.
 */
export const MARCADOR_LINK_ENVIADO = "[link enviado]";
// A URL INTEIRA (token incluído, que está na query) até o próximo espaço. `max-documento` só conta se for o segmento
// inteiro (fim, `?`, `#` ou `/`): `max-documentos` e texto comum seguem intactos. A 2ª alternativa pega o caminho
// com query SEM esquema (`host/api/public/max-documento?t=...` ou só o caminho): o token nunca fica no texto gravado.
const LINK_DE_DOWNLOAD_NO_TEXTO =
  /https?:\/\/[^\s]*?\/(?:api\/public\/max-documento(?![^\s?#/])|s\/certidoes\/)[^\s]*|\/api\/public\/max-documento\?[^\s]*/gi;
export function temLinkAssinado(texto: string): boolean {
  return new RegExp(LINK_DE_DOWNLOAD_NO_TEXTO.source, "i").test(texto);
}
export function semLinkAssinado(texto: string): string {
  return texto.replace(LINK_DE_DOWNLOAD_NO_TEXTO, MARCADOR_LINK_ENVIADO);
}

/** O nome na linha de WhatsApp: o do arquivo, sem os marcadores que forjariam formatação (`*`, `_`, `~`, crase). */
export function nomeNaConversa(nome: string): string {
  return nomeDeArquivoSeguro(nome).replace(/[*_~`]+/g, " ").replace(/\s+/g, " ").trim() || "documento";
}

function semExtensao(nome: string): string {
  return nome.replace(/\.[A-Za-z0-9]{1,5}$/, "") || nome;
}

/** Vazio, negado, outra org e sujeito que não é usuário chegam iguais (`{items:[]}` sem `motivo`): o Max não distingue, e não vaza. */
export const ENVIO_NAO_ENCONTRADO = "Não encontrei esse documento, ou você não tem acesso a ele.";

const FRASE_DO_MOTIVO: Record<MotivoSemEnvio, string> = {
  nao_encontrado: ENVIO_NAO_ENCONTRADO,
  sem_versao: "Esse negócio ainda não tem uma versão aprovada do contrato para enviar.",
  sem_certidoes: "Esse negócio ainda não tem certidões para enviar.",
  sem_link_ativo: "Esse negócio não tem um link de certidões ativo no momento.",
  limite_excedido: "Você chegou ao limite de envios de documentos por hora. Tente de novo mais tarde.",
};

function legendaDoAnexo(d: DocumentoParaEnviar): string {
  const base = semExtensao(nomeNaConversa(d.nome));
  return d.versao !== null ? `${base} (versão ${d.versao})` : base;
}

/**
 * O resultado do envio pronto para a conversa: o TEXTO que a pessoa lê e os ANEXOS que o canal entrega.
 *
 * - `canAnexar` (o transporte pode) e o arquivo cabe no teto do canal: vira anexo, e o texto NÃO repete o link.
 * - Senão: o link assinado em texto (uma vez) e o aviso "vale por 10 minutos".
 * - `certidoes_link` é a página da plataforma (`/s/certidoes/<token>`), texto de compartilhamento: NUNCA anexo,
 *   com ou sem `canAnexar`; a validade é a do próprio link (a data), não os 10 minutos do download.
 * - Sem item: `motivo` vira frase em PT-BR; sem `motivo` é "não encontrei / sem acesso" (negado do servidor), nunca
 *   "tente de novo". Nenhum anexo.
 */
/**
 * O que o MODELO lê do envio: um marcador SEM link, sem URL e sem credencial. O texto real (com o link assinado)
 * é do sistema e vai por canal à parte, acrescentado à resposta DEPOIS do texto do modelo (`textosDeEnvio`).
 * Assim o link nunca entra no prompt nem no histórico, em nenhum caminho (uma ou várias leituras no turno).
 */
export function resumoDoEnvioParaOModelo(r: { items: readonly DocumentoParaEnviar[] }): { resumo: string; instrucao_interna: string } {
  // Round 6 fix: o FATO (`resumo`) e a INSTRUÇÃO (`instrucao_interna`) em campos separados; a instrução nunca chega à
  // pessoa (`resposta-do-envio.ts`: o texto do modelo que a repita é descartado).
  if (r.items.length === 0) {
    return { resumo: "Nada foi enviado.", instrucao_interna: INSTRUCAO_DO_ENVIO_SEM_ITEM };
  }
  const d = r.items[0];
  const versao = d.versao !== null ? ` (versão ${d.versao})` : "";
  return { resumo: `Enviado pelo sistema: "${nomeNaConversa(d.nome)}"${versao}.`, instrucao_interna: INSTRUCAO_DO_ENVIO_FEITO };
}

export function renderEnvioDeDocumento(
  r: { items: readonly DocumentoParaEnviar[]; motivo?: MotivoSemEnvio },
  canAnexar: boolean
): { texto: string; anexos: AnexoDeSaida[] } {
  if (r.items.length === 0) return { texto: FRASE_DO_MOTIVO[r.motivo ?? "nao_encontrado"], anexos: [] };
  const anexos: AnexoDeSaida[] = [];
  const blocos: string[] = [];
  const limite = limiteDeAnexoBytes();
  for (const d of r.items) {
    const nome = nomeNaConversa(d.nome);
    const versao = d.versao !== null ? ` (versão ${d.versao})` : "";
    if (d.tipo === "certidoes_link") {
      const ate = dataLocal(d.expiraEm);
      blocos.push(`Link das certidões do negócio:\n${d.linkAssinado}${ate ? `\nVálido até ${ate}.` : ""}`);
    } else if (canAnexar && d.tamanhoBytes <= limite) {
      anexos.push({ url: d.linkAssinado, nome: nomeDeArquivoSeguro(d.nome), mime: d.mime, tamanhoBytes: d.tamanhoBytes, legenda: legendaDoAnexo(d) });
      blocos.push(`Enviei "${nome}"${versao}.`);
    } else {
      blocos.push(`Aqui está "${nome}"${versao}:\n${d.linkAssinado}\nO link vale por 10 minutos.`);
    }
  }
  return { texto: blocos.join("\n\n"), anexos };
}
