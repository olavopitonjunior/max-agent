import { describe, it, expect } from "vitest";
import { codigoDeNegocioNoTexto, indicioDeEtapa, negocioDoMapaParaOPedido, pedeDocumentoDoNegocio, codigoDoNegocioDaAtividade, pedeSoABuscaDoNegocio } from "../negocio-do-turno";
import type { MapaDeReferencias } from "../referencias";

const AGORA = 1_800_000_000_000;
const mapaCom = (...rotulos: string[]): MapaDeReferencias => ({
  criadoEm: AGORA - 60_000,
  turno: "m_anterior",
  itens: rotulos.map((rotulo, i) => ({ n: i + 1, tipo: "negocio" as const, id: `id-${i + 1}`, rotulo })),
});

describe("pedeDocumentoDoNegocio", () => {
  it.each([
    "Manda o contrato 21673",
    "Manda as certidões tbm",
    "me manda a pasta de certidões",
    "manda a matrícula do negócio 21673",
  ])("pedido de arquivo: %s", (t) => expect(pedeDocumentoDoNegocio(t)).toBe(true));

  it.each([
    "o contrato 21673 já foi assinado?",
    "como está o negócio 21673?",
    "manda o contrato pro Fulano",
    "oi",
  ])("não é pedido de arquivo: %s", (t) => expect(pedeDocumentoDoNegocio(t)).toBe(false));
});

describe("codigoDeNegocioNoTexto", () => {
  it.each([
    ["Manda o contrato 21673", "21673"],
    ["manda o contrato do negócio 21673 por favor", "21673"],
    ["cód 21673, o contrato", "21673"],
    ["Cód. 123456 contrato", "123456"],
    ["manda o contrato do negócio 2150", "2150"],
    ["manda o contrato do cód 2150", "2150"],
    ["manda o contrato do #2150", "2150"],
    ["manda o contrato 21673 do 21673", "21673"],
  ])("%s -> %s", (t, esperado) => expect(codigoDeNegocioNoTexto(t)).toBe(esperado));

  it.each([
    "manda o contrato do item 2",
    "manda o contrato do negócio 2",
    "manda o contrato do negócio 123",
    "manda o contrato 21673 e o 21674",
    "manda o contrato de 2025",
    "manda o contrato 2150",
    "me liga no 11 99999-9999 e manda o contrato",
    "manda o contrato do imóvel de R$ 450000",
    "manda o contrato",
  ])("sem código: %s", (t) => expect(codigoDeNegocioNoTexto(t)).toBeNull());
});

describe("negocioDoMapaParaOPedido (item 3)", () => {
  const pedido = (texto: string, mapa: MapaDeReferencias | null) => negocioDoMapaParaOPedido({ texto, mapa, agora: AGORA });

  it("um negócio no mapa e pedido sem código nem nome: é ele, com o n do mapa", () => {
    expect(pedido("Manda as certidões tbm", mapaCom("Cód 21673 - Venda Rua A"))).toEqual({ id: "id-1", rotulo: "Cód 21673 - Venda Rua A", n: 1 });
  });

  it("o negócio do mapa que não é o 1º mantém o n dele", () => {
    const mapa: MapaDeReferencias = { criadoEm: AGORA, turno: "x", itens: [{ n: 4, tipo: "negocio", id: "id-4", rotulo: "Venda Rua A" }, { n: 5, tipo: "documento", id: "d", rotulo: "Matricula.pdf", ref: "arq-abcd", pai: "id-4" }] };
    expect(pedido("manda o contrato", mapa)).toEqual({ id: "id-4", rotulo: "Venda Rua A", n: 4 });
  });

  it("mapa com 2 negócios: não reaproveita", () => {
    expect(pedido("Manda as certidões tbm", mapaCom("Venda Rua A", "Locação Rua B"))).toBeNull();
  });

  it("mapa vazio, ausente ou vencido: não reaproveita", () => {
    expect(pedido("Manda as certidões tbm", null)).toBeNull();
    expect(pedido("Manda as certidões tbm", { criadoEm: AGORA, turno: "x", itens: [] })).toBeNull();
    const vencido = { ...mapaCom("Venda Rua A"), criadoEm: AGORA - 31 * 60_000 };
    expect(pedido("Manda as certidões tbm", vencido)).toBeNull();
  });

  it("código no texto: é item 2, não este", () => {
    expect(pedido("Manda o contrato 21700", mapaCom("Cód 21673 - Venda Rua A"))).toBeNull();
  });

  it("nome de OUTRO negócio (frase de nome ou palavra com maiúscula): não reaproveita", () => {
    const mapa = mapaCom("Cód 21673 - Venda Rua A");
    expect(pedido("manda o contrato do negócio Pedro Silva", mapa)).toBeNull();
    expect(pedido("manda o contrato do Pedro", mapa)).toBeNull();
    expect(pedido("manda as certidões da Costa e Cancilleri", mapa)).toBeNull();
  });

  it("o nome do próprio negócio do mapa continua valendo", () => {
    expect(pedido("manda as certidões do Joao Silva", mapaCom("Venda Joao Silva"))).toEqual({ id: "id-1", rotulo: "Venda Joao Silva", n: 1 });
  });

  it("número da lista no texto ('item 1'): a pessoa já apontou, não reaproveita", () => {
    expect(pedido("manda o contrato do item 1", mapaCom("Venda Rua A"))).toBeNull();
    expect(pedido("me manda o contrato do negócio 1", mapaCom("Venda Rua A"))).toBeNull();
  });

  it("o que não pede arquivo não reaproveita", () => {
    expect(pedido("como está o contrato?", mapaCom("Venda Rua A"))).toBeNull();
  });
});

describe("indicioDeEtapa (o mesmo corte do nó tools)", () => {
  it("'na etapa X' é indício forte; 'em andamento' é indício; pedido nu não é", () => {
    expect(indicioDeEtapa("negócios na etapa documentação")).toEqual({ strongStageHint: true, stageHint: true });
    expect(indicioDeEtapa("negócios em andamento")).toEqual({ strongStageHint: false, stageHint: true });
    expect(indicioDeEtapa("manda o contrato 21673")).toEqual({ strongStageHint: false, stageHint: false });
    expect(indicioDeEtapa("manda em tabela")).toEqual({ strongStageHint: false, stageHint: false });
  });
});

describe("codigoDoNegocioDaAtividade", () => {
  it.each([
    ["cria atividade no negócio 21647 vence amanhã", "21647", true],
    ["cria atividade no cód. 2150: ligar", "2150", false],
    ["cria atividade no negócio cód. 2150: ligar", "2150", true],
    ["cria atividade no negócio de código 21647", "21647", true],
    ["cria atividade no negócio 21647: pedir a matrícula 88123", "21647", true],
    ["cria atividade no negócio 21647: corrigir o item 3 do contrato", "21647", true],
    ["cria atividade: corrigir o item 3 do contrato no negócio 21647", "21647", true],
    ["cria atividade: rever o item 12 da minuta do negócio 21647", "21647", true],
    ["cria atividade no negócio 21647: comparar com o negócio 21650", "21647", true],
    ["cria uma atividade pro 21647", "21647", false],
  ])("%s", (texto, codigo, anunciado) => expect(codigoDoNegocioDaAtividade(texto)).toEqual({ codigo, anunciado }));
  it.each(["cria atividade no item 2", "no item 2: comparar com o negócio 21650", "no item 1: visitar o imóvel código 45678", "no negócio da Yuca: senha do portão código 4512", "no negócio da Yuca: comparar com o negócio 21650", "nesse negócio: ver o 21650", "visitar o imóvel código 45678", "cria atividade no negócio 2", "pedir a matrícula 21647 no item 1", "atividade no negócio 2026", "ligar para o comprador"])(
    "sem código: %s", (texto) => expect(codigoDoNegocioDaAtividade(texto)).toBeNull());
});

describe("pedeSoABuscaDoNegocio", () => {
  it.each(["procura o negócio 21647", "Newton, pode procurar o 21647?", "busca o cód 21647 pra mim", "Localize o negócio da Yuca Maekawa", "acha o negócio 21647 por favor"])(
    "sim: %s", (t) => expect(pedeSoABuscaDoNegocio(t)).toBe(true));
  it.each(["procura o negócio 21647 e me diz a etapa", "busca as certidões do negócio 21647", "procura o contrato da Yuca", "busca os documentos do negócio 21647", "cria uma atividade no negócio 21647", "procura um imóvel no Moema", "procura esse negócio", "procura o negócio da Yuca qual o corretor", "acha o negócio do João quanto vale", "qual a etapa do 21647"])(
    "não: %s", (t) => expect(pedeSoABuscaDoNegocio(t)).toBe(false));
});
