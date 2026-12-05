import { describe, it, expect } from "vitest";
import { decidirEnvio, palavrasDoPedido, pedeOContratoDoNegocio, type ArquivoEnviavel } from "../ancora-do-envio";

/**
 * Rodada 4 do aceite em staging (05/12/2026, `docs/superpowers/evidence/2026-12-document-send-staging.md`): o modelo
 * (gpt-5.4-nano) ainda escolhia o arquivo ERRADO. A garantia sai do modelo e vai para o código: o envio só sai quando
 * o TEXTO da pessoa aponta o arquivo (ou o contrato, ou as certidões). Módulo puro, sem modelo.
 */

const PAULA = "negocio-paula";
const TESTE = "negocio-teste";
const a = (ref: string, nome: string, categoria: string | null = null, pai = PAULA, negocio = "Paula Reis"): ArquivoEnviavel => ({ ref, nome, categoria, pai, negocio });

/** A pasta da Demo como o mapa a guarda (nomes reais da rodada 4). */
const pastaDemo: ArquivoEnviavel[] = [
  a("arq-rela", "Relatorio_certidoes_cmwnvs.pdf", "certidao"),
  a("arq-matr", "matricula-98765-teste.pdf", "matricula"),
  a("arq-zqxf", "teste-cndt-marcos.pdf", "certidao"),
  a("arq-vybv", "TESTE-cndt-sem-cpf.pdf", "certidao"),
  a("arq-ldov", "LAUDO DE VISTORIA Rua Ernesto Cardaro, nº 77.pdf", null),
  a("arq-rgvd", "RG do vendedor.pdf", "rg"),
];
const negocios = ["Paula Reis", "TESTE r8 Bruno Alves / Carla Dias"];

const decidir = (texto: string, tipo: Parameters<typeof decidirEnvio>[0]["tipo"], refDoModelo: unknown = null, arquivos = pastaDemo) =>
  decidirEnvio({ texto, tipo, refDoModelo, arquivos, rotulosDeNegocio: negocios });

describe("palavrasDoPedido: normaliza o texto da pessoa", () => {
  it.each([
    ["manda a matrícula", ["matricula"]],
    ["manda a matricula", ["matricula"]],
    ["Manda a MATRÍCULA do imóvel, por favor", ["matricula"]],
    ["manda as matrículas", ["matricula"]],
    ["manda o 2º documento", []],
    ["manda o documento número 4", []],
    ["manda o item 1", []],
    ["me envia o laudo.pdf", ["laudo"]],
    ["manda o laudo de vistoria da Paula Reis", ["laudo", "vistoria"]],
    ["manda as certidões", ["certidao"]],
  ])("%s -> %j", (texto, esperado) => {
    expect(palavrasDoPedido(texto, negocios)).toEqual(esperado);
  });
});

describe("pedeOContratoDoNegocio", () => {
  it.each([
    ["manda o contrato", true],
    ["manda o PDF do contrato do item 1", true],
    ["manda os contratos", true],
    ["manda o contrato e a matrícula", true],
    ["manda o contrato social", false],
    ["manda o contrato social da empresa", false],
    ["manda a matrícula", false],
    ["manda o 2º documento", false],
  ])("%s -> %s", (texto, esperado) => {
    expect(pedeOContratoDoNegocio(texto)).toBe(esperado);
  });
});

describe("tipo anexo: o texto escolhe o arquivo; o código do modelo não", () => {
  it.each([
    // [texto, código que o modelo mandou, arquivo que sai]
    ["manda a matrícula do item 1", "arq-matr", "arq-matr"],
    ["manda a matricula", "arq-matr", "arq-matr"],
    ["manda a matrícula do imóvel", null, "arq-matr"],
    // (a) rodada 4: código errado para "matrícula" -> o motor manda a matrícula.
    ["manda a matrícula", "arq-rela", "arq-matr"],
    // (d) rodada 4: o laudo de 28 MB pelo nome, com o código copiado da linha do TESTE-cndt-sem-cpf.
    ["manda o laudo de vistoria", "arq-vybv", "arq-ldov"],
    ["manda o laudo", "arq-vybv", "arq-ldov"],
    ["manda o RG", "2", "arq-rgvd"],
    // Mais palavras do nome desempatam: só o "sem cpf" tem cndt + cpf.
    ["manda o cndt sem cpf", "arq-zqxf", "arq-vybv"],
  ])("%s (modelo: %s) -> envia %s", (texto, refDoModelo, esperado) => {
    const d = decidir(texto, "anexo", refDoModelo);
    expect(d).toMatchObject({ acao: "enviar", tipo: "anexo", ref: esperado });
    if (d.acao === "enviar") expect(d.corrigiuOModelo).toBe(refDoModelo !== esperado);
  });

  it("(b) rodada 4: 'manda o 2º documento' (só ordinal) -> pergunta pelo nome, nada enviado", () => {
    expect(decidir("manda o 2º documento", "anexo", "arq-rela")).toMatchObject({ acao: "perguntar", pergunta: "sem_nome" });
    expect(decidir("manda o documento número 4", "anexo", "arq-rela")).toMatchObject({ acao: "perguntar", pergunta: "sem_nome" });
    expect(decidir("manda o 3", "anexo", "arq-rela")).toMatchObject({ acao: "perguntar", pergunta: "sem_nome" });
  });

  it("(c) rodada 4: 'manda o contrato social' sem esse arquivo na pasta -> não manda o teste-cndt-marcos; diz que não achou", () => {
    const d = decidir("manda o contrato social", "anexo", "arq-zqxf");
    expect(d).toMatchObject({ acao: "perguntar", pergunta: "nenhum" });
    if (d.acao === "perguntar") expect(d.candidatos.map((c) => c.nome)).toContain("RG do vendedor.pdf");
  });

  it("'contrato social' que EXISTE na pasta é enviado como anexo", () => {
    const comSocial = [...pastaDemo, a("arq-soci", "Contrato Social Imobiliaria XYZ.pdf", null)];
    expect(decidir("manda o contrato social", "anexo", null, comSocial)).toMatchObject({ acao: "enviar", ref: "arq-soci" });
  });

  it("(e) rodada 4: 'manda o contrato' com tipo anexo (TESTE-cndt-sem-cpf) -> vira o CONTRATO do negócio, nunca o anexo", () => {
    expect(decidir("manda o contrato", "anexo", "arq-vybv")).toEqual({ acao: "enviar", tipo: "contrato", corrigiuOModelo: true });
  });

  it("vários arquivos casam o nome (empate) -> pergunta qual, com os candidatos", () => {
    const d = decidir("manda a certidão", "anexo", "arq-rela");
    expect(d).toMatchObject({ acao: "perguntar", pergunta: "varios" });
    if (d.acao === "perguntar") expect(d.candidatos.map((c) => c.ref).sort()).toEqual(["arq-rela", "arq-vybv", "arq-zqxf"]);
  });

  it("mesmo nome em dois negócios -> pergunta, com o negócio de cada um", () => {
    const dois = [a("arq-mat1", "Matricula.pdf", "matricula"), a("arq-mat2", "Matricula.pdf", "matricula", TESTE, "TESTE r8")];
    const d = decidir("manda a matrícula", "anexo", "arq-mat1", dois);
    expect(d).toMatchObject({ acao: "perguntar", pergunta: "varios" });
    if (d.acao === "perguntar") expect(d.candidatos.map((c) => c.negocio)).toEqual(["Paula Reis", "TESTE r8"]);
  });

  it("mesmo nome em dois negócios, e a PESSOA diz o item -> o arquivo daquele negócio (o `numero` do modelo não decide)", () => {
    const dois = [a("arq-mat1", "Matricula.pdf", "matricula"), a("arq-mat2", "Matricula.pdf", "matricula", TESTE, "TESTE r8")];
    const negocioDoTexto = (n: number) => (n === 1 ? PAULA : n === 2 ? TESTE : null);
    const comItem = (texto: string) => decidirEnvio({ texto, tipo: "anexo", refDoModelo: "arq-mat1", arquivos: dois, rotulosDeNegocio: negocios, negocioDoTexto });
    expect(comItem("manda a matrícula do item 2")).toMatchObject({ acao: "enviar", ref: "arq-mat2", corrigiuOModelo: true });
    expect(comItem("manda a matrícula do negócio 1")).toMatchObject({ acao: "enviar", ref: "arq-mat1", corrigiuOModelo: false });
    // Item que não existe no mapa, ou "documento número 2": não estreita (pergunta, com os dois).
    expect(comItem("manda a matrícula do item 7")).toMatchObject({ acao: "perguntar", pergunta: "varios" });
    expect(comItem("manda a matrícula número 2")).toMatchObject({ acao: "perguntar", pergunta: "varios" });
  });

  it("dois pedidos de arquivo no mesmo texto (empate) -> pergunta, não escolhe", () => {
    expect(decidir("manda o RG e a matrícula", "anexo", "arq-rgvd")).toMatchObject({ acao: "perguntar", pergunta: "varios" });
  });

  it("a categoria também aponta o arquivo", () => {
    const pasta = [a("arq-xxxa", "scan_0001.pdf", "rg"), a("arq-xxxb", "scan_0002.pdf", "iptu")];
    expect(decidir("manda o iptu", "anexo", "arq-xxxa", pasta)).toMatchObject({ acao: "enviar", ref: "arq-xxxb" });
  });

  it("sem nenhum arquivo enviável no mapa -> sem_lista (o caminho de 'precisa listar' de antes)", () => {
    expect(decidir("manda a matrícula", "anexo", "arq-matr", [])).toEqual({ acao: "sem_lista" });
  });

  it("texto vazio ou ausente nunca envia", () => {
    expect(decidir("", "anexo", "arq-matr")).toMatchObject({ acao: "perguntar" });
    expect(decidirEnvio({ texto: undefined, tipo: "anexo", refDoModelo: "arq-matr", arquivos: pastaDemo })).toMatchObject({ acao: "perguntar" });
  });
});

describe("tipo contrato: só quando a pessoa pede o contrato", () => {
  it.each([
    ["manda o contrato", "enviar"],
    ["manda o PDF do contrato do item 1", "enviar"],
    ["o contrato, por favor, manda", "enviar"],
    // (c) rodada 4: tipo=contrato para "contrato social" -> pergunta, não manda o contrato do negócio.
    ["manda o contrato social", "perguntar"],
    ["manda a matrícula", "perguntar"],
    ["manda o 2º documento", "perguntar"],
    ["manda o laudo", "perguntar"],
  ])("%s -> %s", (texto, acao) => {
    expect(decidir(texto, "contrato").acao).toBe(acao);
  });
});

describe("tipos de certidões: só quando o texto fala de certidão, relatório, zip ou link", () => {
  it.each([
    ["manda as certidões em zip", "certidoes_zip", "enviar"],
    ["manda o zip", "certidoes_zip", "enviar"],
    ["manda o relatório das certidões", "certidoes_relatorio", "enviar"],
    ["manda o link das certidões", "certidoes_link", "enviar"],
    ["manda a matrícula", "certidoes_zip", "perguntar"],
    ["manda o 2º documento", "certidoes_relatorio", "perguntar"],
    ["manda o contrato", "certidoes_link", "perguntar"],
  ] as const)("%s (%s) -> %s", (texto, tipo, acao) => {
    expect(decidir(texto, tipo).acao).toBe(acao);
  });
});
