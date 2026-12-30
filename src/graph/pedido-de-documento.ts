import { NOMES_DE_ANEXO, NOMES_DE_SEMPRE, NOMES_SO_COMO_OBJETO } from "./ancora-do-envio";

/**
 * O substantivo de DOCUMENTO numa frase de pedido de arquivo ("manda o PDF do contrato", "quero as certidões").
 * UMA definição para o prefiltro de `enviar_documento` (`tools.ts`) e para `pedeDocumento` (abaixo), que decide se o
 * pedido NÃO é o envio de uma proposta para assinatura (aceite em produção, 05/12/2026). Os nomes de anexo vêm de
 * `NOMES_DE_ANEXO`, a lista única.
 */
export const SUBSTANTIVO_DE_DOCUMENTO = `(?:contrato|certid|(?<![\\w-])cndt?s?(?![\\w-])|relat[oó]rio|\\bzip\\b|pasta|documento|anexo|arquivo|\\bpdf\\b|${NOMES_DE_ANEXO})`;

/** Substantivos que só podem ser um ARQUIVO (sem "contrato" e "documento", que também nomeiam o ato de assinar). */
const SO_ARQUIVO = new RegExp(`(?:certid|(?<![\\w-])cndt?s?(?![\\w-])|relat[oó]rio|\\bzip\\b|pasta|anexo|arquivo|\\bpdf\\b|${NOMES_DE_SEMPRE})`, "i");
/** "Me manda o holerite", "quero o antecedentes criminais": o documento é o objeto do pedido, não um comentário ao lado. */
const OBJETO_DO_PEDIDO = new RegExp(
  `\\b(?:(?:mand|envi|pass|baix|encaminh|compartilh)(?:a|e|ar)|quero|queria|preciso|precisava|me\\s+d[ae])\\s+(?:(?:me|pra|para|mim|ai|aqui|agora|de|do|da|novo|o|a|os|as|um|uma|copia|pdf)\\s+)*(?:${NOMES_SO_COMO_OBJETO})`,
  "i"
);
const CONTRATO_OU_DOCUMENTO = /\b(?:contrato|documento)s?\b/i;
/** O objeto é a proposta (ou o rascunho, ou o código PROP-…): o envio é o de PROPOSTA, de sempre. */
const CITA_PROPOSTA = /\b(?:propost\w*|propsta|rascunho\w*)\b|\bprop-\d{4}-\d+\b/i;
/** "manda o contrato pra assinatura", "... pro comprador assinar": enviar PARA assinar, não pedir o arquivo. */
const ENVIAR_PARA_ASSINAR = /\b(?:contrato|documento)s?\s+(?:pra|para|p)\s+(?:a\s+)?assinatura\b|\bassinar\b/i;

/**
 * A frase pede um DOCUMENTO (o arquivo), e não o envio de uma proposta para assinatura? Pura, sobre o texto já
 * normalizado (minúsculas, sem acento). Só vale com `document.send` na política: sem ele ninguém chama isto.
 *
 *  - cita proposta/rascunho/PROP-…: não é pedido de documento;
 *  - tem substantivo de arquivo (pdf, certidão, relatório, zip, pasta, anexo, arquivo, nome de anexo): é;
 *  - só "contrato"/"documento": é, a menos que a frase mande o contrato PARA assinar.
 */
export function pedeDocumento(textoNormalizado: string): boolean {
  const t = textoNormalizado;
  if (CITA_PROPOSTA.test(t)) return false;
  if (SO_ARQUIVO.test(t) || OBJETO_DO_PEDIDO.test(t)) return true;
  return CONTRATO_OU_DOCUMENTO.test(t) && !ENVIAR_PARA_ASSINAR.test(t);
}
