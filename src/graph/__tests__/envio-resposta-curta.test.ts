import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { VETOR_DOCUMENT_SEND_USER } from "./documentos-envio-vectors";

/**
 * Newton em produção, 28/12/2026: a lista de arquivos estava aberta ("Envio um arquivo por vez. Qual você quer
 * primeiro?") e "Todos" foi lido como outro assunto. A lista caiu, `enviar_documento` deixou de ser oferecida e o modelo
 * negou o envio ("não consigo enviar arquivos") em "Todos", "Parecer jurídico" e "PDF". Nomes trocados por fictícios.
 */

vi.mock("@/lib/cm", async (orig) => ({
  ...(await orig<typeof import("@/lib/cm")>()),
  fetchProfile: vi.fn(),
  searchKnowledge: vi.fn().mockResolvedValue([]),
  reportUsage: vi.fn().mockResolvedValue(undefined),
  chaveDePolitica: vi.fn().mockResolvedValue("admin"),
}));
vi.mock("@/lib/scope", async (orig) => ({ ...(await orig<typeof import("@/lib/scope")>()), consultarEscopo: vi.fn() }));
vi.mock("@/lib/llm", () => ({ complete: vi.fn(), DEFAULT_MODEL: "openai/gpt-5.4-nano" }));

const { pedidoCitaOutroNegocio, pedidoTemPalavraDesconhecida, escolheSemDuvida, respostaAoEnvioEmAberto } = await import("../ancora-do-envio");
const { ehConfirmacaoCurta, continuaOEnvio, ferramentasDoTurno } = await import("../tools");
const { buildSystemPrompt } = await import("../prompt");
const { linhasDeOpcoes, opcoesMostradas, reservaDoEnvioNaoChamado } = await import("../resposta-do-envio");
const { buildGraph, RESET_DO_TURN } = await import("../graph");
const { MemorySaver } = await import("@langchain/langgraph");
const { complete } = await import("@/lib/llm");
const { fetchProfile } = await import("@/lib/cm");
const { consultarEscopo } = await import("@/lib/scope");
const llm = vi.mocked(complete);
const escopo = vi.mocked(consultarEscopo);

const NEGOCIO = "Cód 21000 - Bruno Teste";
const arq = (ref: string, nome: string, categoria: string | null = null) => ({ ref, nome, categoria, pai: "n1", negocio: NEGOCIO });
const LISTADOS = [
  arq("arq-aaaa", "CND Federal Bruno.pdf", "certidao"),
  arq("arq-bbbb", "CNDT Bruno.pdf", "certidao"),
  arq("arq-cccc", "Parecer Juridico - Cód. 21000 Bruno.docx.pdf"),
  arq("arq-dddd", "Matricula 555.pdf", "matricula"),
];
const responder = (t: string) => respostaAoEnvioEmAberto(t, LISTADOS, [NEGOCIO]);

describe("resposta curta à lista de arquivos", () => {
  it.each(["Todos", "todas", "Tudo!", "todos eles", "todos os arquivos", "manda todos", "pode mandar tudo", "me envia todos por favor", "quero todos", "os dois", "os três arquivos aí", "a matrícula e o parecer"])(
    "'%s' -> um por vez, com a lista aberta",
    (t) => {
      const r = responder(t);
      expect(r).toMatchObject({ acao: "perguntar", umPorVez: true });
      if (r.acao === "perguntar") expect(r.candidatos).toHaveLength(LISTADOS.length);
    }
  );

  it.each(["todas as certidões", "quero todas as certidões", "o zip", "a pasta de certidões"])("'%s' -> a pasta em ZIP, como pedido novo", (t) => {
    expect(responder(t)).toEqual({ acao: "fora", pedeAPasta: true });
  });

  it.each(["PDF", "em pdf", "o pdf"])("'%s' -> só o formato: pergunta qual, sem dizer que não encontrou", (t) => {
    expect(responder(t)).toMatchObject({ acao: "perguntar", soFormato: true });
  });

  it.each(["todos os negócios", "não, obrigado", "nenhum", "tudo bem?", "tudo certo, obrigado", "quais são todos os meus clientes?", "bom dia"])(
    "'%s' -> outro assunto",
    (t) => expect(responder(t)).toEqual({ acao: "fora" })
  );
});

describe("'PDF' como confirmação do formato", () => {
  it.each(["PDF", "em pdf", "sim, em pdf"])("%s", (t) => {
    expect(ehConfirmacaoCurta(t)).toBe(true);
    expect(continuaOEnvio({ texto: t, ofertadoEm: null, falaDoMax: "Quer que eu mande o parecer em PDF?", agora: 1, ttlMs: 10 })).toBe(true);
    expect(continuaOEnvio({ texto: t, ofertadoEm: null, falaDoMax: "Bom dia! Como posso ajudar?", agora: 1, ttlMs: 10 })).toBe(false);
  });
  it("'o pdf do contrato assinado' não é confirmação", () => expect(ehConfirmacaoCurta("o pdf do contrato assinado")).toBe(false));
});

describe("o parecer é documento da pasta", () => {
  const oferta = (texto: string) => {
    vi.stubEnv("MAX_ROLLOUT_ORGS", JSON.stringify({ org1: ["queries"] }));
    vi.stubEnv("MAX_EXTENDED_QUERIES", "true");
    const nomes = ferramentasDoTurno({ policy: ["deal.list", "document.list", "document.send"], texto, identity: { kind: "user", orgId: "org1", userId: "u", orgName: "x" } } as never).entradas.map((e) => e.nome);
    vi.unstubAllEnvs();
    return nomes;
  };
  it.each(["manda o parecer jurídico", "me envia o parecer do negócio 21000", "quero o parecer jurídico"])("'%s' oferece o envio", (t) => expect(oferta(t)).toContain("enviar_documento"));
  it.each(["isso pode parecer caro, me manda uma opinião", "me passa seu parecer sobre o mercado", "começou a parecer caro, me manda uma opinião"])("'%s' não oferece", (t) => expect(oferta(t)).not.toContain("enviar_documento"));
});

describe("prompt sem a ferramenta no turno", () => {
  it("não deixa negar a capacidade de enviar", () => {
    const p = buildSystemPrompt({ orgName: "Org", hits: [], envioSemFerramenta: true } as never);
    expect(p).toMatch(/nunca diga que não consegue, não pode ou não tem como mandar arquivos aqui/);
    expect(p).toMatch(/NUNCA manda arquivo a cliente/);
  });
});

describe("no grafo: a conversa de 28/12", () => {
  const uso = { model: "x", promptTokens: 1, completionTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0, generationId: null, latencyMs: 1, success: true };
  const identity = { orgId: "org1", orgName: "Demo", kind: "user" as const, userId: "u1", userName: "Admin" };
  const doc = (id: string, nome: string, categoria: string | null) => ({ id, origem: "anexo", nome, categoria, versao: null, criadoEm: "2026-10-17T09:00:00.000Z", link: "/deals/deal-1?tab=anexos" });
  const enviosAoCM = () => escopo.mock.calls.map((c) => c[0] as { verb: string; args: unknown }).filter((c) => c.verb === "document.send").map((c) => c.args);
  const chamar = (name: string, args: Record<string, unknown>) => llm.mockResolvedValueOnce({ text: "", toolCalls: [{ name, args }], usage: uso } as never);
  const dizer = (text: string) => llm.mockResolvedValue({ text, toolCalls: [], usage: uso } as never);
  let n = 0;

  beforeEach(() => {
    vi.clearAllMocks();
    llm.mockReset();
    vi.stubEnv("MAX_ROLLOUT_ORGS", JSON.stringify({ org1: ["queries"] }));
    vi.stubEnv("MAX_EXTENDED_QUERIES", "true");
    vi.mocked(fetchProfile).mockResolvedValue({ enabled: true, model: "x", maxPolicy: { byRole: { admin: ["deal.list", "document.list", "document.send"] } } } as never);
    escopo.mockImplementation((async (p: { verb: string }) =>
      p.verb === "document.list"
        ? { items: [doc("att-cnd", "CND Federal Bruno.pdf", "certidao"), doc("att-par", "Parecer Juridico - Bruno.docx.pdf", null), doc("att-mat", "Matricula 555.pdf", "matricula")], truncated: false }
        : p.verb === "document.send"
          ? { items: [{ ...JSON.parse(VETOR_DOCUMENT_SEND_USER).items[0], tipo: "anexo", nome: "Arquivo.pdf", versao: null }], truncated: false }
          : { items: [], truncated: false }) as never);
  });
  afterEach(() => vi.unstubAllEnvs());

  async function abrirLista() {
    const app = buildGraph().compile({ checkpointer: new MemorySaver() });
    const turno = (text: string, extra: Record<string, unknown> = {}) =>
      app.invoke(
        { ...RESET_DO_TURN, identity, inbound: { fromPhone: "+5511999990000", text, messageId: `m_${++n}`, orgId: "org1", receivedAt: new Date().toISOString() }, ...extra } as never,
        { configurable: { thread_id: "t" } }
      );
    chamar("listar_documentos", { numero: 1 });
    chamar("enviar_documento", { numero: 1, tipo: "anexo", documento_ref: "arq-zzzz" });
    dizer("");
    const r = await turno("me manda a matrícula e o parecer jurídico", {
      referencias: { criadoEm: Date.now(), turno: "m0", itens: [{ n: 1, tipo: "negocio", id: "negocio-id-1", rotulo: NEGOCIO }] },
    });
    expect(r.envioEmAberto).toBeTruthy();
    expect(enviosAoCM()).toEqual([]);
    llm.mockReset();
    return turno;
  }

  it("'Todos' (duas vezes) mantém a lista, sem modelo; 'Parecer jurídico' envia o parecer", async () => {
    const turno = await abrirLista();
    for (let i = 0; i < 2; i++) {
      const r = await turno("Todos");
      expect(r.reply).toMatch(/um arquivo por vez/i);
      expect(r.reply).toMatch(/Parecer Juridico/);
      expect(r.reply).toMatch(/todas as certidões/);
      expect(r.envioEmAberto).toBeTruthy();
    }
    expect(llm).not.toHaveBeenCalled();

    chamar("enviar_documento", { numero: 1, tipo: "anexo", documento_ref: "arq-zzzz" });
    dizer("Pronto.");
    await turno("Parecer jurídico");
    expect(enviosAoCM()).toEqual([{ negocio_id: "negocio-id-1", tipo: "anexo", documento_id: "att-par" }]);
  });

  it("depois do primeiro envio, 'e a matrícula?' envia a próxima; outro assunto fecha a lista", async () => {
    const turno = await abrirLista();
    await turno("Todos");
    for (const t of ["o parecer", "e a matrícula?"]) {
      chamar("enviar_documento", { numero: 1, tipo: "anexo", documento_ref: "arq-zzzz" });
      dizer("Pronto.");
      const r = await turno(t);
      expect(r.envioEmAberto).toBeTruthy();
      llm.mockReset();
    }
    expect(enviosAoCM().map((a) => (a as { documento_id: string }).documento_id)).toEqual(["att-par", "att-mat"]);
    // Depois de um envio, falar de documento sem apontar um listado é assunto novo, não resposta errada.
    dizer("Ainda não sei.");
    await turno("a matrícula já foi registrada no cartório?");
    expect(((llm.mock.calls[0]![0].tools ?? []) as { name: string }[]).map((t) => t.name)).not.toContain("enviar_documento");
    llm.mockReset();
    dizer("Que bom!");
    const r = await turno("o documento do cachorro ficou bom");
    expect(llm).toHaveBeenCalled();
    expect(r.reply).toMatch(/Que bom/);
    expect(r.envioEmAberto).toBeNull();
  });

  it("'PDF' pergunta qual e a escolha seguinte envia", async () => {
    const turno = await abrirLista();
    const r = await turno("PDF");
    expect(r.reply).not.toMatch(/Não encontrei|não consigo/i);
    expect(r.reply).toMatch(/Parecer Juridico/);
    chamar("enviar_documento", { numero: 1, tipo: "anexo", documento_ref: "arq-zzzz" });
    dizer("Pronto.");
    await turno("o parecer");
    expect(enviosAoCM()).toHaveLength(1);
  });

  it("'todas as certidões' oferece o envio e manda o ZIP", async () => {
    const turno = await abrirLista();
    chamar("enviar_documento", { numero: 1, tipo: "certidoes_zip" });
    dizer("Pronto.");
    await turno("todas as certidões");
    expect(((llm.mock.calls[0]![0].tools ?? []) as { name: string }[]).map((t) => t.name)).toContain("enviar_documento");
    expect(enviosAoCM()).toEqual([{ negocio_id: "negocio-id-1", tipo: "certidoes_zip" }]);
  });

  const enviar = () => {
    llm.mockReset();
    chamar("enviar_documento", { numero: 1, tipo: "anexo", documento_ref: "arq-zzzz" });
    dizer("Pronto.");
  };

  const OUTRO_NEGOCIO = ["a matrícula do 21700", "a matrícula do 21.700", "a matrícula do 2045", "a matrícula do cód 700", "a matrícula do negócio 2", "a matrícula do negócio nº 700", "a matrícula do cód nº 2045", "a matrícula do outro negócio"];
  it.each(OUTRO_NEGOCIO.flatMap((t) => [[t, false], [t, true]] as const))("'%s' (outro negócio) nunca envia o arquivo do listado (depois de um envio: %s)", async (t, aposEnvio) => {
    const turno = await abrirLista();
    if (aposEnvio) { enviar(); await turno("o parecer"); }
    const antes = enviosAoCM().length;
    enviar();
    await turno(t);
    expect(enviosAoCM()).toHaveLength(antes);
  });

  it.each(["a matrícula do 21000", "a matrícula do 21.000", "a matrícula 555", "a matrícula de 2024"])("'%s' (código do próprio negócio ou número do arquivo) envia", async (t) => {
    const turno = await abrirLista();
    enviar();
    await turno(t);
    expect(enviosAoCM()).toEqual([{ negocio_id: "negocio-id-1", tipo: "anexo", documento_id: "att-mat" }]);
  });

  it.each(["a matrícula e o parecer estão certos, obrigado", "a matrícula é do cliente", "a matrícula é do Bruno", "já recebi a matrícula", "obrigado pelo parecer", "parecer ok, obrigado", "obrigado pelo parecer e pela matrícula", "a matricula e o parecer ja estao certos"])(
    "depois de um envio, o comentário '%s' não reabre a lista nem envia",
    async (t) => {
      const turno = await abrirLista();
      enviar();
      await turno("o parecer");
      enviar();
      const r = await turno(t);
      expect(enviosAoCM()).toHaveLength(1);
      expect(r.reply).not.toMatch(/um arquivo por vez/i);
      expect(r.envioEmAberto).toBeNull();
    }
  );

  it.each(["agora a matrícula", "agora me passa a matrícula 555 por favor", "Matricula 555.pdf"])("depois de um envio, '%s' envia a próxima", async (t) => {
    const turno = await abrirLista();
    enviar();
    await turno("o parecer");
    enviar();
    await turno(t);
    expect(enviosAoCM().map((a) => (a as { documento_id: string }).documento_id)).toEqual(["att-par", "att-mat"]);
  });

  it("depois de um envio, estreitar ('a certidão') não perde o resto da lista", async () => {
    escopo.mockImplementation((async (p: { verb: string }) =>
      p.verb === "document.list"
        ? { items: [doc("att-cnd", "CND Federal Bruno.pdf", "certidao"), doc("att-cndt", "CND Estadual Bruno.pdf", "certidao"), doc("att-par", "Parecer Juridico - Bruno.docx.pdf", null), doc("att-mat", "Matricula 555.pdf", "matricula")], truncated: false }
        : { items: [{ ...JSON.parse(VETOR_DOCUMENT_SEND_USER).items[0], tipo: "anexo", nome: "Arquivo.pdf", versao: null }], truncated: false }) as never);
    const turno = await abrirLista();
    enviar();
    await turno("o parecer");
    const r = await turno("a certidão");
    expect(r.reply).toMatch(/Mais de um arquivo/);
    expect(r.reply).not.toMatch(/Matricula/);
    enviar();
    await turno("e a matrícula?");
    expect(enviosAoCM().map((a) => (a as { documento_id: string }).documento_id)).toEqual(["att-par", "att-mat"]);
  });

  // Produção, 29/12/2026: "agora a CND do Fulano" foi entendida e o envio oferecido, mas o modelo só escreveu "Enviei".
  it.each([false, true])("a escolha de um arquivo da lista envia mesmo se o modelo não chamar a tool (depois de um envio: %s)", async (aposEnvio) => {
    const turno = await abrirLista();
    if (aposEnvio) { enviar(); await turno("o parecer"); }
    const antes = enviosAoCM().length;
    llm.mockReset();
    dizer('Enviei a *"Matricula 555.pdf"*. ✅');
    const r = await turno("agora a matrícula");
    expect(enviosAoCM().slice(antes)).toEqual([{ negocio_id: "negocio-id-1", tipo: "anexo", documento_id: "att-mat" }]);
    expect(r.reply).toMatch(/Arquivo\.pdf/);
  });

  it("a escolha envia UMA vez quando o modelo só lista de novo, e quando ele chama a tool", async () => {
    const turno = await abrirLista();
    chamar("listar_documentos", { numero: 1 });
    dizer("Enviei.");
    await turno("a matrícula");
    expect(enviosAoCM()).toHaveLength(1);
    enviar();
    await turno("o parecer");
    expect(enviosAoCM()).toHaveLength(2);
  });

  it.each(["obrigado pela matrícula", "a matrícula é do Bruno", "não quero a matrícula"])("o comentário '%s' não força envio, e 'Enviei' sem envio não sai", async (t) => {
    const turno = await abrirLista();
    dizer("Enviei a matrícula.");
    const r = await turno(t);
    expect(enviosAoCM()).toEqual([]);
    expect(r.reply).not.toMatch(/Enviei/);
  });

  it("pedido novo com a tool oferecida e não chamada: 'Enviei' vira aviso de que nada saiu; o resto do texto livre fica", async () => {
    const turno = await abrirLista();
    dizer("Pronto, enviei a matrícula.");
    expect((await turno("me manda a matrícula do 21700")).reply).toMatch(/Nenhum arquivo saiu/);
    llm.mockReset();
    dizer("Ainda não enviei. De qual negócio é a matrícula?");
    expect((await turno("me manda a matrícula do 21700")).reply).toMatch(/De qual negócio/);
  });

  it("a reserva só troca a primeira pessoa afirmando, com o envio oferecido e não chamado", () => {
    const r = (textoDoModelo: string, ofertado = true, trilha: { name: string }[] = []) => reservaDoEnvioNaoChamado({ ofertado, trilha, textoDoModelo });
    expect(r("Enviei a CND. ✅")).toMatch(/Nenhum arquivo saiu/);
    for (const t of ["O contrato foi enviado para assinatura ontem.", "Ainda não enviei.", "Não te mandei ainda.", "Nunca enviei isso.", "Já enviei a matrícula ontem. Quer que eu mande de novo?", "Mandei a lista acima. Qual arquivo?", "Quer que eu envie? ✅"]) expect(r(t)).toBeNull();
    expect(r("Enviei a CND.", false)).toBeNull();
    expect(r("Enviei a CND.", true, [{ name: "enviar_documento" }])).toBeNull();
  });

  it.each(["a matricula e do Bruno", "aqui a matrícula", "a matrícula em anexo"])("'%s' não força o envio, nem depois de um envio", async (t) => {
    const turno = await abrirLista();
    dizer("Certo.");
    await turno(t);
    expect(enviosAoCM()).toEqual([]);
    enviar();
    await turno("me manda a matrícula");
    llm.mockReset();
    const antes = enviosAoCM().length;
    dizer("Certo.");
    await turno(t);
    expect(enviosAoCM()).toHaveLength(antes);
  });

  it("legenda de arquivo recebido não força o envio", async () => {
    const turno = await abrirLista();
    dizer("Certo.");
    await turno("a matrícula", { inbound: { fromPhone: "+5511999990000", text: "a matrícula", messageId: "m_midia", orgId: "org1", receivedAt: new Date().toISOString(), kind: "document", mediaUrl: "https://exemplo.test/x.pdf" } });
    expect(enviosAoCM()).toEqual([]);
  });

  it.each([false, true])("se o modelo busca outros negócios na mesma volta, nunca sai o arquivo de outro (modelo também pede envio: %s)", async (pedeEnvio) => {
    const turno = await abrirLista();
    escopo.mockImplementation((async (p: { verb: string }) =>
      p.verb === "deal.list"
        ? { items: [{ id: "negocio-id-2", titulo: "Cód 21700 - Paula Teste", codigo: "21700" }], truncated: false }
        : p.verb === "document.list"
          ? { items: [doc("att-outro", "Matricula 999.pdf", "matricula")], truncated: false }
          : { items: [{ ...JSON.parse(VETOR_DOCUMENT_SEND_USER).items[0], tipo: "anexo", nome: "Arquivo.pdf", versao: null }], truncated: false }) as never);
    llm.mockResolvedValueOnce({ text: "", toolCalls: [{ name: "listar_negocios", args: {} }, { name: "listar_documentos", args: { numero: 1 } }, ...(pedeEnvio ? [{ name: "enviar_documento", args: { numero: 1, tipo: "anexo" } }] : [])], usage: uso } as never);
    dizer("Pronto.");
    await turno("a matrícula");
    expect(JSON.stringify(enviosAoCM())).not.toMatch(/att-outro|negocio-id-2/);
    if (!pedeEnvio) expect(enviosAoCM()).toHaveLength(1);
    // O turno seguinte também não pode cair no arquivo do outro negócio.
    llm.mockReset();
    dizer("Certo.");
    await turno("a matrícula");
    expect(JSON.stringify(enviosAoCM())).not.toMatch(/att-outro|negocio-id-2/);
  });

  it("lista remontada na mesma volta, com o mesmo negócio e os mesmos arquivos: envia o escolhido", async () => {
    const turno = await abrirLista();
    const antigo = escopo.getMockImplementation()!;
    escopo.mockImplementation((async (p: { verb: string }) =>
      p.verb === "deal.list" ? { items: [{ id: "negocio-id-1", titulo: NEGOCIO, codigo: "21000" }], truncated: false } : antigo(p as never)) as never);
    llm.mockResolvedValueOnce({ text: "", toolCalls: [{ name: "listar_negocios", args: {} }, { name: "listar_documentos", args: { numero: 1 } }, { name: "enviar_documento", args: { numero: 1, tipo: "anexo" } }], usage: uso } as never);
    dizer("Pronto.");
    await turno("a matrícula");
    expect(enviosAoCM()).toEqual([{ negocio_id: "negocio-id-1", tipo: "anexo", documento_id: "att-mat" }]);
  });

  // A pergunta não cita arquivo nenhum; a resposta ainda vale para os arquivos daquele momento.
  it.each([
    ["me manda o contrato e a matrícula", "contrato", false],
    // A pergunta agora mostra a pasta: a pessoa leu os nomes, e a escolha dela sai mesmo que o modelo não chame.
    ["me manda o arquivo", "contrato", true],
    ["me manda o arquivo", "certidoes_zip", true],
  ])("'%s' (modelo pede %s) -> pergunta -> 'a matrícula' (a pergunta mostrou a pasta: %s)", async (pedido, tipo, mostrou) => {
    const app = buildGraph().compile({ checkpointer: new MemorySaver() });
    const turno = (text: string, extra: Record<string, unknown> = {}) =>
      app.invoke(
        { ...RESET_DO_TURN, identity, inbound: { fromPhone: "+5511999990000", text, messageId: `m_${++n}`, orgId: "org1", receivedAt: new Date().toISOString() }, ...extra } as never,
        { configurable: { thread_id: "t" } }
      );
    chamar("listar_documentos", { numero: 1 });
    chamar("enviar_documento", { numero: 1, tipo });
    dizer("");
    const r = await turno(pedido, { referencias: { criadoEm: Date.now(), turno: "m0", itens: [{ n: 1, tipo: "negocio", id: "negocio-id-1", rotulo: NEGOCIO }] } });
    expect(enviosAoCM()).toEqual([]);
    expect(r.envioEmAberto?.refs).toHaveLength(3);
    expect(/\n- /.test(r.reply ?? "")).toBe(mostrou);
    llm.mockReset();
    // Sem ter visto a lista, o motor não envia sozinho, mas também não deixa passar o "Enviei" falso.
    dizer("Enviei.");
    const r2 = await turno("a matrícula");
    expect(enviosAoCM()).toEqual(mostrou ? [{ negocio_id: "negocio-id-1", tipo: "anexo", documento_id: "att-mat" }] : []);
    if (mostrou) return;
    expect(r2.reply).not.toMatch(/enviei/i);
  });

  it.each(["me manda o contrato e a matrícula", "me manda o contrato e a matrícula do negócio 1"])("'%s', pergunta sem lista: 'a matrícula' é oferecida ao modelo e sai quando ele chama", async (pedido) => {
    const turno = await perguntaSemLista(pedido, "contrato");
    chamar("enviar_documento", { numero: 1, tipo: "anexo" });
    dizer("Pronto.");
    await turno("a matrícula");
    expect(enviosAoCM()).toEqual([{ negocio_id: "negocio-id-1", tipo: "anexo", documento_id: "att-mat" }]);
  });

  const DOIS = [{ n: 1, tipo: "negocio", id: "negocio-id-1", rotulo: NEGOCIO }, { n: 2, tipo: "negocio", id: "negocio-id-2", rotulo: "Cód 21700 - Paula Teste" }];
  it.each([
    ["me manda o contrato e a matrícula da Paula", false],
    ["me manda o contrato e a matrícula da Paula", true],
    ["me manda o contrato e a matrícula do 21900", true],
  ])("'%s' com só os arquivos do Bruno no mapa: nunca sai a matrícula do Bruno (modelo chama: %s)", async (pedido, modeloChama) => {
    const turno = await perguntaSemLista(pedido, "contrato", DOIS);
    if (modeloChama) chamar("enviar_documento", { numero: 1, tipo: "anexo" });
    dizer("Enviei.");
    const r = await turno("a matrícula");
    if (/Paula/.test(pedido)) {
      // O motor abriu a pasta da Paula: se o modelo chama, a matrícula que sai é a dela; sozinho, o motor não envia.
      expect(enviosAoCM()).toEqual(modeloChama ? [{ negocio_id: "negocio-id-2", tipo: "anexo", documento_id: "att-mat" }] : []);
      return;
    }
    expect(enviosAoCM()).toEqual([]);
    expect(r.envioEmAberto ?? null).toBeNull();
  });

  it("com a lista do Bruno aberta, pedido da Paula que vira pergunta sem lista derruba a do Bruno", async () => {
    const turno = await abrirLista();
    chamar("enviar_documento", { numero: 1, tipo: "contrato" });
    dizer("");
    await turno("me manda o contrato e a matrícula da Paula");
    llm.mockReset();
    dizer("Enviei.");
    await turno("a matrícula");
    expect(enviosAoCM()).toEqual([]);
  });

  it.each(["a outra matrícula", "a matrícula 777", "outra matrícula"])("'%s' não reenvia nem adivinha: o motor não força a 555", async (t) => {
    const turno = await abrirLista();
    dizer("Certo.");
    await turno(t);
    expect(enviosAoCM()).toEqual([]);
  });

  // Segunda revisão: a pergunta COM lista misturava os negócios.
  const MISTO = (soPaula: boolean) => ({ criadoEm: Date.now(), turno: "m0", itens: [...DOIS,
    ...(soPaula ? [] : [{ n: 3, tipo: "documento", id: "att-cnd", rotulo: "CND Bruno.pdf", ref: "arq-aaaa", pai: "negocio-id-1", categoria: "certidao" }, { n: 5, tipo: "documento", id: "att-par", rotulo: "Parecer Juridico Bruno.pdf", ref: "arq-cccc", pai: "negocio-id-1" }]),
    { n: 4, tipo: "documento", id: "att-paula", rotulo: "Matricula 999.pdf", ref: "arq-bbbb", pai: "negocio-id-2", categoria: "matricula" }] });
  it.each([
    ["me manda a matrícula e o parecer do Bruno", false], ["me manda a matrícula e o parecer do Bruno", true],
    ["me manda o laudo do Bruno", false], ["me manda o laudo do Bruno", true],
    ["me manda a matrícula e o parecer do negócio 1", false], ["me manda a matrícula e o parecer do Carlos", false],
    ["me manda a matrícula e o parecer do Carlos", true], ["me manda a matrícula e o parecer do negócio Carlos", true], ["me manda a matrícula e o parecer Carlos", true],
    ["me manda a matrícula e o parecer do negócio um", true], ["me manda a matrícula e o parecer do negócio três", true], ["me manda a matrícula e o parecer do outro", true],
    ["me manda a matrícula e o parecer da outra venda", true], ["me manda a matrícula e o parecer da locação", true], ["me manda a matrícula e o parecer do Max", true],
    ["me manda a matrícula e o parecer do sr Carlos", true], ["me manda para o Carlos a matrícula e o parecer", true], ["me manda a matrícula e o parecer do Zé", true], ["me manda a matrícula e o parecer (Carlos Lima)", true], ["me manda a matrícula e o parecer do apto 1203", true],
    ["me manda a matrícula e o parecer", false],
  ])("'%s' (só arquivos da Paula: %s) -> 'a matrícula': o motor nunca envia a da Paula", async (pedido, soPaula) => {
    const app = buildGraph().compile({ checkpointer: new MemorySaver() });
    const turno = (text: string, extra: Record<string, unknown> = {}) =>
      app.invoke(
        { ...RESET_DO_TURN, identity, inbound: { fromPhone: "+5511999990000", text, messageId: `m_${++n}`, orgId: "org1", receivedAt: new Date().toISOString() }, ...extra } as never,
        { configurable: { thread_id: "t" } }
      );
    chamar("enviar_documento", { numero: 1, tipo: "anexo" });
    dizer("");
    const r = await turno(pedido, { referencias: MISTO(soPaula) });
    if (/Bruno/.test(pedido)) expect(r.reply).not.toMatch(/Paula|999/);
    llm.mockReset();
    dizer("Enviei.");
    await turno("a matrícula");
    // "O laudo do Bruno" sem a pasta dele no mapa: o motor a abre, e a escolha seguinte é a matrícula do Bruno.
    const abriuADoBruno = soPaula && pedido === "me manda o laudo do Bruno";
    expect(enviosAoCM()).toEqual(abriuADoBruno ? [{ negocio_id: "negocio-id-1", tipo: "anexo", documento_id: "att-mat" }] : []);
  });

  /** Conversa só com o negócio do Bruno (21000) e a matrícula dele no mapa. */
  async function pedidoComOBruno(pedido: string, tipo: string) {
    const app = buildGraph().compile({ checkpointer: new MemorySaver() });
    chamar("enviar_documento", { numero: 1, tipo, ...(tipo === "anexo" ? { documento_ref: "arq-aaaa" } : {}) });
    dizer("Enviei ✅");
    return app.invoke(
      { ...RESET_DO_TURN, identity, inbound: { fromPhone: "+5511999990000", text: pedido, messageId: `m_${++n}`, orgId: "org1", receivedAt: new Date().toISOString() },
        referencias: { criadoEm: Date.now(), turno: "m0", itens: [DOIS[0], { n: 2, tipo: "documento", id: "att-mat", rotulo: "Matricula 555.pdf", ref: "arq-aaaa", pai: "negocio-id-1", categoria: "matricula" }] } } as never,
      { configurable: { thread_id: "t" } }
    );
  }
  it.each([
    ["me manda a matrícula do 21900", "anexo"], ["me manda a matrícula do negócio 21.900", "anexo"], ["me manda a matrícula do cód 21900", "anexo"],
    ["me manda a matrícula do outro negócio", "anexo"], ["me manda a matrícula do negócio 7", "anexo"],
    ["me manda o contrato do 21900", "contrato"], ["me manda o contrato do negócio 21900", "contrato"], ["me manda o contrato do item 7", "contrato"],
    ["me manda as certidões do 21900", "certidoes_zip"], ["me manda o contrato do Carlos", "contrato"], ["me manda o contrato do carlos lima em pdf", "contrato"],
    ["me manda o contrato do Bruno Lima", "contrato"],
  ])("'%s' (%s): o negócio não foi achado, nada do Bruno sai e a resposta não diz que enviou", async (pedido, tipo) => {
    const r = await pedidoComOBruno(pedido, tipo);
    expect(enviosAoCM()).toEqual([]);
    expect(r.reply).toBeTruthy();
    expect(r.reply).not.toMatch(/Enviei/);
  });
  it.each([
    ["me manda a matrícula", "anexo"], ["me manda a matrícula do 21000", "anexo"], ["me manda a matrícula do negócio 21.000", "anexo"], ["me manda o contrato do negócio 21.000", "contrato"], ["me manda a matrícula 555", "anexo"], ["me manda a matrícula do negócio 1", "anexo"],
    ["me manda o contrato do Bruno", "contrato"], ["me manda o contrato do negócio 1", "contrato"],
    ["me manda o contrato de 2024", "contrato"], ["me manda as certidões do 21000", "certidoes_zip"], ["me manda o contrato", "contrato"],
  ])("'%s' (%s): é o do Bruno, continua saindo", async (pedido, tipo) => {
    await pedidoComOBruno(pedido, tipo);
    expect(enviosAoCM()).toHaveLength(1);
  });

  it("lista refeita neste turno: o 'negócio 2' é o da lista que a pessoa leu, nunca o da nova", () => {
    const paula = { negocioId: "p", rotulo: "Cód 21700 - Paula Teste", arquivo: "Matricula 555.pdf" };
    const lidos = [{ id: "b", n: 1 }, { id: "p", n: 2 }];
    const cita = (t: string) => pedidoCitaOutroNegocio(t, paula, lidos);
    for (const t of ["o contrato do negócio 2", "o contrato do 2", "o contrato do segundo negócio", "a matrícula do negócio 21.700", "arquivo número 3, a matrícula", "o contrato do negócio nº 2", "o contrato do negócio número 2", "o contrato número 2", "o contrato #2", "o contrato nº 2", "o contrato do cód 2", "a matrícula nº 555", "a matrícula nº 555 do negócio 2", "a matrícula número 555", "o contrato do 2º negócio", "o contrato do 2 por favor", "o contrato de R$ 450.000", "o contrato #21700"]) expect([t, cita(t)]).toEqual([t, false]);
    for (const t of ["a matrícula, item 3", "o contrato do negócio 1", "o contrato do 1", "o contrato do primeiro negócio", "o contrato do 1º negócio", "o contrato do 1 por favor", "o contrato do 1 em pdf", "o contrato do 1º", "o contrato do primeiro", "o contrato do negócio nº 1", "o contrato número 1", "o contrato #1", "o contrato nº 1", "o contrato do nº 1", "o contrato do n. 1", "o contrato do neg 1", "o contrato do 1 aí", "o contrato do 1 pra mim", "do 1, me manda o contrato", "o contrato do 21900", "a matrícula da 700", "a matrícula #700", "o contrato do negócio 21.900"]) expect([t, cita(t)]).toEqual([t, true]);
  });
  it("número no rótulo do outro negócio não o torna o 'negócio 2'", () => {
    const destino = { negocioId: "b", rotulo: "Bruno apto 2", arquivo: "" };
    expect(pedidoCitaOutroNegocio("o contrato do negócio 2", destino, [{ id: "b", n: 1 }, { id: "p", n: 2 }])).toBe(true);
    const matricula2 = { ...destino, arquivo: "Matricula 2.pdf" };
    for (const [t, outro] of [["a matrícula número 2 do negócio 1", false], ["a matrícula #2", false], ["a matrícula do 2", true], ["a matrícula do nº 2", true], ["a matrícula do número 2", true], ["a matrícula do #2", true], ["a matrícula do n. 2", true], ["a matrícula do cód 2", true], ["a matrícula do neg 2", true], ["do 2 me manda a matrícula", true], ["a matrícula do nº 700", true], ["a matrícula nº 2", false], ["a matrícula do negócio 2", true]] as const) {
      expect([t, pedidoCitaOutroNegocio(t, matricula2, [{ id: "b", n: 1 }, { id: "p", n: 2 }])]).toEqual([t, outro]);
    }
    expect(pedidoCitaOutroNegocio("a certidão do 2º ofício", destino, [{ id: "b", n: 1 }, { id: "p", n: 2 }])).toBe(false);
  });
  it.each(["contrato", "certidoes_zip"])("o modelo refaz a lista no mesmo turno e aponta o outro negócio (%s): nada sai", async (tipo) => {
    const app = buildGraph().compile({ checkpointer: new MemorySaver() });
    const base = escopo.getMockImplementation()!;
    escopo.mockImplementation((async (p: { verb: string }) => (p.verb === "deal.list" ? { items: DOIS.map((d) => ({ id: d.id, titulo: d.rotulo })), truncated: false } : base(p as never))) as never);
    chamar("listar_negocios", {});
    chamar("enviar_documento", { numero: 1, tipo });
    dizer("Enviei ✅");
    const r = await app.invoke(
      { ...RESET_DO_TURN, identity, inbound: { fromPhone: "+5511999990000", text: `me manda ${tipo === "contrato" ? "o contrato" : "as certidões"} do negócio 2`, messageId: `m_${++n}`, orgId: "org1", receivedAt: new Date().toISOString() },
        referencias: { criadoEm: Date.now(), turno: "m0", itens: DOIS } } as never, { configurable: { thread_id: "t" } });
    expect(enviosAoCM()).toEqual([]);
    expect(r.reply).not.toMatch(/Enviei/);
  });

  it.each([false, true])("lista aberta (depois de um envio: %s): 'antecedentes criminais' pergunta de novo e a escolha seguinte envia", async (aposEnvio) => {
    const turno = await abrirLista();
    const envia = async (t: string) => { llm.mockReset(); dizer("Enviei ✅"); await turno(t); };
    if (aposEnvio) await envia("o parecer jurídico");
    llm.mockReset();
    for (const t of ["antecedentes criminais", "e o imposto de renda?"]) {
      const r = await turno(t);
      expect(r.reply).toMatch(/Não encontrei/);
      expect(r.reply).toMatch(/Matricula 555/);
    }
    expect(llm).not.toHaveBeenCalled();
    await envia("a matrícula");
    expect(enviosAoCM().map((a) => (a as { documento_id: string }).documento_id)).toEqual([...(aposEnvio ? ["att-par"] : []), "att-mat"]);
  });
  it("documento que está na conversa, só não na lista aberta: segue para o modelo, sem dizer que não encontrou", async () => {
    const doc = (k: number, id: string, rotulo: string, ref: string) => ({ n: k, tipo: "documento", id, rotulo, ref, pai: "negocio-id-1" });
    dizer("Certo.");
    const r = await buildGraph().compile({ checkpointer: new MemorySaver() }).invoke(
      { ...RESET_DO_TURN, identity, inbound: { fromPhone: "+5511999990000", text: "o recibo", messageId: `m_${++n}`, orgId: "org1", receivedAt: new Date().toISOString() },
        referencias: { criadoEm: Date.now(), turno: "m0", itens: [DOIS[0], doc(2, "a", "Matricula 555.pdf", "arq-aaaa"), doc(3, "b", "Matricula 556.pdf", "arq-bbbb"), doc(4, "c", "Recibo sinal.pdf", "arq-cccc")] },
        envioEmAberto: { refs: ["arq-aaaa", "arq-bbbb"], vistos: ["arq-aaaa", "arq-bbbb"], falhas: 0, criadoEm: Date.now() } } as never, { configurable: { thread_id: "t" } });
    expect(r.reply).not.toMatch(/Não encontrei/);
    expect(llm).toHaveBeenCalled();
  });
  it("documento de fora da lista que é entregue, comentado ou perguntado não prende a conversa", async () => {
    for (const t of ["aqui os antecedentes criminais", "falta a quitação", "quero um aditivo", "CPF do Bruno", "o cliente já declarou o imposto de renda", "como tiro os antecedentes criminais?", "antecedentes criminais do Carlos"]) {
      const turno = await abrirLista();
      dizer("Certo.");
      expect((await turno(t)).envioEmAberto ?? null).toBeNull();
    }
  });

  /** Pedido que o motor responde com pergunta sem citar arquivo nenhum. */
  async function perguntaSemLista(pedido: string, tipo: string, itens: unknown[] = [DOIS[0]]) {
    const app = buildGraph().compile({ checkpointer: new MemorySaver() });
    const turno = (text: string, extra: Record<string, unknown> = {}) =>
      app.invoke(
        { ...RESET_DO_TURN, identity, inbound: { fromPhone: "+5511999990000", text, messageId: `m_${++n}`, orgId: "org1", receivedAt: new Date().toISOString() }, ...extra } as never,
        { configurable: { thread_id: "t" } }
      );
    chamar("listar_documentos", { numero: 1 });
    chamar("enviar_documento", { numero: 1, tipo });
    dizer("");
    await turno(pedido, { referencias: { criadoEm: Date.now(), turno: "m0", itens } });
    expect(enviosAoCM()).toEqual([]);
    llm.mockReset();
    return turno;
  }
});

/** Newton em produção, 29/12/2026: pergunta sem os arquivos (18:03) e "não encontrei negócio" com o código no texto (12:43). */
describe("no grafo: pasta que o modelo não listou e código junto do nome", () => {
  const uso = { model: "x", promptTokens: 1, completionTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0, generationId: null, latencyMs: 1, success: true };
  const identity = { orgId: "org1", orgName: "Demo", kind: "user" as const, userId: "u1", userName: "Admin" };
  const doc = (id: string, nome: string, categoria: string) => ({ id, origem: "anexo", nome, categoria, versao: null, criadoEm: "2026-10-17T09:00:00.000Z", link: "/deals/deal-1?tab=anexos" });
  const PASTA = [doc("att-ana", "CND - ANA.pdf", "certidao"), doc("att-carlos", "CND - CARLOS.pdf", "certidao"), doc("att-mat", "Matricula 555.pdf", "matricula")];
  let pasta: () => Promise<unknown>;
  const doCM = (verb: string) => escopo.mock.calls.map((c) => c[0] as { verb: string; args: Record<string, unknown> }).filter((c) => c.verb === verb).map((c) => c.args);
  const pedir = async (texto: string, chamada: { name: string; args: Record<string, unknown> }, extra: Record<string, unknown> = {}, policy = ["deal.list", "document.list", "document.send"]) => {
    vi.mocked(fetchProfile).mockResolvedValue({ enabled: true, model: "x", maxPolicy: { byRole: { admin: policy } } } as never);
    llm.mockResolvedValueOnce({ text: "", toolCalls: [chamada], usage: uso } as never);
    llm.mockResolvedValue({ text: "", toolCalls: [], usage: uso } as never);
    return buildGraph().compile({ checkpointer: new MemorySaver() }).invoke(
      { ...RESET_DO_TURN, identity, inbound: { fromPhone: "+5511999990000", text: texto, messageId: "m_pasta", orgId: "org1", receivedAt: new Date().toISOString() }, ...extra } as never,
      { configurable: { thread_id: "p" } }
    );
  };
  const enviar = (tipo: string) => ({ name: "enviar_documento", args: { tipo, numero: 1 } });

  beforeEach(() => {
    vi.clearAllMocks();
    llm.mockReset();
    pasta = async () => ({ items: PASTA, truncated: false });
    vi.stubEnv("MAX_ROLLOUT_ORGS", JSON.stringify({ org1: ["queries"] }));
    vi.stubEnv("MAX_EXTENDED_QUERIES", "true");
    escopo.mockImplementation((async (p: { verb: string; args: { busca?: string } }) => {
      if (p.verb === "document.list") return pasta();
      if (p.verb === "document.send") return { items: [{ ...JSON.parse(VETOR_DOCUMENT_SEND_USER).items[0], tipo: "anexo", nome: "Arquivo.pdf", versao: null }], truncated: false };
      const casa = NEGOCIO.toLowerCase().includes((p.args.busca ?? "").toLowerCase());
      return { items: casa ? [{ id: "deal-1", titulo: NEGOCIO }] : [], truncated: false };
    }) as never);
  });
  afterEach(() => vi.unstubAllEnvs());

  it.each(["anexo", "contrato", "certidoes_zip"])("'quero ver os documentos' com o modelo indo direto ao envio (%s): a pergunta mostra a pasta", async (tipo) => {
    const r = await pedir("quero ver os documentos anexados do negócio 21000", enviar(tipo));
    for (const d of PASTA) expect(r.reply).toContain(d.nome);
    expect(doCM("document.list")).toEqual([{ negocio_id: "deal-1" }]);
    expect(doCM("document.send")).toEqual([]);
  });

  it.each([["me manda a matrícula do 21000", "att-mat"], ["me manda a matrícula 555 do 21000", "att-mat"], ["me manda a CND da Ana do negócio 21000", "att-ana"]])(
    "'%s' sem listar antes: lista e envia o arquivo certo", async (t, id) => {
      const r = await pedir(t, enviar("anexo"));
      expect(doCM("document.send")).toEqual([{ negocio_id: "deal-1", tipo: "anexo", documento_id: id }]);
      expect(r.reply).not.toMatch(/n[aã]o encontrei/i);
    }
  );

  it("duas CNDs do mesmo negócio: pergunta qual primeiro, só entre as duas", async () => {
    const r = await pedir("me manda a CND da Ana e a CND do Carlos do negócio 21000", enviar("anexo"));
    expect(r.reply).toContain("CND - ANA.pdf");
    expect(r.reply).toContain("CND - CARLOS.pdf");
    expect(r.reply).not.toContain("Matricula 555.pdf");
    expect(doCM("document.send")).toEqual([]);
  });

  it("a pasta não abriu: diz que falhou, nunca que o documento não existe", async () => {
    pasta = async () => null;
    const r = await pedir("me manda a matrícula do 21000", enviar("anexo"));
    expect(r.reply).toMatch(/Não consegui enviar o documento agora/);
    expect(doCM("document.send")).toEqual([]);
  });

  it("código de outro negócio com o 21000 na conversa: não envia nem mostra a pasta do 21000", async () => {
    const r = await pedir("me manda a escritura do 21999", enviar("anexo"), {
      referencias: { criadoEm: Date.now(), turno: "m0", itens: [{ n: 1, tipo: "negocio", id: "deal-1", rotulo: NEGOCIO }] },
    });
    expect(r.reply).not.toMatch(/ANA|CARLOS|Matricula 555/);
    expect(doCM("document.send")).toEqual([]);
  });

  // Vários negócios na conversa: o palpite do modelo nunca escolhe de quem é o arquivo.
  const TRES = [["deal-p", "Cód 21700 - Paula Teste"], ["deal-1", NEGOCIO], ["deal-c", "Cód 21800 - Carla Teste"]] as const;
  const conversa = (deals: readonly (readonly [string, string])[], docs: { id: string; pai: string; nome: string }[] = []) => ({
    referencias: {
      criadoEm: Date.now(), turno: "m0",
      itens: [
        ...deals.map(([id, rotulo], i) => ({ n: i + 1, tipo: "negocio", id, rotulo })),
        ...docs.map((d, i) => ({ n: deals.length + i + 1, tipo: "documento", id: d.id, rotulo: d.nome, ref: `arq-aaa${"bcd"[i]}`, pai: d.pai })),
      ],
    },
  });
  const DA_PAULA = [{ id: "att-paula", pai: "deal-p", nome: "Matricula Paula.pdf" }];

  it.each([
    ["me manda a matrícula do negócio 4", TRES], ["me manda a matrícula do negócio 6", TRES], ["me manda a matrícula do negócio 2", TRES.slice(1, 2)], ["me manda a matrícula do negócio 4", TRES.slice(1, 2)],
  ])("'%s' que a lista não tem: o número interno do arquivo não vale, nada sai", async (t, deals) => {
    const r = await pedir(t, enviar("anexo"), conversa(deals));
    expect(doCM("document.send")).toEqual([]);
    expect(r.reply).not.toMatch(/Matricula 555|ANA|CARLOS/);
  });

  it.each([["me manda a matrícula do negócio 2"], ["me manda a matrícula do Bruno"], ["me manda a matrícula do 21000"]])(
    "'%s' com o modelo apontando a Paula (pasta dela já lida): abre a pasta do Bruno e envia a dele", async (t) => {
      await pedir(t, enviar("anexo"), conversa(TRES, DA_PAULA));
      expect(doCM("document.list")).toEqual([{ negocio_id: "deal-1" }]);
      expect(doCM("document.send")).toEqual([{ negocio_id: "deal-1", tipo: "anexo", documento_id: "att-mat" }]);
    }
  );

  /** Conversa de vários turnos: cada turno traz o texto da pessoa e a chamada do modelo. */
  const conversar = async (inicio: Record<string, unknown>, turnos: [string, { name: string; args: Record<string, unknown> }][]) => {
    vi.mocked(fetchProfile).mockResolvedValue({ enabled: true, model: "x", maxPolicy: { byRole: { admin: ["deal.list", "document.list", "document.send"] } } } as never);
    const app = buildGraph().compile({ checkpointer: new MemorySaver() });
    const respostas: string[] = [];
    for (const [i, [text, chamada]] of turnos.entries()) {
      llm.mockReset();
      llm.mockResolvedValueOnce({ text: "", toolCalls: [chamada], usage: uso } as never);
      llm.mockResolvedValue({ text: "Certo.", toolCalls: [], usage: uso } as never);
      const r = await app.invoke(
        { ...RESET_DO_TURN, identity, inbound: { fromPhone: "+5511999990000", text, messageId: `m_c${i}`, orgId: "org1", receivedAt: new Date().toISOString() }, ...(i === 0 ? inicio : {}) } as never,
        { configurable: { thread_id: "c" } }
      );
      respostas.push(r.reply ?? "");
    }
    return respostas;
  };
  const anexoDe = (numero: number) => ({ name: "enviar_documento", args: { tipo: "anexo", numero } });

  it.each(["me manda a matrícula", "me manda a matrícula do outro"])("'%s' com três negócios e nenhum citado: pergunta de qual, sem abrir pasta; a escolha '2' envia a dele", async (t) => {
    const [r1] = await conversar(conversa(TRES), [[t, anexoDe(3)]]);
    expect(r1).toMatch(/Paula[\s\S]*Bruno[\s\S]*Carla/);
    expect(doCM("document.list")).toEqual([]);
    escopo.mockClear();
    await conversar(conversa(TRES), [[t, anexoDe(3)], ["2", anexoDe(3)]]);
    expect(doCM("document.list")).toEqual([{ negocio_id: "deal-1" }]);
    expect(doCM("document.send")).toEqual([{ negocio_id: "deal-1", tipo: "anexo", documento_id: "att-mat" }]);
  });

  it("escolhido o negócio 2, a matrícula da Paula que estava no mapa não sai no lugar", async () => {
    pasta = async () => ({ items: [], truncated: false });
    await conversar(conversa(TRES, DA_PAULA), [["me manda o laudo", anexoDe(2)], ["2", anexoDe(1)]]);
    expect(doCM("document.send")).toEqual([]);
  });

  it.each([["me manda a escritura do 21999", TRES], ["me manda a escritura do 21999", TRES.slice(1, 2)]])("'%s' recusado não deixa pasta aberta: o pedido seguinte não a encontra", async (t, deals) => {
    const [r1] = await conversar(conversa(deals), [[t, anexoDe(1)]]);
    expect(r1).not.toMatch(/ANA|CARLOS|Matricula 555/);
    expect(doCM("document.send")).toEqual([]);
  });

  it("recusa do 21999 e depois 'me manda a matrícula' com três negócios: pergunta de qual, nada sai", async () => {
    const [, r2] = await conversar(conversa(TRES), [["me manda a escritura do 21999", anexoDe(2)], ["me manda a matrícula", anexoDe(2)]]);
    expect(doCM("document.send")).toEqual([]);
    expect(r2).toContain("Paula");
  });

  const DO_BRUNO = [{ id: "att-mat", pai: "deal-1", nome: "Matricula 555.pdf" }];
  it.each([
    ["pasta da Paula no mapa, modelo na Carla", DA_PAULA, 3], ["pasta do Bruno no mapa, modelo na Paula", DO_BRUNO, 1],
  ])("'me manda a matrícula' sem citar (%s): pergunta de qual negócio, não envia a que estava no mapa", async (_t, docs, numero) => {
    const [r] = await conversar(conversa(TRES, docs), [["me manda a matrícula", anexoDe(numero)]]);
    expect(doCM("document.send")).toEqual([]);
    expect(r).toMatch(/De qual negócio é o documento\?/);
  });

  it("pasta do Bruno no mapa e o modelo também no Bruno: segue enviando sem perguntar", async () => {
    await conversar(conversa(TRES, DO_BRUNO), [["me manda a matrícula", anexoDe(2)]]);
    expect(doCM("document.send")).toEqual([{ negocio_id: "deal-1", tipo: "anexo", documento_id: "att-mat" }]);
  });

  it("escolha da Carla, de pasta vazia: não mostra os arquivos da Paula", async () => {
    pasta = async () => ({ items: [], truncated: false });
    const [, r2] = await conversar(conversa(TRES, DA_PAULA), [["me manda o laudo", anexoDe(3)], ["3", anexoDe(3)]]);
    expect(r2).not.toContain("Matricula Paula.pdf");
    expect(doCM("document.send")).toEqual([]);
  });

  it("mesmo pedido repetido depois de outro assunto: continua perguntando de qual negócio", async () => {
    await conversar(conversa(TRES), [["me manda a matrícula", anexoDe(2)], ["bom dia", { name: "nada", args: {} }], ["me manda a matrícula", anexoDe(3)]]);
    expect(doCM("document.send")).toEqual([]);
  });

  it.each(["quero ver os documentos do 21999", "quero ver os documentos do negócio 9"])("'%s' com a pasta do Bruno já lida (modelo pede contrato): não mostra a do Bruno", async (t) => {
    const r = await pedir(t, enviar("contrato"), conversa(TRES.slice(1, 2), [{ id: "att-mat", pai: "deal-1", nome: "Matricula 555.pdf" }]));
    expect(r.reply).not.toContain("Matricula 555.pdf");
    expect(doCM("document.send")).toEqual([]);
  });

  it.each(["contrato", "certidoes_zip"])("'quero ver os documentos' (modelo pede %s) da Carla, pasta vazia: não mostra os arquivos da Paula", async (tipo) => {
    pasta = async () => ({ items: [], truncated: false });
    const r = await pedir("quero ver os documentos", { name: "enviar_documento", args: { tipo, numero: 3 } }, conversa(TRES, DA_PAULA));
    expect(r.reply).not.toContain("Matricula Paula.pdf");
    expect(doCM("document.send")).toEqual([]);
  });

  it("dois envios na mesma volta com a pasta vazia: abre a pasta uma vez só", async () => {
    pasta = async () => ({ items: [], truncated: false });
    llm.mockReset();
    vi.mocked(fetchProfile).mockResolvedValue({ enabled: true, model: "x", maxPolicy: { byRole: { admin: ["deal.list", "document.list", "document.send"] } } } as never);
    llm.mockResolvedValueOnce({ text: "", toolCalls: [enviar("anexo"), enviar("anexo")], usage: uso } as never);
    llm.mockResolvedValue({ text: "", toolCalls: [], usage: uso } as never);
    await buildGraph().compile({ checkpointer: new MemorySaver() }).invoke(
      { ...RESET_DO_TURN, identity, inbound: { fromPhone: "+5511999990000", text: "me manda a matrícula do 21000", messageId: "m_dois", orgId: "org1", receivedAt: new Date().toISOString() } } as never,
      { configurable: { thread_id: "p" } }
    );
    expect(doCM("document.list")).toHaveLength(1);
    expect(doCM("document.send")).toEqual([]);
  });

  it("dois envios citando o 21999: a segunda chamada não mostra a pasta que a primeira recusou", async () => {
    llm.mockReset();
    vi.mocked(fetchProfile).mockResolvedValue({ enabled: true, model: "x", maxPolicy: { byRole: { admin: ["deal.list", "document.list", "document.send"] } } } as never);
    llm.mockResolvedValueOnce({ text: "", toolCalls: [enviar("anexo"), enviar("anexo")], usage: uso } as never);
    llm.mockResolvedValue({ text: "", toolCalls: [], usage: uso } as never);
    const r = await buildGraph().compile({ checkpointer: new MemorySaver() }).invoke(
      { ...RESET_DO_TURN, identity, inbound: { fromPhone: "+5511999990000", text: "me manda a escritura do 21999", messageId: "m_d2", orgId: "org1", receivedAt: new Date().toISOString() }, ...conversa(TRES.slice(1, 2)) } as never,
      { configurable: { thread_id: "p" } }
    );
    expect(r.reply).not.toMatch(/ANA|CARLOS|Matricula 555/);
    expect(doCM("document.send")).toEqual([]);
  });

  it("sem permissão de listar documentos, a pasta não é lida", async () => {
    await pedir("me manda a matrícula do 21000", enviar("anexo"), {}, ["deal.list", "document.send"]);
    expect(doCM("document.list")).toEqual([]);
  });

  // Contrato e certidões não têm arquivo na lista que diga de quem são: sem a pessoa citar, o número do modelo é palpite.
  const pedirTipo = (tipo: string, numero = 3) => ({ name: "enviar_documento", args: { tipo, numero } });
  const SEM_CITAR: [string, string][] = [
    ["me manda o contrato", "contrato"], ["me manda o contrato", "anexo"], ["me manda as certidões em zip", "certidoes_zip"],
    ["me manda o relatório de certidões", "certidoes_relatorio"], ["me manda o link das certidões", "certidoes_link"],
  ];
  it.each(SEM_CITAR)("'%s' (modelo pede %s) com três negócios e nenhum citado: pergunta de qual; '2' envia o do Bruno", async (t, tipo) => {
    const [r1] = await conversar(conversa(TRES), [[t, pedirTipo(tipo)]]);
    expect(r1).toMatch(/De qual negócio é o documento\?[\s\S]*Paula[\s\S]*Bruno[\s\S]*Carla/);
    expect(doCM("document.send")).toEqual([]);
    escopo.mockClear();
    await conversar(conversa(TRES), [[t, pedirTipo(tipo)], ["2", pedirTipo(tipo)]]);
    expect(doCM("document.send")).toEqual([{ negocio_id: "deal-1", tipo: tipo === "anexo" ? "contrato" : tipo }]);
  });

  it.each([
    ["me manda o contrato do Bruno", "contrato"], ["me manda o contrato do 21000", "contrato"], ["me manda o contrato do negócio 2", "contrato"],
    ["me manda as certidões do Bruno em zip", "certidoes_zip"], ["me manda as certidões do 21000 em zip", "certidoes_zip"],
  ])("'%s' cita o negócio: envia direto, sem perguntar", async (t, tipo) => {
    await conversar(conversa(TRES), [[t, pedirTipo(tipo, 2)]]);
    expect(doCM("document.send")).toEqual([{ negocio_id: "deal-1", tipo }]);
  });

  it.each(["contrato", "certidoes_zip"])("um negócio só na conversa (%s): envia direto", async (tipo) => {
    await conversar(conversa(TRES.slice(1, 2)), [[tipo === "contrato" ? "me manda o contrato" : "me manda as certidões em zip", pedirTipo(tipo, 1)]]);
    expect(doCM("document.send")).toEqual([{ negocio_id: "deal-1", tipo }]);
  });

  it.each([["me manda o contrato do 21999", "contrato"], ["me manda as certidões do 21999 em zip", "certidoes_zip"]])("'%s' que ninguém achou: recusa, nada sai", async (t, tipo) => {
    const [r] = await conversar(conversa(TRES), [[t, pedirTipo(tipo)]]);
    expect(doCM("document.send")).toEqual([]);
    expect(r).not.toMatch(/De qual negócio/);
  });

  it("lista aberta do Bruno e 'todas as certidões': o ZIP é o do Bruno, sem perguntar; se o modelo aponta a Carla, pergunta", async () => {
    const abrir: [string, { name: string; args: Record<string, unknown> }] = ["me manda a matrícula e a CND do Bruno", anexoDe(2)];
    const [r1] = await conversar(conversa(TRES), [abrir]);
    expect(r1).toContain("Matricula 555");
    await conversar(conversa(TRES), [abrir, ["todas as certidões", pedirTipo("certidoes_zip", 2)]]);
    expect(doCM("document.send")).toEqual([{ negocio_id: "deal-1", tipo: "certidoes_zip" }]);
    escopo.mockClear();
    const [, r2] = await conversar(conversa(TRES), [abrir, ["todas as certidões", pedirTipo("certidoes_zip", 3)]]);
    expect(doCM("document.send")).toEqual([]);
    expect(r2).toMatch(/De qual negócio/);
  });

  describe("o modelo refaz a busca por conta própria e só a Carla volta", () => {
    const CARLA = { id: "deal-c", titulo: "Cód 21800 - Carla Teste" };
    const buscar = (busca: string) => ({ name: "listar_negocios", args: { busca } });
    /** Cada turno: a mensagem e as chamadas do modelo, uma por volta. */
    const rodar = async (turnos: [string, ...{ name: string; args: Record<string, unknown> }[]][], inicio: Record<string, unknown> = conversa(TRES), acha: (busca: unknown) => (typeof CARLA)[] = () => [CARLA]) => {
      vi.mocked(fetchProfile).mockResolvedValue({ enabled: true, model: "x", maxPolicy: { byRole: { admin: ["deal.list", "document.list", "document.send"] } } } as never);
      const antes = escopo.getMockImplementation()!;
      escopo.mockImplementation((async (p: { verb: string; args?: { busca?: unknown } }) => (p.verb === "deal.list" ? { items: acha(p.args?.busca), truncated: false } : antes(p as never))) as never);
      const app = buildGraph().compile({ checkpointer: new MemorySaver() });
      const falas: string[] = [];
      for (const [i, [text, ...voltas]] of turnos.entries()) {
        llm.mockReset();
        for (const v of voltas) llm.mockResolvedValueOnce({ text: "", toolCalls: [v], usage: uso } as never);
        llm.mockResolvedValue({ text: "Certo.", toolCalls: [], usage: uso } as never);
        const r = await app.invoke(
          { ...RESET_DO_TURN, identity, inbound: { fromPhone: "+5511999990000", text, messageId: `m_rb${i}`, orgId: "org1", receivedAt: new Date().toISOString() }, ...(i === 0 ? inicio : {}) } as never,
          { configurable: { thread_id: "rb" } }
        );
        falas.push(r.reply ?? "");
      }
      return falas;
    };
    const refaz = (t: string, tipo = "contrato"): [string, ...{ name: string; args: Record<string, unknown> }[]] => [t, buscar("Carla"), pedirTipo(tipo, 1)];
    const TODOS = /Paula[\s\S]*Bruno[\s\S]*Carla/;

    it.each([
      "me manda o contrato", "me manda o contrato assinado", "me manda o contrato urgente", "me manda o contrato por gentileza",
      "me manda o contrato dele", "me manda o contrato completo", "me manda o contrato do outro",
    ])("'%s': pergunta entre os que a pessoa leu, nada sai", async (t) => {
      const [r] = await rodar([refaz(t)]);
      expect(doCM("deal.list").length).toBeGreaterThan(0);
      expect(doCM("document.send")).toEqual([]);
      expect(r).toMatch(TODOS);
    });

    it("lista vencida há 31 min: também pergunta", async () => {
      const inicio = conversa(TRES) as { referencias: { criadoEm: number } };
      inicio.referencias.criadoEm -= 31 * 60_000;
      const [r] = await rodar([refaz("me manda o contrato")], inicio);
      expect(doCM("document.send")).toEqual([]);
      expect(r).toMatch(TODOS);
    });

    it.each([
      ["2", ["deal-1"]], ["Bruno", ["deal-1"]], ["o do Bruno", ["deal-1"]], ["21.000", ["deal-1"]], ["3", ["deal-c"]],
      ["Bruno, por favor", ["deal-1"]], ["isso, do Bruno", ["deal-1"]], ["o segundo", ["deal-1"]], ["2 por favor", ["deal-1"]],
      ["me manda o 2", ["deal-1"]], ["me manda o contrato 2", ["deal-1"]], ["é o 2", ["deal-1"]], ["o 2 mesmo", ["deal-1"]], ["pode ser o 2", ["deal-1"]],
      ["manda o do Bruno", ["deal-1"]], ["o contrato do Bruno", ["deal-1"]], ["o contrato do 2", ["deal-1"]], ["2, obrigado", ["deal-1"]],
      // Encerrar a conversa, negar, dois números ou outro documento não é escolha.
      ["obrigado, Bruno", []], ["não é o do Bruno", []], ["1 e 2", []], ["a matrícula do 2", []], ["9", []],
      ["me manda o contrato do Bruno", ["deal-1"]],
      // Repetir o pedido com o número é a resposta: vale o que a pessoa leu, nunca o que o modelo aponta.
      ["me manda o contrato do negócio 2", ["deal-1"]], ["me manda o contrato do 2", ["deal-1"]], ["me manda o contrato", []], ["sim", []],
    ])("depois da pergunta, '%s' com o modelo apontando o 1 -> %s", async (t, ids) => {
      await rodar([refaz("me manda o contrato"), [t, pedirTipo("contrato", 1)]]);
      expect(doCM("document.send")).toEqual(ids.map((negocio_id) => ({ negocio_id, tipo: "contrato" })));
    });

    it.each(["me manda o contrato da Carla", "me manda o contrato do 21800"])("'%s' cita quem a busca achou: envia direto", async (t) => {
      await rodar([refaz(t)]);
      expect(doCM("document.send")).toEqual([{ negocio_id: "deal-c", tipo: "contrato" }]);
    });

    it.each([
      ["me manda o contrato do 2", "contrato"], ["me manda o contrato do nº 2", "contrato"],
      ["me manda o contrato do 21.000", "contrato"], ["me manda as certidões do 2 em zip", "certidoes_zip"],
    ])("'%s' já diz qual é: envia sem perguntar", async (t, tipo) => {
      await rodar([[t, pedirTipo(tipo, 2)]]);
      expect(doCM("document.send")).toEqual([{ negocio_id: "deal-1", tipo }]);
    });

    it.each(["me manda o contrato", "me manda o contrato do Pedro"])("'%s' com busca que não acha nada não apaga a lista lida", async (t) => {
      const falas = await rodar([[t, buscar("Pedro")], refaz("me manda o contrato")], conversa(TRES), (b) => (b === "Carla" ? [CARLA] : []));
      expect(falas[0]).toMatch(/Não encontrei negócio/);
      expect(doCM("document.send")).toEqual([]);
      expect(falas[1]).toMatch(TODOS);
    });

    it("anexo: 'me manda a matrícula' não abre a pasta que o modelo buscou sozinho", async () => {
      const [r] = await rodar([refaz("me manda a matrícula", "anexo")]);
      expect(doCM("document.list")).toEqual([]);
      expect(doCM("document.send")).toEqual([]);
      expect(r).toMatch(TODOS);
    });

    it("dois Brunos lidos e a busca traz só um: pergunta entre os dois", async () => {
      Object.assign(CARLA, { titulo: "Cód 21800 - Bruno Souza" });
      const inicio = JSON.parse(JSON.stringify(conversa(TRES)).replaceAll("Carla Teste", "Bruno Souza"));
      const [r] = await rodar([["me manda o contrato do Bruno", buscar("Bruno Souza"), pedirTipo("contrato", 1)]], inicio);
      CARLA.titulo = "Cód 21800 - Carla Teste";
      expect(doCM("document.send")).toEqual([]);
      expect(r).toMatch(/Bruno Teste[\s\S]*Bruno Souza/);
      expect(r).not.toContain("Paula");
    });

    it.each([true, false])("pergunta que mostra 2 e 3 (busca refeita: %s): 'o segundo' não vira o 2", async (busca) => {
      Object.assign(CARLA, { titulo: "Cód 21800 - Bruno Souza" });
      const inicio = JSON.parse(JSON.stringify(conversa(TRES)).replaceAll("Carla Teste", "Bruno Souza"));
      const volta = busca ? [buscar("Bruno Souza"), pedirTipo("contrato", 1)] : [pedirTipo("contrato", 3)];
      const falas = await rodar([["me manda o contrato do Bruno", ...volta], ["me manda o contrato do segundo", pedirTipo("contrato", 2)]], inicio);
      CARLA.titulo = "Cód 21800 - Carla Teste";
      expect(falas[0]).toMatch(/2\. .*Bruno Teste\n3\. .*Bruno Souza/);
      expect(doCM("document.send")).toEqual([]);
      expect(falas[1]).toMatch(/De qual negócio/);
    });

    it("depois de 'qual dos dois Brunos?', o contrato da Paula, da mesma lista, sai sem laço", async () => {
      const inicio = JSON.parse(JSON.stringify(conversa(TRES)).replaceAll("Carla Teste", "Bruno Souza"));
      await rodar([
        ["me manda o contrato do Bruno", pedirTipo("contrato", 3)], ["2", pedirTipo("contrato", 1)], ["me manda o contrato da Paula", pedirTipo("contrato", 2)],
      ], inicio);
      expect(doCM("document.send").map((c) => c.negocio_id)).toEqual(["deal-1", "deal-p"]);
    });

    it("'do segundo' pergunta uma vez, e repetir responde", async () => {
      const t = "me manda o contrato do segundo";
      const falas = await rodar([[t, pedirTipo("contrato", 1)], [t, pedirTipo("contrato", 1)]]);
      expect(falas[0]).toMatch(TODOS);
      expect(doCM("document.send")).toEqual([{ negocio_id: "deal-1", tipo: "contrato" }]);
    });

    it("a resposta que repete o pedido inteiro vale por ela, não pelo pedido antigo", async () => {
      await rodar([["me manda o contrato do Zé", pedirTipo("contrato", 3)], ["me manda o contrato do Bruno", pedirTipo("contrato", 3)]]);
      expect(doCM("document.send")).toEqual([{ negocio_id: "deal-1", tipo: "contrato" }]);
    });

    it.each([
      ["me manda o relatório de certidões", "o relatório do 2", "certidoes_relatorio", "certidoes_relatorio"],
      ["me manda o relatório de certidões", "o relatório do 2", "certidoes_relatorio", "anexo"],
      ["me manda o contrato em pdf", "o 2 em pdf", "contrato", "contrato"], ["me manda o contrato", "o 2 em pdf", "contrato", "contrato"],
    ])("'%s' -> '%s' só abrevia o pedido: sai %s, mesmo com o modelo pedindo %s", async (pedido, resposta, tipo, doModelo) => {
      const inicio = conversa(TRES, [{ id: "doc-v", pai: "deal-1", nome: "Relatorio de vistoria.pdf" }]);
      await rodar([[pedido, pedirTipo(tipo, 3)], [resposta, pedirTipo(doModelo, 2)]], inicio);
      expect(doCM("document.send")).toEqual([{ negocio_id: "deal-1", tipo }]);
    });

    it("pediu dois documentos e responde com um deles: sai esse, sem perguntar de novo", async () => {
      await rodar([["me manda o contrato e as certidões", pedirTipo("contrato", 3)], ["o contrato do 2", pedirTipo("contrato", 2)]]);
      expect(doCM("document.send")).toEqual([{ negocio_id: "deal-1", tipo: "contrato" }]);
    });

    it.each([
      ["me manda o contrato social", "o contrato do 2", "contrato"], ["me manda o aditivo do contrato", "o contrato do Bruno", "contrato"],
      ["me manda o contrato de financiamento", "o contrato do 2", "contrato"], ["me manda o contrato de locação", "o contrato do 2", "contrato"],
      ["me manda a certidão de matrícula", "a certidão do 2", "certidoes_zip"],
    ])("'%s' -> '%s' dá o mesmo que responder '2'", async (pedido, resposta, tipo) => {
      const envios: unknown[] = [];
      for (const r of ["2", resposta]) for (const doModelo of ["anexo", tipo]) {
        const antes = doCM("document.send").length;
        await rodar([[pedido, pedirTipo("anexo", 3)], [r, pedirTipo(doModelo, 2)]]);
        envios.push(doCM("document.send").slice(antes));
      }
      expect(envios.slice(2)).toEqual(envios.slice(0, 2));
      if (!pedido.includes("locação")) expect(envios.flat()).toEqual([]);
    });

    it("pergunta sobre o ZIP, resposta 'o contrato da Paula' com 'contrato' no título: nunca o ZIP", async () => {
      const inicio = JSON.parse(JSON.stringify(conversa(TRES)).replaceAll("Paula Teste", "Contrato de locação - Paula Teste"));
      await rodar([["me manda as certidões em zip", pedirTipo("certidoes_zip", 3)], ["o contrato da Paula", pedirTipo("certidoes_zip", 1)]], inicio);
      expect(doCM("document.send").filter((c) => c.tipo !== "contrato")).toEqual([]);
    });

    it.each([
      ["me manda o contrato assinado", "assinado", "contrato"], ["me manda o link das certidões", "certidões", "certidoes_link"],
    ])("'%s': '%s' não é nome de cliente, mesmo com a palavra no título", async (t, palavra, tipo) => {
      Object.assign(CARLA, { titulo: `Cód 21800 - Carla Teste - ${palavra} pendente` });
      const [r] = await rodar([[t, buscar(palavra), pedirTipo(tipo, 1)]]);
      CARLA.titulo = "Cód 21800 - Carla Teste";
      expect(doCM("document.send")).toEqual([]);
      expect(r).toMatch(TODOS);
    });

    it("o nome só está no cadastro do cliente, não no título: vale o termo que a pessoa escreveu, sem perguntar de qual negócio", async () => {
      Object.assign(CARLA, { titulo: "Cód 21800 - Rua Um", cliente: "Marina Teste" });
      const [r] = await rodar([["me manda o contrato da Marina", buscar("Marina"), pedirTipo("contrato", 1)]]);
      expect(r).not.toMatch(/De qual negócio|Paula|Bruno/);
      expect(r).toContain("Cód 21800 - Rua Um");
    });
  });

  it("pedido do contrato não lista a pasta", async () => {
    await pedir("me manda o contrato do 21000", enviar("contrato"));
    expect(doCM("document.list")).toEqual([]);
  });

  it.each(["Ana", "Ana do negócio 21000"])("o modelo busca '%s' em vez do código: vale o código que a pessoa escreveu", async (busca) => {
    const r = await pedir("a CND da Ana do negócio 21000", { name: "listar_negocios", args: { busca } });
    expect(doCM("deal.list").at(-1)).toMatchObject({ busca: "21000" });
    expect(r.reply ?? "").not.toMatch(/Não encontrei negócio/);
  });

  it("código que não existe continua 'não encontrei'", async () => {
    const r = await pedir("a CND da Ana do negócio 21999", { name: "listar_negocios", args: { busca: "Ana" } });
    expect(r.reply).toMatch(/Não encontrei negócio/);
  });
});

describe("régua do envio que o motor faz sozinho", () => {
  const COM_LAUDO = [...LISTADOS, arq("arq-eeee", "Laudo 777.pdf")];
  const so = (t: string, l = COM_LAUDO) => escolheSemDuvida(t, l, [NEGOCIO], l.map((a) => a.ref));
  it.each(["a matrícula", "agora a matrícula", "a matrícula 555", "e o parecer jurídico?", "a matrícula do 21000"])("'%s' -> envia", (t) => expect(so(t)).toBe(true));
  it.each(["a outra matrícula", "outra matrícula", "a matrícula 777", "a matrícula 999", "aqui a matrícula"])("'%s' -> não envia sozinho", (t) => expect(so(t)).toBe(false));
  it("arquivo que a pessoa não viu na lista: o motor não envia", () => {
    expect(escolheSemDuvida("a matrícula", COM_LAUDO, [NEGOCIO], ["arq-aaaa"])).toBe(false);
    expect(escolheSemDuvida("a matrícula", COM_LAUDO, [NEGOCIO], [])).toBe(false);
  });
  it.each([["a matrícula do Carlos", true], ["a matrícula do Bruno", false], ["me manda a matrícula e o parecer jurídico do negócio 21000", false], ["o laudo de vistoria", false], ["a matrícula do Zé", true], ["a matrícula do negócio um", true], ["a matrícula do outro imóvel", true], ["a matrícula do outro", true], ["para o Carlos a matrícula", true], ["o parecer (Carlos Lima)", true], ["a matrícula do apto 1203", true], ["Bom dia Newton, me manda a matrícula e o parecer por favor", false]])(
    "'%s' tem palavra desconhecida: %s", (t, v) => expect(pedidoTemPalavraDesconhecida(t, LISTADOS)).toBe(v));
  it("arquivo escondido em 'e mais N arquivos' não conta como visto", () => {
    const muitos = Array.from({ length: 10 }, (_, i) => arq(`arq-${"abcdefghjk"[i]}aaa`, `Arquivo ${i}.pdf`));
    expect(linhasDeOpcoes(muitos)).toMatch(/e mais 2 arquivos/);
    expect(opcoesMostradas(muitos)).toEqual(muitos.slice(0, 8));
  });
  it("número de outro listado: pergunta, em vez de mandar o errado", () => {
    expect(respostaAoEnvioEmAberto("a matrícula 777", COM_LAUDO, [NEGOCIO])).toMatchObject({ acao: "perguntar" });
    expect(respostaAoEnvioEmAberto("a matrícula 555", COM_LAUDO, [NEGOCIO])).toEqual({ acao: "enviar" });
  });
});
