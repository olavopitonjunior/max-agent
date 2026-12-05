import { isIP } from "node:net";
import { imobproBase } from "../http";

/**
 * Peças do ANEXO de documento (`enviar_documento`, PR4) que o transporte e o grafo compartilham.
 * Vivem aqui, e não em `graph/documentos.ts`, para a camada `lib` não importar do grafo (o grafo já importa
 * daqui, e `documentos.ts` reexporta o que os testes e o despachante sempre leram de lá).
 */

/** O teto de um anexo por este canal: 25 MB, ou `MAX_DOCUMENTO_ENVIO_MAX_BYTES` (inteiro positivo), lido a cada chamada. */
export const LIMITE_PADRAO_DE_ANEXO_BYTES = 25 * 1024 * 1024;
export function limiteDeAnexoBytes(): number {
  const n = Number(process.env.MAX_DOCUMENTO_ENVIO_MAX_BYTES);
  return Number.isSafeInteger(n) && n > 0 ? n : LIMITE_PADRAO_DE_ANEXO_BYTES;
}

/**
 * Nome de arquivo vindo do servidor (digitado por terceiros) -> nome seguro para o anexo e para a linha de WhatsApp:
 * sem controle/bidi/quebra de linha (viram espaço), só o ÚLTIMO trecho depois de `/` ou `\\` (nunca `../`), sem ponto
 * à frente nem `..`, até 120 caracteres. Vazio vira `documento`. Mantém `_` (é o nome que a pessoa vai salvar).
 */
export function nomeDeArquivoSeguro(v: string): string {
  const semControle = v.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ");
  const ultimo = semControle.split(/[\\/]+/).map((t) => t.trim()).filter(Boolean).pop() ?? "";
  const nome = ultimo.replace(/\.{2,}/g, ".").replace(/\s+/g, " ").replace(/^[.\s]+/, "").slice(0, 120).trim();
  return nome || "documento";
}

/**
 * A JANELA DE 24 h DA META, para anexar. A Cloud API só aceita mensagem livre (e documento é livre) até 24 h
 * depois da última mensagem da PESSOA. Regra deste motor: anexo só com a janela aberta com 1 h de folga (23 h),
 * porque o upload e o envio levam segundos e uma janela que fecha no meio vira erro 131047 depois do 200.
 *
 *  - Resposta a uma mensagem que acabou de chegar: a janela está aberta por definição (quem escreveu agora).
 *  - Linha da fila processada tarde (retentativa, represamento): vale o instante da mensagem recebida que a
 *    própria linha guarda (`timestamp_ms`); mais velha que 23 h = fechada.
 *  - Sem o instante: quem chama consulta `conversation_window` (`janelaDeAnexoAberta` em `janela24h.ts`).
 */
export const JANELA_DE_ANEXO_MS = 23 * 60 * 60 * 1000;

/**
 * `true` = aberta. `inboundAtMs` AUSENTE (null/undefined) = a resposta é a uma mensagem recém-chegada. Um número
 * que não é instante (NaN, infinito, <= 0) NÃO é "ausente": conta como fechada, nunca como aberta por engano.
 */
export function janelaDeAnexoAbertaPorInstante(inboundAtMs: number | null | undefined, agora = Date.now()): boolean {
  if (inboundAtMs === null || inboundAtMs === undefined) return true;
  if (typeof inboundAtMs !== "number" || !Number.isFinite(inboundAtMs) || inboundAtMs <= 0) return false;
  return agora - inboundAtMs < JANELA_DE_ANEXO_MS;
}

// ─── O link do arquivo (SSRF) ───────────────────────────────────────────────

/**
 * O download assinado do CM mora só aqui, como `GET <origem>/api/public/max-documento?t=<token>` (rota ESTÁTICA, por
 * causa do teto de 2048 rotas da Vercel). O token é `base64url(payload).base64url(mac)`. A forma antiga em path
 * (`/api/public/max-documento/<token>`) nunca esteve no ar e é RECUSADA de propósito (sem compatibilidade).
 *
 * Vetor de paridade com o CM (`apps/web/src/lib/max/documento-link.ts` + `__tests__/documento-link.test.ts`, que
 * afirma `/api/public/max-documento?t=` e o token `<b64url>.<b64url>`): o mesmo literal está nos testes do bridge.
 */
export const CAMINHO_DO_DOWNLOAD = "/api/public/max-documento";
// O token real do CM é base64url(payload) + "." + base64url(mac): DOIS segmentos não vazios (nada de `t=........`, `a.b.c`).
const QUERY_DO_DOWNLOAD = /^\?t=(?=.{8,}$)[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

/**
 * A FORMA do link de download (sem olhar o host): `pathname` exato, sem barra final, e a query composta SÓ do
 * parâmetro `t` (um, com o alfabeto do token). Sem fragmento. Parâmetro extra, `t` duplicado/vazio/curto: recusado.
 */
export function formaDoLinkDeDownloadValida(url: URL): boolean {
  return url.pathname === CAMINHO_DO_DOWNLOAD && QUERY_DO_DOWNLOAD.test(url.search) && url.hash === "";
}

function hostLimpo(h: string): string {
  return h.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
}

/** Host que NUNCA é destino de download do motor, esteja ou não na lista: loopback, IP literal e nomes internos. */
function hostInterno(host: string): boolean {
  if (!host) return true;
  if (isIP(host) !== 0) return true;
  return host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal");
}

/** `host` ou URL de uma entrada de `MAX_DOCUMENTO_ORIGENS` -> host limpo ("" se não der). */
function hostDaEntrada(entrada: string): string {
  const e = entrada.trim();
  if (!e) return "";
  if (e.includes("://")) {
    try {
      return hostLimpo(new URL(e).hostname);
    } catch {
      return "";
    }
  }
  return hostLimpo(e);
}

/**
 * Os hosts de onde o motor aceita baixar um documento: o da base que ele já usa para chamar o CM
 * (`CONTRACTMAKER_API_URL`) e os de `MAX_DOCUMENTO_ORIGENS` (lista separada por vírgula, para o subdomínio de
 * rede ou o staging que o CM usa ao montar o link). Lidos a cada chamada.
 */
export function origensDeDocumento(): Set<string> {
  const hosts = new Set<string>();
  const base = hostDaEntrada(imobproBase());
  if (base) hosts.add(base);
  for (const e of (process.env.MAX_DOCUMENTO_ORIGENS ?? "").split(",")) {
    const h = hostDaEntrada(e);
    if (h) hosts.add(h);
  }
  return hosts;
}

/**
 * Antes de QUALQUER download do lado do servidor: a URL do anexo vem de uma resposta de rede e o motor a busca
 * com a própria rede. Só passa `https`, sem credencial, sem porta, sem fragmento, com host da lista
 * (`origensDeDocumento`, e nunca loopback/IP/nome interno) e a forma EXATA `/api/public/max-documento?t=<token>`
 * (`formaDoLinkDeDownloadValida`). O literal recebido tem de ser o que o `URL` serializa (nada de espaço/quebra de
 * linha que o parser engoliria, nem `#` vazio). `null` = recusada (quem chama devolve o fallback e NÃO busca);
 * quem recusa NUNCA registra a URL nem a query (é o token).
 */
export function urlDeDocumentoPermitida(bruta: unknown): URL | null {
  if (typeof bruta !== "string" || bruta.length > 2048) return null;
  let url: URL;
  try {
    url = new URL(bruta);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  if (url.username || url.password || url.port) return null;
  // Host com ponto final (`host.`) é outro nome para o mesmo host: o CM nunca o emite, recusa.
  if (url.hostname.endsWith(".")) return null;
  if (bruta.includes("#") || url.href !== bruta) return null;
  const host = hostLimpo(url.hostname);
  if (hostInterno(host)) return null;
  if (!origensDeDocumento().has(host)) return null;
  if (!formaDoLinkDeDownloadValida(url)) return null;
  return url;
}

// ─── Leitura com teto ───────────────────────────────────────────────────────

/**
 * Lê o corpo em pedaços, contando os bytes, e desiste ao passar do `teto` SEM materializar o excedente (o
 * `Content-Length` pode mentir ou faltar). `null` = passou do teto (o corpo é cancelado).
 */
export async function lerCorpoAteOTeto(res: Response, teto: number): Promise<Uint8Array<ArrayBuffer> | null> {
  if (!res.body) {
    const data = new Uint8Array(await res.arrayBuffer());
    return data.byteLength > teto ? null : data;
  }
  const reader = res.body.getReader();
  const partes: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > teto) {
      await reader.cancel().catch(() => {});
      return null;
    }
    partes.push(value);
  }
  const data = new Uint8Array(total);
  let ate = 0;
  for (const p of partes) {
    data.set(p, ate);
    ate += p.byteLength;
  }
  return data;
}
