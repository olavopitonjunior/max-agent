import { describe, expect, it } from "vitest";
import { pecaPedida } from "../studio-pecas";

/**
 * `pecaPedida` é uma gramática POSITIVA e curta, sem lista de bloqueio:
 * [saudação] + verbo de criar + objeto de marketing + ligação curta + assunto, tudo colado.
 * O que não bate com a frase inteira não é pedido de peça: segue o fluxo normal do Max.
 */
describe("pecaPedida: só reconhece a frase de criar uma peça", () => {
  it.each([
    "quero ver os resultados da campanha",
    "quero saber o resultado da análise de crédito",
    "monte uma proposta para o lançamento Aurora",
    "faça o lançamento do aluguel",
    "quero cadastrar novos corretores",
    "preciso do resultado da vistoria",
    "quero marcar uma visita aberta para sábado",
    "gere o contrato do lançamento",
    "quero ver meus resultados",
    "preciso dos resultados do mês",
    "faça o recrutamento de dois corretores hoje",
    "crie um depoimento",
    "quero fazer um depoimento",
    "quero um lançamento",
    "monte o lançamento do prédio novo",
    "preciso agendar uma visita aberta",
    "prepare a visita aberta de sábado",
    "faça a visita aberta no imóvel 3",
    "gere o resultado de vendas do trimestre",
    "quero ver os depoimentos dos clientes",
    "crie um lançamento no sistema",
    "preciso recrutar novos corretores para a equipe",
    "quero saber o resultado da visita aberta",
    "monte a proposta do lançamento Aurora com o card do contrato",
    "gere a ficha de crédito do depoimento",
    "pode criar uma visita aberta?",
    "quero atualizar os dados do lançamento",
    "faça a análise de resultados do imóvel",
    "crie o recrutamento no CRM",
    // as da segunda revisão
    "preciso das imagens do lançamento Vista Mar",
    "crie um lembrete para postar o lançamento amanhã",
    "quero cadastrar um lançamento para publicar no site",
    "preciso do resultado do ITBI para publicar",
    "crie uma tarefa para fazer o card de resultados",
    // "para postar/publicar/divulgar" sozinho não basta
    "quero divulgar meus resultados",
    "crie um depoimento para postar",
    "quero divulgar um lançamento",
    "faça um resumo dos resultados para publicar",
    // não é pedido, é conversa
    "não crie um card de resultados",
    "explica o card de resultados",
    "como faço um card de depoimento?",
    // card geral e Dica de visita seguem o caminho de sempre
    "Crie um card de um imóvel da minha carteira com o preço em destaque",
    "Crie um card educativo sobre resultados do mercado",
    "Crie um carrossel educativo para proprietários",
    "Crie uma dica de visita para o cliente",
    "o que é um depoimento?",
    "não quero um lançamento",
    "como funciona a visita aberta",
    "explica o recrutamento",
    // terceira revisão: "vendas/resultados" seguido de outro assunto vai para a carteira ou para outro fluxo
    "crie um card de vendas do apartamento do Centro",
    "quero o anúncio de vendas do apartamento 302",
    "crie um card de resultados da vistoria",
    "crie um card do resultado da análise de crédito",
    "crie um post de vendas da casa da Rua Augusta",
    "faça uma peça de resultados para divulgar",
  ])("não é peça: %s", (texto) => {
    expect(pecaPedida(texto)).toBeNull();
  });

  it.each([
    ["Crie um card com meus resultados", "results-card"],
    ["me faz um card de resultados", "results-card"],
    ["quero uma arte das minhas vendas", "results-card"],
    ["monte um post com os resultados do ano", "results-card"],
    ["gere um story com meus resultados", "results-card"],
    ["preciso de um card de resultados", "results-card"],
    ["crie um card de vendas", "results-card"],
    ["Crie um card de resultados.", "results-card"],
    ["crie um card dos meus resultados!", "results-card"],
    ["crie um card de resultados do corretor", "results-card"],
    ["crie um card de resultados do ano", "results-card"],
    ["crie um card de resultados dos últimos 12 meses", "results-card"],
    ["crie um card de vendas minhas", "results-card"],
    ["Crie um card de visita aberta para o imóvel", "open-house-card"],
    ["monte um card de open house", "open-house-card"],
    ["preciso de um post de visita aberta", "open-house-card"],
    ["faça uma arte de casa aberta no sábado", "open-house-card"],
    ["Crie um card de depoimento de cliente", "testimonial-card"],
    ["quero uma arte com depoimento de cliente", "testimonial-card"],
    ["monte um post com depoimento de cliente", "testimonial-card"],
    ["gere um story de depoimento", "testimonial-card"],
    ["Crie uma peça de recrutamento de corretores", "recruit-card"],
    ["bom dia, crie um post de recrutamento", "recruit-card"],
    ["monte um post para recrutar corretores", "recruit-card"],
    ["faça um card de recrutamento", "recruit-card"],
    ["Crie um card de lançamento", "launch-card"],
    ["crie um anúncio de lançamento", "launch-card"],
    ["quero montar um card de lançamento", "launch-card"],
    ["monte uma arte do lançamento", "launch-card"],
    ["faça um post do lançamento Aurora", "launch-card"],
    ["gere uma peça de lançamento imobiliário", "launch-card"],
  ])("é peça: %s -> %s", (texto, layout) => {
    expect(pecaPedida(texto)).toBe(layout);
  });
});
