/**
 * Vetor do `desempenho.get` (fatia 6c, entrega 2), COPIADO byte a byte de
 * `contractmaker/apps/web/src/lib/max/__tests__/query-vectors.ts`
 * (chave `desempenho.get`, produção; contrato em `docs/max.md` §12.6 e §18.15).
 *
 * Só existe a forma do usuário: o corretor comissionado nunca recebe este verbo (o servidor
 * responde `{"items":[]}`), então não há vetor `.broker`. Este vetor traz as cinco seções de uma vez
 * (`metas`, `checkin`, `combinados`, `ranking` e `time`); o servidor só devolve `time` a quem lidera.
 *
 * Literal de propósito: derivar dos tipos daqui acompanharia uma renomeação do outro lado em
 * silêncio, que é o defeito que o vetor existe para pegar. A ordem das chaves é parte do contrato
 * (o corpo HTTP a preserva).
 */
export const VETOR_DESEMPENHO_GET_USER =
  '{"items":[{"metas":{"mes":"2026-12","linhas":[{"indicador":"Ligações concluídas","unidade":"quantidade","alvo":40,"feito":25,"falta":15,"estimado":false}]},"checkin":{"estado":"pendente","aberto":true,"periodoInicio":"2026-12-21","periodoFim":"2026-12-27","fechaEm":"2026-12-28T15:00:00.000Z","perguntas":[{"chave":"kd-1","nome":"Ligações","pergunta":"Quantas ligações você fez?","valor":null}]},"combinados":[{"ref":"act-1","texto":"Ligar para 5 leads até sexta","prazo":"2026-12-30","estado":"aberto","podeConcluir":true}],"ranking":{"mes":"2026-12","indicador":"Ligações concluídas","posicao":2,"de":6,"meuValor":25,"estimado":false},"time":[{"ref":"user-2","nome":"Ana Souza","checkinAberto":true,"podeLembrar":true}]}]}';
