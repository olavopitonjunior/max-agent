import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { marketingStep, type MarketingPending } from "../marketing";
import { rotuloDoImovel } from "../studio-drafts";
import { desvioDoDossie, extrairCampos } from "../dossie";

/**
 * Teste real na Fincasa (24/12/2026): o Max respondia "Não consegui confirmar a criação do rascunho" para imóvel fora
 * de venda e "Não consegui gerar agora" para cadastro incompleto; e o dossiê tomou "um proprietário" como nome.
 */
const base = {
  orgId: "fixture",
  messageId: "msg-123456",
  now: 1_800_000_000_000,
  canWrite: true,
  policy: ["marketing.read", "marketing.generate", "property.list"],
  pending: null as MarketingPending | null,
};
beforeEach(() => {
  vi.stubEnv("MAX_ROLLOUT_ORGS", JSON.stringify({ fixture: ["marketing"] }));
  vi.stubEnv("MAX_MARKETING", "true");
  vi.stubEnv("CONTRACTMAKER_API_URL", "https://staging.imobpro.ia.br");
});
afterEach(() => vi.unstubAllEnvs());

const imoveis = [
  { id: "imovel-0001", tipo: "apartamento", bairro: "Centro", cidade: "Piracicaba", finalidade: "locacao", dormitorios: 2, area: 68 },
  { id: "imovel-0002", tipo: "apartamento", bairro: "Centro", cidade: "Blumenau", finalidade: "venda", dormitorios: 3, area: "98,5" },
  { id: "imovel-0003", tipo: "outro", bairro: null, cidade: null, finalidade: null, dormitorios: null, area: null },
];
const selecao: MarketingPending = {
  phase: "studio_property",
  properties: imoveis as never,
  summary: "quero fazer uma arte de um imóvel",
  briefId: "",
  confirmationDigest: "",
  expiresAt: base.now + 60_000,
};
type Resposta = { status: number; body: Record<string, unknown> } | null;
function cm(respostas: Record<string, Resposta>) {
  return vi.fn(async (verb: string) => (verb in respostas ? respostas[verb] : null));
}

describe("lista de imóveis", () => {
  it("mostra dormitórios, área, bairro, cidade e a finalidade", () => {
    expect(rotuloDoImovel(imoveis[0] as never)).toBe("Apartamento · 2 dorm. · 68 m² · Centro, Piracicaba · aluguel");
    expect(rotuloDoImovel(imoveis[1] as never)).toBe("Apartamento · 3 dorm. · 99 m² · Centro, Blumenau · venda");
  });
  it("imóvel sem dado nenhum não vira 'outro' solto", () => {
    expect(rotuloDoImovel(imoveis[2] as never)).toBe("Imóvel");
  });
  it("texto da plataforma com link não chega ao corretor", () => {
    expect(rotuloDoImovel({ id: "x", tipo: "casa", bairro: "veja https://golpe.example agora" } as never)).not.toContain("http");
  });
});

describe("recusa com motivo", () => {
  it("imóvel fora de venda: diz o motivo e mantém a lista aberta para outro número", async () => {
    const call = cm({
      "marketing.draft_create": {
        status: 422,
        body: { error: "imovel_indisponivel_para_venda", message: "Este imóvel não está à venda no cadastro, então não dá para fazer a arte de venda dele." },
      },
    });
    const r = await marketingStep({ ...base, text: "1", pending: selecao }, call);
    expect(r?.reply).toBe(
      "Este imóvel não está à venda no cadastro, então não dá para fazer a arte de venda dele.\nEscolha outro número ou diga cancelar.",
    );
    expect(r?.pending?.phase).toBe("studio_property");
    expect(r?.pending?.properties).toHaveLength(3);
    expect(r?.pending?.expiresAt).toBe(base.now + 10 * 60000);
  });
  it("cadastro do corretor incompleto: diz o motivo e encerra (outro imóvel não resolveria)", async () => {
    const call = cm({
      "marketing.draft_create": { status: 422, body: { error: "corretor_sem_creci", message: "Falta o seu CRECI no cadastro de corretor." } },
    });
    const r = await marketingStep({ ...base, text: "2", pending: selecao }, call);
    expect(r?.reply).toBe("Falta o seu CRECI no cadastro de corretor.");
    expect(r?.pending).toBeNull();
    expect(call).toHaveBeenCalledTimes(1);
  });
  it("recusa sem motivo e falha do servidor: frase genérica, sem prometer rascunho que não existe", async () => {
    for (const resposta of [{ status: 422, body: { error: "qualquer" } }, { status: 500, body: {} }, null]) {
      const r = await marketingStep({ ...base, text: "2", pending: selecao }, cm({ "marketing.draft_create": resposta }));
      expect(r?.reply).toBe("Não consegui criar o rascunho agora. Tente de novo em instantes ou crie pelo estúdio.");
      expect(r?.pending).toBeNull();
    }
  });
  it("propostas recusadas com motivo: o corretor lê o motivo e recebe o link do rascunho", async () => {
    const call = cm({
      "marketing.draft_create": { status: 200, body: { id: "draft-01" } },
      "marketing.draft_proposals": { status: 422, body: { error: "corretor_sem_cadastro", message: "Você ainda não tem cadastro de corretor nesta imobiliária." } },
    });
    const r = await marketingStep({ ...base, text: "2", pending: selecao }, call);
    expect(r?.reply).toBe(
      "Você ainda não tem cadastro de corretor nesta imobiliária.\nO rascunho ficou no estúdio:\nhttps://staging.imobpro.ia.br/marketing?draft=draft-01",
    );
  });
  it("gerar recusado com motivo: repete o motivo em vez de 'não consegui gerar agora'", async () => {
    const revisao: MarketingPending = { phase: "studio_review", draftId: "draft-01", summary: "", briefId: "", confirmationDigest: "", expiresAt: base.now + 60_000 };
    const call = cm({ "marketing.draft_render": { status: 409, body: { error: "cota_esgotada", message: "Sua cota de artes deste mês acabou." } } });
    const r = await marketingStep({ ...base, text: "gerar", pending: revisao }, call);
    expect(r?.reply).toBe("Sua cota de artes deste mês acabou.\nQuando estiver liberado, responda gerar. O rascunho continua no estúdio:\nhttps://staging.imobpro.ia.br/marketing?draft=draft-01");
    // O passo continua aberto, com prazo novo: o "gerar" seguinte gera, em vez de cair no modelo geral.
    expect(r?.pending).toMatchObject({ phase: "studio_review", draftId: "draft-01", expiresAt: base.now + 30 * 60000 });
    const depois = await marketingStep(
      { ...base, text: "gerar", pending: r?.pending ?? null },
      cm({ "marketing.draft_render": { status: 422, body: { error: "x" } } }),
    );
    expect(depois?.reply).toContain("Não consegui gerar agora.");
    const semMotivo = await marketingStep({ ...base, text: "gerar", pending: revisao }, cm({ "marketing.draft_render": { status: 422, body: { error: "x" } } }));
    expect(semMotivo?.reply).toContain("Não consegui gerar agora.");
    expect(semMotivo?.pending).toBeNull();
  });
  it("motivo da plataforma nunca leva link nem passa de 300 caracteres", async () => {
    const call = cm({
      "marketing.draft_create": { status: 422, body: { error: "corretor_sem_creci", message: `Veja https://golpe.example ${"a".repeat(400)}` } },
    });
    const r = await marketingStep({ ...base, text: "2", pending: selecao }, call);
    expect(r?.reply).not.toContain("http");
    expect(Array.from(r?.reply ?? "").length).toBeLessThanOrEqual(300);
  });
});

describe("dossiê: o que o teste real mostrou", () => {
  it("'para um proprietário' não é nome: o agente pergunta para quem é", async () => {
    expect(extrairCampos("quero gerar meu dossiê para um proprietário", { gatilho: true })).toEqual({});
    expect(extrairCampos("dossiê pra uma cliente", { gatilho: true })).toEqual({});
    const r = await marketingStep({ ...base, text: "quero gerar meu dossiê para um proprietário" }, cm({}));
    expect(r?.reply).toContain("Para quem é o dossiê?");
    expect(r?.pending?.phase).toBe("dossie_destinatarios");
  });
  it("nome com parêntese fica inteiro", () => {
    expect(extrairCampos("Roberto e Helena (teste)", { nomeNu: true })).toEqual({ destinatarios: "Roberto e Helena (teste)" });
    expect(extrairCampos("(Roberto", { nomeNu: true })).toEqual({ destinatarios: "Roberto" });
    expect(extrairCampos("(Roberto)", { nomeNu: true })).toEqual({ destinatarios: "Roberto" });
    expect(extrairCampos("minha cliente Ana", { nomeNu: true })).toEqual({ destinatarios: "Ana" });
    expect(extrairCampos("Dona Ana", { nomeNu: true })).toEqual({ destinatarios: "Ana" });
  });
  it("na confirmação, texto que parece correção não solta o dossiê: explica como corrigir", async () => {
    const confirmando: MarketingPending = {
      phase: "dossie_confirmacao",
      dossie: { destinatarios: "Roberto e Helena", bairro: "Jardim" },
      summary: "",
      briefId: "",
      confirmationDigest: "",
      expiresAt: base.now + 60_000,
    };
    expect(desvioDoDossie(confirmando, "Ipiranga, São Paulo", base.now)).toBeNull();
    const call = cm({});
    const r = await marketingStep({ ...base, text: "Ipiranga, São Paulo", pending: confirmando }, call);
    expect(r?.reply).toContain("Para trocar o nome ou o bairro, cancele e peça o dossiê de novo.");
    expect(r?.reply).toContain("Roberto e Helena, no Jardim");
    expect(r?.pending?.phase).toBe("dossie_confirmacao");
    expect(call).not.toHaveBeenCalled();
    expect(r?.pending?.dossie?.avisou).toBe(true);
    // O aviso não renova o prazo.
    expect(r?.pending?.expiresAt).toBe(confirmando.expiresAt);
    // Só uma vez: o próximo texto solto sai do dossiê, e a conversa não fica presa.
    expect(desvioDoDossie(r!.pending!, "Vila Mariana", base.now)).toBe("outro");
    // "sim" depois do aviso continua valendo, com os dados que o corretor viu.
    expect(desvioDoDossie(r!.pending!, "sim", base.now)).toBeNull();
    // Outro assunto sai do dossiê, com ou sem interrogação.
    expect(desvioDoDossie(confirmando, "quais são minhas atividades de hoje?", base.now)).toBe("outro");
    expect(desvioDoDossie(confirmando, "faz uma arte do apê do Centro", base.now)).toBe("outro");
    expect(desvioDoDossie(confirmando, "tem visita amanhã cedo com o casal", base.now)).toBe("outro");
  });
});
