import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CATALOGO,
  KINDS_ATIVIDADE,
  KINDS_COM_ACEITE,
  entregaPorAceite,
  templatesDeAtividadeComAceite,
  textoDoAvisoDeCredito,
  templatesDoKind as templatesDoKindComV5,
  botoesEmOrdem,
  parametroCurto,
  parametroInvalido,
  parametroObrigatorioFaltando,
  parametrosDoCorpo,
  templateUsavel,
  todosOsTemplates,
  type TemplateDef,
} from "../templates/catalog";
import { botoesDaLinha, renderMessage } from "../outbox";

/**
 * Estes testes modelam a régua v1–v4 (ordem, versões, famílias). A família V5
 * (M9, fora da janela com `aviso`) tem prioridade máxima e é coberta em
 * `templates-v5.test.ts`; aqui ela sai da lista para as regras antigas
 * continuarem afirmando o que afirmavam. As regras de CORPO (topo do arquivo)
 * usam `todosOsTemplates()` e valem para o V5 também.
 */
const templatesDoKind = (kind: string | null | undefined): TemplateDef[] =>
  templatesDoKindComV5(kind).filter((d) => !d.name.endsWith("_v5"));
const templateDoKind = (kind: string | null | undefined): TemplateDef | null => templatesDoKind(kind)[0] ?? null;

/**
 * As regras que a Meta aplica na análise de template, travadas aqui para que
 * um texto novo não seja reprovado dias depois da submissão — e a régua do
 * Olavo (01/10/2026), travada para não crescer sem ele saber.
 */
describe("regras da Meta sobre os textos", () => {
  const todos = todosOsTemplates();

  it("nome único, minúsculo, só letras/dígitos/_, com o prefixo max_", () => {
    const nomes = todos.map((t) => t.name);
    expect(new Set(nomes).size).toBe(nomes.length);
    for (const n of nomes) {
      expect(n).toMatch(/^[a-z][a-z0-9_]{0,511}$/);
      // WABA compartilhado com o app da FINCasa: o prefixo evita colisão.
      expect(n.startsWith("max_"), n).toBe(true);
    }
  });

  it.each(todos.map((t) => [t.name, t]))("%s: variáveis em sequência, nem no começo nem no fim", (_n, t) => {
    const numeros = [...t.body.matchAll(/\{\{(\d+)\}\}/g)].map((m) => Number(m[1]));
    expect(numeros).toEqual(numeros.map((_, i) => i + 1));
    expect(t.vars.length).toBe(numeros.length);
    expect(t.exemplos.length).toBe(numeros.length);
    expect(t.body.trimStart().startsWith("{{")).toBe(false);
    expect(t.body.trimEnd()).not.toMatch(/\{\{\d+\}\}[.!?]?$/);
    expect(t.body.length).toBeLessThanOrEqual(1024);
    expect(t.body).not.toMatch(/\n/);
  });

  it("exemplos não vazios e sem quebra de linha", () => {
    for (const t of todos) for (const e of t.exemplos) expect(e.trim()).not.toBe("");
  });

  it("textos de botão dentro do limite da Meta (25 caracteres) — todos os botões, em qualquer variante", () => {
    for (const t of todos) {
      for (const b of botoesEmOrdem(t.botao)) {
        expect(b.texto.length, t.name).toBeLessThanOrEqual(25);
      }
    }
  });
});

describe("a régua do Olavo (01/10/2026)", () => {
  /** Mudar esta lista é decisão de produto — não é refatoração. */
  it("só estes kinds têm template", () => {
    expect(Object.keys(CATALOGO).sort()).toEqual(
      [
        "activity_assigned",
        "activity_due",
        "activity_due_soon",
        "activity_partner_notice",
        "certidao_batch_complete",
        "certidao_parceiro_confirmada",
        "certidao_problem",
        "contract_sent",
        "contract_signed",
        "contract_signed_parte",
        "contract_signed_status",
        "credit_result",
        "deal_contract_sent",
        "deal_form_reminder",
        "deal_portal_comment",
        "deal_stage_change",
        "envelope_email_failed",
        "envelope_refused",
        "envelope_signed",
        "external_collaboration_action",
        "external_partner_notice",
        "form_completed",
        "form_completed_parte",
        "form_reminder",
        "form_reminder_parte",
        "horario_marcado",
        "ilist_autorizacao_pendente",
        "manual_message",
        "manual_message_parte",
        "onboarding_pending",
        "participant_completed",
        "portal_comment",
        "portal_notice_parte",
        "proposal_aceite_not_delivered",
        "proposal_accepted_party",
        "proposal_completed",
        "proposal_created_status",
        "proposal_decision_status",
        "proposal_delivered",
        "proposal_email_failed",
        "proposal_expired",
        "proposal_refused",
        "proposal_send_canceled",
        "proposal_sent",
        "proposal_signed_proponente",
        "proposal_awaiting_decision",
        "stage_change",
        "support_handoff",
        "survey_invite",
        "survey_invite_parte",
        "welcome",
      ].sort()
    );
  });

  it("nenhum texto, nome ou botão cita o nome do sistema", () => {
    for (const t of todosOsTemplates()) {
      const textosDoBotao = botoesEmOrdem(t.botao).map((b) => b.texto);
      const tudo = [t.name, t.body, ...textosDoBotao].join(" ").toLowerCase();
      expect(tudo, t.name).not.toMatch(/imob\s*pro|imobpro/);
    }
  });

  it("nenhum template fala de cobrança, pagamento ou comissão", () => {
    for (const t of todosOsTemplates()) {
      expect(t.body.toLowerCase(), t.name).not.toMatch(/cobran|pagamento|comiss|boleto|pix/);
    }
  });

  it("fora da régua não tem template — nem genérico", () => {
    for (const kind of [
      "deal_sla_breached",
      "charge_paid",
      "dual_approval_pending",
      "transfer_done",
      "certidao_data_missing",
      "charge_created",
      "manual_documentos",
      "qualquer_coisa",
      // Status por papel (27/10/2026): captação assinada fica fora da régua (texto livre só na janela de 24h).
      "captacao_signed_status",
    ]) {
      expect(templateDoKind(kind), kind).toBeNull();
    }
    expect(templateDoKind(null)).toBeNull();
    expect(templateDoKind(undefined)).toBeNull();
    expect(templateDoKind("")).toBeNull();
  });

  it("pesquisa e mensagem da imobiliária usam o MESMO template para equipe e parte", () => {
    expect(templateDoKind("survey_invite")).toBe(templateDoKind("survey_invite_parte"));
    expect(templateDoKind("manual_message")).toBe(templateDoKind("manual_message_parte"));
  });

  it("envio e assinatura do proponente não afirmam conclusão nem oferecem conversão", () => {
    const sent = templateDoKind("proposal_sent")!;
    const partial = templateDoKind("proposal_signed_proponente")!;
    expect(sent.body).toContain("foi enviada para assinatura");
    expect(partial.body).toContain("O proponente assinou");
    expect(templateDoKind("proposal_awaiting_decision")).toBe(partial);
    for (const def of [sent, partial]) {
      expect(def.body).not.toMatch(/todos os signatários|converter/i);
      expect(def.botao).toEqual({ tipo: "url", texto: "Abrir proposta" });
      expect(def.paramsObrigatorios).toEqual(["proposta"]);
      expect(templateUsavel(def, { recipient_name: "Ana", org_name: "Imob", title: "Proposta", params: {} })).toBe(false);
    }
  });
});

describe("aviso de crédito (credit_result, M3)", () => {
  const params = { lead: "Letícia Andrade", decisao: "Aprovado" };
  const linha = { title: "Análise de crédito", body: "corpo do emissor", link_url: "https://x.test/locacao/pessoas/clientes/lc1", org_name: "FINCasa", recipient_name: "Olavo Ramos" };

  it("fora da janela: o template JÁ APROVADO da mensagem da imobiliária, sem template novo", () => {
    expect(templatesDoKind("credit_result").map((t) => t.name)).toEqual(templatesDoKind("manual_message").map((t) => t.name));
    expect(KINDS_COM_ACEITE).toContain("credit_result");
    // Nenhum nome novo para submeter à Meta.
    const nomes = todosOsTemplates().map((t) => t.name);
    expect(nomes.filter((n) => /credit|credito/.test(n))).toEqual([]);
  });

  it("dentro da janela: texto livre fixo, com o link", () => {
    expect(renderMessage({ ...linha, kind: "credit_result", params })).toBe(
      "A análise de crédito de Letícia Andrade saiu: Aprovado. https://x.test/locacao/pessoas/clientes/lc1");
    expect(textoDoAvisoDeCredito({ proposta: "PROP-2026-0013", decisao: "Reprovado." }, null)).toBe("A análise de crédito da proposta PROP-2026-0013 saiu: Reprovado.");
  });

  it("sem os params: o formato genérico de sempre (controle)", () => {
    expect(textoDoAvisoDeCredito({ decisao: "Aprovado" })).toBeNull();
    expect(renderMessage({ ...linha, kind: "credit_result", params: null })).toContain("*Análise de crédito*");
    expect(renderMessage({ ...linha, kind: "stage_change", params })).toContain("corpo do emissor");
  });
});

describe("botões", () => {
  it("parte só tem botão de URL quando o destino é público (formulário, pesquisa, link do portal)", () => {
    expect(CATALOGO.form_completed_parte.botao).toBeNull();
    expect(CATALOGO.contract_signed_parte.botao).toBeNull();
    expect(CATALOGO.form_reminder_parte.botao?.tipo).toBe("url");
    expect(CATALOGO.survey_invite_parte.botao?.tipo).toBe("url");
    expect(CATALOGO.portal_notice_parte.botao?.tipo).toBe("url");
  });

  it("os que entregam algo no aceite têm o botão OK", () => {
    expect(CATALOGO.manual_message.botao).toEqual({ tipo: "ok", texto: "OK" });
    expect(CATALOGO.support_handoff.botao).toEqual({ tipo: "ok", texto: "OK" });
  });

  it("botoesDaLinha preenche na ordem do template: URL com o id, OK e dúvida com o payload", () => {
    expect(botoesDaLinha(CATALOGO.form_completed, "r1")).toEqual([{ tipo: "url", param: "r1" }]);
    expect(botoesDaLinha(CATALOGO.manual_message, "r1")).toEqual([
      { tipo: "quick_reply", payload: "ok:r1" },
    ]);
    expect(botoesDaLinha(CATALOGO.onboarding_pending, "r1")).toEqual([
      { tipo: "url", param: "r1" },
      { tipo: "quick_reply", payload: "duvida:r1" },
    ]);
    expect(botoesDaLinha(CATALOGO.contract_signed_parte, "r1")).toEqual([]);
  });

  /**
   * Regressão: os botões antigos (`url`, `ok`, `url_e_ok`) continuam
   * idênticos depois da extensão com os botões de AÇÃO.
   */
  it("regressão: ok/dúvida/url continuam exatamente como antes", () => {
    expect(botoesEmOrdem(CATALOGO.manual_message.botao)).toEqual([
      { tipo: "quick_reply", texto: "OK", prefixo: "ok" },
    ]);
    expect(botoesEmOrdem(CATALOGO.onboarding_pending.botao)).toEqual([
      { tipo: "url", texto: "Continuar configuração" },
      { tipo: "quick_reply", texto: "Tenho uma dúvida", prefixo: "duvida" },
    ]);
    expect(botoesEmOrdem(CATALOGO.form_completed.botao)).toEqual([
      { tipo: "url", texto: "Abrir negócio" },
    ]);
  });

  it("botão de AÇÃO: 2 respostas rápidas (proposal_completed)", () => {
    expect(CATALOGO.proposal_completed.botao).toEqual({
      tipo: "acoes",
      acoes: [
        { texto: "Converter em negócio", acao: "converter" },
        { texto: "Agora não", acao: "agora_nao" },
      ],
    });
    expect(botoesDaLinha(CATALOGO.proposal_completed, "r1")).toEqual([
      { tipo: "quick_reply", payload: "acao:r1:converter" },
      { tipo: "quick_reply", payload: "acao:r1:agora_nao" },
    ]);
  });

  it("botão de AÇÃO + URL: URL primeiro (regra da Meta), ação depois (proposal_refused/expired)", () => {
    for (const def of [CATALOGO.proposal_refused, CATALOGO.proposal_expired]) {
      expect(def.botao).toEqual({
        tipo: "acao_e_url",
        acao: { texto: "Recriar proposta", acao: "recriar" },
        urlTexto: "Abrir proposta",
      });
      expect(botoesDaLinha(def, "r1"), def.name).toEqual([
        { tipo: "url", param: "r1" },
        { tipo: "quick_reply", payload: "acao:r1:recriar" },
      ]);
    }
  });

  it("proposal_delivered só tem o botão de URL", () => {
    expect(CATALOGO.proposal_delivered.botao).toEqual({ tipo: "url", texto: "Abrir proposta" });
    expect(botoesDaLinha(CATALOGO.proposal_delivered, "r1")).toEqual([{ tipo: "url", param: "r1" }]);
  });

  it("submissão (templates-sync) e envio (botoesDaLinha) usam a MESMA ordem — fonte única: botoesEmOrdem", () => {
    for (const def of [
      CATALOGO.proposal_completed,
      CATALOGO.proposal_refused,
      CATALOGO.proposal_expired,
      CATALOGO.proposal_delivered,
    ]) {
      const ordem = botoesEmOrdem(def.botao);
      const tiposDoEnvio = botoesDaLinha(def, "r1").map((b) => b.tipo);
      const tiposDaOrdem = ordem.map((b) => (b.tipo === "url" ? "url" : "quick_reply"));
      expect(tiposDoEnvio, def.name).toEqual(tiposDaOrdem);
    }
  });
});

describe("parametrosDoCorpo", () => {
  const linha = {
    recipient_name: "Ana Maria Corretora",
    org_name: "RE/MAX Trio",
    title: "Formulário concluído",
    params: { negocio: "Venda Apto 302" },
  };

  it("monta na ordem de {{1}}, {{2}}… — primeiro nome, org, variáveis", () => {
    expect(parametrosDoCorpo(CATALOGO.form_completed, linha)).toEqual([
      "Ana",
      "RE/MAX Trio",
      "Venda Apto 302",
    ]);
  });

  it("v3 do lembrete: segue a ordem DELE — negócio antes da org", async () => {
    const [v3] = templatesDoKind("form_reminder");
    expect(v3.name).toBe("max_formulario_pendente_v3");
    expect(parametrosDoCorpo(v3, linha)).toEqual(["Ana", "Venda Apto 302", "RE/MAX Trio"]);
  });

  /** A Meta recusa parâmetro vazio: emissor sem params não pode quebrar o envio. */
  it("nada vazio: sem nome, sem org, sem params — tudo cai no fallback", () => {
    const p = parametrosDoCorpo(CATALOGO.contract_signed, {
      recipient_name: "  ",
      org_name: "",
      title: "",
      params: null,
    });
    expect(p).toEqual(["cliente", "imobiliária", "em andamento"]);
    const q = parametrosDoCorpo(CATALOGO.support_handoff, {
      recipient_name: "",
      org_name: "",
      title: "",
      params: null,
    });
    for (const v of q) expect(v.trim()).not.toBe("");
  });

  it("quebra de linha e excesso viram uma linha curta", () => {
    const [, , negocio] = parametrosDoCorpo(CATALOGO.form_completed, {
      ...linha,
      params: { negocio: `Casa\n\tna praia ${"x".repeat(300)}` },
    });
    expect(negocio).not.toMatch(/[\n\t]/);
    expect(negocio.startsWith("Casa na praia")).toBe(true);
    expect(negocio.length).toBeLessThanOrEqual(120);
  });
});

describe("v2 transacional (Meta reclassificou 7 como MARKETING em 03/10/2026)", () => {
  const comV2 = [
    "form_completed",
    "form_reminder",
    "form_reminder_parte",
    "welcome",
    "onboarding_pending",
    "support_handoff",
    "manual_message",
    "manual_message_parte",
  ];

  /** Só o `welcome` tem v4 (PR 3, 05/10/2026). */
  const comV4 = ["welcome"];

  it("ordem de preferência: versão mais nova primeiro; os outros só v1", async () => {
    const comV3 = ["form_reminder", "form_reminder_parte", "onboarding_pending", "manual_message", "manual_message_parte"];
    for (const k of comV2) {
      const lista = templatesDoKind(k);
      const v1 = lista[lista.length - 1];
      const sufixos = [...(comV4.includes(k) ? ["_v4"] : []), ...(comV3.includes(k) ? ["_v3"] : []), "_v2"];
      const esperado = [...sufixos.map((suf) => `${v1.name}${suf}`), v1.name];
      expect(lista.map((d) => d.name), k).toEqual(esperado);
    }
    for (const k of ["contract_signed", "contract_signed_parte", "form_completed_parte", "survey_invite"]) {
      expect(templatesDoKind(k), k).toHaveLength(1);
    }
    expect(templatesDoKind("deal_sla_breached")).toEqual([]);
  });

  it(
    "toda versão tem as MESMAS variáveis (em qualquer ordem); botões iguais ao v1 — " +
      "exceto o TEXTO do botão no v4 do welcome (\"Criar senha\", decisão do Olavo, 05/10/2026)",
    async () => {
        for (const k of comV2) {
        const lista = templatesDoKind(k);
        const v1 = lista[lista.length - 1];
        for (const d of lista) {
          const chave = (v: unknown) => JSON.stringify(v);
          expect(d.vars.map(chave).sort(), d.name).toEqual(v1.vars.map(chave).sort());
          if (d.name.endsWith("_v4")) continue;
          expect(d.botao, d.name).toEqual(v1.botao);
        }
      }
    }
  );

  it("v3 sem lembrete nem suspense — o que manteve os v2 em MARKETING", async () => {
    for (const k of comV2) {
      const d = templatesDoKind(k)[0];
      if (!d.name.endsWith("_v3")) continue;
      expect(d.body, d.name).not.toMatch(/ainda|incomplet|continue|enviou uma mensagem/i);
    }
  });

  it("v2 sem apresentação, convite ou suspense — o que levou ao MARKETING", async () => {
    for (const k of comV2) {
      for (const d of templatesDoKind(k).slice(0, -1))
        expect(d.body, d.name).not.toMatch(/Eu sou o Max|Se quiser saber|é só perguntar|avisa:|tem uma mensagem para você/i);
    }
  });
});

describe("parâmetro obrigatório (PR 3 — proposal_*, 05/10/2026)", () => {
  const base = { recipient_name: "Carlos", org_name: "RE/MAX Trio", title: "x" };

  it("templates antigos não têm paramsObrigatorios — sempre usáveis, mesmo sem params", () => {
    expect(CATALOGO.form_completed.paramsObrigatorios).toBeUndefined();
    expect(templateUsavel(CATALOGO.form_completed, { ...base, params: null })).toBe(true);
    expect(templateUsavel(CATALOGO.support_handoff, { ...base, params: null })).toBe(true);
  });

  it("proposal_completed: sem `proposta` não é usável; com `proposta`, é", () => {
    expect(CATALOGO.proposal_completed.paramsObrigatorios).toEqual(["proposta"]);
    expect(templateUsavel(CATALOGO.proposal_completed, { ...base, params: null })).toBe(false);
    expect(templateUsavel(CATALOGO.proposal_completed, { ...base, params: { proposta: "" } })).toBe(false);
    expect(templateUsavel(CATALOGO.proposal_completed, { ...base, params: { proposta: "  " } })).toBe(false);
    expect(
      templateUsavel(CATALOGO.proposal_completed, { ...base, params: { proposta: "PROP-1" } })
    ).toBe(true);
  });

  it("proposal_refused/proposal_delivered: faltando `proposta` OU `quem`, não é usável", () => {
    for (const def of [CATALOGO.proposal_refused, CATALOGO.proposal_delivered]) {
      expect(def.paramsObrigatorios, def.name).toEqual(["proposta", "quem"]);
      expect(templateUsavel(def, { ...base, params: { proposta: "PROP-1" } }), def.name).toBe(false);
      expect(templateUsavel(def, { ...base, params: { quem: "o proprietário" } }), def.name).toBe(false);
      expect(
        templateUsavel(def, { ...base, params: { proposta: "PROP-1", quem: "o proprietário" } }),
        def.name
      ).toBe(true);
    }
  });

  it("parametroObrigatorioFaltando aponta a PRIMEIRA chave que falta", () => {
    expect(parametroObrigatorioFaltando(CATALOGO.proposal_refused, { ...base, params: null })).toBe(
      "proposta"
    );
    expect(
      parametroObrigatorioFaltando(CATALOGO.proposal_refused, { ...base, params: { proposta: "PROP-1" } })
    ).toBe("quem");
    expect(
      parametroObrigatorioFaltando(CATALOGO.proposal_refused, {
        ...base,
        params: { proposta: "PROP-1", quem: "o proprietário" },
      })
    ).toBeNull();
    expect(parametroObrigatorioFaltando(CATALOGO.form_completed, { ...base, params: null })).toBeNull();
  });

  it("presente, os valores certos saem na ordem de {{1}}, {{2}}…", () => {
    expect(
      parametrosDoCorpo(CATALOGO.proposal_completed, {
        recipient_name: "Carlos Souza",
        org_name: "RE/MAX Trio",
        title: "x",
        params: { proposta: "PROP-0042 Apto Rua das Flores" },
      })
    ).toEqual(["Carlos", "PROP-0042 Apto Rua das Flores", "RE/MAX Trio"]);

    expect(
      parametrosDoCorpo(CATALOGO.proposal_refused, {
        recipient_name: "Carlos Souza",
        org_name: "RE/MAX Trio",
        title: "x",
        params: { proposta: "PROP-0042 Apto Rua das Flores", quem: "pelo proprietário" },
      })
    ).toEqual(["Carlos", "PROP-0042 Apto Rua das Flores", "RE/MAX Trio", "pelo proprietário"]);
  });
});

/**
 * Atividades agendadas (spec 2026-10-14, decisão do Olavo): fora da janela de
 * 24h sai UM aviso neutro, e só o primeiro. Os dois kinds apontam para o MESMO
 * template (como `manual_message` e `manual_message_parte`).
 */
describe("atividades pendentes (2026-10-14)", () => {
  const linha = {
    recipient_name: "Carlos Souza",
    org_name: "RE/MAX Trio",
    title: "Nova atividade para você: Conferir comprovante do sinal",
    params: {
      quem: "Marina Lopes",
      atividade: "Conferir comprovante do sinal",
      negocio: "Apto 142 · Rua Itapeva 538",
      quando: "hoje, 14/10 (dia inteiro)",
      recado: "O comprovante chegou por e-mail hoje cedo.",
    },
  };

  it("activity_assigned e activity_due usam o MESMO template neutro", () => {
    expect(CATALOGO.activity_assigned.name).toBe("max_atividades_pendentes");
    expect(CATALOGO.activity_due).toBe(CATALOGO.activity_assigned);
    expect(templatesDoKind("activity_assigned").map((d) => d.name)).toEqual([
      "max_atividades_pendentes_v2",
      "max_atividades_pendentes",
    ]);
    expect(templatesDoKind("activity_due").map((d) => d.name)).toEqual([
      "max_atividades_pendentes_v2",
      "max_atividades_pendentes",
    ]);
  });

  it("activity_due_soon (lembrete antes do prazo) usa o MESMO template neutro, fora da janela", () => {
    expect(CATALOGO.activity_due_soon).toBe(CATALOGO.activity_assigned);
    expect(templatesDoKind("activity_due_soon").map((d) => d.name)).toEqual([
      "max_atividades_pendentes_v2",
      "max_atividades_pendentes",
    ]);
  });

  it("sem repetição na submissão: o template aparece UMA vez em todosOsTemplates", () => {
    expect(todosOsTemplates().filter((d) => d.name === "max_atividades_pendentes")).toHaveLength(1);
    expect(todosOsTemplates().filter((d) => d.name === "max_atividades_pendentes_v2")).toHaveLength(1);
  });

  it("v2: mesmo texto e variáveis do v1, botão 'Ver atividades' vira resposta rápida `ok` (o v1 não muda)", () => {
    const [v2, v1] = templatesDoKind("activity_assigned");
    expect(v2.name).toBe("max_atividades_pendentes_v2");
    expect(v2.lang).toBe("pt_BR");
    expect(v2.category).toBe("UTILITY");
    expect(v2.body).toBe(v1.body);
    expect(v2.vars).toEqual(v1.vars);
    expect(v2.exemplos).toEqual(v1.exemplos);
    expect(v2.botao).toEqual({ tipo: "ok", texto: "Ver atividades" });
    expect(botoesEmOrdem(v2.botao)).toEqual([{ tipo: "quick_reply", texto: "Ver atividades", prefixo: "ok" }]);
    expect(botoesDaLinha(v2, "r1")).toEqual([{ tipo: "quick_reply", payload: "ok:r1" }]);
    expect(parametrosDoCorpo(v2, linha)).toEqual(["Carlos", "RE/MAX Trio"]);
    expect(v2.umPorJanela).toBe(true);
    // v1 intacto: trocar o botão de um template aprovado o marcaria DIVERGENTE.
    expect(v1.botao).toEqual({ tipo: "url", texto: "Ver atividades" });
    expect(templatesDoKind("activity_due")[0]).toBe(v2);
    expect(templatesDoKind("activity_due_soon")[0]).toBe(v2);
  });

  it("aceite: só a linha de atividade que saiu pelo v2 (botão ok) guarda o corpo até o toque", () => {
    expect(KINDS_COM_ACEITE).not.toContain("activity_assigned");
    expect(templatesDeAtividadeComAceite()).toEqual(["max_atividades_pendentes_v2"]);
    for (const k of KINDS_ATIVIDADE) {
      expect(entregaPorAceite(k, "max_atividades_pendentes_v2"), k).toBe(true);
      expect(entregaPorAceite(k, "max_atividades_pendentes"), k).toBe(false);
      // Texto livre (sem template, ex.: Newton ou janela aberta): já foi entregue inteiro.
      expect(entregaPorAceite(k, null), k).toBe(false);
    }
    // Os kinds de sempre continuam valendo com qualquer template; os fora da régua, nunca.
    expect(entregaPorAceite("manual_message", "max_mensagem_imobiliaria")).toBe(true);
    expect(entregaPorAceite("manual_message", null)).toBe(false);
    expect(entregaPorAceite("form_completed", "max_atividades_pendentes_v2")).toBe(false);
    expect(entregaPorAceite("activity_completed", "max_atividades_pendentes_v2")).toBe(false);
  });

  it("corpo neutro: só nome e org, sem dado da atividade, botão 'Ver atividades' (URL)", () => {
    const def = CATALOGO.activity_assigned;
    expect(def.body).toBe("Olá, {{1}}! Você tem atividades pendentes na {{2}}. Toque no botão abaixo para ver.");
    expect(def.vars).toEqual(["nome", "org"]);
    expect(def.category).toBe("UTILITY");
    expect(def.botao).toEqual({ tipo: "url", texto: "Ver atividades" });
    expect(botoesDaLinha(def, "r1")).toEqual([{ tipo: "url", param: "r1" }]);
    expect(parametrosDoCorpo(def, linha)).toEqual(["Carlos", "RE/MAX Trio"]);
  });

  it("não exige params: o emissor manda o recado e o resto sem que o template dependa deles", () => {
    expect(CATALOGO.activity_assigned.paramsObrigatorios).toBeUndefined();
    expect(templateUsavel(CATALOGO.activity_assigned, { ...linha, params: null })).toBe(true);
    expect(parametroObrigatorioFaltando(CATALOGO.activity_assigned, { ...linha, params: null })).toBeNull();
  });

  it("só os templates de atividade (v1, v2 e v5) são 'um por janela'", () => {
    expect(CATALOGO.activity_assigned.umPorJanela).toBe(true);
    expect(todosOsTemplates().filter((d) => d.umPorJanela).map((d) => d.name).sort()).toEqual([
      "max_atividades_pendentes",
      "max_atividades_pendentes_v2",
      "max_atividades_v5",
    ]);
  });

  it("activity_completed/commented/refused continuam FORA da régua (decisão de 14/10/2026)", () => {
    for (const k of ["activity_completed", "activity_commented", "activity_refused"]) expect(templateDoKind(k), k).toBeNull();
  });
});

describe("aviso do portal do negócio à parte (2026-10-20)", () => {
  const d = CATALOGO.portal_notice_parte;

  it("corpo de status: só nome e org, sem dado do negócio nem suspense", () => {
    expect(d.name).toBe("max_portal_aviso_parte");
    expect(d.vars).toEqual(["nome", "org"]);
    expect(d.body).not.toMatch(/ainda|incomplet|continue|tem uma mensagem|avisa:/i);
  });

  it("só o botão de URL — a parte responde pelo link, não pelo Max", () => {
    expect(botoesEmOrdem(d.botao)).toEqual([{ tipo: "url", texto: "Ver atualização" }]);
    expect(KINDS_COM_ACEITE).not.toContain("portal_notice_parte");
  });

  it("não exige params: o emissor manda `negocio`, mas o template não depende dele", () => {
    expect(templateUsavel(d, { recipient_name: "Carlos", org_name: "RE/MAX Trio", title: "x", params: null })).toBe(true);
  });

  it("não é 'um por janela': o emissor já limita a 1 aviso por hora", () => {
    expect(d.umPorJanela).toBeUndefined();
  });
});

describe("resumo do horário marcado (2026-11-02)", () => {
  const d = CATALOGO.horario_marcado;
  const linha = { recipient_name: "Ana Souza", org_name: "RE/MAX Trio", title: "3 atualizações desde 18h de ontem", params: { total: "3" } };

  it("corpo de status com a contagem no título, sem tom de lembrete", () => {
    expect(d.name).toBe("max_resumo_avisos");
    expect(d.category).toBe("UTILITY");
    expect(d.vars).toEqual(["nome", "org", "titulo"]);
    expect(d.body).not.toMatch(/ainda|incomplet|continue|tem uma mensagem|avisa:/i);
    expect(parametrosDoCorpo(d, linha)).toEqual(["Ana", "RE/MAX Trio", "3 atualizações desde 18h de ontem"]);
  });

  it("só o botão de URL (/avisos), sem resposta pelo Max", () => {
    expect(botoesEmOrdem(d.botao)).toEqual([{ tipo: "url", texto: "Ver avisos" }]);
    expect(KINDS_COM_ACEITE).not.toContain("horario_marcado");
  });

  it("não exige params e não é 'um por janela': o emissor manda um lote por horário", () => {
    expect(templateUsavel(d, { ...linha, params: null })).toBe(true);
    expect(d.umPorJanela).toBeUndefined();
    expect(templatesDoKind("horario_marcado").map((t) => t.name)).toEqual(["max_resumo_avisos"]);
  });
});

describe("autorização do iList (2026-12-08)", () => {
  const KIND = "ilist_autorizacao_pendente";
  /** O que o contractmaker manda ao `/notify` (R3-4). */
  const linha = {
    recipient_name: "Ana Souza",
    org_name: "RE/MAX Trio",
    title: "Autorização do iList",
    params: { negocio: "Venda Apto 302", aviso: "trocar o preço para R$ 850 mil" },
  };

  it.each([
    ["sem params", null],
    ["sem a chave `aviso`", { negocio: "Venda Apto 302" }],
    ["`aviso` vazio", { negocio: "Venda Apto 302", aviso: "" }],
    ["`aviso` só com espaços", { negocio: "Venda Apto 302", aviso: "   " }],
    ["`aviso` com \\n", { negocio: "Venda Apto 302", aviso: "trocar o preço\npara R$ 850 mil" }],
    ["`aviso` com \\r", { negocio: "Venda Apto 302", aviso: "trocar o preço\rpara R$ 850 mil" }],
    ["`aviso` só com tab", { negocio: "Venda Apto 302", aviso: "\t\t" }],
  ] as Array<[string, Record<string, string> | null]>)("NEGADO, %s: não gera template", (_caso, params) => {
    const candidatos = templatesDoKindComV5(KIND);
    // O kind está na régua: a recusa é do parâmetro, não de template inexistente.
    expect(candidatos).toHaveLength(1);
    expect(candidatos.filter((d) => templateUsavel(d, { ...linha, params }))).toEqual([]);
    expect(parametroObrigatorioFaltando(candidatos[0], { ...linha, params })).toBe("aviso");
  });

  it("vetor fixo: nome do template e lista ordenada exata", () => {
    const candidatos = templatesDoKindComV5(KIND);
    expect(candidatos.map((d) => d.name)).toEqual(["max_ilist_autorizacao_v2"]);
    const [d] = candidatos;
    expect(templateUsavel(d, linha)).toBe(true);
    expect(parametrosDoCorpo(d, linha)).toEqual([
      "Ana",
      "Venda Apto 302",
      "trocar o preço para R$ 850 mil",
    ]);
  });

  it("tab no meio do `aviso` não é quebra de linha: sai, com o tab virando espaço", () => {
    const [d] = templatesDoKindComV5(KIND);
    const comTab = { ...linha, params: { negocio: "Venda Apto 302", aviso: "trocar o preço\tpara R$ 850 mil" } };
    expect(templateUsavel(d, comTab)).toBe(true);
    expect(parametrosDoCorpo(d, comTab)[2]).toBe("trocar o preço para R$ 850 mil");
  });

  it("`aviso` com mais de 120 caracteres: corta em 119 + reticências (120 no total)", () => {
    const [d] = templatesDoKindComV5(KIND);
    const p = parametrosDoCorpo(d, { ...linha, params: { negocio: "Venda Apto 302", aviso: "a".repeat(150) } })[2];
    expect(p).toBe(`${"a".repeat(119)}…`);
    expect(p).toHaveLength(120);
  });

  it("`aviso` com exatamente 120 caracteres: sai inteiro, sem reticências", () => {
    const [d] = templatesDoKindComV5(KIND);
    const exato = "a".repeat(120);
    expect(parametrosDoCorpo(d, { ...linha, params: { negocio: "Venda Apto 302", aviso: exato } })[2]).toBe(exato);
  });

  it("121 caracteres: corta em 119 + reticências", () => {
    expect(parametroCurto("a".repeat(121))).toBe(`${"a".repeat(119)}…`);
  });

  it("espaço na posição 119: o corte não termina em espaço e fica com menos de 120", () => {
    const p = parametroCurto(`${"a".repeat(118)} ${"b".repeat(10)}`);
    expect(p).toBe(`${"a".repeat(118)}…`);
    expect(Array.from(p)).toHaveLength(119);
  });

  it("emoji nas posições 119-120 (UTF-16): o corte nunca parte o emoji ao meio", () => {
    const p = parametroCurto(`${"a".repeat(118)}😀😀bb`);
    expect(p).toBe(`${"a".repeat(118)}😀…`);
    expect(p).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
    expect(Array.from(p)).toHaveLength(120);
  });

  it("o motivo da recusa separa quebra de linha de parâmetro ausente", () => {
    const [d] = templatesDoKindComV5(KIND);
    expect(parametroInvalido(d, { ...linha, params: { negocio: "Venda Apto 302", aviso: "a\nb" } })).toEqual({
      param: "aviso",
      motivo: "quebra_de_linha",
    });
    expect(parametroInvalido(d, { ...linha, params: { negocio: "Venda Apto 302" } })).toEqual({
      param: "aviso",
      motivo: "ausente",
    });
    expect(parametroInvalido(d, linha)).toBeNull();
  });

  it("o v1, que a Meta classificou como MARKETING, não é mais usado nem submetido", () => {
    expect(todosOsTemplates().map((d) => d.name)).not.toContain("max_ilist_autorizacao");
  });

  it("texto e exemplo exatos aprovados pelo Olavo (08/12/2026)", () => {
    const d = CATALOGO[KIND];
    expect(d.body).toBe(
      "Olá, {{1}}. O anúncio do negócio {{2}} aguarda sua autorização no iList: {{3}}. Abra o negócio para decidir.",
    );
    expect(d.body.replace(/\{\{(\d)\}\}/g, (_m, n) => d.exemplos[Number(n) - 1])).toBe(
      "Olá, Ana. O anúncio do negócio Venda Apto 302 aguarda sua autorização no iList: trocar o preço para R$ 850 mil. Abra o negócio para decidir.",
    );
    expect(d.lang).toBe("pt_BR");
    expect(d.category).toBe("UTILITY");
  });

  it("botão de URL 'Abrir negócio' (o `/r/<id>` leva ao linkUrl), sem resposta pelo Max", () => {
    const d = CATALOGO[KIND];
    expect(botoesEmOrdem(d.botao)).toEqual([{ tipo: "url", texto: "Abrir negócio" }]);
    expect(botoesDaLinha(d, "r1")).toEqual([{ tipo: "url", param: "r1" }]);
    expect(KINDS_COM_ACEITE).not.toContain(KIND);
    expect(d.umPorJanela).toBeUndefined();
  });

  it("a recusa por quebra de linha é SÓ deste template: os antigos seguem saindo", () => {
    const comQuebra = { ...linha, params: { proposta: "PROP\n1", quem: "o\r\nproprietário" } };
    for (const def of [CATALOGO.proposal_completed, CATALOGO.proposal_refused]) {
      expect(templateUsavel(def, comQuebra), def.name).toBe(true);
      expect(parametroObrigatorioFaltando(def, comQuebra), def.name).toBeNull();
    }
    expect(parametrosDoCorpo(CATALOGO.proposal_refused, comQuebra)).toContain("PROP 1");
    expect(
      todosOsTemplates()
        .filter((d) => d.paramsSemQuebra)
        .map((d) => [d.name, d.paramsSemQuebra]),
    ).toEqual([["max_ilist_autorizacao_v2", ["aviso"]]]);
  });
});

describe("renderMessage: link no texto livre", () => {
  const base = { title: "Proposta entregue", link_url: "https://x.test/pipeline/propostas/p1", org_name: "Newcore", recipient_name: "Olavo Piton" };

  it("corpo que já traz o link: não repete o link_url", () => {
    const texto = renderMessage({ ...base, body: "A proposta chegou ao destinatário. https://x.test/pipeline/propostas/p1" });
    expect(texto.split("https://x.test/pipeline/propostas/p1").length - 1).toBe(1);
  });

  it("corpo sem link: o link_url vai em parágrafo próprio (controle)", () => {
    expect(renderMessage({ ...base, body: "A proposta chegou ao destinatário." })).toBe(
      "Oi, Olavo! *Proposta entregue*\n\nA proposta chegou ao destinatário.\n\nhttps://x.test/pipeline/propostas/p1\n\n_Newcore_");
  });
});

/**
 * Famílias de avisos da equipe (25/10/2026): 54 de 126 notificações dos
 * últimos 30 dias morreram em `fora_da_regua` porque o kind não tinha template.
 * Cada kind abaixo tem que sair do 24h com um template; os params saem de um
 * payload realista do contractmaker (`user-channels.ts` / `deal-events.ts` /
 * `activities/notify.ts`).
 */
describe("famílias de avisos da equipe (fora_da_regua, 25/10/2026)", () => {
  const base = { recipient_name: "Ana Maria Corretora", org_name: "RE/MAX Trio" };
  /** O sino (`user-channels.ts`) manda só título/org/nome/link — nunca `params`. */
  const doSino = (title: string) => ({ ...base, title, params: null });

  const casos: Array<{
    kinds: string[];
    template: string;
    botao: string;
    linha: { recipient_name: string; org_name: string; title: string; params: Record<string, string> | null };
    params: string[];
  }> = [
    {
      kinds: ["envelope_signed", "envelope_refused", "envelope_email_failed", "contract_signed_status"],
      template: "max_assinatura_status",
      botao: "Abrir negócio",
      linha: doSino("Assinatura recusada"),
      params: ["Ana", "RE/MAX Trio", "Assinatura recusada"],
    },
    {
      kinds: [
        "proposal_accepted_party",
        "proposal_send_canceled",
        "proposal_aceite_not_delivered",
        "proposal_email_failed",
        "proposal_created_status",
        "proposal_decision_status",
      ],
      template: "max_proposta_status",
      botao: "Abrir proposta",
      linha: doSino("Parte aceitou a proposta"),
      params: ["Ana", "RE/MAX Trio", "Parte aceitou a proposta"],
    },
    {
      // Motor de eventos do negócio (com `negocio`/`etapa`) e o sino (sem nada).
      kinds: [
        "stage_change",
        "deal_stage_change",
        "contract_sent",
        "deal_contract_sent",
        "portal_comment",
        "deal_portal_comment",
        "activity_partner_notice",
        "external_partner_notice",
        "certidao_parceiro_confirmada",
        "external_collaboration_action",
      ],
      template: "max_negocio_andamento",
      botao: "Abrir negócio",
      linha: { ...base, title: "Status do negócio atualizado", params: { negocio: "Venda Apto 302", etapa: "Assinatura" } },
      params: ["Ana", "RE/MAX Trio", "Status do negócio atualizado", "Venda Apto 302"],
    },
    {
      kinds: ["participant_completed"],
      template: "max_formulario_andamento",
      botao: "Abrir formulário",
      linha: doSino("Comprador preencheu os dados"),
      params: ["Ana", "RE/MAX Trio", "Comprador preencheu os dados"],
    },
    {
      kinds: ["certidao_problem"],
      template: "max_certidao_atencao",
      botao: "Abrir relatório",
      linha: doSino("Certidão não saiu: Matrícula 12345 - Maria Souza"),
      params: ["Ana", "RE/MAX Trio"],
    },
    {
      kinds: ["certidao_batch_complete"],
      template: "max_certidoes_concluidas",
      botao: "Abrir relatório",
      linha: doSino("Certidões concluídas: Matrícula 12345 - Maria Souza"),
      params: ["Ana", "RE/MAX Trio"],
    },
  ];

  it.each(casos.flatMap((c) => c.kinds.map((k) => [k, c] as const)))("%s sai por template na família certa", (kind, c) => {
    const def = templateDoKind(kind);
    expect(def, kind).not.toBeNull();
    expect(def!.name).toBe(c.template);
    expect(def!.category).toBe("UTILITY");
    expect(def!.lang).toBe("pt_BR");
    // Uma só versão: nada de v2/v3 para uma família nova.
    expect(templatesDoKind(kind).map((d) => d.name)).toEqual([c.template]);
    // Sem `paramsObrigatorios`: o sino não manda `proposta`/`quem`; exigir = continuar perdendo o aviso.
    expect(def!.paramsObrigatorios).toBeUndefined();
    expect(templateUsavel(def!, c.linha)).toBe(true);
    expect(botoesEmOrdem(def!.botao)).toEqual([{ tipo: "url", texto: c.botao }]);
    expect(botoesDaLinha(def!, "r1")).toEqual([{ tipo: "url", param: "r1" }]);
    expect(parametrosDoCorpo(def!, c.linha)).toEqual(c.params);
  });

  it("certidao_parceiro_confirmada: título só com o escritório; sem params cai no fallback do negócio e quem/aviso ficam fora do corpo", () => {
    const def = templateDoKind("certidao_parceiro_confirmada")!;
    const completa = {
      ...base,
      title: "Costa e Cancilleri confirmou uma certidão",
      params: { quem: "Dra. Paula", escritorio: "Costa e Cancilleri", negocio: "Venda Apto 302", aviso: "Certidão trabalhista confirmada" },
    };
    const corpo = parametrosDoCorpo(def, completa);
    expect(corpo).toEqual(["Ana", "RE/MAX Trio", "Costa e Cancilleri confirmou uma certidão", "Venda Apto 302"]);
    expect(corpo.join(" ")).not.toContain("Dra. Paula");
    const semParams = parametrosDoCorpo(def, { ...completa, params: null });
    expect(semParams).toHaveLength(4);
    expect(semParams[3]).not.toContain("Venda Apto 302");
  });

  it.each(["external_partner_notice", "certidao_parceiro_confirmada", "external_collaboration_action"])(
    "%s (aviso do parceiro à equipe) reusa max_negocio_andamento, sem template novo",
    (kind) => {
      const def = templateDoKind(kind)!;
      expect(def).toBe(templateDoKind("stage_change"));
      expect(templatesDoKind(kind).map((d) => d.name)).toEqual(["max_negocio_andamento"]);
      const linha = {
        ...base,
        title: "Costa e Cancilleri avisou: RG pendente",
        params: { quem: "Dra. Paula", escritorio: "Costa e Cancilleri", negocio: "Venda Apto 302", aviso: "RG pendente" },
      };
      expect(templateUsavel(def, linha)).toBe(true);
      expect(parametrosDoCorpo(def, linha)).toEqual(["Ana", "RE/MAX Trio", "Costa e Cancilleri avisou: RG pendente", "Venda Apto 302"]);
      expect(botoesEmOrdem(def.botao)).toEqual([{ tipo: "url", texto: "Abrir negócio" }]);
    },
  );

  it("activity_partner_notice (aviso do escritório parceiro) reusa max_negocio_andamento: título em {{3}}, negócio em {{4}}, botão no linkUrl", () => {
    const def = templateDoKind("activity_partner_notice")!;
    // Mesma definição do `stage_change` (nenhum template novo para a Meta).
    expect(def).toBe(templateDoKind("stage_change"));
    expect(def.name).toBe("max_negocio_andamento");
    expect(templatesDoKind("activity_partner_notice").map((d) => d.name)).toEqual(["max_negocio_andamento"]);
    const linha = {
      ...base,
      title: "Aviso do escritório: Escritura marcada para quinta",
      // Chaves de `metadata.maxParams` do contractmaker (tetos 60/60/60/80).
      params: {
        quem: "Dra. Paula",
        escritorio: "Costa e Cancilleri",
        negocio: "Venda Apto 302",
        aviso: "Escritura marcada para quinta",
      },
    };
    expect(templateUsavel(def, linha)).toBe(true);
    const ps = parametrosDoCorpo(def, linha);
    expect(ps).toEqual(["Ana", "RE/MAX Trio", "Aviso do escritório: Escritura marcada para quinta", "Venda Apto 302"]);
    expect(ps[2]).toBe(linha.title);
    expect(ps[3]).toBe(linha.params.negocio);
    // O botão "Abrir negócio" é de URL: o parâmetro é o id da linha, que `/r/<id>` redireciona para o `link_url`.
    expect(botoesEmOrdem(def.botao)).toEqual([{ tipo: "url", texto: "Abrir negócio" }]);
    expect(botoesDaLinha(def, "r1")).toEqual([{ tipo: "url", param: "r1" }]);
    // Sem `negocio` cai no fallback, nunca vazio.
    expect(parametrosDoCorpo(def, { ...linha, params: null })[3]).toBe("em andamento");
  });

  describe("avisos do check-in do Desempenho (chave MAX_CHECKIN_TEMPLATE, desligada por padrão)", () => {
    const kinds = ["desempenho_checkin_aberto", "desempenho_checkin_lembrete", "desempenho_checkin_cobranca"];
    afterEach(() => vi.unstubAllEnvs());

    it.each([["ausente", undefined], ["vazia", ""], ["false", "false"], ["1", "1"], ["TRUE", "TRUE"]])(
      "chave %s: FORA DA RÉGUA, como antes (sem template, nem em `CATALOGO`)",
      (_n, valor) => {
        if (valor === undefined) vi.stubEnv("MAX_CHECKIN_TEMPLATE", undefined as unknown as string);
        else vi.stubEnv("MAX_CHECKIN_TEMPLATE", valor);
        for (const k of kinds) {
          expect(templateDoKind(k), k).toBeNull();
          expect(templatesDoKind(k), k).toEqual([]);
          expect(templatesDoKindComV5(k), k).toEqual([]);
          expect(CATALOGO[k], k).toBeUndefined();
        }
      }
    );

    it("chave ligada (true): reusam max_negocio_andamento (nenhum template novo para a Meta): título em {{3}}, `em andamento` em {{4}}, botão no linkUrl", () => {
      vi.stubEnv("MAX_CHECKIN_TEMPLATE", "true");
      for (const k of kinds) {
        const def = templateDoKind(k)!;
        expect(def, k).toBe(templateDoKind("stage_change"));
        expect(templatesDoKind(k).map((d) => d.name), k).toEqual(["max_negocio_andamento"]);
        // Só o V5 (que exige `aviso` v1, que o ContractMaker não manda aqui) ficaria à frente: não existe para estes kinds.
        expect(templatesDoKindComV5(k).map((d) => d.name), k).toEqual(["max_negocio_andamento"]);
        // Corpo do ContractMaker: `params: { prazo }`, sem `negocio` (o check-in não é de um negócio).
        const linha = { ...base, title: "Seu check-in fecha segunda às 12h", params: { prazo: "segunda às 12h" } };
        expect(templateUsavel(def, linha), k).toBe(true);
        const ps = parametrosDoCorpo(def, linha);
        expect(ps[2], k).toBe("Seu check-in fecha segunda às 12h");
        expect(ps[3], k).toBe("em andamento");
        expect(botoesDaLinha(def, "r1"), k).toEqual([{ tipo: "url", param: "r1" }]);
      }
    });

    it("ligar a chave não muda o template dos outros kinds nem a lista de templates a submeter", () => {
      const antes = todosOsTemplates().map((t) => t.name).sort();
      vi.stubEnv("MAX_CHECKIN_TEMPLATE", "true");
      expect(todosOsTemplates().map((t) => t.name).sort()).toEqual(antes);
    });
  });

  it("nenhum kind de parte (`*_parte`) usa template de família: família é só para a equipe", () => {
    const familias = new Set(casos.map((c) => c.template));
    for (const k of Object.keys(CATALOGO).filter((k) => k.endsWith("_parte")))
      expect(familias.has(templateDoKind(k)!.name), k).toBe(false);
  });

  it("os kinds da mesma família compartilham o MESMO template (um para submeter à Meta)", () => {
    for (const c of casos) for (const k of c.kinds) expect(templateDoKind(k), k).toBe(templateDoKind(c.kinds[0]));
  });

  it("seis templates novos, todos UTILITY, com os nomes esperados", () => {
    const nomes = todosOsTemplates()
      .map((t) => t.name)
      .filter((n) => /^max_(assinatura_status|proposta_status|negocio_andamento|formulario_andamento|certidao_atencao|certidoes_concluidas)$/.test(n))
      .sort();
    expect(nomes).toEqual(casos.map((c) => c.template).sort());
  });

  it("sem params (sino): `negocio` cai no fallback e nenhum parâmetro sai vazio", () => {
    const sino = { ...base, title: "Contrato enviado para assinatura", params: null };
    expect(parametrosDoCorpo(templateDoKind("deal_contract_sent")!, sino)).toEqual([
      "Ana",
      "RE/MAX Trio",
      "Contrato enviado para assinatura",
      "em andamento",
    ]);
    // Título vazio e org vazia: fallback, nunca "".
    for (const c of casos)
      for (const v of parametrosDoCorpo(templateDoKind(c.kinds[0])!, { recipient_name: " ", org_name: "", title: "", params: null }))
        expect(v.trim()).not.toBe("");
  });

  it("certidões NÃO levam o título (o rótulo da certidão pode trazer nome de pessoa)", () => {
    for (const k of ["certidao_problem", "certidao_batch_complete"]) {
      expect(templateDoKind(k)!.vars, k).not.toContain("titulo");
      const ps = parametrosDoCorpo(templateDoKind(k)!, doSino("Certidão não saiu: Matrícula - Maria Souza"));
      expect(ps.join(" "), k).not.toMatch(/Maria|Matrícula/);
    }
    // Texto concreto (S1 do review): cada um diz o que aconteceu, nunca "há uma atualização".
    expect(templateDoKind("certidao_problem")!.body).toMatch(/precisa de atenção/);
    expect(templateDoKind("certidao_batch_complete")!.body).toMatch(/foi concluído/);
  });

  it("texto de STATUS, sem tom de lembrete/convite (o que levou outros templates à MARKETING)", () => {
    for (const c of casos) {
      const def = templateDoKind(c.kinds[0])!;
      expect(def.body, def.name).toMatch(/^Olá, \{\{1\}\}! (Status|Andamento|Atualização) /);
      expect(def.body, def.name).not.toMatch(/ainda|incomplet|continue|lembrete|aproveite|não perca|responda|oferta/i);
    }
  });

  it("não afeta o que já era da régua: mesmos templates e botões dos kinds antigos", () => {
    expect(templateDoKind("form_completed")!.name).toBe("max_formulario_concluido_v2");
    expect(templateDoKind("proposal_delivered")!.name).toBe("max_proposta_entregue");
    expect(templateDoKind("activity_assigned")!.name).toBe("max_atividades_pendentes_v2");
    expect(templateDoKind("proposal_completed")!.paramsObrigatorios).toEqual(["proposta"]);
  });

  it("deal_form_reminder reaproveita TODAS as versões do form_reminder (nenhum template novo)", () => {
    expect(templatesDoKind("deal_form_reminder").map((d) => d.name)).toEqual(templatesDoKind("form_reminder").map((d) => d.name));
    expect(templatesDoKind("deal_form_reminder").map((d) => d.name)).toEqual([
      "max_formulario_pendente_v3",
      "max_formulario_pendente_v2",
      "max_formulario_pendente",
    ]);
    // Do sino não vem `negocio`: o v3 ("Status do negócio {{2}} …") cai no fallback e ainda lê bem.
    expect(parametrosDoCorpo(templateDoKind("deal_form_reminder")!, doSino("Lembrete: formulário pendente"))).toEqual([
      "Ana",
      "em andamento",
      "RE/MAX Trio",
    ]);
  });

  it("kinds fora da régua continuam sem template — nem as famílias viram genérico", () => {
    for (const k of ["deal_sla_breached", "charge_paid", "charge_overdue", "dual_approval_pending", "transfer_failed", "certidao_data_missing", "captacao_vencida", "qualquer_coisa"]) {
      expect(templatesDoKind(k), k).toEqual([]);
    }
  });
});
