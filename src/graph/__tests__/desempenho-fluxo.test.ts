import { describe, it, expect, vi, afterEach } from "vitest";
import type { Capability } from "../policy";
import { VERBOS_DE_DESEMPENHO, type VerboDeDesempenho } from "@/lib/acao";
import { autorizarChamada } from "../despachante";
import { ferramentasDoTurno, REGISTRO_DE_TOOLS } from "../tools";
import { lerDesempenho, type DesempenhoLido } from "../desempenho";
import {
  conduzirDesempenho,
  iniciarDesempenho,
  rebaixarDesempenho,
  textoDoErroDeDesempenho,
  pedidoDeEscritaDeDesempenho,
  TEXTO_DESEMPENHO_CANCELADO,
  TEXTO_DESEMPENHO_CONFERIR,
  TEXTO_DESEMPENHO_FALHA,
  TEXTO_DESEMPENHO_INCERTO,
  textoDesempenhoNaoLiberado,
  type FluxoDesempenho,
  type PedidoDeEscritaDeDesempenho,
} from "../desempenho-fluxo";
import { rebaixarFluxo, type ContextoDoTurno, type DepsDoFluxo } from "../fluxos";
import { VETOR_DESEMPENHO_GET_USER } from "./desempenho-vectors";

/**
 * Fatia 6c, entrega 2, Tarefa 10: a ESCRITA do Desempenho (responder check-in, lembrar, agendar 1:1, concluir
 * combinado). Resumo montado por código, "SIM" da pessoa, verbo no servidor com a `messageId` do "SIM" como chave.
 * Negado antes do permitido: sem a capability nada é oferecido, resumido nem chamado.
 */

const usuario = { orgId: "org1", orgName: "Imob", kind: "user" as const, userId: "u1", userName: "Marcia" };
const corretor = { orgId: "org1", orgName: "Imob", kind: "broker" as const, splitRecipientId: "s1", label: "Beto" };

const POLITICA: Capability[] = ["desempenho.get", ...VERBOS_DE_DESEMPENHO];
/** 27/12/2026 12:00 em Brasília (15:00Z). */
const AGORA = Date.UTC(2026, 11, 27, 15, 0, 0);

function ctx(texto: string, over: Partial<ContextoDoTurno> = {}): ContextoDoTurno {
  return { texto, messageId: "wamid.SIM1", policy: POLITICA, agora: AGORA, orgName: "Imob", ...over };
}

type Leitura = Awaited<ReturnType<NonNullable<DepsDoFluxo["desempenho"]>["ler"]>>;
const vetor = JSON.parse(VETOR_DESEMPENHO_GET_USER) as { items: Array<Record<string, unknown>> };
const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/** O item lido do vetor do CM, com ajustes. */
function lido(ajuste: (item: Record<string, unknown>) => void = () => {}): DesempenhoLido {
  const item = clone(vetor.items[0]!);
  ajuste(item);
  const l = lerDesempenho(item);
  if (!l) throw new Error("fixture fora do contrato");
  return l;
}

const PERGUNTAS = [
  { chave: "kd-1", nome: "Ligações", pergunta: "Quantas ligações você fez?", valor: null },
  { chave: "kd-2", nome: "Visitas", pergunta: "Quantas visitas você fez?", valor: null },
];
const TIME = [
  { ref: "user-2", nome: "Ana Souza", checkinAberto: true, podeLembrar: true },
  { ref: "user-3", nome: "Ana Lima", checkinAberto: true, podeLembrar: true },
  { ref: "user-4", nome: "Bruno Dias", checkinAberto: false, podeLembrar: false },
];

type Fixture = { leitura?: Leitura; acao?: Awaited<ReturnType<DepsDoFluxo["acao"]>> | Error };

function deps(f: Fixture = {}) {
  const ler = vi.fn(async (_args: { secao: string }): Promise<Leitura> => f.leitura ?? { ok: true, desempenho: lido() });
  const acao = vi.fn(async (_verb: string, _args: Record<string, unknown>, _key?: string) => {
    if (f.acao instanceof Error) throw f.acao;
    return f.acao === undefined ? { status: 200, body: { ok: true } } : f.acao;
  });
  return { acao, desempenho: { ler }, extrairProposta: vi.fn(), extrairCampos: vi.fn() } as unknown as DepsDoFluxo & { acao: typeof acao; desempenho: { ler: typeof ler } };
}

const doCheckin = (extra: Record<string, unknown> = {}) => lido((i) => { i.checkin = { ...(i.checkin as object), perguntas: PERGUNTAS, ...extra }; });
const doTime = (time: unknown[] = TIME) => lido((i) => { i.time = time; });

const RESPONDER = (respostas: unknown, observacao?: unknown): PedidoDeEscritaDeDesempenho => ({ verbo: "desempenho.checkin.responder", respostas, observacao });
const LEMBRAR = (pessoa: unknown): PedidoDeEscritaDeDesempenho => ({ verbo: "desempenho.checkin.lembrar", pessoa });
const AGENDAR = (pessoa: unknown, dia: unknown, hora?: unknown): PedidoDeEscritaDeDesempenho => ({ verbo: "desempenho.um_a_um.agendar", pessoa, dia, hora });
const CONCLUIR = (combinado?: unknown): PedidoDeEscritaDeDesempenho => ({ verbo: "desempenho.combinado.concluir", combinado });

/** Abre o fluxo e devolve o fluxo (falha se o pedido não virou resumo). */
async function abrir(pedido: PedidoDeEscritaDeDesempenho, d: DepsDoFluxo, c: ContextoDoTurno = ctx("pedido")): Promise<FluxoDesempenho> {
  const passo = await iniciarDesempenho(pedido, c, d);
  if (!passo.fluxo || passo.fluxo.kind !== "desempenho") throw new Error(`não abriu fluxo: ${passo.reply}`);
  return passo.fluxo;
}

// ─── NEGADO primeiro (fail-closed) ────────────────────────────────────────

describe("sem a capability do verbo nada é oferecido, resumido nem chamado", () => {
  const FRASES: Record<string, string> = {
    responder_checkin: "registra meu check-in: ligações 4",
    lembrar_checkin: "lembra a Ana do check-in",
    agendar_um_a_um: "agenda o 1:1 com a Ana dia 30",
    concluir_combinado: "marca o combinado como feito",
  };

  it.each(Object.keys(FRASES))("%s não é oferecida sem a capability do verbo", (nome) => {
    const { entradas } = ferramentasDoTurno({ policy: ["desempenho.get"], texto: FRASES[nome]!, identity: usuario });
    expect(entradas.map((e) => e.nome)).not.toContain(nome);
  });

  it.each(Object.keys(FRASES))("%s não é oferecida a corretor comissionado, mesmo com a capability", (nome) => {
    const { entradas } = ferramentasDoTurno({ policy: POLITICA, texto: FRASES[nome]!, identity: corretor });
    expect(entradas.map((e) => e.nome)).not.toContain(nome);
  });

  describe("com o rollout `queries` (as mesmas três travas da leitura: política, identidade de usuário e rollout)", () => {
    afterEach(() => vi.unstubAllEnvs());

    it.each(Object.keys(FRASES))("%s é oferecida a usuário com a capability do próprio verbo e o rollout ligado", (nome) => {
      vi.stubEnv("MAX_ROLLOUT_ORGS", JSON.stringify({ org1: ["queries"] }));
      vi.stubEnv("MAX_EXTENDED_QUERIES", "true");
      const { entradas } = ferramentasDoTurno({ policy: POLITICA, texto: FRASES[nome]!, identity: usuario });
      expect(entradas.map((e) => e.nome)).toContain(nome);
    });

    it.each(Object.keys(FRASES))("NEGADO: %s com a capability na política e o rollout desligado não é oferecida", (nome) => {
      const { entradas } = ferramentasDoTurno({ policy: POLITICA, texto: FRASES[nome]!, identity: usuario });
      expect(entradas.map((e) => e.nome)).not.toContain(nome);
    });

    it.each(Object.keys(FRASES))("NEGADO: %s com a flag global ligada mas a org fora da seleção (ou só a seleção sem a flag) não é oferecida", (nome) => {
      vi.stubEnv("MAX_EXTENDED_QUERIES", "true");
      vi.stubEnv("MAX_ROLLOUT_ORGS", JSON.stringify({ outra: ["queries"] }));
      expect(ferramentasDoTurno({ policy: POLITICA, texto: FRASES[nome]!, identity: usuario }).entradas.map((e) => e.nome)).not.toContain(nome);
      vi.stubEnv("MAX_EXTENDED_QUERIES", "false");
      vi.stubEnv("MAX_ROLLOUT_ORGS", JSON.stringify({ org1: ["queries"] }));
      expect(ferramentasDoTurno({ policy: POLITICA, texto: FRASES[nome]!, identity: usuario }).entradas.map((e) => e.nome)).not.toContain(nome);
    });
  });

  it("cada tool pede a capability de MESMO NOME do verbo (nenhuma capability de outro verbo a liberta)", () => {
    const porNome = Object.fromEntries(REGISTRO_DE_TOOLS.map((e) => [e.nome, e]));
    expect(porNome.responder_checkin).toMatchObject({ capabilities: ["desempenho.checkin.responder"], confirmacao: true });
    expect(porNome.lembrar_checkin).toMatchObject({ capabilities: ["desempenho.checkin.lembrar"], confirmacao: true });
    expect(porNome.agendar_um_a_um).toMatchObject({ capabilities: ["desempenho.um_a_um.agendar"], confirmacao: true });
    expect(porNome.concluir_combinado).toMatchObject({ capabilities: ["desempenho.combinado.concluir"], confirmacao: true });
    // só o `get` na política não abre nenhuma das quatro
    const { entradas } = ferramentasDoTurno({ policy: ["desempenho.checkin.lembrar"], texto: FRASES.responder_checkin!, identity: usuario });
    expect(entradas.map((e) => e.nome)).not.toContain("responder_checkin");
  });

  it.each(Object.keys(FRASES))("%s: autorizarChamada recusa sem a capability", (nome) => {
    const r = autorizarChamada({ chamada: { name: nome, args: {} }, oferecidas: [nome], policy: ["desempenho.get"], identity: usuario });
    expect(r.ok).toBe(false);
  });

  it.each(VERBOS_DE_DESEMPENHO)("%s: iniciarDesempenho sem a capability não lê, não resume e não escreve", async (verbo) => {
    const d = deps();
    const pedido = { responder: RESPONDER([{ indicador: "Ligações", valor: 4 }]), lembrar: LEMBRAR("Ana Souza"), agendar: AGENDAR("Ana Souza", "2026-12-30"), concluir: CONCLUIR("ligar") };
    const p = Object.values(pedido).find((x) => x.verbo === verbo)!;
    const r = await iniciarDesempenho(p, ctx("x", { policy: ["desempenho.get"] }), d);
    expect(r.fluxo).toBeNull();
    expect(r.reply).toBe(textoDesempenhoNaoLiberado());
    expect(d.desempenho.ler).not.toHaveBeenCalled();
    expect(d.acao).not.toHaveBeenCalled();
  });

  it("política indisponível é fail-closed e diz que não conseguiu validar", async () => {
    const d = deps();
    const r = await iniciarDesempenho(LEMBRAR("Ana Souza"), ctx("x", { politicaIndisponivel: true }), d);
    expect(r.fluxo).toBeNull();
    expect(r.reply).toMatch(/Não consegui validar sua permissão/);
    expect(d.desempenho.ler).not.toHaveBeenCalled();
  });

  it("a política é reconferida no SIM: se a capability saiu entre o resumo e o SIM, nada é chamado", async () => {
    const d = deps({ leitura: { ok: true, desempenho: doTime() } });
    const f = await abrir(LEMBRAR("Ana Souza"), d);
    const r = await conduzirDesempenho(f, ctx("sim", { policy: ["desempenho.get"] }), d);
    expect(r).toMatchObject({ fluxo: null, reply: textoDesempenhoNaoLiberado() });
    expect(d.acao).not.toHaveBeenCalled();
    // a capability de OUTRO verbo não vale
    const outra = await conduzirDesempenho(f, ctx("sim", { policy: ["desempenho.checkin.responder"] }), d);
    expect(outra).toMatchObject({ fluxo: null });
    expect(d.acao).not.toHaveBeenCalled();
  });
});

// ─── (a)(b)(c) só o SIM grava, com a messageId do SIM como chave ──────────

describe("só o SIM grava", () => {
  it("(a) o pedido e o resumo não chamam o verbo", async () => {
    const d = deps({ leitura: { ok: true, desempenho: doTime() } });
    const f = await abrir(LEMBRAR("Ana Souza"), d);
    expect(f.etapa).toBe("confirmacao");
    expect(d.acao).not.toHaveBeenCalled();
  });

  it.each(["não", "nao", "cancela", "talvez", "ok", "👍", "e as minhas metas?", "sim, mas muda a data", ""])("(a) a resposta %j cancela e avisa: nada é chamado", async (texto) => {
    const d = deps({ leitura: { ok: true, desempenho: doTime() } });
    const f = await abrir(LEMBRAR("Ana Souza"), d);
    const r = await conduzirDesempenho(f, ctx(texto), d);
    expect(r).toMatchObject({ fluxo: null, reply: TEXTO_DESEMPENHO_CANCELADO });
    expect(d.acao).not.toHaveBeenCalled();
    expect(TEXTO_DESEMPENHO_CANCELADO).toMatch(/nada foi alterado/i);
  });

  it("(b) o SIM chama o verbo UMA vez, com os args do resumo e a messageId do SIM como chave", async () => {
    const d = deps({ leitura: { ok: true, desempenho: doCheckin() }, acao: { status: 200, body: { ok: true, estado: "respondido", respostas: [{ nome: "Ligações", valor: 4 }, { nome: "Visitas", valor: 2 }] } } });
    const f = await abrir(RESPONDER([{ indicador: "ligações", valor: 4 }, { indicador: "Visitas", valor: "2" }]), d);
    const r = await conduzirDesempenho(f, ctx("SIM", { messageId: "wamid.OUTRO" }), d);
    expect(d.acao).toHaveBeenCalledTimes(1);
    expect(d.acao).toHaveBeenCalledWith("desempenho.checkin.responder", { respostas: [{ chave: "kd-1", valor: 4 }, { chave: "kd-2", valor: 2 }] }, "wamid.OUTRO");
    expect(r).toMatchObject({ fluxo: null });
    expect((r as { reply: string }).reply).toBe("Check-in registrado: Ligações 4, Visitas 2. Para corrigir, é só me mandar os números certos de novo.");
  });

  it("(b) cada SIM novo (outro fluxo) usa a messageId dele: nunca a do pedido nem a de um SIM anterior", async () => {
    const d = deps({ leitura: { ok: true, desempenho: doTime() } });
    const f1 = await abrir(LEMBRAR("Ana Souza"), d, ctx("lembra a Ana", { messageId: "wamid.PEDIDO" }));
    await conduzirDesempenho(f1, ctx("sim", { messageId: "wamid.SIM-A" }), d);
    const f2 = await abrir(LEMBRAR("Ana Souza"), d, ctx("lembra a Ana de novo", { messageId: "wamid.PEDIDO2" }));
    await conduzirDesempenho(f2, ctx("sim", { messageId: "wamid.SIM-B" }), d);
    expect(d.acao.mock.calls.map((c) => c[2])).toEqual(["wamid.SIM-A", "wamid.SIM-B"]);
  });

  it("(c) resposta incerta (null): o fluxo guarda a chave e a reentrega do MESMO SIM repete a MESMA chave, nunca uma nova", async () => {
    const d = deps({ leitura: { ok: true, desempenho: doTime() }, acao: null as never });
    const f = await abrir(LEMBRAR("Ana Souza"), d);
    const r1 = await conduzirDesempenho(f, ctx("sim", { messageId: "wamid.SIM1" }), d);
    expect(r1).toMatchObject({ reply: TEXTO_DESEMPENHO_INCERTO });
    const guardado = (r1 as { fluxo: FluxoDesempenho }).fluxo;
    expect(guardado.chave).toEqual({ verbo: "desempenho.checkin.lembrar", valor: "wamid.SIM1" });
    // outro SIM (messageId diferente), com o fluxo guardado: a chave original é reusada
    await conduzirDesempenho(guardado, ctx("sim", { messageId: "wamid.SIM2" }), d);
    expect(d.acao.mock.calls.map((c) => c[2])).toEqual(["wamid.SIM1", "wamid.SIM1"]);
  });

  it("(c) 5xx e 409 em_andamento também mantêm a chave; depois do sucesso o fluxo acaba e nada mais é chamado", async () => {
    for (const resp of [{ status: 502, body: {} }, { status: 409, body: { error: "em_andamento" } }]) {
      const d = deps({ leitura: { ok: true, desempenho: doTime() }, acao: resp });
      const f = await abrir(LEMBRAR("Ana Souza"), d);
      const r = await conduzirDesempenho(f, ctx("sim", { messageId: "wamid.S" }), d);
      expect((r as { fluxo: FluxoDesempenho }).fluxo.chave?.valor).toBe("wamid.S");
    }
    const ok = deps({ leitura: { ok: true, desempenho: doTime() }, acao: { status: 200, body: { ok: true, canais: ["sistema"] } } });
    const f = await abrir(LEMBRAR("Ana Souza"), ok);
    const r = await conduzirDesempenho(f, ctx("sim"), ok);
    expect((r as { fluxo: unknown }).fluxo).toBeNull();
    expect(ok.acao).toHaveBeenCalledTimes(1);
  });

  it("com escrita incerta pendente, 'não' NÃO destrava: pede o SIM para conferir e mantém a chave", async () => {
    const d = deps({ leitura: { ok: true, desempenho: doTime() }, acao: null as never });
    const f = await abrir(LEMBRAR("Ana Souza"), d);
    const incerto = (await conduzirDesempenho(f, ctx("sim", { messageId: "wamid.S1" }), d)) as { fluxo: FluxoDesempenho };
    const r = await conduzirDesempenho(incerto.fluxo, ctx("não"), d);
    expect(r).toMatchObject({ reply: TEXTO_DESEMPENHO_CONFERIR });
    expect((r as { fluxo: FluxoDesempenho }).fluxo.chave?.valor).toBe("wamid.S1");
    expect(d.acao).toHaveBeenCalledTimes(1);
  });

  it("uma recusa (4xx) limpa o fluxo: a chave não é reaproveitada, o pedido seguinte nasce com outro SIM", async () => {
    const d = deps({ leitura: { ok: true, desempenho: doTime() }, acao: { status: 409, body: { error: "canais_desligados" } } });
    const f = await abrir(LEMBRAR("Ana Souza"), d);
    const r = (await conduzirDesempenho(f, ctx("sim"), d)) as { fluxo: unknown };
    expect(r.fluxo).toBeNull();
  });

  it("resumo rebaixado por interrupção: o SIM só reapresenta, nunca escreve; com chave, o fluxo não é rebaixado", async () => {
    const d = deps({ leitura: { ok: true, desempenho: doTime() } });
    const f = await abrir(LEMBRAR("Ana Souza"), d);
    const baixado = rebaixarFluxo(f) as FluxoDesempenho;
    expect(baixado.etapa).toBe("resumo");
    const r = (await conduzirDesempenho(baixado, ctx("sim"), d)) as { reply: string; fluxo: FluxoDesempenho };
    expect(d.acao).not.toHaveBeenCalled();
    expect(r.reply).toBe(f.resumo);
    expect(r.fluxo.etapa).toBe("confirmacao");
    const comChave: FluxoDesempenho = { ...f, chave: { verbo: f.verbo, valor: "wamid.X" } };
    expect(rebaixarDesempenho(comChave)).toBe(comChave);
  });
});

// ─── Resumos literais ─────────────────────────────────────────────────────

describe("resumo montado por código", () => {
  it("responder: 'Vou registrar: Ligações 4, Visitas 2. Confirma? Responda SIM'", async () => {
    const d = deps({ leitura: { ok: true, desempenho: doCheckin() } });
    const p = await iniciarDesempenho(RESPONDER([{ indicador: "Ligações", valor: 4 }, { indicador: "Visitas", valor: 2 }]), ctx("x"), d);
    expect(p.reply).toContain("Vou registrar: Ligações 4, Visitas 2. Confirma? Responda SIM");
    expect(d.desempenho.ler).toHaveBeenCalledWith({ secao: "checkin" });
    expect(p.reply).not.toMatch(/kd-\d|chave/);
  });

  it("responder com observação mostra a observação; sem observação não inventa", async () => {
    const d = deps({ leitura: { ok: true, desempenho: doCheckin() } });
    const com = await iniciarDesempenho(RESPONDER([{ indicador: "Ligações", valor: 4 }], "semana curta"), ctx("x"), d);
    expect(com.reply).toContain("Vou registrar: Ligações 4, com a observação «semana curta».");
    expect((com.fluxo as FluxoDesempenho).args).toEqual({ respostas: [{ chave: "kd-1", valor: 4 }], observacao: "semana curta" });
    const sem = await iniciarDesempenho(RESPONDER([{ indicador: "Ligações", valor: 4 }]), ctx("x"), d);
    expect((sem.fluxo as FluxoDesempenho).args).toEqual({ respostas: [{ chave: "kd-1", valor: 4 }] });
  });

  it("lembrar: 'Vou lembrar Ana Souza do check-in desta semana. Confirma?' e args = {corretorId} do ref da leitura", async () => {
    const d = deps({ leitura: { ok: true, desempenho: doTime() } });
    const p = await iniciarDesempenho(LEMBRAR("Ana Souza"), ctx("x"), d);
    expect(p.reply).toContain("Vou lembrar Ana Souza do check-in desta semana. Confirma?");
    expect((p.fluxo as FluxoDesempenho).args).toEqual({ corretorId: "user-2" });
    expect(d.desempenho.ler).toHaveBeenCalledWith({ secao: "time" });
    expect(p.reply).not.toMatch(/user-2/);
    expect(p.reply.toLowerCase()).not.toContain("cobran");
  });

  it("agendar: 'Vou agendar o 1:1 com Ana Souza para 30/12 às 10h. Confirma?' e args {corretorId, dia, hora}", async () => {
    const d = deps({ leitura: { ok: true, desempenho: doTime() } });
    const p = await iniciarDesempenho(AGENDAR("Ana Souza", "2026-12-30", "10:00"), ctx("x"), d);
    expect(p.reply).toContain("Vou agendar o 1:1 com Ana Souza para 30/12 às 10h. Confirma?");
    expect((p.fluxo as FluxoDesempenho).args).toEqual({ corretorId: "user-2", dia: "2026-12-30", hora: "10:00" });
  });

  it("agendar: hora com minutos ('14h30'), sem hora (só a data) e ano diferente do corrente", async () => {
    const d = deps({ leitura: { ok: true, desempenho: doTime() } });
    expect((await iniciarDesempenho(AGENDAR("Ana Souza", "2026-12-30", "14:30"), ctx("x"), d)).reply).toContain("para 30/12 às 14h30. Confirma?");
    const semHora = await iniciarDesempenho(AGENDAR("Ana Souza", "2026-12-30"), ctx("x"), d);
    expect(semHora.reply).toContain("para 30/12. Confirma?");
    expect((semHora.fluxo as FluxoDesempenho).args).toEqual({ corretorId: "user-2", dia: "2026-12-30" });
    expect((await iniciarDesempenho(AGENDAR("Ana Souza", "2027-01-05", "09:00"), ctx("x"), d)).reply).toContain("para 05/01/2027 às 9h.");
  });

  it("concluir: 'Vou marcar como feito: «texto». Confirma?' e args = {ref}", async () => {
    const d = deps();
    const p = await iniciarDesempenho(CONCLUIR("ligar para 5 leads"), ctx("x"), d);
    expect(p.reply).toContain("Vou marcar como feito: «Ligar para 5 leads até sexta». Confirma?");
    expect((p.fluxo as FluxoDesempenho).args).toEqual({ ref: "act-1" });
    expect(d.desempenho.ler).toHaveBeenCalledWith({ secao: "combinados" });
  });

  it("todo resumo diz que só o SIM confirma e que outra resposta cancela", async () => {
    const d = deps({ leitura: { ok: true, desempenho: doTime() } });
    const p = await iniciarDesempenho(LEMBRAR("Ana Souza"), ctx("x"), d);
    expect(p.reply).toMatch(/Responda SIM; qualquer outra resposta cancela\./);
  });

  it("texto de terceiro (nome, combinado) não forja formatação nem quebra de linha", async () => {
    const d = deps({ leitura: { ok: true, desempenho: doTime([{ ref: "user-9", nome: "*Zé*\n_Silva_", checkinAberto: true, podeLembrar: true }]) } });
    const p = await iniciarDesempenho(LEMBRAR("ze silva"), ctx("x"), d);
    expect(p.reply).toContain("Vou lembrar Zé Silva do check-in");
    const c = deps({ leitura: { ok: true, desempenho: lido((i) => { i.combinados = [{ ref: "act-7", texto: "*Ligar*\npara\n~todos~", prazo: "2026-12-30", estado: "aberto", podeConcluir: true }]; }) } });
    const q = await iniciarDesempenho(CONCLUIR(), ctx("x"), c);
    expect(q.reply).toContain("«Ligar para todos»");
  });
});

// ─── (d) indicador sem correspondência ────────────────────────────────────

describe("(d) número sem indicador que case: pergunta de volta, sem resumo", () => {
  it("indicador que não existe no check-in lista os indicadores abertos e não abre fluxo", async () => {
    const d = deps({ leitura: { ok: true, desempenho: doCheckin() } });
    const r = await iniciarDesempenho(RESPONDER([{ indicador: "reuniões", valor: 3 }]), ctx("x"), d);
    expect(r.fluxo).toBeNull();
    expect(r.reply).toContain("Os indicadores do seu check-in são: Ligações, Visitas.");
    expect(r.reply).toContain("?");
    expect(r.reply).not.toContain("Confirma");
    expect(d.acao).not.toHaveBeenCalled();
  });

  it("sem indicador nenhum (só o número) também pergunta quais", async () => {
    const d = deps({ leitura: { ok: true, desempenho: doCheckin() } });
    const r = await iniciarDesempenho(RESPONDER([{ valor: 4 }]), ctx("x"), d);
    expect(r.fluxo).toBeNull();
    expect(r.reply).toContain("Ligações, Visitas");
    const vazio = await iniciarDesempenho(RESPONDER([]), ctx("x"), d);
    expect(vazio.fluxo).toBeNull();
    expect(vazio.reply).toContain("?");
  });

  it.each([-1, 10000, 3.5, "abc", null, undefined])("valor fora de 0–9999 inteiro (%j): pergunta, sem resumo", async (valor) => {
    const d = deps({ leitura: { ok: true, desempenho: doCheckin() } });
    const r = await iniciarDesempenho(RESPONDER([{ indicador: "Ligações", valor }]), ctx("x"), d);
    expect(r.fluxo).toBeNull();
    expect(r.reply).toMatch(/inteiro de 0 a 9999/);
    expect(d.acao).not.toHaveBeenCalled();
  });

  it("o mesmo indicador duas vezes e mais de cinco indicadores: pergunta, sem resumo", async () => {
    const d = deps({ leitura: { ok: true, desempenho: doCheckin() } });
    expect((await iniciarDesempenho(RESPONDER([{ indicador: "Ligações", valor: 1 }, { indicador: "ligacoes", valor: 2 }]), ctx("x"), d)).fluxo).toBeNull();
    const seis = Array.from({ length: 6 }, (_, n) => ({ indicador: "Ligações", valor: n }));
    expect((await iniciarDesempenho(RESPONDER(seis), ctx("x"), d)).fluxo).toBeNull();
  });

  it("observação com mais de 500 caracteres pede para encurtar, sem resumo", async () => {
    const d = deps({ leitura: { ok: true, desempenho: doCheckin() } });
    const r = await iniciarDesempenho(RESPONDER([{ indicador: "Ligações", valor: 1 }], "x".repeat(501)), ctx("x"), d);
    expect(r.fluxo).toBeNull();
    expect(r.reply).toMatch(/500 caracteres/);
  });

  it("sem acento e em outra caixa casa ('LIGACOES'); nome parcial único também casa; ambíguo pergunta qual", async () => {
    const d = deps({ leitura: { ok: true, desempenho: doCheckin() } });
    expect((await iniciarDesempenho(RESPONDER([{ indicador: "LIGACOES", valor: 4 }]), ctx("x"), d)).fluxo).not.toBeNull();
    const dois = deps({ leitura: { ok: true, desempenho: lido((i) => { i.checkin = { ...(i.checkin as object), perguntas: [
      { chave: "kd-1", nome: "Visitas feitas", pergunta: "?", valor: null }, { chave: "kd-2", nome: "Visitas agendadas", pergunta: "?", valor: null }] }; }) } });
    const r = await iniciarDesempenho(RESPONDER([{ indicador: "visitas", valor: 2 }]), ctx("x"), dois);
    expect(r.fluxo).toBeNull();
    expect(r.reply).toMatch(/Visitas feitas ou Visitas agendadas\. Qual deles\?/);
  });

  it.each([
    ["sem check-in na resposta", () => lido((i) => { delete i.checkin; })],
    ["estado sem_checkin", () => lido((i) => { i.checkin = { ...(i.checkin as object), estado: "sem_checkin", aberto: false, perguntas: [] }; })],
  ])("%s: diz que não há check-in e não abre fluxo", async (_n, desempenho) => {
    const d = deps({ leitura: { ok: true, desempenho: desempenho() } });
    const r = await iniciarDesempenho(RESPONDER([{ indicador: "Ligações", valor: 4 }]), ctx("x"), d);
    expect(r.fluxo).toBeNull();
    expect(r.reply).toMatch(/não tem check-in nesta semana/);
  });

  it("janela fechada (aberto: false) e check-in dispensado: frase própria, sem fluxo", async () => {
    const fechado = deps({ leitura: { ok: true, desempenho: doCheckin({ aberto: false, estado: "sem_resposta" }) } });
    const r = await iniciarDesempenho(RESPONDER([{ indicador: "Ligações", valor: 4 }]), ctx("x"), fechado);
    expect(r.fluxo).toBeNull();
    expect(r.reply).toMatch(/janela do check-in desta semana já fechou/);
    const dispensado = deps({ leitura: { ok: true, desempenho: doCheckin({ estado: "dispensado" }) } });
    expect((await iniciarDesempenho(RESPONDER([{ indicador: "Ligações", valor: 4 }]), ctx("x"), dispensado)).reply).toMatch(/dispensado/);
  });

  it("corrigir um check-in já respondido (ainda aberto) é permitido", async () => {
    const d = deps({ leitura: { ok: true, desempenho: doCheckin({ estado: "respondido" }) } });
    expect((await iniciarDesempenho(RESPONDER([{ indicador: "Ligações", valor: 5 }]), ctx("x"), d)).fluxo).not.toBeNull();
  });
});

// ─── (e) mesmo primeiro nome ──────────────────────────────────────────────

describe("(e) dois liderados com o mesmo primeiro nome: pergunta qual, nunca escolhe", () => {
  it.each([
    ["lembrar", LEMBRAR("Ana")],
    ["agendar", AGENDAR("ana", "2026-12-30")],
  ])("%s: 'Ana' casa Ana Souza e Ana Lima", async (_n, pedido) => {
    const d = deps({ leitura: { ok: true, desempenho: doTime() } });
    const r = await iniciarDesempenho(pedido, ctx("x"), d);
    expect(r.fluxo).toBeNull();
    expect(r.reply).toBe("Qual delas: Ana Souza ou Ana Lima? Responda com o nome completo.");
    expect(r.reply).toContain("?");
    expect(r.reply).not.toContain("Confirma");
    expect(d.acao).not.toHaveBeenCalled();
  });

  it("o nome completo resolve; o primeiro nome único também", async () => {
    const d = deps({ leitura: { ok: true, desempenho: doTime() } });
    expect(((await iniciarDesempenho(LEMBRAR("Ana Lima"), ctx("x"), d)).fluxo as FluxoDesempenho).args).toEqual({ corretorId: "user-3" });
    expect(((await iniciarDesempenho(AGENDAR("bruno", "2026-12-30"), ctx("x"), d)).fluxo as FluxoDesempenho).args).toMatchObject({ corretorId: "user-4" });
  });

  it("'Ana' não casa com 'Mariana' (prefixo de palavra, não pedaço de nome)", async () => {
    const d = deps({ leitura: { ok: true, desempenho: doTime([{ ref: "u-1", nome: "Mariana Costa", checkinAberto: true, podeLembrar: true }]) } });
    const r = await iniciarDesempenho(LEMBRAR("Ana"), ctx("x"), d);
    expect(r.fluxo).toBeNull();
    expect(r.reply).toMatch(/Não encontrei "Ana" entre as pessoas que você acompanha/);
  });

  it("duas pessoas com o MESMO nome completo: não escolhe e manda para a tela", async () => {
    const d = deps({ leitura: { ok: true, desempenho: doTime([{ ref: "u-1", nome: "Ana Souza", checkinAberto: true, podeLembrar: true }, { ref: "u-2", nome: "Ana Souza", checkinAberto: true, podeLembrar: true }]) } });
    const r = await iniciarDesempenho(LEMBRAR("Ana Souza"), ctx("x"), d);
    expect(r.fluxo).toBeNull();
    expect(r.reply).toMatch(/tela do sistema/);
  });

  it("nome que não está no time: diz que não achou entre as pessoas que acompanha, sem resumo", async () => {
    const d = deps({ leitura: { ok: true, desempenho: doTime() } });
    const r = await iniciarDesempenho(LEMBRAR("Carla"), ctx("x"), d);
    expect(r.fluxo).toBeNull();
    expect(r.reply).toBe('Não encontrei "Carla" entre as pessoas que você acompanha. Nada foi alterado. Confira o nome e diga de novo.');
  });

  it("sem nome nenhum, pergunta de quem; o corretorId nunca vem de texto livre (ref desconhecido do modelo é ignorado)", async () => {
    const d = deps({ leitura: { ok: true, desempenho: doTime() } });
    expect((await iniciarDesempenho(LEMBRAR(""), ctx("x"), d)).fluxo).toBeNull();
    const p = pedidoDeEscritaDeDesempenho("lembrar_checkin", { pessoa: "Ana Souza", corretorId: "u-forjado" });
    expect(p).toEqual({ verbo: "desempenho.checkin.lembrar", pessoa: "Ana Souza" });
    const r = await iniciarDesempenho(p!, ctx("x"), d);
    expect((r.fluxo as FluxoDesempenho).args).toEqual({ corretorId: "user-2" });
  });

  it("lembrar com podeLembrar=false: diz que não há check-in pendente e não abre fluxo", async () => {
    const d = deps({ leitura: { ok: true, desempenho: doTime() } });
    const r = await iniciarDesempenho(LEMBRAR("Bruno Dias"), ctx("x"), d);
    expect(r.fluxo).toBeNull();
    expect(r.reply).toBe("Bruno Dias não tem check-in pendente para lembrar agora. Nada foi enviado.");
  });
});

// ─── (f) corretor sem time ────────────────────────────────────────────────

describe("(f) quem não lidera (leitura sem time) não lembra nem agenda", () => {
  it.each([
    ["lembrar", LEMBRAR("Ana Souza"), /não acompanha ninguém/],
    ["agendar", AGENDAR("Ana Souza", "2026-12-30"), /não acompanha ninguém/],
  ])("%s: recusa sem resumo e sem escrita", async (_n, pedido, esperado) => {
    const d = deps({ leitura: { ok: true, desempenho: lido((i) => { delete i.time; }) } });
    const r = await iniciarDesempenho(pedido, ctx("x"), d);
    expect(r.fluxo).toBeNull();
    expect(r.reply).toMatch(esperado);
    expect(r.reply).not.toContain("Confirma");
    expect(d.acao).not.toHaveBeenCalled();
  });

  it("leitura vazia (null) também recusa", async () => {
    const d = deps({ leitura: { ok: true, desempenho: null } });
    const r = await iniciarDesempenho(LEMBRAR("Ana"), ctx("x"), d);
    expect(r.fluxo).toBeNull();
    expect(r.reply).toMatch(/não acompanha ninguém/);
  });

  it("a leitura falhar (servidor fora, ou sem a dependência) não resume nem escreve", async () => {
    const d = deps({ leitura: { ok: false } });
    const r = await iniciarDesempenho(LEMBRAR("Ana"), ctx("x"), d);
    expect(r.fluxo).toBeNull();
    expect(r.reply).toMatch(/Não consegui consultar o seu Desempenho/);
    const sem = { acao: vi.fn() } as unknown as DepsDoFluxo;
    const r2 = await iniciarDesempenho(CONCLUIR(), ctx("x"), sem);
    expect(r2.fluxo).toBeNull();
    expect(sem.acao).not.toHaveBeenCalled();
  });
});

// ─── agendar: passado ─────────────────────────────────────────────────────

describe("agendar no passado é recusado ANTES do resumo, com pergunta de volta", () => {
  it("dia de ontem", async () => {
    const d = deps({ leitura: { ok: true, desempenho: doTime() } });
    const r = await iniciarDesempenho(AGENDAR("Ana Souza", "2026-12-26", "10:00"), ctx("x"), d);
    expect(r.fluxo).toBeNull();
    expect(r.reply).toMatch(/já passou \(26\/12 às 10h\)\. Para qual dia e hora você quer agendar o 1:1\?/);
    expect(d.desempenho.ler).not.toHaveBeenCalled();
    expect(d.acao).not.toHaveBeenCalled();
  });

  it("hoje, mas hora que já passou (agora são 12h em Brasília)", async () => {
    const d = deps({ leitura: { ok: true, desempenho: doTime() } });
    const r = await iniciarDesempenho(AGENDAR("Ana Souza", "2026-12-27", "09:00"), ctx("x"), d);
    expect(r.fluxo).toBeNull();
    expect(r.reply).toMatch(/Essa data e hora já passou/);
  });

  it("hoje mais tarde, hoje sem hora e amanhã são aceitos", async () => {
    const d = deps({ leitura: { ok: true, desempenho: doTime() } });
    expect((await iniciarDesempenho(AGENDAR("Ana Souza", "2026-12-27", "15:00"), ctx("x"), d)).fluxo).not.toBeNull();
    expect((await iniciarDesempenho(AGENDAR("Ana Souza", "2026-12-27"), ctx("x"), d)).fluxo).not.toBeNull();
    expect((await iniciarDesempenho(AGENDAR("Ana Souza", "2026-12-28", "08:00"), ctx("x"), d)).fluxo).not.toBeNull();
  });

  it("o fuso é o de Brasília: 01:00Z de 28/12 ainda é 27/12 às 22h em SP", async () => {
    const d = deps({ leitura: { ok: true, desempenho: doTime() } });
    const noite = ctx("x", { agora: Date.UTC(2026, 11, 28, 1, 0, 0) });
    expect((await iniciarDesempenho(AGENDAR("Ana Souza", "2026-12-27", "23:00"), noite, d)).fluxo).not.toBeNull();
    expect((await iniciarDesempenho(AGENDAR("Ana Souza", "2026-12-27", "21:00"), noite, d)).fluxo).toBeNull();
  });

  it.each([
    ["sem dia", AGENDAR("Ana Souza", undefined), /Para qual dia/],
    ["data inexistente", AGENDAR("Ana Souza", "2026-02-31"), /Não entendi essa data/],
    ["formato errado", AGENDAR("Ana Souza", "30/12"), /Não entendi essa data/],
    ["hora inválida", AGENDAR("Ana Souza", "2026-12-30", "25:00"), /Não entendi a hora/],
  ])("%s: pergunta, sem leitura nem resumo", async (_n, pedido, esperado) => {
    const d = deps({ leitura: { ok: true, desempenho: doTime() } });
    const r = await iniciarDesempenho(pedido, ctx("x"), d);
    expect(r.fluxo).toBeNull();
    expect(r.reply).toMatch(esperado);
    expect(d.desempenho.ler).not.toHaveBeenCalled();
  });
});

// ─── concluir ─────────────────────────────────────────────────────────────

describe("concluir combinado", () => {
  const dois = () => lido((i) => { i.combinados = [
    { ref: "act-1", texto: "Ligar para 5 leads até sexta", prazo: "2026-12-30", estado: "aberto", podeConcluir: true },
    { ref: "act-2", texto: "Ligar para o jurídico", prazo: "2026-12-30", estado: "atrasado", podeConcluir: true },
    { ref: "act-3", texto: "Enviar o relatório", prazo: "2026-12-20", estado: "feito", podeConcluir: false },
    { ref: "act-4", texto: "Revisar a carteira", prazo: "2026-12-31", estado: "aberto", podeConcluir: false },
  ]; });

  it("só entram os que podeConcluir e não estão feitos; ambíguo pergunta qual", async () => {
    const d = deps({ leitura: { ok: true, desempenho: dois() } });
    const r = await iniciarDesempenho(CONCLUIR("ligar"), ctx("x"), d);
    expect(r.fluxo).toBeNull();
    expect(r.reply).toMatch(/Qual combinado você fez: «Ligar para 5 leads até sexta»; «Ligar para o jurídico»\?/);
    expect(r.reply).not.toContain("relatório");
    expect(r.reply).not.toContain("carteira");
  });

  it("texto que resolve um só abre o resumo com o ref dele", async () => {
    const d = deps({ leitura: { ok: true, desempenho: dois() } });
    const r = await iniciarDesempenho(CONCLUIR("jurídico"), ctx("x"), d);
    expect((r.fluxo as FluxoDesempenho).args).toEqual({ ref: "act-2" });
  });

  it("sem texto e com UM só em aberto: o resumo mostra qual; com vários, pergunta", async () => {
    const um = deps();
    expect(((await iniciarDesempenho(CONCLUIR(), ctx("x"), um)).fluxo as FluxoDesempenho).args).toEqual({ ref: "act-1" });
    const varios = deps({ leitura: { ok: true, desempenho: dois() } });
    expect((await iniciarDesempenho(CONCLUIR(), ctx("x"), varios)).fluxo).toBeNull();
  });

  it("um combinado que a pessoa não pode concluir, ou já feito, não é achado: lista os abertos", async () => {
    const d = deps({ leitura: { ok: true, desempenho: dois() } });
    const r = await iniciarDesempenho(CONCLUIR("carteira"), ctx("x"), d);
    expect(r.fluxo).toBeNull();
    expect(r.reply).toMatch(/Não achei esse combinado entre os seus em aberto/);
  });

  it("sem combinados em aberto: diz que não há e não abre fluxo", async () => {
    const d = deps({ leitura: { ok: true, desempenho: lido((i) => { delete i.combinados; }) } });
    const r = await iniciarDesempenho(CONCLUIR("x"), ctx("x"), d);
    expect(r.fluxo).toBeNull();
    expect(r.reply).toMatch(/Não há combinado seu em aberto/);
  });
});

// ─── (g) cada código de erro vira a sua frase ─────────────────────────────

describe("(g) erros do servidor viram frase, sem código nem id", () => {
  type Caso = [VerboDeDesempenho, number, Record<string, unknown>, RegExp];
  const CASOS: Caso[] = [
    ["desempenho.checkin.responder", 409, { error: "checkin_fechado" }, /A janela desta semana já fechou/],
    ["desempenho.um_a_um.agendar", 409, { error: "conflito" }, /Já existe um 1:1 agendado com essa pessoa/],
    ["desempenho.checkin.lembrar", 403, { error: "Forbidden", reason: "fora_do_escopo" }, /Você não acompanha essa pessoa/],
    ["desempenho.um_a_um.agendar", 403, { error: "Forbidden", reason: "fora_do_escopo" }, /Você não acompanha essa pessoa/],
    ["desempenho.combinado.concluir", 403, { error: "Forbidden", reason: "fora_do_escopo" }, /não permite marcar esse combinado/],
    ["desempenho.checkin.responder", 403, { error: "Forbidden", reason: "verbo_requer_sujeito_usuario" }, /acesso ao sistema com login/],
    ["desempenho.checkin.responder", 403, { error: "Forbidden", reason: "politica_nao_concede" }, /não está liberado para você/],
    ["desempenho.checkin.responder", 403, { error: "capability_disabled" }, /não está liberado para você/],
    ["desempenho.checkin.responder", 403, { error: "Forbidden", reason: "modulo_desligado" }, /Desempenho não está ativo/],
    ["desempenho.checkin.responder", 403, { error: "Forbidden", reason: "nao_responde_checkin" }, /perfil não responde check-in/],
    ["desempenho.checkin.responder", 404, { error: "sem_checkin" }, /não tem check-in nesta semana/],
    ["desempenho.checkin.lembrar", 404, { error: "sem_checkin" }, /não tem check-in pendente para lembrar/],
    ["desempenho.um_a_um.agendar", 404, { error: "nao_encontrado" }, /Não encontrei essa pessoa/],
    ["desempenho.combinado.concluir", 404, { error: "nao_encontrado" }, /combinado não está mais disponível/],
    ["desempenho.checkin.lembrar", 409, { error: "canais_desligados" }, /canais de aviso dessa pessoa estão desligados/],
    ["desempenho.checkin.lembrar", 502, { error: "falha_na_entrega" }, /Não consegui entregar o lembrete agora\. Tente de novo mais tarde\./],
    ["desempenho.combinado.concluir", 409, { error: "cancelado" }, /combinado foi cancelado/],
    ["desempenho.combinado.concluir", 409, { error: "ja_concluido" }, /já estava marcado como feito/],
    ["desempenho.um_a_um.agendar", 400, { error: "data_invalida" }, /não aceitou essa data/],
    ["desempenho.checkin.responder", 400, { error: "pergunta_invalida", reason: "chave_fora_do_checkin", indicadores: [{ chave: "kd-1", nome: "Ligações" }, { chave: "kd-2", nome: "Visitas" }] }, /Os indicadores são: Ligações, Visitas/],
    ["desempenho.checkin.responder", 400, { error: "pergunta_invalida", reason: "pergunta_repetida" }, /perguntas do seu check-in mudaram/],
    ["desempenho.checkin.responder", 400, { error: "pergunta_invalida" }, /perguntas do seu check-in mudaram/],
  ];

  it.each(CASOS)("%s %i %j", (verbo, status, body, esperado) => {
    const t = textoDoErroDeDesempenho(verbo, status, body);
    expect(t).toMatch(esperado);
  });

  it.each([
    [400, { error: "Bad Request", reason: "sem_idempotency_key" }],
    [400, { error: "invalid_args", reason: "sem_respostas" }],
    [400, { error: "invalid_args", reason: "recusado" }],
    [403, { error: "Forbidden" }],
    [404, { error: "x" }],
    [409, { error: "idempotency_key_em_uso" }],
    [409, { error: "outro" }],
    [422, { error: "qualquer" }],
    [429, {}],
  ])("%i %j: frase genérica de falha, sem expor o código", (status, body) => {
    for (const verbo of VERBOS_DE_DESEMPENHO) {
      const t = textoDoErroDeDesempenho(verbo, status, body);
      expect(t).toBe(TEXTO_DESEMPENHO_FALHA);
      expect(t).not.toMatch(/idempotency|invalid_args|Bad Request|recusado|sem_respostas|Forbidden/);
    }
  });

  it("nenhuma frase de erro fala em cobrança nem expõe código/id interno", () => {
    for (const [verbo, status, body] of CASOS) {
      const t = textoDoErroDeDesempenho(verbo, status, body);
      expect(t.toLowerCase()).not.toContain("cobran");
      expect(t).not.toMatch(/checkin_fechado|fora_do_escopo|sem_checkin|nao_encontrado|canais_desligados|pergunta_invalida|falha_na_entrega|kd-\d/);
    }
  });

  it("pelo fluxo: um 409 checkin_fechado diz 'janela fechou', limpa o fluxo e NÃO tenta de novo", async () => {
    const d = deps({ leitura: { ok: true, desempenho: doCheckin() }, acao: { status: 409, body: { error: "checkin_fechado" } } });
    const f = await abrir(RESPONDER([{ indicador: "Ligações", valor: 4 }]), d);
    const r = (await conduzirDesempenho(f, ctx("sim"), d)) as { reply: string; fluxo: unknown };
    expect(r.reply).toMatch(/A janela desta semana já fechou/);
    expect(r.fluxo).toBeNull();
    expect(d.acao).toHaveBeenCalledTimes(1);
  });

  it("pelo fluxo: corretor que escreveu indicador que não foi pedido (400 pergunta_invalida) recebe a lista do check-in aberto", async () => {
    const body = { error: "pergunta_invalida", reason: "chave_fora_do_checkin", indicadores: [{ chave: "kd-1", nome: "Ligações" }, { chave: "kd-2", nome: "Visitas" }] };
    const d = deps({ leitura: { ok: true, desempenho: doCheckin() }, acao: { status: 400, body } });
    const f = await abrir(RESPONDER([{ indicador: "Ligações", valor: 4 }]), d);
    const r = (await conduzirDesempenho(f, ctx("sim"), d)) as { reply: string; fluxo: unknown };
    expect(r.reply).toContain("Os indicadores são: Ligações, Visitas");
    expect(r.fluxo).toBeNull();
  });

  it("pelo fluxo: valor fora de 0–9999 que chegasse ao servidor (invalid_args) vira falha genérica, sem o código", async () => {
    const d = deps({ leitura: { ok: true, desempenho: doCheckin() }, acao: { status: 400, body: { error: "invalid_args", issues: [{ path: ["respostas", 0, "valor"] }] } } });
    const f = await abrir(RESPONDER([{ indicador: "Ligações", valor: 4 }]), d);
    const r = (await conduzirDesempenho(f, ctx("sim"), d)) as { reply: string };
    expect(r.reply).toBe(TEXTO_DESEMPENHO_FALHA);
  });
});

// ─── sucesso ──────────────────────────────────────────────────────────────

describe("frase de sucesso", () => {
  it("lembrar: os canais vêm do servidor (sistema, e-mail, WhatsApp)", async () => {
    const d = deps({ leitura: { ok: true, desempenho: doTime() }, acao: { status: 200, body: { ok: true, corretorNome: "Ana Souza", canais: ["sistema", "email", "whatsapp"] } } });
    const f = await abrir(LEMBRAR("Ana Souza"), d);
    const r = (await conduzirDesempenho(f, ctx("sim"), d)) as { reply: string };
    expect(r.reply).toBe("Lembrete do check-in enviado para Ana Souza (pelo sistema e por e-mail e por WhatsApp).");
    expect(r.reply.toLowerCase()).not.toContain("cobran");
  });

  it("lembrar repetido: não afirma por qual canal chegou", async () => {
    const d = deps({ leitura: { ok: true, desempenho: doTime() }, acao: { status: 200, body: { ok: true, canais: ["email"], repetido: true } } });
    const f = await abrir(LEMBRAR("Ana Souza"), d);
    const r = (await conduzirDesempenho(f, ctx("sim"), d)) as { reply: string };
    expect(r.reply).toBe("O lembrete do check-in para Ana Souza já tinha sido enviado.");
  });

  it("agendar e concluir: dizem o que foi feito e que desfazer é na tela (não há Desfazer pelo WhatsApp)", async () => {
    const a = deps({ leitura: { ok: true, desempenho: doTime() } });
    const fa = await abrir(AGENDAR("Ana Souza", "2026-12-30", "10:00"), a);
    expect(((await conduzirDesempenho(fa, ctx("sim"), a)) as { reply: string }).reply).toBe("1:1 com Ana Souza agendado para 30/12 às 10h. Para desfazer ou mudar, use a tela do sistema.");
    const c = deps();
    const fc = await abrir(CONCLUIR("ligar"), c);
    expect(((await conduzirDesempenho(fc, ctx("sim"), c)) as { reply: string }).reply).toBe("Combinado marcado como feito: «Ligar para 5 leads até sexta». Para desfazer, use a tela do sistema.");
  });

  it("responder: sem o estado do servidor, mostra o que foi pedido; com ele, o estado completo", async () => {
    const d = deps({ leitura: { ok: true, desempenho: doCheckin() }, acao: { status: 200, body: { ok: true } } });
    const f = await abrir(RESPONDER([{ indicador: "Ligações", valor: 4 }]), d);
    expect(((await conduzirDesempenho(f, ctx("sim"), d)) as { reply: string }).reply).toMatch(/^Check-in registrado: Ligações 4\./);
  });
});

// ─── pedidoDeEscritaDeDesempenho ──────────────────────────────────────────

describe("pedidoDeEscritaDeDesempenho", () => {
  it("só as quatro tools; nome desconhecido (inclusive herdado de Object) não vira pedido", () => {
    expect(pedidoDeEscritaDeDesempenho("responder_checkin", { respostas: [] })?.verbo).toBe("desempenho.checkin.responder");
    expect(pedidoDeEscritaDeDesempenho("concluir_combinado", {})?.verbo).toBe("desempenho.combinado.concluir");
    expect(pedidoDeEscritaDeDesempenho("criar_atividade", {})).toBeNull();
    expect(pedidoDeEscritaDeDesempenho("constructor", {})).toBeNull();
    expect(pedidoDeEscritaDeDesempenho("toString", {})).toBeNull();
  });
});

// ─── Rodada 1 da revisão ──────────────────────────────────────────────────

const FECHA_EM = Date.parse("2026-12-28T15:00:00.000Z"); // o `fechaEm` da fixture do check-in

describe("R1-1: falha_na_entrega do lembrar é desfecho FINAL (o servidor libera a reserva)", () => {
  const FALHA = { status: 502, body: { error: "falha_na_entrega" } };

  it("o SIM que recebe falha_na_entrega limpa o fluxo, diz que não entregou e não expõe o código", async () => {
    const d = deps({ leitura: { ok: true, desempenho: doTime() }, acao: FALHA });
    const f = await abrir(LEMBRAR("Ana Souza"), d);
    const r = await conduzirDesempenho(f, ctx("sim", { messageId: "wamid.S1" }), d);
    expect(r).toMatchObject({ fluxo: null, reply: "Não consegui entregar o lembrete agora. Tente de novo mais tarde." });
    expect((r as { reply: string }).reply).not.toMatch(/falha_na_entrega|502/);
    expect(d.acao).toHaveBeenCalledTimes(1);
  });

  it("só falha_na_entrega do lembrar é final: 502 sem esse código, ou em outro verbo, segue incerto com a chave", async () => {
    const outro = deps({ leitura: { ok: true, desempenho: doTime() }, acao: { status: 502, body: { error: "outra" } } });
    const f = await abrir(LEMBRAR("Ana Souza"), outro);
    expect(((await conduzirDesempenho(f, ctx("sim"), outro)) as { fluxo: FluxoDesempenho }).fluxo.chave).toBeDefined();
    const agendar = deps({ leitura: { ok: true, desempenho: doTime() }, acao: FALHA });
    const g = await abrir(AGENDAR("Ana Souza", "2026-12-30"), agendar);
    expect(((await conduzirDesempenho(g, ctx("sim"), agendar)) as { fluxo: FluxoDesempenho }).fluxo.chave).toBeDefined();
  });
});

describe("R1-2: responder não grava na semana seguinte (fechaEm do check-in lido)", () => {
  const checkin = () => deps({ leitura: { ok: true, desempenho: doCheckin() }, acao: { status: 200, body: { ok: true } } });
  const PEDIDO = RESPONDER([{ indicador: "Ligações", valor: 4 }]);
  const FECHOU = /A janela desta semana já fechou/;

  it("o fluxo guarda o fechaEm do check-in lido, e só o responder o guarda", async () => {
    const f = await abrir(PEDIDO, checkin());
    expect(f.fechaEm).toBe(FECHA_EM);
    const l = await abrir(LEMBRAR("Ana Souza"), deps({ leitura: { ok: true, desempenho: doTime() } }));
    expect(l.fechaEm).toBeUndefined();
  });

  it("SIM antes do fechamento chama o verbo", async () => {
    const d = checkin();
    const f = await abrir(PEDIDO, d);
    await conduzirDesempenho(f, ctx("sim", { agora: FECHA_EM - 1 }), d);
    expect(d.acao).toHaveBeenCalledTimes(1);
  });

  it.each([0, 1, 3_600_000])("SIM no fechamento ou depois (+%i ms) NÃO chama o verbo, limpa o fluxo e diz que a janela fechou", async (depois) => {
    const d = checkin();
    const f = await abrir(PEDIDO, d);
    const r = await conduzirDesempenho(f, ctx("sim", { agora: FECHA_EM + depois }), d);
    expect(r).toMatchObject({ fluxo: null });
    expect((r as { reply: string }).reply).toMatch(FECHOU);
    expect(d.acao).not.toHaveBeenCalled();
  });

  it("retry após resposta incerta, já depois do fechamento, NÃO chama o verbo e limpa o fluxo", async () => {
    const d = deps({ leitura: { ok: true, desempenho: doCheckin() }, acao: null as never });
    const f = await abrir(PEDIDO, d);
    const incerto = await conduzirDesempenho(f, ctx("sim", { agora: FECHA_EM - 1000, messageId: "wamid.S1" }), d);
    expect(d.acao).toHaveBeenCalledTimes(1);
    const guardado = (incerto as { fluxo: FluxoDesempenho }).fluxo;
    expect(guardado.chave?.valor).toBe("wamid.S1");
    const r = await conduzirDesempenho(guardado, ctx("sim", { agora: FECHA_EM + 1000, messageId: "wamid.S2" }), d);
    expect(r).toMatchObject({ fluxo: null });
    expect((r as { reply: string }).reply).toMatch(FECHOU);
    expect(d.acao).toHaveBeenCalledTimes(1);
  });

  it("SIM depois do fechamento num resumo rebaixado também não reapresenta nem escreve", async () => {
    const d = checkin();
    const f = rebaixarDesempenho(await abrir(PEDIDO, d));
    const r = await conduzirDesempenho(f, ctx("sim", { agora: FECHA_EM + 1 }), d);
    expect(r).toMatchObject({ fluxo: null });
    expect(d.acao).not.toHaveBeenCalled();
  });

  it("sem fechaEm na leitura não há check-in aberto: nada de resumo", async () => {
    const d = deps({ leitura: { ok: true, desempenho: doCheckin({ fechaEm: null }) } });
    const r = await iniciarDesempenho(PEDIDO, ctx("x"), d);
    expect(r.fluxo).toBeNull();
    expect(r.reply).not.toContain("Confirma");
    expect(r.reply).toMatch(/check-in aberto|janela/);
    expect(d.acao).not.toHaveBeenCalled();
  });

  it("o fechaEm já passado na leitura também não gera resumo", async () => {
    const d = checkin();
    const r = await iniciarDesempenho(PEDIDO, ctx("x", { agora: FECHA_EM + 1 }), d);
    expect(r.fluxo).toBeNull();
    expect(r.reply).toMatch(/janela do check-in desta semana já fechou/);
  });
});

describe("R1-3: nome exato não vence sem perguntar quando há outros candidatos", () => {
  const COM_ANA = doTime([
    { ref: "u-1", nome: "Ana", checkinAberto: true, podeLembrar: true },
    { ref: "u-2", nome: "Ana Souza", checkinAberto: true, podeLembrar: true },
  ]);

  it.each([
    ["lembrar", LEMBRAR("Ana")],
    ["agendar", AGENDAR("Ana", "2026-12-30")],
  ])("%s: 'Ana' existe e 'Ana Souza' também: pergunta qual, listando as duas", async (_n, pedido) => {
    const d = deps({ leitura: { ok: true, desempenho: COM_ANA } });
    const r = await iniciarDesempenho(pedido, ctx("x"), d);
    expect(r.fluxo).toBeNull();
    expect(r.reply).toBe(
      'Qual delas: Ana ou Ana Souza? Responda com o nome completo. Se for a pessoa cadastrada só como "Ana", faça pela tela do sistema: por aqui não consigo distingui-la da outra. Nada foi alterado.'
    );
    expect(r.reply).not.toMatch(/imobpro|\bMax\b/i);
  });

  it("o nome completo digitado inteiro ('Ana Souza') escolhe essa pessoa, sem pergunta em laço", async () => {
    const d = deps({ leitura: { ok: true, desempenho: COM_ANA } });
    const r = await iniciarDesempenho(LEMBRAR("Ana Souza"), ctx("x"), d);
    expect((r.fluxo as FluxoDesempenho).args).toEqual({ corretorId: "u-2" });
  });

  it("nome único de uma palavra sem outro candidato continua escolhendo sem perguntar", async () => {
    const d = deps({ leitura: { ok: true, desempenho: doTime([{ ref: "u-1", nome: "Ana", checkinAberto: true, podeLembrar: true }, { ref: "u-5", nome: "Bruno Dias", checkinAberto: true, podeLembrar: true }]) } });
    expect(((await iniciarDesempenho(LEMBRAR("Ana"), ctx("x"), d)).fluxo as FluxoDesempenho).args).toEqual({ corretorId: "u-1" });
  });
});

describe("R1-4: o resumo mostra a observação INTEIRA que será gravada", () => {
  it("observação de 480 caracteres aparece inteira no resumo e é a mesma dos args", async () => {
    const obs = `${"semana boa ".repeat(45)}fim`.slice(0, 480); // acima dos 280 do `texto()` genérico e dos 120 de antes
    const d = deps({ leitura: { ok: true, desempenho: doCheckin() } });
    const r = await iniciarDesempenho(RESPONDER([{ indicador: "Ligações", valor: 4 }], obs), ctx("x"), d);
    expect(r.reply).toContain(`«${obs.trim()}»`);
    expect((r.fluxo as FluxoDesempenho).args.observacao).toBe(obs.trim());
  });

  it("o que o resumo mostra é o que grava: formatação forjada sai dos dois", async () => {
    const d = deps({ leitura: { ok: true, desempenho: doCheckin() } });
    const r = await iniciarDesempenho(RESPONDER([{ indicador: "Ligações", valor: 4 }], "*bom*\nmês"), ctx("x"), d);
    expect(r.reply).toContain("«bom mês»");
    expect((r.fluxo as FluxoDesempenho).args.observacao).toBe("bom mês");
  });
});

describe("R1-5: nome de indicador que normaliza para vazio nunca casa", () => {
  const comVazio = () => deps({ leitura: { ok: true, desempenho: doCheckin({ perguntas: [...PERGUNTAS, { chave: "kd-9", nome: "***", pergunta: "?", valor: null }] }) } });

  it("'reuniões' não casa com o indicador '***' (nome vazio depois de normalizado)", async () => {
    const r = await iniciarDesempenho(RESPONDER([{ indicador: "reuniões", valor: 3 }]), ctx("x"), comVazio());
    expect(r.fluxo).toBeNull();
    expect(r.reply).toMatch(/Não achei o indicador/);
  });

  it("e não atrapalha um nome verdadeiro: 'Visitas' continua achando só Visitas", async () => {
    const r = await iniciarDesempenho(RESPONDER([{ indicador: "Visitas", valor: 3 }]), ctx("x"), comVazio());
    expect((r.fluxo as FluxoDesempenho).args).toEqual({ respostas: [{ chave: "kd-2", valor: 3 }] });
  });
});

describe("R2-1: SIM depois do fechamento, com e sem tentativa anterior incerta", () => {
  const PEDIDO = RESPONDER([{ indicador: "Ligações", valor: 4 }]);
  const NEUTRA = "A janela desta semana já fechou e não consegui confirmar se a sua resposta anterior foi registrada. Confira no sistema.";

  it("sem tentativa anterior (nenhuma chave): afirma que nada foi registrado, não chama e limpa", async () => {
    const d = deps({ leitura: { ok: true, desempenho: doCheckin() } });
    const f = await abrir(PEDIDO, d);
    expect(f.chave).toBeUndefined();
    const r = await conduzirDesempenho(f, ctx("sim", { agora: FECHA_EM + 1 }), d);
    expect(r).toMatchObject({ fluxo: null });
    expect((r as { reply: string }).reply).toMatch(/A janela desta semana já fechou\. Nada foi registrado/);
    expect(d.acao).not.toHaveBeenCalled();
  });

  it("com tentativa anterior incerta (chave guardada): frase neutra, sem afirmar que gravou nem que não gravou, não reenvia e limpa", async () => {
    const d = deps({ leitura: { ok: true, desempenho: doCheckin() }, acao: null as never });
    const f = await abrir(PEDIDO, d);
    const incerto = await conduzirDesempenho(f, ctx("sim", { agora: FECHA_EM - 1000, messageId: "wamid.S1" }), d);
    const guardado = (incerto as { fluxo: FluxoDesempenho }).fluxo;
    expect(guardado.chave).toBeDefined();
    const r = await conduzirDesempenho(guardado, ctx("sim", { agora: FECHA_EM + 1000, messageId: "wamid.S2" }), d);
    expect(r).toMatchObject({ fluxo: null, reply: NEUTRA });
    expect((r as { reply: string }).reply).not.toMatch(/Nada foi registrado|foi registrada com sucesso/);
    expect(d.acao).toHaveBeenCalledTimes(1);
  });
});
