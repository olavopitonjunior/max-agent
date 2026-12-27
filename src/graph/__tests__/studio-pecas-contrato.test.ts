import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { marketingStep, type MarketingPending } from "../marketing";

/**
 * Paridade com o Contractmaker (`docs/max.md`, marketing/estúdio): a fixture `pecas` de
 * `docs/contracts/max-marketing-drafts-v1.json` diz o que o Max manda em cada peça. Aqui o Max é conduzido pelos
 * turnos da fixture, com o CM devolvendo as respostas da fixture, e a chamada a `marketing.draft_create` tem de ser
 * IDÊNTICA aos args da fixture, com a chave de idempotência do turno que confirmou (nunca uma chave inventada).
 */
type Vetor = Record<string, any>;
const fx = JSON.parse(readFileSync("docs/contracts/max-marketing-drafts-v1.json", "utf8")).pecas as Vetor;
const AGORA = Date.parse(fx.now);
const base = { orgId: "fixture", now: AGORA, canWrite: true, policy: ["marketing.read", "marketing.generate"] };

beforeEach(() => {
  vi.stubEnv("MAX_ROLLOUT_ORGS", JSON.stringify({ fixture: ["marketing"] }));
  vi.stubEnv("MAX_MARKETING", "true");
  vi.stubEnv("CONTRACTMAKER_API_URL", "https://staging.imobpro.ia.br");
});
afterEach(() => vi.unstubAllEnvs());

type Chamada = { verb: string; args: Record<string, unknown>; key?: string };
function conduz(respostas: Record<string, unknown>) {
  const calls: Chamada[] = [];
  const action = vi.fn(async (verb: string, args: Record<string, unknown>, key?: string) => {
    calls.push({ verb, args, key });
    const r = respostas[verb];
    if (r !== undefined) return r as never;
    if (verb === "property.list")
      return { status: 200, body: { items: [{ id: "fixture-prop", tipo: "Apartamento", bairro: "Centro", cidade: "São Paulo", finalidade: "venda" }] } } as never;
    return null;
  });
  return { calls, action };
}
async function roda(c: ReturnType<typeof conduz>, turnos: string[]) {
  let pending: MarketingPending | null = null;
  const ids: string[] = [];
  let ultimo: Awaited<ReturnType<typeof marketingStep>> = null;
  for (const [i, text] of turnos.entries()) {
    const messageId = `wamid-fixture-${i}`;
    ids.push(messageId);
    ultimo = await marketingStep({ ...base, text, messageId, pending }, c.action);
    pending = ultimo?.pending ?? null;
  }
  return { ultimo, ids };
}
const ok = (body: unknown) => ({ status: 200, body });

describe("paridade das cinco peças com a fixture do contrato", () => {
  it("a fixture lista as cinco peças que o CM aceita (a Dica de visita fica fora)", () => {
    expect(fx.layouts).toEqual(["results-card", "open-house-card", "testimonial-card", "recruit-card", "launch-card"]);
    expect(JSON.stringify(fx)).not.toMatch(/"tipItems"\s*:\s*[\[{]/);
  });

  it.each([
    ["results", "results"],
    ["recruit", "recruit"],
  ])("%s: create idêntico à fixture, chave = messageId do pedido, depois propostas", async (nome) => {
    const v = fx[nome];
    const c = conduz({ "marketing.draft_create": ok(v.create.response), "marketing.draft_proposals": ok(v.create.proposals) });
    const { ids } = await roda(c, v.turnos);
    const create = c.calls.find((x) => x.verb === v.create.verb);
    expect(create?.args).toEqual(v.create.args);
    expect(create?.key).toBe(ids[ids.length - 1]);
    for (const proibido of v.forbiddenArgs ?? []) expect(create?.args).not.toHaveProperty(proibido);
    expect(c.calls.some((x) => x.verb === "marketing.draft_proposals")).toBe(true);
  });

  it("depoimento: lista sem args e sem chave; create com testimonialId da lista, chave do turno da escolha", async () => {
    const v = fx.testimonial;
    const c = conduz({
      "marketing.testimonial_list": ok(v.list.response),
      "marketing.draft_create": ok(v.create.response),
      "marketing.draft_proposals": ok(v.create.proposals),
    });
    const { ids } = await roda(c, v.turnos);
    const lista = c.calls.find((x) => x.verb === v.list.verb);
    expect(lista?.args).toEqual(v.list.args);
    expect(lista?.key).toBeUndefined();
    const create = c.calls.find((x) => x.verb === v.create.verb);
    expect(create?.args).toEqual(v.create.args);
    expect(create?.key).toBe(ids[ids.length - 1]);
  });

  it("depoimento: lista vazia devolve a mensagem do CM e não chama create", async () => {
    const v = fx.testimonial;
    const c = conduz({ "marketing.testimonial_list": ok(v.list.empty) });
    const { ultimo } = await roda(c, [v.turnos[0]]);
    expect(ultimo?.reply).toContain(v.list.empty.message);
    expect(c.calls.some((x) => x.verb === "marketing.draft_create")).toBe(false);
  });

  it("depoimento: rascunho com depoimentoRevogado mostra o aviso do CM, não o link de sempre", async () => {
    const v = fx.testimonial.draftGetRevogado;
    const c = conduz({ "marketing.draft_get": ok(v.response) });
    const { ultimo } = await roda(c, ["retome o rascunho https://staging.imobpro.ia.br/marketing?draft=fixture-draft"]);
    expect(c.calls[0]).toMatchObject({ verb: "marketing.draft_get", args: v.args });
    expect(ultimo?.event).toBe("studio_resume_revoked");
    expect(ultimo?.reply).toContain(v.response.aviso);
    expect(ultimo?.reply).not.toContain("Abra seu rascunho no estúdio");
  });

  it.each([
    ["openHouse", "Crie um card de visita aberta no sabado das 10h as 13h"],
    ["launch", "Crie um card de lancamento"],
  ])("%s: o Max NÃO cria (sem dia, hora, número, registro nem preço por conversa): frase fixa, zero chamadas, sem pendência", async (nome, pedido) => {
    const v = fx[nome];
    expect(v.turnos).toEqual([pedido]);
    const c = conduz({ "marketing.draft_create": ok(v.draftGet.response), "marketing.draft_proposals": ok(v.proposals) });
    const { ultimo } = await roda(c, v.turnos);
    expect(c.calls).toEqual([]);
    expect(ultimo?.pending).toBeNull();
    expect(ultimo?.event).toBe("studio_peca_no_estudio");
    const reply = (ultimo?.reply ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "");
    expect(reply).toContain(v.respostaContem);
    expect(reply).toContain("https://staging.imobpro.ia.br/marketing");
  });

  it("a fixture não tem args visit*/launch* enviados: o Max só LÊ visita e lançamento de rascunhos criados na tela", () => {
    const chaves: string[] = [];
    const anda = (x: unknown) => {
      if (Array.isArray(x)) x.forEach(anda);
      else if (x && typeof x === "object")
        for (const [k, val] of Object.entries(x)) {
          chaves.push(k);
          anda(val);
        }
    };
    anda(fx);
    expect(chaves.filter((k) => /^(?:visit[A-Z]|launch[A-Z])|^showNumber$/.test(k))).toEqual([]);
    expect(fx.openHouse.draftGet.response.visita).toBeTruthy();
    expect(fx.launch.draftGet.response.lancamento).toBeTruthy();
  });

  it("rascunho de visita aberta/lançamento criado na tela: pelo link o Max só devolve 'Abra seu rascunho' (sem propostas, sem Gerar)", async () => {
    for (const nome of ["openHouse", "launch"]) {
      const v = fx[nome];
      expect(v.proposals, `${nome}: a fixture não promete propostas`).toBeUndefined();
      const c = conduz({ "marketing.draft_get": ok(v.draftGet.response) });
      const { ultimo } = await roda(c, ["retome o rascunho https://staging.imobpro.ia.br/marketing?draft=fixture-draft"]);
      expect(ultimo?.event).toBe("studio_resume");
      expect(ultimo?.reply).toContain("Abra seu rascunho");
      expect(ultimo?.pending).toBeNull();
      expect(c.calls.map((x) => x.verb)).toEqual(["marketing.draft_get"]);
    }
    expect(JSON.stringify(fx).toLowerCase()).not.toMatch(/mostra as propostas|e gera \(draft_render\)/);
  });

  it("recruitPhrase da fixture é um código do catálogo real do CM (studio-recruit-regras.ts)", () => {
    const reais = ["marca_metodo_time", "autonomia", "aprender", "comecar_ou_mudar", "carteira", "parceria", "proximo_passo"];
    const usados: string[] = [];
    const anda = (x: unknown) => {
      if (Array.isArray(x)) x.forEach(anda);
      else if (x && typeof x === "object")
        for (const [k, val] of Object.entries(x)) {
          if (k === "recruitPhrase" && typeof val === "string") usados.push(val);
          anda(val);
        }
    };
    anda(fx.recruit);
    expect(usados.length).toBeGreaterThan(0);
    for (const u of usados) expect(reais).toContain(u);
  });

  it("recusas da fixture: o Max repete o motivo do CM e não segue para propostas", async () => {
    for (const nome of ["results", "recruit"]) {
      const v = fx[nome];
      const c = conduz({ "marketing.draft_create": v.refused });
      const { ultimo } = await roda(c, v.turnos);
      expect(ultimo?.reply).toContain(v.refused.body.message);
      expect(ultimo?.pending).toBeNull();
      expect(c.calls.some((x) => x.verb === "marketing.draft_proposals")).toBe(false);
    }
    for (const recusa of fx.testimonial.refused as Vetor[]) {
      const c = conduz({
        "marketing.testimonial_list": ok(fx.testimonial.list.response),
        "marketing.draft_create": recusa,
      });
      const { ultimo } = await roda(c, fx.testimonial.turnos);
      expect(ultimo?.reply).toContain(recusa.body.message);
      expect(ultimo?.pending).toBeNull();
    }
  });

  it("ajuste: o Max não oferece 'ajustar' nas cinco peças e nunca chama draft_adjust", async () => {
    const v = fx.results;
    const c = conduz({
      "marketing.draft_create": ok(v.create.response),
      "marketing.draft_proposals": ok(v.create.proposals),
      "marketing.draft_apply": ok({ id: "fixture-draft", version: 3, format: "card", studioPath: "/marketing?draft=fixture-draft", previewUrl: null }),
    });
    let pending: MarketingPending | null = null;
    for (const [i, text] of [v.turnos[0], "1", "ajustar", "deixa a frase mais curta"].entries()) {
      const r = await marketingStep({ ...base, text, messageId: `wamid-adj-${i}`, pending }, c.action);
      pending = r?.pending ?? pending;
    }
    expect(c.calls.some((x) => x.verb === "marketing.draft_adjust")).toBe(false);
  });

  it("toda escrita é proposta + confirmação: sem o 'sim' final nenhum vetor cria rascunho", async () => {
    for (const nome of ["results", "recruit", "testimonial"]) {
      const v = fx[nome];
      const c = conduz({
        "marketing.testimonial_list": ok(fx.testimonial.list.response),
        "marketing.draft_create": ok(v.create.response),
        "marketing.draft_proposals": ok(v.create.proposals),
      });
      await roda(c, (v.turnos as string[]).slice(0, -1));
      expect(c.calls.some((x) => x.verb === "marketing.draft_create"), nome).toBe(false);
    }
  });
});
