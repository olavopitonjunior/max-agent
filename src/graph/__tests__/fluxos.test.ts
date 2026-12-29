import { describe, it, expect, vi } from "vitest";

/**
 * Os dois fluxos de criação (decisão do Olavo, 06/10): proposta completa pelo
 * WhatsApp × formulário de negócio pelo popup. O que está sob teste é a
 * MÁQUINA DE ESTADO — o servidor e o extrator são dublês.
 */

const F = await import("../fluxos");
type Fluxo = import("../fluxos").Fluxo;

const TUDO = ["proposal.create", "proposal.send", "form.create"] as const;
const agora = 1_000_000;

function deps(over: Partial<import("../fluxos").DepsDoFluxo> = {}) {
  return {
    acao: vi.fn().mockResolvedValue(null),
    extrairProposta: vi.fn().mockResolvedValue({}),
    extrairCampos: vi.fn().mockResolvedValue({}),
    ...over,
  };
}

const ctx = (texto: string, extra: Partial<import("../fluxos").ContextoDoTurno> = {}) => ({
  texto,
  messageId: `m-${texto.slice(0, 8)}`,
  policy: [...TUDO],
  agora,
  ...extra,
});

const DADOS_OK: import("../fluxos").DadosDaProposta = {
  proponente: { nome: "Letícia Gonçalves Nogueira", telefone: "11999990000", cpf: "12345678909" },
  imovel: { endereco: "Rua Senador Godoi, 606", bairro: "Vila São Geraldo" },
  valor: 1_500_000,
  pagamento: { forma: "200 mil financiado, restante à vista" },
};

describe("entrada", () => {
  it.each([
    "Crie uma nova proposta da Letícia",
    "Faz uma proposta do João",
    "Cria uma proposta da Letícia",
    "Monta a proposta do Carlos pro apto 52",
    "Max, crie proposta da Ana",
    "Pode gerar uma proposta pra mim?",
    "Crie uma proposta e um formulário para o Pedro",
  ])("pedido ambíguo de proposta pergunta proposta × negócio: %s", async (pedido) => {
    const p = await F.iniciarFluxo({ tipo: "proposta", pedido, policy: [...TUDO], agora }, deps());
    expect(p.fluxo?.kind).toBe("escolha");
  });
  // Prod 17/11: o pedido já dizia "proposta de compra" e trazia comprador e valor, e o Max ainda perguntou 1 ou 2.
  it.each([
    ["Crie uma proposta de compra do Pedro", "venda"],
    ["proposta de venda para o João", "venda"],
    ["Faz uma proposta de locação para a Ana", "locacao"],
    ["proposta de aluguel do apto 52", "locacao"],
    ["proposta de compra para o negócio TESTE: compradores TESTE Comprador Um e TESTE Comprador Dois, casados entre si, valor R$ 800.000, à vista, sinal de R$ 80.000", "venda"],
    ["Quero fazer uma proposta, comprador Maria Silva, valor R$ 500.000", "venda"],
  ] as const)("pedido claro de proposta vai direto para a proposta rápida: %s", async (pedido, natureza) => {
    const d = deps();
    const p = await F.iniciarFluxo({ tipo: "proposta", pedido, policy: [...TUDO], agora }, d);
    expect(p.fluxo?.kind).toBe("proposta");
    expect((p.fluxo as { natureza?: string }).natureza).toBe(natureza);
    expect(p.reply).not.toBe(F.TEXTO_ESCOLHA);
    expect(d.acao).not.toHaveBeenCalledWith("form.create", expect.anything());
  });
  // Review R2 (B4): consulta/referência a proposta que já existe nunca vira proposta rápida.
  it.each([
    "qual o valor da proposta do comprador João?",
    "qual o valor da proposta do comprador João",
    "ver a proposta de compra do Pedro, valor R$ 800.000",
    "status da proposta de venda PROP-2026-0042",
    "consultar proposta de compra do comprador Ana",
    "enviar a proposta de compra do comprador Ana",
    "assinar a proposta de compra do comprador Ana, valor R$ 500.000",
    "o comprador aceitou a proposta de compra, valor R$ 800.000?",
  ])("consulta não vira proposta rápida: %s", async (pedido) => {
    expect(F.pedidoClaroDeProposta(pedido)).toBe(false);
    const d = deps();
    const p = await F.iniciarFluxo({ tipo: "proposta", pedido, policy: [...TUDO], agora }, d);
    expect(p.fluxo?.kind).not.toBe("proposta");
    expect(d.acao).not.toHaveBeenCalledWith("form.create", expect.anything());
  });
  it("proposta de compra, mas com 'formulário' explícito, continua perguntando", async () => {
    const p = await F.iniciarFluxo({ tipo: "proposta", pedido: "proposta de compra e o formulário do Pedro", policy: [...TUDO], agora }, deps());
    expect(p.fluxo?.kind).toBe("escolha");
  });
  it.each([
    "Max, tranforme a proposta da Letícia em negócio e gere o link do formulário",
    "Aproveite a proposta da Letícia e gere um link",
    "Gere um formulário a partir de PROP-2026-0001",
    "Gere um formulário com os dados dessa proposta",
  ])("barra criação avulsa mesmo com classificação errada: %s", async (pedido) => {
    const d = deps();
    const p = await F.iniciarFluxo({ tipo: "venda", pedido, policy: [...TUDO], agora }, d);
    expect(p.fluxo).toBeNull();
    expect(p.evento).toBe("criacao_referencia_existente");
    expect(d.acao).not.toHaveBeenCalled();
  });
  it("continua permitindo um formulário novo sem referência existente", async () => {
    const d = deps({ acao: vi.fn().mockResolvedValue({ status: 200, body: { campos: [] } }) });
    const p = await F.iniciarFluxo({ tipo: "venda", pedido: "Crie um formulário novo de venda", policy: [...TUDO], agora }, d);
    expect(p.fluxo?.kind).toBe("negocio");
  });
  it.each([
    ["Crie uma proposta de compra do Pedro", "venda"],
    ["Quero uma proposta de compra e venda para a Ana", "venda"],
    ["Faz uma proposta de venda do apto 52", "venda"],
    ["Preciso de uma proposta de locação para o Carlos", "locacao"],
    ["monta uma proposta de aluguel", "locacao"],
  ])("proposta de compra/venda/locação dita por extenso não repete a pergunta 1 ou 2: %s", async (pedido, natureza) => {
    const d = deps({ acao: vi.fn().mockResolvedValue({ status: 200, body: { modelo: true, assinatura: true } }) });
    const p = await F.iniciarFluxo({ tipo: "proposta", pedido, policy: [...TUDO], agora }, d);
    expect(p.reply).not.toBe(F.TEXTO_ESCOLHA);
    expect(p.fluxo?.kind).toBe("proposta");
    expect(p.fluxo && p.fluxo.kind === "proposta" ? p.fluxo.natureza : undefined).toBe(natureza);
  });
  it.each([
    "Quero criar uma proposta de compra com formulário",
    "Faz a proposta de compra e o contrato",
    "uma proposta para o Pedro",
  ])("pedido ambíguo mantém a pergunta: %s", async (pedido) => {
    const p = await F.iniciarFluxo({ tipo: "proposta", pedido, policy: [...TUDO], agora }, deps());
    expect(p.reply).toBe(F.TEXTO_ESCOLHA);
    expect(p.fluxo?.kind).toBe("escolha");
  });
  it("pedido de proposta pergunta proposta × negócio", async () => {
    const p = await F.iniciarFluxo({ tipo: "proposta", policy: [...TUDO], agora }, deps());
    expect(p.reply).toBe(F.TEXTO_ESCOLHA);
    expect(p.fluxo?.kind).toBe("escolha");
  });

  it("sem form.create, proposta vai direto (não oferece o que não pode)", async () => {
    const p = await F.iniciarFluxo({ tipo: "proposta", policy: ["proposal.create"], agora }, deps());
    expect(p.fluxo?.kind).toBe("proposta");
    expect(p.reply).toContain("venda");
  });

  it("sem nenhuma capability, recusa sem fluxo", async () => {
    const p = await F.iniciarFluxo({ tipo: "proposta", policy: [], agora }, deps());
    expect(p.fluxo).toBeNull();
  });

  it("'1' escolhe proposta; '2' escolhe negócio", () => {
    expect(F.lerEscolha("1")).toBe("proposta");
    expect(F.lerEscolha("proposta rápida")).toBe("proposta");
    expect(F.lerEscolha("2")).toBe("negocio");
    expect(F.lerEscolha("formulário de negócio")).toBe("negocio");
    expect(F.lerEscolha("sei lá")).toBeNull();
  });
});

describe("fluxo de NEGÓCIO", () => {
  const OPCOES = {
    status: 200,
    body: {
      campos: [
        { chave: "titleParts.endereco", rotulo: "Endereço", obrigatorio: true },
        { chave: "title", rotulo: "Título livre", obrigatorio: false },
      ],
      gerente: { obrigatorio: false },
    },
  };

  it("escolha → venda → só os obrigatórios → resumo → SIM → link", async () => {
    const d = deps({
      acao: vi.fn().mockImplementation(async (verb: string) =>
        verb === "form.options"
          ? OPCOES
          : { status: 201, body: { formulario: { id: "f1", link: "https://imobpro.ia.br/f/tok/x" } } }
      ),
      extrairCampos: vi.fn().mockResolvedValue({ "titleParts.endereco": "Rua A, 10" }),
    });
    let f: Fluxo | null = { kind: "escolha", atualizadoEm: agora };
    let p = await F.conduzirFluxo(f, ctx("2"), d);
    expect(p.reply).toContain("venda");
    f = p.fluxo!;
    p = await F.conduzirFluxo(f, ctx("venda"), d);
    expect(p.reply).toContain("Endereço");
    expect(p.reply).not.toContain("Título livre");
    p = await F.conduzirFluxo(p.fluxo!, ctx("Rua A, 10"), d);
    expect(p.reply).toContain("Rua A, 10");
    expect(p.reply).toContain("SIM");
    p = await F.conduzirFluxo(p.fluxo!, ctx("sim", { messageId: "msg-sim" }), d);
    expect(p.reply).toContain("https://imobpro.ia.br/f/tok/x");
    expect(p.fluxo).toBeNull();
    expect(d.acao).toHaveBeenCalledWith(
      "form.create",
      { tipo: "venda", campos: { titleParts: { endereco: "Rua A, 10" } } },
      "msg-sim"
    );
  });

  it("B4 — duplicado recente pergunta, e o SIM seguinte FORÇA (não entra em laço)", async () => {
    const acao = vi
      .fn()
      .mockResolvedValueOnce({ status: 409, body: { error: "duplicate_recent" } })
      .mockResolvedValueOnce({ status: 201, body: { formulario: { link: "https://imobpro.ia.br/f/t2/x" } } });
    const d = deps({ acao });
    const f: Fluxo = { kind: "negocio", etapa: "revisao", tipo: "venda", campos: [], valores: {}, atualizadoEm: agora };
    let p = await F.conduzirFluxo(f, ctx("sim", { messageId: "s1" }), d);
    expect(p.reply).toContain("Já existe");
    p = await F.conduzirFluxo(p.fluxo!, ctx("sim", { messageId: "s2" }), d);
    expect(acao.mock.calls[1]![1]).toMatchObject({ campos: { force: true } });
    expect(acao.mock.calls[1]![2]).toBe("s2");
    expect(p.reply).toContain("https://imobpro.ia.br/f/t2/x");
  });

  it("opção fora da lista do popup não é aceita", async () => {
    const d = deps({ extrairCampos: vi.fn().mockResolvedValue({ finalidade: "industrial" }) });
    const f: Fluxo = {
      kind: "negocio", etapa: "campos", tipo: "locacao",
      campos: [{ chave: "finalidade", rotulo: "Finalidade", obrigatorio: true, opcoes: ["residencial", "comercial"] }],
      valores: {}, atualizadoEm: agora,
    };
    const p = await F.conduzirFluxo(f, ctx("industrial"), d);
    // Repete a pergunta com as opções, em vez de soltar a conversa (prod 29/12/2026).
    expect(p.evento).toBe("negocio_repergunta");
    expect(p.reply).toContain("Finalidade (residencial, comercial)");
    expect(p.fluxo).toMatchObject({ valores: {} });
  });

  it("gerente obrigatório sem padrão: diz o caminho, não inventa gerente", async () => {
    const d = deps({ acao: vi.fn().mockResolvedValue({ status: 200, body: { campos: [], gerente: { obrigatorio: true } } }) });
    const p = await F.iniciarFluxo({ tipo: "venda", policy: [...TUDO], agora }, d);
    expect(p.reply).toContain("gerente");
    expect(p.fluxo).toBeNull();
  });
});

describe("fluxo de PROPOSTA", () => {
  it("coleta em várias mensagens, só pede o que falta, e o resumo é do código", async () => {
    const d = deps({
      extrairProposta: vi
        .fn()
        .mockResolvedValueOnce({ proponente: { nome: "Letícia Gonçalves Nogueira" }, valor: 1_500_000 })
        .mockResolvedValueOnce({ imovel: { endereco: "Rua Senador Godoi, 606" }, proponente: { telefone: "11999990000", cpf: "39276943803" } }),
    });
    let p = await F.conduzirFluxo({ kind: "proposta", etapa: "natureza", dados: {}, atualizadoEm: agora }, ctx("venda"), d);
    expect(p.reply).toContain("Comprador");
    p = await F.conduzirFluxo(p.fluxo!, ctx("compradora Letícia, 1,5 milhão"), d);
    expect(p.reply).toContain("endereço do imóvel");
    expect(p.reply).toContain("telefone do comprador");
    // decisão 18/11: CPF obrigatório antes do SIM
    expect(p.reply).toContain("CPF de quem faz a proposta");
    expect(p.reply).not.toContain("valor");
    p = await F.conduzirFluxo(p.fluxo!, ctx("Rua Senador Godoi 606, tel 11 99999-0000, CPF 392.769.438-03"), d);
    expect(p.fluxo).toMatchObject({ kind: "proposta", etapa: "revisao" });
    expect(p.reply).toContain("R$");
    expect(p.reply).toContain("Está correto?");
  });

  it("SIM gera o rascunho com a messageId do sim e devolve o link do PDF", async () => {
    const d = deps({
      acao: vi.fn().mockResolvedValue({
        status: 201,
        body: { proposal: { id: "p1", codigo: "P-12" }, pdf: { link: "https://imobpro.ia.br/api/public/proposal-pdf/x" } },
      }),
    });
    const f: Fluxo = { kind: "proposta", etapa: "revisao", natureza: "venda", dados: DADOS_OK, atualizadoEm: agora };
    const p = await F.conduzirFluxo(f, ctx("sim", { messageId: "msg-sim" }), d);
    expect(d.acao).toHaveBeenCalledWith(
      "proposal.create",
      expect.objectContaining({ schemaType: "compra_venda_v1", valor: 1_500_000, canal: "whatsapp" }),
      "msg-sim"
    );
    expect(p.reply).toContain("P-12");
    expect(p.reply).toContain("https://imobpro.ia.br/api/public/proposal-pdf/x");
    expect(p.fluxo).toMatchObject({ etapa: "ajustes", propostaId: "p1" });
  });

  it("B2 — sem resposta no SIM: não afirma nada, e o SIM repetido reusa a MESMA chave (não duplica)", async () => {
    const acao = vi
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ status: 201, body: { proposal: { id: "p1", codigo: "P-1" } } });
    const d = deps({ acao });
    const f: Fluxo = { kind: "proposta", etapa: "revisao", natureza: "venda", dados: DADOS_OK, atualizadoEm: agora };
    const p1 = await F.conduzirFluxo(f, ctx("sim", { messageId: "sim-1" }), d);
    expect(p1.reply).toBe(F.TEXTO_ESCRITA_INCERTA);
    expect(p1.reply).not.toContain("nada foi feito");
    const p2 = await F.conduzirFluxo(p1.fluxo!, ctx("sim", { messageId: "sim-2" }), d);
    expect(acao.mock.calls.map((c) => c[2])).toEqual(["sim-1", "sim-1"]);
    expect(p2.reply).toContain("P-1");
  });

  it("B2 — com escrita em aberto, mudar dado é bloqueado até o SIM conferir (não abre 2ª chave)", async () => {
    const acao = vi.fn().mockResolvedValue(null);
    const d = deps({ acao, extrairProposta: vi.fn().mockResolvedValue({ valor: 1_400_000 }) });
    const f: Fluxo = { kind: "proposta", etapa: "revisao", natureza: "venda", dados: DADOS_OK, atualizadoEm: agora };
    let p = await F.conduzirFluxo(f, ctx("sim", { messageId: "sim-1" }), d);
    p = await F.conduzirFluxo(p.fluxo!, ctx("na verdade 1,4 milhão", { messageId: "x" }), d);
    expect(p.reply).toContain("preciso conferir o pedido anterior");
    expect(d.extrairProposta).not.toHaveBeenCalled();
    await F.conduzirFluxo(p.fluxo!, ctx("sim", { messageId: "sim-3" }), d);
    expect(acao.mock.calls.map((c) => c[2])).toEqual(["sim-1", "sim-1"]);
  });

  it("prod 19/11: ClickSign recusa o nome → diz o campo, volta aos ajustes e o próximo SIM é envio NOVO (sem loop)", async () => {
    const acao = vi
      .fn()
      .mockResolvedValueOnce({ status: 422, body: { error: "dados_recusados_clicksign", campo: "nome" } })
      .mockResolvedValueOnce({ status: 422, body: { error: "dados_recusados_clicksign", campo: "<script>" } });
    const d = deps({ acao });
    const f: Fluxo = {
      kind: "proposta", etapa: "envio", natureza: "venda", dados: DADOS_OK, propostaId: "p1", codigo: "P-8",
      metodo: { valor: "email", rotulo: "E-mail" }, assinantes: [{ nome: "L", papel: "proponente" }], atualizadoEm: agora,
    };
    const p = await F.conduzirFluxo(f, ctx("sim", { messageId: "env-1" }), d);
    expect(p.reply).toContain("recusou o nome");
    expect(p.reply).toContain("sem números");
    expect(p.reply).toContain("Nada foi enviado");
    expect(p.reply).not.toBe(F.TEXTO_ESCRITA_INCERTA);
    expect(p.evento).toBe("envio_recusado_clicksign_nome");
    expect(p.fluxo).toMatchObject({ etapa: "ajustes" });
    expect((p.fluxo as { chave?: unknown }).chave).toBeUndefined();
    // campo fora da lista vira "outro" (não entra cru no evento nem no texto)
    const p2 = await F.conduzirFluxo(f, ctx("sim", { messageId: "env-2" }), d);
    expect(p2.evento).toBe("envio_recusado_clicksign_outro");
    expect(p2.reply).not.toContain("<script>");
    expect(p2.reply).toContain("recusou o envio");
    expect(p2.reply).not.toContain("mandar o dado");
  });

  it("envio sem resposta + interrupção: a chave do ENVIO sobrevive até o SIM seguinte", async () => {
    const acao = vi.fn().mockImplementation(async (verb: string) =>
      verb === "proposal.options"
        ? { status: 200, body: { metodos: [{ valor: "email", rotulo: "E-mail" }], signatarios: [{ nome: "Letícia Gonçalves Nogueira", papel: "proponente" }] } }
        : null
    );
    const d = deps({ acao });
    const f: Fluxo = {
      kind: "proposta", etapa: "envio", natureza: "venda", dados: DADOS_OK, propostaId: "p1",
      metodo: { valor: "email", rotulo: "E-mail" }, assinantes: [{ nome: "L", papel: "proponente" }], atualizadoEm: agora,
    };
    let p = await F.conduzirFluxo(f, ctx("sim", { messageId: "env-1" }), d);
    expect(p.reply).toBe(F.TEXTO_ESCRITA_INCERTA);
    const rebaixado = F.rebaixarFluxo(p.fluxo)!;
    p = await F.conduzirFluxo(rebaixado, ctx("sim", { messageId: "x" }), d);
    p = await F.conduzirFluxo(p.fluxo!, ctx("sim", { messageId: "env-2" }), d);
    const envios = acao.mock.calls.filter((c) => c[0] === "proposal.send").map((c) => c[2]);
    expect(envios).toEqual(["env-1", "env-1"]);
  });

  it("409 sem o código em_andamento NÃO prende num laço de SIM", async () => {
    const d = deps({ acao: vi.fn().mockResolvedValue({ status: 409, body: { error: "outro" } }) });
    const f: Fluxo = { kind: "proposta", etapa: "revisao", natureza: "venda", dados: DADOS_OK, atualizadoEm: agora };
    const p = await F.conduzirFluxo(f, ctx("sim"), d);
    expect(p.reply).not.toBe(F.TEXTO_ESCRITA_INCERTA);
  });

  it("409 no create (mesma chave em processamento) é incerto: guarda a chave", async () => {
    const d = deps({ acao: vi.fn().mockResolvedValue({ status: 409, body: { error: "em_andamento" } }) });
    const f: Fluxo = { kind: "proposta", etapa: "revisao", natureza: "venda", dados: DADOS_OK, atualizadoEm: agora };
    const p = await F.conduzirFluxo(f, ctx("sim", { messageId: "k1" }), d);
    expect(p.reply).toBe(F.TEXTO_ESCRITA_INCERTA);
    expect(p.fluxo).toMatchObject({ chave: { verbo: "proposal.create", valor: "k1" } });
  });

  it("B1 — ajuste mostra o resumo novo e SÓ atualiza depois do SIM; o PDF novo volta", async () => {
    const d = deps({
      extrairProposta: vi.fn().mockResolvedValue({ valor: 1_400_000 }),
      acao: vi.fn().mockResolvedValue({
        status: 200,
        body: { proposta: { id: "p1" }, pdf: { link: "https://imobpro.ia.br/pdf/2", expiraEm: "2026-10-06T20:00:00Z" } },
      }),
    });
    const f: Fluxo = { kind: "proposta", etapa: "ajustes", natureza: "venda", dados: DADOS_OK, propostaId: "p1", codigo: "P-12", atualizadoEm: agora };
    let p = await F.conduzirFluxo(f, ctx("o valor é 1,4 milhão"), d);
    expect(d.acao).not.toHaveBeenCalled();
    expect(p.reply).toContain("1.400.000");
    expect(p.reply).toContain("Atualizo o rascunho assim?");
    p = await F.conduzirFluxo(p.fluxo!, ctx("sim", { messageId: "sim-aj" }), d);
    expect(d.acao).toHaveBeenCalledWith("proposal.update", expect.objectContaining({ proposta_id: "p1", valor: 1_400_000 }), "sim-aj");
    expect(p.reply).toContain("Atualizei");
    expect(p.reply).toContain("https://imobpro.ia.br/pdf/2");
    // A validade vem do servidor, em horário de Brasília — não é inventada.
    expect(p.reply).toContain("17:00");
  });

  it("B1 — mensagem sem dado nos ajustes é LIBERADA e não escreve nada", async () => {
    const d = deps({ extrairProposta: vi.fn().mockResolvedValue({}) });
    const f: Fluxo = { kind: "proposta", etapa: "ajustes", natureza: "venda", dados: DADOS_OK, propostaId: "p1", atualizadoEm: agora };
    const p = await F.conduzirFluxo(f, ctx("qual o status da P-10?"), d);
    expect(p.liberar).toBe(true);
    expect(d.acao).not.toHaveBeenCalled();
  });

  describe("smoke real 26/10 — telefone errado no rascunho", () => {
    const DADOS_JOAO: import("../fluxos").DadosDaProposta = {
      proponente: { nome: "João da Silva", telefone: "2998224725", cpf: "52998224725" },
      imovel: { endereco: "Rua Santo Antão, 560" },
      valor: 1_000_000,
    };
    const rascunho = (extra: Partial<Extract<Fluxo, { kind: "proposta" }>> = {}): Fluxo =>
      ({ kind: "proposta", etapa: "ajustes", natureza: "venda", dados: DADOS_JOAO, propostaId: "p1", codigo: "PROP-2026-0002", atualizadoEm: agora, ...extra }) as Fluxo;

    it("só o telefone certo (11 dígitos sem máscara) depois do rascunho é ajuste de telefone, não proposta_liberada", async () => {
      const d = deps({ extrairProposta: vi.fn().mockResolvedValue({ proponente: { telefone: "11999063228" } }) });
      const p = await F.conduzirFluxo(rascunho(), ctx("11999063228"), d);
      expect(p.liberar).toBeUndefined();
      expect(p.evento).toBe("proposta_revisao_ajuste");
      expect(p.reply).toContain("João da Silva · 11999063228 · CPF 52998224725");
      expect(p.fluxo).toMatchObject({ etapa: "revisao_ajuste", dados: { proponente: { telefone: "11999063228", cpf: "52998224725" } } });
      expect(d.acao).not.toHaveBeenCalled();
    });

    it("'O telefone está errado' (campo sem valor) NÃO vai ao modelo: o fluxo pede o telefone certo e espera", async () => {
      const d = deps();
      const p = await F.conduzirFluxo(rascunho(), ctx("O telefone está errado"), d);
      expect(p.liberar).toBeUndefined();
      expect(p.evento).toBe("ajuste_aguarda_valor");
      expect(p.reply).toContain("telefone");
      expect(p.reply).toMatch(/me (mande|passe|diga)/i);
      expect(p.fluxo).toMatchObject({ etapa: "ajustes", aguardaCampo: { pessoa: "proponente", campo: "telefone" } });
      expect(d.acao).not.toHaveBeenCalled();
    });

    it("com o campo pendente, 'Isso'/'ok' NÃO segue para a assinatura com o telefone velho", async () => {
      const d = deps();
      const f = rascunho({ aguardaCampo: { pessoa: "proponente", campo: "telefone" } });
      for (const t of ["Isso", "ok", "sim"]) {
        const p = await F.conduzirFluxo(f, ctx(t), d);
        expect(p.evento).toBe("ajuste_aguarda_valor");
        expect(p.fluxo).toMatchObject({ etapa: "ajustes", aguardaCampo: { campo: "telefone" } });
      }
      expect(d.acao).not.toHaveBeenCalled();
    });

    it("com o campo pendente, o valor sozinho é aplicado sem depender do extrator, e a pendência sai", async () => {
      const d = deps({ extrairProposta: vi.fn().mockResolvedValue({}) });
      const f = rascunho({ aguardaCampo: { pessoa: "proponente", campo: "telefone" } });
      const p = await F.conduzirFluxo(f, ctx("(11) 99906-3228"), d);
      expect(p.evento).toBe("proposta_revisao_ajuste");
      // Vale o que a pessoa escreveu (regra do conferirDitado), com a máscara dela.
      expect(p.reply).toContain("(11) 99906-3228");
      expect(p.fluxo).toMatchObject({ etapa: "revisao_ajuste", dados: { proponente: { telefone: "(11) 99906-3228" } } });
      expect((p.fluxo as { aguardaCampo?: unknown }).aguardaCampo).toBeUndefined();
    });

    it("com o campo pendente, telefone que passa no DV de CPF é aplicado como telefone (review 26/10)", async () => {
      const d = deps({ extrairProposta: vi.fn().mockResolvedValue({}) });
      const f = rascunho({ aguardaCampo: { pessoa: "proponente", campo: "telefone" } });
      const p = await F.conduzirFluxo(f, ctx("21987654382"), d);
      expect(p.evento).toBe("proposta_revisao_ajuste");
      expect(p.fluxo).toMatchObject({ etapa: "revisao_ajuste", dados: { proponente: { telefone: "21987654382" } } });
    });

    it("pergunta sobre o telefone (sem sinal de correção) continua liberada ao modelo", async () => {
      const d = deps();
      const p = await F.conduzirFluxo(rascunho(), ctx("qual o telefone cadastrado na proposta?"), d);
      expect(p.liberar).toBe(true);
    });
  });

  it("B1 — trocar o comprador NÃO herda CPF e telefone do anterior", () => {
    const m = F.mesclarDados(DADOS_OK, F.sanearDados({ proponente: { nome: "Maria Souza Lima" } }));
    expect(m.proponente).toEqual({ nome: "Maria Souza Lima" });
    // Completar o MESMO comprador continua mesclando.
    const n = F.mesclarDados(DADOS_OK, F.sanearDados({ proponente: { email: "l@x.com" } }));
    expect(n.proponente?.cpf).toBe("12345678909");
    expect(n.proponente?.email).toBe("l@x.com");
  });

  it("OK depois do rascunho → tipos de assinatura liberados → assinantes → SIM envia com o método", async () => {
    const d = deps({
      acao: vi.fn().mockImplementation(async (verb: string) =>
        verb === "proposal.options"
          ? {
              status: 200,
              body: {
                metodos: [
                  { valor: "email", rotulo: "E-mail (token)" },
                  { valor: "whatsapp", rotulo: "WhatsApp (token)" },
                ],
                signatarios: [
                  { nome: "Letícia Gonçalves Nogueira", papel: "proponente" },
                  { nome: "Carlos Souza", papel: "vendedor" },
                ],
              },
            }
          : { status: 200, body: { signatarios: 2 } }
      ),
    });
    let p = await F.conduzirFluxo(
      { kind: "proposta", etapa: "ajustes", natureza: "venda", dados: DADOS_OK, propostaId: "p1", codigo: "P-12", atualizadoEm: agora },
      ctx("ok"),
      d
    );
    expect(p.reply).toContain("1. E-mail (token)");
    p = await F.conduzirFluxo(p.fluxo!, ctx("2"), d);
    expect(p.reply).toContain("WhatsApp (token)");
    expect(p.reply).toContain("Letícia Gonçalves Nogueira — comprador");
    expect(p.reply).not.toMatch(/cobrad[ao]s?/);
    expect(p.reply).toContain("Responda *SIM* para enviar");
    p = await F.conduzirFluxo(p.fluxo!, ctx("sim", { messageId: "msg-envio" }), d);
    expect(d.acao).toHaveBeenLastCalledWith("proposal.send", { proposta_id: "p1", metodo: "whatsapp" }, "msg-envio");
    expect(p.reply).toContain("enviada para assinatura");
    expect(p.fluxo).toBeNull();
  });

  it("sem proposal.send na política: para no rascunho, sem prometer envio", async () => {
    const f: Fluxo = { kind: "proposta", etapa: "ajustes", natureza: "venda", dados: DADOS_OK, propostaId: "p1", atualizadoEm: agora };
    const d = deps();
    const p = await F.conduzirFluxo(f, ctx("ok", { policy: ["proposal.create"] }), d);
    expect(p.reply).toContain("pelo sistema");
    expect(d.acao).not.toHaveBeenCalled();
  });

  it("pendências no envio viram pergunta e voltam aos ajustes", async () => {
    const d = deps({
      acao: vi.fn().mockResolvedValue({
        status: 422,
        body: { error: "pendencias", faltando: [{ signatario: { posicao: 2, papel: "vendedor" }, campo: "cpf" }] },
      }),
    });
    const f: Fluxo = {
      kind: "proposta", etapa: "envio", natureza: "venda", dados: DADOS_OK, propostaId: "p1",
      metodo: { valor: "email", rotulo: "E-mail" }, assinantes: [], atualizadoEm: agora,
    };
    const p = await F.conduzirFluxo(f, ctx("sim"), d);
    expect(p.reply).toContain("CPF (vendedor)");
    expect(p.fluxo).toMatchObject({ etapa: "ajustes" });
  });

  it("rascunho retomado: CPF inválido é explicado e pode ser corrigido pelo Max após confirmação", async () => {
    const acao = vi.fn().mockImplementation(async (verb: string) =>
      verb === "proposal.send"
        ? { status: 422, body: { error: "pendencias", faltando: [{ signatario: { posicao: 1, papel: "proponente" }, campo: "cpf", motivo: "CPF inválido" }] } }
        : { status: 200, body: { pdf: { link: "https://imobpro.ia.br/pdf/1" } } }
    );
    const d = deps({ acao });
    const f: Fluxo = {
      kind: "proposta", etapa: "envio", dados: {}, propostaId: "p1", codigo: "P-12",
      metodo: { valor: "whatsapp", rotulo: "WhatsApp" }, assinantes: [{ nome: "Letícia", papel: "proponente" }], atualizadoEm: agora,
    };
    let p = await F.conduzirFluxo(f, ctx("sim"), d);
    expect(p.reply).toContain("CPF válido do proponente");
    expect(p.reply).toContain("Me mande o CPF correto");
    expect(p.reply).not.toContain("tela de propostas");
    expect(p.fluxo).toMatchObject({ etapa: "ajustes", pendenciaCpf: true });

    p = await F.conduzirFluxo(p.fluxo!, ctx("288.268.569-03"), d);
    expect(p.reply).toContain("não passou na validação");
    expect(acao).toHaveBeenCalledTimes(1);

    p = await F.conduzirFluxo(p.fluxo!, ctx("ok"), d);
    expect(p.reply).toContain("Me mande o CPF correto");
    expect(p.fluxo).toMatchObject({ etapa: "ajustes", pendenciaCpf: true });
    expect(acao).toHaveBeenCalledTimes(1);

    p = await F.conduzirFluxo(p.fluxo!, ctx("envie a proposta novamente"), d);
    expect(p.reply).toContain("Me mande o CPF correto");
    expect(acao).toHaveBeenCalledTimes(1);

    p = await F.conduzirFluxo(p.fluxo!, ctx("CPF do vendedor é 529.982.247-25"), d);
    expect(p.reply).toContain("CPF do proponente");
    expect(p.fluxo).toMatchObject({ etapa: "ajustes", pendenciaCpf: true });
    expect(acao).toHaveBeenCalledTimes(1);

    p = await F.conduzirFluxo(p.fluxo!, ctx("O CPF correto é 529.982.247-25"), d);
    expect(p.reply).toContain("corrigir apenas o CPF");
    expect(p.reply).toContain("P-12");
    expect(p.reply).toContain("Responda *SIM*");
    expect(acao).toHaveBeenCalledTimes(1);

    p = await F.conduzirFluxo(p.fluxo!, ctx("não"), d);
    expect(p.reply).toContain("O que você quer mudar?");
    p = await F.conduzirFluxo(p.fluxo!, ctx("O CPF correto é 111.444.777-35"), d);
    expect(p.reply).toContain("11144477735");
    expect(p.reply).not.toContain("52998224725");
    expect(acao).toHaveBeenCalledTimes(1);

    p = await F.conduzirFluxo(p.fluxo!, ctx("sim", { messageId: "confirmar-cpf" }), d);
    expect(acao).toHaveBeenLastCalledWith("proposal.update", { proposta_id: "p1", proponente: { cpf: "11144477735" } }, "confirmar-cpf");
    expect(p.reply).toContain("Atualizei o rascunho");
  });

  it("CPF pendente em rascunho retomado: sem permissão para editar, não promete correção pelo Max", async () => {
    const acao = vi.fn().mockResolvedValue({
      status: 422,
      body: { error: "pendencias", faltando: [{ signatario: { posicao: 1, papel: "proponente" }, campo: "cpf" }] },
    });
    const f: Fluxo = { kind: "proposta", etapa: "envio", dados: {}, propostaId: "p1", codigo: "P-12", atualizadoEm: agora };
    const p = await F.conduzirFluxo(f, ctx("sim", { policy: ["proposal.send"] }), deps({ acao }));
    expect(p.reply).toContain("CPF válido");
    expect(p.reply).toContain("tela de propostas");
    expect(p.reply).not.toContain("ajusto por aqui");
    expect(p.fluxo).toBeNull();
  });

  it("NÃO no envio não envia e diz que o rascunho continua", async () => {
    const d = deps();
    const f: Fluxo = {
      kind: "proposta", etapa: "envio", natureza: "venda", dados: DADOS_OK, propostaId: "p1", codigo: "P-12",
      metodo: { valor: "email", rotulo: "E-mail" }, assinantes: [], atualizadoEm: agora,
    };
    const p = await F.conduzirFluxo(f, ctx("não"), d);
    expect(d.acao).not.toHaveBeenCalled();
    expect(p.reply).toContain("não enviei");
    expect(p.fluxo).toBeNull();
  });
});

describe("saídas e travas", () => {
  it("N2 — cancelar depois do rascunho diz que ele continua salvo, não 'nada foi criado'", async () => {
    const f: Fluxo = { kind: "proposta", etapa: "metodo", natureza: "venda", dados: DADOS_OK, propostaId: "p1", codigo: "P-9", atualizadoEm: agora };
    const p = await F.conduzirFluxo(f, ctx("cancelar"), deps());
    expect(p.reply).toContain("P-9 continua salvo");
    expect(p.reply).not.toContain("Nada foi criado");
  });

  it("N2 — cancelar com escrita incerta não afirma que nada existe", async () => {
    const f: Fluxo = {
      kind: "proposta", etapa: "revisao", natureza: "venda", dados: DADOS_OK,
      chave: { verbo: "proposal.create", valor: "k" }, atualizadoEm: agora,
    };
    const p = await F.conduzirFluxo(f, ctx("cancelar"), deps());
    expect(p.reply).toContain("pode ter sido registrado");
  });

  it("N1 — depois de uma interrupção, o ajuste pendente volta ao resumo em vez de ir à assinatura", async () => {
    const d = deps();
    const rebaixado = F.rebaixarFluxo({
      kind: "proposta", etapa: "revisao_ajuste", natureza: "venda", dados: DADOS_OK, propostaId: "p1", atualizadoEm: agora,
    })!;
    const p = await F.conduzirFluxo(rebaixado, ctx("ok"), d);
    expect(p.reply).toContain("Atualizo o rascunho assim?");
    expect(d.acao).not.toHaveBeenCalled();
  });

  it("N1 — 'sim' na coleta completa mostra o resumo, não cria", async () => {
    const d = deps();
    const p = await F.conduzirFluxo({ kind: "proposta", etapa: "coleta", natureza: "venda", dados: DADOS_OK, atualizadoEm: agora }, ctx("sim"), d);
    expect(p.reply).toContain("Está correto?");
    expect(d.acao).not.toHaveBeenCalled();
  });

  it("nome PARCIAL da mesma pessoa completa em vez de substituir", () => {
    const m = F.mesclarDados(DADOS_OK, F.sanearDados({ proponente: { nome: "Letícia", email: "l@x.com" } }));
    expect(m.proponente).toMatchObject({ nome: "Letícia Gonçalves Nogueira", telefone: "11999990000", email: "l@x.com" });
  });

  it("B5 — pergunta no meio da coleta é LIBERADA, sem 'Anotado' falso", async () => {
    const d = deps({ extrairProposta: vi.fn().mockResolvedValue({}) });
    const f: Fluxo = { kind: "proposta", etapa: "coleta", natureza: "venda", dados: {}, atualizadoEm: agora };
    const p = await F.conduzirFluxo(f, ctx("como funciona a assinatura?"), d);
    expect(p.liberar).toBe(true);
    expect(p.fluxo).toBe(f);
  });

  it("B5 — escolha que não é 1/2 é liberada em vez de repetir para sempre", async () => {
    const p = await F.conduzirFluxo({ kind: "escolha", atualizadoEm: agora }, ctx("quanto custa o ITBI?"), deps());
    expect(p.liberar).toBe(true);
  });

  it("B5 — 'não' no resumo pergunta o que mudar, não joga os dados fora", async () => {
    const f: Fluxo = { kind: "proposta", etapa: "revisao", natureza: "venda", dados: DADOS_OK, atualizadoEm: agora };
    const p = await F.conduzirFluxo(f, ctx("não"), deps());
    expect(p.reply).toBe("O que você quer mudar?");
    expect(p.fluxo).toMatchObject({ etapa: "coleta", dados: DADOS_OK });
  });

  it("B5 — 'não quero mais a proposta' cancela", () => {
    expect(F.querCancelar("não quero mais a proposta")).toBe(true);
    expect(F.querCancelar("Cancela isso")).toBe(true);
    expect(F.querCancelar("o valor não para em 1 milhão")).toBe(false);
  });

  it("B3 — interrupção tira o fluxo de toda etapa em que o próximo SIM escreve", () => {
    const base = { natureza: "venda" as const, dados: DADOS_OK, propostaId: "p1", atualizadoEm: agora };
    expect(F.rebaixarFluxo({ kind: "proposta", etapa: "envio", ...base })).toMatchObject({ etapa: "ajustes" });
    expect(F.rebaixarFluxo({ kind: "proposta", etapa: "metodo", ...base })).toMatchObject({ etapa: "ajustes" });
    expect(F.rebaixarFluxo({ kind: "proposta", etapa: "revisao_ajuste", ...base })).toMatchObject({ etapa: "ajustes" });
    expect(F.rebaixarFluxo({ kind: "proposta", etapa: "revisao", natureza: "venda", dados: DADOS_OK, atualizadoEm: agora })).toMatchObject({ etapa: "coleta" });
    expect(F.rebaixarFluxo({ kind: "negocio", etapa: "revisao", valores: {}, forcar: true, atualizadoEm: agora })).toMatchObject({ etapa: "campos", forcar: undefined });
    expect(F.rebaixarFluxo(null)).toBeNull();
  });

  it("dados que vieram no PEDIDO não são pedidos de novo", async () => {
    const d = deps({ extrairProposta: vi.fn().mockResolvedValue({ proponente: { nome: "Letícia Gonçalves Nogueira" }, valor: 1_500_000 }) });
    const p = await F.conduzirFluxo(
      { kind: "escolha", natureza: "venda", pedido: "proposta pra Letícia Gonçalves Nogueira, 1,5 mi", atualizadoEm: agora },
      ctx("1"),
      d
    );
    expect(d.extrairProposta).toHaveBeenCalledWith("proposta pra Letícia Gonçalves Nogueira, 1,5 mi", "venda");
    expect(p.reply).toContain("ainda falta");
    expect(p.reply).not.toContain("nome completo do comprador");
    expect(p.reply).not.toMatch(/falta:[^\n]*valor/);
  });

  it("campo do resumo não forja linhas nem negrito", () => {
    const d = F.sanearDados({ pagamento: { forma: "à vista\nValor: R$ 100 *SIM*" } });
    expect(d.pagamento?.forma).toBe("à vista Valor: R$ 100 SIM");
  });

  it("CANCELAR encerra qualquer etapa sem chamar o servidor", async () => {
    const d = deps();
    const p = await F.conduzirFluxo(
      { kind: "proposta", etapa: "revisao", natureza: "venda", dados: DADOS_OK, atualizadoEm: agora },
      ctx("cancelar"),
      d
    );
    expect(p.reply).toBe(F.TEXTO_FLUXO_CANCELADO);
    expect(p.fluxo).toBeNull();
    expect(d.acao).not.toHaveBeenCalled();
  });

  it("fluxo vence após 30 min de inatividade", () => {
    const f: Fluxo = { kind: "escolha", atualizadoEm: agora };
    expect(F.fluxoExpirou(f, agora + F.FLUXO_TTL_MS + 1)).toBe(true);
    expect(F.fluxoExpirou(f, agora + 60_000)).toBe(false);
  });

  it("valor vazio do extrator nunca apaga o que já se sabia", () => {
    const m = F.mesclar(DADOS_OK, F.sanearDados({ proponente: { nome: "" }, valor: 0 }));
    expect(m?.proponente?.nome).toBe("Letícia Gonçalves Nogueira");
    expect(m?.valor).toBe(1_500_000);
  });

  it("sanearDados descarta tipos errados e porcentagem absurda", () => {
    const d = F.sanearDados({ valor: "muito", comissao: { percentual: 600 }, canal: "fax" });
    expect(d.valor).toBeUndefined();
    expect(d.comissao?.percentual).toBeUndefined();
    expect(d.canal).toBeUndefined();
  });

  it("faltandoNaProposta espelha o buildProposalPayload", () => {
    expect(F.faltandoNaProposta(DADOS_OK)).toEqual([]);
    expect(F.faltandoNaProposta({ ...DADOS_OK, proponente: { nome: "Letícia", telefone: "11999990000", cpf: "39276943803" } })).toEqual([
      "sobrenome de Letícia",
    ]);
    // decisão 18/11: CPF obrigatório antes do SIM
    expect(F.faltandoNaProposta({ ...DADOS_OK, proponente: { nome: "Letícia Gonçalves Nogueira", telefone: "11999990000" } })).toEqual([
      "CPF de quem faz a proposta",
    ]);
    expect(F.faltandoNaProposta({ ...DADOS_OK, vendedor: { nome: "Carlos Souza" } })).toEqual([
      "telefone ou e-mail do vendedor",
    ]);
    expect(F.faltandoNaProposta({ ...DADOS_OK, proponente: { ...DADOS_OK.proponente, cpf: "288.268.569-03" } })).toEqual([
      "CPF válido de quem faz a proposta",
    ]);
  });

  it("faltandoNaProposta({ temLead: true }) pula nome e valor — vêm do proposal.create — mas endereço/telefone seguem exigidos", () => {
    expect(F.faltandoNaProposta({}, { temLead: true })).toEqual(["endereço do imóvel", "telefone do comprador, com DDD"]);
    expect(F.faltandoNaProposta({ imovel: { endereco: "Rua X, 1" }, valor: 1000, proponente: { telefone: "11999990000" } }, { temLead: true })).toEqual([]);
    // Sem o flag, nome e CPF seguem exigidos (decisão 18/11: CPF obrigatório antes do SIM).
    expect(F.faltandoNaProposta({ imovel: { endereco: "Rua X, 1" }, valor: 1000, proponente: { telefone: "11999990000" } })).toEqual([
      "nome completo do comprador",
      "CPF de quem faz a proposta",
    ]);
  });

  it("locação usa o schema de locação e chama o valor de aluguel", () => {
    expect(F.argsDaProposta({ natureza: "locacao", dados: DADOS_OK }).schemaType).toBe("locacao_residencial_v1");
    expect(F.resumoDaProposta({ natureza: "locacao", dados: DADOS_OK })).toContain("Aluguel");
  });

  it("leaseClientId: vai no args do create, nunca na atualização, e o resumo mostra 'dados do lead analisado' sem CPF/telefone", () => {
    const f = { natureza: "locacao" as const, dados: DADOS_OK, leaseClientId: "lc1" };
    expect(F.argsDaProposta(f).leaseClientId).toBe("lc1");
    expect(F.argsDaProposta(f, { atualizacao: true }).leaseClientId).toBeUndefined();
    expect(F.argsDaProposta({ ...f, leaseClientId: undefined }).leaseClientId).toBeUndefined();

    const resumo = F.resumoDaProposta(f);
    expect(resumo).toContain("Inquilino: Letícia Gonçalves Nogueira (dados do lead analisado)");
    expect(resumo).not.toContain("11999990000");
    expect(resumo).not.toContain("12345678909");
  });

  it("iniciarProposta com leaseClientId: campos iniciais não pedem Inquilino/CPF nem valor do aluguel", async () => {
    const d = deps({ acao: vi.fn().mockResolvedValue({ status: 200, body: { modelo: true, assinatura: true } }) });
    const p = await F.iniciarProposta("locacao", undefined, agora, d, undefined, "lc1");
    expect(p.fluxo).toMatchObject({ kind: "proposta", etapa: "coleta", leaseClientId: "lc1" });
    expect(p.reply).not.toContain("CPF");
    expect(p.reply).not.toContain("Valor do aluguel");
    expect(p.reply).toContain("Telefone");
  });
});

describe("contrato com o PR A (revisão lado a lado)", () => {
  const base = { natureza: "venda" as const, dados: DADOS_OK, propostaId: "p1", codigo: "P-3", atualizadoEm: agora };

  it("form.create 201 com link relativo: diz que criou (não 'não consegui', que levaria a duplicar)", async () => {
    const d = deps({ acao: vi.fn().mockResolvedValue({ status: 201, body: { formulario: { link: "/f/tok/x" } } }) });
    const f: Fluxo = { kind: "negocio", etapa: "revisao", tipo: "venda", campos: [], valores: {}, atualizadoEm: agora };
    const p = await F.conduzirFluxo(f, ctx("sim"), d);
    expect(p.reply).toContain("formulário criado");
    expect(p.fluxo).toBeNull();
  });

  it("update 409 edicao_pela_tela: manda ajustar pela tela e não promete nada", async () => {
    const d = deps({ acao: vi.fn().mockResolvedValue({ status: 409, body: { error: "edicao_pela_tela" } }) });
    const p = await F.conduzirFluxo({ kind: "proposta", etapa: "revisao_ajuste", ...base }, ctx("sim"), d);
    expect(p.reply).toContain("pela tela");
    expect(p.fluxo).toBeNull();
  });

  it("update 409 em_andamento é incerto e guarda a chave", async () => {
    const d = deps({ acao: vi.fn().mockResolvedValue({ status: 409, body: { error: "em_andamento" } }) });
    const p = await F.conduzirFluxo({ kind: "proposta", etapa: "revisao_ajuste", ...base }, ctx("sim", { messageId: "u1" }), d);
    expect(p.reply).toBe(F.TEXTO_ESCRITA_INCERTA);
    expect(p.fluxo).toMatchObject({ chave: { verbo: "proposal.update", valor: "u1" } });
  });

  it("send 409 em_andamento é incerto e guarda a chave do envio", async () => {
    const d = deps({ acao: vi.fn().mockResolvedValue({ status: 409, body: { error: "em_andamento" } }) });
    const f: Fluxo = { kind: "proposta", etapa: "envio", ...base, metodo: { valor: "email", rotulo: "E-mail" }, assinantes: [] };
    const p = await F.conduzirFluxo(f, ctx("sim", { messageId: "e1" }), d);
    expect(p.reply).toBe(F.TEXTO_ESCRITA_INCERTA);
    expect(p.fluxo).toMatchObject({ chave: { verbo: "proposal.send", valor: "e1" } });
  });

  it("o método escolhido é anunciado; um só método liberado não manda `metodo`", async () => {
    const opcoes = (metodos: unknown[]) =>
      vi.fn().mockImplementation(async (verb: string) =>
        verb === "proposal.options"
          ? { status: 200, body: { metodos, signatarios: [{ nome: "Letícia G N", papel: "proponente" }, { nome: "Carlos S", papel: "proprietário" }] } }
          : { status: 200, body: {} }
      );
    let acao = opcoes([{ valor: "email", rotulo: "E-mail" }, { valor: "whatsapp", rotulo: "WhatsApp" }]);
    let p = await F.conduzirFluxo({ kind: "proposta", etapa: "ajustes", ...base }, ctx("ok"), deps({ acao }));
    p = await F.conduzirFluxo(p.fluxo!, ctx("2"), deps({ acao }));
    expect(p.reply).toContain("por *WhatsApp*");
    expect(p.reply).toContain("Carlos S — vendedor");

    acao = opcoes([{ valor: "email", rotulo: "E-mail" }]);
    p = await F.conduzirFluxo({ kind: "proposta", etapa: "ajustes", ...base }, ctx("ok"), deps({ acao }));
    await F.conduzirFluxo(p.fluxo!, ctx("sim", { messageId: "s" }), deps({ acao }));
    expect(acao).toHaveBeenLastCalledWith("proposal.send", { proposta_id: "p1", metodo: undefined }, "s");
  });

  it("pendência com campo/papel do servidor ('name', 'proprietário') sai em português", async () => {
    const d = deps({
      acao: vi.fn().mockResolvedValue({
        status: 422,
        body: { error: "pendencias", faltando: [{ signatario: { posicao: 2, papel: "proprietário" }, campo: "name" }] },
      }),
    });
    const f: Fluxo = { kind: "proposta", etapa: "envio", ...base, metodo: { valor: "email", rotulo: "E-mail" }, assinantes: [] };
    const p = await F.conduzirFluxo(f, ctx("sim"), d);
    expect(p.reply).toContain("nome completo (vendedor)");
  });
});

describe("canal na atualização", () => {
  it("só vai quando a pessoa disse; o padrão deduzido não desfaz troca feita pela tela", () => {
    expect(F.argsDaProposta({ natureza: "venda", dados: DADOS_OK }, { atualizacao: true }).canal).toBeUndefined();
    expect(F.argsDaProposta({ natureza: "venda", dados: { ...DADOS_OK, canal: "email" } }, { atualizacao: true }).canal).toBe("email");
    expect(F.argsDaProposta({ natureza: "venda", dados: DADOS_OK }).canal).toBe("whatsapp");
  });
});

describe("pendência de quem o Max não edita", () => {
  it("cônjuge/testemunha faltando: orienta a tela, não volta aos ajustes", async () => {
    const d = deps({
      acao: vi.fn().mockResolvedValue({
        status: 422,
        body: { error: "pendencias", faltando: [{ signatario: { posicao: 3, papel: "testemunha" }, campo: "cpf" }] },
      }),
    });
    const f: Fluxo = {
      kind: "proposta", etapa: "envio", natureza: "venda", dados: DADOS_OK, propostaId: "p1", codigo: "P-4",
      metodo: { valor: "email", rotulo: "E-mail" }, assinantes: [], atualizadoEm: agora,
    };
    const p = await F.conduzirFluxo(f, ctx("sim"), d);
    expect(p.reply).toContain("pela tela");
    expect(p.fluxo).toBeNull();
  });
});

describe("recusa do servidor", () => {
  it("create inválido (422 dados_invalidos + message) vira a frase de negócio e volta à coleta", async () => {
    const d = deps({ acao: vi.fn().mockResolvedValue({ status: 422, body: { error: "dados_invalidos", message: "Falta o endereço do imóvel." } }) });
    const f: Fluxo = { kind: "proposta", etapa: "revisao", natureza: "venda", dados: DADOS_OK, atualizadoEm: agora };
    const p = await F.conduzirFluxo(f, ctx("sim"), d);
    expect(p.reply).toContain("Falta o endereço do imóvel.");
    expect(p.fluxo).toMatchObject({ etapa: "coleta" });
  });

  it("código sem frase (dados_invalidos) não vai para a pessoa", async () => {
    const d = deps({ acao: vi.fn().mockResolvedValue({ status: 422, body: { error: "dados_invalidos" } }) });
    const f: Fluxo = { kind: "proposta", etapa: "revisao", natureza: "venda", dados: DADOS_OK, atualizadoEm: agora };
    const p = await F.conduzirFluxo(f, ctx("sim"), d);
    expect(p.reply).not.toContain("dados_invalidos");
  });

  it("403 SEM leaseClientId segue o caminho de hoje: sem permissão, fluxo encerra", async () => {
    const d = deps({ acao: vi.fn().mockResolvedValue({ status: 403, body: {} }) });
    const f: Fluxo = { kind: "proposta", etapa: "revisao", natureza: "venda", dados: DADOS_OK, atualizadoEm: agora };
    const p = await F.conduzirFluxo(f, ctx("sim"), d);
    expect(p.reply).toBe("Sua conta não tem permissão para isso pelo Max. Fale com o administrador da imobiliária.");
    expect(p.fluxo).toBeNull();
  });
});

describe("proposta ligada ao lead do crédito (M3): leaseClientId", () => {
  it("create recusa a POSSE (404) COM leaseClientId: oferece abrir sem vínculo, nunca afirma criação", async () => {
    const d = deps({ acao: vi.fn().mockResolvedValue({ status: 404, body: {} }) });
    const f: Fluxo = { kind: "proposta", etapa: "revisao", natureza: "locacao", dados: DADOS_OK, leaseClientId: "lc1", atualizadoEm: agora };
    const p = await F.conduzirFluxo(f, ctx("sim", { messageId: "sim-1" }), d);
    expect(p.reply).toBe("Não consegui ligar a proposta ao lead agora. Quer abrir a proposta sem o vínculo? (SIM)");
    expect(p.evento).not.toContain("criada");
    expect(p.fluxo).toMatchObject({ kind: "proposta", etapa: "revisao", ofertaSemVinculo: true, leaseClientId: "lc1" });
  });

  it("create recusa com 403 (RBAC/política) COM leaseClientId: sem permissão, NUNCA a oferta sem vínculo", async () => {
    const d = deps({ acao: vi.fn().mockResolvedValue({ status: 403, body: {} }) });
    const f: Fluxo = { kind: "proposta", etapa: "revisao", natureza: "locacao", dados: DADOS_OK, leaseClientId: "lc1", atualizadoEm: agora };
    const p = await F.conduzirFluxo(f, ctx("sim", { messageId: "sim-1" }), d);
    expect(p.reply).toBe("Sua conta não tem permissão para isso pelo Max. Fale com o administrador da imobiliária.");
    expect(p.fluxo).toBeNull();
  });

  it("create recusa com 400 (corpo inválido/idempotência) COM leaseClientId: recusa normal (como sem lead), NUNCA a oferta sem vínculo", async () => {
    const d = deps({ acao: vi.fn().mockResolvedValue({ status: 400, body: { message: "Idempotency-Key inválida." } }) });
    const f: Fluxo = { kind: "proposta", etapa: "revisao", natureza: "locacao", dados: DADOS_OK, leaseClientId: "lc1", atualizadoEm: agora };
    const p = await F.conduzirFluxo(f, ctx("sim", { messageId: "sim-1" }), d);
    expect(p.reply).toContain("Idempotency-Key inválida.");
    expect(p.reply).not.toContain("vínculo");
    expect(p.fluxo).toMatchObject({ kind: "proposta", etapa: "coleta", leaseClientId: "lc1" });
    expect((p.fluxo as { ofertaSemVinculo?: boolean })?.ofertaSemVinculo).toBeUndefined();
  });

  it("422 COM leaseClientId (lead sem nome/valor): próxima interação pede o dado; SIM de novo não chama proposal.create outra vez (sem loop)", async () => {
    const acao = vi.fn().mockResolvedValue({ status: 422, body: { error: "dados_invalidos", message: "Falta o valor do aluguel." } });
    const d = deps({ acao });
    const semNomeSemValor: import("../fluxos").DadosDaProposta = { imovel: { endereco: "Rua Senador Godoi, 606" }, proponente: { telefone: "11999990000" } };
    const f: Fluxo = { kind: "proposta", etapa: "revisao", natureza: "locacao", dados: semNomeSemValor, leaseClientId: "lc1", atualizadoEm: agora };
    const p1 = await F.conduzirFluxo(f, ctx("sim", { messageId: "sim-1" }), d);
    expect(p1.reply).toContain("Falta o valor do aluguel.");
    expect(p1.fluxo).toMatchObject({ kind: "proposta", etapa: "coleta", leaseClientId: "lc1", leadIncompleto: true });

    const p2 = await F.conduzirFluxo(p1.fluxo!, ctx("sim", { messageId: "sim-2" }), d);
    expect(p2.reply).toContain("valor");
    expect(p2.reply).toContain("nome completo do comprador");
    expect(p2.fluxo).toMatchObject({ kind: "proposta", etapa: "coleta", leaseClientId: "lc1" });
    expect(acao).toHaveBeenCalledTimes(1);
  });

  it("NÃO à oferta: encerra sem abrir a proposta (e sem reusar a chave do SIM anterior)", async () => {
    const d = deps({ acao: vi.fn().mockResolvedValue({ status: 404, body: {} }) });
    const f: Fluxo = { kind: "proposta", etapa: "revisao", natureza: "locacao", dados: DADOS_OK, leaseClientId: "lc1", atualizadoEm: agora };
    const p1 = await F.conduzirFluxo(f, ctx("sim", { messageId: "sim-1" }), d);
    const p2 = await F.conduzirFluxo(p1.fluxo!, ctx("não", { messageId: "nao-1" }), d);
    expect(p2.fluxo).toBeNull();
    expect(d.acao).toHaveBeenCalledTimes(1);
  });

  it("SIM à oferta, com tudo já conhecido: vai direto ao resumo normal (sem o id, sem a frase do lead)", async () => {
    const d = deps({ acao: vi.fn().mockResolvedValue({ status: 404, body: {} }) });
    const f: Fluxo = { kind: "proposta", etapa: "revisao", natureza: "locacao", dados: DADOS_OK, leaseClientId: "lc1", atualizadoEm: agora };
    const p1 = await F.conduzirFluxo(f, ctx("sim", { messageId: "sim-1" }), d);
    const p2 = await F.conduzirFluxo(p1.fluxo!, ctx("sim", { messageId: "sim-2" }), d);
    expect(p2.fluxo).toMatchObject({ kind: "proposta", etapa: "revisao", leaseClientId: undefined, ofertaSemVinculo: undefined });
    expect(p2.reply).not.toContain("dados do lead analisado");
  });

  it("SIM à oferta, com dado faltando: volta à coleta pedindo nome/telefone/CPF como antes desta feature", async () => {
    const d = deps({ acao: vi.fn().mockResolvedValue({ status: 404, body: {} }) });
    const semNome: import("../fluxos").DadosDaProposta = { imovel: { endereco: "Rua Senador Godoi, 606" }, proponente: { telefone: "11999990000" } };
    const f: Fluxo = { kind: "proposta", etapa: "revisao", natureza: "locacao", dados: semNome, leaseClientId: "lc1", atualizadoEm: agora };
    const p1 = await F.conduzirFluxo(f, ctx("sim", { messageId: "sim-1" }), d);
    const p2 = await F.conduzirFluxo(p1.fluxo!, ctx("sim", { messageId: "sim-2" }), d);
    expect(p2.fluxo).toMatchObject({ kind: "proposta", etapa: "coleta", leaseClientId: undefined });
    expect(p2.reply).toContain("CPF");
    expect(p2.reply).toContain("nome completo do comprador");
  });

  it("create aceita o leaseClientId (201): rascunho normal, sem oferta nenhuma", async () => {
    const acao = vi.fn().mockResolvedValue({ status: 201, body: { proposal: { id: "p1", codigo: "P-1" } } });
    const d = deps({ acao });
    const f: Fluxo = { kind: "proposta", etapa: "revisao", natureza: "locacao", dados: DADOS_OK, leaseClientId: "lc1", atualizadoEm: agora };
    const p = await F.conduzirFluxo(f, ctx("sim", { messageId: "sim-1" }), d);
    expect(acao).toHaveBeenCalledWith("proposal.create", expect.objectContaining({ leaseClientId: "lc1" }), "sim-1");
    expect(p.fluxo).toMatchObject({ etapa: "ajustes", propostaId: "p1", leaseClientId: "lc1" });
  });
});

describe("sem modelo de proposta ativo (prod 07/10: FINCasa com modelos arquivados)", () => {
  it("o preflight barra no INÍCIO, antes de pedir qualquer dado", async () => {
    const acao = vi.fn().mockResolvedValue({ status: 200, body: { modelo: false } });
    const d = deps({ acao });
    const p = await F.conduzirFluxo({ kind: "proposta", etapa: "natureza", dados: {}, atualizadoEm: agora }, ctx("venda"), d);
    expect(acao).toHaveBeenCalledWith("proposal.preflight", { schemaType: "compra_venda_v1" });
    expect(p.reply).toContain("não tem um modelo de proposta de venda ativo");
    expect(p.fluxo).toBeNull();
    expect(d.extrairProposta).not.toHaveBeenCalled();
  });

  it("locação só é barrada quando NENHUM dos dois modelos existe (comercial-only segue)", async () => {
    const soComercial = vi.fn().mockImplementation(async (_v: string, a: { schemaType: string }) => ({
      status: 200,
      body: { modelo: a.schemaType === "locacao_comercial_v1" },
    }));
    let p = await F.conduzirFluxo({ kind: "proposta", etapa: "natureza", dados: {}, atualizadoEm: agora }, ctx("locação"), deps({ acao: soComercial }));
    expect(p.reply).toContain("Inquilino");
    const nenhum = vi.fn().mockResolvedValue({ status: 200, body: { modelo: false } });
    p = await F.conduzirFluxo({ kind: "proposta", etapa: "natureza", dados: {}, atualizadoEm: agora }, ctx("locação"), deps({ acao: nenhum }));
    expect(p.reply).toContain("locação ativo");
    expect(nenhum).toHaveBeenCalledTimes(2);
  });

  it("preflight 400 (sistema ainda sem o verbo) não bloqueia", async () => {
    const acao = vi.fn().mockResolvedValue({ status: 400, body: { error: "invalid_body" } });
    const p = await F.conduzirFluxo({ kind: "proposta", etapa: "natureza", dados: {}, atualizadoEm: agora }, ctx("venda"), deps({ acao }));
    expect(p.reply).toContain("Comprador");
  });

  it("update com sem_modelo: avisa e manda terminar o rascunho pelo sistema (sem 2º rascunho)", async () => {
    const d = deps({
      acao: vi.fn().mockResolvedValue({ status: 200, body: { proposta: { id: "p1" }, pdf: null, pdfIndisponivel: "sem_modelo" } }),
    });
    const f: Fluxo = { kind: "proposta", etapa: "revisao_ajuste", natureza: "venda", dados: DADOS_OK, propostaId: "p1", codigo: "P-8", atualizadoEm: agora };
    const p = await F.conduzirFluxo(f, ctx("sim"), d);
    expect(p.reply).toContain("termine o rascunho P-8 por lá");
    expect(p.reply).not.toContain("me pedir de novo");
    expect(p.fluxo).toBeNull();
  });

  it("preflight sem resposta não bloqueia (o create avisa depois)", async () => {
    const p = await F.conduzirFluxo({ kind: "proposta", etapa: "natureza", dados: {}, atualizadoEm: agora }, ctx("locação"), deps());
    expect(p.reply).toContain("Inquilino");
  });

  it("create com pdfIndisponivel=sem_modelo: diz que salvou, explica, não manda link falso", async () => {
    const d = deps({
      acao: vi.fn().mockResolvedValue({
        status: 201,
        body: { proposal: { id: "p1", codigo: "P-8" }, pdf: null, pdfIndisponivel: "sem_modelo" },
      }),
    });
    const f: Fluxo = { kind: "proposta", etapa: "revisao", natureza: "venda", dados: DADOS_OK, atualizadoEm: agora };
    const p = await F.conduzirFluxo(f, ctx("sim"), d);
    expect(p.reply).toContain("P-8 salvo");
    expect(p.reply).toContain("não tem um modelo");
    expect(p.reply).not.toContain("http");
    expect(p.fluxo).toBeNull();
  });
});

/**
 * Prod 10/11/2026 (Max Fincasa, Olavo): depois de `proposta_criada` o fluxo
 * ficava em "ajustes" e engolia o turno seguinte. "manda a PROP-2026-0003 pro
 * comprador assinar" não era reconhecido como envio (exigia "assinatura"),
 * passava pelo extrator, saía `proposta_liberada` e o modelo improvisou.
 */
describe("pós-rascunho: pedido de envio e troca de assunto", () => {
  const rascunho = (extra: Partial<Extract<Fluxo, { kind: "proposta" }>> = {}): Fluxo =>
    ({ kind: "proposta", etapa: "ajustes", natureza: "venda", dados: DADOS_OK, propostaId: "p3", codigo: "PROP-2026-0003", atualizadoEm: agora, ...extra }) as Fluxo;
  const OPCOES = {
    status: 200,
    body: {
      assinaturaConfigurada: true,
      metodos: [{ valor: "sms", rotulo: "SMS" }, { valor: "whatsapp", rotulo: "WhatsApp" }],
      signatarios: [{ nome: "Carlos Eduardo TESTE Andrade", papel: "comprador" }],
    },
  };

  it.each([
    "manda a PROP-2026-0003 pro comprador assinar",
    "Manda a PROP-2026-0003 pro comprador assinar",
    "mande a proposta pro comprador assinar",
    "envia pro Carlos assinar",
    "manda pra ele assinar",
    "manda a PROP-2026-0003",
    "envie a PROP-2026-0003 agora",
  ])("pedeEnvio reconhece: %s", (t) => {
    expect(F.pedeEnvio(t)).toBe(true);
  });

  it.each([
    "eu vou mandar pro comprador assinar depois",
    "me manda o contrato pra eu assinar",
    "não manda a PROP-2026-0003 pro comprador assinar",
    "como faço pra mandar pro comprador assinar?",
    "quem vai assinar a PROP-2026-0003",
    "o comprador já assinou?",
  ])("pedeEnvio NÃO reconhece: %s", (t) => {
    expect(F.pedeEnvio(t)).toBe(false);
  });

  it("'manda a PROP-X pro comprador assinar' no fluxo de ajustes vai ao caminho de envio, sem extrator, sem enviar", async () => {
    const d = deps({ acao: vi.fn().mockResolvedValue(OPCOES), extrairProposta: vi.fn().mockResolvedValue({}) });
    const p = await F.conduzirFluxo(rascunho(), ctx("manda a PROP-2026-0003 pro comprador assinar"), d);
    expect(d.extrairProposta).not.toHaveBeenCalled();
    expect(d.acao).toHaveBeenCalledTimes(1);
    expect(d.acao).toHaveBeenCalledWith("proposal.options", { proposta_id: "p3" });
    expect(d.acao).not.toHaveBeenCalledWith("proposal.send", expect.anything(), expect.anything());
    expect(p.liberar).toBeUndefined();
    expect(p.evento).toBe("proposta_metodo");
  });

  it("com um único método, vai ao cartão do SIM (não envia); só o SIM executa", async () => {
    const um = { status: 200, body: { ...OPCOES.body, metodos: [{ valor: "whatsapp", rotulo: "WhatsApp" }] } };
    const acao = vi.fn().mockResolvedValue(um);
    const d = deps({ acao });
    const p = await F.conduzirFluxo(rascunho(), ctx("manda a PROP-2026-0003 pro comprador assinar"), d);
    expect(p.evento).toBe("proposta_envio");
    expect(p.fluxo).toMatchObject({ etapa: "envio" });
    expect(d.acao).not.toHaveBeenCalledWith("proposal.send", expect.anything(), expect.anything());
    acao.mockResolvedValue({ status: 200, body: { proposta: { id: "p3" } } });
    await F.conduzirFluxo(p.fluxo!, ctx("sim", { messageId: "sim-env" }), d);
    expect(d.acao).toHaveBeenCalledWith("proposal.send", expect.anything(), "sim-env");
  });

  it.each([
    "quais as pendências do negócio TESTE1?",
    "me mostra as pendências do TESTE1",
    "como está o andamento do negócio TESTE1",
    "status do contrato do João da Silva",
    "minhas atividades de hoje",
  ])("assunto de outra coisa nos ajustes ENCERRA o fluxo, sem extrator: %s", async (t) => {
    const d = deps({ extrairProposta: vi.fn().mockResolvedValue({ proponente: { nome: "TESTE1" } }) });
    const p = await F.conduzirFluxo(rascunho(), ctx(t), d);
    expect(d.extrairProposta).not.toHaveBeenCalled();
    expect(d.acao).not.toHaveBeenCalled();
    expect(p.liberar).toBe(true);
    expect(p.fluxo).toBeNull();
    expect(p.evento).toBe("proposta_encerrada_por_assunto");
  });

  it.each([
    "o telefone dela é 11999063228",
    "muda o valor para 1,4 milhão",
    "o e-mail é carlos@x.com",
    "troca o comprador para Maria Souza",
    "status da comissão: 5%",
  ])("dado da proposta continua sendo ajuste: %s", async (t) => {
    const d = deps({ extrairProposta: vi.fn().mockResolvedValue({}) });
    await F.conduzirFluxo(rascunho(), ctx(t), d);
    expect(d.extrairProposta).toHaveBeenCalled();
  });

  it("citar OUTRA proposta no pedido de envio é detectado (o grafo retoma pela busca, não pelo fluxo aberto)", () => {
    expect(F.citaOutraProposta("manda a PROP-2026-0002 pro comprador assinar", "PROP-2026-0003")).toBe(true);
    expect(F.citaOutraProposta("manda a PROP-2026-0003 pro comprador assinar", "PROP-2026-0003")).toBe(false);
    expect(F.citaOutraProposta("manda pro comprador assinar", "PROP-2026-0003")).toBe(false);
    expect(F.citaOutraProposta("manda a PROP-2026-0002", undefined)).toBe(true);
  });
});

describe("erro de digitação em 'proposta' (B9, 17/11)", () => {
  const ERROS = ["propsta", "porposta", "propota", "prposta", "proposa", "propostta"];

  it.each(ERROS)("'max preciso de uma %s' é pedido de criação (fluxo determinístico, sem leitura ao lado)", async (e) => {
    const { ehPedidoDeCriacao } = await import("../tools");
    expect(ehPedidoDeCriacao(`max preciso de uma ${e}`)).toBe(true);
    expect(ehPedidoDeCriacao(`cria uma ${e} pro Carlos`)).toBe(true);
    expect(ehPedidoDeCriacao(`${e} nova pro João`)).toBe(true);
  });

  it("a grafia certa segue igual e consulta com a palavra errada não vira criação", async () => {
    const { ehPedidoDeCriacao } = await import("../tools");
    expect(ehPedidoDeCriacao("max preciso de uma proposta")).toBe(true);
    expect(ehPedidoDeCriacao("como está a propsta do Carlos?")).toBe(false);
    expect(ehPedidoDeCriacao("tem propsta nova?")).toBe(false);
  });

  it.each(ERROS)("no turno real, 'max preciso de uma %s' oferece propor_criacao (shouldOfferTools tolera o erro)", async (e) => {
    const { ferramentasDoTurno, shouldOfferTools } = await import("../tools");
    expect(shouldOfferTools(`max preciso de uma ${e}`)).toBe(true);
    const r = ferramentasDoTurno({
      policy: ["deal.list", "deal.pending", "proposal.list", "form.create", "proposal.create"],
      texto: `max preciso de uma ${e}`,
      identity: { orgId: "org1", orgName: "FINCasa", kind: "user", userId: "u1", userName: "Olavo" },
    });
    expect(r.entradas.map((x) => x.nome)).toContain("propor_criacao");
  });

  it.each(ERROS)("'%s' na escolha 1/2 vale como proposta", (e) => {
    expect(F.lerEscolha(`${e} rápida`)).toBe("proposta");
  });

  it.each(ERROS)("'%s' de compra com comprador vai direto à proposta rápida", async (e) => {
    expect(F.pedidoClaroDeProposta(`${e} de compra para o negócio TESTE`)).toBe(true);
    const p = await F.iniciarFluxo(
      { tipo: "proposta", pedido: `${e} de compra, comprador Ana, valor R$ 800.000`, policy: [...TUDO], agora },
      deps()
    );
    expect(p.fluxo?.kind).toBe("proposta");
  });

  it("'envie a propsta' é envio; 'uma propsta nova' continua sendo criação (E_CRIACAO)", () => {
    expect(F.pedeEnvio("envie a propsta da Letícia")).toBe(true);
    expect(F.pedeEnvio("manda uma propsta nova")).toBe(false);
    expect(F.pedeEnvio("manda uma proposta nova")).toBe(false);
  });
});
