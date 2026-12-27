import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { CAPABILITIES, resolverPolitica, type MaxPolicy } from "../policy";
import {
  VERBOS_DE_LEITURA,
  SECOES_DO_DESEMPENHO,
  MES_DO_DESEMPENHO,
  type ScopeQueryRequest,
} from "../scope-contract";
import { VERBOS_DE_ACAO, VERBOS_DE_DESEMPENHO, executarAcao } from "@/lib/acao";
import { catalog, executableTool, isWriteVerb } from "@/lib/runtime/catalog";
import { VETOR_DESEMPENHO_GET_USER } from "./desempenho-vectors";

vi.mock("@/lib/orgs", () => ({ orgById: vi.fn() }));

const { orgById } = await import("@/lib/orgs");
const { consultarEscopo, limparArgs } = await import("@/lib/scope");

/**
 * Paridade do Desempenho pelo WhatsApp (fatia 6c, entrega 2, Tarefa 8) — a metade daqui.
 *
 * A outra metade é o contractmaker em produção: `apps/web/src/lib/max/capabilities.ts` (posições
 * 40 a 44), `scope-query-desempenho.ts` / `query-vectors.ts` (`desempenho.get`) e
 * `scope-action-desempenho.ts` (`VERBOS_DE_DESEMPENHO`); contrato normativo em `docs/max.md`
 * §11.9, §12.6 e §18.15. Regra 1 da governança: vetor fixo dos dois lados.
 *
 * Regra 3: as cinco capabilities nascem DESLIGADAS. O caso NEGADO vem primeiro.
 *
 * Esta tarefa só DECLARA o contrato (capability, verbo, args, catálogo): nenhuma tool nem fluxo
 * (Tarefas 9 e 10).
 */

/** Literal copiado do `MAX_CAPABILITIES` do CM (posições 40 a 44), nesta ordem. Nunca derivar daqui. */
const DESEMPENHO_DO_CM = [
  "desempenho.get",
  "desempenho.checkin.responder",
  "desempenho.checkin.lembrar",
  "desempenho.um_a_um.agendar",
  "desempenho.combinado.concluir",
] as const;

const ESCRITAS_DO_CM = [
  "desempenho.checkin.responder",
  "desempenho.checkin.lembrar",
  "desempenho.um_a_um.agendar",
  "desempenho.combinado.concluir",
] as const;

/** `POLITICA_PADRAO` do ImobPro como o `GET /api/agents/profile` a emite. */
const PADRAO = JSON.parse(
  '{"byRole":{"*":["deal.list","deal.pending","proposal.list","form.create","proposal.create","proposal.send","proposal.delete"]},' +
    '"byRecipient":{},"brokerDefault":["deal.list","deal.pending"]}'
) as MaxPolicy;

const gerente = { orgId: "org1", orgName: "Imob", kind: "user" as const, userId: "u1", userName: "Marcia" };
const corretor = { orgId: "org1", orgName: "Imob", kind: "broker" as const, splitRecipientId: "sr1", label: "Rui" };
const PAPEIS = ["owner", "admin", "finance", "sales", "viewer", "member", "custom:cr_x"];

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("desempenho: as cinco capabilities nascem DESLIGADAS (caso negado antes do permitido)", () => {
  it("o padrão do CM, para qualquer papel, não concede nenhuma delas", () => {
    for (const role of PAPEIS) {
      const efetivas = resolverPolitica({ politica: PADRAO, sujeito: gerente, role });
      for (const c of DESEMPENHO_DO_CM) expect(efetivas).not.toContain(c);
    }
  });

  it("o corretor comissionado (brokerDefault do padrão) não recebe nenhuma", () => {
    const efetivas = resolverPolitica({ politica: PADRAO, sujeito: corretor, role: null });
    for (const c of DESEMPENHO_DO_CM) expect(efetivas).not.toContain(c);
  });

  it("nem ligadas pela org o comissionado as recebe (allow de override e brokerDefault)", () => {
    const ligadaAoComissionado: MaxPolicy = {
      byRole: { "*": [...DESEMPENHO_DO_CM] },
      byRecipient: { sr1: { allow: [...DESEMPENHO_DO_CM] } },
      brokerDefault: [...DESEMPENHO_DO_CM],
    };
    const efetivas = resolverPolitica({ politica: ligadaAoComissionado, sujeito: corretor, role: null });
    for (const c of DESEMPENHO_DO_CM) expect(efetivas).not.toContain(c);
  });

  it("cada uma, ligada pela org em /admin/max, chega SÓ ao usuário e só ela", () => {
    for (const c of DESEMPENHO_DO_CM) {
      const ligada: MaxPolicy = { byRole: { "*": ["proposal.list", c] } };
      expect(resolverPolitica({ politica: ligada, sujeito: gerente, role: "sales" })).toEqual(["proposal.list", c]);
    }
  });

  it("com o catálogo padrão (sem rollout), nenhum dos quatro verbos de escrita é executável: capability_disabled", async () => {
    for (const v of ESCRITAS_DO_CM) {
      expect(executableTool(v, undefined, "org1"), v).toBeUndefined();
      expect(executableTool(v), v).toBeUndefined();
      const r = await executarAcao({
        orgId: "org1",
        rawPhone: "+5511999063228",
        subject: { kind: "user", userId: "u1" },
        verb: v,
        args: {},
        idempotencyKey: "wamid-sim-1",
      });
      expect(r, v).toEqual({ status: 403, body: { error: "capability_disabled" } });
    }
  });

  it("a leitura desempenho.get também não é executável sem o rollout de consultas da org", async () => {
    expect(executableTool("desempenho.get", undefined, "org1")).toBeUndefined();
    mockOrg();
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy as never);
    const r = await consultarEscopo({ orgId: "org1", rawPhone: "+5511999063228", subject: { kind: "user", userId: "u1" }, verb: "desempenho.get" });
    expect(r).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("desempenho: o catálogo é o do CM, literal a literal", () => {
  it("as cinco ocupam as posições 40 a 44, nesta ordem, ao FIM, depois de document.send", () => {
    expect(CAPABILITIES).toHaveLength(45);
    expect(CAPABILITIES[39]).toBe("document.send");
    expect(CAPABILITIES.slice(40)).toEqual([...DESEMPENHO_DO_CM]);
    DESEMPENHO_DO_CM.forEach((c, i) => expect(CAPABILITIES.indexOf(c)).toBe(40 + i));
  });

  it("desempenho.get é o último verbo de leitura; os quatro de escrita são os últimos de ação, nesta ordem", () => {
    expect(VERBOS_DE_LEITURA[VERBOS_DE_LEITURA.length - 1]).toBe("desempenho.get");
    expect([...VERBOS_DE_DESEMPENHO]).toEqual([...ESCRITAS_DO_CM]);
    expect(VERBOS_DE_ACAO.slice(-4)).toEqual([...ESCRITAS_DO_CM]);
    // A leitura não é verbo de ação (vai pelo scope-query).
    expect(VERBOS_DE_ACAO as readonly string[]).not.toContain("desempenho.get");
  });

  it("no catálogo de runtime: leitura sob a flag de consultas, escritas como escrita, cada uma com a capability de mesmo nome", () => {
    vi.stubEnv("MAX_ROLLOUT_ORGS", JSON.stringify({ org1: ["queries"] }));
    vi.stubEnv("MAX_EXTENDED_QUERIES", "true");
    const tools = catalog("org1").tools;

    const leitura = tools.find((t) => t.id === "desempenho.get");
    expect(leitura).toMatchObject({
      executor: "scope-query",
      effect: "read",
      flag: "MAX_EXTENDED_QUERIES",
      permission: "desempenho.get",
      policyCapability: "desempenho.get",
      enabled: true,
    });

    for (const v of ESCRITAS_DO_CM) {
      expect(isWriteVerb(v), v).toBe(true);
      expect(tools.find((t) => t.id === v), v).toMatchObject({
        executor: "scope-action",
        effect: "write",
        confirmation: true,
        flag: "MAX_EXTENDED_QUERIES",
        permission: v,
        policyCapability: v,
        enabled: true,
      });
    }
  });

  it("com o rollout da org ligado o verbo fica EXECUTÁVEL no catálogo, mas a política continua sem conceder (a porta é a política)", () => {
    vi.stubEnv("MAX_ROLLOUT_ORGS", JSON.stringify({ org1: ["queries"] }));
    vi.stubEnv("MAX_EXTENDED_QUERIES", "true");
    for (const v of [...ESCRITAS_DO_CM, "desempenho.get"]) expect(executableTool(v, undefined, "org1"), v).toBeDefined();
    for (const role of PAPEIS) {
      const efetivas = resolverPolitica({ politica: PADRAO, sujeito: gerente, role });
      for (const c of DESEMPENHO_DO_CM) expect(efetivas).not.toContain(c);
    }
  });
});

describe("desempenho.get: os args chegam ao servidor (o zod da rota do CM descarta em silêncio o que não conhece)", () => {
  function pedido(args: Record<string, unknown>) {
    return consultarEscopo({ orgId: "org1", rawPhone: "+5511999063228", subject: { kind: "user", userId: "u1" }, verb: "desempenho.get", args });
  }

  beforeEach(() => {
    vi.stubEnv("MAX_ROLLOUT_ORGS", JSON.stringify({ org1: ["queries"] }));
    vi.stubEnv("MAX_EXTENDED_QUERIES", "true");
    mockOrg();
  });

  function corpoEnviado(): ScopeQueryRequest {
    const chamada = vi.mocked(fetch).mock.calls[0];
    return JSON.parse((chamada[1] as { body: string }).body) as ScopeQueryRequest;
  }

  it("o vetor de requisição leva secao, mes e indicador, na ordem do contrato", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ items: [] }) })) as never);
    await pedido({ secao: "ranking", mes: "2026-12", indicador: "Ligações concluídas" });
    expect(JSON.stringify(corpoEnviado())).toBe(
      '{"verb":"desempenho.get","subject":{"kind":"user","userId":"u1"},"phone":"+5511999063228",' +
        '"args":{"secao":"ranking","mes":"2026-12","indicador":"Ligações concluídas"}}'
    );
  });

  it("cada seção do contrato passa; valor fora do contrato some (nunca derruba a consulta com 400)", () => {
    expect([...SECOES_DO_DESEMPENHO]).toEqual(["metas", "checkin", "combinados", "ranking", "time"]);
    for (const s of SECOES_DO_DESEMPENHO) expect(limparArgs({ secao: s }, "desempenho.get")).toEqual({ secao: s });
    expect(limparArgs({ secao: "tudo" }, "desempenho.get")).toEqual({});
    expect(limparArgs({ secao: 3 }, "desempenho.get")).toEqual({});
    expect(limparArgs({ mes: "2026-12" }, "desempenho.get")).toEqual({ mes: "2026-12" });
    for (const ruim of ["2026-13", "2026-00", "dezembro", "2026-1", "26-12", "2026-12-01"]) {
      expect(MES_DO_DESEMPENHO.test(ruim), ruim).toBe(false);
      expect(limparArgs({ mes: ruim }, "desempenho.get"), ruim).toEqual({});
    }
    expect(limparArgs({ indicador: "  Visitas " }, "desempenho.get")).toEqual({ indicador: "Visitas" });
    expect(limparArgs({ indicador: "   " }, "desempenho.get")).toEqual({});
    expect(limparArgs({ indicador: "x".repeat(200) }, "desempenho.get")).toEqual({ indicador: "x".repeat(80) });
  });

  it("sem args, o corpo leva args vazio (o servidor assume metas, check-in e combinados do mês corrente)", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ items: [] }) })) as never);
    await pedido({});
    expect(corpoEnviado().args).toEqual({});
  });
});

describe("desempenho.get: vetor de resposta copiado do CM", () => {
  const corpo = JSON.parse(VETOR_DESEMPENHO_GET_USER) as { items: Array<Record<string, unknown>> };

  /** Chaves que o CM garante NUNCA sair (`scope-query-desempenho.test.ts`, "o que NUNCA sai"). */
  const PROIBIDOS = [
    "anotacaoReservada", "anotacao", "dono", "href", "ritmo", "voceEOTime", "mediaDoTime", "distanciaParaSubir",
    "outras", "observacao", "email", "userId", "kpiDefinicaoId", "activityId", "versao", "esperadoSemana", "conversa",
  ];

  it("round-trip: reserializar o vetor devolve a MESMA string (a ordem das chaves é do contrato)", () => {
    expect(JSON.stringify(corpo)).toBe(VETOR_DESEMPENHO_GET_USER);
  });

  it("um item só, com as cinco seções na ordem do contrato", () => {
    expect(corpo.items).toHaveLength(1);
    expect(Object.keys(corpo.items[0])).toEqual(["metas", "checkin", "combinados", "ranking", "time"]);
  });

  it("formas exatas das seções", () => {
    const [item] = corpo.items as Array<{
      metas: { mes: string; linhas: Array<Record<string, unknown>> };
      checkin: Record<string, unknown> & { perguntas: Array<Record<string, unknown>> };
      combinados: Array<Record<string, unknown>>;
      ranking: Record<string, unknown>;
      time: Array<Record<string, unknown>>;
    }>;
    expect(Object.keys(item.metas)).toEqual(["mes", "linhas"]);
    expect(Object.keys(item.metas.linhas[0])).toEqual(["indicador", "unidade", "alvo", "feito", "falta", "estimado"]);
    expect(Object.keys(item.checkin)).toEqual(["estado", "aberto", "periodoInicio", "periodoFim", "fechaEm", "perguntas"]);
    expect(Object.keys(item.checkin.perguntas[0])).toEqual(["chave", "nome", "pergunta", "valor"]);
    expect(Object.keys(item.combinados[0])).toEqual(["ref", "texto", "prazo", "estado", "podeConcluir"]);
    // Ranking só como posição, total e o próprio número: nunca lista, nome ou valor de colega.
    expect(Object.keys(item.ranking)).toEqual(["mes", "indicador", "posicao", "de", "meuValor", "estimado"]);
    expect(Object.keys(item.time[0])).toEqual(["ref", "nome", "checkinAberto", "podeLembrar"]);
  });

  it("o ranking nunca traz `linhas` (a lista de colegas); `metas.linhas` é outra coisa e é do próprio", () => {
    const [item] = corpo.items as Array<{ ranking: Record<string, unknown> }>;
    expect(Object.hasOwn(item.ranking, "linhas")).toBe(false);
    expect(JSON.stringify(item.ranking)).not.toMatch(/Ana|colega/);
  });

  it("nenhuma chave proibida em profundidade nenhuma (afirmado por AUSÊNCIA)", () => {
    const achados: string[] = [];
    const varre = (v: unknown): void => {
      if (!v || typeof v !== "object") return;
      if (Array.isArray(v)) return v.forEach(varre);
      for (const [k, x] of Object.entries(v)) {
        if (PROIBIDOS.includes(k)) achados.push(k);
        varre(x);
      }
    };
    varre(corpo);
    expect(achados).toEqual([]);
  });

  it("o cliente entrega o vetor intacto ao usuário (items inalterados, sem descarte)", async () => {
    vi.stubEnv("MAX_ROLLOUT_ORGS", JSON.stringify({ org1: ["queries"] }));
    vi.stubEnv("MAX_EXTENDED_QUERIES", "true");
    mockOrg();
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200, json: async () => corpo })) as never);
    const r = await consultarEscopo({ orgId: "org1", rawPhone: "+5511999063228", subject: { kind: "user", userId: "u1" }, verb: "desempenho.get" });
    expect(r).toEqual({ items: corpo.items, truncated: false });
  });
});

function mockOrg(): void {
  vi.mocked(orgById).mockResolvedValue({ orgId: "org1", orgName: "RE/MAX Trio", apiToken: "cmt_x" } as never);
}
