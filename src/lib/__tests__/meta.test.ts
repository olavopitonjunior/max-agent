import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  canonicalizarWaId,
  connectionStatus,
  downloadMedia,
  MAX_MEDIA_BYTES,
  markReadTyping,
  parseWebhook,
  sendTemplate,
  sendInteractive,
  sendDocument,
  sendImage,
  prepararImagem,
  enviarImagemPreparada,
  sendReaction,
  sendText,
  verifyChallenge,
  verifySignature,
} from "../meta";

/**
 * Os payloads seguem o formato DOCUMENTADO da Cloud API (webhooks → messages),
 * não o que o parser espera: `object`, `entry[].changes[].value` com
 * `metadata`, `contacts`, `messages` e `statuses`. Um mock derivado do código
 * faria a suíte concordar com o defeito.
 */
const PNID = "123456789012345";

function webhook(value: Record<string, unknown>, field = "messages") {
  return {
    object: "whatsapp_business_account",
    entry: [
      {
        id: "WABA_ID",
        changes: [
          {
            field,
            value: {
              messaging_product: "whatsapp",
              metadata: { display_phone_number: "5511970850046", phone_number_id: PNID },
              ...value,
            },
          },
        ],
      },
    ],
  };
}

const contato = (wa_id: string, name: string) => ({ profile: { name }, wa_id });

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("parseWebhook — mensagens", () => {
  it("texto: remetente, id, instante em ms, nome do perfil e citação", () => {
    const ev = parseWebhook(
      webhook({
        contacts: [contato("5511987654321", "Ana Corretora")],
        messages: [
          {
            from: "5511987654321",
            id: "wamid.AAA",
            timestamp: "1758549600",
            type: "text",
            text: { body: "cria um form de venda" },
            context: { from: "5511970850046", id: "wamid.CITADA" },
          },
        ],
      }),
      PNID
    );
    expect(ev.phoneNumberIds).toEqual([PNID]);
    expect(ev.messages).toEqual([
      {
        messageId: "wamid.AAA",
        fromPhone: "5511987654321",
        groupId: null,
        kind: "text",
        text: "cria um form de venda",
        mediaUrl: null,
        mimeType: null,
        timestampMs: 1758549600000,
        senderName: "Ana Corretora",
        replyToMessageId: "wamid.CITADA",
        buttonPayload: null,
      },
    ]);
  });

  it("mídia vira referência opaca `meta:<id>` — nunca uma URL", () => {
    const ev = parseWebhook(
      webhook({
        messages: [
          {
            from: "5511987654321",
            id: "wamid.AUD",
            timestamp: "1758549600",
            type: "audio",
            audio: { mime_type: "audio/ogg; codecs=opus", sha256: "x", id: "MEDIA1", voice: true },
          },
          {
            from: "5511987654321",
            id: "wamid.IMG",
            timestamp: "1758549601",
            type: "image",
            image: { caption: "matrícula", mime_type: "image/jpeg", sha256: "y", id: "MEDIA2" },
          },
          {
            from: "5511987654321",
            id: "wamid.DOC",
            timestamp: "1758549602",
            type: "document",
            document: { filename: "rg.pdf", mime_type: "application/pdf", sha256: "z", id: "MEDIA3" },
          },
        ],
      }),
      PNID
    );
    expect(ev.messages.map((m) => [m.kind, m.mediaUrl, m.mimeType, m.text])).toEqual([
      ["audio", "meta:MEDIA1", "audio/ogg; codecs=opus", null],
      ["image", "meta:MEDIA2", "image/jpeg", "matrícula"],
      ["document", "meta:MEDIA3", "application/pdf", "rg.pdf"],
    ]);
  });

  it("toque em botão de template e resposta interativa viram texto", () => {
    const ev = parseWebhook(
      webhook({
        messages: [
          {
            from: "5511987654321",
            id: "wamid.BTN",
            timestamp: "1758549600",
            type: "button",
            button: { payload: "SIM", text: "Sim" },
          },
          {
            from: "5511987654321",
            id: "wamid.INT",
            timestamp: "1758549601",
            type: "interactive",
            interactive: { type: "button_reply", button_reply: { id: "b1", title: "Venda" } },
          },
        ],
      }),
      PNID
    );
    expect(ev.messages.map((m) => [m.kind, m.text, m.buttonPayload])).toEqual([
      ["text", "Sim", "SIM"],
      ["text", "Venda", "b1"],
    ]);
  });

  it("list_reply vira texto com o título e o id como payload", () => {
    const ev = parseWebhook(
      webhook({
        messages: [
          {
            from: "5511987654321",
            id: "wamid.LST",
            timestamp: "1758549600",
            type: "interactive",
            interactive: {
              type: "list_reply",
              list_reply: { id: "row_locacao", title: "Locação", description: "Aluguel" },
            },
          },
        ],
      }),
      PNID
    );
    expect(ev.messages.map((m) => [m.kind, m.text, m.buttonPayload])).toEqual([
      ["text", "Locação", "row_locacao"],
    ]);
  });

  it("opção do Max (op:) vale o texto digitado; o payload op: fica para a checagem de toque antigo", () => {
    const ev = parseWebhook(
      webhook({
        messages: [
          {
            from: "5511987654321",
            id: "wamid.OP1",
            timestamp: "1758549600",
            type: "interactive",
            interactive: { type: "list_reply", list_reply: { id: "op:2", title: "Em contrato" } },
          },
          {
            from: "5511987654321",
            id: "wamid.OP2",
            timestamp: "1758549601",
            type: "interactive",
            interactive: { type: "button_reply", button_reply: { id: "op:NÃO", title: "NÃO" } },
          },
          {
            from: "5511987654321",
            id: "wamid.OP3",
            timestamp: "1758549602",
            type: "interactive",
            interactive: { type: "button_reply", button_reply: { id: "atv:abc", title: "Concluir" } },
          },
          {
            from: "5511987654321",
            id: "wamid.OP4",
            timestamp: "1758549603",
            type: "interactive",
            interactive: { type: "button_reply", button_reply: { id: "op:", title: "Vazio" } },
          },
        ],
      }),
      PNID
    );
    expect(ev.messages.map((m) => [m.kind, m.text, m.buttonPayload])).toEqual([
      ["text", "2", "op:2"],
      ["text", "NÃO", "op:NÃO"],
      ["text", "Concluir", "atv:abc"],
      ["text", "Vazio", "op:"],
    ]);
  });

  describe("nfm_reply (resposta de WhatsApp Flow)", () => {
    const nfm = (id: string, nfm_reply: unknown) =>
      webhook({
        messages: [
          {
            from: "5511987654321",
            id,
            timestamp: "1758549600",
            type: "interactive",
            interactive: { type: "nfm_reply", nfm_reply },
          },
        ],
      });

    it("campos preenchidos: texto legível 'campo: valor' por linha, sem flow_token, objeto bruto guardado", () => {
      const ev = parseWebhook(
        nfm("wamid.F1", {
          name: "flow",
          body: "Sent",
          response_json: JSON.stringify({
            flow_token: "TOKEN-SECRETO",
            nome: "Ana",
            vazio: "",
            ausente: null,
            interesse: ["venda", "locacao"],
            quartos: 3,
          }),
        }),
        PNID
      );
      expect(ev.messages).toHaveLength(1);
      const m = ev.messages[0];
      expect(m.kind).toBe("text");
      expect(m.text).toBe("nome: Ana\ninteresse: venda, locacao\nquartos: 3");
      expect(m.text).not.toContain("TOKEN-SECRETO");
      expect(m.flowResponse).toEqual({ nome: "Ana", interesse: ["venda", "locacao"], quartos: 3 });
      expect(m.buttonPayload ?? null).toBeNull();
    });

    // I1: o token do Flow do Max amarra a resposta ao envio. Só `fv2:` vira payload (`flow:<token>`);
    // o de qualquer outro Flow segue descartado, como antes.
    it("token fv2 do Max vira button_payload flow:<token>, fora do texto e dos campos", () => {
      const ev = parseWebhook(
        nfm("wamid.F7", { response_json: JSON.stringify({ flow_token: "fv2:partes:abc_DEF-123", compradores_0__nome: "Maria Souza" }) }),
        PNID
      );
      const m = ev.messages[0];
      expect(m.buttonPayload).toBe("flow:fv2:partes:abc_DEF-123");
      expect(m.text).toBe("compradores_0__nome: Maria Souza");
      expect(m.flowResponse).toEqual({ compradores_0__nome: "Maria Souza" });
    });

    it("token que não é fv2 (outro Flow, vazio, não-string) não vira payload", () => {
      for (const flow_token of ["TOKEN-SECRETO", "", 42, null, "xfv2:partes:n"]) {
        const ev = parseWebhook(nfm("wamid.F8", { response_json: JSON.stringify({ flow_token, nome: "Ana" }) }), PNID);
        expect(ev.messages[0].buttonPayload ?? null).toBeNull();
      }
    });

    it("texto do Flow tem o mesmo teto de 4096 do texto digitado", () => {
      const ev = parseWebhook(
        nfm("wamid.F9", { response_json: JSON.stringify({ obs: "x".repeat(5000) }) }),
        PNID
      );
      expect(ev.messages[0].text).toHaveLength(4096);
      expect(ev.messages[0].text?.startsWith("obs: x")).toBe(true);
    });

    it("só flow_token: unknown, sem texto", () => {
      const ev = parseWebhook(
        nfm("wamid.F2", { response_json: JSON.stringify({ flow_token: "T" }) }),
        PNID
      );
      expect(ev.messages.map((m) => [m.kind, m.text, m.flowResponse])).toEqual([
        ["unknown", null, undefined],
      ]);
    });

    it("campos todos vazios: unknown", () => {
      const ev = parseWebhook(
        nfm("wamid.F3", { response_json: JSON.stringify({ flow_token: "T", a: "", b: "  ", c: null }) }),
        PNID
      );
      expect(ev.messages[0].kind).toBe("unknown");
    });

    it("response_json inválido: unknown, sem lançar", () => {
      const ev = parseWebhook(nfm("wamid.F4", { response_json: "{nao-e-json" }), PNID);
      expect(ev.messages.map((m) => [m.kind, m.text])).toEqual([["unknown", null]]);
    });

    it("response_json que não é objeto (array/string/número): unknown", () => {
      for (const raw of ["[1,2]", '"texto"', "7", "null"]) {
        const ev = parseWebhook(nfm("wamid.F5", { response_json: raw }), PNID);
        expect(ev.messages[0].kind).toBe("unknown");
      }
    });

    it("response_json ausente ou não-string: unknown", () => {
      expect(parseWebhook(nfm("wamid.F6", { name: "flow" }), PNID).messages[0].kind).toBe("unknown");
      expect(
        parseWebhook(nfm("wamid.F7", { response_json: { nome: "Ana" } }), PNID).messages[0].kind
      ).toBe("unknown");
    });

    it("interativo sem reply nem nfm_reply também é unknown (não vai ao modelo como texto vazio)", () => {
      const ev = parseWebhook(
        webhook({
          messages: [
            {
              from: "5511987654321",
              id: "wamid.I1",
              timestamp: "1",
              type: "interactive",
              interactive: { type: "outro" },
            },
          ],
        }),
        PNID
      );
      expect(ev.messages[0].kind).toBe("unknown");
    });
  });

  it("texto digitado não traz payload — só o toque diz a qual mensagem responde", () => {
    const ev = parseWebhook(
      webhook({
        messages: [
          { from: "5511987654321", id: "wamid.T", timestamp: "1", type: "text", text: { body: "ok" } },
        ],
      }),
      PNID
    );
    expect(ev.messages[0].buttonPayload ?? null).toBeNull();
  });

  it("reação, sticker e grupo não viram mensagem", () => {
    const ev = parseWebhook(
      webhook({
        messages: [
          {
            from: "5511987654321",
            id: "wamid.R",
            timestamp: "1",
            type: "reaction",
            reaction: { message_id: "wamid.X", emoji: "👍" },
          },
          { from: "5511987654321", id: "wamid.S", timestamp: "1", type: "sticker", sticker: { id: "M" } },
          {
            from: "5511987654321",
            id: "wamid.G",
            timestamp: "1",
            type: "text",
            group_id: "GRUPO",
            text: { body: "oi grupo" },
          },
        ],
      }),
      PNID
    );
    expect(ev.messages).toEqual([]);
  });

  it("tipo sem suporte vira `unknown` (o grafo responde que não entendeu, não cala)", () => {
    const ev = parseWebhook(
      webhook({
        messages: [
          {
            from: "5511987654321",
            id: "wamid.LOC",
            timestamp: "1",
            type: "location",
            location: { latitude: -23.5, longitude: -46.6 },
          },
        ],
      }),
      PNID
    );
    expect(ev.messages[0]).toMatchObject({ kind: "unknown", text: null, mediaUrl: null });
  });

  it("outro objeto, ou campo desconhecido sem os campos exigidos, não produz nada", () => {
    expect(parseWebhook({ object: "page", entry: [] }, PNID).phoneNumberIds).toEqual([]);
    // Falta message_template_name/language: não vira templateStatusUpdate.
    const outroCampo = parseWebhook(webhook({ event: "APPROVED" }, "message_template_status_update"), PNID);
    expect(outroCampo).toEqual({
      phoneNumberIds: [],
      outrosNumeros: 0,
      messages: [],
      statuses: [],
      failures: [],
      templateStatusUpdates: [],
    });
    expect(parseWebhook(null, PNID).messages).toEqual([]);
  });

  it("message_template_status_update: evento do WABA, não passa pelo filtro de número", () => {
    const ev = parseWebhook(
      webhook(
        {
          event: "REJECTED",
          message_template_id: 123456,
          message_template_name: "max_formulario_concluido",
          message_template_language: "pt_BR",
          reason: "INVALID_FORMAT",
        },
        "message_template_status_update"
      ),
      // número QUALQUER — não é filtrado por phone_number_id, o payload nem tem um.
      "999999999999999"
    );
    expect(ev.phoneNumberIds).toEqual([]);
    expect(ev.outrosNumeros).toBe(0);
    expect(ev.templateStatusUpdates).toEqual([
      {
        name: "max_formulario_concluido",
        lang: "pt_BR",
        status: "REJECTED",
        metaId: "123456",
        reason: "INVALID_FORMAT",
      },
    ]);
  });

  it("REINSTATED vira APPROVED — é o template pausado por qualidade voltando a poder ser usado", () => {
    const ev = parseWebhook(
      webhook(
        { event: "REINSTATED", message_template_name: "max_mensagem_imobiliaria", message_template_language: "pt_BR" },
        "message_template_status_update"
      ),
      PNID
    );
    expect(ev.templateStatusUpdates[0]).toMatchObject({ name: "max_mensagem_imobiliaria", status: "APPROVED" });
  });

  it("somenteWaba filtra por WABA (entry.id) — outro app inscrito noutra WABA não mexe no nosso template", () => {
    const payload = webhook(
      { event: "APPROVED", message_template_name: "max_mensagem_imobiliaria", message_template_language: "pt_BR" },
      "message_template_status_update"
    );
    // Do WABA certo: passa.
    expect(parseWebhook(payload, PNID, "WABA_ID").templateStatusUpdates).toHaveLength(1);
    // De outra WABA: filtrado.
    expect(parseWebhook(payload, PNID, "OUTRA_WABA").templateStatusUpdates).toHaveLength(0);
    // Sem `somenteWaba` (env ausente): comportamento anterior, sem filtro.
    expect(parseWebhook(payload, PNID).templateStatusUpdates).toHaveLength(1);
  });
});

describe("parseWebhook — status de entrega", () => {
  it("sent/delivered/read viram StatusCallback com o instante em ms", () => {
    const ev = parseWebhook(
      webhook({
        statuses: [
          { id: "wamid.OUT1", status: "sent", timestamp: "1758549600", recipient_id: "5511987654321" },
          { id: "wamid.OUT1", status: "delivered", timestamp: "1758549605", recipient_id: "5511987654321" },
          { id: "wamid.OUT1", status: "read", timestamp: "1758549610", recipient_id: "5511987654321" },
        ],
      }),
      PNID
    );
    expect(ev.statuses).toEqual([
      { status: "sent", messageIds: ["wamid.OUT1"], phone: "5511987654321", momment: 1758549600000 },
      { status: "delivered", messageIds: ["wamid.OUT1"], phone: "5511987654321", momment: 1758549605000 },
      { status: "read", messageIds: ["wamid.OUT1"], phone: "5511987654321", momment: 1758549610000 },
    ]);
    expect(ev.failures).toEqual([]);
  });

  it("pricing do status (formato documentado): cobrança e categoria da mensagem", () => {
    const ev = parseWebhook(
      webhook({
        statuses: [
          {
            id: "wamid.OUT3",
            status: "delivered",
            timestamp: "1758549605",
            recipient_id: "5511987654321",
            pricing: { billable: true, pricing_model: "PMP", category: "marketing", type: "regular" },
          },
          {
            id: "wamid.OUT4",
            status: "sent",
            timestamp: "1758549606",
            recipient_id: "5511987654321",
            pricing: { billable: false, pricing_model: "PMP", category: "service", type: "free_customer_service" },
          },
        ],
      }),
      PNID
    );
    expect(ev.statuses.map((s) => s.pricing)).toEqual([
      { billable: true, category: "marketing", type: "regular" },
      { billable: false, category: "service", type: "free_customer_service" },
    ]);
  });

  it("failed traz o código da Meta — é o 131047 que chega DEPOIS de um envio aceito", () => {
    const ev = parseWebhook(
      webhook({
        statuses: [
          {
            id: "wamid.OUT2",
            status: "failed",
            timestamp: "1758549600",
            recipient_id: "5511987654321",
            errors: [
              {
                code: 131047,
                title: "Re-engagement message",
                message: "Re-engagement message",
                error_data: { details: "Message failed to send because more than 24 hours have passed" },
              },
            ],
          },
        ],
      }),
      PNID
    );
    expect(ev.failures).toEqual([{ messageId: "wamid.OUT2", code: 131047, title: "Re-engagement message" }]);
  });
});

describe("canonicalizarWaId — 9º dígito", () => {
  it("celular BR sem o 9 ganha o 9; com 9, fixo e estrangeiro não mudam", () => {
    expect(canonicalizarWaId("551187654321")).toBe("5511987654321");
    expect(canonicalizarWaId("5511987654321")).toBe("5511987654321");
    expect(canonicalizarWaId("551133334444")).toBe("551133334444"); // fixo
    expect(canonicalizarWaId("14155550123")).toBe("14155550123");
  });

  it("o parser aplica: a mesma pessoa não abre conversa paralela", () => {
    const ev = parseWebhook(
      webhook({
        contacts: [contato("551187654321", "Ana")],
        messages: [{ from: "551187654321", id: "w", timestamp: "1", type: "text", text: { body: "oi" } }],
      }),
      PNID
    );
    expect(ev.messages[0].fromPhone).toBe("5511987654321");
    // O nome é casado pelo wa_id ORIGINAL, antes de canonicalizar.
    expect(ev.messages[0].senderName).toBe("Ana");
  });
});

describe("verifySignature", () => {
  const corpo = JSON.stringify(webhook({ messages: [] }));
  const assinar = (s: string, body = corpo) =>
    `sha256=${createHmac("sha256", s).update(body, "utf8").digest("hex")}`;

  it("aceita a assinatura do app secret sobre o corpo CRU", () => {
    vi.stubEnv("META_APP_SECRET", "segredo");
    expect(verifySignature(corpo, assinar("segredo"))).toBe(true);
  });

  it("recusa segredo errado, corpo alterado, cabeçalho ausente ou sem prefixo", () => {
    vi.stubEnv("META_APP_SECRET", "segredo");
    expect(verifySignature(corpo, assinar("outro"))).toBe(false);
    expect(verifySignature(corpo + " ", assinar("segredo"))).toBe(false);
    expect(verifySignature(corpo, null)).toBe(false);
    expect(verifySignature(corpo, assinar("segredo").slice("sha256=".length))).toBe(false);
    expect(verifySignature(corpo, "sha256=zz")).toBe(false);
  });

  /** O bridge do Newton aceitava tudo sem secret ("DEV ONLY"). Aqui não. */
  it("FAIL-CLOSED: sem META_APP_SECRET nada passa, nem assinatura 'válida' de string vazia", () => {
    vi.stubEnv("META_APP_SECRET", "");
    expect(verifySignature(corpo, assinar(""))).toBe(false);
  });
});

describe("verifyChallenge", () => {
  const qs = (o: Record<string, string>) => new URLSearchParams(o);

  it("devolve o challenge quando modo e token conferem", () => {
    vi.stubEnv("META_WEBHOOK_VERIFY_TOKEN", "tok");
    expect(
      verifyChallenge(qs({ "hub.mode": "subscribe", "hub.verify_token": "tok", "hub.challenge": "42" }))
    ).toBe("42");
  });

  it("null com token errado, modo errado ou sem token configurado", () => {
    vi.stubEnv("META_WEBHOOK_VERIFY_TOKEN", "tok");
    expect(verifyChallenge(qs({ "hub.mode": "subscribe", "hub.verify_token": "x", "hub.challenge": "1" }))).toBeNull();
    expect(verifyChallenge(qs({ "hub.mode": "unsubscribe", "hub.verify_token": "tok", "hub.challenge": "1" }))).toBeNull();
    vi.stubEnv("META_WEBHOOK_VERIFY_TOKEN", "");
    expect(verifyChallenge(qs({ "hub.mode": "subscribe", "hub.verify_token": "", "hub.challenge": "1" }))).toBeNull();
  });
});

describe("filtro por número", () => {
  /**
   * O mesmo app pode servir outro número. Se a Meta juntar os dois num POST,
   * as mensagens do nosso seguem — o filtro é por change, não por payload.
   */
  it("lote misto: aceita os changes do nosso número e conta os do outro", () => {
    const nosso = webhook({
      messages: [{ from: "5511987654321", id: "wamid.NOSSO", timestamp: "1", type: "text", text: { body: "oi" } }],
    });
    const outro = webhook({
      messages: [{ from: "5511987654321", id: "wamid.OUTRO", timestamp: "1", type: "text", text: { body: "x" } }],
    });
    (outro.entry[0].changes[0].value.metadata as { phone_number_id: string }).phone_number_id = "999";
    const misto = { ...nosso, entry: [...nosso.entry, ...outro.entry] };

    const ev = parseWebhook(misto, PNID);
    expect(ev.messages.map((m) => m.messageId)).toEqual(["wamid.NOSSO"]);
    expect(ev.phoneNumberIds).toEqual([PNID]);
    expect(ev.outrosNumeros).toBe(1);
  });

  it("só outro número: nada aceito", () => {
    const ev = parseWebhook(
      webhook({ messages: [{ from: "1", id: "w", timestamp: "1", type: "text", text: { body: "x" } }] }),
      "999"
    );
    expect(ev.messages).toEqual([]);
    expect(ev.phoneNumberIds).toEqual([]);
    expect(ev.outrosNumeros).toBe(1);
  });
});

describe("chamadas à Graph API", () => {
  const fetchMock = vi.fn();
  const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("META_ACCESS_TOKEN", "TOKEN");
    vi.stubEnv("META_PHONE_NUMBER_ID", PNID);
    vi.stubEnv("META_GRAPH_VERSION", "");
  });

  it("sendText: POST /{pnid}/messages com Bearer, sem preview, com citação; devolve o wamid", async () => {
    fetchMock.mockResolvedValue(
      json(200, {
        messaging_product: "whatsapp",
        contacts: [{ input: "5511987654321", wa_id: "5511987654321" }],
        messages: [{ id: "wamid.NOVO" }],
      })
    );
    const res = await sendText({ to: "5511987654321", body: "oi", quoteMessageId: "wamid.Q" });
    expect(res).toEqual({ messageId: "wamid.NOVO" });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`https://graph.facebook.com/v24.0/${PNID}/messages`);
    expect(init.method).toBe("POST");
    expect(init.headers.Authorization).toBe("Bearer TOKEN");
    expect(JSON.parse(init.body)).toEqual({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: "5511987654321",
      type: "text",
      text: { body: "oi", preview_url: false },
      context: { message_id: "wamid.Q" },
    });
  });

  it("sendTemplate: POST type=template com body + botão de URL com o parâmetro", async () => {
    fetchMock.mockResolvedValue(json(200, { messages: [{ id: "wamid.TPL" }] }));
    const res = await sendTemplate({
      to: "5511987654321",
      name: "max_formulario_concluido",
      lang: "pt_BR",
      bodyParams: ["Ana", "Venda Apto 302", "Assinatura", "RE/MAX Trio"],
      botoes: [{ tipo: "url", param: "row-id-123" }],
    });
    expect(res).toEqual({ messageId: "wamid.TPL" });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`https://graph.facebook.com/v24.0/${PNID}/messages`);
    expect(JSON.parse(init.body)).toEqual({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: "5511987654321",
      type: "template",
      template: {
        name: "max_formulario_concluido",
        language: { code: "pt_BR" },
        components: [
          {
            type: "body",
            parameters: [
              { type: "text", text: "Ana" },
              { type: "text", text: "Venda Apto 302" },
              { type: "text", text: "Assinatura" },
              { type: "text", text: "RE/MAX Trio" },
            ],
          },
          { type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: "row-id-123" }] },
        ],
      },
    });
  });

  it("sendTemplate: sem parâmetro de corpo, o botão continua indo — a Meta exige sempre o dele", async () => {
    fetchMock.mockResolvedValue(json(200, { messages: [{ id: "wamid.TPL2" }] }));
    await sendTemplate({ to: "1", name: "x", lang: "pt_BR", bodyParams: [], botoes: [{ tipo: "url", param: "id" }] });
    const [, init] = fetchMock.mock.calls[0];
    expect(JSON.parse(init.body).template.components).toEqual([
      { type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: "id" }] },
    ]);
  });

  it("sendTemplate: resposta rápida leva o payload — é por ele que o toque volta identificado", async () => {
    fetchMock.mockResolvedValue(json(200, { messages: [{ id: "wamid.TPL4" }] }));
    await sendTemplate({
      to: "1",
      name: "max_configuracao_pendente",
      lang: "pt_BR",
      bodyParams: [],
      botoes: [
        { tipo: "url", param: "r9" },
        { tipo: "quick_reply", payload: "duvida:r9" },
      ],
    });
    const [, init] = fetchMock.mock.calls[0];
    expect(JSON.parse(init.body).template.components).toEqual([
      { type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: "r9" }] },
      {
        type: "button",
        sub_type: "quick_reply",
        index: "1",
        parameters: [{ type: "payload", payload: "duvida:r9" }],
      },
    ]);
  });

  it("sendTemplate: cabeçalho de imagem (M9) vai como o PRIMEIRO componente, antes do corpo e dos botões", async () => {
    fetchMock.mockResolvedValue(json(200, { messages: [{ id: "wamid.TPL5" }] }));
    await sendTemplate({
      to: "1",
      name: "max_marco_v5",
      lang: "pt_BR",
      bodyParams: ["Ana", "RE/MAX Trio", "Contrato assinado"],
      botoes: [
        { tipo: "quick_reply", payload: "av:r9:abrir" },
        { tipo: "quick_reply", payload: "av:r9:criar_atividade" },
      ],
      imagemCabecalho: "https://trio.imobpro.ia.br/api/og/marco/abc",
    });
    const [, init] = fetchMock.mock.calls[0];
    expect(JSON.parse(init.body).template.components).toEqual([
      { type: "header", parameters: [{ type: "image", image: { link: "https://trio.imobpro.ia.br/api/og/marco/abc" } }] },
      {
        type: "body",
        parameters: [
          { type: "text", text: "Ana" },
          { type: "text", text: "RE/MAX Trio" },
          { type: "text", text: "Contrato assinado" },
        ],
      },
      { type: "button", sub_type: "quick_reply", index: "0", parameters: [{ type: "payload", payload: "av:r9:abrir" }] },
      {
        type: "button",
        sub_type: "quick_reply",
        index: "1",
        parameters: [{ type: "payload", payload: "av:r9:criar_atividade" }],
      },
    ]);
  });

  it("sendTemplate: sem imagemCabecalho nenhum componente header vai", async () => {
    fetchMock.mockResolvedValue(json(200, { messages: [{ id: "wamid.TPL6" }] }));
    await sendTemplate({ to: "1", name: "x", lang: "pt_BR", bodyParams: ["a"], botoes: [] });
    const [, init] = fetchMock.mock.calls[0];
    expect(JSON.parse(init.body).template.components.some((c: { type: string }) => c.type === "header")).toBe(false);
  });

  it("sendTemplate: sem botões = template SEM botão — nenhum componente de botão vai (a Meta recusa com 132000)", async () => {
    fetchMock.mockResolvedValue(json(200, { messages: [{ id: "wamid.TPL3" }] }));
    await sendTemplate({
      to: "1",
      name: "max_contrato_assinado_parte",
      lang: "pt_BR",
      bodyParams: ["Carlos", "RE/MAX Trio"],
      botoes: [],
    });
    const [, init] = fetchMock.mock.calls[0];
    expect(JSON.parse(init.body).template.components).toEqual([
      {
        type: "body",
        parameters: [
          { type: "text", text: "Carlos" },
          { type: "text", text: "RE/MAX Trio" },
        ],
      },
    ]);
  });

  it("sendText: timeoutMs reduz o teto de 10 s (reserva do link do anexo), nunca o aumenta", async () => {
    const timeouts: number[] = [];
    const original = AbortSignal.timeout.bind(AbortSignal);
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms: number) => {
      timeouts.push(ms);
      return original(ms);
    });
    fetchMock.mockImplementation(async () => json(200, { messages: [{ id: "wamid.X" }] }));
    await sendText({ to: "5511987654321", body: "oi" });
    await sendText({ to: "5511987654321", body: "oi", timeoutMs: 3_000 });
    await sendText({ to: "5511987654321", body: "oi", timeoutMs: 60_000 });
    vi.restoreAllMocks();
    expect(timeouts).toEqual([10_000, 3_000, 10_000]);
  });

  it("sendText: erro vira MetaHttpError com o código — é ele que classifica canal × mensagem", async () => {
    fetchMock.mockResolvedValue(
      json(401, { error: { message: "Error validating access token", type: "OAuthException", code: 190 } })
    );
    await expect(sendText({ to: "5511987654321", body: "oi" })).rejects.toMatchObject({
      name: "MetaHttpError",
      status: 401,
      code: 190,
    });
  });

  it("META_GRAPH_VERSION antecipa a troca de versão", async () => {
    vi.stubEnv("META_GRAPH_VERSION", "v26.0");
    fetchMock.mockResolvedValue(json(200, { messages: [{ id: "w" }] }));
    await sendText({ to: "1", body: "x" });
    expect(fetchMock.mock.calls[0][0]).toContain("/v26.0/");
  });

  it("sendInteractive botões: type interactive/button, ids e títulos, com citação", async () => {
    fetchMock.mockResolvedValue(json(200, { messages: [{ id: "wamid.BTN" }] }));
    const res = await sendInteractive({
      to: "5511987654321",
      quoteMessageId: "wamid.Q",
      interativo: {
        tipo: "botoes",
        corpo: "Posso criar?\n\nResponda SIM para confirmar ou NÃO para parar.",
        opcoes: [{ id: "op:SIM", titulo: "SIM" }, { id: "op:NÃO", titulo: "NÃO" }],
      },
    });
    expect(res).toEqual({ messageId: "wamid.BTN" });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`https://graph.facebook.com/v24.0/${PNID}/messages`);
    expect(JSON.parse(init.body)).toEqual({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: "5511987654321",
      type: "interactive",
      interactive: {
        type: "button",
        body: { text: "Posso criar?\n\nResponda SIM para confirmar ou NÃO para parar." },
        action: {
          buttons: [
            { type: "reply", reply: { id: "op:SIM", title: "SIM" } },
            { type: "reply", reply: { id: "op:NÃO", title: "NÃO" } },
          ],
        },
      },
      context: { message_id: "wamid.Q" },
    });
  });

  it("sendInteractive Flow: type flow, navigate, tela e data pré-preenchidos, corpo e cta cortados", async () => {
    fetchMock.mockResolvedValue(json(200, { messages: [{ id: "wamid.FLW" }] }));
    const res = await sendInteractive({
      to: "5511987654321",
      quoteMessageId: "wamid.Q",
      interativo: {
        tipo: "flow",
        flowId: "FLOW123",
        screen: "PARTE_1",
        data: { compradores_0__nome: "Maria Souza" },
        corpo: "x".repeat(1100),
        cta: "Revisar a proposta inteira agora mesmo",
        flowToken: "fv2:partes:NONCE",
      },
    });
    expect(res).toEqual({ messageId: "wamid.FLW" });
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.type).toBe("interactive");
    expect(body.context).toEqual({ message_id: "wamid.Q" });
    expect(body.interactive.type).toBe("flow");
    expect(body.interactive.body.text).toHaveLength(1024);
    expect(body.interactive.action.name).toBe("flow");
    const par = body.interactive.action.parameters;
    expect(par.flow_message_version).toBe("3");
    expect(par.flow_id).toBe("FLOW123");
    expect(par.flow_cta.length).toBeLessThanOrEqual(30);
    expect(par.flow_token).toBe("fv2:partes:NONCE");
    expect(par.flow_action).toBe("navigate");
    expect(par.flow_action_payload).toEqual({ screen: "PARTE_1", data: { compradores_0__nome: "Maria Souza" } });
  });

  it("sendInteractive lista: uma seção, descrição só quando existe, sem citação se não pedida", async () => {
    fetchMock.mockResolvedValue(json(200, { messages: [{ id: "wamid.LST" }] }));
    await sendInteractive({
      to: "5511987654321",
      interativo: {
        tipo: "lista",
        corpo: "Qual etapa?",
        botao: "Ver opções",
        opcoes: [{ id: "op:0", titulo: "Todas as etapas" }, { id: "op:1", titulo: "Em contr…", descricao: "Em contrato longo" }],
      },
    });
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.context).toBeUndefined();
    expect(body.interactive).toEqual({
      type: "list",
      body: { text: "Qual etapa?" },
      action: {
        button: "Ver opções",
        sections: [{ rows: [{ id: "op:0", title: "Todas as etapas" }, { id: "op:1", title: "Em contr…", description: "Em contrato longo" }] }],
      },
    });
  });

  it("sendInteractive botões com imagemUrl: header image com o link", async () => {
    fetchMock.mockResolvedValue(json(200, { messages: [{ id: "wamid.IMG" }] }));
    await sendInteractive({
      to: "5511987654321",
      interativo: {
        tipo: "botoes",
        corpo: "Contrato assinado",
        imagemUrl: "https://app.exemplo.com/og/marco?t=abc",
        opcoes: [{ id: "av:r1:abrir", titulo: "Abrir negócio" }],
      },
    });
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.interactive.header).toEqual({
      type: "image",
      image: { link: "https://app.exemplo.com/og/marco?t=abc" },
    });
    expect(body.interactive.type).toBe("button");
  });

  it("sendInteractive botões sem imagemUrl: nenhum header", async () => {
    fetchMock.mockResolvedValue(json(200, { messages: [{ id: "wamid.NOIMG" }] }));
    await sendInteractive({
      to: "5511987654321",
      interativo: { tipo: "botoes", corpo: "x", opcoes: [{ id: "op:SIM", titulo: "SIM" }] },
    });
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.interactive.header).toBeUndefined();
  });

  it("sendReaction: type reaction com message_id e emoji", async () => {
    fetchMock.mockResolvedValue(json(200, { messages: [{ id: "wamid.REA" }] }));
    await sendReaction({ to: "5511987654321", messageId: "wamid.IN9", emoji: "✅" });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`https://graph.facebook.com/v24.0/${PNID}/messages`);
    expect(JSON.parse(init.body)).toEqual({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: "5511987654321",
      type: "reaction",
      reaction: { message_id: "wamid.IN9", emoji: "✅" },
    });
  });

  it("meta sendDocument faz upload e depois envia a mensagem document com o id", async () => {
    vi.stubEnv("CONTRACTMAKER_API_URL", "https://imobpro.ia.br");
    const link = "https://imobpro.ia.br/api/public/max-documento?t=abcdefgh12345678.assinatura";
    const pdf = new Uint8Array([0x25, 0x50, 0x44, 0x46, 1, 2, 3]);
    fetchMock
      .mockResolvedValueOnce(new Response(pdf, { status: 200, headers: { "content-length": String(pdf.length) } }))
      .mockResolvedValueOnce(json(200, { id: "MEDIA-77" }))
      .mockResolvedValueOnce(json(200, { messages: [{ id: "wamid.DOC" }] }));

    const res = await sendDocument({
      to: "5511987654321",
      url: link,
      filename: "../../Contrato Final.pdf",
      mime: "application/pdf",
      caption: "Contrato Final (versão 2)",
      quoteMessageId: "wamid.Q",
    });
    expect(res).toEqual({ messageId: "wamid.DOC" });
    expect(fetchMock).toHaveBeenCalledTimes(3);

    // 1) o download do CM, sem credencial e sem seguir redirect.
    const [urlDown, down] = fetchMock.mock.calls[0];
    expect(urlDown).toBe(link);
    expect(down.redirect).toBe("error");
    expect(new Headers(down.headers).get("authorization")).toBeNull();

    // 2) o upload multipart: o Content-Type JSON some (o fetch põe o boundary).
    const [urlUp, up] = fetchMock.mock.calls[1];
    expect(urlUp).toBe(`https://graph.facebook.com/v24.0/${PNID}/media`);
    expect(up.method).toBe("POST");
    expect(up.headers.Authorization).toBe("Bearer TOKEN");
    expect(Object.keys(up.headers).map((k) => k.toLowerCase())).not.toContain("content-type");
    expect(up.body).toBeInstanceOf(FormData);
    const form = up.body as FormData;
    expect(form.get("messaging_product")).toBe("whatsapp");
    expect(form.get("type")).toBe("application/pdf");
    const arquivo = form.get("file") as File;
    expect(arquivo.name).toBe("Contrato Final.pdf"); // nomeDeArquivoSeguro: sem ../
    expect(arquivo.type).toBe("application/pdf");
    expect(arquivo.size).toBe(pdf.length);

    // 3) a mensagem, com o id devolvido pelo upload.
    const [urlMsg, msg] = fetchMock.mock.calls[2];
    expect(urlMsg).toBe(`https://graph.facebook.com/v24.0/${PNID}/messages`);
    expect(msg.headers["Content-Type"]).toBe("application/json");
    expect(JSON.parse(msg.body)).toEqual({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: "5511987654321",
      type: "document",
      document: { id: "MEDIA-77", filename: "Contrato Final.pdf", caption: "Contrato Final (versão 2)" },
      context: { message_id: "wamid.Q" },
    });
  });

  describe("imagem avulsa: baixa do CM, sobe em /media e manda por id", () => {
    const link = "https://imobpro.ia.br/api/public/max-documento?t=abcdefgh12345678.assinatura";
    const png = () => new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]), { status: 200, headers: { "content-type": "image/png" } });
    beforeEach(() => vi.stubEnv("CONTRACTMAKER_API_URL", "https://imobpro.ia.br"));

    it("download, upload multipart e mensagem type image com o id, legenda e citação", async () => {
      fetchMock
        .mockResolvedValueOnce(png())
        .mockResolvedValueOnce(json(200, { id: "MEDIA-IMG" }))
        .mockResolvedValueOnce(json(200, { messages: [{ id: "wamid.IMG" }] }));
      const res = await sendImage({ to: "5511987654321", url: link, legenda: "Story", quoteMessageId: "wamid.Q" });
      expect(res).toEqual({ messageId: "wamid.IMG" });
      expect(fetchMock).toHaveBeenCalledTimes(3);
      const [urlDown, down] = fetchMock.mock.calls[0];
      expect(urlDown).toBe(link);
      expect(down.redirect).toBe("error");
      expect(new Headers(down.headers).get("authorization")).toBeNull();
      const [urlUp, up] = fetchMock.mock.calls[1];
      expect(urlUp).toBe(`https://graph.facebook.com/v24.0/${PNID}/media`);
      const form = up.body as FormData;
      expect(form.get("type")).toBe("image/png");
      expect((form.get("file") as File).name).toBe("imagem.png");
      const [urlMsg, msg] = fetchMock.mock.calls[2];
      expect(urlMsg).toBe(`https://graph.facebook.com/v24.0/${PNID}/messages`);
      expect(JSON.parse(msg.body)).toEqual({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: "5511987654321",
        type: "image",
        image: { id: "MEDIA-IMG", caption: "Story" },
        context: { message_id: "wamid.Q" },
      });
    });

    it("sem legenda não manda caption; jpeg com charset é aceito", async () => {
      fetchMock
        .mockResolvedValueOnce(new Response(new Uint8Array([0xff, 0xd8, 1]), { status: 200, headers: { "content-type": "Image/JPEG; charset=binary" } }))
        .mockResolvedValueOnce(json(200, { id: "M2" }))
        .mockResolvedValueOnce(json(200, { messages: [{ id: "wamid.IMG2" }] }));
      await sendImage({ to: "5511987654321", url: link });
      expect(JSON.parse(fetchMock.mock.calls[2][1].body).image).toEqual({ id: "M2" });
      expect(((fetchMock.mock.calls[1][1].body as FormData).get("file") as File).name).toBe("imagem.jpg");
    });

    it.each([
      ["content-type que não é jpeg/png", () => new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { "content-type": "image/webp" } })],
      ["sem content-type", () => new Response(new Uint8Array([1, 2, 3]), { status: 200 })],
      ["HTTP 404 do CM", () => new Response("nope", { status: 404, headers: { "content-type": "image/png" } })],
      ["corpo vazio", () => new Response(new Uint8Array([]), { status: 200, headers: { "content-type": "image/png" } })],
      ["mais de 5 MB (content-length)", () => new Response(new Uint8Array([1]), { status: 200, headers: { "content-type": "image/png", "content-length": String(5 * 1024 * 1024 + 1) } })],
      ["mais de 5 MB (corpo sem content-length)", () => new Response(new Uint8Array(5 * 1024 * 1024 + 1), { status: 200, headers: { "content-type": "image/jpeg" } })],
    ])("%s: fallback, sem upload nem mensagem", async (_n, resposta) => {
      fetchMock.mockResolvedValueOnce(resposta());
      expect(await sendImage({ to: "5511987654321", url: link })).toEqual({ fallback: "link" });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("redirect (o fetch lança) e URL fora da lista do CM: fallback sem enviar nada", async () => {
      fetchMock.mockRejectedValueOnce(new TypeError("redirect mode is set to error"));
      expect(await sendImage({ to: "5511987654321", url: link })).toEqual({ fallback: "link" });
      fetchMock.mockClear();
      expect(
        await sendImage({ to: "5511987654321", url: "https://evil.example/api/public/max-documento?t=abcdefgh12345678.assinatura" })
      ).toEqual({ fallback: "link" });
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("sem tempo no turno (prazo vencido): fallback sem rede", async () => {
      expect(await sendImage({ to: "5511987654321", url: link, prazoFinalMs: Date.now() + 500 })).toEqual({ fallback: "link" });
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("a Meta recusar o upload lança (quem chama cai no texto) e nenhuma mensagem sai", async () => {
      fetchMock.mockResolvedValueOnce(png()).mockResolvedValueOnce(json(400, { error: { message: "bad" } }));
      await expect(sendImage({ to: "5511987654321", url: link })).rejects.toThrow();
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it("upload sem id lança", async () => {
      fetchMock.mockResolvedValueOnce(png()).mockResolvedValueOnce(json(200, {}));
      await expect(sendImage({ to: "5511987654321", url: link })).rejects.toThrow("meta_upload_sem_id");
    });

    it("prepararImagem + enviarImagemPreparada: o preparo não entrega nada", async () => {
      fetchMock.mockResolvedValueOnce(png()).mockResolvedValueOnce(json(200, { id: "MEDIA-9" }));
      const p = await prepararImagem({ to: "5511987654321", url: link, legenda: "x" });
      expect(p).toMatchObject({ mediaId: "MEDIA-9", legenda: "x", to: "5511987654321" });
      expect(fetchMock).toHaveBeenCalledTimes(2);
      fetchMock.mockResolvedValueOnce(json(200, { messages: [{ id: "wamid.P" }] }));
      expect(await enviarImagemPreparada(p as never)).toEqual({ messageId: "wamid.P" });
    });
  });

  it("sendInteractive botões com imagemId: cabeçalho por id (vale mais que o link)", async () => {
    fetchMock.mockResolvedValue(json(200, { messages: [{ id: "wamid.HDR" }] }));
    await sendInteractive({
      to: "5511987654321",
      interativo: { tipo: "botoes", corpo: "x", opcoes: [{ id: "op:1", titulo: "1" }], imagemId: "MEDIA-H", imagemUrl: "https://x.example/a" },
    });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).interactive.header).toEqual({ type: "image", image: { id: "MEDIA-H" } });
  });

  it("sendDocument: o upload sem id da Meta lança (quem chama cai no link)", async () => {
    vi.stubEnv("CONTRACTMAKER_API_URL", "https://imobpro.ia.br");
    fetchMock
      .mockResolvedValueOnce(new Response(new Uint8Array([1, 2, 3]), { status: 200 }))
      .mockResolvedValueOnce(json(200, {}));
    await expect(
      sendDocument({ to: "5511987654321", url: "https://imobpro.ia.br/api/public/max-documento?t=abcdefgh12345678.assinatura", filename: "a.pdf", mime: "application/pdf" })
    ).rejects.toThrow("meta_upload_sem_id");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  describe("markReadTyping", () => {
    it("POST /{pnid}/messages com status=read + typing_indicator e o corpo exato", async () => {
      fetchMock.mockResolvedValue(json(200, { success: true }));
      expect(await markReadTyping("wamid.IN1")).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe(`https://graph.facebook.com/v24.0/${PNID}/messages`);
      expect(init.method).toBe("POST");
      expect(init.headers.Authorization).toBe("Bearer TOKEN");
      expect(init.body).toBe(
        '{"messaging_product":"whatsapp","status":"read","message_id":"wamid.IN1","typing_indicator":{"type":"text"}}'
      );
      expect(init.signal).toBeDefined(); // fetchWithTimeout: mesmo prazo dos outros envios
    });

    it("erro HTTP da Meta: false, sem lançar, e o log não leva token", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      fetchMock.mockResolvedValue(json(400, { error: { code: 100, message: "bad" } }));
      await expect(markReadTyping("wamid.IN2")).resolves.toBe(false);
      const linha = warn.mock.calls.map((c) => String(c[0])).join("\n");
      expect(linha).toContain("meta.typing_falhou");
      expect(linha).not.toContain("TOKEN");
      warn.mockRestore();
    });

    it("rede caindo (fetch rejeita): false, sem lançar", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      fetchMock.mockRejectedValue(new Error("ECONNRESET"));
      await expect(markReadTyping("wamid.IN3")).resolves.toBe(false);
      warn.mockRestore();
    });

    it("env ausente: false, sem lançar e sem chamar a rede", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      vi.stubEnv("META_ACCESS_TOKEN", "");
      await expect(markReadTyping("wamid.IN4")).resolves.toBe(false);
      expect(fetchMock).not.toHaveBeenCalled();
      warn.mockRestore();
    });
  });

  describe("connectionStatus", () => {
    it("CONNECTED é conectado — e qualidade VERMELHA não derruba o canal", async () => {
      fetchMock.mockResolvedValue(json(200, { status: "CONNECTED", quality_rating: "RED", id: PNID }));
      const s = await connectionStatus();
      expect(s.connected).toBe(true);
      expect(s.inoperante).toBeUndefined();
      expect(fetchMock.mock.calls[0][0]).toContain(`/${PNID}?fields=status,quality_rating`);
    });

    it("status diferente de CONNECTED é inoperante por NÚMERO", async () => {
      fetchMock.mockResolvedValue(json(200, { status: "RESTRICTED", quality_rating: "RED" }));
      const s = await connectionStatus();
      expect(s.connected).toBe(false);
      expect(s.inoperante).toMatchObject({ motivo: "numero" });
      expect(s.inoperante?.detalhe).toContain("RESTRICTED");
    });

    it("token recusado é inoperante por CREDENCIAL, não exceção", async () => {
      fetchMock.mockResolvedValue(json(401, { error: { code: 190, message: "expired" } }));
      const s = await connectionStatus();
      expect(s).toMatchObject({ connected: false, inoperante: { motivo: "credencial" } });
    });

    it("5xx e formato desconhecido LANÇAM — 'não consegui perguntar', nunca 'desconectado'", async () => {
      fetchMock.mockResolvedValue(json(500, { error: { code: 1, message: "unknown" } }));
      await expect(connectionStatus()).rejects.toThrow();
      fetchMock.mockResolvedValue(json(200, { id: PNID }));
      await expect(connectionStatus()).rejects.toThrow(/sem campo status/);
    });
  });

  describe("downloadMedia", () => {
    it("dois passos, os dois com o token", async () => {
      fetchMock
        .mockResolvedValueOnce(
          json(200, { url: "https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=1", mime_type: "audio/ogg", file_size: 10, id: "MEDIA1" })
        )
        .mockResolvedValueOnce(new Response(Buffer.from("OGGDATA"), { status: 200, headers: { "content-type": "audio/ogg" } }));
      const r = await downloadMedia("meta:MEDIA1");
      expect(r?.data.toString()).toBe("OGGDATA");
      expect(r?.contentType).toBe("audio/ogg");
      expect(fetchMock.mock.calls[0][0]).toBe("https://graph.facebook.com/v24.0/MEDIA1");
      expect(fetchMock.mock.calls[1][0]).toContain("lookaside.fbsbx.com");
      expect(fetchMock.mock.calls[1][1].headers.Authorization).toBe("Bearer TOKEN");
    });

    it("recusa pelo file_size declarado sem baixar o corpo", async () => {
      fetchMock.mockResolvedValueOnce(json(200, { url: "https://x", file_size: 20 * 1024 * 1024 }));
      expect(await downloadMedia("meta:BIG")).toBeNull();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    // Rodada 1, I3: o ADAPTADOR REAL recusa por tamanho, e o grafo precisa saber o motivo para
    // dizer "grande demais" (e não "tente de novo"). Sem o pedido explícito, `null` como sempre.
    it("com distinguirTamanho: file_size acima do teto vira { erro: 'tamanho' }, sem baixar o corpo", async () => {
      fetchMock.mockResolvedValueOnce(json(200, { url: "https://x", file_size: 20 * 1024 * 1024 }));
      expect(await downloadMedia("meta:BIG", { distinguirTamanho: true })).toEqual({ erro: "tamanho" });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("com distinguirTamanho: corpo acima do teto (sem file_size declarado) vira { erro: 'tamanho' }", async () => {
      fetchMock
        .mockResolvedValueOnce(json(200, { url: "https://lookaside.fbsbx.com/x", mime_type: "application/pdf" }))
        .mockResolvedValueOnce(new Response(Buffer.alloc(MAX_MEDIA_BYTES + 1, 1), { status: 200 }));
      expect(await downloadMedia("meta:GRANDE", { distinguirTamanho: true })).toEqual({ erro: "tamanho" });
    });

    it("sem o pedido, a recusa por tamanho continua null (chamadores antigos intocados)", async () => {
      fetchMock.mockResolvedValueOnce(json(200, { url: "https://x", file_size: 20 * 1024 * 1024 }));
      expect(await downloadMedia("meta:BIG")).toBeNull();
      fetchMock
        .mockResolvedValueOnce(json(200, { url: "https://lookaside.fbsbx.com/x" }))
        .mockResolvedValueOnce(new Response(Buffer.alloc(MAX_MEDIA_BYTES + 1, 1), { status: 200 }));
      expect(await downloadMedia("meta:GRANDE")).toBeNull();
    });

    it("com distinguirTamanho, o que NÃO é tamanho segue null (404, corpo vazio, ref alheia)", async () => {
      fetchMock.mockResolvedValueOnce(json(404, { error: { code: 100 } }));
      expect(await downloadMedia("meta:SUMIU", { distinguirTamanho: true })).toBeNull();
      fetchMock
        .mockResolvedValueOnce(json(200, { url: "https://lookaside.fbsbx.com/x" }))
        .mockResolvedValueOnce(new Response(Buffer.alloc(0), { status: 200 }));
      expect(await downloadMedia("meta:VAZIA", { distinguirTamanho: true })).toBeNull();
      expect(await downloadMedia("zapi:https://x/a.jpg", { distinguirTamanho: true })).toBeNull();
    });

    it("referência que não é da Meta, ou erro, é null — mídia é melhor-esforço", async () => {
      expect(await downloadMedia("https://api.z-api.io/arquivo.ogg")).toBeNull();
      expect(fetchMock).not.toHaveBeenCalled();
      fetchMock.mockResolvedValueOnce(json(404, { error: { code: 100 } }));
      expect(await downloadMedia("meta:SUMIU")).toBeNull();
    });
  });
});
