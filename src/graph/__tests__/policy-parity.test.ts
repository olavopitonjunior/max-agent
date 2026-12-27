import { describe, it, expect } from "vitest";
import { CAPABILITIES, resolverPolitica, type MaxPolicy } from "../policy";

/**
 * Vetor fixo do contrato de `GET /api/agents/profile` — a metade daqui.
 *
 * A outra metade é
 * `contractmaker/apps/web/src/lib/max/__tests__/policy-parity.test.ts`, com
 * este MESMO literal. É o análogo do `hmac-parity.test.ts` para a regra 1 da
 * governança do Max (`contractmaker/CLAUDE.md`): mudança de contrato exige PR
 * nos dois repos **e teste de vetor fixo dos dois lados**.
 *
 * ── Por que este contrato precisa do vetor tanto quanto o do HMAC ─────────
 *
 * O modo de falha do HMAC é barulhento à sua maneira: 401 em toda chamada, e
 * alguém percebe. O desta rota é **silencioso e assimétrico**: se o ImobPro
 * renomear `brokerDefault`, nada aqui quebra — este código lê um campo ausente,
 * resolve fail-closed, e o corretor comissionado simplesmente para de receber
 * as capabilities que a imobiliária configurou. Sem log, sem erro, sem teste
 * vermelho. Fail-closed é a postura certa e é justamente o que esconde a
 * divergência.
 *
 * O literal abaixo é literal de propósito, e não montado a partir dos tipos: um
 * fixture derivado do próprio código acompanharia a renomeação em silêncio, que
 * é o defeito que ele deveria pegar.
 *
 * ── Duas correções que o code review exigiu neste vetor, e as duas valem
 * registro porque um vetor normativo errado congela o erro nos dois repos:
 *
 * 1. **As chaves de `byRole` são CHAVES DE POLÍTICA, não valores crus de
 *    `OrgMembership.role`.** Duas formas são válidas:
 *      - o preset (`owner | admin | finance | sales | viewer | gerente | ...`);
 *      - **`custom:<CustomRole.id>`** para papel customizado de tenant.
 *
 *    A segunda forma existe porque `OrgMembership.role` grava o literal
 *    `"custom"` para TODO papel customizado, e indexar por ele dava a
 *    "Estagiário" e "Diretor" da mesma casa o mesmo teto. Quem emite a chave é
 *    o `GET /api/agents/user-scope` do ImobPro, que enxerga `customRoleId`.
 *    ⚠️ `custom` cru e `custom:<id>` são chaves DISTINTAS e não se alcançam.
 *
 *    Uma versão anterior deste texto dizia "valores reais de
 *    `OrgMembership.role`" e listava `manager`, que nem existe naquele enum.
 * 2. **O `allow` concede algo que o `brokerDefault` NÃO dá.** Antes ele
 *    repetia `deal.pending`, então nenhuma asserção conseguia mostrar que o
 *    caminho de alargamento é lido — a mesma armadilha que este arquivo já
 *    documentava para o `brokerDefault`. E `byRecipient.allow` é a ÚNICA porta
 *    de alargamento do sistema, aplicada justamente a quem não tem RBAC.
 */
const VETOR: MaxPolicy = {
  byRole: {
    admin: ["deal.list", "deal.pending"],
    sales: ["deal.list", "deal.detail", "proposal.list"],
    // Papel customizado de tenant. A chave carrega o `CustomRole.id` — o
    // literal `custom` sozinho alcançaria todos os papéis customizados da casa.
    "custom:cr_estagiario": ["deal.pending"],
  },
  byRecipient: {
    sr_wesley: { allow: ["deal.list"], deny: ["deal.detail"] },
  },
  brokerDefault: ["deal.pending"],
};

/** O JSON exato que trafega — o mesmo string do teste do outro repo. */
const VETOR_SERIALIZADO =
  '{"byRole":{"admin":["deal.list","deal.pending"],"sales":["deal.list","deal.detail","proposal.list"],' +
  '"custom:cr_estagiario":["deal.pending"]},' +
  '"byRecipient":{"sr_wesley":{"allow":["deal.list"],"deny":["deal.detail"]}},' +
  '"brokerDefault":["deal.pending"]}';

const gerente = {
  orgId: "org1",
  orgName: "RE/MAX Trio",
  kind: "user" as const,
  userId: "u1",
  userName: "Marcia",
};

/** O papel não mora no candidato — é a chave resolvida no servidor por turn. */
const PAPEL = "admin";
/** Papel customizado: a chave carrega o `CustomRole.id`, não o literal. */
const PAPEL_CUSTOM = "custom:cr_estagiario";

const corretor = {
  orgId: "org1",
  orgName: "RE/MAX Trio",
  kind: "broker" as const,
  splitRecipientId: "sr_wesley",
  label: "Wesley",
};

/**
 * Corretor SEM override no vetor — e ele existe por um motivo que só apareceu
 * quando o teste falhou.
 *
 * A primeira versão media "o `brokerDefault` é lido?" pelo Wesley, que TEM
 * override. Como o `allow` dele repete `deal.pending`, remover o
 * `brokerDefault` não mudava nada e o teste passava a afirmar algo que não
 * provava. Quem não tem override depende exclusivamente do `brokerDefault`, e
 * é nele que a chave some quando deixa de ser lida.
 */
const corretorSemOverride = {
  orgId: "org1",
  orgName: "RE/MAX Trio",
  kind: "broker" as const,
  splitRecipientId: "sr_sem_override",
  label: "Outro",
};

describe("paridade do contrato da política (lado max-agent)", () => {
  /**
   * Parsear o JSON CRU, e não o objeto literal: é a rede que está sob teste,
   * não o TypeScript. Se o outro lado mudar um nome de chave, é aqui que
   * aparece.
   */
  it("parseia o vetor serializado exatamente como o ImobPro o emite", () => {
    const politica = JSON.parse(VETOR_SERIALIZADO) as MaxPolicy;

    expect(politica).toEqual(VETOR);
    expect(resolverPolitica({ politica, sujeito: gerente, role: PAPEL })).toEqual([
      "deal.list",
      "deal.pending",
    ]);
  });

  /**
   * O `allow` do vetor concede `deal.list`, que o `brokerDefault` NÃO dá — é
   * assim que esta asserção prova que o caminho de alargamento está sendo lido.
   */
  it("o override ALARGA além do brokerDefault, e o deny continua soberano", () => {
    const politica = JSON.parse(VETOR_SERIALIZADO) as MaxPolicy;

    expect(resolverPolitica({ politica, sujeito: corretor, role: null }).sort()).toEqual([
      "deal.list",
      "deal.pending",
    ]);
  });

  /**
   * **O teste que pega a renomeação silenciosa.**
   *
   * Cada chave é removida por vez, e o resultado tem que MUDAR. Se remover
   * `brokerDefault` não alterasse nada, é porque este lado não a estaria lendo —
   * que é exatamente o estado em que uma renomeação no ImobPro nos deixaria, e
   * que o fail-closed esconderia.
   */
  /**
   * A chave de papel customizado atravessa o fio e é LIDA — e não é alcançada
   * pelo literal `custom`.
   *
   * Sem esta asserção, o vetor carregaria a chave nova sem provar nada: se o
   * ImobPro emitisse `custom` cru em vez de `custom:<id>`, tudo aqui
   * continuaria verde e "Estagiário" e "Diretor" voltariam a compartilhar teto
   * — em silêncio, que é o modo de falha que este arquivo existe para matar.
   */
  it("custom:<id> atravessa o fio, é lida, e não colide com `custom`", () => {
    const politica = JSON.parse(VETOR_SERIALIZADO) as MaxPolicy;

    expect(
      resolverPolitica({ politica, sujeito: gerente, role: PAPEL_CUSTOM })
    ).toEqual(["deal.pending"]);

    // O literal `custom` NÃO existe no vetor, então quem chegasse com ele —
    // que é o que o desenho antigo produzia — não recebe nada.
    expect(
      resolverPolitica({ politica, sujeito: gerente, role: "custom" })
    ).toEqual([]);

    // E um customRole DIFERENTE da mesma org não herda o teto do outro.
    expect(
      resolverPolitica({ politica, sujeito: gerente, role: "custom:cr_diretor" })
    ).toEqual([]);
  });

  it.each([
    ["byRole", gerente, PAPEL, ["deal.list", "deal.pending"], [] as string[]],
    ["brokerDefault", corretorSemOverride, null, ["deal.pending"], [] as string[]],
    // Sem `byRecipient`, o corretor perde o `deal.list` que só o allow dava.
    ["byRecipient", corretor, null, ["deal.list", "deal.pending"], ["deal.pending"]],
  ] as const)(
    "remover %s muda o resultado — prova que a chave é LIDA",
    (chave, sujeito, role, comAChave, semAChave) => {
      const completa = JSON.parse(VETOR_SERIALIZADO) as MaxPolicy;
      expect(
        resolverPolitica({ politica: completa, sujeito, role }).sort()
      ).toEqual([...comAChave].sort());

      const mutilada = JSON.parse(VETOR_SERIALIZADO) as Record<string, unknown>;
      delete mutilada[chave];
      expect(
        resolverPolitica({ politica: mutilada as MaxPolicy, sujeito, role }).sort()
      ).toEqual([...semAChave].sort());
    }
  );

  /**
   * A forma VAZIA é a que trafega na maioria das respostas — toda org que nunca
   * configurou nada. Tem que ser objeto com as três chaves, e o resultado tem
   * que ser nenhuma capability.
   */
  it("a forma vazia do outro lado resolve para nenhuma capability", () => {
    const vazia = JSON.parse('{"byRole":{},"byRecipient":{},"brokerDefault":[]}') as MaxPolicy;

    expect(resolverPolitica({ politica: vazia, sujeito: gerente, role: PAPEL })).toEqual([]);
    expect(resolverPolitica({ politica: vazia, sujeito: corretor, role: null })).toEqual([]);
  });

  /** O `deny` do vetor também é lido: ele tira o que o default concederia. */
  it("o deny do vetor tira o que o brokerDefault daria", () => {
    const politica = JSON.parse(VETOR_SERIALIZADO) as MaxPolicy;
    const comDetail = { ...politica, brokerDefault: ["deal.pending", "deal.detail"] };

    expect(resolverPolitica({ politica: comDetail, sujeito: corretor, role: null }).sort()).toEqual([
      "deal.list",
      "deal.pending",
    ]);
  });
});

/**
 * Vetor do CURINGA `"*"` (2026-09-22) — o padrão que o ImobPro passa a
 * emitir para org sem política própria. A outra metade, com o MESMO literal,
 * é o `policy-parity.test.ts` do contractmaker (PR do padrão de política).
 *
 * Os casos que o curinga não pode quebrar, cada um com a sua asserção:
 *  - papel customizado (`custom:<id>`, id por org) cai no curinga;
 *  - chave explícita VENCE o curinga, inclusive `[]` explícito, que nega;
 *  - sem chave de papel (`null`) é nada — nem o curinga;
 *  - o corretor comissionado NÃO herda o curinga: é `brokerDefault`.
 */
const VETOR_CURINGA_SERIALIZADO =
  '{"byRole":{"*":["deal.list","deal.detail","deal.pending","proposal.list","proposal.detail"],' +
  '"viewer":[],"sales":["deal.list"]},' +
  '"byRecipient":{},' +
  '"brokerDefault":["deal.list","deal.pending"]}';

describe("paridade do curinga `*` (lado max-agent)", () => {
  const politica = () => JSON.parse(VETOR_CURINGA_SERIALIZADO) as MaxPolicy;
  const CINCO = ["deal.list", "deal.detail", "deal.pending", "proposal.list", "proposal.detail"];

  it("papel customizado e papel sem entrada própria caem no curinga", () => {
    for (const role of ["custom:cr_diretor", "admin", "owner", "finance"]) {
      expect(resolverPolitica({ politica: politica(), sujeito: gerente, role }), role).toEqual(CINCO);
    }
  });

  it("chave explícita vence o curinga — e [] explícito NEGA", () => {
    expect(resolverPolitica({ politica: politica(), sujeito: gerente, role: "sales" })).toEqual(["deal.list"]);
    expect(resolverPolitica({ politica: politica(), sujeito: gerente, role: "viewer" })).toEqual([]);
  });

  it("sem chave de papel é nada, nem o curinga", () => {
    expect(resolverPolitica({ politica: politica(), sujeito: gerente, role: null })).toEqual([]);
    expect(resolverPolitica({ politica: politica(), sujeito: gerente, role: "  " })).toEqual([]);
  });

  it("o corretor comissionado não herda o curinga: recebe só o brokerDefault", () => {
    expect(resolverPolitica({ politica: politica(), sujeito: corretorSemOverride, role: null }).sort()).toEqual([
      "deal.list",
      "deal.pending",
    ]);
  });

  /** Sem `"*"` emitido, nada muda: é o que torna este lado inerte até o ImobPro. */
  it("política sem curinga se comporta como antes", () => {
    const semCuringa = JSON.parse(VETOR_SERIALIZADO) as MaxPolicy;
    expect(resolverPolitica({ politica: semCuringa, sujeito: gerente, role: "custom:cr_diretor" })).toEqual([]);
  });
});

/**
 * O CATÁLOGO, nome a nome, contra o do ImobPro
 * (`contractmaker/apps/web/src/lib/max/capabilities.ts::MAX_CAPABILITIES`).
 *
 * Literal copiado de lá, e não importado: são dois repos, e um fixture
 * derivado daqui acompanharia uma divergência em silêncio. O modo de falha é
 * o mesmo do resto deste arquivo — quieto: capability que o ImobPro emite e
 * este lado não conhece é DESCARTADA na leitura, e a concessão simplesmente
 * não acontece. `proposal.send` (05/10/2026) foi exatamente esse caso: o
 * padrão de lá já a emitia, e aqui ela sumia.
 */
const CATALOGO_DO_IMOBPRO = [
  "deal.list",
  "deal.detail",
  "deal.pending",
  "proposal.list",
  "proposal.detail",
  "proposal.create",
  "proposal.send",
  "proposal.delete",
  "form.create",
  "notify.manual",
  "audio.reply",
  // C5/M2 (11/10/2026): crédito Upestate, fora do padrão.
  "credit.read",
  "credit.request",
  // P8/P9 (16/10/2026): captação pelo Max, fora do padrão. `captacao.create` cobre
  // options/create/preflight; `send` e `list` têm a sua.
  "captacao.create",
  "captacao.send",
  "captacao.list",
  // v2/PR7 (19/10/2026, par do contractmaker#1863): autorização de reaproveitamento,
  // fora do padrão. Posições 16 e 17 (0-based), FIXAS.
  "captacao.autorizacao.pedir",
  "captacao.autorizacao.decidir",
      "notification.list",
      "activity.list",
      "metrics.get",
      "property.list",
      "property.detail",
      "contract.status",
      "marketing.read",
      "marketing.generate",
      "activity.write",
      "template.decisions",
      // Pendências e avisos (24/10/2026): posições 27 e 28 (0-based), FIXAS.
      "pending.summary",
      "prefs.self",
  "google.calendar.read",
  "google.calendar.write",
  "google.tasks.write",
  // Avisos da fila no pending.summary (2.8b, 15/11/2026): posição 33 (0-based), ao FIM, fora do padrão.
  "pending.avisos",
  // PR-O4cat (16/11/2026): três leituras futuras INERTES (sem verbo, fora do padrão e do
  // brokerDefault). Posições 34, 35 e 36 (0-based), ao FIM, nesta ordem.
  "certidao.status",
  "document.list",
  "charge.status",
  // Leitura de documento (15/11/2026, par do contractmaker §18.13.13): posição 37, FIXA
  // (renumerada em 17/11/2026 depois das 33 a 36 da produção). Nasce desligada e NUNCA vai ao comissionado.
  "document.read",
  // Correção de texto do documento por IA (15/11/2026, par do contractmaker #3140, max.md
  // §18.13.14): posição 38, FIXA (renumerada em 17/11/2026, depois de document.read na 37). Nasce desligada e NUNCA vai ao comissionado.
  "document.text.edit",
  // Envio de documento ao WhatsApp de quem pede (PR3, par do contractmaker §19.5.1): posição 39, FIXA.
  // Nasce desligada, fora do padrão e NUNCA vai ao comissionado.
  "document.send",
  // Desempenho pelo WhatsApp (fatia 6c, 27/12/2026, par do contractmaker §11.9 e §18.15): posições 40 a 44, FIXAS,
  // ao FIM, nesta ordem. Nascem desligadas, fora do padrão e NUNCA vão ao comissionado.
  "desempenho.get",
  "desempenho.checkin.responder",
  "desempenho.checkin.lembrar",
  "desempenho.um_a_um.agendar",
  "desempenho.combinado.concluir",
];

describe("paridade do catálogo de capabilities", () => {
  it("é o mesmo catálogo, na mesma ordem, dos dois lados", () => {
    expect([...CAPABILITIES]).toEqual(CATALOGO_DO_IMOBPRO);
  });

  /** O padrão do ImobPro (`POLITICA_PADRAO`) passa inteiro por este lado. */
  it("o padrão emitido pelo ImobPro resolve sem perder nenhuma capability", () => {
    const padrao = JSON.parse(
      '{"byRole":{"*":["deal.list","deal.pending","proposal.list","form.create","proposal.create","proposal.send","proposal.delete"]},' +
        '"byRecipient":{},"brokerDefault":["deal.list","deal.pending"]}'
    ) as MaxPolicy;
    expect(resolverPolitica({ politica: padrao, sujeito: gerente, role: "sales" })).toEqual([
      "deal.list",
      "deal.pending",
      "proposal.list",
      "form.create",
      "proposal.create",
      "proposal.send",
      "proposal.delete",
    ]);
  });

  /** Leitura de documento nasce desligada e o comissionado nunca a recebe (negado antes do permitido). */
  it("document.read: fora do padrão emitido, nunca ao comissionado; só chega a quem a org liga", () => {
    const padrao = JSON.parse(
      '{"byRole":{"*":["deal.list","deal.pending","proposal.list","form.create","proposal.create","proposal.send","proposal.delete"]},' +
        '"byRecipient":{},"brokerDefault":["deal.list","deal.pending"]}'
    ) as MaxPolicy;
    expect(resolverPolitica({ politica: padrao, sujeito: gerente, role: "sales" })).not.toContain("document.read");
    expect(resolverPolitica({ politica: padrao, sujeito: corretorSemOverride, role: null })).not.toContain("document.read");

    const ligadaAoComissionado = { byRole: { "*": ["document.read"] }, byRecipient: {}, brokerDefault: ["document.read"] } as MaxPolicy;
    expect(resolverPolitica({ politica: ligadaAoComissionado, sujeito: corretorSemOverride, role: null })).not.toContain("document.read");

    const ligada = JSON.parse('{"byRole":{"*":["proposal.list","document.read"]}}') as MaxPolicy;
    expect(resolverPolitica({ politica: ligada, sujeito: gerente, role: "sales" })).toEqual(["proposal.list", "document.read"]);
  });

  /** Correção de texto nasce desligada e o comissionado nunca a recebe (negado antes do permitido). */
  it("document.text.edit: fora do padrão emitido, nunca ao comissionado; só chega a quem a org liga", () => {
    const padrao = JSON.parse(
      '{"byRole":{"*":["deal.list","deal.pending","proposal.list","form.create","proposal.create","proposal.send","proposal.delete"]},' +
        '"byRecipient":{},"brokerDefault":["deal.list","deal.pending"]}'
    ) as MaxPolicy;
    expect(resolverPolitica({ politica: padrao, sujeito: gerente, role: "sales" })).not.toContain("document.text.edit");
    expect(resolverPolitica({ politica: padrao, sujeito: corretorSemOverride, role: null })).not.toContain("document.text.edit");

    const ligadaAoComissionado = { byRole: { "*": ["document.text.edit"] }, byRecipient: {}, brokerDefault: ["document.text.edit"] } as MaxPolicy;
    expect(resolverPolitica({ politica: ligadaAoComissionado, sujeito: corretorSemOverride, role: null })).not.toContain("document.text.edit");

    const ligada = JSON.parse('{"byRole":{"*":["proposal.list","document.text.edit"]}}') as MaxPolicy;
    expect(resolverPolitica({ politica: ligada, sujeito: gerente, role: "sales" })).toEqual(["proposal.list", "document.text.edit"]);
  });

  it("document.text.edit é a posição 38 do catálogo, logo depois de document.read (37)", () => {
    expect(CAPABILITIES[38]).toBe("document.text.edit");
    expect(CAPABILITIES[37]).toBe("document.read");
    expect(CAPABILITIES).toHaveLength(45);
    expect([...CAPABILITIES]).toEqual(CATALOGO_DO_IMOBPRO);
  });

  /** Envio de documento nasce desligado e o comissionado nunca o recebe (negado antes do permitido). */
  it("document.send: fora do padrão emitido, nunca ao comissionado; só chega a quem a org liga; é a posição 39", () => {
    const padrao = JSON.parse(
      '{"byRole":{"*":["deal.list","deal.pending","proposal.list","form.create","proposal.create","proposal.send","proposal.delete"]},' +
        '"byRecipient":{},"brokerDefault":["deal.list","deal.pending"]}'
    ) as MaxPolicy;
    expect(resolverPolitica({ politica: padrao, sujeito: gerente, role: "sales" })).not.toContain("document.send");
    expect(resolverPolitica({ politica: padrao, sujeito: corretorSemOverride, role: null })).not.toContain("document.send");

    const ligadaAoComissionado = { byRole: { "*": ["document.send"] }, byRecipient: {}, brokerDefault: ["document.send"] } as MaxPolicy;
    expect(resolverPolitica({ politica: ligadaAoComissionado, sujeito: corretorSemOverride, role: null })).not.toContain("document.send");

    const ligada = JSON.parse('{"byRole":{"*":["proposal.list","document.send"]}}') as MaxPolicy;
    expect(resolverPolitica({ politica: ligada, sujeito: gerente, role: "sales" })).toEqual(["proposal.list", "document.send"]);

    expect(CAPABILITIES.indexOf("document.send")).toBe(39);
    expect(CAPABILITIES[38]).toBe("document.text.edit");
  });

  /** Crédito não nasce concedido: só vale quando a org liga em `/admin/max`. */
  it("crédito ligado pela org chega inteiro; ausente do padrão, não aparece", () => {
    const ligada = JSON.parse('{"byRole":{"*":["proposal.list","credit.read","credit.request"]}}') as MaxPolicy;
    expect(resolverPolitica({ politica: ligada, sujeito: gerente, role: "sales" })).toEqual(["proposal.list", "credit.read", "credit.request"]);
    const padrao = JSON.parse('{"byRole":{"*":["proposal.list"]}}') as MaxPolicy;
    expect(resolverPolitica({ politica: padrao, sujeito: gerente, role: "sales" })).not.toContain("credit.request");
  });

  /** Captação nasce desligada: só vale quando a org liga em `/admin/max`; o padrão emitido NÃO a traz. */
  it("captação ligada pela org chega inteira; ausente do padrão, não aparece", () => {
    const ligada = JSON.parse(
      '{"byRole":{"*":["proposal.list","captacao.create","captacao.send","captacao.list"]}}'
    ) as MaxPolicy;
    expect(resolverPolitica({ politica: ligada, sujeito: gerente, role: "sales" })).toEqual([
      "proposal.list",
      "captacao.create",
      "captacao.send",
      "captacao.list",
    ]);
    const padrao = JSON.parse(
      '{"byRole":{"*":["deal.list","deal.pending","proposal.list","form.create","proposal.create","proposal.send","proposal.delete"]},' +
        '"byRecipient":{},"brokerDefault":["deal.list","deal.pending"]}'
    ) as MaxPolicy;
    const emitido = resolverPolitica({ politica: padrao, sujeito: gerente, role: "sales" });
    expect(emitido.filter((c) => c.startsWith("captacao."))).toEqual([]);
    // O corretor comissionado não herda captação: só o que o brokerDefault diz.
    expect(resolverPolitica({ politica: padrao, sujeito: corretorSemOverride, role: null })).not.toContain("captacao.create");
  });

  /**
   * v2/PR7 (par do contractmaker#1863): as duas capabilities de autorização nascem fora
   * do padrão — igual à captação. Concedidas separadamente (o corretor pede, o gerente
   * decide): uma org pode conceder só `captacao.autorizacao.pedir` ao papel `sales`, sem
   * `captacao.autorizacao.decidir`.
   */
  it("autorização de captação ligada pela org chega inteira, cada capability separada; ausente do padrão, não aparece", () => {
    const ligada = JSON.parse(
      '{"byRole":{"sales":["captacao.create","captacao.autorizacao.pedir"],"admin":["captacao.autorizacao.decidir"]}}'
    ) as MaxPolicy;
    expect(resolverPolitica({ politica: ligada, sujeito: gerente, role: "sales" })).toEqual([
      "captacao.create",
      "captacao.autorizacao.pedir",
    ]);
    expect(resolverPolitica({ politica: ligada, sujeito: gerente, role: "admin" })).toEqual([
      "captacao.autorizacao.decidir",
    ]);
    const padrao = JSON.parse(
      '{"byRole":{"*":["deal.list","deal.pending","proposal.list","form.create","proposal.create","proposal.send","proposal.delete"]},' +
        '"byRecipient":{},"brokerDefault":["deal.list","deal.pending"]}'
    ) as MaxPolicy;
    const emitido = resolverPolitica({ politica: padrao, sujeito: gerente, role: "sales" });
    expect(emitido.filter((c) => c.startsWith("captacao.autorizacao."))).toEqual([]);
  });
});
