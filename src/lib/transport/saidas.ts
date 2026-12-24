import { urlDeDocumentoPermitida } from "./documento";
import type { Interativo, OpcaoInterativa } from "./types";

/**
 * Saídas ORDENADAS de um turno (PR-C do estúdio pelo WhatsApp): o que o passo determinístico quer entregar, antes
 * de se saber o que o provedor sabe fazer. `reply` continua sendo o texto do turno (histórico, auditoria e a
 * retentativa); `saidas` é a forma rica e só existe no turno que rodou o grafo.
 *
 * Duas camadas, de propósito:
 *  - `SaidaDoTurno`: a intenção (texto, botões com imagem opcional, imagem). Não sabe de provedor.
 *  - `Passo` (`planejarSaidas`): o que sai de fato para o provedor valendo (Meta: interativo com imagem no cabeçalho
 *    e imagem avulsa; Newton: texto numerado e a imagem como DOCUMENTO; sem nenhum dos dois: texto + link do estúdio).
 *    O envio (`inbound.ts`) e o playground (`planejarSaidas` sem rede) leem o MESMO plano.
 *
 * O link da imagem é o do CM (`/api/public/max-documento?t=…`, credencial de 10 min): fica só em memória do turno,
 * nunca no checkpoint, no banco nem em log. Toda URL passa por `urlDeDocumentoPermitida` ANTES de ir à Meta ou ao
 * bridge (aqui, e de novo em `transport/index.ts::sendImage`/`sendDocument`); recusada = sem imagem.
 */

export interface ImagemDeSaida {
  /** Link assinado do CM. Validado pelo planejador; fora da lista vira "sem imagem". */
  url: string;
  /** Nome do arquivo quando a imagem vai como documento (Newton): `propostas.jpg`, `arte-feed.jpg`... */
  nome: string;
}

export type SaidaDoTurno =
  | { tipo: "texto"; corpo: string }
  | {
      tipo: "botoes";
      /** Corpo da mensagem interativa (sem a linha "Responda ..."). */
      corpo: string;
      /** Até 3 opções tocáveis; o id é `op:<texto que a pessoa digitaria>`. */
      opcoes: OpcaoInterativa[];
      /** O texto equivalente sem botão (corpo + opções + "Responda ..."), para Newton, log e MAX_INTERACTIVE=off. */
      semBotao: string;
      imagem?: ImagemDeSaida;
      /** Texto (já com o link do estúdio) que entra quando a imagem NÃO chega à pessoa por qualquer motivo. */
      semImagem?: string;
    }
  | {
      tipo: "imagem";
      imagem: ImagemDeSaida;
      legenda?: string;
      /** Texto (com o link do estúdio) que entra no lugar da imagem que NÃO chegou. Várias imagens iguais viram UM aviso. */
      semImagem?: string;
    };

/** O que o provedor valendo sabe entregar. `interactive` já considera o kill switch `MAX_INTERACTIVE`. */
export interface CapacidadesDeSaida {
  interactive: boolean;
  images: boolean;
  documents: boolean;
}

/** Um envio concreto, na ordem em que sai. */
export type Passo =
  | {
      via: "texto";
      corpo: string;
      interativo?: Interativo;
      /** Interativo com imagem: o texto que entra no corpo (dele e do texto reserva) se a imagem não puder ser enviada. */
      semImagem?: string;
    }
  | { via: "imagem"; url: string; nome: string; legenda?: string; falhaTexto?: string }
  | { via: "documento"; url: string; nome: string; mime: string; legenda?: string; falhaTexto?: string };

/** O tipo declarado da imagem quando vai como documento (o CM entrega JPEG). */
export const MIME_DA_IMAGEM = "image/jpeg";

/** A forma texto de tudo que o turno disse, para `reply` (histórico e retentativa). Nunca leva link assinado. */
export function textoDasSaidas(saidas: readonly SaidaDoTurno[]): string {
  return saidas
    .map((s) => (s.tipo === "texto" ? s.corpo : s.tipo === "botoes" ? s.semBotao : (s.legenda ?? "")))
    .filter((t) => t.trim() !== "")
    .join("\n\n");
}

/** Teto do corpo de uma mensagem interativa (a Meta recusa mais que isto com 400). */
export const CORPO_INTERATIVO_MAXIMO = 1024;

/**
 * `corpo` + `aviso` (o texto do estúdio quando a imagem não vai) cabendo em `maximo`: o aviso (que leva o link) entra
 * inteiro e quem é cortado, com reticências, é o corpo.
 */
export function corpoComAviso(corpo: string, aviso: string | undefined, maximo: number = CORPO_INTERATIVO_MAXIMO): string {
  if (!aviso) return corpo;
  const reserva = Array.from(aviso).length + 1;
  const cs = Array.from(corpo);
  const cabe = Math.max(maximo - reserva, 0);
  const inicio = cs.length > cabe ? cs.slice(0, Math.max(cabe - 1, 0)).join("") + "…" : corpo;
  return Array.from(`${inicio}\n${aviso}`).slice(0, maximo).join("");
}

/** `href` da imagem quando a URL é do CM e tem a forma do download; `null` = tratar como sem imagem. */
export function urlDeImagemPermitida(url: unknown): string | null {
  return urlDeDocumentoPermitida(url)?.href ?? null;
}

/**
 * O plano de envio de `saidas` para um provedor com `caps`. Puro: sem rede, sem relógio, sem env.
 *
 * Botões: com interativo, UMA mensagem (imagem no cabeçalho quando permitida). Sem interativo, a imagem sai antes
 * (imagem avulsa; senão documento; senão nada) e depois o texto numerado; sem imagem entregue entra `semImagem`.
 * Imagem avulsa: imagem; senão documento; senão uma única nota de que o canal não envia imagem.
 */
export function planejarSaidas(saidas: readonly SaidaDoTurno[], caps: CapacidadesDeSaida): Passo[] {
  const passos: Passo[] = [];
  let notaEm = -1;
  for (const s of saidas) {
    if (s.tipo === "texto") {
      passos.push({ via: "texto", corpo: s.corpo });
      continue;
    }
    const url = s.tipo === "botoes" ? (s.imagem ? urlDeImagemPermitida(s.imagem.url) : null) : urlDeImagemPermitida(s.imagem.url);
    if (s.tipo === "botoes") {
      if (caps.interactive) {
        passos.push({
          via: "texto",
          // Se a Meta recusar a forma, este é o texto que vai no lugar (sem imagem: entra o texto do estúdio).
          corpo: url || !s.semImagem ? s.semBotao : `${s.semBotao}\n${s.semImagem}`,
          // Sem imagem válida o `semImagem` (com o link do estúdio) entra TAMBÉM no corpo dos botões: a pessoa lê o
          // corpo, não o texto reserva (que só vai se a Meta recusar a forma).
          interativo: {
            tipo: "botoes",
            corpo: url || !s.semImagem ? s.corpo : corpoComAviso(s.corpo, s.semImagem),
            opcoes: s.opcoes,
            ...(url ? { imagemUrl: url } : {}),
          },
          ...(url && s.semImagem ? { semImagem: s.semImagem } : {}),
        });
        continue;
      }
      let entregaImagem = false;
      if (url && s.imagem) {
        const falhaTexto = s.semImagem;
        if (caps.images) {
          passos.push({ via: "imagem", url, nome: s.imagem.nome, ...(falhaTexto ? { falhaTexto } : {}) });
          entregaImagem = true;
        } else if (caps.documents) {
          passos.push({ via: "documento", url, nome: s.imagem.nome, mime: MIME_DA_IMAGEM, ...(falhaTexto ? { falhaTexto } : {}) });
          entregaImagem = true;
        }
      }
      passos.push({ via: "texto", corpo: entregaImagem || !s.semImagem ? s.semBotao : `${s.semBotao}\n${s.semImagem}` });
      continue;
    }
    // Imagem avulsa.
    const falhaTexto = s.semImagem;
    if (url && caps.images) {
      passos.push({ via: "imagem", url, nome: s.imagem.nome, ...(s.legenda ? { legenda: s.legenda } : {}), ...(falhaTexto ? { falhaTexto } : {}) });
    } else if (url && caps.documents) {
      passos.push({ via: "documento", url, nome: s.imagem.nome, mime: MIME_DA_IMAGEM, ...(s.legenda ? { legenda: s.legenda } : {}), ...(falhaTexto ? { falhaTexto } : {}) });
    } else if (notaEm < 0) {
      notaEm = passos.length;
    }
  }
  // Uma nota só, mesmo com várias imagens, no lugar da primeira (o link do estúdio vem na mensagem seguinte do passo).
  if (notaEm >= 0) passos.splice(notaEm, 0, { via: "texto", corpo: "Não consigo enviar a imagem por este canal. Ela está no estúdio." });
  return passos;
}
