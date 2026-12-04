/**
 * Orçamento de tempo do turno para o ANEXO de documento.
 *
 * As rotas do motor rodam em function de 60 s (`maxDuration = 60`) e o texto da resposta já saiu quando os anexos
 * começam. Cada passo de rede do anexo tem um teto próprio (Meta: download 15 s + upload 15 s + mensagem 10 s;
 * bridge do Newton: 45 s), e vários anexos saem em série, então a soma pode passar do que sobra da function. Sem
 * este orçamento o estouro mata a function no meio do envio e a pessoa fica sem o arquivo E sem o link. Aqui o teto
 * de cada passo vira o MENOR entre o da classe de upstream e o tempo que resta, e sem tempo o anexo é pulado: a
 * pessoa recebe o link na hora.
 *
 * Nada aqui mexe em `maxDuration` nem em config de deploy: é só a conta de quanto ainda cabe.
 */

/** Duração da function que roda o turno (igual ao `maxDuration` das rotas). */
export const TURNO_ORCAMENTO_PADRAO_MS = 60_000;

/** Piso aceito para a env: abaixo disso o valor é erro de digitação e cairia em "nunca anexa". */
const TURNO_ORCAMENTO_MINIMO_MS = 10_000;

/** Reserva no fim do orçamento para o commit da linha (o link tem a sua própria reserva, `FOLGA_DO_LINK_MS`). */
export const MARGEM_FINAL_DO_TURNO_MS = 5_000;

/** Menos que isto não dá para um passo de rede útil: o anexo é pulado e o link sai direto. */
export const PASSO_MINIMO_MS = 3_000;

/** Folga somada ao teto do texto do transporte na reserva do link de fallback (fila do pool, cinto, rede). */
export const FOLGA_DO_LINK_MS = 2_000;

/** Piso do prazo do link: mesmo sem sobra, o link é tentado (perder o link é pior que arriscar o fim da function). */
export const PISO_DO_LINK_MS = 1_000;

/** Orçamento do turno em ms: env `MAX_TURNO_ORCAMENTO_MS` (lida a cada chamada) ou 60 s. Valor inválido cai no padrão. */
export function orcamentoDoTurnoMs(): number {
  const n = Number(process.env.MAX_TURNO_ORCAMENTO_MS);
  return Number.isFinite(n) && n >= TURNO_ORCAMENTO_MINIMO_MS ? Math.floor(n) : TURNO_ORCAMENTO_PADRAO_MS;
}

/** Instante (epoch ms) em que os anexos devem ter acabado: início do turno + orçamento - margem do link. */
export function prazoFinalDosAnexosMs(inicioDoTurnoMs: number): number {
  return inicioDoTurnoMs + orcamentoDoTurnoMs() - MARGEM_FINAL_DO_TURNO_MS;
}

/** Quanto ainda cabe até o prazo final (pode ser negativo). */
export function restanteAteOPrazoMs(prazoFinalMs: number, agoraMs: number = Date.now()): number {
  return prazoFinalMs - agoraMs;
}

/**
 * Teto de UM passo de rede: o da classe de upstream, reduzido ao que resta até o prazo final. Sem prazo
 * (chamadas fora do loop de anexos) devolve o teto da classe, como sempre foi. `null` = sobrou menos que
 * `PASSO_MINIMO_MS`: quem chama não faz a chamada e cai no link.
 */
export function tetoDoPassoMs(tetoDaClasseMs: number, prazoFinalMs?: number, agoraMs: number = Date.now()): number | null {
  if (prazoFinalMs === undefined) return tetoDaClasseMs;
  const resta = Math.floor(restanteAteOPrazoMs(prazoFinalMs, agoraMs));
  if (resta < PASSO_MINIMO_MS) return null;
  return Math.min(tetoDaClasseMs, resta);
}

/**
 * Prazo (epoch ms) em que o passo do ANEXO deve ter acabado: o prazo final menos o teto do texto do transporte
 * (Meta 10 s, bridge do Newton 15 s) e a folga. O que sobra depois dele é reservado ao link de fallback.
 */
export function prazoDoPassoDoAnexoMs(prazoFinalMs: number, textoDoTransporteMs: number): number {
  return prazoFinalMs - (textoDoTransporteMs + FOLGA_DO_LINK_MS);
}

/**
 * Teto de rede do texto do link de fallback: o do transporte, reduzido ao que resta até o prazo final, com piso de
 * `PISO_DO_LINK_MS`. Nunca passa do teto do transporte.
 */
export function tetoDoLinkMs(textoDoTransporteMs: number, prazoFinalMs: number, agoraMs: number = Date.now()): number {
  const resta = Math.floor(restanteAteOPrazoMs(prazoFinalMs, agoraMs));
  return Math.min(textoDoTransporteMs, Math.max(resta, PISO_DO_LINK_MS));
}
