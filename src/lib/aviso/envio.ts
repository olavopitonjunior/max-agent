import {
  lerDocumento,
  lerDocumentoParaEnviar,
  lerMotivoSemEnvio,
  limpo,
  renderEnvioDeDocumento,
  semLinkAssinado,
  SEM_DOCUMENTOS_NEGOCIO,
  transportePodeAnexar,
  type DocumentoItem,
  type DocumentoParaEnviar,
  type MotivoSemEnvio,
  type TipoDeEnvio,
} from "@/graph/documentos";
import { acrescentarReferencias, DOCUMENTOS_COM_CODIGO, numerarLista } from "@/graph/referencias";
import { ENVIO_NAO_AUTORIZADO } from "@/graph/resposta-do-envio";
import type { RespostaDoBotao } from "@/lib/atividade-botao";
import { descartarSeVazou, type ResultadoDeLeitura } from "@/lib/scope";

/**
 * Envio a partir do toque/número do AVISO "contrato pronto" (Newton): `enviar_contrato` (1), `enviar_pasta` (2) e
 * `enviar_certidoes` (3). Quem chama é o `rotearBotaoDeAviso`, DEPOIS de conferir a linha da outbox (existe, enviada,
 * mesma org, mesmo telefone, 72h) e de tirar o `negocioId` da ação gravada: aqui só se decide o que pedir ao CM e como
 * entregar.
 *
 * É o mesmo contrato do `enviar_documento` do despachante (`despachante.ts`, bloco `document.send`), sem modelo no meio:
 *  - o servidor recebe EXATAMENTE `{negocio_id, tipo}` (a lista da pasta, só `{negocio_id}`);
 *  - parse ESTRITO (R54): `motivo` fora do conjunto fechado, `motivo` junto de item, mais de um item, item fora do
 *    contrato ou de tipo diferente do pedido derrubam a resposta inteira (`TEXTO_ENVIO_FALHOU`, nada sai);
 *  - o texto e os anexos saem do `renderEnvioDeDocumento`.
 *
 * ── Link assinado ────────────────────────────────────────────────────────────
 *
 * O link do CM é credencial (10 minutos, 5 downloads) e nunca vai ao que se grava. Mesmas formas do despachante:
 *  - `anexos` (com `url` real) e `textosDeEnvio` (texto REAL do sistema, com o link quando não há anexo) são o canal
 *    cru do turno: quem entrega os lê, e o grafo os blinda para o estado (`blindarEnvioDeDocumento`);
 *  - `reply` é o que se grava e se devolve ao histórico, JÁ sem o link (`[link enviado]` no lugar).
 *
 * ── Pasta ("2") ─────────────────────────────────────────────────────────────
 *
 * Não envia nada: lista os anexos e deixa no estado o mesmo que o `listar_documentos` do despachante + a pergunta de
 * "qual arquivo?" do `enviar_documento` deixam: o mapa de referências (`referencias`, tipo `documento`, `pai` =
 * negócio, código `arq-xxxx`) e a pergunta em aberto (`envioEmAberto`, com os códigos listados). A resposta seguinte
 * da pessoa ("a matrícula", "o RG") é casada pelo grafo com os arquivos listados (um por vez), sem depender do
 * modelo, e o `enviar_documento` volta a ser oferecido. A lista sai com marcadores, não numerada: a escolha é pelo
 * nome (como a pergunta do despachante), e um "2" solto não promete apontar um arquivo.
 */

export const TEXTO_ENVIO_FALHOU = "Não consegui buscar o arquivo agora. Tente de novo em instantes.";
const PERGUNTA_DA_PASTA = "Envio um arquivo por vez. Me diga o nome do arquivo que você quer primeiro?";

export type AcaoDeEnvio = "enviar_contrato" | "enviar_pasta" | "enviar_certidoes";

const TIPO_DA_ACAO: Record<Exclude<AcaoDeEnvio, "enviar_pasta">, TipoDeEnvio> = {
  enviar_contrato: "contrato",
  enviar_certidoes: "certidoes_zip",
};

export type ConsultaDoAviso = (verb: string, args: Record<string, unknown>) => Promise<ResultadoDeLeitura | null>;

function resposta(reply: string, evento: string, extra: Partial<RespostaDoBotao> = {}): RespostaDoBotao {
  return { reply, fluxo: null, evento: `aviso_botao_${evento}`, ...extra };
}

/**
 * A rede de segurança da regra 5, a MESMA do `executarLeitura` do despachante. Aqui qualquer item removido derruba a
 * resposta (`null`): um envio com parte do contrato do CM descartada não é um envio confiável.
 */
function semVazamento(r: ResultadoDeLeitura, kind: "user" | "broker"): ResultadoDeLeitura | null {
  const seguros = descartarSeVazou(r.items, kind);
  return seguros.length === r.items.length ? { ...r, items: seguros } : null;
}

export async function executarEnvioDoAviso(p: {
  acao: AcaoDeEnvio;
  /** Tipo da identidade: a rede de segurança da regra 5 (`descartarSeVazou`) depende dele, como no despachante. */
  kind: "user" | "broker";
  negocioId: string;
  policy: readonly string[];
  consultar: ConsultaDoAviso;
  fromPhone: string;
  inboundEmMs: number | null;
  agora: number;
  turno: string;
  /** O rótulo do negócio (o do aviso), para o mapa de referências da pasta; ausente = "Negócio". */
  rotuloDoNegocio?: string;
}): Promise<RespostaDoBotao> {
  const pasta = p.acao === "enviar_pasta";
  // A pasta lista (`document.list`) e a pergunta seguinte envia (`document.send`): sem as duas, nem começa.
  const permitido = p.policy.includes("document.send") && (!pasta || p.policy.includes("document.list"));
  if (!permitido) return resposta(ENVIO_NAO_AUTORIZADO, "envio_sem_permissao");

  return pasta ? listarPasta(p) : enviarArquivo(p, TIPO_DA_ACAO[p.acao as keyof typeof TIPO_DA_ACAO]);
}

async function enviarArquivo(p: Parameters<typeof executarEnvioDoAviso>[0], tipo: TipoDeEnvio): Promise<RespostaDoBotao> {
  let r: ResultadoDeLeitura | null;
  try {
    r = await p.consultar("document.send", { negocio_id: p.negocioId, tipo });
  } catch {
    r = null;
  }
  if (r) r = semVazamento(r, p.kind);
  if (!r) return resposta(TEXTO_ENVIO_FALHOU, "envio_falha");

  const motivo = lerMotivoSemEnvio(r.motivo);
  const lidos = r.items.map(lerDocumentoParaEnviar);
  const validos = lidos.filter((it): it is DocumentoParaEnviar => it !== null);
  const coerente =
    motivo !== null &&
    validos.length === lidos.length &&
    validos.length <= 1 &&
    !(validos.length > 0 && motivo !== undefined) &&
    validos.every((it) => it.tipo === tipo);
  if (!coerente) {
    // Sem o conteúdo no log: nome de arquivo é dado de terceiros e o link assinado é credencial.
    console.error(`[aviso-envio] document.send fora do contrato (${r.items.length} item(ns))`);
    return resposta(TEXTO_ENVIO_FALHOU, "envio_falha");
  }

  const envio = renderEnvioDeDocumento(
    { items: validos, ...(motivo ? { motivo: motivo as MotivoSemEnvio } : {}) },
    transportePodeAnexar(p.fromPhone, p.inboundEmMs)
  );
  if (validos.length === 0) return resposta(envio.texto, "envio_recusado");
  return resposta(semLinkAssinado(envio.texto), "envio_ok", { anexos: envio.anexos, textosDeEnvio: [envio.texto] });
}

async function listarPasta(p: Parameters<typeof executarEnvioDoAviso>[0]): Promise<RespostaDoBotao> {
  let r: ResultadoDeLeitura | null;
  try {
    r = await p.consultar("document.list", { negocio_id: p.negocioId });
  } catch {
    r = null;
  }
  if (r) r = semVazamento(r, p.kind);
  if (!r) return resposta(TEXTO_ENVIO_FALHOU, "pasta_falha");

  const lidos = r.items.map(lerDocumento);
  if (lidos.some((it) => it === null)) {
    console.error(`[aviso-envio] document.list fora do contrato (${lidos.filter((it) => it === null).length}/${lidos.length} itens)`);
    return resposta(TEXTO_ENVIO_FALHOU, "pasta_falha");
  }
  // Só o anexo é enviável por código; contrato e contrato assinado saem pelo `tipo` ("1").
  const anexos = (lidos as DocumentoItem[]).filter((d) => d.origem === "anexo");
  if (anexos.length === 0) return resposta(SEM_DOCUMENTOS_NEGOCIO, "pasta_vazia");

  // Mapa novo deste turno: o negócio (para a âncora do envio dizer de qual) e os arquivos com código e dono.
  const base = numerarLista({
    items: [{ id: p.negocioId, ...(p.rotuloDoNegocio ? { titulo: p.rotuloDoNegocio } : {}) }],
    tipo: "negocio",
    anterior: null,
    turno: p.turno,
    agora: p.agora,
  }).mapa;
  const { mapa, refs } = acrescentarReferencias({
    anterior: base,
    itens: anexos.map((d) => ({ id: d.id, rotulo: d.nome, categoria: d.categoria, criadoEm: d.criadoEm })),
    pai: p.negocioId,
    turno: p.turno,
    agora: p.agora,
  });

  const mostrados = anexos.slice(0, DOCUMENTOS_COM_CODIGO);
  const linhas = mostrados.map((d, i) => {
    const nome = limpo(d.nome) || "Documento";
    const categoria = d.categoria ? limpo(d.categoria.replace(/_/g, " ")) : "";
    return `- ${nome}${categoria ? ` (${categoria})` : ""}`;
  });
  const corte = anexos.length > mostrados.length ? [`Mostrando os ${mostrados.length} primeiros.`] : [];
  const reply = ["Documentos da pasta:", ...linhas, ...corte, "", PERGUNTA_DA_PASTA].join("\n");
  // Só os arquivos que a pessoa LEU valem como resposta (os códigos que o mapa atribuiu a eles).
  const listados = mostrados.map((d) => refs.get(d.id)).filter((r): r is string => !!r);
  return resposta(reply, "pasta_ok", {
    referencias: mapa,
    envioEmAberto: { refs: [...new Set(listados)], falhas: 0, criadoEm: p.agora },
  });
}
