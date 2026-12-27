import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * Segunda trava do "Newton só fala com usuário interno": mesmo que algo além
 * do `/api/notify` enfileire aviso a parte do negócio, o `enqueue` recusa no
 * perfil newton antes de tocar no banco.
 */
vi.mock("../db", () => ({ query: vi.fn(), db: vi.fn() }));

const { enqueue } = await import("../outbox");
const { query } = await import("../db");

afterEach(() => vi.unstubAllEnvs());

describe("enqueue × perfil", () => {
  it("newton: deal_party lança audience_nao_permitida_no_perfil sem tocar no banco", async () => {
    vi.stubEnv("AGENT_DEPLOY_PROFILE", "newton");
    await expect(
      enqueue({
        orgId: "org1",
        dedupeKey: "k",
        audience: "deal_party",
        phone: "5511900000001",
        recipientName: "",
        title: "",
        body: "oi",
        linkUrl: null,
        dealId: null,
        orgName: "",
      })
    ).rejects.toThrow("audience_nao_permitida_no_perfil");
    expect(query).not.toHaveBeenCalled();
  });

  it.each(["desempenho_checkin_aberto", "desempenho_checkin_lembrete", "desempenho_checkin_cobranca"])(
    "max: %s para deal_party lança audience_nao_permitida_no_kind sem tocar no banco (segunda trava do /notify)",
    async (kind) => {
      vi.stubEnv("AGENT_DEPLOY_PROFILE", "max");
      await expect(
        enqueue({
          orgId: "org1",
          dedupeKey: `checkin:c1:${kind}`,
          audience: "deal_party",
          phone: "5511900000001",
          recipientName: "",
          title: "Seu check-in da semana está aberto",
          body: "oi",
          linkUrl: null,
          dealId: null,
          orgName: "",
          kind,
        })
      ).rejects.toThrow("audience_nao_permitida_no_kind");
      expect(query).not.toHaveBeenCalled();
    }
  );
});
