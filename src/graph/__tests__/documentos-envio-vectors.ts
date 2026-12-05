/**
 * Vetor do `document.send` (PR3 do envio de documentos), copiado de
 * `contractmaker/apps/web/src/lib/max/__tests__/query-vectors.ts`
 * (chave `document.send.user`, CM `staging` 153662b, `docs/max.md` §19.5.1), com UMA diferença deliberada: o
 * `link_assinado` usa a forma que o CM realmente emite (`/api/public/max-documento?t=<token>`). O literal do CM
 * ficou na forma antiga (`.../max-documento/TOKEN.ASSINATURA`; lá só ilustra o formato do item e o CM não o valida),
 * e foi esse literal velho que deixou este lado passar com um contrato que o CM não cumpre. O `query-vectors.ts` do CM
 * deve ser atualizado para `?t=`.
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
  '{"items":[{"tipo":"contrato","nome":"Contrato de Compra e Venda.pdf","mime":"application/pdf","tamanho_bytes":183204,"versao":2,"link_assinado":"https://app.example.test/api/public/max-documento?t=TOKEN.ASSINATURA","expira_em":"2026-12-04T12:10:00.000Z"}]}';

/** A origem do link do vetor: o teste a põe em `CONTRACTMAKER_API_URL` (o link é da mesma origem da plataforma). */
export const ORIGEM_DO_VETOR = "https://app.example.test";

/**
 * VETOR DE PARIDADE do link de download, a forma EXATA que o CM emite (`documentoLink` em
 * `contractmaker/apps/web/src/lib/max/documento-link.ts`: `${publicAppBaseUrl()}/api/public/max-documento?t=${token}`;
 * o teste `apps/web/src/lib/max/__tests__/documento-link.test.ts` afirma `/api/public/max-documento?t=` e o token
 * `base64url(payload).base64url(mac)`). Rota ESTÁTICA (teto de 2048 rotas da Vercel): a forma em path
 * (`/api/public/max-documento/<token>`) nunca esteve no ar e é recusada. O token deste literal é de teste (HMAC com
 * chave que não é segredo de ninguém). O mesmo literal está nos testes do bridge (`document-guard`).
 */
export const TOKEN_DE_DOWNLOAD_DO_CM =
  "eyJvaWQiOiJvcmctMSIsInVpZCI6InVzZXItMSIsImRpZCI6ImRlYWwtMSIsInQiOiJjb250cmF0byIsImFpZCI6ImFydC0xIiwidiI6MywiZXhwIjoxNzk2Mzg5ODAwMDAwfQ.1pcrupsMbzZ-KLCwXD0IMtKCcWq77bs-U6ZJk0oqrSg";
export const LINK_DE_DOWNLOAD_DO_CM = `https://staging.imobpro.ia.br/api/public/max-documento?t=${TOKEN_DE_DOWNLOAD_DO_CM}`;
