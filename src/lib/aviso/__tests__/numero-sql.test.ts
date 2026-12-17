import { describe, expect, it, vi } from "vitest";

const query = vi.fn(async () => [] as unknown[]);
vi.mock("../../db", () => ({ query: (...a: unknown[]) => query(...(a as [])) }));

import { dadosDoNumero } from "../numero";

describe("houveRespostaDepois (prod 17/12, Cód 21673)", () => {
  it("respostas do próprio aviso (route fluxo:aviso) não encerram os números", async () => {
    await dadosDoNumero.houveRespostaDepois("5511999990000", new Date("2026-12-17T19:25:00Z"));
    const sql = String((query.mock.calls[0] as unknown[])[0]);
    expect(sql).toMatch(/route IS DISTINCT FROM 'fluxo:aviso'/);
    expect(sql).toMatch(/reply_text IS NOT NULL/);
  });
});
