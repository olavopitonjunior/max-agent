import { describe, it, expect } from "vitest";
import {
  INSTRUCAO_A_PERGUNTA_E_DO_SISTEMA,
  INSTRUCAO_DO_ENVIO_FEITO,
  INSTRUCAO_DO_ENVIO_SEM_ITEM,
  INSTRUCAO_NADA_SAIU,
  ENVIO_FALHOU,
  ENVIO_NAO_AUTORIZADO,
  ENVIO_NAO_FEITO,
  ENVIO_REFERENCIA_INVALIDA,
  instrucaoDaPergunta,
  linhasDeOpcoes,
  respostaDoEnvioDoTurno,
  reservaSemTextoDoModelo,
  afirmaEnvio,
  AFIRMACOES_DE_ENVIO,
  perguntaDoEnvioParaAPessoa,
  temInstrucaoInterna,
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

  // Round 7 fix: `textoDoModeloPodeFicar` saiu (o texto do modelo do turno de envio é descartado SEMPRE). Os casos de
  // "Certo.", "?", instrução e "arq-xxxx" estão no grafo (`enviar-anexo-ancora.test.ts`, Round 6/7): nenhum fica.
  it.each([
    "A pessoa que assina é o vendedor.",
    "Separei pelo nome do comprador.",
    "Essa pessoa já recebeu o documento.",
  ])("Round 6 fix 2 (b): português comum '%s' não é instrução interna", (texto) => {
    expect(temInstrucaoInterna(texto)).toBe(false);
  });
});

describe("Round 7 fix — a resposta do turno de envio sai SEMPRE do servidor, pelo último resultado de documento", () => {
  const envio = (extra: Record<string, unknown>) => ({ tool: "enviar_documento", items: null, truncated: false, ...extra });
  const ok = { tool: "enviar_documento", items: [{ resumo: "Enviado pelo sistema." }], truncated: false };
  const log = (outcome: string) => ({ name: "enviar_documento", args: {}, outcome });

  it("turno sem enviar_documento -> null (o texto do modelo segue como sempre)", () => {
    expect(respostaDoEnvioDoTurno({ resultados: [{ tool: "listar_documentos", items: [], truncated: false }], trilha: [] })).toBeNull();
    expect(respostaDoEnvioDoTurno({ resultados: [], trilha: [] })).toBeNull();
  });

  it("envio que chegou ao CM (ok, limite, sem link, link de fallback) -> '' : o texto é o do sistema (textosDeEnvio)", () => {
    expect(respostaDoEnvioDoTurno({ resultados: [ok], trilha: [log("ok")] })).toBe("");
  });

  it("falha na consulta -> modelo fixo de erro", () => {
    expect(respostaDoEnvioDoTurno({ resultados: [envio({})], trilha: [log("falha_na_consulta")] })).toBe(ENVIO_FALHOU);
  });

  it.each(["capability_negada", "identidade_nao_le"])("recusa %s -> modelo fixo de não autorizado", (outcome) => {
    expect(respostaDoEnvioDoTurno({ resultados: [envio({})], trilha: [log(outcome)] })).toBe(ENVIO_NAO_AUTORIZADO);
  });

  it("Round 7 fix 2: SÓ chamadas não oferecidas -> null (não é turno de documento; o texto do modelo fica)", () => {
    const nao = envio({ naoOferecida: true });
    expect(respostaDoEnvioDoTurno({ resultados: [nao], trilha: [log("nao_oferecida")] })).toBeNull();
    expect(respostaDoEnvioDoTurno({ resultados: [{ tool: "listar_documentos", items: [], truncated: false }, nao], trilha: [log("nao_oferecida")] })).toBeNull();
  });

  it("Round 7 fix 2: não oferecida DEPOIS de um resultado real nunca decide (envio, limite, pergunta, falha)", () => {
    const nao = envio({ naoOferecida: true });
    expect(respostaDoEnvioDoTurno({ resultados: [ok, nao], trilha: [log("ok"), log("nao_oferecida")] })).toBe("");
    const pergunta = envio({ motivo: "documento_pergunta", pergunta: "contrato_ou_anexo", documentos: [] });
    expect(respostaDoEnvioDoTurno({ resultados: [pergunta, nao], trilha: [log("documento_pergunta"), log("nao_oferecida")] }))
      .toBe("Você citou o contrato e outro documento. Qual deles você quer receber agora?");
    expect(respostaDoEnvioDoTurno({ resultados: [envio({}), nao], trilha: [log("falha_na_consulta"), log("nao_oferecida")] })).toBe(ENVIO_FALHOU);
    expect(respostaDoEnvioDoTurno({ resultados: [envio({}), nao], trilha: [log("capability_negada"), log("nao_oferecida")] })).toBe(ENVIO_NAO_AUTORIZADO);
  });

  it("Round 7 fix 3: texto com afirmação de envio num turno só de não oferecidas -> ENVIO_NAO_FEITO", () => {
    const nao = envio({ naoOferecida: true });
    for (const t of [
      "Pronto, matrícula enviada ✅", "Te enviei o laudo.", "ENVIEI agora", "O contrato foi enviado.", "Mandei o PDF.",
      "Documento mandado.", "Anexei a certidão.", "Arquivo anexado.", "Enviamos o relatório.", "Já foi!", "Está a caminho.",
      "Feito ✅", "Pronto, já te mandei", "Aqui está a matrícula:", "Segue o link do contrato",
      "Segue em anexo o arquivo teste-cndt-marcos.pdf", "Aqui está: matricula-98765.pdf", "Segue https://x.y/z",
    ]) {
      expect(afirmaEnvio(t), t).toBe(true);
      expect(reservaSemTextoDoModelo([nao], t), t).toBe(ENVIO_NAO_FEITO);
    }
  });

  it("Round 7 fix 3: frase comum sem afirmação de envio fica (infinitivo, status, 'aqui está' sem documento)", () => {
    const nao = envio({ naoOferecida: true });
    for (const t of [
      "Posso te enviar o documento se você pedir", "A matrícula está no negócio 2", "Aqui está o status do negócio da Paula: Documentação.",
      "Segue abaixo o resumo da carteira de hoje com os negócios", "Quer que eu mande o contrato?", "O negócio está pronto para assinatura.",
    ]) {
      expect(afirmaEnvio(t), t).toBe(false);
      expect(reservaSemTextoDoModelo([nao], t), t).toBeNull();
    }
    // A afirmação só troca o texto num turno de chamada não oferecida.
    expect(reservaSemTextoDoModelo([{ tool: "listar_documentos", items: [], truncated: false }], "Pronto, enviada ✅")).toBeNull();
    expect(AFIRMACOES_DE_ENVIO.length).toBeGreaterThan(0);
  });

  it("Round 7 fix 4: encaminhei, aí vai, te passei, compartilhei, tá aqui -> afirmação", () => {
    const nao = envio({ naoOferecida: true });
    for (const t of [
      "Encaminhei a matrícula", "Contrato encaminhado.", "Aí vai a matrícula", "Te passei o laudo", "Compartilhei o PDF",
      "Arquivo compartilhado", "Tá aqui o arquivo", "Ta aqui: laudo-2024.pdf", "Aí vai o link",
    ]) {
      expect(afirmaEnvio(t), t).toBe(true);
      expect(reservaSemTextoDoModelo([nao], t), t).toBe(ENVIO_NAO_FEITO);
    }
  });

  it("Round 7 fix 4: lista/resumo/status ou 'os documentos' (listagem) depois de segue/aqui está/aí vai/tá aqui não é afirmação", () => {
    for (const t of [
      "Aí vai o status do negócio", "Tá aqui o resumo do negócio", "Segue a lista de documentos do negócio 1:",
      "Aqui estão os documentos do negócio 1:", "Aqui está a relação de arquivos da pasta", "Segue a listagem de contratos",
    ]) {
      expect(afirmaEnvio(t), t).toBe(false);
    }
  });

  it("Round 7 fix 4: resposta longa não trava (janela curta depois de cada 'segue')", () => {
    const longo = "segue o resumo do dia. ".repeat(6000);
    const inicio = Date.now();
    expect(afirmaEnvio(longo)).toBe(false);
    expect(afirmaEnvio(`${longo} segue o contrato`)).toBe(true);
    expect(Date.now() - inicio).toBeLessThan(1000);
  });

  it("Round 7 fix 2: ENVIO_NAO_FEITO só como reserva para turno de chamadas não oferecidas com texto do modelo VAZIO", () => {
    const nao = envio({ naoOferecida: true });
    expect(reservaSemTextoDoModelo([nao], "")).toBe(ENVIO_NAO_FEITO);
    expect(reservaSemTextoDoModelo([nao], "   ")).toBe(ENVIO_NAO_FEITO);
    expect(reservaSemTextoDoModelo([nao], "O negócio da Paula está em Documentação.")).toBeNull();
    expect(reservaSemTextoDoModelo([{ tool: "listar_documentos", items: [], truncated: false }], "")).toBeNull();
  });

  it("referência inválida -> modelo fixo; documento inválido -> 'não encontrei' com as opções", () => {
    expect(respostaDoEnvioDoTurno({ resultados: [envio({ motivo: "referencia_invalida" })], trilha: [log("referencia_invalida")] })).toBe(ENVIO_REFERENCIA_INVALIDA);
    const t = respostaDoEnvioDoTurno({
      resultados: [envio({ motivo: "documento_invalido", documentos: [{ nome: "laudo.pdf", ref: "arq-abcd" }] })], trilha: [log("documento_invalido")],
    });
    expect(t).toBe("Não encontrei esse documento na pasta. Qual destes você quer?\n- laudo.pdf");
  });

  it("vários resultados: vale o ÚLTIMO de documento (falha e depois pergunta -> a pergunta; pergunta e depois envio -> o envio)", () => {
    const pergunta = envio({ motivo: "documento_pergunta", pergunta: "contrato_ou_anexo", documentos: [] });
    expect(respostaDoEnvioDoTurno({ resultados: [envio({}), pergunta], trilha: [log("falha_na_consulta"), log("documento_pergunta")] }))
      .toBe("Você citou o contrato e outro documento. Qual deles você quer receber agora?");
    expect(respostaDoEnvioDoTurno({ resultados: [pergunta, ok], trilha: [log("documento_pergunta"), log("ok")] })).toBe("");
  });

  it("todo modelo fixo terminal é PT-BR sem instrução interna, sem link e sem código", () => {
    for (const t of [ENVIO_FALHOU, ENVIO_NAO_AUTORIZADO, ENVIO_NAO_FEITO, ENVIO_REFERENCIA_INVALIDA]) {
      expect(t.trim()).not.toBe("");
      expect(temInstrucaoInterna(t)).toBe(false);
      expect(t).not.toMatch(/https?:|arq-|\[envio:/);
    }
  });
});

describe("Round 7 fix — a lista da pergunta junta arquivos iguais (nome + negócio) com a contagem", () => {
  const rel = { nome: "Relatorio_certidoes_cmwnvs.pdf", negocio: "Paula Reis / Marcos Lima" };

  it("9 homônimos do mesmo negócio -> UMA linha com '9'", () => {
    const t = perguntaDoEnvioParaAPessoa("varios", Array.from({ length: 9 }, () => rel));
    expect(t).toBe(
      "Mais de um arquivo combina com o que você pediu. Qual destes você quer?\n" +
        "- Relatorio_certidoes_cmwnvs.pdf (9 arquivos com esse nome) (negócio: Paula Reis / Marcos Lima)"
    );
  });

  it("lista mista: os nomes distintos ficam, na ordem; o mesmo nome em negócios diferentes são linhas diferentes", () => {
    const t = perguntaDoEnvioParaAPessoa("varios", [
      rel, { nome: "teste-cndt-marcos.pdf", negocio: "Paula Reis / Marcos Lima" }, rel,
      { nome: "Relatorio_certidoes_cmwnvs.pdf", negocio: "Bruno Alves" }, rel,
    ]);
    expect(t.split("\n").slice(1)).toEqual([
      "- Relatorio_certidoes_cmwnvs.pdf (3 arquivos com esse nome) (negócio: Paula Reis / Marcos Lima)",
      "- teste-cndt-marcos.pdf (negócio: Paula Reis / Marcos Lima)",
      "- Relatorio_certidoes_cmwnvs.pdf (negócio: Bruno Alves)",
    ]);
  });

  it("mais de 8 linhas distintas -> as 8 primeiras e 'e mais N arquivos'", () => {
    const opcoes = Array.from({ length: 11 }, (_, i) => ({ nome: `arquivo-${i + 1}.pdf` }));
    const linhas = perguntaDoEnvioParaAPessoa("nenhum", [...opcoes, { nome: "arquivo-11.pdf" }]).split("\n").slice(1);
    expect(linhas).toHaveLength(9);
    expect(linhas[7]).toBe("- arquivo-8.pdf");
    expect(linhas[8]).toBe("- e mais 4 arquivos");
  });

  it("a lista juntada nunca mostra código", () => {
    expect(linhasDeOpcoes([{ ...rel, ref: "arq-kpqz" } as never, rel])).not.toMatch(/arq-|\[envio:/);
  });
});
