import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * `enviar_documento` DENTRO do grafo (PR3 do envio de documentos).
 *
 * O que só existe atravessando o laço `answer -> tools -> answer -> compose`:
 *  - o link assinado chega INTEIRO à pessoa. Um link real é longo (token HMAC com o payload
 *    `{oid,uid,did,t,aid,v,exp}`), e o `compose` corta a resposta em 500 caracteres e julga cada linha: por
 *    isso o texto do envio sai como `reply` pronto, sem `compose`, e sem chamar o modelo de novo;
 *  - o histórico guarda o texto SEM o link (credencial de 10 minutos não fica no contexto do turno seguinte);
 *  - a regra de prompt "depois de enviar, diga o nome e a versão" só existe com a capability ligada.
 */

vi.mock("@/lib/cm", async (orig) => ({
  ...(await orig<typeof import("@/lib/cm")>()),
  fetchProfile: vi.fn(),
  searchKnowledge: vi.fn().mockResolvedValue([]),
  reportUsage: vi.fn().mockResolvedValue(undefined),
  chaveDePolitica: vi.fn().mockResolvedValue("admin"),
}));
vi.mock("@/lib/scope", async (orig) => ({
  ...(await orig<typeof import("@/lib/scope")>()),
  consultarEscopo: vi.fn(),
}));
vi.mock("@/lib/llm", () => ({ complete: vi.fn(), DEFAULT_MODEL: "openai/gpt-5.4-nano" }));

const { buildGraph } = await import("../graph");
const { REGRA_DO_CODIGO_DE_ENVIO } = await import("../documentos");
const { ENVIO_FALHOU } = await import("../resposta-do-envio");
const { complete } = await import("@/lib/llm");
const { fetchProfile } = await import("@/lib/cm");
const { consultarEscopo } = await import("@/lib/scope");

const llm = vi.mocked(complete);
const profile = vi.mocked(fetchProfile);
const escopo = vi.mocked(consultarEscopo);

const gerente = { orgId: "org1", orgName: "RE/MAX Trio", kind: "user" as const, userId: "u1", userName: "Marcia" };

const inbound = (text: string) =>
  ({ fromPhone: "+5511999063228", text, messageId: `m_${Math.random()}`, orgId: "org1", receivedAt: new Date().toISOString() }) as never;

const usoDe = (n: number) => ({
  model: "x", promptTokens: n, completionTokens: n, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: n / 1000,
  generationId: null, latencyMs: 10, success: true,
});

/** Lista de negócios lida no turno anterior: o "1" da pessoa aponta `negocio-id-1`. */
const referencias = () => ({
  criadoEm: Date.now(),
  turno: "m_anterior",
  itens: [{ n: 1, tipo: "negocio" as const, id: "negocio-id-1", rotulo: "Venda da Rua A" }],
});

async function run(text: string, comLista = true) {
  return buildGraph().compile().invoke({
    inbound: inbound(text), identity: gerente, reply: null, halt: null, draft: null, bloqueios: [], policy: [],
    ...(comLista ? { referencias: referencias() } : {}),
  } as never);
}

/** Tudo o que foi ao modelo neste teste (system, mensagens e ferramentas de todas as chamadas). */
const tudoQueFoiAoModelo = () => JSON.stringify(llm.mock.calls);

/** Token com a forma do real: payload em base64url, ponto e assinatura (alfabeto com `-` e `_`). */
const TOKEN_REAL =
  Buffer.from(
    JSON.stringify({ oid: "cmnt1ldo4000111bw4yo517k0", uid: "cmq2x9k0a0001abcd1234wxyz", did: "cmr7p3m1b0002efgh5678stuv", t: "contrato", aid: "att:cmr8q4n2c0003ijkl9012opqr", v: 2, exp: 1_797_000_000, pad: "x".repeat(140) })
  ).toString("base64url") + ".k3J-9_xQmT7vB2nLw0aYpZ4cR8dFhS1uE6gXoKiN5Vs";
const LINK_REAL = `https://staging.imobpro.ia.br/api/public/max-documento?t=${TOKEN_REAL}`;

const itemReal = (sobrescrever: Record<string, unknown> = {}) => ({
  tipo: "contrato",
  nome: "Contrato de Compra e Venda.pdf",
  mime: "application/pdf",
  tamanho_bytes: 183_204,
  versao: 2,
  link_assinado: LINK_REAL,
  expira_em: "2026-12-04T20:10:00.000Z",
  ...sobrescrever,
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("MAX_ROLLOUT_ORGS", JSON.stringify({ org1: ["queries"] }));
  vi.stubEnv("MAX_EXTENDED_QUERIES", "true");
  // Estes testes cobrem o envio por LINK no texto (transporte sem anexo).
  vi.stubEnv("AGENT_TRANSPORT", "log");
  profile.mockResolvedValue({ enabled: true, model: "x", maxPolicy: { byRole: { admin: ["deal.list", "document.send"] } } } as never);
});
afterEach(() => vi.unstubAllEnvs());

function modeloPedeEnvio(args: Record<string, unknown> = { numero: 1, tipo: "contrato" }) {
  llm.mockResolvedValueOnce({ text: "", toolCalls: [{ name: "enviar_documento", args }], usage: usoDe(100) } as never);
  // Se o modelo fosse chamado de novo, ele "reescreveria" o link: o teste afirma que NÃO é.
  llm.mockResolvedValue({ text: "Pronto, mandei o link: https://x.invalid/quebrado", toolCalls: [], usage: usoDe(50) } as never);
}

describe("enviar_documento no grafo", () => {
  it("o link assinado de um token real (>500 caracteres) chega INTEIRO, com o aviso de 10 minutos, sem 'Quer ver o resto?'", async () => {
    // O teto do compose é 500 caracteres: o link sozinho tem de passar dele para a prova valer.
    expect(LINK_REAL.length).toBeGreaterThan(500);
    escopo.mockResolvedValue({ items: [itemReal()], truncated: false } as never);
    modeloPedeEnvio();

    const r = await run("me manda o contrato do negócio 1");

    expect(escopo).toHaveBeenCalledTimes(1);
    expect(escopo.mock.calls[0][0]).toMatchObject({ verb: "document.send", args: { negocio_id: "negocio-id-1", tipo: "contrato" } });
    expect(r.reply).toContain(LINK_REAL);
    expect(r.reply).toMatch(/vale por 10 minutos/);
    expect(r.reply).toMatch(/vers[aã]o 2/);
    expect(r.reply).not.toMatch(/Quer ver o resto/);
    // O modelo foi chamado UMA vez (a que pediu a tool): o texto do envio é do sistema.
    expect(llm).toHaveBeenCalledTimes(1);
    // Sem transporte de anexo (Task 4), nada a anexar: o arquivo foi como link.
    expect(r.anexos ?? []).toEqual([]);
  });

  it("o histórico guarda o envio SEM o link (a credencial de 10 minutos não fica no contexto)", async () => {
    escopo.mockResolvedValue({ items: [itemReal()], truncated: false } as never);
    modeloPedeEnvio();

    const r = await run("me manda o contrato do negócio 1");

    const historico = (r.messages as { role: string; content: string }[]).map((m) => m.content).join("\n");
    expect(historico).not.toContain(TOKEN_REAL);
    expect(historico).toContain("[link enviado]");
  });

  it("sem versão aprovada: a frase em português, sem link e sem pedir para tentar de novo", async () => {
    escopo.mockResolvedValue({ items: [], truncated: false, motivo: "sem_versao" } as never);
    modeloPedeEnvio();

    const r = await run("me manda o contrato do negócio 1");

    expect(r.reply).toBe("Esse negócio ainda não tem uma versão aprovada do contrato para enviar.");
    expect(llm).toHaveBeenCalledTimes(1);
  });

  it("falha do servidor NÃO vira texto do sistema: o modelo é chamado de novo, mas a pessoa lê o modelo fixo de falha (Round 7 fix)", async () => {
    escopo.mockResolvedValue(null);
    llm.mockResolvedValueOnce({ text: "", toolCalls: [{ name: "enviar_documento", args: { numero: 1, tipo: "contrato" } }], usage: usoDe(100) } as never);
    llm.mockResolvedValueOnce({ text: "Não consegui consultar agora.", toolCalls: [], usage: usoDe(50) } as never);

    const r = await run("me manda o contrato do negócio 1");

    expect(llm).toHaveBeenCalledTimes(2);
    expect(r.reply).toBe(ENVIO_FALHOU);
  });

  it("o anexo de um turn não vaza para o seguinte: `anexos` zera no reset do turno", async () => {
    const { RESET_DO_TURN } = await import("../graph");
    expect(RESET_DO_TURN).toHaveProperty("anexos", []);
  });
});

describe("enviar_documento com transporte que ANEXA (Meta): o arquivo vai em `anexos`, o texto sem o link", () => {
  it("anexos com o link assinado; a resposta não traz link nenhum", async () => {
    vi.stubEnv("AGENT_TRANSPORT", "");
    escopo.mockResolvedValue({ items: [itemReal()], truncated: false } as never);
    modeloPedeEnvio();

    const r = await run("me manda o contrato do negócio 1");

    expect(r.anexos).toEqual([
      expect.objectContaining({ url: LINK_REAL, nome: "Contrato de Compra e Venda.pdf", mime: "application/pdf", tamanhoBytes: 183_204 }),
    ]);
    expect(r.reply).not.toMatch(/https?:/);
    expect(r.reply).not.toContain(TOKEN_REAL);
    expect(llm).toHaveBeenCalledTimes(1);
  });

  it("arquivo acima do teto: continua link no texto, sem anexo", async () => {
    vi.stubEnv("AGENT_TRANSPORT", "");
    escopo.mockResolvedValue({ items: [itemReal({ tamanho_bytes: 26 * 1024 * 1024 })], truncated: false } as never);
    modeloPedeEnvio();

    const r = await run("me manda o contrato do negócio 1");

    expect(r.anexos ?? []).toEqual([]);
    expect(r.reply).toContain(LINK_REAL);
  });
});

describe("regra de prompt do envio: só com a capability ligada", () => {
  it("capability ligada: a regra 'depois de enviar, diga o nome e a versão' está no prompt", async () => {
    llm.mockResolvedValue({ text: "Oi.", toolCalls: [], usage: usoDe(10) } as never);
    await run("me manda o PDF do negócio 1");
    const system = llm.mock.calls[0][0].system as string;
    expect(system).toMatch(/Envio de documento:/);
    expect(system).toMatch(/acrescenta ao fim da sua resposta o arquivo ou o link/);
    expect(system).toMatch(/só envia um arquivo que já existe/);
    expect(system).toMatch(/gerar, alterar, aprovar, assinar ou enviar a outra pessoa, não envie nada e diga que isso você não faz/);
    expect(system).toMatch(/nunca escreva nem copie link/);
    // Um arquivo específico da pasta: lista e depois envio (tipo anexo + o código da linha em documento_ref), sem prometer envio.
    expect(system).toMatch(/listar_documentos e, na volta seguinte, enviar_documento com tipo anexo e, em documento_ref, o código \[envio: arq-xxxx\] da linha desse arquivo/);
    // Fix round 1: "Nunca passe número nem posição da lista" virou a regra única do código (só pelo NOME citado).
    expect(system).toContain(REGRA_DO_CODIGO_DE_ENVIO);
    expect(system).toMatch(/Só diga que enviou se o resultado de enviar_documento disser "Enviado pelo sistema"/);
    expect(system).toMatch(/Nunca diga que vai enviar sem chamar enviar_documento/);
  });

  it("capability desligada: o prompt NÃO traz a regra", async () => {
    profile.mockResolvedValue({ enabled: true, model: "x", maxPolicy: { byRole: { admin: ["deal.list"] } } } as never);
    llm.mockResolvedValue({ text: "Oi.", toolCalls: [], usage: usoDe(10) } as never);
    await run("me manda o PDF do negócio 1");
    const system = llm.mock.calls[0][0].system as string;
    expect(system).not.toMatch(/Envio de documento:/);
    expect(system).not.toMatch(/enviar_documento/);
  });
});

describe("capability DESLIGADA: o grafo não muda nada (T4a)", () => {
  const PEDIDO = "me manda o PDF do contrato do negócio 1";
  const nomesDasTools = (i: number) => ((llm.mock.calls[i][0].tools ?? []) as { name: string }[]).map((t) => t.name);

  async function systemEOferta(politica: string[]) {
    llm.mockReset();
    llm.mockResolvedValue({ text: "Oi.", toolCalls: [], usage: usoDe(10) } as never);
    profile.mockResolvedValue({ enabled: true, model: "x", maxPolicy: { byRole: { admin: politica } } } as never);
    await run(PEDIDO);
    return { system: llm.mock.calls[0][0].system as string, tools: nomesDasTools(0) };
  }

  it("o prompt é byte a byte o de antes: ligado = desligado + o bloco da regra, e nada mais", async () => {
    const off = await systemEOferta(["deal.list"]);
    const on = await systemEOferta(["deal.list", "document.send"]);
    const ini = on.system.indexOf("\n\nEnvio de documento:");
    const fim = on.system.indexOf("\n\nVocê atende a ");
    expect(ini).toBeGreaterThan(0);
    expect(fim).toBeGreaterThan(ini);
    expect(on.system.slice(0, ini) + on.system.slice(fim)).toBe(off.system);
    expect(off.system).not.toMatch(/document\.send|enviar_documento|Envio de documento|link assinado/i);
  });

  it("a ferramenta não é oferecida ao modelo, nem com um pedido de envio na frase", async () => {
    const off = await systemEOferta(["deal.list"]);
    expect(off.tools).not.toContain("enviar_documento");
    const on = await systemEOferta(["deal.list", "document.send"]);
    expect(on.tools).toContain("enviar_documento");
    // O resto da oferta é o mesmo: ligar a capability só ACRESCENTA a ferramenta.
    expect(on.tools.filter((n) => n !== "enviar_documento")).toEqual(off.tools);
  });

  it("modelo que chama enviar_documento mesmo assim: recusado, o servidor não é consultado e nada é anexado", async () => {
    profile.mockResolvedValue({ enabled: true, model: "x", maxPolicy: { byRole: { admin: ["deal.list"] } } } as never);
    escopo.mockResolvedValue({ items: [itemReal()], truncated: false } as never);
    modeloPedeEnvio();
    const r = await run(PEDIDO);
    expect(escopo.mock.calls.some(([p]) => (p as { verb: string }).verb === "document.send")).toBe(false);
    expect(JSON.stringify(r.reply ?? "")).not.toContain(TOKEN_REAL);
    expect(r.anexos ?? []).toEqual([]);
    expect(r.textosDeEnvio ?? []).toEqual([]);
  });
});

describe("o link assinado nunca vai ao modelo, e o texto do sistema sai depois do dele (qualquer número de leituras)", () => {
  /** deal.list devolve o negócio; document.send devolve o contrato com o link assinado. */
  function servidor() {
    escopo.mockImplementation((async (p: { verb: string }) =>
      p.verb === "document.send"
        ? { items: [itemReal()], truncated: false }
        : { items: [{ id: "negocio-id-1", etapa: "Documentação", nome: "Venda da Rua A" }], truncated: false }) as never);
  }

  it("listar_negocios e depois enviar_documento no MESMO turno: só o texto do sistema com o link inteiro (Round 7 fix), e nenhuma chamada ao modelo o vê", async () => {
    servidor();
    llm.mockResolvedValueOnce({ text: "", toolCalls: [{ name: "listar_negocios", args: {} }], usage: usoDe(100) } as never);
    llm.mockResolvedValueOnce({ text: "", toolCalls: [{ name: "enviar_documento", args: { numero: 1, tipo: "contrato" } }], usage: usoDe(100) } as never);
    llm.mockResolvedValue({ text: "Pronto, é o contrato da Rua A.", toolCalls: [], usage: usoDe(50) } as never);

    const r = await run("me manda o contrato do meu negócio", false);

    expect(escopo.mock.calls.map((c) => c[0].verb)).toEqual(["deal.list", "document.send"]);
    expect(llm).toHaveBeenCalledTimes(3);
    // Round 7 fix: o texto livre do modelo não sai num turno de documento; o do sistema, com o link byte a byte, sai inteiro.
    const reply = r.reply as string;
    expect(reply).not.toContain("Pronto, é o contrato da Rua A.");
    expect(reply.startsWith("Aqui está")).toBe(true);
    expect(reply).toContain(LINK_REAL);
    expect(r.reply).toMatch(/vale por 10 minutos/);
    // Nem o link, nem o token, nem o caminho do download entram no prompt (nenhuma volta) nem no resultado.
    expect(tudoQueFoiAoModelo()).not.toContain(TOKEN_REAL);
    expect(tudoQueFoiAoModelo()).not.toMatch(/max-documento/);
    // O histórico guarda o marcador, não o link.
    const historico = (r.messages as { content: string }[]).map((m) => m.content).join("\n");
    expect(historico).not.toContain(TOKEN_REAL);
    expect(historico).toContain("[link enviado]");
  });

  it("dois enviar_documento IGUAIS no mesmo turno: UMA chamada ao CM (fix round 1, C1), o texto chega inteiro, sem chamar o modelo", async () => {
    servidor();
    llm.mockResolvedValueOnce({
      text: "",
      toolCalls: [{ name: "enviar_documento", args: { numero: 1, tipo: "contrato" } }, { name: "enviar_documento", args: { numero: 1, tipo: "contrato" } }],
      usage: usoDe(100),
    } as never);
    llm.mockResolvedValue({ text: "Mandei: https://x.invalid/inventado", toolCalls: [], usage: usoDe(50) } as never);

    const r = await run("me manda o contrato do negócio 1 duas vezes");

    expect(escopo).toHaveBeenCalledTimes(1);
    expect(llm).toHaveBeenCalledTimes(1);
    expect((r.reply as string).split(LINK_REAL)).toHaveLength(2);
    expect(tudoQueFoiAoModelo()).not.toContain(TOKEN_REAL);
  });

  // Fix round 2 (minor a): um envio por turno para TODOS os tipos. "Contrato + certidões" na mesma volta não envia
  // nenhum dos dois (pergunta qual primeiro); o caso "um falha ao lado de um que deu certo" deixou de existir na volta.
  it("contrato + certidões na mesma volta: nada chega ao CM, o modelo pergunta e nenhum link sai", async () => {
    escopo.mockImplementation((async (p: { args?: { tipo?: string } }) =>
      p.args?.tipo === "contrato" ? { items: [itemReal()], truncated: false } : null) as never);
    llm.mockResolvedValueOnce({
      text: "",
      toolCalls: [{ name: "enviar_documento", args: { numero: 1, tipo: "contrato" } }, { name: "enviar_documento", args: { numero: 1, tipo: "certidoes_zip" } }],
      usage: usoDe(100),
    } as never);
    llm.mockResolvedValue({ text: "O ZIP das certidões não consegui agora.", toolCalls: [], usage: usoDe(50) } as never);

    const r = await run("me manda o contrato e as certidões do negócio 1");

    expect(escopo).not.toHaveBeenCalled();
    expect(llm).toHaveBeenCalledTimes(2);
    expect(r.reply).not.toContain(LINK_REAL);
    expect(tudoQueFoiAoModelo()).not.toContain(TOKEN_REAL);
  });

  it("o modelo FALHA depois de um envio que deu certo: a resposta é o texto do envio, não o 'tive um problema'", async () => {
    servidor();
    llm.mockResolvedValueOnce({ text: "", toolCalls: [{ name: "listar_negocios", args: {} }], usage: usoDe(100) } as never);
    llm.mockResolvedValueOnce({ text: "", toolCalls: [{ name: "enviar_documento", args: { numero: 1, tipo: "contrato" } }], usage: usoDe(100) } as never);
    llm.mockRejectedValueOnce(new Error("modelo fora do ar"));
    vi.spyOn(console, "error").mockImplementation(() => {});

    const r = await run("me manda o contrato do meu negócio", false);

    expect(r.reply).toContain(LINK_REAL);
    expect(r.reply).toMatch(/vale por 10 minutos/);
    expect(r.reply).not.toMatch(/Tive um problema/);
    // O histórico guarda o marcador, não o link.
    const historico = (r.messages as { content: string }[]).map((m) => m.content).join("\n");
    expect(historico).not.toContain(TOKEN_REAL);
    expect(historico).toContain("[link enviado]");
  });

  it("o modelo falha SEM nenhum envio: segue a frase de sempre", async () => {
    llm.mockRejectedValueOnce(new Error("modelo fora do ar"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const r = await run("oi");
    expect(r.reply).toMatch(/Tive um problema pra responder agora/);
  });

  it("texto longo do modelo num turno de envio: some inteiro (sem 'Quer ver o resto?' nem resto guardado); o do sistema nunca é cortado (Round 7 fix)", async () => {
    servidor();
    llm.mockResolvedValueOnce({ text: "", toolCalls: [{ name: "listar_negocios", args: {} }], usage: usoDe(100) } as never);
    llm.mockResolvedValueOnce({ text: "", toolCalls: [{ name: "enviar_documento", args: { numero: 1, tipo: "contrato" } }], usage: usoDe(100) } as never);
    llm.mockResolvedValue({ text: "Linha de conversa. ".repeat(60), toolCalls: [], usage: usoDe(50) } as never);

    const r = await run("me manda o contrato do meu negócio", false);

    expect(r.reply).not.toContain("Quer ver o resto?");
    expect(r.reply).not.toContain("Linha de conversa.");
    expect(r.restoDaResposta).toBeNull();
    expect((r.reply as string).endsWith(`O link vale por 10 minutos.`)).toBe(true);
    expect(r.reply).toContain(LINK_REAL);
  });
});

describe("\"manda o contrato\": exceção estreita à recusa de contrato, só com document.send na política", () => {
  const RECUSA_DE_CONTRATO = /Contrato eu não gero, não edito nem envio para assinatura/;

  it("com document.send: 'me manda o contrato do negócio 1' chega ao verbo e devolve o arquivo (sem recusa)", async () => {
    escopo.mockResolvedValue({ items: [itemReal()], truncated: false } as never);
    modeloPedeEnvio();

    const r = await run("me manda o contrato do negócio 1");

    expect(r.reply).not.toMatch(RECUSA_DE_CONTRATO);
    expect(escopo.mock.calls[0][0]).toMatchObject({ verb: "document.send", args: { negocio_id: "negocio-id-1", tipo: "contrato" } });
    expect(r.reply).toContain(LINK_REAL);
  });

  it.each([
    "manda o contrato do negócio 1",
    "envia o contrato do negócio 1",
    "me envia o PDF do contrato do negócio 1",
    "manda pra mim o contrato do negócio 1",
    "manda o contrato assinado do negócio 1",
    "me manda o contrato aprovado do negócio 1",
    "me envia o PDF do contrato",
    "baixa o contrato do negócio 2",
  ])("com document.send: %s também chega ao modelo, sem recusa", async (frase) => {
    llm.mockResolvedValue({ text: "Certo.", toolCalls: [], usage: usoDe(10) } as never);
    const r = await run(frase);
    expect(r.reply).not.toMatch(RECUSA_DE_CONTRATO);
    expect(llm).toHaveBeenCalled();
  });

  it.each([
    "gera o contrato do negócio 1",
    "edita o contrato do negócio 1",
    "manda o contrato do negócio 1 para assinar",
    "manda o contrato pra assinatura",
    "envia o contrato pro cliente",
    "envia o contrato para o comprador do negócio 1",
    "manda o contrato do negócio 1 para o joao@exemplo.com",
    "manda o contrato do negócio 1 por whatsapp",
    "gera o contrato e manda o contrato do negócio 1",
    // Verbo de gerar/editar/aprovar ANTES de uma conjunção (nada sobra ao lado de "contrato" depois de tirar o envio).
    "gera e manda o contrato do negócio 1",
    "edita e envia o contrato do negócio 1",
    "altera o prazo e manda o contrato do negócio 1",
    "gera, edita e manda o contrato",
    "manda o contrato do negócio 1 e aprova",
    "me manda o contrato, depois gera outro",
    "emite e manda o contrato do negócio 1",
    "manda o contrato do negócio 1 e cancela",
    "atualiza e envia o contrato do negócio 1",
    "preenche o campo e me manda o contrato do negócio 1",
    // Radicais de editar/gerar que faltavam, particípios de "gerado/criado/feito" e acento ("faça").
    "manda o contrato e modifica o prazo",
    "envia o contrato e inclui uma cláusula",
    "prepara e manda o contrato",
    "refaz e manda o contrato do negócio 1",
    "me manda o contrato gerado",
    "manda o contrato criado pro cliente",
    "faça o contrato e me mande",
    "manda o contrato e adiciona o fiador",
    "me manda o contrato feito",
    "escreve a cláusula e me manda o contrato",
    "remove a cláusula e me envia o contrato",
    "substitui o fiador e me manda o contrato",
  ])("com document.send: %s segue recusado, com o texto de sempre (o modelo nem é chamado)", async (frase) => {
    const r = await run(frase);
    expect(r.reply).toMatch(RECUSA_DE_CONTRATO);
    expect(llm).not.toHaveBeenCalled();
    expect(escopo).not.toHaveBeenCalled();
  });

  it.each([
    "me manda o contrato do negócio 1",
    "manda o contrato do negócio 1",
    "envia o contrato do negócio 1",
  ])("capacidade DESLIGADA: %s é recusado como antes (texto fixo, sem modelo nem servidor)", async (frase) => {
    profile.mockResolvedValue({ enabled: true, model: "x", maxPolicy: { byRole: { admin: ["deal.list"] } } } as never);
    const r = await run(frase);
    expect(r.reply).toMatch(RECUSA_DE_CONTRATO);
    expect(llm).not.toHaveBeenCalled();
    expect(escopo).not.toHaveBeenCalled();
  });

  it("com document.send mas SEM a flag de consultas (nasce desligada): continua recusado", async () => {
    vi.stubEnv("MAX_EXTENDED_QUERIES", "false");
    const r = await run("me manda o contrato do negócio 1");
    expect(r.reply).toMatch(RECUSA_DE_CONTRATO);
    expect(llm).not.toHaveBeenCalled();
  });
});
