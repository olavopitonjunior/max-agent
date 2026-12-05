import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { ferramentasDoTurno, envioDeAnexoDaVolta } from "../tools";
import { pedeAcaoForaDoMax } from "../capacidades";
import type { Capability } from "../policy";

/**
 * Rodada 2 do aceite (04/12/2026), revisão da correção: o pedido de UM arquivo pelo NOME ("manda a matrícula", "o RG")
 * não casava com nenhum prefiltro, e "contrato social" casava só com `enviar_documento` (por "contrato"), o que mandaria
 * o contrato do negócio no lugar do arquivo pedido. Recusas de `envioDeAnexoDaVolta` (regras de governança 3 e 5).
 */

const usuario = { kind: "user" as const, orgId: "org1", userId: "u1", userName: "Marcia", orgName: "RE/MAX" };
const corretor = { kind: "broker" as const, orgId: "org1", splitRecipientId: "sr1", label: "Joao", orgName: "RE/MAX" };
const COM_ENVIO: Capability[] = ["deal.list", "document.list", "document.send"];

beforeEach(() => {
  vi.stubEnv("MAX_ROLLOUT_ORGS", JSON.stringify({ org1: ["queries"] }));
  vi.stubEnv("MAX_EXTENDED_QUERIES", "true");
});
afterEach(() => vi.unstubAllEnvs());

const oferta = (texto: string, policy: Capability[], identity: Parameters<typeof ferramentasDoTurno>[0]["identity"] = usuario) =>
  ferramentasDoTurno({ policy, texto, identity }).entradas.map((e) => e.nome);

describe("prefiltro: o arquivo pedido pelo nome oferece a lista E o envio", () => {
  it.each([
    "manda a matrícula do item 1",
    "me manda o RG do item 1",
    "manda a CNH do item 1",
    "manda a escritura do item 1",
    "manda o contrato social do item 1",
    "envia o comprovante do item 1",
    "manda o IPTU do item 1",
    "manda o laudo do item 1",
    "manda a procuração do item 1",
    "manda o habite-se do item 1",
  ])("%s", (frase) => {
    const nomes = oferta(frase, COM_ENVIO);
    expect(nomes).toContain("enviar_documento");
    expect(nomes).toContain("listar_documentos");
  });

  it("'contrato social' não oferece só o envio (o modelo mandaria o contrato do negócio)", () => {
    expect(oferta("manda o contrato social do item 1", COM_ENVIO)).toContain("listar_documentos");
  });

  it("enviar_documento oferecido sem document.list na política: a lista NÃO é inventada", () => {
    const nomes = oferta("manda a matrícula do item 1", ["deal.list", "document.send"]);
    expect(nomes).toContain("enviar_documento");
    expect(nomes).not.toContain("listar_documentos");
  });

  it("só document.list na política: a lista é oferecida e o envio nunca", () => {
    // Sem document.send o prefiltro é o de antes do envio: o nome do arquivo sozinho não oferece a lista (ver o bloco abaixo).
    const nomes = oferta("manda o documento do item 1", ["deal.list", "document.list"]);
    expect(nomes).toContain("listar_documentos");
    expect(nomes).not.toContain("enviar_documento");
  });

  it("capacidade DESLIGADA (sem document.list nem document.send): nada de documento é oferecido", () => {
    for (const frase of ["manda a matrícula do item 1", "manda o contrato social do item 1", "manda o RG do item 1"]) {
      const nomes = oferta(frase, ["deal.list"]);
      expect(nomes).not.toContain("enviar_documento");
      expect(nomes).not.toContain("listar_documentos");
    }
  });

  it("corretor comissionado nunca recebe a lista nem o envio, mesmo com a política", () => {
    const nomes = oferta("manda a matrícula do item 1", COM_ENVIO, corretor);
    expect(nomes).not.toContain("enviar_documento");
    expect(nomes).not.toContain("listar_documentos");
  });

  it("rollout desligado (sem a feature queries na org): nada é oferecido", () => {
    vi.stubEnv("MAX_ROLLOUT_ORGS", JSON.stringify({}));
    const nomes = oferta("manda a matrícula do item 1", COM_ENVIO);
    expect(nomes).not.toContain("enviar_documento");
    expect(nomes).not.toContain("listar_documentos");
  });

  it("a descrição do envio diz que tipo contrato é SÓ o do negócio e que documento citado pelo nome é anexo", () => {
    const def = ferramentasDoTurno({ policy: COM_ENVIO, texto: "manda o contrato social do item 1", identity: usuario })
      .entradas.find((e) => e.nome === "enviar_documento")!.def;
    expect(def.description).toMatch(/SÓ o contrato do próprio negócio/);
    expect(def.description).toMatch(/contrato social, matrícula, RG ou escritura, é anexo/);
  });

  it("'manda o contrato social do item 1' não cai na recusa de contrato (com a capacidade ligada)", () => {
    expect(pedeAcaoForaDoMax("manda o contrato social do item 1", { envioDeDocumento: true })).toBeNull();
  });
});

describe("prefiltro de listar_documentos: o nome de arquivo só amplia com document.send na política", () => {
  const SEM_ENVIO: Capability[] = ["deal.list", "document.list", "charge.status"];

  it("sem document.send: 'valor do IPTU' NÃO oferece listar_documentos (prefiltro de antes do envio)", () => {
    expect(oferta("qual o valor do IPTU do negócio 2?", SEM_ENVIO)).not.toContain("listar_documentos");
  });

  it("sem document.send: o pedido pela palavra 'documentos' continua oferecendo listar_documentos", () => {
    expect(oferta("lista os documentos do negócio 2", SEM_ENVIO)).toContain("listar_documentos");
  });

  it("sem document.send: nome de arquivo (matrícula, RG) não oferece listar_documentos", () => {
    for (const frase of ["manda a matrícula do negócio 2", "qual o RG do cliente do negócio 2?"]) {
      expect(oferta(frase, SEM_ENVIO)).not.toContain("listar_documentos");
    }
  });

  it("com document.send + document.list: 'manda a matrícula' oferece a lista e o envio", () => {
    const nomes = oferta("manda a matrícula do negócio 2", ["deal.list", "document.list", "document.send"]);
    expect(nomes).toContain("listar_documentos");
    expect(nomes).toContain("enviar_documento");
  });
});

describe("envioDeAnexoDaVolta: recusas", () => {
  const base = {
    oferecidas: ["listar_documentos", "enviar_documento"],
    toolLog: [{ name: "listar_documentos", outcome: "ok" }],
    referencias: { itens: [{ tipo: "negocio" }, { tipo: "documento" }] },
    policy: COM_ENVIO,
    identity: usuario,
  };
  const nomes = (p: Partial<Parameters<typeof envioDeAnexoDaVolta>[0]>) =>
    envioDeAnexoDaVolta({ ...base, ...p } as Parameters<typeof envioDeAnexoDaVolta>[0]).map((e) => e.nome);

  it("com tudo certo reoferece só enviar_documento", () => {
    expect(nomes({})).toEqual(["enviar_documento"]);
  });

  it("(i) document.list SEM document.send na política: não reoferece", () => {
    expect(nomes({ policy: ["deal.list", "document.list"] })).toEqual([]);
  });

  it("(ii) corretor comissionado: não reoferece", () => {
    expect(nomes({ identity: corretor })).toEqual([]);
  });

  it("(iii) enviar_documento não foi oferecido na volta 0: não reoferece", () => {
    expect(nomes({ oferecidas: ["listar_documentos"] })).toEqual([]);
  });

  it("uma vez por turno: depois de qualquer enviar_documento no toolLog, não reoferece", () => {
    for (const outcome of ["ok", "referencia_invalida"]) {
      expect(nomes({ toolLog: [...base.toolLog, { name: "enviar_documento", outcome }] })).toEqual([]);
    }
  });

  it("sem listar_documentos ok no turno, ou sem documento numerado no mapa: não reoferece", () => {
    expect(nomes({ toolLog: [{ name: "listar_documentos", outcome: "falha_na_consulta" }] })).toEqual([]);
    expect(nomes({ toolLog: [] })).toEqual([]);
    expect(nomes({ referencias: { itens: [{ tipo: "negocio" }] } })).toEqual([]);
    expect(nomes({ referencias: null })).toEqual([]);
  });
});
