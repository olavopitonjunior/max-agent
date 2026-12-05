import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MARGEM_FINAL_DO_TURNO_MS,
  orcamentoDoTurnoMs,
  PASSO_MINIMO_MS,
  prazoDoPassoDoAnexoMs,
  prazoFinalDosAnexosMs,
  TURNO_ORCAMENTO_PADRAO_MS,
  tetoDoLinkMs,
  tetoDoPassoMs,
} from "../orcamento-turno";

afterEach(() => vi.unstubAllEnvs());

describe("orçamento do turno", () => {
  it("padrão de 60 s; MAX_TURNO_ORCAMENTO_MS troca; inválido ou abaixo de 10 s cai no padrão", () => {
    expect(TURNO_ORCAMENTO_PADRAO_MS).toBe(60_000);
    expect(orcamentoDoTurnoMs()).toBe(60_000);
    vi.stubEnv("MAX_TURNO_ORCAMENTO_MS", "90000");
    expect(orcamentoDoTurnoMs()).toBe(90_000);
    for (const v of ["", "abc", "0", "-5", "500"]) {
      vi.stubEnv("MAX_TURNO_ORCAMENTO_MS", v);
      expect(orcamentoDoTurnoMs()).toBe(60_000);
    }
  });

  it("prazo final = início + orçamento - margem do commit", () => {
    expect(prazoFinalDosAnexosMs(1_000)).toBe(1_000 + 60_000 - MARGEM_FINAL_DO_TURNO_MS);
  });

  it("teto do passo: sem prazo = da classe; com prazo = o menor; abaixo do mínimo útil = null", () => {
    expect(tetoDoPassoMs(45_000)).toBe(45_000);
    expect(tetoDoPassoMs(45_000, 100_000, 0)).toBe(45_000);
    expect(tetoDoPassoMs(45_000, 20_000, 0)).toBe(20_000);
    expect(tetoDoPassoMs(45_000, PASSO_MINIMO_MS, 0)).toBe(PASSO_MINIMO_MS);
    expect(tetoDoPassoMs(45_000, PASSO_MINIMO_MS - 1, 0)).toBeNull();
    expect(tetoDoPassoMs(45_000, -5_000, 0)).toBeNull();
  });

  it("passo do anexo = prazo final - (teto do texto + 2 s); o link tem o teto do texto ou o que resta, piso de 1 s", () => {
    expect(prazoDoPassoDoAnexoMs(55_000, 10_000)).toBe(43_000);
    expect(prazoDoPassoDoAnexoMs(55_000, 15_000)).toBe(38_000);
    expect(tetoDoLinkMs(15_000, 55_000, 0)).toBe(15_000);
    expect(tetoDoLinkMs(15_000, 55_000, 45_000)).toBe(10_000);
    expect(tetoDoLinkMs(15_000, 55_000, 54_500)).toBe(1_000);
    expect(tetoDoLinkMs(15_000, 55_000, 70_000)).toBe(1_000);
  });
});
