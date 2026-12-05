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

  it.each(["o zip", "a pasta", "todas as certidões", "o relatório da pasta"])(
    "'%s' (pede a pasta por palavra inteira e não nomeia listado) com tipo de certidões -> segue o tipo do modelo",
    (texto) => {
      expect(responder(texto, "certidoes_zip")).toEqual({ acao: "enviar", tipo: "certidoes_zip", corrigiuOModelo: false });
    }
  );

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
