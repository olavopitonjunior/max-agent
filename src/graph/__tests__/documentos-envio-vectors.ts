/**
 * Vetor do `document.send` (PR3 do envio de documentos), COPIADO byte a byte de
 * `contractmaker/apps/web/src/lib/max/__tests__/query-vectors.ts`
 * (chave `document.send.user`, CM `staging` 153662b, `docs/max.md` §19.5.1).
 *
 * Só existe a forma do usuário: o corretor comissionado nunca recebe este verbo
 * (o servidor responde `{"items":[]}` mesmo com a política concedendo), então não há
 * vetor `.broker`.
 *
 * Literal de propósito: derivar dos tipos daqui acompanharia uma renomeação do outro
 * lado em silêncio, que é o defeito que o vetor existe para pegar. A ordem das chaves
 * é parte do contrato (o corpo HTTP a preserva).
 */
export const VETOR_DOCUMENT_SEND_USER =
  '{"items":[{"tipo":"contrato","nome":"Contrato de Compra e Venda.pdf","mime":"application/pdf","tamanho_bytes":183204,"versao":2,"link_assinado":"https://app.example.test/api/public/max-documento/TOKEN.ASSINATURA","expira_em":"2026-12-04T12:10:00.000Z"}]}';

/** A origem do link do vetor: o teste a põe em `CONTRACTMAKER_API_URL` (o link é da mesma origem da plataforma). */
export const ORIGEM_DO_VETOR = "https://app.example.test";
