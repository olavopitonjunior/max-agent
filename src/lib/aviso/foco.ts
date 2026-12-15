import { query } from "../db";
import { conversationKey } from "../phone";
import { negociosNomeadosNoTexto, normalizar } from "@/graph/ancora-do-envio";
import { negociosDoMapa, REFERENCIA_TTL_MS, type ItemReferenciado, type MapaDeReferencias } from "@/graph/referencias";
import type { Aviso } from "./schema";

/**
 * Foco de 12 h no negócio do aviso "contrato pronto" (Newton).
 *
 * O aviso oferece 1 contrato, 2 pasta, 3 certidões. A pessoa que responde com TEXTO LIVRE ("manda as certidões",
 * "agora manda o contrato"), sem citar o negócio, fala do negócio do aviso. Passadas 12 h (o mesmo prazo do número
 * solto, `NUMERO_VALIDADE_MS`), deixa de falar: o pedido sem negócio volta a perguntar de qual.
 *
 * O foco NÃO é um id solto no prompt. O código o põe no mapa de referências como um item `negocio` com número, e o
 * modelo só diz "numero": o despachante resolve esse número pelo mesmo caminho de sempre (e o nome citado pela pessoa
 * continua vencendo o número do modelo). O id real nunca vai ao modelo.
 */

export const FOCO_DO_AVISO_MS = 12 * 60 * 60 * 1000;

export interface FocoDoAviso {
  negocioId: string;
  rotulo: string;
}

export interface DadosDoFoco {
  /**
   * A última linha ENVIADA da outbox deste telefone, desde `desde`, cujo aviso oferece `enviar_contrato`
   * (a oferta só existe para quem tem `document.send`), da MESMA org da identidade (o telefone pode existir em mais de
   * uma). Mais nova primeiro: o aviso mais novo troca o foco.
   */
  ultimo(phone: string, orgId: string, desde: Date): Promise<{ id: string; aviso: Aviso | null; title: string } | null>;
}

export const dadosDoFoco: DadosDoFoco = {
  async ultimo(phone, orgId, desde) {
    const rows = await query<{ id: string; aviso: Aviso | null; title: string }>(
      `SELECT id, aviso, title
         FROM outbox
        WHERE phone = $1 AND org_id = $2 AND status = 'sent' AND sent_at >= $3
          AND aviso->'acoes' @> '[{"id":"enviar_contrato"}]'
        ORDER BY sent_at DESC LIMIT 1`,
      [phone, orgId, desde]
    );
    return rows[0] ?? null;
  },
};

/** Uma linha, com teto folgado: o corte de 80 é no prompt, DEPOIS do `tokenizar` (cortar antes partiria um CPF e o vazaria cru). */
function umaLinha(texto: string): string {
  return texto.replace(/\s+/g, " ").trim().slice(0, 300);
}

/**
 * O negócio do último aviso "contrato pronto" enviado a `phone` há menos de 12 h, ou `null`. Qualquer falha da
 * consulta é `null`: o foco é conforto, nunca derruba o turno.
 */
export async function focoDoContratoPronto(
  phone: string,
  orgId: string,
  agora: number,
  dados: DadosDoFoco = dadosDoFoco
): Promise<FocoDoAviso | null> {
  let linha: Awaited<ReturnType<DadosDoFoco["ultimo"]>>;
  try {
    linha = await dados.ultimo(conversationKey(phone), orgId, new Date(agora - FOCO_DO_AVISO_MS));
  } catch (err) {
    console.warn("[aviso] foco indisponível:", err instanceof Error ? err.message : String(err));
    return null;
  }
  if (!linha) return null;
  const acao = (linha.aviso?.acoes ?? []).find((a) => a.id === "enviar_contrato");
  const negocioId = typeof acao?.alvoId === "string" ? acao.alvoId.trim() : "";
  if (!negocioId) return null;
  const rotulo = umaLinha(linha.aviso?.negocio || linha.title || "") || "Negócio";
  return { negocioId, rotulo };
}

/**
 * Põe o negócio do foco no mapa de referências do turno e devolve o número dele.
 *
 *  - Mapa vigente que já lista o negócio: devolve o `n` que ele tem (nada duplica);
 *  - mapa vigente sem ele: acrescenta um item `negocio` com o próximo número (a lista que a pessoa leu fica intacta);
 *  - sem mapa vigente (nenhum, ou vencido pelo TTL): mapa novo, com `n = 1`.
 *
 * Pura: quem decide se o resultado vai para o state é o chamador (só quando o turno USOU a referência sintética).
 */
export function comFocoDoAviso(
  mapa: MapaDeReferencias | null,
  foco: FocoDoAviso,
  agora: number,
  turno: string
): { mapa: MapaDeReferencias; n: number } {
  const vigente = mapa && agora - mapa.criadoEm <= REFERENCIA_TTL_MS ? mapa : null;
  if (!vigente) {
    const item: ItemReferenciado = { n: 1, tipo: "negocio", id: foco.negocioId, rotulo: foco.rotulo };
    return { mapa: { criadoEm: agora, turno, itens: [item] }, n: 1 };
  }
  const existente = vigente.itens.find((i) => i.tipo === "negocio" && i.id === foco.negocioId);
  if (existente) return { mapa: vigente, n: existente.n };
  const n = vigente.itens.reduce((m, i) => Math.max(m, i.n), 0) + 1;
  const item: ItemReferenciado = { n, tipo: "negocio", id: foco.negocioId, rotulo: foco.rotulo };
  return { mapa: { ...vigente, itens: [...vigente.itens, item] }, n };
}

/** Código do título Newcore ("Cód 21658"): 5+ dígitos (o mesmo corte do `negociosNomeadosNoTexto`; menos é lista ou ano). */
const CODIGO_NO_TEXTO = /(?<!\d)\d{5,}(?!\d)/g;

/**
 * O texto da pessoa cita OUTRO negócio que não o do foco? Então o foco não vale neste turno: o modelo procura o negócio
 * citado, em vez de receber o do aviso como "o negócio sem citação".
 *
 *  - um código de 5+ dígitos no texto que o rótulo do foco não traz;
 *  - um negócio da lista vigente (que não é o do foco) citado pelo nome ou pelo código do título.
 *
 * Citar o próprio negócio do foco (código ou nome) mantém o foco. Pura.
 */
export function textoCitaOutroNegocio(
  texto: string,
  foco: FocoDoAviso,
  mapa: MapaDeReferencias | null,
  agora: number
): boolean {
  const doFoco = normalizar(foco.rotulo);
  const palavrasDoFoco = new Set(doFoco.split(" "));
  const codigos = normalizar(texto).match(CODIGO_NO_TEXTO) ?? [];
  // Código que não é o do foco vence qualquer coincidência de nome ("o 21700 da Maria Silva" com foco "21659 - Diana Silva").
  if (codigos.some((c) => !palavrasDoFoco.has(c))) return true;
  if (codigos.length > 0) return false;
  if (negociosNomeadosNoTexto(texto, [{ id: foco.negocioId, rotulo: foco.rotulo }]).length > 0) return false;
  const outros = negociosDoMapa(mapa, agora).filter((n) => n.id !== foco.negocioId);
  return negociosNomeadosNoTexto(texto, outros).length > 0;
}
