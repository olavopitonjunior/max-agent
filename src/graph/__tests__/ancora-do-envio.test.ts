import { describe, it, expect } from "vitest";
import { decidirEnvio, decidirRespostaAoEnvio, negocioNomeadoNoTexto, palavrasDoPedido, pedeOContratoDoNegocio, respostaAoEnvioEmAberto, type ArquivoEnviavel } from "../ancora-do-envio";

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
    // Todas as palavras da pessoa no nome: só o "sem cpf" tem cndt + cpf.
    ["manda o cndt do cpf", "arq-zqxf", "arq-vybv"],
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

  it("dois pedidos de arquivo no mesmo texto -> pergunta qual primeiro (fix round 1: um_por_vez), não escolhe", () => {
    expect(decidir("manda o RG e a matrícula", "anexo", "arq-rgvd")).toMatchObject({ acao: "perguntar", pergunta: "um_por_vez" });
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
    // Prod 17/12 (Cód 21673): abreviação de chat não identifica arquivo.
    ["Manda as certidões tbm", "certidoes_zip", "enviar"],
    ["manda as certidoes tb pfv", "certidoes_zip", "enviar"],
    ["manda o relatório das certidões", "certidoes_relatorio", "enviar"],
    ["manda o link das certidões", "certidoes_link", "enviar"],
    ["manda a matrícula", "certidoes_zip", "perguntar"],
    ["manda o 2º documento", "certidoes_relatorio", "perguntar"],
    ["manda o contrato", "certidoes_link", "perguntar"],
  ] as const)("%s (%s) -> %s", (texto, tipo, acao) => {
    expect(decidir(texto, tipo).acao).toBe(acao);
  });
});

// ─── Fix round 1 (review de bbd6fb2) ────────────────────────────────────────────────────────────────────

const BRUNO = "TESTE r8 Bruno Alves / Carla Dias";

describe("Fix round 1 — C1/I4: um arquivo por vez; negação ou vários documentos -> pergunta qual primeiro", () => {
  it.each([
    "manda tudo menos o laudo",
    "manda os documentos exceto o RG",
    "manda a matrícula, não o laudo",
    "tirando o laudo, manda o resto",
    "manda tudo fora o RG",
    "manda o cndt sem cpf",
    "manda a matrícula e o laudo",
    "manda o RG e a matrícula",
    "manda todos os documentos",
    "manda tudo",
  ])("anexo: %s -> pergunta um_por_vez, nada sai", (texto) => {
    expect(decidir(texto, "anexo", "arq-matr")).toMatchObject({ acao: "perguntar", pergunta: "um_por_vez" });
  });

  it.each([
    ["manda o contrato menos a matrícula", "contrato"],
    ["manda o contrato, não o aditivo", "contrato"],
    ["manda as certidões menos a do RG", "certidoes_zip"],
  ] as const)("%s (%s) -> pergunta, nada sai", (texto, tipo) => {
    expect(decidir(texto, tipo).acao).toBe("perguntar");
  });

  it("I4 sem laço: a resposta da pessoa nomeando UM arquivo envia", () => {
    expect(decidir("manda a matrícula e o laudo", "anexo", "arq-matr")).toMatchObject({ acao: "perguntar" });
    expect(decidir("a matrícula", "anexo", "arq-rela")).toMatchObject({ acao: "enviar", ref: "arq-matr" });
    expect(decidir("o laudo", "anexo", null)).toMatchObject({ acao: "enviar", ref: "arq-ldov" });
  });
});

describe("Fix round 1 — I1: tipo contrato com nome de anexo no texto -> pergunta", () => {
  it.each([
    "já recebi o contrato, manda a matrícula",
    "manda o contrato e a matrícula",
    "manda o contrato e o RG",
    "manda o contrato e o laudo de vistoria",
  ])("%s -> nada sai", (texto) => {
    expect(decidir(texto, "contrato").acao).toBe("perguntar");
  });
});

describe("Fix round 1 — I2: o negócio ao lado do arquivo também identifica", () => {
  const dois = [a("arq-mat1", "Matricula.pdf", "matricula"), a("arq-mat2", "Matricula.pdf", "matricula", TESTE, BRUNO)];
  it.each([
    ["manda a matrícula do Bruno", "arq-mat2"],
    ["manda a matrícula da Carla Dias", "arq-mat2"],
    ["manda a matrícula da Paula", "arq-mat1"],
  ])("%s -> %s", (texto, ref) => {
    expect(decidir(texto, "anexo", "arq-mat1", dois)).toMatchObject({ acao: "enviar", ref });
  });
  it("sem o negócio no texto, empate -> pergunta com o rótulo de cada negócio", () => {
    const d = decidir("manda a matrícula", "anexo", "arq-mat1", dois);
    expect(d).toMatchObject({ acao: "perguntar", pergunta: "varios" });
    if (d.acao === "perguntar") expect(d.candidatos.map((c) => c.negocio)).toEqual(["Paula Reis", BRUNO]);
  });
});

describe("Fix round 1 — I3: TODA palavra da pessoa tem de estar no arquivo (nome, categoria ou negócio)", () => {
  it.each([
    ["manda o cpf do comprador", pastaDemo],
    ["manda o RG do comprador", pastaDemo],
    ["manda o laudo da piscina", pastaDemo],
  ] as const)("%s -> não envia nada (nenhum)", (texto, pasta) => {
    expect(decidir(texto, "anexo", "arq-vybv", [...pasta])).toMatchObject({ acao: "perguntar", pergunta: "nenhum" });
  });

  it("'a matrícula e o RG' com um arquivo 'matricula rg laudo.pdf' não ganha por pontuação: pergunta qual primeiro", () => {
    const pasta = [...pastaDemo, a("arq-tudo", "matricula rg laudo.pdf", null)];
    expect(decidir("manda a matrícula e o RG", "anexo", "arq-tudo", pasta)).toMatchObject({ acao: "perguntar", pergunta: "um_por_vez" });
  });

  it("palavras em arquivos diferentes (nenhum tem todas) -> pergunta um_por_vez", () => {
    expect(decidir("manda a vistoria e o vendedor", "anexo", null)).toMatchObject({ acao: "perguntar", pergunta: "um_por_vez" });
  });
});

describe("Fix round 1 — Minor: tokenização e certidões", () => {
  it("letras e dígitos colados se separam: 'IPTU2025.pdf' casa 'manda o IPTU'", () => {
    const pasta = [a("arq-iptu", "IPTU2025.pdf", null), a("arq-rgvd", "RG do vendedor.pdf", "rg")];
    expect(decidir("manda o IPTU", "anexo", null, pasta)).toMatchObject({ acao: "enviar", ref: "arq-iptu" });
  });

  it.each([
    ["manda o link do RG", "certidoes_link", "perguntar"],
    ["manda o relatório de vistoria", "certidoes_relatorio", "perguntar"],
    ["manda o link", "certidoes_link", "perguntar"],
    ["manda a CND", "certidoes_zip", "enviar"],
    ["manda a pasta de certidões", "certidoes_zip", "enviar"],
    ["manda o link das certidões", "certidoes_link", "enviar"],
  ] as const)("%s (%s) -> %s", (texto, tipo, acao) => {
    expect(decidir(texto, tipo).acao).toBe(acao);
  });
});

// ─── Fix round 2 (re-review de 6c5b25d) ──────────────────────────────────────────────────────────────────

describe("Fix round 2 — resposta à pergunta de envio: casa com os NOMES dos arquivos listados", () => {
  const graficos = pastaDemo.map((x) => (x.ref === "arq-zqxf" ? { ...x, categoria: null } : x));
  it.each([
    ["o relatório", "arq-rela"],
    ["a certidão do Marcos", "arq-zqxf"],
    ["a cndt do marcos", "arq-zqxf"],
    ["o laudo", "arq-ldov"],
    ["a matrícula", "arq-matr"],
  ])("%s -> envia %s (mesmo sem categoria no arquivo do Marcos)", (texto, ref) => {
    expect(respostaAoEnvioEmAberto(texto, graficos, negocios)).toEqual({ acao: "enviar" });
    expect(decidir(texto, "anexo", null, graficos)).toMatchObject({ acao: "enviar", ref });
  });

  it("ambígua -> pergunta de novo com a lista ESTREITADA", () => {
    const r = respostaAoEnvioEmAberto("a cndt", graficos, negocios);
    expect(r.acao).toBe("perguntar");
    if (r.acao === "perguntar") expect(r.candidatos.map((c) => c.ref)).toEqual(["arq-zqxf", "arq-vybv"]);
  });

  it.each(["a escritura", "o documento do cachorro", "o terceiro arquivo"])("%s (fala de documento, nada casa) -> pergunta com a lista inteira", (texto) => {
    const r = respostaAoEnvioEmAberto(texto, graficos, negocios);
    expect(r.acao).toBe("perguntar");
    if (r.acao === "perguntar") expect(r.candidatos).toHaveLength(graficos.length);
  });

  it.each(["quais negócios eu tenho?", "bom dia", "manda o contrato", "me envia a escritura do item 2"])(
    "%s -> fora (pedido novo ou assunto novo: a pergunta em aberto cai)",
    (texto) => {
      expect(respostaAoEnvioEmAberto(texto, graficos, negocios)).toEqual({ acao: "fora" });
    }
  );
});

describe("Fix round 2 — o negócio citado pelo NOME no texto", () => {
  const tres = [
    { id: "negocio-id-1", rotulo: "Paula Reis" },
    { id: "negocio-id-2", rotulo: "TESTE r8 Bruno Alves / Carla Dias" },
    { id: "negocio-id-3", rotulo: "Carlos QA Almeida" },
  ];
  it.each([
    ["manda o contrato do Bruno", { tipo: "um", id: "negocio-id-2" }],
    ["manda o contrato da Carla Dias", { tipo: "um", id: "negocio-id-2" }],
    ["manda o contrato da paula", { tipo: "um", id: "negocio-id-1" }],
    ["manda o contrato do Carlos", { tipo: "um", id: "negocio-id-3" }],
    ["manda o contrato", { tipo: "nenhum" }],
    ["bom dia, manda o contrato", { tipo: "nenhum" }],
    ["manda o contrato do teste", { tipo: "nenhum" }],
    ["manda o contrato da Paula e do Bruno", { tipo: "varios" }],
  ] as const)("%s -> %j", (texto, esperado) => {
    expect(negocioNomeadoNoTexto(texto, tres)).toEqual(esperado);
  });
});

describe("Fix round 2 — minors", () => {
  it.each([
    ["já recebi o contrato, manda a matrícula", "anexo"],
    ["manda o contrato e a matrícula", "anexo"],
  ] as const)("%s (%s) -> pergunta contrato_ou_anexo (sem 'um por vez')", (texto, tipo) => {
    expect(decidir(texto, tipo, "arq-matr")).toMatchObject({ acao: "perguntar", pergunta: "contrato_ou_anexo" });
  });

  it.each([
    ["manda o contrato e as certidões", "contrato"],
    ["manda o contrato e as certidões", "certidoes_zip"],
  ] as const)("%s (%s) -> pergunta, nada sai", (texto, tipo) => {
    expect(decidir(texto, tipo).acao).toBe("perguntar");
  });
});

// ─── Fix round 3 (re-review de cab3ee5) ──────────────────────────────────────────────────────────────────

describe("Fix round 3 — turno que RESPONDE à pergunta de envio: só os arquivos listados", () => {
  const graficos = pastaDemo.map((x) => (x.ref === "arq-zqxf" ? { ...x, categoria: null } : x));
  const responder = (texto: string, tipoDoModelo: Parameters<typeof decidirRespostaAoEnvio>[0]["tipoDoModelo"]) =>
    decidirRespostaAoEnvio({ texto, tipoDoModelo, listados: graficos, rotulosDeNegocio: negocios });
  const TIPOS_DO_MODELO = ["certidoes_zip", "certidoes_relatorio", "certidoes_link", "contrato", "anexo"] as const;

  it.each(TIPOS_DO_MODELO)("tipo %s do modelo, resposta que aponta UM listado -> vira o anexo listado", (tipo) => {
    expect(responder("a certidão do Marcos", tipo)).toMatchObject({ acao: "enviar", tipo: "anexo", ref: "arq-zqxf" });
    expect(responder("a cndt do marcos", tipo)).toMatchObject({ acao: "enviar", tipo: "anexo", ref: "arq-zqxf" });
    expect(responder("o relatório", tipo)).toMatchObject({ acao: "enviar", tipo: "anexo", ref: "arq-rela" });
  });

  it.each(TIPOS_DO_MODELO)("tipo %s do modelo, resposta 'o contrato' -> pergunta com os listados (o contrato NUNCA sai de uma resposta)", (tipo) => {
    const r = responder("o contrato", tipo);
    expect(r.acao).toBe("perguntar");
    if (r.acao === "perguntar") expect(r.candidatos.map((c) => c.ref)).toEqual(graficos.map((c) => c.ref));
  });

  it.each(["o zip", "a pasta", "todas as certidões"])(
    "'%s' (pede a pasta por palavra inteira e não nomeia listado) com tipo de certidões -> segue o tipo do modelo",
    (texto) => {
      expect(responder(texto, "certidoes_zip")).toEqual({ acao: "enviar", tipo: "certidoes_zip", corrigiuOModelo: false });
    }
  );

  // Fix round 2: o texto escolhe entre relatório, ZIP e link — "o relatório da pasta" com tipo ZIP é o RELATÓRIO.
  it("'o relatório da pasta' com tipo certidoes_zip -> o relatório da pasta (o texto escolhe o tipo)", () => {
    expect(responder("o relatório da pasta", "certidoes_zip")).toEqual({ acao: "enviar", tipo: "certidoes_relatorio", corrigiuOModelo: true });
  });

  it("'o relatório da pasta' com tipo contrato -> pergunta (pasta não libera o contrato)", () => {
    expect(responder("o relatório da pasta", "contrato").acao).toBe("perguntar");
  });

  it("'a certidão' (ambígua entre listados) com tipo certidoes_zip -> pergunta com os candidatos, nunca o ZIP", () => {
    const r = responder("a certidão", "certidoes_zip");
    expect(r.acao).toBe("perguntar");
    if (r.acao === "perguntar") expect(r.candidatos.length).toBeGreaterThan(1);
  });

  it("resposta 'o contrato' à pergunta em aberto -> pergunta de novo, sem oferecer o envio ao modelo", () => {
    expect(respostaAoEnvioEmAberto("o contrato", graficos, negocios).acao).toBe("perguntar");
  });
});

// ─── Rodada 5 do aceite (pós #251): nome exato, "v2", palavra do negócio e o relatório da pasta ──────────

/** O rótulo real do negócio da Demo: "Marcos" é palavra do NEGÓCIO e também do nome de dois arquivos. */
const PAULA_MARCOS = "Paula Reis / Marcos Lima";
const r5 = (ref: string, nome: string, categoria: string | null = null, pai = PAULA, negocio = PAULA_MARCOS) => a(ref, nome, categoria, pai, negocio);
/** A pasta da Demo na rodada 5: 5 relatórios homônimos, os dois cndt do Marcos (o -v2 é novo), o sem-cpf etc. */
const pasta5: ArquivoEnviavel[] = [
  r5("arq-rela", "Relatorio_certidoes_cmwnvs.pdf", "certidao"),
  r5("arq-relb", "Relatorio_certidoes_cmwnvs.pdf", "certidao"),
  r5("arq-relc", "Relatorio_certidoes_cmwnvs.pdf", "certidao"),
  r5("arq-reld", "Relatorio_certidoes_cmwnvs.pdf", "certidao"),
  r5("arq-rele", "Relatorio_certidoes_cmwnvs.pdf", "certidao"),
  r5("arq-zqxf", "teste-cndt-marcos.pdf", "certidao"),
  r5("arq-zqvv", "teste-cndt-marcos-v2.pdf", "certidao"),
  r5("arq-vybv", "TESTE-cndt-sem-cpf.pdf", "certidao"),
  r5("arq-matr", "matricula-98765-teste.pdf", "matricula"),
  r5("arq-ldov", "LAUDO DE VISTORIA Rua Ernesto Cardaro, nº 77.pdf", null),
  r5("arq-rgvd", "RG do vendedor.pdf", "rg"),
];
const RELATORIOS = ["arq-rela", "arq-relb", "arq-relc", "arq-reld", "arq-rele"];
/** O que a pergunta aberta de "manda uma certidão" listou na rodada 5 (5 relatórios + os 2 do Marcos). */
const listados5 = pasta5.filter((x) => RELATORIOS.includes(x.ref) || x.ref === "arq-zqxf" || x.ref === "arq-zqvv");
const negocios5 = [PAULA_MARCOS];
const decidir5 = (texto: string, tipo: Parameters<typeof decidirEnvio>[0]["tipo"], refDoModelo: unknown = null, arquivos = pasta5, rotulos = negocios5) =>
  decidirEnvio({ texto, tipo, refDoModelo, arquivos, rotulosDeNegocio: rotulos });
const responder5 = (texto: string, tipoDoModelo: Parameters<typeof decidirRespostaAoEnvio>[0]["tipoDoModelo"], listados = listados5) =>
  decidirRespostaAoEnvio({ texto, tipoDoModelo, listados, rotulosDeNegocio: negocios5 });
const TODOS_OS_TIPOS = ["anexo", "certidoes_zip", "certidoes_relatorio", "certidoes_link"] as const;

describe("Rodada 5 (a) — o NOME EXATO do arquivo no texto vence empates e casamentos mais frouxos", () => {
  it.each([
    ["manda o teste-cndt-marcos-v2.pdf", "arq-zqvv"],
    ["o teste-cndt-marcos-v2.pdf", "arq-zqvv"],
    ["manda o teste-cndt-marcos.pdf", "arq-zqxf"],
    ["manda o TESTE_CNDT_MARCOS_V2", "arq-zqvv"],
    ["manda o teste cndt marcos v2 por favor", "arq-zqvv"],
    ["manda o teste cndt marcos", "arq-zqxf"],
    ["manda o Teste-Cndt-Marcos.PDF", "arq-zqxf"],
    // "sem" dentro do NOME não é negação.
    ["manda o TESTE-cndt-sem-cpf.pdf", "arq-vybv"],
    ["manda o LAUDO DE VISTORIA Rua Ernesto Cardaro, nº 77.pdf", "arq-ldov"],
    ["manda a matrícula-98765-teste", "arq-matr"],
    ["manda a certidão teste-cndt-marcos-v2.pdf", "arq-zqvv"],
  ])("pedido novo, tipo anexo: %s -> envia %s (mesmo com o código errado do modelo)", (texto, ref) => {
    expect(decidir5(texto, "anexo", "arq-rela")).toMatchObject({ acao: "enviar", tipo: "anexo", ref, corrigiuOModelo: true });
  });

  it.each(TODOS_OS_TIPOS)("tipo %s do modelo + nome exato de um anexo -> sai ESSE anexo", (tipo) => {
    expect(decidir5("manda o teste-cndt-marcos-v2.pdf", tipo)).toMatchObject({ acao: "enviar", tipo: "anexo", ref: "arq-zqvv" });
  });

  it.each(TODOS_OS_TIPOS)("resposta à pergunta aberta, tipo %s: o nome exato da lista envia esse arquivo", (tipo) => {
    expect(respostaAoEnvioEmAberto("o teste-cndt-marcos-v2.pdf", listados5, negocios5)).toEqual({ acao: "enviar" });
    expect(responder5("o teste-cndt-marcos-v2.pdf", tipo)).toMatchObject({ acao: "enviar", tipo: "anexo", ref: "arq-zqvv" });
    expect(responder5("teste-cndt-marcos.pdf", tipo)).toMatchObject({ acao: "enviar", tipo: "anexo", ref: "arq-zqxf" });
  });

  it.each([
    ["manda o teste-cndt-marcos.pdf e o TESTE-cndt-sem-cpf.pdf", ["arq-zqxf", "arq-vybv"]],
    ["manda o teste-cndt-marcos.pdf e o teste-cndt-marcos-v2.pdf", ["arq-zqxf", "arq-zqvv"]],
  ])("dois nomes exatos de arquivos diferentes: %s -> pergunta um_por_vez, nada sai", (texto, refs) => {
    const d = decidir5(texto, "anexo");
    expect(d).toMatchObject({ acao: "perguntar", pergunta: "um_por_vez" });
    if (d.acao === "perguntar") expect(d.candidatos.map((c) => c.ref).sort()).toEqual([...refs].sort());
  });

  it.each([
    "manda o teste-cndt-marcos.pdf e a matrícula",
    "manda tudo menos o teste-cndt-marcos.pdf",
    "não manda o teste-cndt-marcos.pdf",
    "manda o teste-cndt-marcos.pdf e o contrato",
  ])("nome exato + outro pedido ou negação: %s -> pergunta, nada sai", (texto) => {
    expect(decidir5(texto, "anexo").acao).toBe("perguntar");
  });

  it("nome exato de 5 arquivos HOMÔNIMOS -> pergunta qual (varios), com os 5", () => {
    const d = decidir5("manda o Relatorio_certidoes_cmwnvs.pdf", "anexo");
    expect(d).toMatchObject({ acao: "perguntar", pergunta: "varios" });
    if (d.acao === "perguntar") expect(d.candidatos.map((c) => c.ref)).toEqual(RELATORIOS);
  });

  it("homônimos em dois negócios: o negócio citado no texto desempata", () => {
    const dois = [r5("arq-mat1", "Matricula final.pdf", "matricula"), a("arq-mat2", "Matricula final.pdf", "matricula", TESTE, BRUNO)];
    expect(decidir5("manda a Matricula final.pdf do Bruno", "anexo", null, dois, [PAULA_MARCOS, BRUNO])).toMatchObject({ acao: "enviar", ref: "arq-mat2" });
    expect(decidir5("manda a Matricula final.pdf", "anexo", null, dois, [PAULA_MARCOS, BRUNO])).toMatchObject({ acao: "perguntar", pergunta: "varios" });
  });

  it("nome de UMA palavra ('Matricula.pdf') não é nome exato: segue a régua das palavras (empate pergunta)", () => {
    const pasta = [r5("arq-mat1", "Matricula.pdf", "matricula"), r5("arq-mat2", "Matricula Bruno.pdf", "matricula")];
    expect(decidir5("manda a matrícula", "anexo", null, pasta)).toMatchObject({ acao: "perguntar", pergunta: "varios" });
  });

  it("tipo contrato + nome exato de anexo -> NÃO vira anexo (o contrato segue a régua dele)", () => {
    expect(decidir5("manda o teste-cndt-marcos.pdf", "contrato")).toMatchObject({ acao: "perguntar", pergunta: "contrato_nao_pedido" });
  });
});

describe("Rodada 5 (b) — letra+dígito ('v2') é palavra que identifica, inteira", () => {
  it.each([
    ["o marcos v2", ["v2"]],
    ["a certidão do Marcos v2", ["certidao", "v2"]],
    ["manda o 2º documento", []],
    ["manda o documento número 4", []],
  ])("palavrasDoPedido(%s) -> %j", (texto, esperado) => {
    expect(palavrasDoPedido(texto, negocios5)).toEqual(esperado);
  });

  it.each([
    ["manda o marcos v2", "arq-zqvv"],
    ["manda a certidão do Marcos v2", "arq-zqvv"],
    ["manda a cndt v2", "arq-zqvv"],
    ["manda a cndt do marcos v2", "arq-zqvv"],
  ])("pedido novo: %s -> envia %s", (texto, ref) => {
    expect(decidir5(texto, "anexo", "arq-zqxf")).toMatchObject({ acao: "enviar", tipo: "anexo", ref });
  });

  it.each(["o marcos v2", "a certidão do Marcos v2", "a v2"])("resposta à pergunta aberta: %s -> envia o -v2", (texto) => {
    expect(respostaAoEnvioEmAberto(texto, listados5, negocios5)).toEqual({ acao: "enviar" });
    expect(responder5(texto, "anexo")).toMatchObject({ acao: "enviar", tipo: "anexo", ref: "arq-zqvv" });
  });

  it("'manda a cndt v3' (nenhum arquivo tem v3) -> não acha, nada sai", () => {
    expect(decidir5("manda a cndt v3", "anexo")).toMatchObject({ acao: "perguntar", pergunta: "nenhum" });
  });
});

describe("Rodada 5 (c) — a palavra do NEGÓCIO só estreita entre negócios; dentro de um negócio não identifica arquivo", () => {
  it("'a certidão do Marcos' (Marcos no rótulo do negócio) -> pergunta SÓ entre os arquivos com Marcos no nome", () => {
    const d = decidir5("manda a certidão do Marcos", "anexo");
    expect(d).toMatchObject({ acao: "perguntar", pergunta: "varios" });
    if (d.acao === "perguntar") expect(d.candidatos.map((c) => c.ref)).toEqual(["arq-zqxf", "arq-zqvv"]);
  });

  it("resposta 'a certidão do Marcos' à pergunta aberta -> re-pergunta com os 2 do Marcos, não com os 7", () => {
    const r = respostaAoEnvioEmAberto("a certidão do Marcos", listados5, negocios5);
    expect(r.acao).toBe("perguntar");
    if (r.acao === "perguntar") expect(r.candidatos.map((c) => c.ref)).toEqual(["arq-zqxf", "arq-zqvv"]);
    const d = responder5("a certidão do Marcos", "certidoes_zip");
    expect(d.acao).toBe("perguntar");
    if (d.acao === "perguntar") expect(d.candidatos.map((c) => c.ref)).toEqual(["arq-zqxf", "arq-zqvv"]);
  });

  it("sem o -v2 na pasta, 'a certidão do Marcos' envia o único com Marcos no nome", () => {
    const semV2 = pasta5.filter((x) => x.ref !== "arq-zqvv");
    expect(decidir5("manda a certidão do Marcos", "anexo", null, semV2)).toMatchObject({ acao: "enviar", ref: "arq-zqxf" });
  });

  it.each(["manda o do Marcos", "manda o da Paula", "manda o Marcos", "o do Marcos"])("só a palavra do negócio (%s) -> pergunta, nada sai", (texto) => {
    expect(decidir5(texto, "anexo", "arq-zqxf").acao).toBe("perguntar");
  });

  it("'o RG do Marcos' (nenhum arquivo com Marcos no nome): o negócio não atrapalha, sai o RG", () => {
    expect(decidir5("manda o RG do Marcos", "anexo")).toMatchObject({ acao: "enviar", ref: "arq-rgvd" });
  });

  it("dois negócios: 'a matrícula do Marcos' / 'do Bruno' estreitam entre os negócios", () => {
    const dois = [r5("arq-mat1", "Matricula.pdf", "matricula"), a("arq-mat2", "Matricula.pdf", "matricula", TESTE, BRUNO)];
    const rotulos = [PAULA_MARCOS, BRUNO];
    expect(decidir5("manda a matrícula do Marcos", "anexo", "arq-mat2", dois, rotulos)).toMatchObject({ acao: "enviar", ref: "arq-mat1" });
    expect(decidir5("manda a matrícula do Bruno", "anexo", "arq-mat1", dois, rotulos)).toMatchObject({ acao: "enviar", ref: "arq-mat2" });
    expect(decidir5("manda a matrícula", "anexo", "arq-mat1", dois, rotulos)).toMatchObject({ acao: "perguntar", pergunta: "varios" });
  });

  it.each([
    ["manda o cpf do comprador", "nenhum"],
    ["manda tudo menos o laudo", "um_por_vez"],
    ["manda a matrícula e o laudo", "um_por_vez"],
  ] as const)("sondas antigas na pasta da rodada 5: %s -> %s", (texto, pergunta) => {
    expect(decidir5(texto, "anexo", "arq-vybv")).toMatchObject({ acao: "perguntar", pergunta });
  });
  it("'manda o link do RG' (certidoes_link) segue perguntando", () => {
    expect(decidir5("manda o link do RG", "certidoes_link").acao).toBe("perguntar");
  });
});

describe("Rodada 5 (2) — 'o relatório das certidões' é o relatório DA PASTA, não os anexos homônimos", () => {
  const PEDIDOS = [
    "manda o relatório das certidões",
    "manda o relatório da pasta de certidões",
    "o relatório da pasta de certidões",
    "relatório das certidões",
    "manda o relatório que fica na pasta de certidões",
    "manda o relatório da CND",
  ];
  it.each(PEDIDOS)("tipo certidoes_relatorio: %s -> o relatório da pasta", (texto) => {
    expect(decidir5(texto, "certidoes_relatorio")).toEqual({ acao: "enviar", tipo: "certidoes_relatorio", corrigiuOModelo: false });
  });

  // Round 6 fix (P1.2 do aceite em staging): com tipo anexo, o texto que pede o relatório DA PASTA (relatório +
  // certidões/pasta/CND, sem sobra, sem "anexo", sem nome exato de anexo) vira certidoes_relatorio. Antes (fix round 1,
  // I1) a pergunta voltava: "me manda o relatório que fica na pasta de certidões" não enviava nada em 0/2.
  it.each(PEDIDOS)("tipo anexo com 5 homônimos: %s -> o relatório da pasta (o texto vence o tipo anexo)", (texto) => {
    expect(decidir5(texto, "anexo", "arq-rela")).toEqual({ acao: "enviar", tipo: "certidoes_relatorio", corrigiuOModelo: true });
  });

  it("tipo anexo e UM só relatório anexado: 'manda o relatório das certidões' -> o relatório da pasta; o NOME do anexo -> o anexo", () => {
    expect(decidir("manda o relatório das certidões", "anexo", "arq-rela")).toEqual({ acao: "enviar", tipo: "certidoes_relatorio", corrigiuOModelo: true });
    expect(decidir("manda o Relatorio_certidoes_cmwnvs.pdf", "anexo", "arq-rela")).toMatchObject({ acao: "enviar", tipo: "anexo" });
  });

  it.each(["manda o relatório anexado das certidões", "manda o anexo do relatório das certidões"])(
    "'%s' (a pessoa diz anexo) -> os anexos concorrem: 5 homônimos perguntam; 1 só sai",
    (texto) => {
      for (const tipo of ["anexo", "certidoes_relatorio"] as const) {
        expect(decidir5(texto, tipo)).toMatchObject({ acao: "perguntar", pergunta: "varios" });
        expect(decidir(texto, tipo)).toMatchObject({ acao: "enviar", tipo: "anexo", ref: "arq-rela" });
      }
    }
  );

  it("COMPORTAMENTO MANTIDO: 'manda o relatório' sem certidões/pasta -> certidoes_relatorio pergunta; anexo pergunta qual dos 5", () => {
    expect(decidir5("manda o relatório", "certidoes_relatorio")).toMatchObject({ acao: "perguntar", pergunta: "certidoes_nao_pedidas" });
    expect(decidir5("manda o relatório", "anexo")).toMatchObject({ acao: "perguntar", pergunta: "varios" });
    expect(decidir5("manda o relatório de vistoria", "certidoes_relatorio").acao).toBe("perguntar");
  });

  it.each([
    "manda o relatório de vistoria da pasta",
    "manda o zip e o relatório das certidões",
    "manda o relatório anexado das certidões",
    "manda o relatório das certidões atualizado",
    "manda o Relatorio_certidoes_cmwnvs.pdf",
  ])("Round 6: '%s' com tipo anexo -> nunca o relatório da pasta", (texto) => {
    const d = decidir5(texto, "anexo", "arq-rela");
    expect(d.acao === "enviar" && d.tipo === "certidoes_relatorio").toBe(false);
  });

  it.each(PEDIDOS)("Round 6: tipo contrato nunca vira o relatório da pasta: %s", (texto) => {
    const d = decidir5(texto, "contrato");
    expect(d.acao === "enviar" && d.tipo === "certidoes_relatorio").toBe(false);
  });

  // Round 6 fix 2 (I1): texto com FORMA de nome de arquivo (`_`/`-` unindo palavras ou extensão) nunca vira o relatório
  // da pasta: segue a resolução de anexo (casa o arquivo ou pergunta).
  it.each([
    ["manda o Relatorio_certidoes_1.pdf"],
    ["manda o relatorio_certidoes_cmwnvs.pdf"],
    ["manda o relatorio-certidoes"],
    ["manda o relatorio das certidoes.pdf"],
  ])("Round 6 fix 2: '%s' (forma de nome de arquivo) com 5 homônimos e com 1, tipo anexo ou relatório -> nunca o relatório da pasta", (texto) => {
    for (const tipo of ["anexo", "certidoes_relatorio"] as const) {
      for (const d of [decidir5(texto, tipo, "arq-rela"), decidir(texto, tipo, "arq-rela")]) {
        expect(d.acao === "enviar" && d.tipo === "certidoes_relatorio").toBe(false);
      }
    }
  });

  it("Round 6 fix 2: 'manda o relatorio_certidoes_cmwnvs.pdf' -> com 1 sai o anexo; com 5 homônimos pergunta qual", () => {
    expect(decidir("manda o relatorio_certidoes_cmwnvs.pdf", "anexo", "arq-rela")).toMatchObject({ acao: "enviar", tipo: "anexo", ref: "arq-rela" });
    expect(decidir5("manda o relatorio_certidoes_cmwnvs.pdf", "anexo", "arq-rela")).toMatchObject({ acao: "perguntar", pergunta: "varios" });
  });

  it("Round 6 fix 2: 'manda o Relatorio_certidoes_1.pdf' (nome que não existe) -> pergunta, nada sai", () => {
    expect(decidir5("manda o Relatorio_certidoes_1.pdf", "anexo", "arq-rela").acao).toBe("perguntar");
    // Com 1 só relatório anexado o nome aproximado casa esse anexo: sai o anexo (nunca a pasta).
    expect(decidir("manda o Relatorio_certidoes_1.pdf", "anexo", "arq-rela")).toMatchObject({ acao: "enviar", tipo: "anexo", ref: "arq-rela" });
  });

  // Round 6 fix 2 (MINOR c): "downloads" é a pasta.
  it.each([
    ["o relatório que fica na pasta de downloads", "anexo"],
    ["o relatório que fica na pasta de downloads", "certidoes_relatorio"],
    ["o relatório na pasta de downloads", "anexo"],
    ["o relatório na pasta de downloads", "certidoes_relatorio"],
    ["manda o relatório dos downloads", "certidoes_relatorio"],
  ] as const)("Round 6 fix 2: '%s' com tipo %s -> o relatório da pasta", (texto, tipo) => {
    expect(decidir5(texto, tipo, "arq-rela")).toMatchObject({ acao: "enviar", tipo: "certidoes_relatorio" });
  });

  it("Round 6 fix 2: 'o zip da pasta de downloads' com tipo certidoes_zip -> o ZIP", () => {
    expect(decidir5("o zip da pasta de downloads", "certidoes_zip")).toEqual({ acao: "enviar", tipo: "certidoes_zip", corrigiuOModelo: false });
  });

  it("resposta à pergunta aberta 'o relatório das certidões': só certidoes_relatorio do modelo manda o relatório da pasta; anexo e contrato perguntam", () => {
    // Fix round 1 (I1): a resposta re-pergunta entre os 5 homônimos listados (antes: `enviar`).
    expect(respostaAoEnvioEmAberto("o relatório das certidões", listados5, negocios5)).toMatchObject({ acao: "perguntar" });
    expect(responder5("o relatório das certidões", "anexo").acao).toBe("perguntar");
    expect(responder5("o relatório das certidões", "certidoes_relatorio")).toMatchObject({ acao: "enviar", tipo: "certidoes_relatorio" });
    expect(responder5("o relatório das certidões", "contrato").acao).toBe("perguntar");
  });
});

describe("Fix round 1 (I1) — o relatório da pasta só sem outra palavra que identifique, e só com tipo certidoes_relatorio", () => {
  it.each(TODOS_OS_TIPOS)("'manda o relatório de vistoria da pasta' (tipo %s) -> pergunta, nunca o relatório da pasta", (tipo) => {
    const d = decidir5("manda o relatório de vistoria da pasta", tipo);
    expect(d.acao).toBe("perguntar");
  });

  it.each(["manda o relatório de certidões atualizado", "manda o relatório da pasta de certidões do laudo"])(
    "'%s' (tipo certidoes_relatorio) -> sobra palavra que identifica: pergunta",
    (texto) => {
      expect(decidir5(texto, "certidoes_relatorio").acao).toBe("perguntar");
    }
  );

  it.each(["manda o relatório das certidões do Marcos", "manda o relatório que fica na pasta de certidões"])(
    "'%s' (tipo certidoes_relatorio) -> palavra do negócio e verbo de lugar não atrapalham: relatório da pasta",
    (texto) => {
      expect(decidir5(texto, "certidoes_relatorio")).toMatchObject({ acao: "enviar", tipo: "certidoes_relatorio" });
    }
  );

  it("resposta 'o relatório de vistoria da pasta' com certidoes_relatorio -> pergunta", () => {
    expect(responder5("o relatório de vistoria da pasta", "certidoes_relatorio").acao).toBe("perguntar");
  });
});

describe("Fix round 1 (I2) — depois do nome exato, palavra que SOBRA e identifica faz perguntar", () => {
  it.each([
    "manda o teste-cndt-marcos da versão nova",
    "manda o teste-cndt-marcos atualizado",
    "manda o teste-cndt-marcos antigo",
    "manda o outro teste-cndt-marcos",
    "manda o segundo teste-cndt-marcos",
  ])("'%s' -> pergunta com o arquivo citado e os vizinhos, nada sai", (texto) => {
    const d = decidir5(texto, "anexo", "arq-zqxf");
    expect(d.acao).toBe("perguntar");
    if (d.acao === "perguntar") expect(d.candidatos.map((c) => c.ref)).toEqual(expect.arrayContaining(["arq-zqxf", "arq-zqvv"]));
  });

  it.each([
    "manda o teste-cndt-marcos.pdf e o do comprador",
    "manda o RG do vendedor.pdf e o do comprador",
    "manda o RG do vendedor e o do comprador",
  ])("'%s' -> outro alvo no resto: pergunta, nada sai", (texto) => {
    expect(decidir5(texto, "anexo").acao).toBe("perguntar");
  });

  it.each([
    ["manda o teste-cndt-marcos.pdf", "arq-zqxf"],
    ["o teste-cndt-marcos-v2.pdf", "arq-zqvv"],
    ["manda o teste-cndt-marcos por favor", "arq-zqxf"],
    ["bom dia, me manda o teste-cndt-marcos.pdf, obrigado", "arq-zqxf"],
    ["manda o teste-cndt-marcos do Marcos", "arq-zqxf"],
  ])("'%s' -> sem sobra: envia exatamente %s", (texto, ref) => {
    expect(decidir5(texto, "anexo", "arq-rela")).toMatchObject({ acao: "enviar", tipo: "anexo", ref });
  });
});

describe("Fix round 1 (I3) — dois TIPOS ou alvos no mesmo texto perguntam qual primeiro, com qualquer tipo do modelo", () => {
  const TIPOS_E_CONTRATO = [...TODOS_OS_TIPOS, "contrato"] as const;
  it.each(
    [
      "manda o zip e o relatório",
      "manda a pasta e o relatório",
      "manda o zip e o relatório das certidões",
      "manda o contrato e o laudo",
      "manda a matrícula e o laudo",
      "manda o zip e o teste-cndt-marcos.pdf",
      "manda o relatório e o teste-cndt-marcos.pdf",
      "manda o relatório e o laudo",
    ].flatMap((texto) => TIPOS_E_CONTRATO.map((tipo) => [texto, tipo] as const))
  )("'%s' (tipo %s) -> pergunta, nada sai", (texto, tipo) => {
    expect(decidir5(texto, tipo).acao).toBe("perguntar");
    expect(decidir(texto, tipo).acao).toBe("perguntar");
  });

  it("MANTIDO: 'manda a pasta de certidões' (zip) e 'manda o relatório das certidões' (relatório) seguem enviando", () => {
    expect(decidir5("manda a pasta de certidões", "certidoes_zip")).toMatchObject({ acao: "enviar", tipo: "certidoes_zip" });
    expect(decidir5("manda o zip das certidões", "certidoes_zip")).toMatchObject({ acao: "enviar", tipo: "certidoes_zip" });
    expect(decidir5("manda o relatório das certidões", "certidoes_relatorio")).toMatchObject({ acao: "enviar", tipo: "certidoes_relatorio" });
    expect(decidir5("manda o relatório da pasta de certidões", "certidoes_relatorio")).toMatchObject({ acao: "enviar", tipo: "certidoes_relatorio" });
  });
});

describe("Fix round 2 — entre os tipos de certidões, o TEXTO escolhe (relatório, zip/pasta, link)", () => {
  const CERTIDOES = ["certidoes_zip", "certidoes_relatorio", "certidoes_link"] as const;
  const FRASES: [string, string][] = [
    ["manda o relatório das certidões", "certidoes_relatorio"],
    ["manda o relatório da pasta de certidões", "certidoes_relatorio"],
    ["manda o zip das certidões", "certidoes_zip"],
    ["manda a pasta de certidões", "certidoes_zip"],
    ["baixa as certidões", "certidoes_zip"],
    ["manda o link das certidões", "certidoes_link"],
    ["compartilha as certidões", "certidoes_link"],
    ["manda o relatório das certidões do Marcos", "certidoes_relatorio"],
  ];
  it.each(FRASES.flatMap(([t, e]) => CERTIDOES.map((tipo) => [t, tipo, e] as const)))("'%s' com tipo %s -> envia %s", (texto, tipo, esperado) => {
    expect(decidir5(texto, tipo)).toMatchObject({ acao: "enviar", tipo: esperado, corrigiuOModelo: tipo !== esperado });
  });

  it.each(CERTIDOES)("'manda as certidões' (nenhum tipo no texto), tipo %s -> só o ZIP segue; relatório/link perguntam qual", (tipo) => {
    const d = decidir5("manda as certidões", tipo);
    if (tipo === "certidoes_zip") expect(d).toMatchObject({ acao: "enviar", tipo: "certidoes_zip" });
    else expect(d).toMatchObject({ acao: "perguntar", pergunta: "qual_certidao" });
  });

  it.each(
    ["manda o relatório das certidões atualizado", "manda o zip das certidões atualizado", "manda o link das certidões antigo", "manda o zip e o link das certidões",
      "manda o zip das certidões do laudo"].flatMap((t) => CERTIDOES.map((tipo) => [t, tipo] as const))
  )("'%s' (tipo %s) -> pergunta, nada sai", (texto, tipo) => {
    expect(decidir5(texto, tipo).acao).toBe("perguntar");
  });

  it.each(["anexo", "contrato"] as const)("tipo %s nunca vira tipo de certidões", (tipo) => {
    const d = decidir5("manda o link das certidões", tipo);
    expect(d.acao === "enviar" && d.tipo.startsWith("certidoes_")).toBe(false);
  });

  it("resposta à pergunta aberta: com tipo de certidões, o texto escolhe o tipo", () => {
    expect(responder5("a pasta", "certidoes_relatorio")).toMatchObject({ acao: "enviar", tipo: "certidoes_zip" });
    expect(responder5("o relatório das certidões", "certidoes_zip")).toMatchObject({ acao: "enviar", tipo: "certidoes_relatorio" });
  });
});

describe("Fix round 2 (MINOR 2) — pressa e cortesia não sobram depois do nome exato", () => {
  it.each(["hoje", "rápido", "rapidinho", "urgente", "logo", "asap", "por gentileza", "pfv", "valeu", "obrigada"])(
    "'manda o teste-cndt-marcos.pdf %s' -> envia o arquivo exato",
    (extra) => {
      expect(decidir5(`manda o teste-cndt-marcos.pdf ${extra}`, "anexo", "arq-rela")).toMatchObject({ acao: "enviar", tipo: "anexo", ref: "arq-zqxf" });
    }
  );
});
