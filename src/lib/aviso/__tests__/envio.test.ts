import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { VETOR_DOCUMENT_SEND_USER } from "@/graph/__tests__/documentos-envio-vectors";
import { VETOR_DOCUMENT_LIST_USER } from "@/graph/__tests__/documentos-vectors";
import { ENVIO_NAO_AUTORIZADO } from "@/graph/resposta-do-envio";
import { MARCADOR_LINK_ENVIADO, temLinkAssinado } from "@/graph/documentos";
import { executarEnvioDoAviso, TEXTO_ENVIO_FALHOU } from "../envio";

/**
 * Envio a partir do toque/número do aviso (Newton, "contrato pronto"). `consultar` é o `consultarEscopo` do
 * grafo, aqui de mentira. O parse do item do CM é o ESTRITO do despachante (R54): mesmo contrato, mesmas recusas.
 */

const AGORA = 2_000_000;
const item = (sobrescrever: Record<string, unknown> = {}) => ({ ...(JSON.parse(VETOR_DOCUMENT_SEND_USER) as { items: Record<string, unknown>[] }).items[0], ...sobrescrever });
const lista = JSON.parse(VETOR_DOCUMENT_LIST_USER) as { items: unknown[]; truncated: boolean };

const consultar = vi.fn();

function rodar(over: Partial<Parameters<typeof executarEnvioDoAviso>[0]> = {}) {
  return executarEnvioDoAviso({
    acao: "enviar_contrato",
    kind: "user",
    negocioId: "d1",
    policy: ["document.send", "document.list"],
    consultar,
    fromPhone: "+5511999990000",
    inboundEmMs: Date.now(),
    agora: AGORA,
    turno: "wamid.T1",
    ...over,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  // Transporte que anexa (Meta): o vetor do CM vira anexo, sem o link no texto.
  vi.stubEnv("AGENT_TRANSPORT", "");
  vi.stubEnv("MAX_OUTBOUND_KILL", "");
});
afterEach(() => vi.unstubAllEnvs());

describe('"1": contrato em PDF', () => {
  it("chama document.send só com negocio_id + tipo e devolve anexo + texto do sistema", async () => {
    consultar.mockResolvedValue({ items: [item()], truncated: false });
    const r = await rodar();
    expect(consultar).toHaveBeenCalledTimes(1);
    expect(consultar).toHaveBeenCalledWith("document.send", { negocio_id: "d1", tipo: "contrato" });
    expect(r.anexos).toHaveLength(1);
    expect(r.anexos?.[0]?.url).toContain("/api/public/max-documento?t=");
    expect(r.textosDeEnvio).toHaveLength(1);
    expect(r.evento).toBe("aviso_botao_envio_ok");
    expect(r.fluxo).toBeNull();
  });

  it("o link assinado nunca fica no reply (é o que se grava); só o canal do sistema o tem", async () => {
    consultar.mockResolvedValue({ items: [item()], truncated: false });
    vi.stubEnv("MAX_OUTBOUND_KILL", "true"); // sem anexo: o texto do sistema leva o link
    const r = await rodar();
    expect(r.anexos).toEqual([]);
    expect(r.textosDeEnvio?.[0]).toContain("/api/public/max-documento?t=");
    expect(temLinkAssinado(r.reply)).toBe(false);
    expect(r.reply).toContain(MARCADOR_LINK_ENVIADO);
  });

  it("item de outro tipo que o pedido, chave a mais ou mais de um item: fora do contrato, nada sai", async () => {
    for (const items of [[item({ tipo: "anexo", versao: null })], [{ ...item(), url: "https://x" }], [item(), item()]]) {
      consultar.mockResolvedValue({ items, truncated: false });
      const r = await rodar();
      expect(r.anexos ?? []).toEqual([]);
      expect(r.textosDeEnvio ?? []).toEqual([]);
      expect(r.reply).toBe(TEXTO_ENVIO_FALHOU);
      expect(r.evento).toBe("aviso_botao_envio_falha");
    }
  });

  it("motivo junto de item: fora do contrato", async () => {
    consultar.mockResolvedValue({ items: [item()], truncated: false, motivo: "sem_versao" });
    expect((await rodar()).reply).toBe(TEXTO_ENVIO_FALHOU);
  });
});

describe('"3": certidões em ZIP', () => {
  it("pede tipo certidoes_zip", async () => {
    consultar.mockResolvedValue({
      items: [item({ tipo: "certidoes_zip", nome: "certidoes.zip", mime: "application/zip", versao: null })],
      truncated: false,
    });
    const r = await rodar({ acao: "enviar_certidoes" });
    expect(consultar).toHaveBeenCalledWith("document.send", { negocio_id: "d1", tipo: "certidoes_zip" });
    expect(r.anexos).toHaveLength(1);
    expect(r.evento).toBe("aviso_botao_envio_ok");
  });
});

describe('"2": pasta de documentos', () => {
  it("lista via document.list e deixa os arquivos no mapa de referências (tipo documento, pai = negócio)", async () => {
    consultar.mockResolvedValue(lista);
    const r = await rodar({ acao: "enviar_pasta" });
    expect(consultar).toHaveBeenCalledWith("document.list", { negocio_id: "d1" });
    expect(consultar).not.toHaveBeenCalledWith("document.send", expect.anything());
    expect(r.anexos ?? []).toEqual([]);
    expect(r.textosDeEnvio ?? []).toEqual([]);
    const docs = r.referencias?.itens.filter((i) => i.tipo === "documento") ?? [];
    expect(docs).toHaveLength(1);
    expect(docs[0]).toMatchObject({ id: "att-1", pai: "d1", rotulo: "RG do vendedor.pdf", categoria: "rg" });
    expect(docs[0]?.ref).toMatch(/^arq-[a-z]{4}$/);
    expect(r.referencias?.turno).toBe("wamid.T1");
    // Como o despachante: a pergunta "qual arquivo?" fica em aberto, com os códigos do que foi listado.
    expect(r.envioEmAberto).toEqual({ refs: [docs[0]!.ref], falhas: 0, criadoEm: AGORA });
    expect(r.reply).toMatch(/^- RG do vendedor\.pdf/m);
    // A pessoa lê os nomes, nunca o código nem o id; a pergunta fecha a resposta.
    expect(r.reply).toContain("RG do vendedor.pdf");
    expect(r.reply).not.toMatch(/arq-|att-1/);
    expect(r.reply.trim().endsWith("?")).toBe(true);
    expect(r.evento).toBe("aviso_botao_pasta_ok");
  });

  it("pasta sem anexo: frase fixa e nenhum mapa de arquivos", async () => {
    consultar.mockResolvedValue({ items: [], truncated: false });
    const r = await rodar({ acao: "enviar_pasta" });
    expect(r.reply).toBe("Não encontrei documentos nesse negócio.");
    expect((r.referencias?.itens ?? []).filter((i) => i.tipo === "documento")).toEqual([]);
  });

  it("item fora do contrato derruba a lista inteira", async () => {
    consultar.mockResolvedValue({ items: [{ ...(lista.items[2] as object), url: "https://x" }], truncated: false });
    const r = await rodar({ acao: "enviar_pasta" });
    expect(r.reply).toBe(TEXTO_ENVIO_FALHOU);
    expect(r.referencias).toBeUndefined();
  });

  it("sem document.list na política não consulta", async () => {
    const r = await rodar({ acao: "enviar_pasta", policy: ["document.send"] });
    expect(consultar).not.toHaveBeenCalled();
    expect(r.reply).toBe(ENVIO_NAO_AUTORIZADO);
  });
});

describe("recusas e falhas", () => {
  it("recusa do CM vira a frase do motivo, sem anexo", async () => {
    consultar.mockResolvedValue({ items: [], truncated: false, motivo: "sem_versao" });
    const r = await rodar();
    expect(r.anexos ?? []).toEqual([]);
    expect(r.reply).toBe("Esse negócio ainda não tem uma versão aprovada do contrato para enviar.");
    expect(r.evento).toBe("aviso_botao_envio_recusado");
  });

  it("vazio sem motivo (negado/inexistente) = não encontrei, nunca 'tente de novo'", async () => {
    consultar.mockResolvedValue({ items: [], truncated: false });
    const r = await rodar();
    expect(r.reply).toBe("Não encontrei esse documento, ou você não tem acesso a ele.");
  });

  it("consulta falha (null) ou lança: texto fixo, sem anexo", async () => {
    consultar.mockResolvedValueOnce(null);
    const a = await rodar();
    expect(a.reply).toBe(TEXTO_ENVIO_FALHOU);
    expect(TEXTO_ENVIO_FALHOU).toBe("Não consegui buscar o arquivo agora. Tente de novo em instantes.");
    expect(a.anexos ?? []).toEqual([]);
    consultar.mockRejectedValueOnce(new Error("rede"));
    const b = await rodar();
    expect(b.reply).toBe(TEXTO_ENVIO_FALHOU);
    expect(b.evento).toBe("aviso_botao_envio_falha");
  });

  it("sem document.send na política: não chama o CM", async () => {
    const r = await rodar({ policy: ["document.list"] });
    expect(consultar).not.toHaveBeenCalled();
    expect(r.reply).toBe("Você não tem permissão para receber documentos por aqui.");
    expect(r.evento).toBe("aviso_botao_envio_sem_permissao");
  });
});

describe("rede de segurança da regra 5 (a mesma do despachante)", () => {
  it("item com campo proibido ao broker é descartado e a resposta inteira falha: nada sai", async () => {
    consultar.mockResolvedValue({ items: [item({ titulo: "Venda do João" })], truncated: false });
    const r = await rodar({ kind: "broker" });
    expect(r.reply).toBe(TEXTO_ENVIO_FALHOU);
    expect(r.evento).toBe("aviso_botao_envio_falha");
    expect(r.anexos ?? []).toEqual([]);
    expect(r.textosDeEnvio ?? []).toEqual([]);
  });

  it("na pasta também: item vazado derruba a lista", async () => {
    consultar.mockResolvedValue({ items: [...lista.items, { ...(lista.items[0] as object), cliente: "Maria" }], truncated: false });
    const r = await rodar({ acao: "enviar_pasta", kind: "broker" });
    expect(r.reply).toBe(TEXTO_ENVIO_FALHOU);
    expect(r.evento).toBe("aviso_botao_pasta_falha");
  });

  it("usuário da plataforma: nada é descartado, o envio segue", async () => {
    consultar.mockResolvedValue({ items: [item()], truncated: false });
    expect((await rodar({ kind: "user" })).evento).toBe("aviso_botao_envio_ok");
  });
});
