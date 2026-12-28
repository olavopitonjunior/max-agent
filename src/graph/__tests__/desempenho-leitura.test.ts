import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { VETOR_DESEMPENHO_GET_USER } from "./desempenho-vectors";

/**
 * Fatia 6c, entrega 2, Tarefa 9: a tool de leitura `meu_desempenho` (`desempenho.get`, par do
 * contractmaker `docs/max.md` §12.6).
 *
 * Negado antes do permitido (regra 3): sem a capability a tool nem é oferecida e a chamada é barrada antes do
 * servidor; o corretor comissionado nunca a recebe. O texto é montado por CÓDIGO a partir de `items[0]`
 * (sem chamada de modelo, sem "imobpro" nem "Max"); o que a projeção do servidor não manda, o texto não escreve.
 */

vi.mock("@/lib/scope", async (orig) => ({
  ...(await orig<typeof import("@/lib/scope")>()),
  consultarEscopo: vi.fn(),
}));
vi.mock("@/lib/orgs", () => ({ orgById: vi.fn() }));
vi.mock("@/lib/cm", async (orig) => ({
  ...(await orig<typeof import("@/lib/cm")>()),
  fetchProfile: vi.fn(),
  searchKnowledge: vi.fn().mockResolvedValue([]),
  reportUsage: vi.fn().mockResolvedValue(undefined),
  chaveDePolitica: vi.fn().mockResolvedValue("admin"),
}));
vi.mock("@/lib/llm", () => ({ complete: vi.fn(), DEFAULT_MODEL: "openai/gpt-5.4-nano" }));

const { despacharLeituras, autorizarChamada, lerArgsDeDesempenho } = await import("../despachante");
const { ferramentasDoTurno, REGISTRO_DE_TOOLS } = await import("../tools");
const { lerDesempenho, renderDesempenho, SEM_DESEMPENHO, FECHO_DO_DESEMPENHO, buscarDesempenho } = await import("../desempenho");
const { SECOES_DO_DESEMPENHO, CAMPOS_PROIBIDOS_POR_VERBO } = await import("../scope-contract");
const consultar = await import("@/lib/scope");
const { orgById } = await import("@/lib/orgs");
const escopo = vi.mocked(consultar.consultarEscopo);

const usuario = { orgId: "org1", orgName: "RE/MAX Trio", kind: "user" as const, userId: "u1", userName: "Marcia" };
const corretor = { orgId: "org1", orgName: "RE/MAX Trio", kind: "broker" as const, splitRecipientId: "sr1", label: "Rui" };

const base = { fromPhone: "+5511999990000", identity: usuario, turno: "t1", agora: 2_000, referencias: null };
const pedido = { ...base, oferecidas: ["meu_desempenho"], policy: ["desempenho.get"] as never };

const vetor = JSON.parse(VETOR_DESEMPENHO_GET_USER) as { items: Array<Record<string, unknown>> };
const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const item = (): Record<string, unknown> => clone(vetor.items[0]);

function resumoDe(r: Awaited<ReturnType<typeof despacharLeituras>>): string {
  const it = r.resultados[0].items?.[0] as { resumo?: string } | undefined;
  return it?.resumo ?? "";
}

beforeEach(() => vi.clearAllMocks());
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function ligar(): void {
  vi.stubEnv("MAX_ROLLOUT_ORGS", JSON.stringify({ org1: ["queries"] }));
  vi.stubEnv("MAX_EXTENDED_QUERIES", "true");
}

describe("meu_desempenho: a oferta (negado primeiro)", () => {
  const TEXTO = "como estou nas minhas metas do mês?";
  const oferta = (identity: typeof usuario | typeof corretor, policy: string[], texto = TEXTO): string[] =>
    ferramentasDoTurno({ policy: policy as never, texto, identity }).entradas.map((e) => e.nome);

  it("NEGADO: sem a capability desempenho.get a tool não é oferecida", () => {
    ligar();
    expect(oferta(usuario, [])).not.toContain("meu_desempenho");
    expect(oferta(usuario, ["metrics.get", "deal.list"])).not.toContain("meu_desempenho");
  });

  it("NEGADO: o corretor comissionado não recebe a tool, mesmo com a capability na política", () => {
    ligar();
    expect(oferta(corretor, ["desempenho.get"])).not.toContain("meu_desempenho");
  });

  it("NEGADO: sem MAX_EXTENDED_QUERIES + rollout da org (nasce desligada) não há oferta", () => {
    expect(oferta(usuario, ["desempenho.get"])).not.toContain("meu_desempenho");
    vi.stubEnv("MAX_EXTENDED_QUERIES", "true");
    expect(oferta(usuario, ["desempenho.get"])).not.toContain("meu_desempenho");
  });

  it("NEGADO: frase que não fala de desempenho não a oferece", () => {
    ligar();
    expect(oferta(usuario, ["desempenho.get"], "quais são meus negócios?")).not.toContain("meu_desempenho");
    expect(oferta(usuario, ["desempenho.get"], "liste os imóveis")).not.toContain("meu_desempenho");
  });

  it("permitido: usuário + capability + flag + frase de desempenho", () => {
    ligar();
    for (const frase of [TEXTO, "qual minha posição no ranking?", "tenho check-in pendente?", "o que combinei no 1:1?", "como está meu desempenho?"]) {
      expect(oferta(usuario, ["desempenho.get"], frase), frase).toContain("meu_desempenho");
    }
  });

  it("a tool é de LEITURA do verbo desempenho.get, só de usuário, e não numera nada (o 'n' das listas segue valendo)", () => {
    const e = REGISTRO_DE_TOOLS.find((x) => x.nome === "meu_desempenho");
    expect(e).toMatchObject({ tipo: "leitura", capability: "desempenho.get", verb: "desempenho.get", risco: "nenhum", confirmacao: false, soUsuario: true });
    expect((e as { refs?: unknown }).refs).toBeUndefined();
  });

  it("o modelo só vê secao (enum do contrato), mes e indicador: nada de id, cursor, mais, estado nem numero", () => {
    const e = REGISTRO_DE_TOOLS.find((x) => x.nome === "meu_desempenho");
    const parametros = e!.def.parameters as { properties: Record<string, { enum?: string[] }>; required: string[]; additionalProperties: boolean };
    expect(Object.keys(parametros.properties)).toEqual(["secao", "mes", "indicador"]);
    expect(parametros.properties.secao.enum).toEqual([...SECOES_DO_DESEMPENHO]);
    expect(parametros.required).toEqual([]);
    expect(parametros.additionalProperties).toBe(false);
  });

  it("a descrição não promete escrita nem diz o nome do produto", () => {
    const d = REGISTRO_DE_TOOLS.find((x) => x.nome === "meu_desempenho")!.def.description;
    expect(d).toMatch(/s[oó] leitura|somente leitura/i);
    expect(d).not.toMatch(/imobpro|\bmax\b/i);
  });
});

describe("meu_desempenho: o despachante (negado primeiro)", () => {
  it("NEGADO: sem a capability a chamada não chega ao servidor", async () => {
    const r = await despacharLeituras({ ...pedido, policy: ["metrics.get"] as never, chamadas: [{ name: "meu_desempenho", args: {} }] });
    expect(escopo).not.toHaveBeenCalled();
    expect(r.resultados[0].items).toBeNull();
    expect(r.trilha[0].outcome).toBe("capability_negada");
  });

  it("NEGADO: tool não oferecida no turno", async () => {
    const r = await despacharLeituras({ ...pedido, oferecidas: [], chamadas: [{ name: "meu_desempenho", args: {} }] });
    expect(escopo).not.toHaveBeenCalled();
    expect(r.trilha[0].outcome).toBe("nao_oferecida");
  });

  it("NEGADO: corretor comissionado nem chega ao servidor", async () => {
    const r = await despacharLeituras({ ...pedido, identity: corretor, chamadas: [{ name: "meu_desempenho", args: {} }] });
    expect(escopo).not.toHaveBeenCalled();
    expect(r.trilha[0].outcome).toBe("identidade_nao_le");
    expect(autorizarChamada({ chamada: { name: "meu_desempenho", args: {} }, oferecidas: ["meu_desempenho"], policy: ["desempenho.get"] as never, identity: usuario })).toMatchObject({ ok: true });
  });

  it("os três args chegam ao consultarEscopo", async () => {
    escopo.mockResolvedValue({ items: [], truncated: false });
    await despacharLeituras({ ...pedido, chamadas: [{ name: "meu_desempenho", args: { secao: "ranking", mes: "2026-12", indicador: "Ligações concluídas" } }] });
    expect(escopo).toHaveBeenCalledTimes(1);
    expect(escopo.mock.calls[0][0]).toMatchObject({
      verb: "desempenho.get",
      subject: { kind: "user", userId: "u1" },
      args: { secao: "ranking", mes: "2026-12", indicador: "Ligações concluídas" },
    });
  });

  it("o que o modelo preenche fora do contrato some antes do servidor (secao/mes inválidos, cursor, filtro, ids, numero, mais)", async () => {
    escopo.mockResolvedValue({ items: [], truncated: false });
    await despacharLeituras({
      ...pedido,
      chamadas: [{ name: "meu_desempenho", args: { secao: "tudo", mes: "2026-13", indicador: "  ", cursor: "x", filtro: "minhas", numero: 1, mais: true, estado: "abertas", corretorId: "u2" } }],
    });
    expect(escopo.mock.calls[0][0].args).toEqual({});
  });

  it("sem args, a consulta sai sem args (o servidor assume metas, check-in e combinados do mês corrente)", async () => {
    escopo.mockResolvedValue({ items: [], truncated: false });
    await despacharLeituras({ ...pedido, chamadas: [{ name: "meu_desempenho", args: {} }] });
    expect(escopo.mock.calls[0][0].args).toEqual({});
  });

  it("lerArgsDeDesempenho: só secao, mes e indicador, cada um dentro do contrato", () => {
    expect(lerArgsDeDesempenho({ secao: "metas", mes: "2026-01", indicador: " Visitas ", x: 1 })).toEqual({ secao: "metas", mes: "2026-01", indicador: "Visitas" });
    expect(lerArgsDeDesempenho({ secao: "ranking" })).toEqual({ secao: "ranking" });
    expect(lerArgsDeDesempenho({ secao: 7, mes: "janeiro", indicador: 3 })).toEqual({});
    expect(lerArgsDeDesempenho({ indicador: "y".repeat(200) })).toEqual({ indicador: "y".repeat(80) });
    expect(lerArgsDeDesempenho(undefined)).toEqual({});
  });

  it("items: [] vira a frase de vazio (negado, módulo desligado e sem permissão chegam iguais e não se distinguem)", async () => {
    escopo.mockResolvedValue({ items: [], truncated: false });
    const r = await despacharLeituras({ ...pedido, chamadas: [{ name: "meu_desempenho", args: {} }] });
    expect(resumoDe(r)).toBe(SEM_DESEMPENHO);
    expect(SEM_DESEMPENHO).toBe("Não encontrei metas nem check-in para você.");
    expect(r.trilha[0].outcome).toBe("ok");
  });

  it("falha do servidor (null) é falha na consulta, nunca 'sem metas'", async () => {
    escopo.mockResolvedValue(null);
    const r = await despacharLeituras({ ...pedido, chamadas: [{ name: "meu_desempenho", args: {} }] });
    expect(r.resultados[0].items).toBeNull();
    expect(r.trilha[0].outcome).toBe("falha_na_consulta");
  });

  it("o vetor do CM vira UM resumo (dado de terceiros) e o modelo não recebe o JSON do servidor", async () => {
    escopo.mockResolvedValue({ items: clone(vetor.items), truncated: false });
    const r = await despacharLeituras({ ...pedido, chamadas: [{ name: "meu_desempenho", args: { secao: "ranking" } }] });
    expect(r.resultados[0].items).toHaveLength(1);
    expect(r.resultados[0].items?.[0]).toMatchObject({ _untrusted: true });
    const texto = JSON.stringify(r.resultados[0].items);
    for (const sobra of ["kd-1", "act-1", "user-2", "chave", "ref", "podeLembrar", "podeConcluir"]) expect(texto, sobra).not.toContain(sobra);
    expect(r.trilha[0].outcome).toBe("ok");
  });

  it("campo proibido do servidor (anotacaoReservada, em qualquer nível) derruba a resposta: falha na consulta, nada repassado", async () => {
    const ruim = item();
    (ruim.combinados as Array<Record<string, unknown>>)[0].anotacaoReservada = "avaliar a Ana com cuidado";
    escopo.mockResolvedValue({ items: [ruim], truncated: false });
    const erro = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const r = await despacharLeituras({ ...pedido, chamadas: [{ name: "meu_desempenho", args: {} }] });
    expect(r.resultados[0].items).toBeNull();
    expect(r.trilha[0].outcome).toBe("falha_na_consulta");
    expect(JSON.stringify(erro.mock.calls)).not.toContain("avaliar a Ana");
    erro.mockRestore();
  });

  it("ranking com `linhas` (lista de colegas) derruba a resposta", async () => {
    const ruim = item();
    (ruim.ranking as Record<string, unknown>).linhas = [{ nome: "Beto", valor: 99 }];
    escopo.mockResolvedValue({ items: [ruim], truncated: false });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const r = await despacharLeituras({ ...pedido, chamadas: [{ name: "meu_desempenho", args: {} }] });
    expect(r.trilha[0].outcome).toBe("falha_na_consulta");
  });

  it("item fora do contrato (tipo errado) é falha na consulta", async () => {
    const ruim = item();
    (ruim.metas as Record<string, unknown>).linhas = "muitas";
    escopo.mockResolvedValue({ items: [ruim], truncated: false });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const r = await despacharLeituras({ ...pedido, chamadas: [{ name: "meu_desempenho", args: {} }] });
    expect(r.trilha[0].outcome).toBe("falha_na_consulta");
  });
});

describe("meu_desempenho: pergunta de ranking traz também check-in e combinados (conversa real em produção)", () => {
  const RANKING = { mes: "2026-12", indicador: "Ligações concluídas", posicao: 2, de: 6, meuValor: 25, estimado: false };
  const LINHA_DO_RANKING = "Ranking de Ligações concluídas em dezembro de 2026: você está em 2º de 6, com 25.";
  const SEM_CHECKIN = { estado: "sem_checkin", aberto: false, periodoInicio: null, periodoFim: null, fechaEm: null, perguntas: [] };

  /** O servidor só calcula o que foi pedido: `secao:"ranking"` traz só o ranking; sem `secao`, metas, check-in e combinados. */
  function servidor(padrao: "ok" | "falha" | "vazio"): void {
    escopo.mockImplementation(async (p) => {
      if (p.args?.secao === "ranking") return { items: [{ ranking: RANKING }], truncated: false };
      if (padrao === "falha") return null;
      if (padrao === "vazio") return { items: [], truncated: false };
      return { items: [{ metas: item().metas, checkin: SEM_CHECKIN, combinados: [] }], truncated: false };
    });
  }

  it("secao ranking: o resumo traz a linha do ranking E check-in e combinados, na ordem do contrato", async () => {
    servidor("ok");
    const r = await despacharLeituras({ ...pedido, chamadas: [{ name: "meu_desempenho", args: { secao: "ranking" } }] });
    const t = resumoDe(r);
    expect(t).toContain(LINHA_DO_RANKING);
    expect(t).toContain("Check-in: não há check-in aberto para você nesta semana.");
    expect(t).toContain("Combinados do 1:1: você não tem nenhum combinado em aberto.");
    expect(t).toContain("Metas de dezembro de 2026:");
    expect(t.indexOf("Metas de")).toBeLessThan(t.indexOf("Check-in: não há"));
    expect(t.indexOf("Check-in: não há")).toBeLessThan(t.indexOf("Combinados do 1:1: você não tem"));
    expect(t.indexOf("Combinados do 1:1: você não tem")).toBeLessThan(t.indexOf("Ranking de"));
    expect(t.endsWith(FECHO_DO_DESEMPENHO)).toBe(true);
    expect(r.resultados[0].items?.[0]).toMatchObject({ _untrusted: true });
    expect(r.trilha[0].outcome).toBe("ok");
    expect(escopo).toHaveBeenCalledTimes(2);
  });

  it("a segunda leitura sai pelo mesmo caminho (usuário), sem secao nem indicador, só com o mês", async () => {
    servidor("ok");
    await despacharLeituras({ ...pedido, chamadas: [{ name: "meu_desempenho", args: { secao: "ranking", mes: "2026-11", indicador: "visitas" } }] });
    expect(escopo.mock.calls[0][0].args).toEqual({ secao: "ranking", mes: "2026-11", indicador: "visitas" });
    expect(escopo.mock.calls[1][0]).toMatchObject({ verb: "desempenho.get", subject: { kind: "user", userId: "u1" }, args: { mes: "2026-11" } });
  });

  it("a leitura padrão falha: o resumo é só o ranking, como antes", async () => {
    servidor("falha");
    const r = await despacharLeituras({ ...pedido, chamadas: [{ name: "meu_desempenho", args: { secao: "ranking" } }] });
    expect(resumoDe(r)).toBe(LINHA_DO_RANKING);
    expect(r.trilha[0].outcome).toBe("ok");
  });

  it("a leitura padrão vem vazia ou fora do contrato: o resumo é só o ranking", async () => {
    servidor("vazio");
    const aviso = vi.spyOn(console, "warn").mockImplementation(() => {});
    const vazio = await despacharLeituras({ ...pedido, chamadas: [{ name: "meu_desempenho", args: { secao: "ranking" } }] });
    expect(resumoDe(vazio)).toBe(LINHA_DO_RANKING);
    expect(resumoDe(vazio)).not.toContain(FECHO_DO_DESEMPENHO);
    expect(aviso).toHaveBeenCalledTimes(1);
    expect(aviso).toHaveBeenCalledWith("[despachante] desempenho.get (leitura padrão do ranking) veio vazia na org org1");
    aviso.mockRestore();

    escopo.mockImplementation(async (p) =>
      p.args?.secao === "ranking" ? { items: [{ ranking: RANKING }], truncated: false } : { items: [{ checkin: { estado: "inventado" } }], truncated: false }
    );
    const ruim = await despacharLeituras({ ...pedido, chamadas: [{ name: "meu_desempenho", args: { secao: "ranking" } }] });
    expect(resumoDe(ruim)).toBe(LINHA_DO_RANKING);
  });

  it("o ranking falha ou vem fora do contrato: comportamento de sempre, sem segunda leitura", async () => {
    escopo.mockResolvedValue(null);
    const falha = await despacharLeituras({ ...pedido, chamadas: [{ name: "meu_desempenho", args: { secao: "ranking" } }] });
    expect(falha.resultados[0].items).toBeNull();
    expect(falha.trilha[0].outcome).toBe("falha_na_consulta");
    expect(escopo).toHaveBeenCalledTimes(1);
  });

  it("as outras seções continuam com UMA chamada só", async () => {
    escopo.mockResolvedValue({ items: [{ checkin: SEM_CHECKIN }], truncated: false });
    for (const secao of ["metas", "checkin", "combinados", "time"]) {
      escopo.mockClear();
      await despacharLeituras({ ...pedido, chamadas: [{ name: "meu_desempenho", args: { secao } }] });
      expect(escopo, secao).toHaveBeenCalledTimes(1);
    }
    escopo.mockClear();
    await despacharLeituras({ ...pedido, chamadas: [{ name: "meu_desempenho", args: {} }] });
    expect(escopo).toHaveBeenCalledTimes(1);
  });

  it("NEGADO: sem a capability nenhuma das duas leituras chega ao servidor", async () => {
    servidor("ok");
    const r = await despacharLeituras({ ...pedido, policy: ["metrics.get"] as never, chamadas: [{ name: "meu_desempenho", args: { secao: "ranking" } }] });
    expect(escopo).not.toHaveBeenCalled();
    expect(r.trilha[0].outcome).not.toBe("ok");
  });

  it("o resumo com ranking segue sem nome nem valor de colega, nem o que a segunda leitura trouxer a mais (time, ranking)", async () => {
    escopo.mockImplementation(async (p) => ({ items: p.args?.secao === "ranking" ? [{ ranking: RANKING }] : clone(vetor.items), truncated: false }));
    const r = await despacharLeituras({ ...pedido, chamadas: [{ name: "meu_desempenho", args: { secao: "ranking" } }] });
    const t = resumoDe(r);
    expect(t).toContain("Ranking de Ligações concluídas em dezembro de 2026: você está em 2º de 6, com 25.");
    expect(t).not.toMatch(/Ana Souza|Seu time|user-2|kd-1|act-1/);
    expect(t.match(/Ranking de/g)).toHaveLength(1);
  });

  it("segunda leitura que traz `linhas` de colegas ou anotação reservada é descartada: só o ranking sai", async () => {
    escopo.mockImplementation(async (p) =>
      p.args?.secao === "ranking"
        ? { items: [{ ranking: RANKING }], truncated: false }
        : { items: [{ ranking: { ...RANKING, linhas: [{ nome: "Colega X", valor: 99 }] } }], truncated: false }
    );
    const r = await despacharLeituras({ ...pedido, chamadas: [{ name: "meu_desempenho", args: { secao: "ranking" } }] });
    expect(resumoDe(r)).toBe(LINHA_DO_RANKING);
    expect(resumoDe(r)).not.toContain("Colega X");
  });

  it("a descrição orienta: 'sem check-in' e 'sem combinados' são respostas completas (nunca pedir mês) e pergunta mista não leva secao", () => {
    const e = REGISTRO_DE_TOOLS.find((x) => x.nome === "meu_desempenho")!;
    const d = e.def.description;
    expect(d).toContain("Check-in: não há check-in aberto para você nesta semana");
    expect(d).toContain("Combinados do 1:1: você não tem nenhum combinado em aberto");
    expect(d).toMatch(/nunca pergunte (o )?m[eê]s/i);
    expect(d).toContain("Estes são todos os dados de Desempenho desta pessoa agora");
    expect(d).toContain("Se a pergunta inclui ranking ou posição, use secao ranking: ela já traz metas, check-in e combinados.");
    expect(d).toContain("Outra mistura de assuntos: não passe secao.");
    expect(d).not.toMatch(/ranking e check-in\): não passe secao/);
    expect(d).not.toMatch(/imobpro|\bmax\b/i);
    const secao = (e.def.parameters as { properties: Record<string, { description: string }> }).properties.secao.description;
    expect(secao).toContain("Se a pergunta inclui ranking ou posição, use ranking: ela já traz metas, check-in e combinados.");
    expect(secao).toContain("Outra mistura de assuntos: não passe secao.");
    expect(secao).not.toMatch(/mais de um assunto/i);
  });
});

describe("meu_desempenho: o texto montado por código", () => {
  const lido = (it: unknown = item()) => {
    const d = lerDesempenho(it);
    if (!d) throw new Error("o vetor tem de ser lido");
    return d;
  };

  it("o vetor do CM inteiro: metas, check-in, combinados, ranking e time, em PT-BR e sem marcação", () => {
    const t = renderDesempenho(lido());
    expect(t).toBe(
      [
        "Metas de dezembro de 2026:",
        "- Ligações concluídas: 25 de 40 (faltam 15)",
        "",
        "Check-in da semana (21/12 a 27/12): ainda não respondido, fecha em 28/12 às 12:00.",
        "- Ligações: Quantas ligações você fez? Sem resposta ainda.",
        "",
        "Combinados do 1:1:",
        "- Ligar para 5 leads até sexta (prazo 30/12, em aberto)",
        "",
        "Ranking de Ligações concluídas em dezembro de 2026: você está em 2º de 6, com 25.",
        "",
        "Seu time:",
        "- Ana Souza (check-in pendente)",
        "",
        FECHO_DO_DESEMPENHO,
      ].join("\n")
    );
    expect(t).not.toMatch(/\*\*|imobpro|\bmax\b/i);
  });

  it("só as seções que vieram: sem `time` no item, o texto não tem time nem 'seu time'", () => {
    const it = item();
    delete it.time;
    delete it.ranking;
    const t = renderDesempenho(lido(it));
    expect(t).not.toMatch(/time|ranking|Ana Souza/i);
    expect(t).toContain("Metas de dezembro de 2026:");
  });

  it("o ranking é só posição, total e o próprio número: 3º de 8 em vendas, sem nome nem linha de colega", () => {
    const it = { ranking: { mes: "2026-12", indicador: "vendas", posicao: 3, de: 8, meuValor: 4, estimado: false } };
    const t = renderDesempenho(lido(it));
    expect(t).toBe("Ranking de vendas em dezembro de 2026: você está em 3º de 8, com 4.");
  });

  it("ranking sem dados é ausência de dado, nunca posição inventada", () => {
    const t = renderDesempenho(lido({ ranking: { semDados: true } }));
    expect(t).toBe("Ainda não há ranking com dados para você.");
  });

  it("valor estimado e meta em reais são ditos como tais", () => {
    const t = renderDesempenho(
      lido({
        metas: { mes: "2026-11", linhas: [{ indicador: "Comissão", unidade: "reais", alvo: 50000, feito: 12345.5, falta: 37654.5, estimado: true }] },
        ranking: { mes: "2026-11", indicador: "Comissão", posicao: 1, de: 4, meuValor: 12345.5, estimado: true },
      })
    );
    expect(t).toContain("- Comissão: R$ 12.345,50 de R$ 50.000,00 (faltam R$ 37.654,50, valor estimado)");
    expect(t).toContain("você está em 1º de 4, com R$ 12.345,50 (valor estimado)");
  });

  it("meta batida não diz 'faltam 0'", () => {
    const t = renderDesempenho(lido({ metas: { mes: "2026-12", linhas: [{ indicador: "Visitas", unidade: "quantidade", alvo: 10, feito: 12, falta: 0, estimado: false }] } }));
    expect(t).toContain("- Visitas: 12 de 10 (meta batida)");
    expect(t).not.toMatch(/faltam 0/);
  });

  it("metas vazias: diz que não há metas no mês, nunca zero", () => {
    expect(renderDesempenho(lido({ metas: { mes: "2026-12", linhas: [] } }))).toBe(`Metas: você não tem metas definidas para dezembro de 2026.\n\n${FECHO_DO_DESEMPENHO}`);
  });

  it("indicador informado e 'sem resposta': valor null é 'sem resposta', nunca 0; 0 de verdade é 0", () => {
    const it = item();
    (it.checkin as { perguntas: unknown[] }).perguntas = [
      { chave: "kd-1", nome: "Ligações", pergunta: "Quantas ligações você fez?", valor: null },
      { chave: "kd-2", nome: "Visitas", pergunta: "Quantas visitas?", valor: 0 },
      { chave: "kd-3", nome: "Propostas", pergunta: "Quantas propostas?", valor: 3 },
    ];
    const t = renderDesempenho(lido(it));
    expect(t).toContain("- Ligações: Quantas ligações você fez? Sem resposta ainda.");
    expect(t).toContain("- Visitas: Quantas visitas? Resposta: 0.");
    expect(t).toContain("- Propostas: Quantas propostas? Resposta: 3.");
    // O indicador informado nunca é somado aos contados: o texto não faz conta nenhuma entre check-in e metas.
    expect(t).not.toMatch(/total|soma|somando/i);
  });

  it.each([
    ["respondido", true, "Check-in da semana (21/12 a 27/12): já respondido."],
    ["dispensado", false, "Check-in da semana (21/12 a 27/12): dispensado."],
    ["sem_resposta", false, "Check-in da semana (21/12 a 27/12): fechou sem resposta."],
    ["sem_checkin", false, "Check-in: não há check-in aberto para você nesta semana."],
    ["pendente", false, "Check-in da semana (21/12 a 27/12): ainda não respondido, mas a janela já fechou."],
  ])("check-in %s", (estado, aberto, frase) => {
    const t = renderDesempenho(
      lido({
        checkin:
          estado === "sem_checkin"
            ? { estado, aberto: false, periodoInicio: null, periodoFim: null, fechaEm: null, perguntas: [] }
            : { estado, aberto, periodoInicio: "2026-12-21", periodoFim: "2026-12-27", fechaEm: "2026-12-28T15:00:00.000Z", perguntas: [] },
      })
    );
    expect(t).toBe(`${frase}\n\n${FECHO_DO_DESEMPENHO}`);
  });

  it("combinados: atrasado e feito aparecem como tais, e a lista vazia é dita", () => {
    const t = renderDesempenho(
      lido({
        combinados: [
          { ref: "a1", texto: "Enviar relatório", prazo: "2026-12-20", estado: "atrasado", podeConcluir: true },
          { ref: "a2", texto: "Ligar para o Rui", prazo: "2026-12-18", estado: "feito", podeConcluir: false },
        ],
      })
    );
    expect(t).toContain("- Enviar relatório (prazo 20/12, atrasado)");
    expect(t).toContain("- Ligar para o Rui (prazo 18/12, feito)");
    expect(renderDesempenho(lido({ combinados: [] }))).toBe(`Combinados do 1:1: você não tem nenhum combinado em aberto.\n\n${FECHO_DO_DESEMPENHO}`);
  });

  it("texto de terceiros (combinado, nome) sai sem marcação do WhatsApp nem quebra de linha", () => {
    const t = renderDesempenho(
      lido({
        combinados: [{ ref: "a1", texto: "*Ligar*\n_hoje_ `já`", prazo: "2026-12-30", estado: "aberto", podeConcluir: true }],
        time: [{ ref: "u9", nome: "~Beto~\nSilva", checkinAberto: false, podeLembrar: false }],
      })
    );
    expect(t).toContain("- Ligar hoje já (prazo 30/12, em aberto)");
    expect(t).toContain("- Beto Silva");
    expect(t).not.toMatch(/[*_~`]/);
  });

  it("time vazio (quem lidera sem liderados) é dito; o time nunca mostra ref", () => {
    expect(renderDesempenho(lido({ time: [] }))).toBe("Não há liderados no seu alcance.");
    expect(renderDesempenho(lido())).not.toContain("user-2");
  });

  it("item sem nenhuma seção vira a frase de vazio, sem o fecho", () => {
    const t = renderDesempenho(lido({}));
    expect(t).toBe(SEM_DESEMPENHO);
    expect(t).not.toContain(FECHO_DO_DESEMPENHO);
  });

  it("metas vazias + sem check-in + combinados vazios + ranking: as três frases rotuladas, o ranking e o fecho por último", () => {
    const t = renderDesempenho(
      lido({
        metas: { mes: "2026-12", linhas: [] },
        checkin: { estado: "sem_checkin", aberto: false, periodoInicio: null, periodoFim: null, fechaEm: null, perguntas: [] },
        combinados: [],
        ranking: { mes: "2026-12", indicador: "vendas", posicao: 3, de: 8, meuValor: 4, estimado: false },
      })
    );
    expect(t).toContain("Metas: você não tem metas definidas para dezembro de 2026.");
    expect(t).toContain("Check-in: não há check-in aberto para você nesta semana.");
    expect(t).toContain("Combinados do 1:1: você não tem nenhum combinado em aberto.");
    expect(t).toContain("Ranking de vendas em dezembro de 2026: você está em 3º de 8, com 4.");
    expect(t.endsWith(`\n\n${FECHO_DO_DESEMPENHO}`)).toBe(true);
    expect(t.split(FECHO_DO_DESEMPENHO)).toHaveLength(2);
    expect(t).not.toMatch(/\*\*|imobpro|\bmax\b/i);
  });

  it("o fecho só entra sem secao ou com secao ranking: com metas, checkin ou combinados pedidos sozinhos, não", () => {
    const semCheckin = { estado: "sem_checkin", aberto: false, periodoInicio: null, periodoFim: null, fechaEm: null, perguntas: [] };
    expect(renderDesempenho(lido({ checkin: semCheckin }), { secao: "checkin" })).not.toContain(FECHO_DO_DESEMPENHO);
    expect(renderDesempenho(lido({ metas: { mes: "2026-12", linhas: [] } }), { secao: "metas" })).not.toContain(FECHO_DO_DESEMPENHO);
    expect(renderDesempenho(lido({ combinados: [] }), { secao: "combinados" })).not.toContain(FECHO_DO_DESEMPENHO);
    expect(renderDesempenho(lido({ checkin: semCheckin }))).toContain(FECHO_DO_DESEMPENHO);
    expect(renderDesempenho(lido({ checkin: semCheckin }), { secao: "ranking" })).toContain(FECHO_DO_DESEMPENHO);
  });

  it("só ranking ou só time: sem o fecho", () => {
    const soRanking = renderDesempenho(lido({ ranking: { mes: "2026-12", indicador: "vendas", posicao: 3, de: 8, meuValor: 4, estimado: false } }));
    expect(soRanking).not.toContain(FECHO_DO_DESEMPENHO);
    expect(renderDesempenho(lido({ time: [] }))).not.toContain(FECHO_DO_DESEMPENHO);
    expect(renderDesempenho(lido({}), { secao: "time" })).not.toContain(FECHO_DO_DESEMPENHO);
  });

  it("a leitura guarda as chaves e refs para a Tarefa 10 (resumos de escrita), que o texto nunca mostra", () => {
    const d = lido();
    expect(d.checkin?.perguntas[0]).toMatchObject({ chave: "kd-1", nome: "Ligações", valor: null });
    expect(d.combinados?.[0]).toMatchObject({ ref: "act-1", podeConcluir: true });
    expect(d.time?.[0]).toMatchObject({ ref: "user-2", nome: "Ana Souza", podeLembrar: true });
  });

  it("lerDesempenho: tipo errado, enum fora, ranking incoerente ou item que não é objeto => null", () => {
    expect(lerDesempenho(null)).toBeNull();
    expect(lerDesempenho([])).toBeNull();
    expect(lerDesempenho({ checkin: { ...(item().checkin as object), estado: "outro" } })).toBeNull();
    expect(lerDesempenho({ combinados: [{ ref: "a", texto: "t", prazo: "2026-12-30", estado: "cancelado", podeConcluir: false }] })).toBeNull();
    expect(lerDesempenho({ ranking: { mes: "2026-12", indicador: "x", posicao: 0, de: 3, meuValor: 1, estimado: false } })).toBeNull();
    expect(lerDesempenho({ ranking: { mes: "2026-12", indicador: "x", posicao: 5, de: 3, meuValor: 1, estimado: false } })).toBeNull();
    expect(lerDesempenho({ metas: { mes: "dezembro", linhas: [] } })).toBeNull();
    expect(lerDesempenho({ time: [{ ref: "u", nome: "A", checkinAberto: "sim", podeLembrar: false }] })).toBeNull();
  });

  it("chave nova e benigna do servidor é descartada (aditivo); chave proibida derruba", () => {
    const it = item();
    it.novidade = { x: 1 };
    expect(lerDesempenho(it)).not.toBeNull();
    expect(JSON.stringify(lerDesempenho(it))).not.toContain("novidade");
    expect(lerDesempenho({ ...item(), anotacaoReservada: "x" })).toBeNull();
    expect(lerDesempenho({ ...item(), linhas: [] })).toBeNull();
  });
});

describe("meu_desempenho: descartarSeVazou (rede de segurança do broker)", () => {
  it("anotacaoReservada e linhas são proibidos para este verbo", () => {
    expect(CAMPOS_PROIBIDOS_POR_VERBO["desempenho.get"]).toEqual(["anotacaoReservada", "linhas"]);
  });

  it("resposta de broker com campo proibido é descartada (em qualquer nível), e o log não traz o conteúdo", () => {
    const erro = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const comNota = { combinados: [{ ref: "a", texto: "t", anotacaoReservada: "segredo do gestor" }] };
    const comLinhas = { ranking: { mes: "2026-12", linhas: [{ nome: "Beto" }] } };
    expect(consultar.descartarSeVazou([comNota, comLinhas], "broker", "desempenho.get")).toEqual([]);
    expect(erro).toHaveBeenCalled();
    expect(JSON.stringify(erro.mock.calls)).not.toContain("segredo do gestor");
    erro.mockRestore();
  });

  it("a lista é POR VERBO: `linhas` em outro verbo do broker não é descartada (metrics.get)", () => {
    const m = { totais: {}, linhas: [] };
    expect(consultar.descartarSeVazou([m], "broker", "metrics.get")).toEqual([m]);
    expect(consultar.descartarSeVazou([m], "broker")).toEqual([m]);
  });

  it("para o usuário a rede não age (a projeção dele é do servidor; o parse acima barra o proibido)", () => {
    const m = { ranking: { linhas: [] } };
    expect(consultar.descartarSeVazou([m], "user", "desempenho.get")).toEqual([m]);
  });
});

describe("desempenho.get: o servidor só recebe secao, mes e indicador (lista fechada em lib/scope)", () => {
  beforeEach(() => {
    ligar();
    vi.mocked(orgById).mockResolvedValue({ orgId: "org1", orgName: "RE/MAX Trio", apiToken: "cmt_x" } as never);
  });

  function corpoEnviado(): { args: Record<string, unknown> } {
    const chamada = vi.mocked(fetch).mock.calls[0];
    return JSON.parse((chamada[1] as { body: string }).body) as { args: Record<string, unknown> };
  }

  it("arg estranho (filtro, cursor, limite, mais, corretorId, estado, busca) NUNCA chega ao ContractMaker", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ items: [] }) })) as never);
    // `consultarEscopo` está em mock nos outros blocos; aqui vale o de verdade.
    const real = await vi.importActual<typeof import("@/lib/scope")>("@/lib/scope");
    await real.consultarEscopo({
      orgId: "org1",
      rawPhone: "+5511999063228",
      subject: { kind: "user", userId: "u1" },
      verb: "desempenho.get",
      args: { secao: "metas", mes: "2026-12", indicador: "Visitas", filtro: "minhas", cursor: "abc", limite: 5, mais: true, corretorId: "u2", estado: "abertas", busca: "Ana", blocos: ["x"] },
    });
    expect(corpoEnviado().args).toEqual({ secao: "metas", mes: "2026-12", indicador: "Visitas" });
  });

  it("limparArgs fecha desempenho.get em exatamente secao, mes e indicador", () => {
    expect(consultar.limparArgs({ filtro: "a", cursor: "b", secao: "time" }, "desempenho.get")).toEqual({ secao: "time" });
    // Os outros verbos seguem como antes (sem lista fechada).
    expect(consultar.limparArgs({ filtro: "minhas" }, "activity.list")).toEqual({ filtro: "minhas" });
  });
});

describe("buscarDesempenho: a leitura reutilizável (Tarefa 10)", () => {
  beforeEach(() => {
    ligar();
  });

  const params = { orgId: "org1", rawPhone: "+5511999063228", userId: "u1" };

  it("devolve o item lido (com chaves e refs) e a consulta leva o sujeito usuário", async () => {
    escopo.mockResolvedValue({ items: clone(vetor.items), truncated: false });
    const r = await buscarDesempenho({ ...params, args: { secao: "checkin" } });
    expect(r).toMatchObject({ ok: true });
    expect(r.ok && r.desempenho?.checkin?.perguntas[0].chave).toBe("kd-1");
    expect(escopo.mock.calls[0][0]).toMatchObject({ orgId: "org1", subject: { kind: "user", userId: "u1" }, verb: "desempenho.get", args: { secao: "checkin" } });
  });

  it("lista vazia é ok com desempenho null (sem dado), nunca falha", async () => {
    escopo.mockResolvedValue({ items: [], truncated: false });
    expect(await buscarDesempenho({ ...params })).toEqual({ ok: true, desempenho: null });
  });

  it("falha do servidor ou item fora do contrato é ok: false", async () => {
    escopo.mockResolvedValue(null);
    expect(await buscarDesempenho({ ...params })).toEqual({ ok: false });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    escopo.mockResolvedValue({ items: [{ checkin: { estado: "x" } }], truncated: false });
    expect(await buscarDesempenho({ ...params })).toEqual({ ok: false });
  });
});

describe("frase de vazio pelo que foi PEDIDO (achado da revisão da Tarefa 9)", () => {
  it("secao time e a resposta sem time (quem não lidera): diz que não acompanha ninguém, nunca 'sem metas'", async () => {
    escopo.mockResolvedValue({ items: [], truncated: false });
    const vazio = await despacharLeituras({ ...pedido, chamadas: [{ name: "meu_desempenho", args: { secao: "time" } }] });
    expect(resumoDe(vazio)).toBe("Você não acompanha ninguém por aqui, então não há time para mostrar.");
    expect(resumoDe(vazio)).not.toContain("metas");

    const semTime = item();
    delete semTime.time;
    escopo.mockResolvedValue({ items: [{ metas: semTime.metas }], truncated: false });
    const r = await despacharLeituras({ ...pedido, chamadas: [{ name: "meu_desempenho", args: { secao: "time" } }] });
    expect(resumoDe(r)).toContain("Você não acompanha ninguém");
    expect(r.trilha[0].outcome).toBe("ok");
  });

  it("secao time só com a seção dele: nenhuma outra frase junto; com time, o time aparece normalmente", () => {
    const d = lerDesempenho({ ...item(), time: undefined });
    expect(renderDesempenho(lerDesempenho(item())!, { secao: "time" })).toContain("Ana Souza");
    expect(renderDesempenho(d!, { secao: "time" })).toContain("Você não acompanha ninguém");
  });

  it("mês sem dados: 'Não encontrei dados de <mês> para você.', e sem pedir mês mantém a frase de sempre", async () => {
    escopo.mockResolvedValue({ items: [], truncated: false });
    const r = await despacharLeituras({ ...pedido, chamadas: [{ name: "meu_desempenho", args: { mes: "2026-11" } }] });
    expect(resumoDe(r)).toBe("Não encontrei dados de novembro de 2026 para você.");
    const sem = await despacharLeituras({ ...pedido, chamadas: [{ name: "meu_desempenho", args: {} }] });
    expect(resumoDe(sem)).toBe(SEM_DESEMPENHO);
    const outra = await despacharLeituras({ ...pedido, chamadas: [{ name: "meu_desempenho", args: { secao: "metas" } }] });
    expect(resumoDe(outra)).toBe(SEM_DESEMPENHO);
  });

  it("mês pedido e a resposta sem nenhuma seção legível também diz que não há dados daquele mês", () => {
    expect(renderDesempenho(lerDesempenho(item())!, { mes: "2026-10" })).toContain("Metas de dezembro de 2026");
    expect(renderDesempenho({}, { mes: "2026-10" })).toBe("Não encontrei dados de outubro de 2026 para você.");
    expect(renderDesempenho({})).toBe(SEM_DESEMPENHO);
  });
});
