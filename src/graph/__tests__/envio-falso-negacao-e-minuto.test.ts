import { describe, expect, it } from "vitest";

const { reservaDoEnvioNaoChamado, linhasDeOpcoes, NENHUM_ARQUIVO_SAIU } = await import("../resposta-do-envio");
const { pedeVariosOuExclui } = await import("../ancora-do-envio");
const { copiasEmOrdem, escolhaDaCopia } = await import("../copias-do-arquivo");

describe("o modelo diz que enviou sem ter chamado o envio", () => {
  const r = (textoDoModelo: string, pedido = true) => reservaDoEnvioNaoChamado({ ofertado: true, pedido, trilha: [], textoDoModelo });

  it.each([
    "Já enviei a matrícula ✅", "Já te mandei o IPTU.", "Matrícula enviada ✅", "Prontinho! Contrato enviado.", "Arquivo enviado com sucesso",
    "Certidão enviada pra você", "Documento encaminhado ✅\nPrecisa de mais algum?",
    "A matrícula foi enviada ✅", "Matrícula enviada 👍", "*Matrícula enviada* ✅", "Matrícula enviada, confere aí", "📄 Matrícula enviada ✅", "Matricula_12.pdf enviado ✅", "Pronto! A CND da Ana enviada.", "Certidões enviadas ✅ Precisa de algo mais?", "Não se preocupe, já enviei a matrícula ✅",
  ])("'%s' em resposta a um pedido vira o aviso", (t) => expect(r(t)).toBe(NENHUM_ARQUIVO_SAIU));

  it.each([
    "A matrícula ainda não foi enviada.", "O contrato foi enviado para assinatura.", "O contrato está enviado para assinatura.",
    "Contrato enviado para assinatura em 12/12.", "Certidão enviada pelo cliente.", "Já enviei a matrícula ontem. Quer de novo?",
    "Ainda não enviei. De qual negócio é?", "Quer que eu envie a matrícula?", "Assim que for enviada, eu aviso.", "Status: enviado.",
    "Encontrei 2 negócios com matrícula anexada. Qual deles?", "Nenhuma matrícula anexada.", "Etapa: Contrato enviado. Falta assinar.",
    "Documentos do negócio:\n- RG enviado\n- CNH enviada ✅\n1. IPTU enviado", "Já enviei a matrícula hoje às 10h. Quer que eu mande de novo?",
    "Já te mandei mais cedo. Quer de novo?", "Já enviei agora há pouco.", "A matrícula foi enviada.", "Nenhum arquivo enviado.", "O contrato ainda será enviado.",
    "A matrícula não foi enviada ✅", "Contrato assinado e certidões em dia ✅", "Encontrei 2 negócios com matrícula enviada.",
    "Não encontrei nenhum contrato enviado.", "Não há arquivo enviado.", "Encontrei 3 arquivos enviados. Qual deles?", "Há duas matrículas enviadas. Qual delas?",
    "De qual negócio é a matrícula enviada?", "Só encontrei o contrato enviado.", "Contrato enviado?", "Já te enviei esse arquivo. Quer que eu mande de novo?",
    "Já enviei o link do formulário.",
    "📋 *Negócio 100*\n✅ Matrícula enviada\n⏳ IPTU pendente\n❌ CND faltando", "Situação dos documentos:\nMatrícula enviada ✅\nIPTU pendente ⏳\nQual você quer?",
    "*Documentos enviados*\n- RG\n- CNH\n\n*Pendentes*\n- Matrícula", "A etapa atual é:\n*Contrato enviado*", "Contrato enviado.", "Proposta enviada", "O contrato foi enviado ✅",
    "A proposta foi enviada ✅\nO contrato ainda não foi gerado, por isso não tenho o arquivo.", "RG enviado ✅\nCNH enviada ✅",
    "Ainda não localizei a matrícula, mas já mandei buscar no cartório.", "Já encaminhei sua solicitação ao jurídico.", "Já enviei a matrícula do 100. Agora você quer a do 200?",
    "Já enviei a matrícula para o cliente ✅", "Documentos enviados pelo cliente ✅", "IPTU pendente e matrícula enviada", "Contrato assinado por todos e enviado ✅", "Matrícula marcada como enviada", "O contrato foi enviado ✅ Aguardando assinatura.", "O negócio tem contrato enviado.", "Contrato já enviado, falta a assinatura.",
  ])("'%s' fica", (t) => expect(r(t)).toBeNull());

  it("sem pedido de arquivo ('obrigado'), 'já enviei' fala do envio anterior e fica", () => {
    expect(r("Já enviei a matrícula ✅", false)).toBeNull();
    expect(r("Matrícula enviada ✅", false)).toBeNull();
  });
});

describe("negação abreviada", () => {
  it.each(["n quero a matrícula", "ñ quero a matrícula", "n me manda a matrícula", "n precisa mandar o IPTU", "vc n mandou, n era a matrícula", "naum manda a matrícula", "n é a matrícula", "n é pra mandar a matrícula", "n é esta matrícula", "n compartilha a matrícula", "n é matrícula"])(
    "'%s' nunca envia", (t) => expect(pedeVariosOuExclui(t)).toBe(true));
  it.each(["me manda a matrícula n 123", "a matrícula nº 2", "o n do contrato", "a matrícula do imóvel s/n, manda pf", "manda a CND da Ana N Souza", "me manda a matrícula"])(
    "'%s' não é negação", (t) => expect(pedeVariosOuExclui(t)).toBe(false));
});

describe("cópias do mesmo minuto", () => {
  const c = (ref: string, criadoEm: string) => ({ ref, nome: "Matricula.pdf", negocio: "Cód 1 - Ana", criadoEm });
  const A = c("arq-aaaa", "2026-12-12T15:30:05.000Z");
  const B = c("arq-bbbb", "2026-12-12T15:30:41.000Z");
  const V = c("arq-cccc", "2026-12-10T12:00:00.000Z");

  it("mostra os segundos só nas que empatam no minuto", () => {
    const t = linhasDeOpcoes([A, V, B]);
    expect(t).toContain("1. Matricula.pdf, de 12/12/2026 às 12:30:41");
    expect(t).toContain("2. Matricula.pdf, de 12/12/2026 às 12:30:05");
    expect(t).toMatch(/3\. Matricula\.pdf, de 10\/12\/2026 às 09:00 /);
  });
  it("lê o número, o mais recente e a hora com segundos; a hora sem segundos fica em dúvida", () => {
    const o = copiasEmOrdem([A, B])!;
    expect(escolhaDaCopia("2", o)).toEqual({ ref: "arq-aaaa" });
    expect(escolhaDaCopia("o mais recente", o)).toEqual({ ref: "arq-bbbb" });
    expect(escolhaDaCopia("a das 12:30:05", o)).toEqual({ ref: "arq-aaaa" });
    expect(escolhaDaCopia("a das 12:30", o)).toBe("em_duvida");
    expect(escolhaDaCopia("12/12/2026 às 12:30:41", o)).toEqual({ ref: "arq-bbbb" });
    expect(escolhaDaCopia("me manda 12/12 às 12:30:41", o)).toBeNull();
  });
  it("duas mais novas no mesmo segundo: não oferece 'o mais recente'", () => {
    const o = copiasEmOrdem([B, { ...B, ref: "arq-dddd" }, V])!;
    expect(linhasDeOpcoes(o)).not.toContain("o mais recente");
    expect(escolhaDaCopia("o mais recente", o)).toBe("em_duvida");
  });
});
