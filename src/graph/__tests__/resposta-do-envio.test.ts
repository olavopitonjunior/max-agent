import { describe, it, expect } from "vitest";
import {
  INSTRUCAO_A_PERGUNTA_E_DO_SISTEMA,
  INSTRUCAO_DO_ENVIO_FEITO,
  INSTRUCAO_DO_ENVIO_SEM_ITEM,
  INSTRUCAO_NADA_SAIU,
  instrucaoDaPergunta,
  perguntaDoEnvioParaAPessoa,
  temInstrucaoInterna,
  textoDoModeloPodeFicar,
} from "../resposta-do-envio";
import { fenceToolResults } from "../prompt";
import type { PerguntaDoEnvio } from "../ancora-do-envio";

const PERGUNTAS: PerguntaDoEnvio[] = [
  "varios", "nenhum", "sem_nome", "contrato_nao_pedido", "certidoes_nao_pedidas", "qual_certidao", "um_por_vez", "contrato_ou_anexo", "qual_negocio",
];
const LISTA = "\n- matricula-98765-teste.pdf (negócio: Paula Reis / Marcos Lima)\n- LAUDO DE VISTORIA.pdf";
const OPCOES = [{ nome: "matricula-98765-teste.pdf", negocio: "Paula Reis / Marcos Lima" }, { nome: "LAUDO DE VISTORIA.pdf" }];

/** Frases de uma instrução, sem as linhas de opção ("- nome") que são dado, não instrução. */
function frases(instrucao: string): string[] {
  return instrucao
    .split("\n")
    .filter((l) => !l.startsWith("- "))
    .join(" ")
    .split(/(?<=\.)\s+/)
    .map((f) => f.trim())
    .filter((f) => f.length > 0);
}

const TODAS_AS_INSTRUCOES = [
  INSTRUCAO_NADA_SAIU,
  INSTRUCAO_A_PERGUNTA_E_DO_SISTEMA,
  INSTRUCAO_DO_ENVIO_FEITO,
  INSTRUCAO_DO_ENVIO_SEM_ITEM,
  ...PERGUNTAS.flatMap((p) => [instrucaoDaPergunta(p, ""), instrucaoDaPergunta(p, LISTA)]),
];

describe("Round 6 fix — nenhuma frase de instrução interna do envio chega à pessoa", () => {
  it.each(TODAS_AS_INSTRUCOES.flatMap(frases).map((f) => [f]))("a frase '%s' é pega pelas marcas de instrução interna", (frase) => {
    expect(temInstrucaoInterna(frase)).toBe(true);
    expect(textoDoModeloPodeFicar(frase)).toBe(false);
  });

  it.each(PERGUNTAS)("o bloco do prompt de documento_pergunta (%s) leva toda instrução dentro de <instrucao_interna>, e toda frase dela é pega", (pergunta) => {
    const bloco = fenceToolResults([{ tool: "enviar_documento", items: null, truncated: false, motivo: "documento_pergunta", pergunta, documentos: [{ nome: "matricula.pdf", ref: "arq-a" }] }]);
    const interna = /<instrucao_interna>\n([\s\S]*?)\n<\/instrucao_interna>/.exec(bloco)?.[1];
    expect(interna).toBeTruthy();
    for (const f of frases(interna!)) expect(temInstrucaoInterna(f)).toBe(true);
    // Fora da instrução interna, só a cerca: nenhuma frase solta que o modelo copie.
    const doEnvio = /<dados_do_sistema origem="enviar_documento" documento_pergunta="true">([\s\S]*?)<\/dados_do_sistema>/.exec(bloco)?.[1] ?? "";
    expect(doEnvio).toContain("<instrucao_interna>");
    expect(doEnvio.replace(/<instrucao_interna>[\s\S]*<\/instrucao_interna>/, "").trim()).toBe("");
  });

  it("os vazamentos reais da rodada 6 (P3.6, P3.9) são pegos", () => {
    expect(temInstrucaoInterna("A pessoa citou o contrato do negócio e outro documento. Pergunte qual documento ela quer receber agora, pelo nome.")).toBe(true);
    expect(temInstrucaoInterna('Enviado pelo sistema: "teste-cndt-marcos.pdf". não escreva link nem repita o nome e a versão')).toBe(true);
  });

  it.each(PERGUNTAS)("o modelo fixo que a pessoa lê (%s) não tem instrução interna nem link, e pergunta", (pergunta) => {
    for (const opcoes of [[], OPCOES]) {
      const t = perguntaDoEnvioParaAPessoa(pergunta, opcoes);
      expect(temInstrucaoInterna(t)).toBe(false);
      expect(t).not.toMatch(/https?:|arq-/);
      expect(t).toContain("?");
    }
  });

  it("texto do modelo sem pergunta e sem instrução fica; com '?' ou instrução, não", () => {
    expect(textoDoModeloPodeFicar("Certo.")).toBe(true);
    expect(textoDoModeloPodeFicar("")).toBe(true);
    expect(textoDoModeloPodeFicar("Você quer o v2 mesmo ou algum teste-cndt-marcos*.pdf?")).toBe(false);
    expect(textoDoModeloPodeFicar("O sistema acrescenta o arquivo.")).toBe(false);
  });

  it("Round 6 fix 2 (a): texto com código de envio ('arq-xxxx' ou '[envio:') não fica", () => {
    expect(textoDoModeloPodeFicar("Mandei o arq-kpqz.")).toBe(false);
    expect(textoDoModeloPodeFicar("Mandei o ARQ-KPQZ.")).toBe(false);
    expect(textoDoModeloPodeFicar("matricula.pdf [envio: arq-kpqz]")).toBe(false);
  });

  it.each([
    "A pessoa que assina é o vendedor.",
    "Separei pelo nome do comprador.",
    "Essa pessoa já recebeu o documento.",
  ])("Round 6 fix 2 (b): português comum '%s' não é instrução interna e fica", (texto) => {
    expect(temInstrucaoInterna(texto)).toBe(false);
    expect(textoDoModeloPodeFicar(texto)).toBe(true);
  });
});
