import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { marketingStep, type MarketingPending } from "../marketing";
import { acompanhamentoGuardado, desvioDoDossie, extrairCampos, pedidoDeDossie } from "../dossie";
import { planejarSaidas } from "@/lib/transport/saidas";
import { catalog } from "@/lib/runtime/catalog";
import { VERBOS_DE_ACAO } from "@/lib/acao";

/** Dossiê do corretor pelo WhatsApp: passos determinísticos, o `action` é o CM simulado. */
const base = {
  orgId: "fixture",
  messageId: "msg-123456",
  now: 1_800_000_000_000,
  canWrite: true,
  policy: ["marketing.read", "marketing.generate"],
  pending: null as MarketingPending | null,
};
const URL_DOSSIE = "https://staging.imobpro.ia.br/c/tok123";
const URL_PDF = "https://staging.imobpro.ia.br/c/tok123/documento";

beforeEach(() => {
  vi.stubEnv("MAX_ROLLOUT_ORGS", JSON.stringify({ fixture: ["marketing"] }));
  vi.stubEnv("MAX_MARKETING", "true");
  vi.stubEnv("CONTRACTMAKER_API_URL", "https://staging.imobpro.ia.br");
});
afterEach(() => vi.unstubAllEnvs());

function cm(respostas: Record<string, unknown> = {}) {
  const calls: { verb: string; args: Record<string, unknown>; key?: string }[] = [];
  const action = vi.fn(async (verb: string, args: Record<string, unknown>, key?: string) => {
    calls.push({ verb, args, key });
    const r = respostas[verb];
    if (typeof r === "function") return (r as () => unknown)() as never;
    if (r !== undefined) return r as never;
    if (verb === "dossie.create") return { status: 200, body: { id: "dos-1", url: URL_DOSSIE, pdfUrl: URL_PDF } } as never;
    return null;
  });
  return { action, calls };
}
const passo = (c: ReturnType<typeof cm>, text: string, pending: MarketingPending | null = null, extra: Partial<typeof base> = {}) =>
  marketingStep({ ...base, ...extra, text, pending }, c.action);

describe("gatilho", () => {
  it.each([
    "dossiê",
    "dossie",
    "Dossiê",
    "Max, quero um dossiê",
    "gera meu dossiê pro Roberto",
    "me apresenta pro proprietário",
    "Me APRESENTA pro proprietário",
    "apresentação minha para o proprietário",
    "preciso de uma apresentacao minha pro proprietario",
  ])("%s abre o pedido de dossiê", (texto) => {
    expect(pedidoDeDossie(texto)).toBe("criar");
  });

  it.each(["meus dossiês", "quais dossiês eu tenho?", "mostra meus dossies", "quero ver meus dossiês", "meu dossiê foi aberto?"])(
    "%s lista",
    (texto) => {
      expect(pedidoDeDossie(texto)).toBe("listar");
    },
  );

  it.each([
    "crie uma arte para um imóvel da minha carteira",
    "crie um card educativo sobre visitas",
    "faça um estudo de mercado do Jardim",
    "monta um carrossel com o dossiê do imóvel",
    "não quero dossiê",
    "o que é um dossiê?",
    "me apresenta as propostas",
    "oi",
  ])("%s NÃO é do dossiê", (texto) => {
    expect(pedidoDeDossie(texto)).toBeNull();
  });

  it("não rouba o pedido de arte: o estúdio segue atendendo", async () => {
    const c = cm({ "marketing.draft_create": { status: 200, body: { id: "draft-1" } } });
    const r = await passo(c, "Crie um card educativo sobre visitas");
    expect(r?.event).toBe("studio_prepared");
    expect(c.calls.map((x) => x.verb)).toEqual(["marketing.draft_create"]);
  });

  it("fica atrás do rollout marketing: org sem ele não entra no fluxo e ouve que não está liberado", async () => {
    vi.stubEnv("MAX_ROLLOUT_ORGS", JSON.stringify({ fixture: [] }));
    const c = cm();
    expect(await passo(c, "dossiê")).toEqual({ reply: "O dossiê pelo WhatsApp ainda não está liberado nesta imobiliária.", pending: null, event: "marketing_not_enabled" });
    expect(await passo(c, "bom dia")).toBeNull();
    expect(c.calls).toEqual([]);
  });
});

describe("extração de nome, bairro e cidade", () => {
  it.each([
    ["dossiê pro Roberto e Helena no Jardim", { destinatarios: "Roberto e Helena", bairro: "Jardim" }],
    ["dossiê para Roberto e Helena, bairro Jardim, Santo André", { destinatarios: "Roberto e Helena", bairro: "Jardim", cidade: "Santo André" }],
    ["me faz um dossiê para o Roberto no Jardim Bela Vista em Santo André", { destinatarios: "Roberto", bairro: "Jardim Bela Vista", cidade: "Santo André" }],
    ["gera o dossiê do José da Silva na Vila Mariana", { destinatarios: "José da Silva", bairro: "Vila Mariana" }],
    ["dossiê pro proprietário Carlos", { destinatarios: "Carlos" }],
    ["dossiê pro proprietário", {}],
    ["me apresenta pro proprietário", {}],
    ["dossiê no Jardim", { bairro: "Jardim" }],
    ["dossiê", {}],
  ])("%s", (texto, esperado) => {
    expect(extrairCampos(texto, { gatilho: true })).toEqual(esperado);
  });

  it("a resposta solta é o nome (com título, caixa baixa e artigo)", () => {
    expect(extrairCampos("Roberto e Helena", { nomeNu: true })).toEqual({ destinatarios: "Roberto e Helena" });
    expect(extrairCampos("para o roberto e helena", { nomeNu: true })).toEqual({ destinatarios: "Roberto e Helena" });
    expect(extrairCampos("os proprietários", { nomeNu: true })).toEqual({});
    expect(extrairCampos("Roberto e Helena, no Jardim", { nomeNu: true })).toEqual({ destinatarios: "Roberto e Helena", bairro: "Jardim" });
  });
});

describe("pergunta uma coisa por vez", () => {
  it("resposta que parece desistência mas é nome ou bairro segue o fluxo", async () => {
    for (const nome of ["Para o Roberto", "Para Helena", "Naomi", "Nadia Cancelli"]) {
      const c = cm();
      const r1 = await passo(c, "dossiê");
      const r2 = await passo(c, nome, r1!.pending);
      expect(r2?.pending?.phase, nome).toBe("dossie_bairro");
    }
    for (const bairro of ["Paraíso", "Parada Inglesa", "Nações"]) {
      const c = cm();
      const r1 = await passo(c, "dossiê");
      const r2 = await passo(c, "Roberto e Helena", r1!.pending);
      const r3 = await passo(c, bairro, r2!.pending);
      expect(r3?.event, bairro).toBe("dossie_confirm");
    }
  });
  it("desistência dentro das perguntas cancela e nunca vira nome nem bairro", async () => {
    for (const frase of ["não, é de documentos do inventário", "esquece isso", "não era isso", "mudei de ideia", "desisto", "pode cancelar", "na verdade não", "para"]) {
      const c = cm();
      const r1 = await passo(c, "dossiê");
      const r2 = await passo(c, "Roberto e Helena", r1!.pending);
      expect(desvioDoDossie(r2!.pending, frase, base.now)).toBeNull();
      const r3 = await passo(c, frase, r2!.pending);
      expect(r3?.event).toBe("dossie_cancelled");
      expect(r3?.pending ?? null).toBeNull();
      const r4 = await passo(c, frase, r1!.pending);
      expect(r4?.event).toBe("dossie_cancelled");
    }
  });
  it("sem dado nenhum: primeiro o nome, depois o bairro, depois confirma; nada é criado antes do sim", async () => {
    const c = cm();
    const r1 = await passo(c, "dossiê");
    expect(r1?.reply).toBe("Para quem é o dossiê? Me diga o nome do proprietário (ou dos proprietários).");
    expect(r1?.pending?.phase).toBe("dossie_destinatarios");
    const r2 = await passo(c, "Roberto e Helena", r1!.pending);
    expect(r2?.reply).toBe("Em qual bairro fica o imóvel dele?");
    expect(r2?.pending?.phase).toBe("dossie_bairro");
    expect(r2?.pending?.dossie).toEqual({ destinatarios: "Roberto e Helena" });
    const r3 = await passo(c, "Jardim, Santo André", r2!.pending);
    expect(r3?.event).toBe("dossie_confirm");
    expect(r3?.reply).toContain("Vou gerar seu dossiê para Roberto e Helena, no Jardim, Santo André. Posso gerar?");
    expect(r3?.pending?.dossie).toEqual({ destinatarios: "Roberto e Helena", bairro: "Jardim", cidade: "Santo André" });
    expect(c.calls).toEqual([]);
  });

  it("o pedido já traz nome e bairro: vai direto à confirmação", async () => {
    const c = cm();
    const r = await passo(c, "dossiê pro Roberto e Helena no Jardim");
    expect(r?.event).toBe("dossie_confirm");
    expect(r?.reply).toContain("Vou gerar seu dossiê para Roberto e Helena, no Jardim. Posso gerar?");
    expect(c.calls).toEqual([]);
  });

  it("o pedido só traz o nome: pergunta só o bairro", async () => {
    const c = cm();
    const r = await passo(c, "dossiê pro Roberto e Helena");
    expect(r?.reply).toBe("Em qual bairro fica o imóvel dele?");
    expect(r?.pending?.dossie).toEqual({ destinatarios: "Roberto e Helena" });
  });

  it("nome e bairro juntos na resposta valem", async () => {
    const c = cm();
    const r1 = await passo(c, "me apresenta pro proprietário");
    expect(r1?.reply).toContain("Para quem é o dossiê?");
    const r2 = await passo(c, "Roberto e Helena, no Jardim", r1!.pending);
    expect(r2?.event).toBe("dossie_confirm");
  });

  it("resposta que não é nome nem bairro repete a pergunta, sem avançar", async () => {
    const c = cm();
    const r1 = await passo(c, "dossiê");
    const r2 = await passo(c, "ok", r1!.pending);
    expect(r2?.reply).toBe("Para quem é o dossiê? Me diga o nome do proprietário (ou dos proprietários).");
    expect(r2?.pending?.phase).toBe("dossie_destinatarios");
    const r3 = await passo(c, "Roberto", r2!.pending);
    const r4 = await passo(c, "oi", r3!.pending);
    expect(r4?.reply).toBe("Em qual bairro fica o imóvel dele?");
  });

  it("sem permissão de marketing.generate não pergunta nada", async () => {
    const c = cm();
    const r = await passo(c, "dossiê", null, { policy: ["marketing.read"] });
    expect(r?.reply).toBe("Dossiê não está liberado para você.");
    expect(r?.pending).toBeNull();
  });

  it("sem escrita (não é usuário) não abre o fluxo", async () => {
    const c = cm();
    const r = await passo(c, "dossiê", null, { canWrite: false });
    expect(r?.reply).toBe("Dossiê não está liberado para você.");
    expect(c.calls).toEqual([]);
  });
});

describe("confirmação", () => {
  it("com botão: Gerar e Cancelar (op:gerar, op:cancelar); sem botão, texto numerado", async () => {
    const c = cm();
    const r = await passo(c, "dossiê pro Roberto e Helena no Jardim");
    expect(r?.saidas).toHaveLength(1);
    const s = r!.saidas![0];
    expect(s.tipo).toBe("botoes");
    if (s.tipo !== "botoes") return;
    expect(s.corpo).toBe("Vou gerar seu dossiê para Roberto e Helena, no Jardim. Posso gerar?");
    expect(s.opcoes).toEqual([
      { id: "op:gerar", titulo: "Gerar" },
      { id: "op:cancelar", titulo: "Cancelar" },
    ]);
    expect(s.semBotao).toBe(`${s.corpo}\nResponda 1 para gerar ou 2 para cancelar.`);
    expect(r!.reply).toBe(s.semBotao);

    const meta = planejarSaidas(r!.saidas!, { interactive: true, images: true, documents: true });
    expect(meta[0]).toMatchObject({ via: "texto", interativo: { tipo: "botoes", opcoes: s.opcoes } });
    const newton = planejarSaidas(r!.saidas!, { interactive: false, images: false, documents: false });
    expect(newton).toEqual([{ via: "texto", corpo: s.semBotao }]);
  });

  it.each(["1", "gerar", "sim", "pode gerar", "Sim, pode gerar!", "ok"])("%s gera, com a chave do messageId", async (resposta) => {
    const c = cm();
    const r1 = await passo(c, "dossiê pro Roberto e Helena no Jardim");
    const r2 = await passo(c, resposta, r1!.pending, { messageId: "msg-confirma" });
    expect(c.calls).toEqual([
      { verb: "dossie.create", args: { destinatarios: "Roberto e Helena", bairro: "Jardim" }, key: "msg-confirma" },
    ]);
    expect(r2?.event).toBe("dossie_created");
    expect(r2?.pending).toBeNull();
    expect(r2?.reply).toBe(
      `Pronto, seu dossiê para Roberto e Helena está no ar:\n${URL_DOSSIE}\n\nPDF para enviar: ${URL_PDF}\n\nVocê vê em Meu perfil quando ele for aberto.`,
    );
  });

  it("leva a cidade quando veio", async () => {
    const c = cm();
    const r1 = await passo(c, "dossiê para Roberto e Helena, bairro Jardim, Santo André");
    await passo(c, "gerar", r1!.pending);
    expect(c.calls[0].args).toEqual({ destinatarios: "Roberto e Helena", bairro: "Jardim", cidade: "Santo André" });
  });

  it.each(["2", "cancelar", "não", "cancela"])("%s cancela sem chamar o CM", async (resposta) => {
    const c = cm();
    const r1 = await passo(c, "dossiê pro Roberto e Helena no Jardim");
    const r2 = await passo(c, resposta, r1!.pending);
    expect(r2?.event).toBe("dossie_cancelled");
    expect(r2?.pending).toBeNull();
    expect(c.calls).toEqual([]);
  });

  it("conversa curta na confirmação repete a pergunta com a pendência viva", async () => {
    const c = cm();
    const r1 = await passo(c, "dossiê pro Roberto e Helena no Jardim");
    const r2 = await passo(c, "oi", r1!.pending);
    expect(r2?.event).toBe("dossie_confirm_retry");
    expect(r2?.pending?.phase).toBe("dossie_confirmacao");
  });

  it("etapa vencida: não gera e avisa", async () => {
    const c = cm();
    const r1 = await passo(c, "dossiê pro Roberto e Helena no Jardim");
    const r2 = await passo(c, "1", r1!.pending, { now: base.now + 11 * 60000 });
    expect(r2?.event).toBe("dossie_expired");
    expect(c.calls).toEqual([]);
  });

  it("o mesmo 'sim' reenviado (retentativa do mesmo turno) reaproveita a chave; sem resposta guarda a chave", async () => {
    let n = 0;
    const c = cm({
      "dossie.create": () => (n++ === 0 ? null : { status: 200, body: { id: "dos-1", url: URL_DOSSIE, pdfUrl: URL_PDF } }),
    });
    const r1 = await passo(c, "dossiê pro Roberto e Helena no Jardim");
    const falha = await passo(c, "1", r1!.pending, { messageId: "msg-A" });
    expect(falha?.reply).toBe(
      "Não consegui gerar o dossiê agora. Tente de novo ou gere em Meu perfil.\nResponda 1 para tentar de novo ou 2 para cancelar.",
    );
    expect(falha?.pending?.phase).toBe("dossie_confirmacao");
    const ok = await passo(c, "1", falha!.pending, { messageId: "msg-B" });
    expect(ok?.event).toBe("dossie_created");
    expect(c.calls.map((x) => x.key)).toEqual(["msg-A", "msg-A"]);
  });
});

describe("erros em português claro, sem código", () => {
  async function gerarCom(resposta: unknown) {
    const c = cm({ "dossie.create": resposta });
    const r1 = await passo(c, "dossiê pro Roberto e Helena no Jardim");
    return passo(c, "1", r1!.pending, { messageId: "msg-confirma-409" });
  }

  it("403 da plataforma: sem permissão", async () => {
    const r = await gerarCom({ status: 403, body: { error: "Forbidden", reason: "politica_nao_concede" } });
    expect(r?.reply).toBe("Dossiê não está liberado para você.");
    expect(r?.pending).toBeNull();
    expect(r?.reply).not.toMatch(/politica|forbidden/i);
  });

  it("limite (409) e validação: repassa a mensagem da plataforma, sem link nem travessão", async () => {
    const r = await gerarCom({
      status: 409,
      body: { error: "limite", message: "Você chegou ao limite de dossiês \u2014 arquive os que não usa mais. https://x.com/y" },
    });
    expect(r?.reply).toBe("Você chegou ao limite de dossiês, arquive os que não usa mais.");
    expect(r?.reply).not.toContain("\u2014");
    expect(r?.reply).not.toContain("https://");
    // Limite: tentar de novo não muda nada; encerra sem oferecer "1".
    expect(r?.pending ?? null).toBeNull();
  });

  it("409 que não é limite (execução em andamento): não vira segunda criação, a pendência volta com a chave", async () => {
    const r = await gerarCom({ status: 409, body: { error: "em_andamento", message: "O dossiê ainda está sendo gerado." } });
    expect(r?.reply).toBe("O dossiê ainda está sendo gerado.\nResponda 1 para tentar de novo ou 2 para cancelar.");
    expect(r?.pending?.phase).toBe("dossie_confirmacao");
    expect(r?.pending?.dossie?.chave).toBe("msg-confirma-409");
  });

  it("validação (400) sem mensagem e perfil sem dados: texto padrão", async () => {
    expect((await gerarCom({ status: 400, body: { error: "invalid_args", issues: {} } }))?.reply).toBe(
      "Não consegui gerar o dossiê agora. Tente de novo ou gere em Meu perfil.",
    );
    expect((await gerarCom({ status: 404, body: { error: "nao_encontrado" } }))?.reply).toBe(
      "Não consegui gerar o dossiê agora. Tente de novo ou gere em Meu perfil.",
    );
  });

  it("modo simulação (409 simulation_effect_denied): o texto padrão do estúdio, sem criar nada", async () => {
    const r = await gerarCom({ status: 409, body: { error: "simulation_effect_denied", simulated: true } });
    expect(r?.reply).toBe("Não consegui gerar o dossiê agora. Tente de novo ou gere em Meu perfil.");
    expect(r?.pending).toBeNull();
  });

  it("resposta sem link válido não afirma que gerou", async () => {
    const r = await gerarCom({ status: 200, body: { id: "dos-1", url: "javascript:alert(1)", pdfUrl: URL_PDF } });
    expect(r?.event).toBe("dossie_create_failed");
    expect(r?.reply).not.toContain("está no ar");
  });
});

describe("meus dossiês", () => {
  const dossies = {
    status: 200,
    body: {
      dossies: [
        { id: "1", destinatarios: "Roberto e Helena", bairro: "Jardim", cidade: "Santo André", url: URL_DOSSIE, pdfUrl: URL_PDF, criadoEm: "2026-12-20T10:00:00.000Z", abertoEm: "2026-12-23T15:00:00.000Z" },
        { id: "2", destinatarios: "Carlos", bairro: "Centro", cidade: null, url: "https://staging.imobpro.ia.br/c/outro", pdfUrl: URL_PDF, criadoEm: "2026-12-21T10:00:00.000Z", abertoEm: null },
      ],
    },
  };

  it("lista com data de abertura e link, sem criar nada", async () => {
    const c = cm({ "dossie.list": dossies });
    const r = await passo(c, "meus dossiês");
    expect(c.calls).toEqual([{ verb: "dossie.list", args: {}, key: undefined }]);
    expect(r?.reply).toBe(
      `Seus últimos dossiês:\n\nRoberto e Helena · Jardim · aberto em 23/12\n${URL_DOSSIE}\n\nCarlos · Centro · ainda não aberto\nhttps://staging.imobpro.ia.br/c/outro`,
    );
    expect(r?.pending).toBeNull();
  });

  it("no máximo 5", async () => {
    const muitos = { status: 200, body: { dossies: Array.from({ length: 8 }, (_, i) => ({ id: String(i), destinatarios: `P${i}`, bairro: "B", url: URL_DOSSIE, abertoEm: null })) } };
    const r = await passo(cm({ "dossie.list": muitos }), "quais dossiês");
    expect(r?.reply.match(/ainda não aberto/g)).toHaveLength(5);
  });

  it("vazio, erro e sem permissão", async () => {
    expect((await passo(cm({ "dossie.list": { status: 200, body: { dossies: [] } } }), "meus dossiês"))?.reply).toContain("ainda não gerou nenhum dossiê");
    expect((await passo(cm({ "dossie.list": null }), "meus dossiês"))?.reply).toContain("Não consegui consultar seus dossiês");
    expect((await passo(cm({ "dossie.list": { status: 403, body: { error: "Forbidden" } } }), "meus dossiês"))?.reply).toBe("Dossiê não está liberado para você.");
    expect((await passo(cm(), "meus dossiês", null, { policy: [] }))?.reply).toBe("Dossiê não está liberado para você.");
  });
});

describe("a pendência não prende a conversa", () => {
  const pend = (fase: "dossie_destinatarios" | "dossie_bairro" | "dossie_confirmacao"): MarketingPending => ({
    phase: fase,
    dossie: { destinatarios: "Roberto" },
    summary: "",
    briefId: "",
    confirmationDigest: "",
    expiresAt: base.now + 60000,
  });

  it("outro assunto solta a pendência; resposta, comando e novo pedido de dossiê ficam", () => {
    expect(desvioDoDossie(pend("dossie_destinatarios"), "como estão minhas atividades?", base.now)).toBe("outro");
    expect(desvioDoDossie(pend("dossie_destinatarios"), "quero ver meus negócios", base.now)).toBe("outro");
    expect(desvioDoDossie(pend("dossie_bairro"), "mostra a proposta 1234", base.now)).toBe("outro");
    expect(desvioDoDossie(pend("dossie_confirmacao"), "me manda o contrato do Pedro", base.now)).toBe("outro");
    expect(desvioDoDossie(pend("dossie_destinatarios"), "Roberto e Helena", base.now)).toBeNull();
    expect(desvioDoDossie(pend("dossie_bairro"), "no Jardim, Santo André", base.now)).toBeNull();
    expect(desvioDoDossie(pend("dossie_confirmacao"), "2", base.now)).toBeNull();
    expect(desvioDoDossie(pend("dossie_confirmacao"), "sim", base.now)).toBeNull();
    expect(desvioDoDossie(pend("dossie_confirmacao"), "meus dossiês", base.now)).toBeNull();
    expect(desvioDoDossie(pend("dossie_bairro"), "dossiê pro Carlos no Centro", base.now)).toBeNull();
  });

  it("vencida: comando ainda responde 'venceu'; qualquer outro texto solta", () => {
    const venc = { ...pend("dossie_confirmacao"), expiresAt: base.now - 1 };
    expect(desvioDoDossie(venc, "sim", base.now)).toBeNull();
    expect(desvioDoDossie(venc, "como estão minhas atividades?", base.now)).toBe("vencida");
    expect(desvioDoDossie(null, "sim", base.now)).toBeNull();
  });

  it("o passo devolve null (turno segue o caminho normal) para texto de outro assunto", async () => {
    const c = cm();
    const r = await passo(c, "como estão minhas atividades?", pend("dossie_destinatarios"));
    expect(r).toBeNull();
    expect(c.calls).toEqual([]);
  });

  it("pedido novo de dossiê no meio da pendência recomeça com o que vier nele", async () => {
    const c = cm();
    const r = await passo(c, "dossiê pro Carlos no Centro", pend("dossie_confirmacao"));
    expect(r?.event).toBe("dossie_confirm");
    expect(r?.pending?.dossie).toEqual({ destinatarios: "Carlos", bairro: "Centro" });
  });

  it("não perde o acompanhamento de uma peça ao listar ou ser negado", async () => {
    const tracking: MarketingPending = { phase: "tracking", jobId: "job-1", summary: "", briefId: "", confirmationDigest: "", expiresAt: base.now + 1000 };
    const c = cm({ "dossie.list": { status: 200, body: { dossies: [] } } });
    expect((await passo(c, "meus dossiês", tracking))?.pending).toBe(tracking);
    expect((await passo(c, "dossiê", tracking, { policy: [] }))?.pending).toBe(tracking);
  });
});

describe("texto ao usuário", () => {
  it("nenhuma resposta do fluxo leva travessão", async () => {
    const c = cm();
    const respostas: string[] = [];
    const r1 = await passo(c, "dossiê");
    const r2 = await passo(c, "João \u2014 da Silva", r1!.pending);
    const r3 = await passo(c, "Jardim", r2!.pending);
    const r4 = await passo(c, "1", r3!.pending);
    respostas.push(r1!.reply, r2!.reply, r3!.reply, r4!.reply);
    for (const t of respostas) expect(t).not.toMatch(/[\u2014\u2013]/);
  });
});

describe("catálogo: atrás do rollout marketing, sem capability nova", () => {
  it("verbos existem e usam marketing.generate (escrita) e marketing.read (leitura)", () => {
    expect(VERBOS_DE_ACAO).toContain("dossie.create");
    expect(VERBOS_DE_ACAO).toContain("dossie.list");
    const tools = catalog("fixture").tools;
    const criar = tools.find((t) => t.id === "dossie.create")!;
    const listar = tools.find((t) => t.id === "dossie.list")!;
    expect(criar).toMatchObject({ permission: "marketing.generate", effect: "write", flag: "MAX_MARKETING", enabled: true });
    expect(listar).toMatchObject({ permission: "marketing.read", effect: "read", flag: "MAX_MARKETING", enabled: true });
  });

  it("org fora do rollout: desligados", () => {
    const tools = catalog("outra-org").tools;
    expect(tools.find((t) => t.id === "dossie.create")?.enabled).toBe(false);
    expect(tools.find((t) => t.id === "dossie.list")?.enabled).toBe(false);
  });
});

describe("revisão: gatilho estreito (não rouba crédito, captação, documentos)", () => {
  it.each([
    "quero meu dossiê",
    "gera meu dossiê",
    "faz um dossiê pro Roberto e Helena no Jardim",
    "dossiê do corretor",
    "dossiê para o proprietário",
    "dossiê pra proprietária Ana",
    "me apresenta pro proprietário",
    "apresentação minha para o proprietário",
  ])("%s abre", (texto) => {
    expect(pedidoDeDossie(texto)).toBe("criar");
  });
  it("meus dossiês lista", () => expect(pedidoDeDossie("meus dossiês")).toBe("listar"));

  it.each([
    "me manda o dossiê do imóvel da rua Bahia",
    "dossiê de crédito do comprador",
    "anexa o dossiê na captação",
    "o dossiê do cliente João tá pronto?",
    "dossiê de documentos",
    "dossiê da venda",
    "dossiê do contrato",
    "o dossiê do João tá pronto?",
    "envia o dossiê pro banco",
    "meus dossiês de crédito",
  ])("%s NÃO abre", (texto) => {
    expect(pedidoDeDossie(texto)).toBeNull();
  });

  it("o passo devolve null (caminho normal) para dossiê de outro assunto", async () => {
    const c = cm();
    expect(await passo(c, "dossiê de crédito do comprador")).toBeNull();
    expect(await passo(c, "anexa o dossiê na captação")).toBeNull();
    expect(c.calls).toEqual([]);
  });
});

describe("revisão: acompanhamento de peça (tracking) não se perde", () => {
  const tracking: MarketingPending = { phase: "tracking", jobId: "job-1", summary: "", briefId: "", confirmationDigest: "", expiresAt: base.now + 3_600_000 };

  it("criar dossiê guarda o tracking e devolve o MESMO objeto ao gerar, cancelar ou vencer", async () => {
    const c = cm();
    const r1 = await passo(c, "dossiê pro Roberto e Helena no Jardim", tracking);
    expect(r1?.event).toBe("dossie_confirm");
    expect(r1?.pending?.dossie?.retomar).toBe(tracking);
    expect((await passo(c, "1", r1!.pending))?.pending).toBe(tracking);
    expect((await passo(c, "2", r1!.pending))?.pending).toBe(tracking);
    expect((await passo(c, "1", r1!.pending, { now: base.now + 11 * 60000 }))?.pending).toBe(tracking);
    expect(acompanhamentoGuardado(r1!.pending)).toBe(tracking);
  });

  it("o tracking sobrevive às perguntas e a um pedido refeito no meio", async () => {
    const c = cm();
    const r1 = await passo(c, "dossiê", tracking);
    const r2 = await passo(c, "Roberto", r1!.pending);
    expect(r2?.pending?.dossie?.retomar).toBe(tracking);
    const r3 = await passo(c, "dossiê pro Carlos no Centro", r2!.pending);
    expect(r3?.pending?.dossie?.retomar).toBe(tracking);
  });

  it("acompanhamentoGuardado: só devolve de pendência do dossiê", () => {
    expect(acompanhamentoGuardado(tracking)).toBeNull();
    expect(acompanhamentoGuardado(null)).toBeNull();
  });
});

describe("revisão: URLs e texto da plataforma", () => {
  async function gerarCom(resposta: unknown) {
    const c = cm({ "dossie.create": resposta });
    const r1 = await passo(c, "dossiê pro Roberto e Helena no Jardim");
    return passo(c, "1", r1!.pending);
  }
  it.each([
    ["http (sem TLS)", "http://staging.imobpro.ia.br/c/tok"],
    ["host de fora", "https://evil.example.com/c/tok"],
    ["credencial na URL", "https://user:pw@staging.imobpro.ia.br/c/tok"],
    ["host parecido", "https://staging.imobpro.ia.br.evil.com/c/tok"],
  ])("url com %s não afirma que gerou", async (_n, url) => {
    const r = await gerarCom({ status: 200, body: { id: "dos-1", url, pdfUrl: URL_PDF } });
    expect(r?.event).toBe("dossie_create_failed");
    expect(r?.reply).not.toContain("está no ar");
  });
  it("pdfUrl fora da origem some, o link do dossiê fica", async () => {
    const r = await gerarCom({ status: 200, body: { id: "dos-1", url: URL_DOSSIE, pdfUrl: "http://evil.example.com/x.pdf" } });
    expect(r?.event).toBe("dossie_created");
    expect(r?.reply).toContain(URL_DOSSIE);
    expect(r?.reply).not.toContain("evil");
    expect(r?.reply).not.toContain("PDF para enviar");
  });
  it("listagem: só https da plataforma, e links dentro de destinatarios/bairro saem", async () => {
    const dossies = {
      status: 200,
      body: {
        dossies: [
          { id: "1", destinatarios: "Ana www.golpe.com/x", bairro: "Centro https://golpe.com/y", url: URL_DOSSIE, abertoEm: null },
          { id: "2", destinatarios: "Bia", bairro: "golpe.com.br/oferta", url: "http://staging.imobpro.ia.br/c/a", abertoEm: null },
          { id: "3", destinatarios: "Caio", bairro: "Sul", url: "https://outro.example.com/c/a", abertoEm: null },
          { id: "4", destinatarios: "www.so-link.com", bairro: "Sul", url: URL_DOSSIE, abertoEm: null },
        ],
      },
    };
    const r = await passo(cm({ "dossie.list": dossies }), "meus dossiês");
    expect(r?.reply).toBe(`Seus últimos dossiês:\n\nAna · Centro · ainda não aberto\n${URL_DOSSIE}`);
  });
  it("mensagem da plataforma: www e domínio nu também saem", async () => {
    const r = await gerarCom({ status: 400, body: { message: "Revise o nome, veja www.golpe.com ou golpe.com.br/x agora." } });
    expect(r?.reply).not.toMatch(/golpe/);
  });
});

describe("revisão: idempotência entre pedidos", () => {
  const ok = { status: 200, body: { id: "dos-1", url: URL_DOSSIE, pdfUrl: URL_PDF } };
  const PEDIDO = "dossiê pro Roberto e Helena no Jardim";

  it("falha 5xx e pedido novo com os MESMOS dados reusa a chave guardada", async () => {
    let n = 0;
    const c = cm({ "dossie.create": () => (n++ === 0 ? { status: 503, body: {} } : ok) });
    const r1 = await passo(c, PEDIDO);
    const falha = await passo(c, "1", r1!.pending, { messageId: "msg-A" });
    expect(falha?.event).toBe("dossie_create_unconfirmed");
    const r2 = await passo(c, PEDIDO, falha!.pending, { messageId: "msg-B" });
    expect(r2?.pending?.dossie?.chave).toBe("msg-A");
    await passo(c, "1", r2!.pending, { messageId: "msg-C" });
    expect(c.calls.map((x) => x.key)).toEqual(["msg-A", "msg-A"]);
  });

  it("dados diferentes ou pendência vencida: chave nova", async () => {
    const c = cm({ "dossie.create": () => null });
    const r1 = await passo(c, PEDIDO);
    const falha = await passo(c, "1", r1!.pending, { messageId: "msg-A" });
    const outro = await passo(c, "dossiê pro Carlos no Centro", falha!.pending);
    expect(outro?.pending?.dossie?.chave).toBeUndefined();
    const vencida = await passo(c, PEDIDO, falha!.pending, { now: base.now + 11 * 60000 });
    expect(vencida?.pending?.dossie?.chave).toBeUndefined();
  });

  it("mudar o nome no meio descarta a chave (dados diferentes nunca herdam a chave)", async () => {
    const c = cm({ "dossie.create": () => null });
    const r1 = await passo(c, PEDIDO);
    const falha = await passo(c, "1", r1!.pending, { messageId: "msg-A" });
    const r2 = await passo(c, "dossiê pro Roberto e Helena no Centro", falha!.pending);
    expect(r2?.pending?.dossie?.chave).toBeUndefined();
  });

  it("409 não gera segunda criação: reusa a chave; 4xx de validação limpa", async () => {
    const c = cm({ "dossie.create": { status: 409, body: { error: "em_andamento", message: "Já existe um dossiê em andamento." } } });
    const r1 = await passo(c, PEDIDO);
    const conf = await passo(c, "1", r1!.pending, { messageId: "msg-A" });
    expect(conf?.event).toBe("dossie_create_conflict");
    const r2 = await passo(c, PEDIDO, conf!.pending, { messageId: "msg-B" });
    await passo(c, "1", r2!.pending, { messageId: "msg-C" });
    expect(c.calls.map((x) => x.key)).toEqual(["msg-A", "msg-A"]);

    const v = cm({ "dossie.create": { status: 400, body: { error: "invalid_args" } } });
    const q1 = await passo(v, PEDIDO);
    const falha = await passo(v, "1", q1!.pending, { messageId: "msg-A" });
    expect(falha?.pending).toBeNull();
  });
});
