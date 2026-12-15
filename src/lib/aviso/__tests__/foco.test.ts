import { describe, it, expect, vi } from "vitest";
import { comFocoDoAviso, dadosDoFoco, textoCitaOutroNegocio, focoDoContratoPronto, FOCO_DO_AVISO_MS, type DadosDoFoco } from "../foco";
import { query } from "../../db";
import type { Aviso } from "../schema";
import { REFERENCIA_TTL_MS, type MapaDeReferencias } from "@/graph/referencias";

vi.mock("../../db", () => ({ query: vi.fn().mockResolvedValue([]) }));

const HORA = 60 * 60 * 1000;
const AGORA = Date.UTC(2026, 11, 15, 15, 0, 0);
const ORG = "org1";

function aviso(acoes: Aviso["acoes"], negocio: string | null = "Venda da Rua A"): Aviso {
  return {
    v: 1, evento: "contrato_pronto", nivel: "B", emoji: "📄", titulo: "Contrato pronto", negocio,
    frase: "O contrato está pronto.", itens: [], itensExtras: 0, link: null, acoes, forma: "botoes",
  };
}
const CONTRATO = aviso([{ id: "enviar_contrato", alvoId: "d1" }, { id: "enviar_pasta", alvoId: "d1" }, { id: "enviar_certidoes", alvoId: "d1" }]);

interface Linha { id: string; aviso: Aviso | null; title: string; enviadoHa: number }

/** Falso da consulta: o mesmo filtro do SQL (janela `desde`, aviso com `enviar_contrato`, mais novo primeiro). */
function falso(linhas: Linha[]): DadosDoFoco & { chamadas: { phone: string; orgId: string; desde: Date }[] } {
  const chamadas: { phone: string; orgId: string; desde: Date }[] = [];
  return {
    chamadas,
    async ultimo(phone, orgId, desde) {
      chamadas.push({ phone, orgId, desde });
      const ok = linhas
        .filter((l) => l.enviadoHa >= desde.getTime())
        .filter((l) => l.aviso?.acoes.some((a) => a.id === "enviar_contrato"))
        .sort((a, b) => b.enviadoHa - a.enviadoHa);
      const l = ok[0];
      return l ? { id: l.id, aviso: l.aviso, title: l.title } : null;
    },
  };
}
// `enviadoHa` guarda o instante (epoch) do envio: `AGORA - horas`.
const ha = (horas: number) => AGORA - horas * HORA;

describe("focoDoContratoPronto", () => {
  it("foco vale 1 h depois e após 3 turnos", async () => {
    // O foco não depende de turnos de conversa: só do aviso e da janela de 12 h.
    const dados = falso([{ id: "o1", aviso: CONTRATO, title: "Contrato pronto", enviadoHa: ha(1) }]);
    expect(await focoDoContratoPronto("+55 (11) 98765-4321", ORG, AGORA, dados)).toEqual({ negocioId: "d1", rotulo: "Venda da Rua A" });
    expect(await focoDoContratoPronto("+55 (11) 98765-4321", ORG, AGORA + 30_000, dados)).toEqual({ negocioId: "d1", rotulo: "Venda da Rua A" });
    expect(dados.chamadas[0].phone).toBe("5511987654321");
    expect(dados.chamadas[0].orgId).toBe(ORG);
    expect(dados.chamadas[0].desde.getTime()).toBe(AGORA - FOCO_DO_AVISO_MS);
  });

  it("não corta o rótulo em 80 antes do tokenizar: CPF perto do corte chega inteiro (o prompt corta depois)", async () => {
    const titulo = "Venda " + "x".repeat(60) + " CPF 123.456.789-01";
    const dados = falso([{ id: "o1", aviso: aviso([{ id: "enviar_contrato", alvoId: "d1" }], titulo), title: "t", enviadoHa: ha(1) }]);
    const foco = await focoDoContratoPronto("5511987654321", ORG, AGORA, dados);
    expect(foco?.rotulo).toContain("123.456.789-01");
  });

  it("foco expira em 12 h", async () => {
    const dados = falso([{ id: "o1", aviso: CONTRATO, title: "t", enviadoHa: ha(13) }]);
    expect(await focoDoContratoPronto("5511987654321", ORG, AGORA, dados)).toBeNull();
  });

  it("aviso mais novo troca o foco", async () => {
    const novo = aviso([{ id: "enviar_contrato", alvoId: "d2" }], "Locação Av. B");
    const dados = falso([
      { id: "o1", aviso: CONTRATO, title: "t", enviadoHa: ha(5) },
      { id: "o2", aviso: novo, title: "t", enviadoHa: ha(1) },
    ]);
    expect(await focoDoContratoPronto("5511987654321", ORG, AGORA, dados)).toEqual({ negocioId: "d2", rotulo: "Locação Av. B" });
  });

  it("foco ignora aviso de outro tipo", async () => {
    const outro = aviso([{ id: "ver_formulario" }, { id: "lembrar_amanha" }]);
    const dados = falso([{ id: "o1", aviso: outro, title: "t", enviadoHa: ha(1) }]);
    expect(await focoDoContratoPronto("5511987654321", ORG, AGORA, dados)).toBeNull();
  });

  it("sem negócio no aviso, o rótulo é o título da linha", async () => {
    const dados = falso([{ id: "o1", aviso: aviso(CONTRATO.acoes, null), title: "Contrato pronto — Rua A", enviadoHa: ha(1) }]);
    expect(await focoDoContratoPronto("5511987654321", ORG, AGORA, dados)).toEqual({ negocioId: "d1", rotulo: "Contrato pronto — Rua A" });
  });

  it("enviar_contrato sem alvoId não vira foco", async () => {
    const dados = falso([{ id: "o1", aviso: aviso([{ id: "enviar_contrato" }]), title: "t", enviadoHa: ha(1) }]);
    expect(await focoDoContratoPronto("5511987654321", ORG, AGORA, dados)).toBeNull();
  });

  it("falha da consulta é sem foco, nunca erro", async () => {
    const dados: DadosDoFoco = { ultimo: async () => { throw new Error("db fora"); } };
    expect(await focoDoContratoPronto("5511987654321", ORG, AGORA, dados)).toBeNull();
  });
});

describe("comFocoDoAviso", () => {
  const FOCO = { negocioId: "d1", rotulo: "Venda da Rua A" };
  const mapa = (itens: MapaDeReferencias["itens"], criadoEm = AGORA - 60_000): MapaDeReferencias => ({ criadoEm, turno: "t0", itens });

  it("sem mapa vigente cria o mapa com n = 1", () => {
    const r = comFocoDoAviso(null, FOCO, AGORA, "t1");
    expect(r.n).toBe(1);
    expect(r.mapa).toEqual({ criadoEm: AGORA, turno: "t1", itens: [{ n: 1, tipo: "negocio", id: "d1", rotulo: "Venda da Rua A" }] });
  });

  it("mapa vencido pelo TTL é tratado como sem mapa", () => {
    const velho = mapa([{ n: 1, tipo: "negocio", id: "x", rotulo: "X" }], AGORA - REFERENCIA_TTL_MS - 1);
    const r = comFocoDoAviso(velho, FOCO, AGORA, "t1");
    expect(r.n).toBe(1);
    expect(r.mapa.itens.map((i) => i.id)).toEqual(["d1"]);
  });

  it("não duplica um negócio já listado e devolve o n dele", () => {
    const m = mapa([{ n: 1, tipo: "negocio", id: "x", rotulo: "X" }, { n: 2, tipo: "negocio", id: "d1", rotulo: "Venda da Rua A" }]);
    const r = comFocoDoAviso(m, FOCO, AGORA, "t1");
    expect(r.n).toBe(2);
    expect(r.mapa).toBe(m);
  });

  it("acrescenta com o próximo número e deixa a lista da pessoa intacta", () => {
    const m = mapa([{ n: 1, tipo: "negocio", id: "x", rotulo: "X" }, { n: 2, tipo: "negocio", id: "y", rotulo: "Y" }]);
    const r = comFocoDoAviso(m, FOCO, AGORA, "t1");
    expect(r.n).toBe(3);
    expect(r.mapa.itens).toHaveLength(3);
    expect(r.mapa.itens.slice(0, 2)).toEqual(m.itens);
    expect(r.mapa.criadoEm).toBe(m.criadoEm);
    expect(m.itens).toHaveLength(2); // não muta
  });
});

describe("dadosDoFoco.ultimo (SQL)", () => {
  it("filtra pela org da identidade: o telefone pode existir em mais de uma org", async () => {
    const desde = new Date(AGORA - FOCO_DO_AVISO_MS);
    await dadosDoFoco.ultimo("5511987654321", "org-9", desde);
    const [sql, params] = vi.mocked(query).mock.calls.at(-1)!;
    expect(sql).toMatch(/org_id = \$2/);
    expect(params).toEqual(["5511987654321", "org-9", desde]);
  });
});

describe("textoCitaOutroNegocio (o foco só vale para pedido sem negócio citado)", () => {
  const CODIGO: { negocioId: string; rotulo: string } = { negocioId: "d1", rotulo: "Cód 21659 - Venda Rua A" };
  const mapa = (itens: MapaDeReferencias["itens"]): MapaDeReferencias => ({ criadoEm: AGORA - 60_000, turno: "t0", itens });

  it("sem negócio no texto, o foco fica", () => {
    expect(textoCitaOutroNegocio("manda as certidões", CODIGO, null, AGORA)).toBe(false);
    expect(textoCitaOutroNegocio("agora manda o contrato", CODIGO, null, AGORA)).toBe(false);
  });

  it("o código do próprio foco mantém o foco", () => {
    expect(textoCitaOutroNegocio("manda o contrato do 21659", CODIGO, null, AGORA)).toBe(false);
  });

  it("outro código (5+ dígitos) tira o foco", () => {
    expect(textoCitaOutroNegocio("manda o contrato do 21700", CODIGO, null, AGORA)).toBe(true);
    expect(textoCitaOutroNegocio("cód 21700, as certidões", CODIGO, null, AGORA)).toBe(true);
  });

  it("número curto (lista, ano, ordinal) não é código: o foco fica", () => {
    expect(textoCitaOutroNegocio("manda o 2", CODIGO, null, AGORA)).toBe(false);
    expect(textoCitaOutroNegocio("manda o contrato de 2026", CODIGO, null, AGORA)).toBe(false);
  });

  it("outro negócio da lista vigente citado pelo nome tira o foco; o nome do foco o mantém", () => {
    const m = mapa([
      { n: 1, tipo: "negocio", id: "d2", rotulo: "Venda do Bruno Almeida" },
      { n: 2, tipo: "negocio", id: "d1", rotulo: "Cód 21659 - Venda Rua A" },
    ]);
    expect(textoCitaOutroNegocio("manda o contrato do Bruno", CODIGO, m, AGORA)).toBe(true);
    expect(textoCitaOutroNegocio("manda o contrato do Bruno, do 21659", CODIGO, m, AGORA)).toBe(false);
    expect(textoCitaOutroNegocio("manda as certidões", CODIGO, m, AGORA)).toBe(false);
  });

  it("outro código vence a coincidência de nome com o foco", () => {
    const foco = { negocioId: "d1", rotulo: "Cód 21659 - Diana Silva" };
    expect(textoCitaOutroNegocio("manda o contrato do 21700 da Maria Silva", foco, null, AGORA)).toBe(true);
    expect(textoCitaOutroNegocio("manda o contrato da Diana Silva", foco, null, AGORA)).toBe(false);
  });

  it("lista vencida pelo TTL não conta", () => {
    const velho = { ...mapa([{ n: 1, tipo: "negocio", id: "d2", rotulo: "Venda do Bruno Almeida" }]), criadoEm: AGORA - REFERENCIA_TTL_MS - 1 };
    expect(textoCitaOutroNegocio("manda o contrato do Bruno", CODIGO, velho, AGORA)).toBe(false);
  });
});
