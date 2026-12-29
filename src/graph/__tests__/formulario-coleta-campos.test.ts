import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/platform", () => ({}));
import * as F from "../fluxos";
import { TEXTO_NADA_CRIADO, travarCriacaoFalsa } from "../compose";

/**
 * Prod 29/12/2026 (Newton): "BH Centro Sul", resposta ao campo que faltava, foi descartada e a conversa caiu no
 * modelo livre, que terminou em "me diga criar proposta de venda". O extrator entendia o valor, mas devolvia a chave
 * com ponto ANINHADA (`{titleParts:{bairro}}`) em 13 de 20 repetições. Nomes de pessoas trocados.
 */
const agora = 1_000_000;
const CAMPOS: F.CampoDoPopup[] = [
  { chave: "titleParts.codigo_do_imovel", rotulo: "Código", obrigatorio: true, tipo: "texto" },
  { chave: "titleParts.corretor", rotulo: "Corretor", obrigatorio: true, tipo: "texto" },
  { chave: "titleParts.bairro", rotulo: "Distrito", obrigatorio: true, tipo: "texto" },
];
const FALTA_DISTRITO = { "titleParts.codigo_do_imovel": "21696", "titleParts.corretor": "Marcos Prado" };
const LINK = "https://imobpro.ia.br/f/tok/x";

const ctx = (texto: string, messageId = "m1") => ({ texto, messageId, policy: ["form.create" as const], agora });
function deps(extraido: Record<string, unknown> | null = {}) {
  return {
    acao: vi.fn().mockImplementation(async (verbo: string) =>
      verbo === "form.options"
        ? { status: 200, body: { campos: CAMPOS } }
        : { status: 201, body: { formulario: { link: LINK } } }),
    extrairProposta: vi.fn().mockResolvedValue({}),
    extrairCampos: vi.fn().mockImplementation(async (_t: string, campos: F.CampoDoPopup[]) =>
      extraido === null ? null : F.lerCamposExtraidos(extraido, campos)),
  };
}
const aberto = (valores: Record<string, string> = FALTA_DISTRITO): F.Fluxo =>
  ({ kind: "negocio", etapa: "campos", tipo: "venda", campos: CAMPOS, valores, atualizadoEm: agora });

beforeEach(() => vi.spyOn(console, "warn").mockImplementation(() => {}));

describe("schema do extrator de campos do formulário", () => {
  const props = () => F.toolExtrairCampos(CAMPOS).parameters.properties as Record<string, { description: string }>;

  it("nenhuma chave tem ponto (o modelo a abria em objeto aninhado)", () => {
    expect(Object.keys(props())).toEqual(["campo_codigo_do_imovel", "campo_corretor", "campo_bairro"]);
  });

  it("explica o que é o Distrito, em vez de só repetir o rótulo", () => {
    expect(props().campo_bairro!.description).toMatch(/^Distrito .*bairro.*cidade/);
  });

  it("dois campos que dariam o mesmo nome continuam separados", () => {
    const campos = [{ chave: "a.x", rotulo: "A", obrigatorio: true }, { chave: "b.x", rotulo: "B", obrigatorio: true }];
    const nomes = Object.keys(F.toolExtrairCampos(campos).parameters.properties);
    expect(new Set(nomes).size).toBe(2);
    expect(F.lerCamposExtraidos({ [nomes[0]!]: "1", [nomes[1]!]: "2" }, campos)).toEqual({ "a.x": "1", "b.x": "2" });
  });
});

describe("leitura do que o extrator devolve", () => {
  it.each([
    ["nome do schema", { campo_bairro: "BH Centro Sul" }],
    ["chave com ponto", { "titleParts.bairro": "BH Centro Sul" }],
    ["aninhada", { titleParts: { bairro: "BH Centro Sul" } }],
  ])("aceita %s", (_n, args) => {
    expect(F.lerCamposExtraidos(args, CAMPOS)).toEqual({ "titleParts.bairro": "BH Centro Sul" });
  });

  it("ignora o que não é campo do formulário e o que não é texto", () => {
    expect(F.lerCamposExtraidos({ preco: "1", campo_bairro: 3, titleParts: "x" }, CAMPOS)).toEqual({});
  });

  it("campo desconhecido deixa rastro no log, sem o valor", () => {
    F.lerCamposExtraidos({ outro: "Marcos Prado" }, CAMPOS);
    const log = vi.mocked(console.warn).mock.calls.flat().join(" ");
    expect(log).toContain("outro");
    expect(log).not.toContain("Marcos");
  });
});

describe("conversa de 29/12", () => {
  it("resposta ao que faltava → resumo → SIM → link", async () => {
    const d = deps({ titleParts: { bairro: "BH Centro Sul" } });
    let p = await F.conduzirFluxo(aberto(), ctx("BH Centro Sul"), d);
    expect(p.reply).toContain("Distrito: BH Centro Sul");
    expect(p.reply).toContain("SIM");
    p = await F.conduzirFluxo(p.fluxo!, ctx("sim", "m-sim"), d);
    expect(p.reply).toContain(LINK);
    expect(d.acao).toHaveBeenLastCalledWith("form.create", {
      tipo: "venda",
      campos: { titleParts: { codigo_do_imovel: "21696", corretor: "Marcos Prado", bairro: "BH Centro Sul" } },
    }, "m-sim");
  });

  it("a primeira pergunta já diz o que é o Distrito", async () => {
    const p = await F.iniciarFluxo({ tipo: "venda", policy: ["form.create"], agora }, deps());
    expect(p.reply).toMatch(/• Distrito \(.*bairro.*\)/);
    expect(p.reply).toContain("• Código\n");
  });
});

describe("resposta não entendida", () => {
  it("repete o que falta com o jeito de responder, sem largar o formulário nem falar em proposta", async () => {
    const p = await F.conduzirFluxo(aberto(), ctx("BH Centro Sul"), deps({}));
    expect(p.liberar).toBeFalsy();
    expect(p.evento).toBe("negocio_repergunta");
    expect(p.fluxo).toMatchObject({ kind: "negocio", valores: FALTA_DISTRITO });
    expect(p.reply).toContain("formulário de venda");
    expect(p.reply).toContain("*Distrito: Centro*");
    expect(p.reply).toContain("CANCELAR");
    expect(p.reply).not.toMatch(/proposta|Corretor|Código/);
  });

  it("o formato pedido é lido mesmo com o modelo fora do ar", async () => {
    const d = deps(null);
    const p = await F.conduzirFluxo(aberto(), ctx("distrito: BH Centro Sul"), d);
    expect(p.reply).toContain("Distrito: BH Centro Sul");
  });

  it("uma linha por campo também", async () => {
    const d = deps(null);
    const p = await F.conduzirFluxo(aberto({}), ctx("Código: 21696\nCorretor: Marcos Prado\n*Distrito*: Centro"), d);
    expect(p.evento).toBe("negocio_revisao");
    expect(p.fluxo).toMatchObject({ valores: { ...FALTA_DISTRITO, "titleParts.bairro": "Centro" } });
  });

  it.each([
    "Código: 21696, Corretor: Marcos Prado, Distrito: Centro",
    "Código: 21696, corretor Marcos Prado, distrito Centro",
    "Código: 21696 corretor Marcos Prado distrito Centro",
    "Código: 21696; Marcos Prado; Centro",
  ])("vários campos na mesma linha ficam com o modelo (o código juntaria tudo num só): %s", async (texto) => {
    const d = deps({ campo_codigo_do_imovel: "21696", campo_corretor: "Marcos Prado", campo_bairro: "Centro" });
    const p = await F.conduzirFluxo(aberto({}), ctx(texto), d);
    expect(d.extrairCampos).toHaveBeenCalled();
    expect(p.reply).toContain("Código: 21696\n");
  });

  it.each([
    "qual é o prazo para assinar?",
    "como faço para mudar o corretor",
    "me manda o contrato do 21650",
    "status do negócio 21650",
    "quero ver minhas pendências",
    "bom dia",
    "obrigado",
    "depois eu mando",
    "vou ver e te falo",
    "agendar visita amanhã",
    "novo lead",
    "abre uma proposta de venda",
  ])("pergunta ou outro pedido continua liberado: %s", async (texto) => {
    const p = await F.conduzirFluxo(aberto(), ctx(texto), deps({}));
    expect(p.liberar).toBe(true);
    expect(p.fluxo).toMatchObject({ kind: "negocio", valores: FALTA_DISTRITO });
  });

  it("repete uma vez só; a segunda resposta sem dado libera a conversa, com o formulário guardado", async () => {
    let p = await F.conduzirFluxo(aberto(), ctx("hmm"), deps({}));
    expect(p.evento).toBe("negocio_repergunta");
    p = await F.conduzirFluxo(p.fluxo!, ctx("hmm"), deps({}));
    expect(p.liberar).toBe(true);
    expect(p.fluxo).toMatchObject({ valores: FALTA_DISTRITO });
    // O dado que chega depois ainda completa o formulário, e a contagem recomeça.
    p = await F.conduzirFluxo(p.fluxo!, ctx("Centro"), deps({ campo_bairro: "Centro" }));
    expect(p.evento).toBe("negocio_revisao");
    expect(p.fluxo).not.toHaveProperty("reperguntou", true);
  });

  it("repetir a pergunta não renova o prazo do formulário", async () => {
    const p = await F.conduzirFluxo(aberto(), { ...ctx("hmm"), agora: agora + 60_000 }, deps({}));
    expect(p.fluxo!.atualizadoEm).toBe(agora);
  });

  it("cancelar continua cancelando", async () => {
    const p = await F.conduzirFluxo(aberto(), ctx("cancelar"), deps({}));
    expect(p.fluxo).toBeNull();
  });
});

describe("trava de criação falsa com o formulário aberto", () => {
  const FALSA = "Pronto, formulário criado!";
  it("cita o formulário em andamento, não proposta", () => {
    const formularioAberto = F.textoDoFormularioAberto(aberto());
    const r = travarCriacaoFalsa(FALSA, { houveLeitura: false, podeCriar: true, formularioAberto });
    expect(r.travou).toBe(true);
    expect(r.texto).toContain("Distrito");
    expect(r.texto).not.toContain("proposta");
  });

  it("sem formulário aberto, segue o texto de sempre", () => {
    expect(F.textoDoFormularioAberto(null)).toBeNull();
    expect(travarCriacaoFalsa(FALSA, { houveLeitura: false, podeCriar: true, formularioAberto: null }).texto).toBe(TEXTO_NADA_CRIADO);
  });
});

describe("código e modelo na mesma resposta", () => {
  const passo = async (texto: string, extraido: Record<string, unknown> | null, valores: Record<string, string> = {}) =>
    (await F.conduzirFluxo(aberto(valores), ctx(texto), deps(extraido))) as { fluxo: F.Fluxo; evento: string };
  const lidos = (p: { fluxo: F.Fluxo }) => (p.fluxo as { valores: Record<string, string> }).valores;

  it.each(["Distrito: ...", "Distrito: não sei ainda", "Distrito: qual eu coloco?", "Distrito: troca para Centro"])(
    "%s não vira valor", async (texto) => {
      expect(lidos(await passo(texto, {}, FALTA_DISTRITO))).toEqual(FALTA_DISTRITO);
    });

  it.each(["...", "não sei ainda", "Ainda não sei"])('"%s" também não vale quando vem do modelo', async (v) => {
    expect(lidos(await passo(`Distrito: ${v}`, { campo_bairro: v }, FALTA_DISTRITO))).toEqual(FALTA_DISTRITO);
  });

  it("exemplo preenchido só em parte grava só o que foi preenchido", async () => {
    expect(lidos(await passo("Corretor: ...\nDistrito: Centro", {}))).toEqual({ "titleParts.bairro": "Centro" });
  });

  it("vários dados numa linha: vale a separação do modelo", async () => {
    const p = await passo("Código: 21696 Marcos Prado Centro",
      { campo_codigo_do_imovel: "21696", campo_corretor: "Marcos Prado", campo_bairro: "Centro" });
    expect(lidos(p)).toEqual({ ...FALTA_DISTRITO, "titleParts.bairro": "Centro" });
  });

  it("modelo fora do ar: o formato pedido ainda é lido", async () => {
    expect((await passo("Distrito: Centro", null, FALTA_DISTRITO)).evento).toBe("negocio_revisao");
  });
});
