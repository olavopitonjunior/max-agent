import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { marketingStep, type MarketingPending } from "../marketing";
import { desvioDoEstudio, soltaPendenciaDoEstudio } from "../studio-drafts";
import { corpoComAviso, planejarSaidas, type SaidaDoTurno } from "@/lib/transport/saidas";
import { catalog } from "@/lib/runtime/catalog";

/**
 * Estúdio pelo WhatsApp (PR-C): card com imóvel -> 3 propostas em imagem -> escolha -> prévia -> gerar/ajustar.
 * Passos determinísticos, sem modelo: o `action` é o CM simulado.
 */
const base = {
  orgId: "fixture",
  messageId: "msg-123456",
  now: 1_800_000_000_000,
  canWrite: true,
  policy: ["marketing.read", "marketing.generate"],
  pending: null as MarketingPending | null,
};
const img = (t: string) => `https://staging.imobpro.ia.br/api/public/max-documento?t=${t}.assinatura`;
const STUDIO = "https://staging.imobpro.ia.br/marketing?draft=draft-1";
const proposals = (extra: Record<string, unknown> = {}) => ({
  status: 200,
  body: {
    outcome: "proposals",
    id: "draft-1",
    version: 2,
    sheetUrl: img("folha0001"),
    recommended: 2,
    items: [
      { n: 1, composition: "price", label: "Preço em destaque", reason: "Mostra o valor", token: "tok-1" },
      { n: 2, composition: "photo", label: "Foto grande", reason: "A foto vende o imóvel", token: "tok-2" },
      { n: 3, composition: "headline", label: "Frase de impacto", reason: "Chama atenção", token: "tok-3" },
    ],
    studioPath: "/marketing?draft=draft-1",
    ...extra,
  },
});

beforeEach(() => {
  vi.stubEnv("MAX_ROLLOUT_ORGS", JSON.stringify({ fixture: ["marketing"] }));
  vi.stubEnv("MAX_MARKETING", "true");
  vi.stubEnv("CONTRACTMAKER_API_URL", "https://staging.imobpro.ia.br");
});
afterEach(() => vi.unstubAllEnvs());

/** O CM simulado: cada verbo responde o que o teste põe em `respostas`. */
function cm(respostas: Record<string, unknown> = {}) {
  const calls: { verb: string; args: Record<string, unknown>; key?: string }[] = [];
  const action = vi.fn(async (verb: string, args: Record<string, unknown>, key?: string) => {
    calls.push({ verb, args, key });
    const r = respostas[verb];
    if (typeof r === "function") return (r as () => unknown)() as never;
    if (r !== undefined) return r as never;
    if (verb === "property.list") return { status: 200, body: { items: [{ id: "prop-1", tipo: "Apartamento", bairro: "Centro", cidade: "SP" }] } };
    if (verb === "marketing.draft_create") return { status: 200, body: { id: "draft-1", version: 1, format: "card" } };
    return null;
  });
  return { action, calls };
}
const pedido = "Crie um card de um imóvel da minha carteira com o preço em destaque";
/** Cria o card com imóvel e devolve o passo das propostas. */
async function aposPropostas(c = cm({ "marketing.draft_proposals": proposals() })) {
  const lista = await marketingStep({ ...base, text: pedido }, c.action);
  const propostas = await marketingStep({ ...base, text: "1", pending: lista!.pending }, c.action);
  return { c, lista, propostas };
}

describe("propostas depois do card com imóvel", () => {
  it("manda UMA mensagem com a folha, o corpo e 3 botões, e guarda a pendência por 30 min", async () => {
    const { c, propostas } = await aposPropostas();
    expect(propostas?.event).toBe("studio_proposals");
    expect(c.calls.map((x) => x.verb)).toEqual(["property.list", "marketing.draft_create", "marketing.draft_proposals"]);
    expect(c.calls[2].args).toEqual({ draftId: "draft-1", instruction: pedido });
    expect(propostas?.saidas).toHaveLength(1);
    const s = propostas!.saidas![0];
    expect(s.tipo).toBe("botoes");
    if (s.tipo !== "botoes") return;
    expect(s.corpo).toBe("Montei 3 propostas.\nIndico a 2: A foto vende o imóvel");
    expect(s.opcoes).toEqual([
      { id: "op:1", titulo: "1 · Preço" },
      { id: "op:2", titulo: "2 · Foto" },
      { id: "op:3", titulo: "3 · Frase" },
    ]);
    expect(s.imagem).toEqual({ url: img("folha0001"), nome: "propostas.jpg" });
    expect(s.semBotao).toContain("Responda 1, 2 ou 3.");
    expect(propostas?.reply).not.toContain("assinatura");
    expect(propostas?.pending).toMatchObject({
      phase: "studio_proposals",
      draftId: "draft-1",
      tokens: ["tok-1", "tok-2", "tok-3"],
      expiresAt: base.now + 30 * 60000,
    });
  });

  it("instrução maior que 300 caracteres é cortada", async () => {
    const c = cm({ "marketing.draft_proposals": proposals() });
    const longo = pedido + " " + "x".repeat(400);
    const pendente: MarketingPending = { phase: "studio_property", properties: [{ id: "prop-1" }], summary: longo, briefId: "", confirmationDigest: "", expiresAt: base.now + 1000 };
    const sel = await marketingStep({ ...base, text: "1", pending: pendente }, c.action);
    expect(sel?.event).toBe("studio_proposals");
    expect(String(c.calls.find((x) => x.verb === "marketing.draft_proposals")!.args.instruction)).toHaveLength(300);
  });

  it("unsupported ou erro: a resposta de hoje (link do estúdio), sem pendência", async () => {
    for (const resposta of [
      { status: 200, body: { outcome: "unsupported", message: "só card", studioPath: "/marketing?draft=draft-1" } },
      { status: 503, body: { error: "edicao_ia_indisponivel" } },
      { status: 400, body: { error: "propostas_so_no_card_do_imovel" } },
      null,
    ]) {
      const { propostas } = await aposPropostas(cm({ "marketing.draft_proposals": resposta }));
      expect(propostas?.event).toBe("studio_prepared");
      expect(propostas?.reply).toContain(STUDIO);
      expect(propostas?.pending).toBeNull();
      expect(propostas?.saidas).toBeUndefined();
    }
  });

  it("carrossel e peça sem imóvel não pedem propostas", async () => {
    const c = cm({ "marketing.draft_proposals": proposals() });
    await marketingStep({ ...base, text: "Crie um carrossel educativo para proprietários" }, c.action);
    await marketingStep({ ...base, text: "Crie um card educativo sobre visitas" }, c.action);
    expect(c.calls.some((x) => x.verb === "marketing.draft_proposals")).toBe(false);
  });

  it("URL da folha fora da lista do CM vira mensagem sem imagem, com o link do estúdio", async () => {
    const { propostas } = await aposPropostas(
      cm({ "marketing.draft_proposals": proposals({ sheetUrl: "https://evil.example/api/public/max-documento?t=abc12345.def" }) }),
    );
    const s = propostas!.saidas![0];
    expect(s.tipo === "botoes" && s.imagem).toBeFalsy();
    expect(s.tipo === "botoes" && s.semImagem).toContain(STUDIO);
    const plano = planejarSaidas(propostas!.saidas!, { interactive: true, images: true, documents: true });
    expect(plano).toHaveLength(1);
    expect(plano[0]).toMatchObject({ via: "texto" });
    expect(JSON.stringify(plano)).not.toContain("evil.example");
    expect((plano[0] as { corpo: string }).corpo).toContain(STUDIO);
  });
});

describe("kill de gasto e texto do CM", () => {
  it("MAX_PAID_KILL=true: o card com imóvel cai na resposta com link, sem chamar draft_proposals", async () => {
    vi.stubEnv("MAX_PAID_KILL", "true");
    const { c, propostas } = await aposPropostas();
    expect(c.calls.map((x) => x.verb)).toEqual(["property.list", "marketing.draft_create"]);
    expect(propostas?.event).toBe("studio_prepared");
    expect(propostas?.reply).toContain(STUDIO);
    expect(propostas?.pending).toBeNull();
    expect(propostas?.saidas).toBeUndefined();
  });

  it("texto do CM sem link: nem https://, nem www., nem domínio sem esquema; a legenda do corretor não é mexida", async () => {
    const suja = proposals({
      items: [
        { n: 1, composition: "price", label: "Preço", reason: "Veja em www.imobpro.ia.br/x ou bit.ly/abc, https://x.com/y e imobpro.com.br", token: "tok-1" },
        { n: 2, composition: "photo", label: "Foto", reason: "A foto vende. Casa.Agende hoje", token: "tok-2" },
      ],
      recommended: 1,
    });
    const { propostas } = await aposPropostas(cm({ "marketing.draft_proposals": suja }));
    const s = propostas!.saidas![0];
    expect(s.tipo === "botoes" && s.corpo).toBe("Montei 2 propostas.\nIndico a 1: Veja em ou e");
    const segunda = await aposPropostas(cm({ "marketing.draft_proposals": { ...suja, body: { ...suja.body, recommended: 2 } } }));
    const s2 = segunda.propostas!.saidas![0];
    expect(s2.tipo === "botoes" && s2.corpo).toBe("Montei 2 propostas.\nIndico a 2: A foto vende. Casa.Agende hoje");
    const apply = { status: 200, body: { id: "draft-1", previewUrl: img("previa0001") } };
    const render = { status: 200, body: { outcome: "ready", id: "draft-1", caption: "Visite imobpro.ia.br/casa ou www.casa.com", images: [{ kind: "card", n: 1, url: img("card000001") }] } };
    const c = cm({ "marketing.draft_proposals": suja, "marketing.draft_apply": apply, "marketing.draft_render": render });
    const p = await aposPropostas(c);
    const rev = await marketingStep({ ...base, text: "1", pending: p.propostas!.pending }, c.action);
    const arte = await marketingStep({ ...base, text: "gerar", pending: rev!.pending }, c.action);
    expect(arte!.saidas!.find((x) => x.tipo === "texto" && x.corpo.startsWith("Legenda"))).toEqual({
      tipo: "texto",
      corpo: "Legenda para copiar:\nVisite imobpro.ia.br/casa ou www.casa.com",
    });
  });
});

describe("escolha, prévia, gerar e ajustar", () => {
  const apply = { status: 200, body: { id: "draft-1", version: 3, format: "card", studioPath: "/marketing?draft=draft-1", previewUrl: img("previa0001") } };
  const render = {
    status: 200,
    body: {
      outcome: "ready",
      id: "draft-1",
      version: 3,
      images: [
        { kind: "story", n: 1, url: img("story00001") },
        { kind: "card", n: 1, url: img("card000001") },
      ],
      caption: "Apartamento no Centro. Agende sua visita.",
      studioPath: "/marketing?draft=draft-1",
    },
  };
  async function ate(escolha: string, respostas: Record<string, unknown>) {
    const c = cm({ "marketing.draft_proposals": proposals(), ...respostas });
    const { propostas } = await aposPropostas(c);
    const revisao = await marketingStep({ ...base, text: escolha, messageId: "msg-escolha", pending: propostas!.pending }, c.action);
    return { c, revisao };
  }

  it("caminho feliz 1 -> 2 -> 3: aplica a escolhida, mostra a prévia e gera com a chave do clique", async () => {
    const { c, revisao } = await ate("2", { "marketing.draft_apply": apply, "marketing.draft_render": render });
    expect(c.calls.at(-1)).toEqual({ verb: "marketing.draft_apply", args: { token: "tok-2" }, key: "msg-escolha" });
    expect(revisao?.event).toBe("studio_applied");
    const r = revisao!.saidas![0];
    expect(r.tipo === "botoes" && r.corpo).toBe("Ficou assim. Gero a arte? Usa 1 arte da sua cota do mês.");
    expect(r.tipo === "botoes" && r.opcoes).toEqual([
      { id: "op:gerar", titulo: "Gerar" },
      { id: "op:ajustar", titulo: "Ajustar" },
    ]);
    expect(r.tipo === "botoes" && r.imagem).toEqual({ url: img("previa0001"), nome: "previa.jpg" });
    expect(r.tipo === "botoes" && r.semBotao).toContain("Responda gerar ou ajustar.");
    expect(revisao?.pending).toMatchObject({ phase: "studio_review", draftId: "draft-1", expiresAt: base.now + 30 * 60000 });

    const gerar = await marketingStep({ ...base, text: "gerar", messageId: "msg-gerar", pending: revisao!.pending }, c.action);
    expect(c.calls.at(-1)).toEqual({ verb: "marketing.draft_render", args: { draftId: "draft-1" }, key: "msg-gerar" });
    expect(c.calls.filter((x) => x.verb === "marketing.draft_render")).toHaveLength(1);
    expect(gerar?.event).toBe("studio_rendered");
    expect(gerar?.pending).toBeNull();
    const [card, story, legenda, estudio] = gerar!.saidas!;
    const semImagem = `A arte foi gerada, mas não consegui anexar a imagem.\nBaixe no estúdio:\n${STUDIO}`;
    expect(card).toEqual({ tipo: "imagem", imagem: { url: img("card000001"), nome: "arte-feed.jpg" }, semImagem });
    expect(story).toEqual({ tipo: "imagem", imagem: { url: img("story00001"), nome: "arte-story.jpg" }, legenda: "Story", semImagem });
    expect(legenda).toEqual({ tipo: "texto", corpo: "Legenda para copiar:\nApartamento no Centro. Agende sua visita." });
    expect(estudio).toEqual({ tipo: "texto", corpo: `Para o vídeo ou para editar com calma, abra no estúdio:\n${STUDIO}` });
    expect(gerar?.reply).not.toContain("assinatura");
  });

  it.each(["gerar", "Gera", "pode gerar", "Sim", "gerar a arte"])("'%s' na revisão gera", async (texto) => {
    const { c, revisao } = await ate("1", { "marketing.draft_apply": apply, "marketing.draft_render": render });
    const r = await marketingStep({ ...base, text: texto, pending: revisao!.pending }, c.action);
    expect(r?.event).toBe("studio_rendered");
  });

  it("render que falha: link do estúdio, pendência encerrada e NENHUMA segunda chamada de render", async () => {
    for (const falha of [null, { status: 500, body: {} }, { status: 400, body: { error: "x" } }, { status: 200, body: { outcome: "nope" } }]) {
      const { c, revisao } = await ate("1", { "marketing.draft_apply": apply, "marketing.draft_render": falha });
      const r = await marketingStep({ ...base, text: "gerar", messageId: "msg-gerar", pending: revisao!.pending }, c.action);
      expect(r?.event).toBe("studio_render_failed");
      expect(r?.reply).toBe(`Não consegui gerar agora. Abra no estúdio para gerar e baixar:\n${STUDIO}`);
      expect(r?.pending).toBeNull();
      expect(c.calls.filter((x) => x.verb === "marketing.draft_render")).toHaveLength(1);
    }
  });

  it("imagem da arte fora da lista não vai: só o que é do CM sai, e sem imagem nenhuma o link do estúdio", async () => {
    const mista = { status: 200, body: { ...render.body, images: [{ kind: "card", n: 1, url: "https://evil.example/x.jpg" }, { kind: "story", n: 1, url: img("story00001") }] } };
    const { c, revisao } = await ate("1", { "marketing.draft_apply": apply, "marketing.draft_render": mista });
    const r = await marketingStep({ ...base, text: "gerar", pending: revisao!.pending }, c.action);
    const imagens = r!.saidas!.filter((s) => s.tipo === "imagem");
    expect(imagens).toHaveLength(1);
    expect(JSON.stringify(r)).not.toContain("evil.example");
    const nenhuma = { status: 200, body: { ...render.body, images: [] } };
    const { c: c2, revisao: rv2 } = await ate("1", { "marketing.draft_apply": apply, "marketing.draft_render": nenhuma });
    const r2 = await marketingStep({ ...base, text: "gerar", pending: rv2!.pending }, c2.action);
    expect(r2!.saidas!.some((s) => s.tipo === "imagem")).toBe(false);
    expect(r2?.reply).toContain(STUDIO);
  });

  it("ajuste aplicado: nova prévia com a mensagem do CM e os mesmos botões", async () => {
    const adjust = { status: 200, body: { outcome: "applied", id: "draft-1", version: 4, message: "Deixei a frase mais curta.", previewUrl: img("previa0002"), studioPath: "/marketing?draft=draft-1" } };
    const { c, revisao } = await ate("1", { "marketing.draft_apply": apply, "marketing.draft_adjust": adjust });
    const r = await marketingStep({ ...base, text: "frase mais curta", messageId: "msg-ajuste", pending: revisao!.pending }, c.action);
    expect(c.calls.at(-1)).toEqual({ verb: "marketing.draft_adjust", args: { draftId: "draft-1", instruction: "frase mais curta" }, key: "msg-ajuste" });
    expect(r?.event).toBe("studio_adjusted");
    const s = r!.saidas![0];
    expect(s.tipo === "botoes" && s.corpo).toBe("Deixei a frase mais curta.\nGero assim? Usa 1 arte da sua cota do mês.");
    expect(s.tipo === "botoes" && s.imagem?.url).toBe(img("previa0002"));
    expect(r?.pending?.phase).toBe("studio_review");
  });

  it("ajuste recusado: a mensagem do CM e a pendência continua", async () => {
    const adjust = { status: 200, body: { outcome: "refused", message: "Não consigo trocar o endereço por aqui." } };
    const { c, revisao } = await ate("1", { "marketing.draft_apply": apply, "marketing.draft_adjust": adjust });
    const r = await marketingStep({ ...base, text: "troca o endereço", pending: revisao!.pending }, c.action);
    expect(r?.reply).toBe("Não consigo trocar o endereço por aqui.");
    expect(r?.pending).toEqual(revisao!.pending);
    expect(r?.event).toBe("studio_adjust_refused");
  });

  it("limite de ajustes com IA (429): mensagem com o link e a pendência encerrada", async () => {
    const { c, revisao } = await ate("1", { "marketing.draft_apply": apply, "marketing.draft_adjust": { status: 429, body: { error: "marketing_limite_edicao_ia" } } });
    const r = await marketingStep({ ...base, text: "outra foto", pending: revisao!.pending }, c.action);
    expect(r?.reply).toBe(`Você chegou ao limite de ajustes com IA por agora. Dá para seguir pelo estúdio:\n${STUDIO}`);
    expect(r?.pending).toBeNull();
  });

  it("IA indisponível (503): avisa e mantém a pendência para gerar assim", async () => {
    const { c, revisao } = await ate("1", { "marketing.draft_apply": apply, "marketing.draft_adjust": { status: 503, body: { error: "edicao_ia_indisponivel" } } });
    const r = await marketingStep({ ...base, text: "outra foto", pending: revisao!.pending }, c.action);
    expect(r?.event).toBe("studio_adjust_unavailable");
    expect(r?.pending).toEqual(revisao!.pending);
  });

  it("'ajustar' só pede o que mudar, sem chamar o CM", async () => {
    const { c, revisao } = await ate("1", { "marketing.draft_apply": apply });
    const antes = c.calls.length;
    const r = await marketingStep({ ...base, text: "Ajustar", pending: revisao!.pending }, c.action);
    expect(r?.reply).toBe("Diga o que mudar. Ex.: frase mais curta, outra foto, preço em destaque.");
    expect(r?.pending).toEqual({ ...revisao!.pending, aguardandoAjuste: true });
    expect(c.calls).toHaveLength(antes);
  });

  it("conversa solta na revisão não gasta ajuste de IA", async () => {
    const { c, revisao } = await ate("1", { "marketing.draft_apply": apply });
    const r = await marketingStep({ ...base, text: "obrigado", pending: revisao!.pending }, c.action);
    expect(c.calls.some((x) => x.verb === "marketing.draft_adjust")).toBe(false);
    expect(r?.pending).toEqual(revisao!.pending);
  });

  it("escolha inválida repete o pedido e mantém a pendência; apply sem resposta também mantém", async () => {
    const c = cm({ "marketing.draft_proposals": proposals() });
    const { propostas } = await aposPropostas(c);
    for (const t of ["4", "blz", "sim", "ajustar"]) {
      const r = await marketingStep({ ...base, text: t, pending: propostas!.pending }, c.action);
      expect(r?.reply).toBe("Escolha 1, 2 ou 3, ou diga cancelar.");
      expect(r?.pending).toEqual(propostas!.pending);
    }
    expect(c.calls.some((x) => x.verb === "marketing.draft_apply")).toBe(false);
    const sem = await marketingStep({ ...base, text: "3", pending: propostas!.pending }, c.action);
    expect(sem?.event).toBe("studio_apply_unavailable");
    expect(sem?.pending).toEqual(propostas!.pending);
  });

  it("apply recusado pelo CM (4xx) encerra com o link", async () => {
    const { revisao } = await ate("1", { "marketing.draft_apply": { status: 410, body: { error: "token_expirado" } } });
    expect(revisao?.event).toBe("studio_apply_failed");
    expect(revisao?.pending).toBeNull();
    expect(revisao?.reply).toContain(STUDIO);
  });

  it("botão: o texto do toque (1/2/3, gerar, ajustar) é o mesmo que digitar", async () => {
    const { c, revisao } = await ate("3", { "marketing.draft_apply": apply });
    expect(c.calls.at(-1)?.args).toEqual({ token: "tok-3" });
    expect(revisao?.pending?.phase).toBe("studio_review");
  });
});

describe("a pendência não prende a conversa", () => {
  const comPendencia = (phase: "studio_proposals" | "studio_review", expiresAt = base.now + 1000): MarketingPending => ({
    phase, draftId: "draft-1", tokens: ["tok-1"], summary: "", briefId: "", confirmationDigest: "", expiresAt,
  });

  it.each(["cancelar", "Cancela"])("'%s' encerra e devolve o link", async (texto) => {
    for (const phase of ["studio_proposals", "studio_review"] as const) {
      const c = cm();
      const r = await marketingStep({ ...base, text: texto, pending: comPendencia(phase) }, c.action);
      expect(r?.reply).toBe(`Parei por aqui. O rascunho continua no estúdio.\n${STUDIO}`);
      expect(r?.pending).toBeNull();
      expect(c.calls).toHaveLength(0);
    }
  });

  it("vencida: um comando do estúdio responde que venceu e solta, sem chamar o CM", async () => {
    const c = cm();
    const r = await marketingStep({ ...base, text: "2", pending: comPendencia("studio_proposals", base.now - 1) }, c.action);
    expect(r?.event).toBe("studio_expired");
    expect(r?.pending).toBeNull();
    expect(c.calls).toHaveLength(0);
    const g = await marketingStep({ ...base, text: "gerar", pending: comPendencia("studio_review", base.now - 1) }, c.action);
    expect(g?.event).toBe("studio_expired");
    expect(c.calls).toHaveLength(0);
  });

  it("desvioDoEstudio: vencida com texto que não é comando solta; comando do estúdio e edição da peça não", () => {
    const rev = comPendencia("studio_review");
    expect(desvioDoEstudio(comPendencia("studio_review", base.now - 1), "bom dia", base.now)).toBe("vencida");
    expect(desvioDoEstudio(comPendencia("studio_review", base.now - 1), "gerar", base.now)).toBeNull();
    expect(desvioDoEstudio(comPendencia("studio_proposals", base.now - 1), "proposta 2", base.now)).toBeNull();
    expect(desvioDoEstudio(null, "negócio x", base.now)).toBeNull();
    expect(desvioDoEstudio({ ...rev, phase: "tracking" }, "negócio x", base.now)).toBeNull();
    expect(desvioDoEstudio(rev, "gerar", base.now)).toBeNull();
    expect(desvioDoEstudio(rev, "mostre meus rascunhos de marketing", base.now)).toBeNull();
  });

  describe("em studio_review o texto livre só é ajuste quando é edição da peça", () => {
    const rev = comPendencia("studio_review");
    it.each([
      "frase mais curta",
      "troca a foto",
      "Troque o título por Venda rápida",
      "muda o preço para R$ 500 mil",
      "coloca o bairro em destaque",
      "põe o telefone embaixo",
      "tira o preço",
      "remove a legenda",
      "deixa mais limpo",
      "aumenta a fonte",
      "diminui o texto",
      "encurta a chamada",
      "destaque o valor",
      "usa outra composição",
      "quero outra foto",
      "prefiro a frase de impacto",
      "outra foto",
      "legenda mais curta",
    ])("'%s' é edição: chama o ajuste", (texto) => {
      expect(desvioDoEstudio(rev, texto, base.now)).toBeNull();
    });
    it.each([
      "negócio PROP-2026-0034",
      "e a PROP-2026-0034?",
      "atividades de hoje",
      "quais são as minhas atividades?",
      "qual o preço do imóvel do João?",
      "quanto fica a comissão da venda",
      "como está a agenda de amanhã",
      "me lembra de ligar para o cliente",
      "crédito do Pedro",
      "agendar visita amanhã às 10",
      "quero ver meus negócios",
      "proposta 2 do João",
      "qual o status da certidão",
    ])("'%s' NÃO é do estúdio: segue o caminho normal, sem chamar o backend", (texto) => {
      expect(desvioDoEstudio(rev, texto, base.now)).toBe("outro");
    });
    it("depois de 'ajustar', o texto livre é a instrução (e só um ajuste)", async () => {
      const c = cm({ "marketing.draft_adjust": { status: 200, body: { outcome: "applied", message: "Feito.", previewUrl: img("previa0009") } } });
      const pedido = await marketingStep({ ...base, text: "Ajustar", pending: rev }, c.action);
      expect(pedido?.pending).toMatchObject({ phase: "studio_review", aguardandoAjuste: true });
      expect(desvioDoEstudio(pedido!.pending, "mais clean e moderno", base.now)).toBeNull();
      const ajuste = await marketingStep({ ...base, text: "mais clean e moderno", pending: pedido!.pending }, c.action);
      expect(c.calls.at(-1)).toMatchObject({ verb: "marketing.draft_adjust", args: { draftId: "draft-1", instruction: "mais clean e moderno" } });
      expect(ajuste?.pending?.aguardandoAjuste).toBeUndefined();
      // A marca vale por UM ajuste: o texto seguinte, que não é edição, já é de outro assunto.
      expect(desvioDoEstudio(ajuste!.pending, "mais clean e moderno", base.now)).toBe("outro");
    });
    it("a marca também cai quando o ajuste é recusado ou a IA está indisponível", async () => {
      for (const resposta of [{ status: 200, body: { outcome: "refused", message: "Não dá." } }, { status: 503, body: { error: "edicao_ia_indisponivel" } }]) {
        const c = cm({ "marketing.draft_adjust": resposta });
        const r = await marketingStep({ ...base, text: "mais clean", pending: { ...rev, aguardandoAjuste: true } }, c.action);
        expect(r?.pending).toBeTruthy();
        expect(r?.pending?.aguardandoAjuste).toBeUndefined();
      }
    });
    it("depois de 'ajustar', conversa curta e código de negócio ainda não gastam a cota de IA", () => {
      const aguardando = { ...rev, aguardandoAjuste: true };
      expect(desvioDoEstudio(aguardando, "ok", base.now)).toBeNull();
      expect(desvioDoEstudio(aguardando, "e a PROP-2026-0034?", base.now)).toBe("outro");
    });
    it("texto de outro assunto direto no passo: nada é chamado, o passo devolve null e a pendência não é tocada", async () => {
      const c = cm();
      for (const texto of ["atividades de hoje", "qual o preço do imóvel do João?", "agendar visita amanhã"]) {
        const r = await marketingStep({ ...base, text: texto, pending: rev }, c.action);
        expect(r).toBeNull();
      }
      expect(c.calls).toHaveLength(0);
    });
  });

  describe("em studio_proposals", () => {
    const prop = comPendencia("studio_proposals");
    it.each([
      ["1", "tok-1"], ["2", "tok-2"], ["proposta 2", "tok-2"], ["a 2", "tok-2"], ["opção 2", "tok-2"], ["Opcao 3", "tok-3"],
      ["segunda", "tok-2"], ["a primeira", "tok-1"], ["terceira", "tok-3"], ["a proposta 1", "tok-1"], ["quero a 1", "tok-1"], ["a segunda opção", "tok-2"],
    ])("'%s' escolhe a proposta (token %s) e NUNCA solta a pendência", async (texto, token) => {
      expect(desvioDoEstudio(prop, texto, base.now)).toBeNull();
      const pend: MarketingPending = { ...prop, tokens: ["tok-1", "tok-2", "tok-3"] };
      const c = cm({ "marketing.draft_apply": { status: 200, body: { id: "draft-1", previewUrl: img("previa0001") } } });
      const r = await marketingStep({ ...base, text: texto, pending: pend }, c.action);
      expect(r?.event).toBe("studio_applied");
      expect(c.calls.at(-1)).toMatchObject({ verb: "marketing.draft_apply", args: { token } });
    });
    it.each(["negócio PROP-2026-0034", "agendar visita amanhã", "atividades de hoje", "proposta do João", "e a PROP-2026-0034?"])(
      "'%s' é de outro assunto: segue o caminho normal, sem 'Escolha 1, 2 ou 3'",
      async (texto) => {
        expect(desvioDoEstudio(prop, texto, base.now)).toBe("outro");
        const c = cm();
        expect(await marketingStep({ ...base, text: texto, pending: prop }, c.action)).toBeNull();
        expect(c.calls).toHaveLength(0);
      },
    );
    it("conversa curta repete a escolha em vez de ir ao Max", () => {
      for (const t of ["ok", "oi", "sim", "ajustar"]) expect(desvioDoEstudio(prop, t, base.now)).toBeNull();
    });
  });

  it("soltaPendenciaDoEstudio: vencida solta; outro assunto mantém, a não ser que o turno tenha aberto etapa ou lista", () => {
    expect(soltaPendenciaDoEstudio("vencida", {})).toBe(true);
    expect(soltaPendenciaDoEstudio("outro", {})).toBe(false);
    expect(soltaPendenciaDoEstudio("outro", { pendingAction: null, googlePending: null, fluxo: null, referencias: null })).toBe(false);
    expect(soltaPendenciaDoEstudio("outro", { pendingAction: { verb: "x" } })).toBe(true);
    expect(soltaPendenciaDoEstudio("outro", { fluxo: { kind: "atividade" } })).toBe(true);
    expect(soltaPendenciaDoEstudio("outro", { googlePending: { x: 1 } })).toBe(true);
    expect(soltaPendenciaDoEstudio("outro", { referencias: { itens: [] } })).toBe(true);
  });

  it("sem permissão de gerar: nega sem chamar o CM", async () => {
    const c = cm();
    const r = await marketingStep({ ...base, policy: ["marketing.read"], text: "gerar", pending: comPendencia("studio_review") }, c.action);
    expect(r?.event).toBe("studio_denied");
    expect(c.calls).toHaveLength(0);
    const l = await marketingStep({ ...base, canWrite: false, text: "gerar", pending: comPendencia("studio_review") }, c.action);
    expect(l?.event).toBe("studio_denied");
  });

  it("pedido de peça nova na revisão solta a pendência e segue o fluxo de criação", async () => {
    const c = cm();
    const r = await marketingStep({ ...base, text: "Crie um card educativo sobre visitas", pending: comPendencia("studio_review") }, c.action);
    expect(r?.event).toBe("studio_prepared");
    expect(c.calls.map((x) => x.verb)).toEqual(["marketing.draft_create"]);
  });

  it("link de rascunho e lista de rascunhos seguem funcionando com a pendência aberta", async () => {
    const c = cm({ "marketing.draft_list": { status: 200, body: { items: [] } } });
    const r = await marketingStep({ ...base, text: "mostre meus rascunhos de marketing", pending: comPendencia("studio_review") }, c.action);
    expect(r?.event).toBe("studio_list");
  });
});

describe("planejarSaidas por provedor", () => {
  it("Meta: interativo com imagem; Newton com documento: arquivo + texto numerado; sem nada: texto com o link", async () => {
    const { propostas } = await aposPropostas();
    const saidas = propostas!.saidas!;
    const meta = planejarSaidas(saidas, { interactive: true, images: true, documents: true });
    expect(meta).toHaveLength(1);
    expect(meta[0]).toMatchObject({ via: "texto", interativo: { tipo: "botoes", imagemUrl: img("folha0001") } });
    const newton = planejarSaidas(saidas, { interactive: false, images: false, documents: true });
    expect(newton).toEqual([
      { via: "documento", url: img("folha0001"), nome: "propostas.jpg", mime: "image/jpeg", falhaTexto: expect.stringContaining(STUDIO) },
      { via: "texto", corpo: expect.stringContaining("Responda 1, 2 ou 3.") },
    ]);
    const nada = planejarSaidas(saidas, { interactive: false, images: false, documents: false });
    expect(nada).toHaveLength(1);
    expect(nada[0]).toMatchObject({ via: "texto", corpo: expect.stringContaining(STUDIO) });
  });

  it("arte final no Newton vai como documento arte-feed.jpg / arte-story.jpg", async () => {
    const c = cm({
      "marketing.draft_proposals": proposals(),
      "marketing.draft_apply": { status: 200, body: { id: "draft-1", previewUrl: img("previa0001") } },
      "marketing.draft_render": { status: 200, body: { outcome: "ready", id: "draft-1", caption: "Legenda", images: [{ kind: "card", n: 1, url: img("card000001") }, { kind: "story", n: 1, url: img("story00001") }] } },
    });
    const { propostas } = await aposPropostas(c);
    const rev = await marketingStep({ ...base, text: "1", pending: propostas!.pending }, c.action);
    const arte = await marketingStep({ ...base, text: "gerar", pending: rev!.pending }, c.action);
    const plano = planejarSaidas(arte!.saidas!, { interactive: false, images: false, documents: true });
    expect(plano.filter((p) => p.via === "documento").map((p) => (p as { nome: string }).nome)).toEqual(["arte-feed.jpg", "arte-story.jpg"]);
    const semCanal = planejarSaidas(arte!.saidas!, { interactive: false, images: false, documents: false });
    expect(semCanal.some((p) => p.via !== "texto")).toBe(false);
    expect(semCanal.filter((p) => p.via === "texto" && p.corpo.startsWith("Não consigo enviar a imagem"))).toHaveLength(1);
  });
});

describe("catálogo dos verbos do estúdio", () => {
  it("os quatro exigem marketing.generate; render cobra cota (paid), apply/adjust escrevem, proposals só lê", () => {
    const tools = catalog(base.orgId).tools;
    const de = (id: string) => tools.find((t) => t.id === id);
    expect(de("marketing.draft_proposals")).toMatchObject({ permission: "marketing.generate", effect: "read", enabled: true });
    expect(de("marketing.draft_apply")).toMatchObject({ permission: "marketing.generate", effect: "write", enabled: true });
    expect(de("marketing.draft_adjust")).toMatchObject({ permission: "marketing.generate", effect: "write", enabled: true });
    expect(de("marketing.draft_render")).toMatchObject({ permission: "marketing.generate", effect: "paid", enabled: true });
  });
});

describe("interativo sem imagem válida: o link do estúdio entra no CORPO dos botões", () => {
  const AVISO = "Veja as propostas no estúdio:\nhttps://staging.imobpro.ia.br/marketing?draft=d1";
  const botoes = (corpo: string, imagemUrl: string): SaidaDoTurno => ({
    tipo: "botoes",
    corpo,
    opcoes: [{ id: "op:1", titulo: "1" }],
    semBotao: `${corpo}\nResponda 1.`,
    imagem: { url: imagemUrl, nome: "propostas.jpg" },
    semImagem: AVISO,
  });
  const caps = { interactive: true, images: true, documents: true };

  it("URL fora da lista do CM: corpo = corpo + aviso, e o texto reserva também", () => {
    const [passo] = planejarSaidas([botoes("Montei 3 propostas.", "https://evil.example/x.jpg")], caps);
    expect(passo.via === "texto" && passo.interativo).toMatchObject({ tipo: "botoes", corpo: `Montei 3 propostas.\n${AVISO}` });
    expect(passo.via === "texto" && passo.interativo?.tipo === "botoes" && passo.interativo.imagemUrl).toBeFalsy();
    expect(passo.via === "texto" && passo.corpo).toBe(`Montei 3 propostas.\nResponda 1.\n${AVISO}`);
  });

  it("corpo longo: o aviso (com o link) fica inteiro e o corpo é que encurta; nunca passa de 1024", () => {
    const longo = "a".repeat(1000);
    const [passo] = planejarSaidas([botoes(longo, "https://evil.example/x.jpg")], caps);
    const corpo = passo.via === "texto" && passo.interativo?.tipo === "botoes" ? passo.interativo.corpo : "";
    expect(Array.from(corpo).length).toBeLessThanOrEqual(1024);
    expect(corpo.endsWith(AVISO)).toBe(true);
    expect(corpo).toContain("…");
  });

  it("com imagem válida o corpo fica como está e o aviso vai separado, para o envio usar se o cabeçalho falhar", () => {
    const [passo] = planejarSaidas([botoes("Montei 3 propostas.", img("folha0001"))], caps);
    expect(passo).toMatchObject({ via: "texto", semImagem: AVISO, interativo: { corpo: "Montei 3 propostas.", imagemUrl: img("folha0001") } });
  });

  it("corpoComAviso: sem aviso devolve o corpo; cabe sem cortar; conta caracteres, não bytes", () => {
    expect(corpoComAviso("oi", undefined)).toBe("oi");
    expect(corpoComAviso("oi", "aviso")).toBe("oi\naviso");
    const emoji = corpoComAviso("é".repeat(2000), "x", 100);
    expect(Array.from(emoji).length).toBeLessThanOrEqual(100);
    expect(emoji.endsWith("\nx")).toBe(true);
  });

  it("imagem avulsa da arte leva o semImagem como falhaTexto do passo", () => {
    const passos = planejarSaidas(
      [{ tipo: "imagem", imagem: { url: img("card000001"), nome: "arte-feed.jpg" }, semImagem: AVISO }],
      caps
    );
    expect(passos).toEqual([{ via: "imagem", url: img("card000001"), nome: "arte-feed.jpg", falhaTexto: AVISO }]);
  });
});
