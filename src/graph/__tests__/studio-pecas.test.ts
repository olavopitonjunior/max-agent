import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { marketingStep, type MarketingPending } from "../marketing";
import { desvioDoEstudio, soltaPendenciaDoEstudio } from "../studio-drafts";
import { planejarSaidas } from "@/lib/transport/saidas";

/**
 * As peças novas do estúdio (par do Contractmaker). O Max CRIA três: resultados, recrutamento e depoimento. Visita
 * aberta e lançamento só se criam no estúdio (frase fixa). Passos determinísticos, sem modelo: o `action` é o CM
 * simulado. Toda escrita é proposta + "sim" claro; a pendência nunca prende a conversa.
 */
const AGORA = Date.UTC(2026, 11, 27, 15, 0, 0); // domingo, 27/12/2026, 12h em São Paulo
const base = {
  orgId: "fixture",
  messageId: "msg-123456",
  now: AGORA,
  canWrite: true,
  policy: ["marketing.read", "marketing.generate"],
  pending: null as MarketingPending | null,
};
const img = (t: string) => `https://staging.imobpro.ia.br/api/public/max-documento?t=${t}.assinatura`;
const STUDIO = "https://staging.imobpro.ia.br/marketing?draft=draft-1";

beforeEach(() => {
  vi.stubEnv("MAX_ROLLOUT_ORGS", JSON.stringify({ fixture: ["marketing"] }));
  vi.stubEnv("MAX_MARKETING", "true");
  vi.stubEnv("CONTRACTMAKER_API_URL", "https://staging.imobpro.ia.br");
});
afterEach(() => vi.unstubAllEnvs());

type Resp = { status: number; body: Record<string, unknown> } | null;
function cm(respostas: Record<string, unknown> = {}) {
  const calls: { verb: string; args: Record<string, unknown>; key?: string }[] = [];
  const action = vi.fn(async (verb: string, args: Record<string, unknown>, key?: string) => {
    calls.push({ verb, args, key });
    const r = respostas[verb];
    if (typeof r === "function") return (r as () => unknown)() as never;
    if (r !== undefined) return r as never;
    if (verb === "property.list")
      return {
        status: 200,
        body: {
          items: [
            { id: "prop-1", tipo: "Apartamento", bairro: "Centro", cidade: "São Paulo", finalidade: "venda" },
            { id: "prop-2", tipo: "Casa", bairro: "Jardins", cidade: "São Paulo", finalidade: "venda" },
          ],
        },
      } as Resp as never;
    if (verb === "marketing.draft_create") return { status: 200, body: { id: "draft-1", version: 1, format: "card" } } as never;
    return null;
  });
  return { action, calls };
}
const diga = (c: ReturnType<typeof cm>, text: string, pending: MarketingPending | null, messageId = "msg-123456") =>
  marketingStep({ ...base, text, messageId, pending }, c.action);
const verbos = (c: ReturnType<typeof cm>) => c.calls.map((x) => x.verb);
const chamada = (c: ReturnType<typeof cm>, verbo: string) => c.calls.find((x) => x.verb === verbo);

const folha = (items: Record<string, unknown>[], recommended = 1) => ({
  status: 200,
  body: { outcome: "proposals", id: "draft-1", version: 2, sheetUrl: img("folha0001"), recommended, items, studioPath: "/marketing?draft=draft-1" },
});
const propResultados = folha([
  { n: 1, resultsDesign: "portrait", label: "Número grande e retrato", caption: "Legenda 1", reason: "O retrato aproxima.", token: "tok-1" },
  { n: 2, resultsDesign: "numbers", label: "Quatro números", caption: "Legenda 2", reason: "Mostra o conjunto.", token: "tok-2" },
]);
const propFotos = folha(
  [1, 2, 3].map((n) => ({ n, photoIndex: n - 1, label: `Foto ${n}`, caption: `Legenda ${n}`, reason: `Motivo da foto ${n}.`, token: `tok-${n}` })),
);
const propTrechos = folha(
  [
    "Atendimento excelente do início ao fim",
    "Achei a casa dos meus sonhos com a ajuda dele",
    "Venda rápida e sem dor de cabeça",
  ].map((quote, i) => ({ n: i + 1, label: "Trecho do depoimento", quote, caption: `Legenda ${i + 1}`, reason: "Trecho forte.", token: `tok-${i + 1}` })),
);
const propFrases = folha(
  [
    ["marca_metodo_time", "Marca forte, método e um time do seu lado."],
    ["autonomia", "Autonomia para trabalhar e apoio para crescer."],
    ["parceria", "Aqui, corretor trabalha em parceria."],
  ].map(([chave, phrase], i) => ({ n: i + 1, label: "Frase de recrutamento", recruitPhrase: chave, phrase, caption: `Legenda ${i + 1}`, reason: "Frase direta.", token: `tok-${i + 1}` })),
);
const apply = { status: 200, body: { id: "draft-1", version: 3, format: "card", studioPath: "/marketing?draft=draft-1", previewUrl: img("previa0001") } };

describe("resultados e recrutamento: sem imóvel, direto ao rascunho", () => {
  it("resultados: cria com layout results-card, sem imóvel e sem número inventado; propostas com Retrato e Números", async () => {
    const c = cm({ "marketing.draft_proposals": propResultados });
    const e = await diga(c, "Crie um card com meus resultados", null);
    expect(c.calls).toEqual([]); // proposta + confirmação: nada é criado antes do "sim"
    expect(e?.event).toBe("studio_peca_confirm");
    expect(e?.reply).toMatch(/resultados/);
    expect(e?.reply).toMatch(/sim/);
    expect(e?.reply).toMatch(/cancelar/);
    const r = await diga(c, "sim", e!.pending, "msg-sim");
    expect(verbos(c)).toEqual(["marketing.draft_create", "marketing.draft_proposals"]);
    expect(c.calls[0]).toEqual({
      verb: "marketing.draft_create",
      args: { brief: "Crie um card com meus resultados", format: "card", layout: "results-card" },
      key: "msg-sim",
    });
    expect(c.calls[1].args).toEqual({ draftId: "draft-1", instruction: "Crie um card com meus resultados" });
    expect(r?.event).toBe("studio_proposals");
    const s = r!.saidas![0];
    expect(s.tipo === "botoes" && s.opcoes).toEqual([
      { id: "op:1", titulo: "1 · Retrato" },
      { id: "op:2", titulo: "2 · Números" },
    ]);
    expect(s.tipo === "botoes" && s.semBotao).toContain("Responda 1 ou 2.");
    expect(r?.pending).toMatchObject({ phase: "studio_proposals", draftId: "draft-1", tokens: ["tok-1", "tok-2"], peca: "results-card" });
  });

  it("resultados com menos de 3 vendas: repassa o motivo da plataforma, sem propostas e sem pendência", async () => {
    const motivo = "Você precisa de pelo menos 3 vendas nos últimos 12 meses para esta peça.";
    const c = cm({ "marketing.draft_create": { status: 422, body: { error: "resultados_vendas_insuficientes", message: motivo } } });
    const e = await diga(c, "Crie um card com meus resultados", null);
    const r = await diga(c, "sim", e!.pending);
    expect(r?.reply).toBe(motivo);
    expect(r?.pending).toBeNull();
    expect(verbos(c)).toEqual(["marketing.draft_create"]);
  });

  it("recrutamento: o Max NUNCA manda recruitPhrase (a frase sai da proposta); propostas mostram as frases do catálogo", async () => {
    const c = cm({ "marketing.draft_proposals": propFrases });
    const e = await diga(c, "Crie uma peça de recrutamento de corretores", null);
    expect(c.calls).toEqual([]);
    expect(e?.event).toBe("studio_peca_confirm");
    const r = await diga(c, "sim", e!.pending);
    expect(c.calls[0].args).toEqual({ brief: "Crie uma peça de recrutamento de corretores", format: "card", layout: "recruit-card" });
    expect(c.calls[0].args).not.toHaveProperty("recruitPhrase");
    expect(r?.reply).toContain("Marca forte, método e um time do seu lado.");
    expect(r?.reply).toContain("Autonomia para trabalhar e apoio para crescer.");
    const s = r!.saidas![0];
    expect(s.tipo === "botoes" && s.opcoes.map((o) => o.titulo)).toEqual(["1 · Marca forte…", "2 · Autonomia para…", "3 · Aqui, corretor…"]);
    expect(JSON.stringify(r?.pending)).not.toContain("recruitPhrase");
  });

  it("recrutamento só para a gestão (403): mostra o motivo, não segue e não guarda pendência", async () => {
    const motivo = "O recrutamento é só para gerentes e donos da imobiliária.";
    const c = cm({ "marketing.draft_create": { status: 403, body: { error: "recrutamento_so_gestao", message: motivo } } });
    const e = await diga(c, "Crie uma peça de recrutamento", null);
    const r = await diga(c, "sim", e!.pending);
    expect(r?.reply).toBe(motivo);
    expect(r?.pending).toBeNull();
    expect(verbos(c)).toEqual(["marketing.draft_create"]);
  });

  it("peça geral continua geral: card educativo sobre resultados do mercado NÃO manda layout", async () => {
    const c = cm();
    await diga(c, "Crie um card educativo sobre resultados do mercado", null);
    expect(c.calls[0].args).not.toHaveProperty("layout");
  });
});

describe("as propostas se diferenciam pelo nome do botão e pelo texto", () => {
  const monta = async (pedido: string, items: Record<string, unknown>[]) => {
    const c = cm({ "marketing.draft_proposals": folha(items.map((it, i) => ({ n: i + 1, reason: "Motivo.", token: `tok-${i + 1}`, ...it }))) });
    const e = await diga(c, pedido, null);
    const r = await diga(c, "sim", e!.pending);
    const s = r!.saidas![0];
    if (s.tipo !== "botoes") throw new Error("esperava botões");
    return { corpo: s.corpo, titulos: s.opcoes.map((o) => o.titulo), ids: s.opcoes.map((o) => o.id) };
  };
  const RESULTADOS = "Crie um card com meus resultados";
  const numeros = (caption: string) => ({ resultsDesign: "numbers", label: "Quatro números", caption });

  it("resultados com o mesmo desenho: o que muda é a legenda (a linha em comum e a hashtag não contam)", async () => {
    const r = await monta(RESULTADOS, [
      numeros("Meus números do ano.\nQuer vender também? Fale comigo.\n#vendas"),
      numeros("Meus números do ano.\nObrigada a cada cliente! ❤️\n#casa"),
      numeros("Meus números do ano.\n🏡 Seu imóvel pode ser o próximo."),
    ]);
    expect(r.titulos).toEqual(["1 · Quer vender…", "2 · Obrigada a cada…", "3 · Seu imóvel pode…"]);
    expect(r.ids).toEqual(["op:1", "op:2", "op:3"]);
    expect(r.corpo).toContain("\n1. Números · legenda: “Quer vender também?”");
    expect(r.corpo).not.toContain("#");
  });

  it("um desenho único guarda o nome; só os repetidos mudam", async () => {
    const r = await monta(RESULTADOS, [
      { resultsDesign: "portrait", label: "Retrato", caption: "Prazer." },
      numeros("Conte comigo."),
      numeros("Vamos conversar?"),
    ]);
    expect(r.titulos).toEqual(["1 · Retrato", "2 · Conte comigo", "3 · Vamos conversar"]);
    expect(r.corpo).toContain("\n1. Retrato\n2. Números · legenda");
  });

  it("começos iguais: o botão mostra onde os textos se separam", async () => {
    const r = await monta(RESULTADOS, [
      numeros("Vendi três imóveis neste ano com dedicação"),
      numeros("Vendi três imóveis neste ano com parceria"),
    ]);
    expect(r.titulos).toEqual(["1 · dedicação", "2 · parceria"]);
    const tres = await monta(RESULTADOS, [
      numeros("Vendi três imóveis neste ano com amor"),
      numeros("Vendi três imóveis neste ano com garra"),
      numeros("Vendi três imóveis em SP"),
    ]);
    expect(tres.titulos).toEqual(["1 · amor", "2 · garra", "3 · em SP"]);
  });

  it("legendas iguais ou ausentes: volta ao nome de sempre, sem quebrar", async () => {
    const r = await monta(RESULTADOS, [numeros("Igual."), numeros("Igual."), { resultsDesign: "numbers", label: "x" }]);
    expect(r.titulos).toEqual(["1 · Números", "2 · Números", "3 · Números"]);
  });

  it("recrutamento: o botão leva o começo da frase, nunca acima de 20 caracteres", async () => {
    const r = await monta("Crie uma peça de recrutamento de corretores", [
      { phrase: "Autonomia para trabalhar e apoio para crescer.", caption: "a" },
      { phrase: "Extraordinariamentelongapalavra", caption: "b" },
    ]);
    expect(r.titulos[0]).toBe("1 · Autonomia para…");
    for (const t of r.titulos) expect(Array.from(t).length).toBeLessThanOrEqual(20);
  });
});

describe("depoimento: só da lista, nunca cadastrado pelo WhatsApp", () => {
  const lista = {
    status: 200,
    body: {
      items: [
        { id: "dep-1", frase: "Atendimento excelente do início ao fim, recomendo a todos que conhecem.", nome: "Maria Souza", relacao: "compradora", bairro: "Centro", cidade: "Campinas" },
        { id: "dep-2", frase: "Vendi rápido.", nome: "João Lima", relacao: "vendedor" },
      ],
    },
  };

  it("lista os depoimentos autorizados com número; não cria nada ainda", async () => {
    const c = cm({ "marketing.testimonial_list": lista });
    const r = await diga(c, "Crie um card de depoimento de cliente", null);
    expect(c.calls).toEqual([{ verb: "marketing.testimonial_list", args: {}, key: undefined }]);
    expect(r?.event).toBe("studio_depoimento_list");
    expect(r?.reply).toContain("1. ");
    expect(r?.reply).toContain("Maria Souza");
    expect(r?.reply).toContain("compradora");
    expect(r?.reply).toContain("Campinas");
    expect(r?.reply).toContain("2. ");
    expect(r?.reply).toContain("João Lima");
    expect(r?.pending).toMatchObject({ phase: "studio_depoimento", depoimentos: ["dep-1", "dep-2"], peca: "testimonial-card" });
    expect(JSON.stringify(r?.pending)).not.toContain("Atendimento excelente");
  });

  it("escolhe pelo número: cria com testimonialId (do id da lista, nunca da frase) e segue para as propostas", async () => {
    const c = cm({ "marketing.testimonial_list": lista, "marketing.draft_proposals": propTrechos });
    const l = await diga(c, "Crie um card de depoimento de cliente", null);
    const e = await diga(c, "2", l!.pending, "msg-escolha");
    expect(chamada(c, "marketing.draft_create")).toBeUndefined(); // a escolha não cria: falta o "sim"
    expect(e?.event).toBe("studio_peca_confirm");
    const r = await diga(c, "sim", e!.pending, "msg-sim");
    expect(chamada(c, "marketing.draft_create")).toEqual({
      verb: "marketing.draft_create",
      args: { brief: "Crie um card de depoimento de cliente", format: "card", layout: "testimonial-card", testimonialId: "dep-2" },
      key: "msg-sim",
    });
    expect(r?.event).toBe("studio_proposals");
    expect(r?.reply).toContain("Atendimento excelente do início ao fim");
    const s = r!.saidas![0];
    expect(s.tipo === "botoes" && s.opcoes.map((o) => o.titulo)).toEqual(["1 · Atendimento…", "2 · Achei a casa…", "3 · Venda rápida e…"]);
  });

  it("dois trechos iguais: a legenda diferencia; o trecho único fica pelo próprio texto", async () => {
    const inteira = "Fui bem atendida do começo ao fim. Recomendo o trabalho.";
    const itens = [
      [inteira, "Obrigada pela confiança, Helena!"],
      [inteira, "Quem compra bem indica."],
      ["Recomendo o trabalho.", "Conte comigo."],
    ].map(([quote, caption], i) => ({ n: i + 1, label: "Trecho", quote, caption, reason: "Forte.", token: `tok-${i + 1}` }));
    const c = cm({ "marketing.testimonial_list": lista, "marketing.draft_proposals": folha(itens) });
    const l = await diga(c, "Crie um card de depoimento de cliente", null);
    const e = await diga(c, "1", l!.pending);
    const s = (await diga(c, "sim", e!.pending))!.saidas![0];
    expect(s.tipo === "botoes" && s.opcoes.map((o) => o.titulo)).toEqual(["1 · Obrigada pela…", "2 · Quem compra bem…", "3 · Recomendo o…"]);
    expect(s.tipo === "botoes" && s.corpo).toContain(`1. “${inteira}” · legenda: “Obrigada pela confiança, Helena!”`);
    expect(s.tipo === "botoes" && s.corpo).toContain("3. “Recomendo o trabalho.”");
  });

  it("sem depoimento autorizado: devolve a mensagem da plataforma e o link do estúdio; não oferece cadastrar pelo WhatsApp", async () => {
    const c = cm({
      "marketing.testimonial_list": {
        status: 200,
        body: {
          items: [],
          message: "Você ainda não tem depoimento autorizado. Registre no estúdio, em Depoimentos, com o print em que o cliente autoriza.",
          studioPath: "/marketing",
        },
      },
    });
    const r = await diga(c, "Crie um card de depoimento", null);
    expect(r?.reply).toContain("Você ainda não tem depoimento autorizado.");
    expect(r?.reply).toContain("https://staging.imobpro.ia.br/marketing");
    expect(r?.reply).not.toMatch(/me (?:mande|envie|passe|diga)|digite o depoimento|cole o depoimento/i);
    expect(r?.pending).toBeNull();
    expect(verbos(c)).toEqual(["marketing.testimonial_list"]);
  });

  it("o corretor tenta ditar o depoimento: não vira peça, a lista é descartada e a conversa segue (nunca cadastra pelo WhatsApp)", async () => {
    const c = cm({ "marketing.testimonial_list": lista });
    const l = await diga(c, "Crie um card de depoimento", null);
    const texto = "O cliente Pedro disse que adorou o atendimento, usa isso";
    expect(desvioDoEstudio(l!.pending, texto, AGORA)).toBe("descartada");
    const r = await diga(c, texto, l!.pending);
    expect(r).toBeNull();
    expect(verbos(c)).toEqual(["marketing.testimonial_list"]);
  });

  it("número fora da lista não prende: descarta a lista e segue o fluxo normal, sem chamar o CM", async () => {
    const c = cm({ "marketing.testimonial_list": lista });
    const l = await diga(c, "Crie um card de depoimento", null);
    const antes = c.calls.length;
    expect(desvioDoEstudio(l!.pending, "7", AGORA)).toBe("descartada");
    expect(desvioDoEstudio(l!.pending, "0", AGORA)).toBe("descartada");
    expect(desvioDoEstudio(l!.pending, "2", AGORA)).toBeNull();
    expect(await diga(c, "7", l!.pending)).toBeNull();
    expect(c.calls).toHaveLength(antes);
  });

  it("cancelar e 'não quero mais' encerram com aviso curto; a lista vale 30 minutos e depois nunca engole a mensagem", async () => {
    const c = cm({ "marketing.testimonial_list": lista });
    const l = await diga(c, "Crie um card de depoimento", null);
    for (const t of ["cancelar", "não", "não quero mais", "deixa pra lá"]) {
      const r = await diga(c, t, l!.pending);
      expect(r?.pending, t).toBeNull();
      expect(r?.event, t).toBe("studio_cancelled");
      expect(r?.reply.length, t).toBeLessThan(80);
    }
    const aos29 = await marketingStep({ ...base, text: "1", now: AGORA + 29 * 60000, pending: l!.pending }, c.action);
    expect(aos29?.event).toBe("studio_peca_confirm");
    const aos31 = { ...base, text: "1", now: AGORA + 31 * 60000, pending: l!.pending };
    expect(desvioDoEstudio(l!.pending, "1", aos31.now)).toBe("descartada");
    expect(await marketingStep(aos31, c.action)).toBeNull();
    expect(verbos(c)).toEqual(["marketing.testimonial_list"]);
  });

  it.each([
    ["depoimento_revogado", 409, "O cliente retirou a autorização deste depoimento."],
    ["depoimento_nao_encontrado", 404, "Não achei esse depoimento entre os seus."],
  ])("%s ao criar: mostra o motivo, encerra e não pede propostas", async (erro, status, message) => {
    const c = cm({ "marketing.testimonial_list": lista, "marketing.draft_create": { status, body: { error: erro, message } } });
    const l = await diga(c, "Crie um card de depoimento", null);
    const e = await diga(c, "1", l!.pending);
    const r = await diga(c, "sim", e!.pending);
    expect(r?.reply).toBe(message);
    expect(r?.pending).toBeNull();
    expect(verbos(c)).not.toContain("marketing.draft_proposals");
  });

  it("depoimento revogado depois de aplicar: o 'gerar' é recusado e a pendência ENCERRA (não fica esperando outro gerar)", async () => {
    const message = "O cliente retirou a autorização deste depoimento. Não dá para gerar a arte.";
    const c = cm({
      "marketing.testimonial_list": lista,
      "marketing.draft_proposals": propTrechos,
      "marketing.draft_apply": apply,
      "marketing.draft_render": { status: 409, body: { error: "depoimento_revogado", message } },
    });
    const l = await diga(c, "Crie um card de depoimento", null);
    const e = await diga(c, "1", l!.pending);
    const p = await diga(c, "sim", e!.pending);
    const rev = await diga(c, "1", p!.pending);
    const r = await diga(c, "gerar", rev!.pending, "msg-gerar");
    expect(r?.reply).toContain(message);
    expect(r?.pending).toBeNull();
  });

  it("a lista não carrega: aviso simples, sem pendência", async () => {
    const c = cm({ "marketing.testimonial_list": { status: 503, body: { error: "indisponivel" } } });
    const r = await diga(c, "Crie um card de depoimento", null);
    expect(r?.reply).toMatch(/depoimentos/);
    expect(r?.pending).toBeNull();
  });
});

describe("rascunho de depoimento revogado ao retomar", () => {
  it("responde o aviso da plataforma e não manda o link como se desse para editar", async () => {
    const aviso = "O cliente retirou a autorização deste depoimento. O rascunho fica só para leitura.";
    const c = cm({
      "marketing.draft_get": { status: 200, body: { id: "draft-1", version: 2, format: "card", studioPath: "/marketing?draft=draft-1", depoimentoRevogado: true, aviso } },
    });
    const r = await diga(c, `retome o rascunho ${STUDIO}`, null);
    expect(r?.event).toBe("studio_resume_revoked");
    expect(r?.reply).toContain(aviso);
    expect(r?.reply).not.toContain("Abra seu rascunho no estúdio");
    expect(r?.pending).toBeNull();
  });

  it("sem a marca, a retomada de sempre", async () => {
    const c = cm({ "marketing.draft_get": { status: 200, body: { id: "draft-1", version: 2, format: "card" } } });
    const r = await diga(c, `retome o rascunho ${STUDIO}`, null);
    expect(r?.event).toBe("studio_resume");
    expect(r?.reply).toContain("Abra seu rascunho no estúdio.");
  });
});


const FRASE_FIXA = "Essa peça precisa de data e horário (ou dos dados do registro) e se cria no estúdio, não por aqui.";
const LINK = "https://staging.imobpro.ia.br/marketing";

describe("visita aberta e lançamento: o Max não coleta nada, manda criar no estúdio", () => {
  it.each([
    "Crie um card de visita aberta",
    "Crie um card de visita aberta sábado das 10h às 13h",
    "me faz um anúncio de lançamento",
    "Crie um card de lançamento",
    "monte uma arte do lançamento Residencial Aurora, registro R.4 na matrícula 123.456",
  ])("%s -> frase fixa com o link do estúdio; zero chamadas, nenhuma pendência", async (pedido) => {
    const c = cm();
    const r = await diga(c, pedido, null);
    expect(r?.reply).toBe(`${FRASE_FIXA}\n${LINK}`);
    expect(r?.event).toBe("studio_peca_no_estudio");
    expect(r?.pending).toBeNull();
    expect(c.calls).toEqual([]); // nem property.list, nem draft_create
  });

  it("no meio de outra pendência do estúdio, o pedido também só recebe a frase e solta a pendência", async () => {
    const c = cm({ "marketing.draft_proposals": propResultados });
    const e = await diga(c, "Crie um card com meus resultados", null);
    const r = await diga(c, "Crie um card de lançamento", e!.pending);
    expect(r?.reply).toBe(`${FRASE_FIXA}\n${LINK}`);
    expect(r?.pending).toBeNull();
    expect(c.calls).toEqual([]);
  });

  it("não é o pedido de peça: marcar visita aberta ou cadastrar lançamento segue o fluxo normal (null)", async () => {
    const c = cm();
    for (const t of ["quero marcar uma visita aberta para sábado", "quero cadastrar um lançamento para publicar no site", "faça o lançamento do aluguel"]) {
      expect(await diga(c, t, null), t).toBeNull();
    }
    expect(c.calls).toEqual([]);
  });

  it("sem marketing.generate (ou canWrite=false) a negativa de sempre; sem marketing.read, a de leitura", async () => {
    const c = cm();
    const sem = await marketingStep({ ...base, policy: ["marketing.read"], text: "Crie um card de lançamento" }, c.action);
    expect(sem?.reply).toBe("A criação de peças não está liberada para você.");
    const ro = await marketingStep({ ...base, canWrite: false, text: "Crie um card de visita aberta" }, c.action);
    expect(ro?.reply).toBe("A criação de peças não está liberada para você.");
    const nada = await marketingStep({ ...base, policy: [], text: "Crie um card de visita aberta" }, c.action);
    expect(nada?.reply).toBe("Marketing não está liberado para você.");
    expect(c.calls).toHaveLength(0);
  });
});

describe("rascunho de visita aberta/lançamento criado na tela: só o link (sem propostas nem Gerar pelo WhatsApp)", () => {
  it("retomar o rascunho pelo link devolve o link do estúdio (o Max não mostra propostas nem gera visita aberta ou lançamento)", async () => {
    const c = cm({
      "marketing.draft_get": { status: 200, body: { id: "draft-1", version: 2, format: "card", visita: "sábado, 2 de janeiro, das 10h às 13h", numeroNoEndereco: false } },
    });
    const r = await diga(c, `retome o rascunho ${STUDIO}`, null);
    expect(r?.event).toBe("studio_resume");
    expect(r?.reply).toContain("Abra seu rascunho");
    expect(r?.reply).toContain(STUDIO);
    expect(verbos(c)).toEqual(["marketing.draft_get"]);
    expect(r?.pending).toBeNull();
  });
});

describe("kill de gasto, permissões e liga/desliga (caso negado antes)", () => {
  it("MAX_PAID_KILL=true: cria o rascunho e entrega o link; não pede propostas", async () => {
    vi.stubEnv("MAX_PAID_KILL", "true");
    const c = cm();
    const e = await diga(c, "Crie um card com meus resultados", null);
    const r = await diga(c, "sim", e!.pending);
    expect(verbos(c)).toEqual(["marketing.draft_create"]);
    expect(r?.event).toBe("studio_prepared");
    expect(r?.reply).toContain(STUDIO);
    expect(r?.pending).toBeNull();
  });

  it("sem marketing.generate: nega as peças sem chamar o CM (nem a lista de depoimentos)", async () => {
    const c = cm();
    for (const pedido of ["Crie um card com meus resultados", "Crie um card de depoimento", "Crie uma peça de recrutamento", "Crie um card de visita aberta", "Crie um card de lançamento"]) {
      const r = await marketingStep({ ...base, policy: ["marketing.read"], text: pedido }, c.action);
      expect(r?.reply).toBe("A criação de peças não está liberada para você.");
      expect(r?.pending).toBeNull();
    }
    expect(c.calls).toHaveLength(0);
  });

  it("sem marketing.read: nega tudo", async () => {
    const c = cm();
    const r = await marketingStep({ ...base, policy: [], text: "Crie um card de depoimento" }, c.action);
    expect(r?.reply).toBe("Marketing não está liberado para você.");
    expect(c.calls).toHaveLength(0);
  });

  it("canWrite=false: nega", async () => {
    const c = cm();
    const r = await marketingStep({ ...base, canWrite: false, text: "Crie um card com meus resultados" }, c.action);
    expect(r?.reply).toBe("A criação de peças não está liberada para você.");
    expect(c.calls).toHaveLength(0);
  });

  it("marketing desligado na org (ou na plataforma): nenhuma peça chama o CM", async () => {
    const c = cm();
    for (const pedido of ["Crie um card com meus resultados", "Crie um card de depoimento", "Crie uma peça de recrutamento", "Crie um card de visita aberta", "Crie um card de lançamento"]) {
      await marketingStep({ ...base, orgId: "outra-org", text: pedido }, c.action);
    }
    vi.stubEnv("MAX_MARKETING", "false");
    for (const pedido of ["Crie um card de depoimento", "Crie uma peça de recrutamento"]) await marketingStep({ ...base, text: pedido }, c.action);
    expect(c.calls).toHaveLength(0);
  });

  it("a Dica de visita (tipItems) continua fora: pedido de dica não vira peça nova nem manda layout", async () => {
    const c = cm();
    await diga(c, "Crie um card educativo com dica de visita", null);
    expect(c.calls[0].args).not.toHaveProperty("layout");
    expect(JSON.stringify(c.calls)).not.toContain("tipItems");
  });
});

describe("a confirmação não prende a conversa: só um 'sim' claro cria", () => {
  async function aguardando(pedido = "Crie um card com meus resultados") {
    const c = cm({ "marketing.draft_proposals": propResultados });
    const e = await diga(c, pedido, null);
    return { c, e: e! };
  }

  it("cancelar, não, 'não quero mais', 'deixa pra lá': cancelam com aviso curto e não criam nada", async () => {
    for (const t of ["cancelar", "cancela", "não", "Não quero mais", "deixa pra lá", "não, obrigado", "Não obrigada", "desisto"]) {
      const { c, e } = await aguardando();
      const r = await diga(c, t, e.pending);
      expect(r?.pending, t).toBeNull();
      expect(r?.event, t).toBe("studio_cancelled");
      expect(r?.reply.length, t).toBeLessThan(80);
      expect(c.calls, t).toEqual([]);
    }
  });

  it.each(["sim", "Sim!", "pode sim", "confirmo"])("'%s' cria (uma escrita, chave do turno do sim)", async (t) => {
    const { c, e } = await aguardando();
    const r = await diga(c, t, e.pending, "msg-sim");
    expect(r?.event).toBe("studio_proposals");
    expect(chamada(c, "marketing.draft_create")?.key).toBe("msg-sim");
  });

  it.each(["sim?", "Sim??", "sim ?", "pode sim?", "confirmo?"])("'%s' (sim com interrogação) NÃO cria: repete a confirmação, sem renovar o prazo", async (t) => {
    const { c, e } = await aguardando();
    expect(desvioDoEstudio(e.pending, t, AGORA)).toBeNull();
    const r = await marketingStep({ ...base, now: AGORA + 60_000, messageId: "msg-int", text: t, pending: e.pending }, c.action);
    expect(c.calls).toEqual([]);
    expect(r?.event).toBe("studio_peca_confirm");
    expect(r?.reply).toBe(e.reply);
    expect(r?.saidas).toEqual(e.saidas);
    expect(r?.pending).toEqual(e.pending);
    expect((await diga(c, "sim", r!.pending, "msg-ok"))?.event).toBe("studio_proposals");
  });

  it("'sim?' depois do prazo descarta; na lista de depoimentos também (ali falta o número)", async () => {
    const { c, e } = await aguardando();
    expect(desvioDoEstudio(e.pending, "sim?", e.pending!.expiresAt)).toBe("descartada");
    const lista = { ...e.pending!, phase: "studio_depoimento" as const, depoimentos: ["dep-1"] };
    expect(desvioDoEstudio(lista, "sim?", AGORA)).toBe("descartada");
    expect(c.calls).toEqual([]);
  });

  it("'sim?' no depoimento escolhido mantém o depoimento", async () => {
    const { c, e } = await aguardando();
    const escolhido = { ...e.pending!, peca: "testimonial-card" as const, testimonialId: "dep-2" };
    const r = await diga(c, "sim?", escolhido);
    expect(r?.pending).toMatchObject({ phase: "studio_peca", peca: "testimonial-card", testimonialId: "dep-2" });
    expect(c.calls).toEqual([]);
  });

  it.each(["ok", "pode", "claro", "talvez", "muda para os números do ano passado", "o que tenho na agenda hoje?", "oi"])(
    "'%s' NÃO cria: descarta a pendência e o turno segue o fluxo normal (o passo devolve null)",
    async (t) => {
      const { c, e } = await aguardando();
      expect(desvioDoEstudio(e.pending, t, AGORA)).toBe("descartada");
      expect(soltaPendenciaDoEstudio("descartada", {})).toBe(true);
      expect(await diga(c, t, e.pending)).toBeNull();
      expect(c.calls).toEqual([]);
    },
  );

  it("um 'sim' depois de a pendência ser descartada não cria nada", async () => {
    const { c, e } = await aguardando();
    expect(await diga(c, "me mostra a agenda", e.pending)).toBeNull();
    // o grafo soltou a pendência: o "sim" chega sem ela
    expect(await diga(c, "sim", null, "msg-sim")).toBeNull();
    expect(c.calls).toEqual([]);
  });

  it("vale 30 minutos: aos 29 o 'sim' cria; aos 31 nunca engole a mensagem e não cria", async () => {
    const { c, e } = await aguardando();
    expect(e.pending?.expiresAt).toBe(AGORA + 30 * 60000);
    const aos29 = await marketingStep({ ...base, text: "sim", now: AGORA + 29 * 60000, messageId: "msg-29", pending: e.pending }, c.action);
    expect(aos29?.event).toBe("studio_proposals");
    const depois = cm();
    const aos31 = { ...base, text: "sim", now: AGORA + 31 * 60000, pending: e.pending };
    expect(desvioDoEstudio(e.pending, "sim", aos31.now)).toBe("descartada");
    expect(await marketingStep(aos31, depois.action)).toBeNull();
    expect(depois.calls).toEqual([]);
  });

  it("um pedido de OUTRA peça no meio da confirmação recomeça com a confirmação nova (não cria a antiga)", async () => {
    const { c, e } = await aguardando();
    const r = await diga(c, "Crie uma peça de recrutamento de corretores", e.pending);
    expect(r?.event).toBe("studio_peca_confirm");
    expect(r?.pending).toMatchObject({ phase: "studio_peca", peca: "recruit-card" });
    expect(c.calls).toEqual([]);
  });
});

describe("Contractmaker antigo (não conhece layout): 400 sem message", () => {
  it("diz com clareza para criar pela tela do estúdio, com o link, e encerra", async () => {
    const c = cm({ "marketing.draft_create": { status: 400, body: { error: "invalid_body" } } });
    const e = await diga(c, "Crie um card com meus resultados", null);
    const r = await diga(c, "sim", e!.pending);
    expect(r?.event).toBe("studio_layout_unsupported");
    expect(r?.reply).toMatch(/estúdio/);
    expect(r?.reply).toContain("https://staging.imobpro.ia.br/marketing");
    expect(r?.pending).toBeNull();
    expect(verbos(c)).not.toContain("marketing.draft_proposals");
  });
});
