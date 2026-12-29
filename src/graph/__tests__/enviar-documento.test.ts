import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { VETOR_DOCUMENT_SEND_USER, ORIGEM_DO_VETOR, LINK_DE_DOWNLOAD_DO_CM, TOKEN_DE_DOWNLOAD_DO_CM } from "./documentos-envio-vectors";
import { VETOR_DOCUMENT_LIST_USER } from "./documentos-vectors";
import { INSTRUCAO_DO_ENVIO_FEITO } from "../resposta-do-envio";

/**
 * PR3 do envio de documentos — `enviar_documento` (par do contractmaker, `docs/max.md` §19.5.1).
 *
 * Negado antes do permitido (regra 3): cada trava tem o seu caso de recusa isolado. O verbo só existe
 * para quem a política concede E é usuário da plataforma (o corretor comissionado nunca chega a ele,
 * nem a ferramenta lhe é oferecida).
 *
 * O Max nunca vê id (negócio e documento vão por NÚMERO da lista); o servidor recebe exatamente
 * `{negocio_id, tipo}` (mais `documento_id` no `anexo`) e nada que o modelo inventou. O parse é
 * ESTRITO (R54): item fora do contrato derruba a resposta inteira (`falha_na_consulta`).
 *
 * O arquivo só sai como ANEXO quando o transporte puder (Task 4 liga isso); até lá toda entrega é o
 * link assinado, com o aviso de validade. O link NUNCA é repetido no texto quando há anexo.
 */

vi.mock("@/lib/scope", async (orig) => ({
  ...(await orig<typeof import("@/lib/scope")>()),
  consultarEscopo: vi.fn(),
}));
vi.mock("@/lib/cm", async (orig) => ({
  ...(await orig<typeof import("@/lib/cm")>()),
  fetchProfile: vi.fn(),
  searchKnowledge: vi.fn().mockResolvedValue([]),
  reportUsage: vi.fn().mockResolvedValue(undefined),
  chaveDePolitica: vi.fn().mockResolvedValue("admin"),
}));
vi.mock("@/lib/llm", () => ({ complete: vi.fn(), DEFAULT_MODEL: "openai/gpt-5.4-nano" }));

const { despacharLeituras, autorizarChamada } = await import("../despachante");
const { ferramentasDoTurno, REGISTRO_DE_TOOLS } = await import("../tools");
const documentos = await import("../documentos");
const { lerDocumentoParaEnviar, renderEnvioDeDocumento, transportePodeAnexar, nomeDeArquivoSeguro, TIPOS_DE_ENVIO, CHAVES_DE_ENVIO } = documentos;
const { VERBOS_DE_LEITURA } = await import("../scope-contract");
const { consultarEscopo } = await import("@/lib/scope");
const escopo = vi.mocked(consultarEscopo);

const gerente = { orgId: "org1", orgName: "RE/MAX Trio", kind: "user" as const, userId: "u1", userName: "Marcia" };
const corretor = { orgId: "org1", orgName: "RE/MAX Trio", kind: "broker" as const, splitRecipientId: "sr1", label: "Rui" };

/** Lista vigente: dois negócios (1, 2) e um documento (código `arq-abcd`, do negócio 1) listado antes. */
const mapa = (tipoDoDocumento: "documento" | "negocio" = "documento") => ({
  criadoEm: 1_000,
  turno: "t0",
  itens: [
    { n: 1, tipo: "negocio" as const, id: "negocio-id-1", rotulo: "Um" },
    { n: 2, tipo: "negocio" as const, id: "negocio-id-2", rotulo: "Dois" },
    { n: 3, tipo: tipoDoDocumento as "documento", id: "att-id-3", rotulo: "RG do vendedor.pdf", ref: "arq-abcd", pai: "negocio-id-1" },
  ],
});

/** Um negócio só na conversa: com mais de um e nenhum citado, contrato e certidões perguntam de qual. */
const umNegocio = () => ({ ...mapa(), itens: mapa().itens.filter((i) => i.n !== 2) });

const base = { fromPhone: "+5511999990000", identity: gerente, turno: "t1", agora: 2_000 };
/**
 * O texto da pessoa no turno: a âncora do envio (`ancora-do-envio.ts`) só deixa sair o que o texto aponta, UM documento
 * por vez (fix round 1). Cada chamada leva o texto que pede o seu tipo, para os casos abaixo testarem o resto do caminho.
 */
const textoDoTipo = (tipo: unknown): string =>
  tipo === "anexo" ? "manda o RG"
    // Fix round 2: o texto escolhe entre relatório, ZIP e link; o texto de cada tipo o nomeia.
    : tipo === "certidoes_relatorio" ? "manda o relatório das certidões"
    : tipo === "certidoes_link" ? "manda o link das certidões"
    : typeof tipo === "string" && tipo.startsWith("certidoes_") ? "manda as certidões" : "manda o contrato";
const env = { ...base, oferecidas: ["enviar_documento"], policy: ["document.send"] as never, referencias: umNegocio() };
/** `chamadas` + o `texto` que pede o tipo da chamada. */
const comTexto = (args: Record<string, unknown>) => ({ texto: textoDoTipo(args.tipo), chamadas: [{ name: "enviar_documento", args }] });

const vetor = JSON.parse(VETOR_DOCUMENT_SEND_USER) as { items: Array<Record<string, unknown>> };
const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const itemDoVetor = (sobrescrever: Record<string, unknown> = {}) => ({ ...clone(vetor.items[0]), ...sobrescrever });

/** O texto REAL do envio (com link), do canal do sistema: nunca o que o modelo lê. */
function textoDoEnvio(r: Awaited<ReturnType<typeof despacharLeituras>>): string {
  return r.textosDeEnvio.join("\n\n");
}

function resumoDe(r: Awaited<ReturnType<typeof despacharLeituras>>): string {
  const item = r.resultados[0].items?.[0] as { resumo?: string } | undefined;
  return item?.resumo ?? "";
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("CONTRACTMAKER_API_URL", ORIGEM_DO_VETOR);
  // Estes testes cobrem o envio por LINK (transporte sem anexo); o anexo tem os seus em `transport-documento.test.ts`.
  vi.stubEnv("AGENT_TRANSPORT", "log");
});
afterEach(() => vi.unstubAllEnvs());

function ligar(): void {
  vi.stubEnv("MAX_ROLLOUT_ORGS", JSON.stringify({ org1: ["queries"] }));
  vi.stubEnv("MAX_EXTENDED_QUERIES", "true");
}

/** Um item já LIDO, como o despachante o entrega ao render. */
function lido(sobrescrever: Record<string, unknown> = {}) {
  const item = lerDocumentoParaEnviar({ ...itemDoVetor(), ...sobrescrever });
  if (!item) throw new Error("item de teste fora do contrato");
  return item;
}

describe("enviar_documento — a oferta (negado primeiro)", () => {
  // Esta oferta SÓ prova `ferramentasDoTurno`. A frase "me manda o contrato" passa antes por `pedeAcaoForaDoMax`
  // (recusa fixa de contrato): o caminho completo é provado no grafo, em enviar-documento-no-grafo.test.ts.
  const TEXTO = "manda o PDF do negócio 2";
  const oferta = (identity: typeof gerente | typeof corretor, policy: string[], texto = TEXTO): string[] =>
    ferramentasDoTurno({ policy: policy as never, texto, identity }).entradas.map((e) => e.nome);

  it("capacidade desligada: a ferramenta não aparece", () => {
    ligar();
    expect(oferta(gerente, [])).not.toContain("enviar_documento");
    expect(oferta(gerente, ["deal.list", "deal.detail", "document.list", "contract.status"])).not.toContain("enviar_documento");
  });

  it("corretor (sujeito não usuário) não chega ao verbo: nem oferta, mesmo com a capability na política", () => {
    ligar();
    expect(oferta(corretor, ["document.send"])).not.toContain("enviar_documento");
  });

  it("NEGADO: sem MAX_EXTENDED_QUERIES (nasce desligada) não há oferta", () => {
    expect(oferta(gerente, ["document.send"])).not.toContain("enviar_documento");
  });

  it("NEGADO: frase que não pede para enviar arquivo não a oferece", () => {
    ligar();
    expect(oferta(gerente, ["document.send"], "quais são meus negócios?")).not.toContain("enviar_documento");
    expect(oferta(gerente, ["document.send"], "como está a assinatura?")).not.toContain("enviar_documento");
  });

  it("permitido: usuário + capability + flag + pedido de envio (e a continuação 'manda o 3')", () => {
    ligar();
    expect(oferta(gerente, ["document.send"])).toContain("enviar_documento");
    expect(oferta(gerente, ["document.send"], "me manda as certidões do negócio 1")).toContain("enviar_documento");
    expect(oferta(gerente, ["document.send"], "envia o relatório de certidões")).toContain("enviar_documento");
    expect(oferta(gerente, ["document.send"], "manda o 3")).toContain("enviar_documento");
  });

  it("a tool vem do verbo document.send, o antepenúltimo da lista de verbos (depois dele: `activity.options` e `desempenho.get`), soUsuario, sem produzir lista", () => {
    expect(VERBOS_DE_LEITURA[VERBOS_DE_LEITURA.length - 3]).toBe("document.send");
    const e = REGISTRO_DE_TOOLS.find((x) => x.nome === "enviar_documento");
    expect(e).toMatchObject({ tipo: "leitura", capability: "document.send", verb: "document.send", risco: "nenhum", confirmacao: false, soUsuario: true });
    // Não numera nada: o "n" da lista de negócios continua valendo no turno seguinte.
    expect((e as { refs?: unknown }).refs).toBeUndefined();
  });

  it("o modelo nunca vê id: os parâmetros são `numero`, `tipo` e `documento_ref`", () => {
    const e = REGISTRO_DE_TOOLS.find((x) => x.nome === "enviar_documento");
    const params = e!.def.parameters as { properties: Record<string, { enum?: string[] }>; required: string[] };
    expect(Object.keys(params.properties).sort()).toEqual(["documento_ref", "numero", "tipo"]);
    expect(params.required).toEqual(["numero", "tipo"]);
    expect(params.properties.tipo.enum).toEqual([...TIPOS_DE_ENVIO]);
  });

  it("a descrição diz que o arquivo só vai ao WhatsApp de quem pede e que anexo exige listar antes", () => {
    const e = REGISTRO_DE_TOOLS.find((x) => x.nome === "enviar_documento");
    expect(e!.def.description).toMatch(/pr[óo]pria pessoa|quem pediu|para quem pediu/i);
    expect(e!.def.description).toMatch(/listar_documentos/);
  });

  it("a descrição só autoriza chamar quando a pessoa pediu para receber o arquivo (perguntar é consulta)", () => {
    const e = REGISTRO_DE_TOOLS.find((x) => x.nome === "enviar_documento");
    expect(e!.def.description).toMatch(/s[óo] se a pessoa pediu para mandar o arquivo/i);
    expect(e!.def.description).toMatch(/consulta, use listar_documentos/);
  });
});

describe("enviar_documento — o despachante (negado primeiro)", () => {
  const chamada = (args: Record<string, unknown>) => [{ name: "enviar_documento", args }];

  it("NEGADO: sem a capability a chamada não chega ao servidor", async () => {
    const r = await despacharLeituras({ ...env, policy: ["document.list"] as never, chamadas: chamada({ numero: 1, tipo: "contrato" }) });
    expect(escopo).not.toHaveBeenCalled();
    expect(r.resultados[0].items).toBeNull();
    expect(r.trilha[0].outcome).toBe("capability_negada");
  });

  it("NEGADO: tool não oferecida no turno", async () => {
    const r = await despacharLeituras({ ...env, oferecidas: [], chamadas: chamada({ numero: 1, tipo: "contrato" }) });
    expect(escopo).not.toHaveBeenCalled();
    expect(r.trilha[0].outcome).toBe("nao_oferecida");
  });

  it("corretor (sujeito não usuário) não chega ao verbo: identidade_nao_le, sem consulta", async () => {
    const r = await despacharLeituras({ ...env, identity: corretor, chamadas: chamada({ numero: 1, tipo: "contrato" }) });
    expect(escopo).not.toHaveBeenCalled();
    expect(r.resultados[0].items).toBeNull();
    expect(r.trilha[0].outcome).toBe("identidade_nao_le");
  });

  it("autorizarChamada: usuário passa, corretor é recusado antes da capability", () => {
    const c = { name: "enviar_documento", args: { numero: 1, tipo: "contrato" } };
    expect(autorizarChamada({ chamada: c, oferecidas: ["enviar_documento"], policy: ["document.send"] as never, identity: gerente })).toMatchObject({ ok: true });
    expect(autorizarChamada({ chamada: c, oferecidas: ["enviar_documento"], policy: ["document.send"] as never, identity: corretor })).toMatchObject({ ok: false, motivo: "identidade_nao_le" });
  });

  it.each([
    ["sem número", { tipo: "contrato" }],
    ["número em texto não numérico", { numero: "o mais recente", tipo: "contrato" }],
    ["número fora da lista", { numero: 9, tipo: "contrato" }],
    ["número que é de DOCUMENTO, não de negócio", { numero: 3, tipo: "contrato" }],
    ["id cru passado direto (negocio_id)", { negocio_id: "negocio-id-1", tipo: "contrato" }],
    ["sem tipo", { numero: 1 }],
    ["tipo fora do enum", { numero: 1, tipo: "tudo" }],
    ["tipo em caixa alta", { numero: 1, tipo: "CONTRATO" }],
  ])("NEGADO: %s -> referencia_invalida, sem consulta", async (_t, args) => {
    const r = await despacharLeituras({ ...env, ...comTexto(args) });
    expect(escopo).not.toHaveBeenCalled();
    expect(r.resultados[0].items).toBeNull();
    expect(r.trilha[0].outcome).toBe("referencia_invalida");
  });

  // Contrato do arquivo mudou (rodada 3 de staging): o anexo é apontado pelo CÓDIGO da linha (`documento_ref`),
  // nunca por número. A recusa continua sem consulta e sem item; o desfecho agora é `documento_invalido`, que traz
  // ao modelo os arquivos que podem ser enviados.
  it.each([
    ["anexo sem documento_ref", { numero: 1, tipo: "anexo" }],
    ["anexo com o parâmetro antigo documento_numero (mesmo o número que o mapa tem)", { numero: 1, tipo: "anexo", documento_numero: 3 }],
    ["anexo com código fora da lista", { numero: 1, tipo: "anexo", documento_ref: "arq-zzzz" }],
    ["anexo com número de NEGÓCIO no lugar do código", { numero: 1, tipo: "anexo", documento_ref: 2 }],
    ["anexo com id cru (documento_id)", { numero: 1, tipo: "anexo", documento_id: "att-id-3" }],
    ["anexo com id cru em documento_ref", { numero: 1, tipo: "anexo", documento_ref: "att-id-3" }],
  ])("NEGADO: %s, texto sem arquivo da pasta -> documento_pergunta, sem consulta", async (_t, args) => {
    // Pasta SEM o arquivo pedido (a âncora não acha nada no texto): nada sai, e o modelo recebe a pergunta.
    const r = await despacharLeituras({ ...env, texto: "manda a escritura", chamadas: chamada(args) });
    expect(escopo).not.toHaveBeenCalled();
    expect(r.resultados[0].items).toBeNull();
    expect(r.trilha[0].outcome).toBe("documento_pergunta");
  });

  it.each([
    ["anexo sem documento_ref", { numero: 1, tipo: "anexo" }],
    ["anexo com código fora da lista", { numero: 1, tipo: "anexo", documento_ref: "arq-zzzz" }],
    ["anexo com id cru em documento_ref", { numero: 1, tipo: "anexo", documento_ref: "att-id-3" }],
  ])("%s, mas o texto nomeia o RG: o id que sai é o do MAPA (nunca o que o modelo inventou)", async (_t, args) => {
    escopo.mockResolvedValue({ items: [], truncated: false, motivo: "nao_encontrado" } as never);
    await despacharLeituras({ ...env, ...comTexto(args) });
    expect(escopo.mock.calls[0][0].args).toEqual({ negocio_id: "negocio-id-1", tipo: "anexo", documento_id: "att-id-3" });
  });

  it("NEGADO: código de um item que não é documento (mapa com o código num negócio) -> documento_invalido", async () => {
    const r = await despacharLeituras({ ...env, referencias: mapa("negocio"), chamadas: chamada({ numero: 1, tipo: "anexo", documento_ref: "arq-abcd" }) });
    expect(escopo).not.toHaveBeenCalled();
    expect(r.trilha[0].outcome).toBe("documento_invalido");
  });

  it.each(["contrato", "certidoes_zip", "certidoes_relatorio", "certidoes_link"])("%s com dois negócios e nenhum citado: só o do contexto (aviso, lista aberta) sai; outro pergunta", async (tipo) => {
    const enviar = (numero: unknown, negocioDoContexto: string | null) =>
      despacharLeituras({ ...env, referencias: mapa(), negocioDoContexto, ...comTexto({ numero, tipo }) });
    for (const [numero, contexto] of [[1, null], [1, "negocio-id-2"], [undefined, null], [9, "negocio-id-2"]] as const) {
      const r = await enviar(numero, contexto);
      expect(r.trilha[0].outcome).toBe("documento_pergunta");
      expect(r.resultados[0]).toMatchObject({ pergunta: "qual_negocio", candidatosDeNegocio: [{ n: 1, id: "negocio-id-1" }, { n: 2, id: "negocio-id-2" }] });
    }
    expect(escopo).not.toHaveBeenCalled();
    escopo.mockResolvedValue({ items: [], truncated: false } as never);
    await enviar(2, "negocio-id-2");
    expect(escopo.mock.calls.map((c) => c[0].args)).toEqual([{ negocio_id: "negocio-id-2", tipo }]);
  });

  it("o servidor recebe EXATAMENTE {negocio_id, tipo} e nada que o modelo inventou", async () => {
    escopo.mockResolvedValue(clone({ items: [itemDoVetor()], truncated: false }) as never);
    await despacharLeituras({
      ...env,
      ...comTexto({ numero: 2, tipo: "contrato", mais: true, estado: "x", cursor: "c", limite: 999, proposta_id: "p9", documento_numero: 3, documento_id: "x" }),
      referencias: mapa(), texto: "manda o contrato do negócio 2",
    });
    expect(escopo).toHaveBeenCalledTimes(1);
    expect(escopo.mock.calls[0][0]).toMatchObject({ verb: "document.send" });
    expect(escopo.mock.calls[0][0].args).toEqual({ negocio_id: "negocio-id-2", tipo: "contrato" });
  });

  it.each(["certidoes_zip", "certidoes_relatorio", "certidoes_link"])("tipo %s: o servidor recebe só {negocio_id, tipo}", async (tipo) => {
    escopo.mockResolvedValue({ items: [], truncated: false, motivo: "sem_certidoes" } as never);
    await despacharLeituras({ ...env, ...comTexto({ numero: 1, tipo }) });
    expect(escopo.mock.calls[0][0].args).toEqual({ negocio_id: "negocio-id-1", tipo });
  });

  it("anexo: documento_ref vira documento_id (id vindo da lista), junto do negocio_id do dono do arquivo", async () => {
    escopo.mockResolvedValue({ items: [], truncated: false, motivo: "nao_encontrado" } as never);
    await despacharLeituras({ ...env, ...comTexto({ numero: 1, tipo: "anexo", documento_ref: "arq-abcd" }) });
    expect(escopo.mock.calls[0][0].args).toEqual({ negocio_id: "negocio-id-1", tipo: "anexo", documento_id: "att-id-3" });
  });

  it("vetor do CM: sem transporte de anexo, o resumo traz o link assinado e o aviso de 10 minutos; nenhum anexo", async () => {
    escopo.mockResolvedValue({ items: (JSON.parse(VETOR_DOCUMENT_SEND_USER) as { items: unknown[] }).items, truncated: false } as never);
    const r = await despacharLeituras({ ...env, ...comTexto({ numero: 1, tipo: "contrato" }) });
    expect(r.trilha[0].outcome).toBe("ok");
    const texto = textoDoEnvio(r);
    expect(texto).toContain(`${ORIGEM_DO_VETOR}/api/public/max-documento?t=TOKEN.ASSINATURA`);
    expect(texto).toMatch(/vale por 10 minutos/);
    expect(texto).toContain("Contrato de Compra e Venda.pdf");
    expect(texto).toMatch(/vers[aã]o 2/);
    expect(r.anexos).toEqual([]);
    // O que vai ao modelo é UM marcador marcado como dado de terceiros, SEM link, URL nem token.
    const resumo = resumoDe(r);
    // Round 6 fix: a instrução vai num campo INTERNO à parte do fato (`instrucao_interna`), nunca dentro do `resumo`.
    expect(r.resultados[0].items).toEqual([{ resumo, instrucao_interna: INSTRUCAO_DO_ENVIO_FEITO, _untrusted: true }]);
    expect(resumo).not.toMatch(/não escreva|acrescenta/);
    expect(resumo).toContain("Contrato de Compra e Venda.pdf");
    expect(JSON.stringify(r.resultados)).not.toMatch(/https?:|TOKEN|max-documento|link_assinado/);
  });

  it("motivo sem_versao chega ao render e vira frase em português, sem anexo", async () => {
    escopo.mockResolvedValue({ items: [], truncated: false, motivo: "sem_versao" } as never);
    const r = await despacharLeituras({ ...env, ...comTexto({ numero: 1, tipo: "contrato" }) });
    expect(r.trilha[0].outcome).toBe("ok");
    expect(textoDoEnvio(r)).toMatch(/vers[aã]o do contrato/i);
    expect(textoDoEnvio(r)).not.toMatch(/sem_versao/);
    // O modelo lê só "nada foi enviado", sem o motivo nem pedido de nova tentativa.
    expect(resumoDe(r)).toMatch(/Nada foi enviado/);
    expect(r.anexos).toEqual([]);
  });

  it("items vazio SEM motivo (capacidade off / sujeito não usuário): frase neutra de negado, nunca 'tente de novo'", async () => {
    escopo.mockResolvedValue({ items: [], truncated: false } as never);
    const r = await despacharLeituras({ ...env, ...comTexto({ numero: 1, tipo: "contrato" }) });
    expect(r.trilha[0].outcome).toBe("ok");
    const texto = textoDoEnvio(r);
    expect(texto).toMatch(/n[aã]o encontrei|sem acesso|n[aã]o tem acesso/i);
    expect(texto).not.toMatch(/tente|novamente|mais tarde|instantes/i);
  });

  it("falha do servidor (null) vira falha_na_consulta, nunca lista vazia", async () => {
    escopo.mockResolvedValue(null);
    const r = await despacharLeituras({ ...env, ...comTexto({ numero: 1, tipo: "contrato" }) });
    expect(r.resultados[0].items).toBeNull();
    expect(r.trilha[0].outcome).toBe("falha_na_consulta");
  });

  it("motivo desconhecido do servidor derruba a resposta (fora do contrato)", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    escopo.mockResolvedValue({ items: [], truncated: false, motivo: "inventado" } as never);
    const r = await despacharLeituras({ ...env, ...comTexto({ numero: 1, tipo: "contrato" }) });
    expect(r.resultados[0].items).toBeNull();
    expect(r.trilha[0].outcome).toBe("falha_na_consulta");
  });

  it("motivo junto de item (resposta incoerente) derruba a resposta", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    escopo.mockResolvedValue({ items: [itemDoVetor()], truncated: false, motivo: "sem_versao" } as never);
    const r = await despacharLeituras({ ...env, ...comTexto({ numero: 1, tipo: "contrato" }) });
    expect(r.trilha[0].outcome).toBe("falha_na_consulta");
  });

  it("item de tipo diferente do pedido (pediu contrato, veio anexo) derruba a resposta", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    escopo.mockResolvedValue({ items: [itemDoVetor({ tipo: "anexo", versao: null })], truncated: false } as never);
    const r = await despacharLeituras({ ...env, ...comTexto({ numero: 1, tipo: "contrato" }) });
    expect(r.resultados[0].items).toBeNull();
    expect(r.anexos).toEqual([]);
    expect(r.trilha[0].outcome).toBe("falha_na_consulta");
  });

  it("mais de um item é fora do contrato (o servidor devolve um só)", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    escopo.mockResolvedValue({ items: [itemDoVetor(), itemDoVetor()], truncated: false } as never);
    const r = await despacharLeituras({ ...env, ...comTexto({ numero: 1, tipo: "contrato" }) });
    expect(r.trilha[0].outcome).toBe("falha_na_consulta");
  });
});

describe("enviar_documento — parse estrito do item (R54)", () => {
  it("o vetor do CM é lido, com as chaves na ordem do contrato", () => {
    expect(Object.keys(itemDoVetor())).toEqual([...CHAVES_DE_ENVIO]);
    expect(lerDocumentoParaEnviar(itemDoVetor())).toEqual({
      tipo: "contrato",
      nome: "Contrato de Compra e Venda.pdf",
      mime: "application/pdf",
      tamanhoBytes: 183204,
      versao: 2,
      linkAssinado: `${ORIGEM_DO_VETOR}/api/public/max-documento?t=TOKEN.ASSINATURA`,
      expiraEm: "2026-12-04T12:10:00.000Z",
    });
  });

  it.each([
    ["chave a mais (url de storage)", { url: "https://blob.vercel-storage.com/x.pdf" }],
    ["tipo desconhecido", { tipo: "tudo" }],
    ["nome vazio", { nome: "   " }],
    ["mime que não é texto", { mime: 7 }],
    ["tamanho negativo", { tamanho_bytes: -1 }],
    ["tamanho decimal", { tamanho_bytes: 1.5 }],
    ["tamanho em texto", { tamanho_bytes: "10" }],
    ["versão em item que não é contrato", { tipo: "anexo", versao: 2 }],
    ["versão zero", { versao: 0 }],
    ["expira_em que não é instante", { expira_em: "amanhã" }],
    ["link que é URL de storage (Blob)", { link_assinado: "https://abc.public.blob.vercel-storage.com/max-envio/x.zip" }],
    ["link em http", { link_assinado: `${ORIGEM_DO_VETOR.replace("https", "http")}/api/public/max-documento?t=TOKEN.ASSINATURA` }],
    ["link com credencial", { link_assinado: "https://u:p@app.example.test/api/public/max-documento?t=TOKEN.ASSINATURA" }],
    ["link com porta", { link_assinado: "https://app.example.test:8443/api/public/max-documento?t=TOKEN.ASSINATURA" }],
    ["link com a porta padrão explícita", { link_assinado: "https://app.example.test:443/api/public/max-documento?t=TOKEN.ASSINATURA" }],
    ["forma ANTIGA em path (nunca esteve no ar, sem compatibilidade)", { link_assinado: `${ORIGEM_DO_VETOR}/api/public/max-documento/TOKEN.ASSINATURA` }],
    ["forma antiga em path com o token do CM", { link_assinado: `${ORIGEM_DO_VETOR}/api/public/max-documento/${TOKEN_DE_DOWNLOAD_DO_CM}` }],
    ["parâmetro extra depois do t", { link_assinado: `${ORIGEM_DO_VETOR}/api/public/max-documento?t=TOKEN.ASSINATURA&x=1` }],
    ["parâmetro extra antes do t", { link_assinado: `${ORIGEM_DO_VETOR}/api/public/max-documento?x=1&t=TOKEN.ASSINATURA` }],
    ["t duplicado", { link_assinado: `${ORIGEM_DO_VETOR}/api/public/max-documento?t=TOKEN.ASSINATURA&t=OUTRO.TOKEN12` }],
    ["t ausente (query vazia)", { link_assinado: `${ORIGEM_DO_VETOR}/api/public/max-documento?` }],
    ["sem query nenhuma", { link_assinado: `${ORIGEM_DO_VETOR}/api/public/max-documento` }],
    ["t vazio", { link_assinado: `${ORIGEM_DO_VETOR}/api/public/max-documento?t=` }],
    ["t curto demais", { link_assinado: `${ORIGEM_DO_VETOR}/api/public/max-documento?t=abc.def` }],
    ["t só pontos", { link_assinado: `${ORIGEM_DO_VETOR}/api/public/max-documento?t=........` }],
    ["t com três segmentos", { link_assinado: `${ORIGEM_DO_VETOR}/api/public/max-documento?t=a.b.c` }],
    ["t com três segmentos longos", { link_assinado: `${ORIGEM_DO_VETOR}/api/public/max-documento?t=abcdefgh.ijklmnop.qrstuvwx` }],
    ["t sem o 1º segmento", { link_assinado: `${ORIGEM_DO_VETOR}/api/public/max-documento?t=.abcdefgh` }],
    ["t sem o 2º segmento", { link_assinado: `${ORIGEM_DO_VETOR}/api/public/max-documento?t=abcdefgh.` }],
    ["host com ponto final", { link_assinado: `${ORIGEM_DO_VETOR.replace(/(\/\/[^/]+)/, "$1.")}/api/public/max-documento?t=TOKEN.ASSINATURA` }],
    ["outro nome de parâmetro", { link_assinado: `${ORIGEM_DO_VETOR}/api/public/max-documento?token=TOKEN.ASSINATURA` }],
    ["t com caractere fora do alfabeto", { link_assinado: `${ORIGEM_DO_VETOR}/api/public/max-documento?t=TOKEN.ASSIN%41TURA` }],
    ["fragmento", { link_assinado: `${ORIGEM_DO_VETOR}/api/public/max-documento?t=TOKEN.ASSINATURA#x` }],
    ["fragmento vazio", { link_assinado: `${ORIGEM_DO_VETOR}/api/public/max-documento?t=TOKEN.ASSINATURA#` }],
    ["barra final", { link_assinado: `${ORIGEM_DO_VETOR}/api/public/max-documento/?t=TOKEN.ASSINATURA` }],
    ["caminho que só começa parecido", { link_assinado: `${ORIGEM_DO_VETOR}/api/public/max-documentox?t=TOKEN.ASSINATURA` }],
    ["caminho prefixado", { link_assinado: `${ORIGEM_DO_VETOR}/x/api/public/max-documento?t=TOKEN.ASSINATURA` }],
    ["link de outra rota da plataforma", { link_assinado: `${ORIGEM_DO_VETOR}/deals/x` }],
    ["../ no caminho", { link_assinado: `${ORIGEM_DO_VETOR}/api/public/x/../max-documento?t=TOKEN.ASSINATURA` }],
    ["quebra de linha no meio", { link_assinado: `${ORIGEM_DO_VETOR}/api/public/max-documento?t=TOKEN.ASSINATURA\nhttps://evil.example` }],
    ["quebra de linha no fim", { link_assinado: `${ORIGEM_DO_VETOR}/api/public/max-documento?t=TOKEN.ASSINATURA\n` }],
    ["link relativo", { link_assinado: "/api/public/max-documento?t=TOKEN.ASSINATURA" }],
  ])("fora do contrato: %s", (_t, mudanca) => {
    expect(lerDocumentoParaEnviar({ ...itemDoVetor(), ...mudanca })).toBeNull();
  });

  it("o link EXATO que o CM emite (vetor de paridade) é aceito, com o token inteiro preservado", () => {
    const real = { ...itemDoVetor(), link_assinado: LINK_DE_DOWNLOAD_DO_CM };
    expect(lerDocumentoParaEnviar(real)).toMatchObject({ linkAssinado: LINK_DE_DOWNLOAD_DO_CM });
  });

  it("a origem do link NÃO é fixada na do CONTRACTMAKER_API_URL: o CM usa a URL pública dele (NEXTAUTH_URL), que pode diferir", () => {
    const outra = { ...itemDoVetor(), link_assinado: "https://rede.example.test/api/public/max-documento?t=TOKEN.ASSINATURA" };
    expect(lerDocumentoParaEnviar(outra)).toMatchObject({ linkAssinado: "https://rede.example.test/api/public/max-documento?t=TOKEN.ASSINATURA" });
    // Mas só https e só o caminho do CM: outra rota do mesmo host continua fora.
    expect(lerDocumentoParaEnviar({ ...outra, link_assinado: "https://rede.example.test/qualquer/coisa/TOKEN.ASSINATURA" })).toBeNull();
  });

  it("chave a menos também derruba", () => {
    const { expira_em: _x, ...semExpira } = itemDoVetor();
    expect(lerDocumentoParaEnviar(semExpira)).toBeNull();
    expect(lerDocumentoParaEnviar(null)).toBeNull();
    expect(lerDocumentoParaEnviar([])).toBeNull();
  });

  it("certidoes_link: o link é a página da plataforma (/s/certidoes/<token>), não o do download", () => {
    const ok = { ...itemDoVetor(), tipo: "certidoes_link", mime: "text/uri-list", tamanho_bytes: 0, versao: null, link_assinado: `${ORIGEM_DO_VETOR}/s/certidoes/TOK123` };
    expect(lerDocumentoParaEnviar(ok)).toMatchObject({ tipo: "certidoes_link", tamanhoBytes: 0 });
    expect(lerDocumentoParaEnviar({ ...ok, link_assinado: `${ORIGEM_DO_VETOR}/api/public/max-documento?t=TOKEN.ASSINATURA` })).toBeNull();
    // A página de certidões não aceita query (nem fragmento).
    expect(lerDocumentoParaEnviar({ ...ok, link_assinado: `${ORIGEM_DO_VETOR}/s/certidoes/TOK123?t=TOKEN.ASSINATURA` })).toBeNull();
    expect(lerDocumentoParaEnviar({ ...ok, link_assinado: `${ORIGEM_DO_VETOR}/s/certidoes/TOK123#` })).toBeNull();
    // E o inverso: o download assinado não pode apontar para a página pública.
    expect(lerDocumentoParaEnviar({ ...itemDoVetor(), link_assinado: `${ORIGEM_DO_VETOR}/s/certidoes/TOK123` })).toBeNull();
  });
});

describe("renderEnvioDeDocumento", () => {
  it("renderEnvioDeDocumento com canAnexar=true devolve anexos e texto sem link", () => {
    const item = lido();
    const { texto, anexos } = renderEnvioDeDocumento({ items: [item] }, true);
    expect(anexos).toEqual([
      {
        url: item.linkAssinado,
        nome: "Contrato de Compra e Venda.pdf",
        mime: "application/pdf",
        tamanhoBytes: 183204,
        legenda: "Contrato de Compra e Venda (versão 2)",
      },
    ]);
    // O link vive no anexo, nunca na conversa.
    expect(texto).not.toContain("http");
    expect(texto).not.toContain("max-documento");
    expect(texto).not.toMatch(/vale por 10 minutos/);
    expect(texto).toContain("Contrato de Compra e Venda.pdf");
    expect(texto).toMatch(/vers[aã]o 2/);
  });

  it("com canAnexar=false devolve o link e o aviso \"vale por 10 minutos\"", () => {
    const item = lido();
    const { texto, anexos } = renderEnvioDeDocumento({ items: [item] }, false);
    expect(anexos).toEqual([]);
    expect(texto).toContain(item.linkAssinado);
    expect(texto).toContain("vale por 10 minutos");
    expect(texto).toContain("Contrato de Compra e Venda.pdf");
    // O link aparece UMA vez.
    expect(texto.split(item.linkAssinado)).toHaveLength(2);
  });

  it("anexo acima do teto do canal cai no link, mesmo com canAnexar=true", () => {
    const item = lido({ tamanho_bytes: 25 * 1024 * 1024 + 1 });
    const { texto, anexos } = renderEnvioDeDocumento({ items: [item] }, true);
    expect(anexos).toEqual([]);
    expect(texto).toContain(item.linkAssinado);
    expect(texto).toContain("vale por 10 minutos");
    // Exatamente no teto ainda anexa.
    expect(renderEnvioDeDocumento({ items: [lido({ tamanho_bytes: 25 * 1024 * 1024 })] }, true).anexos).toHaveLength(1);
  });

  it("o teto é MAX_DOCUMENTO_ENVIO_MAX_BYTES (padrão 25 MB), lido a cada chamada", () => {
    vi.stubEnv("MAX_DOCUMENTO_ENVIO_MAX_BYTES", "1000");
    expect(renderEnvioDeDocumento({ items: [lido({ tamanho_bytes: 1001 })] }, true).anexos).toEqual([]);
    expect(renderEnvioDeDocumento({ items: [lido({ tamanho_bytes: 1000 })] }, true).anexos).toHaveLength(1);
    // Valor inválido volta ao padrão.
    vi.stubEnv("MAX_DOCUMENTO_ENVIO_MAX_BYTES", "muito");
    expect(renderEnvioDeDocumento({ items: [lido({ tamanho_bytes: 183204 })] }, true).anexos).toHaveLength(1);
  });

  it("certidoes_link é texto de compartilhamento da plataforma: nunca vira anexo, nem com canAnexar=true", () => {
    const item = lido({ tipo: "certidoes_link", mime: "text/uri-list", tamanho_bytes: 0, versao: null, nome: "Certidões do negócio", link_assinado: `${ORIGEM_DO_VETOR}/s/certidoes/TOK123` });
    for (const canAnexar of [true, false]) {
      const { texto, anexos } = renderEnvioDeDocumento({ items: [item] }, canAnexar);
      expect(anexos).toEqual([]);
      expect(texto).toContain(`${ORIGEM_DO_VETOR}/s/certidoes/TOK123`);
      // O link das certidões tem a validade do próprio link, não os 10 minutos do download.
      expect(texto).not.toMatch(/vale por 10 minutos/);
    }
  });

  it.each([
    ["sem_versao", /vers[aã]o do contrato/i],
    ["sem_certidoes", /certid[oõ]es/i],
    ["sem_link_ativo", /link/i],
    ["limite_excedido", /limite/i],
    ["nao_encontrado", /n[aã]o encontrei|sem acesso/i],
  ] as const)("motivo %s vira frase em português e nenhum anexo", (motivo, esperado) => {
    for (const canAnexar of [true, false]) {
      const { texto, anexos } = renderEnvioDeDocumento({ items: [], motivo }, canAnexar);
      expect(anexos).toEqual([]);
      expect(texto).toMatch(esperado);
      expect(texto).not.toContain(motivo);
      expect(texto).not.toContain("http");
    }
  });

  it("motivo sem_versao vira frase em português e nenhum anexo (com a frase exata)", () => {
    const { texto, anexos } = renderEnvioDeDocumento({ items: [], motivo: "sem_versao" }, true);
    expect(anexos).toEqual([]);
    expect(texto).toBe("Esse negócio ainda não tem uma versão do contrato para enviar.");
  });

  it("items vazio SEM motivo = negado/não encontrado: frase neutra, sem pedir para tentar de novo", () => {
    const { texto, anexos } = renderEnvioDeDocumento({ items: [] }, true);
    expect(anexos).toEqual([]);
    expect(texto).toBe("Não encontrei esse documento, ou você não tem acesso a ele.");
    expect(texto).toBe(renderEnvioDeDocumento({ items: [], motivo: "nao_encontrado" }, true).texto);
  });

  it("nome de arquivo com quebra de linha ou ../ é sanitizado (no texto e no anexo)", () => {
    const sujo = "../../etc/passwd\r\n*Aprovado*‮fdp.exe";
    const item = lido({ nome: sujo });
    for (const canAnexar of [true, false]) {
      const { texto, anexos } = renderEnvioDeDocumento({ items: [item] }, canAnexar);
      const nome = anexos[0]?.nome ?? "";
      for (const campo of canAnexar ? [nome, anexos[0].legenda ?? ""] : []) {
        expect(campo).not.toMatch(/[\r\n‮/\\]/);
        expect(campo).not.toContain("..");
      }
      // Nenhuma quebra de linha forjada pelo nome: o texto tem só as linhas do próprio render.
      expect(texto).not.toContain("..");
      expect(texto).not.toContain("etc/passwd");
      expect(texto).not.toContain("‮");
      expect(texto).not.toMatch(/\r/);
      expect(texto.split("\n").filter((l) => /passwd/.test(l))).toHaveLength(1);
    }
  });

  it("nomeDeArquivoSeguro: só o último trecho, sem controle/bidi/separador/ponto à frente, até 120 caracteres", () => {
    expect(nomeDeArquivoSeguro("../../etc/passwd")).toBe("passwd");
    expect(nomeDeArquivoSeguro("a\\b\\c.pdf")).toBe("c.pdf");
    expect(nomeDeArquivoSeguro("RG\r\ndo vendedor.pdf")).toBe("RG do vendedor.pdf");
    expect(nomeDeArquivoSeguro("‮fdp.exe‬")).toBe("fdp.exe");
    expect(nomeDeArquivoSeguro(".hidden..pdf")).toBe("hidden.pdf");
    expect(nomeDeArquivoSeguro("   ")).toBe("documento");
    expect(nomeDeArquivoSeguro("../")).toBe("documento");
    expect(nomeDeArquivoSeguro("a".repeat(300)).length).toBeLessThanOrEqual(120);
    // Sublinhado e espaço do nome real ficam (é o nome do arquivo que a pessoa vai salvar).
    expect(nomeDeArquivoSeguro("RG_do_vendedor.pdf")).toBe("RG_do_vendedor.pdf");
  });

  it("marcadores de formatação do WhatsApp no nome não forjam negrito no texto", () => {
    const { texto } = renderEnvioDeDocumento({ items: [lido({ nome: "*URGENTE* _x_ ~y~.pdf" })] }, false);
    const linhaDoNome = texto.split("\n").find((l) => /URGENTE/.test(l)) ?? "";
    expect(linhaDoNome).not.toMatch(/[*_~`]/);
  });
});

describe("transporte de anexo (Task 3: só link)", () => {
  it("o catálogo declara timeout de 30 s para document.send, abaixo do teto de 60 s do turno (e 8 s para document.list)", async () => {
    vi.stubEnv("MAX_ROLLOUT_ORGS", JSON.stringify({ org1: ["queries"] }));
    vi.stubEnv("MAX_EXTENDED_QUERIES", "true");
    const { catalog } = await import("@/lib/runtime/catalog");
    const t = (id: string) => catalog("org1").tools.find((x) => x.id === id);
    expect(t("document.send")?.timeoutMs).toBe(30_000);
    expect(t("document.list")?.timeoutMs).toBe(8000);
    vi.unstubAllEnvs();
  });

  it("transportePodeAnexar: só com adapter que anexa (Meta), kill switch desligado e janela de 23 h aberta", () => {
    // Transporte `log` (estes testes) e bridge do Newton não anexam.
    expect(transportePodeAnexar()).toBe(false);
    expect(transportePodeAnexar("+5511999990000")).toBe(false);
    vi.stubEnv("AGENT_TRANSPORT", ""); // sem desvio = perfil padrão, Meta
    expect(transportePodeAnexar("+5511999990000")).toBe(true);
    // Resposta a uma mensagem recente: aberta; a linha da fila de mais de 23 h: fechada.
    expect(transportePodeAnexar("+5511999990000", Date.now() - 60_000)).toBe(true);
    expect(transportePodeAnexar("+5511999990000", Date.now() - 23 * 3600_000 - 1000)).toBe(false);
    vi.stubEnv("MAX_OUTBOUND_KILL", "true");
    expect(transportePodeAnexar("+5511999990000")).toBe(false);
  });
});

describe("listar_documentos — numeração dos documentos só com document.send na política", () => {
  const vetorLista = JSON.parse(VETOR_DOCUMENT_LIST_USER) as { items: unknown[]; truncated: boolean };
  const neg = { ...base, oferecidas: ["listar_documentos"], referencias: mapa("negocio") };

  beforeEach(() => {
    vi.stubEnv("CONTRACTMAKER_API_URL", "https://staging.imobpro.ia.br");
  });

  it("OFF (sem document.send): o resumo e o mapa ficam exatamente como antes", async () => {
    escopo.mockResolvedValue(clone(vetorLista) as never);
    const antes = mapa("negocio");
    const r = await despacharLeituras({ ...neg, policy: ["document.list"] as never, chamadas: [{ name: "listar_documentos", args: { numero: 1 } }] });
    expect(resumoDe(r)).toContain("- RG do vendedor.pdf");
    expect(resumoDe(r)).not.toMatch(/^\d+\. /m);
    expect(r.referencias).toEqual(antes);
  });

  it("ON (com document.send): só o ANEXO ganha código de envio (os contratos saem por tipo), o mapa CONTINUA a lista vigente e guarda o id", async () => {
    escopo.mockResolvedValue(clone(vetorLista) as never);
    const doisNegocios = { ...mapa("negocio"), itens: mapa("negocio").itens.slice(0, 2) };
    const r = await despacharLeituras({ ...neg, referencias: doisNegocios, policy: ["document.list", "document.send"] as never, chamadas: [{ name: "listar_documentos", args: { numero: 1 } }] });
    const resumo = resumoDe(r);
    // Contrato novo (rodada 3): nenhuma linha tem número; o anexo traz UM código opaco depois do nome.
    expect(resumo).toMatch(/^- RG do vendedor\.pdf \[envio: arq-[a-z]{4}\] — Anexo \(rg\)/m);
    expect(resumo).not.toMatch(/^\d+\. /m);
    expect(resumo).toMatch(/^- Contrato de Compra e Venda — Contrato aprovado v2/m);
    expect(resumo).toMatch(/^- Contrato de Compra e Venda — Contrato assinado/m);
    // Os negócios da lista vigente continuam valendo (1 e 2), e o documento entra depois, tipado.
    expect(r.referencias?.itens.map((i) => [i.n, i.tipo, i.id, i.rotulo])).toEqual([
      [1, "negocio", "negocio-id-1", "Um"],
      [2, "negocio", "negocio-id-2", "Dois"],
      [3, "documento", "att-1", "RG do vendedor.pdf"],
    ]);
    // O turno e o instante da lista de negócios continuam os do mapa original (não é lista nova).
    expect(r.referencias?.turno).toBe("t0");
    expect(r.referencias?.criadoEm).toBe(1_000);
    // O id nunca aparece no que o modelo lê.
    expect(JSON.stringify(r.resultados)).not.toContain("att-1");
  });
});

describe("semLinkAssinado / temLinkAssinado — o que nunca vai ao banco nem à auditoria", () => {
  const DOWNLOAD = LINK_DE_DOWNLOAD_DO_CM;
  const CERTIDOES = "https://imobpro.ia.br/s/certidoes/Tok3n_Compartilhamento-Longo9";

  it("troca o link de DOWNLOAD pelo marcador", () => {
    expect(documentos.temLinkAssinado(`Aqui:\n${DOWNLOAD}\nO link vale por 10 minutos.`)).toBe(true);
    expect(documentos.semLinkAssinado(`Aqui:\n${DOWNLOAD}\nO link vale por 10 minutos.`)).toBe(
      "Aqui:\n[link enviado]\nO link vale por 10 minutos."
    );
  });

  it("troca o link de COMPARTILHAMENTO das certidões (bearer de longa duração) pelo marcador; o resto do texto fica", () => {
    const texto = `Link das certidões do negócio:\n${CERTIDOES}\nVálido até 14/12/2026.`;
    expect(documentos.temLinkAssinado(texto)).toBe(true);
    const gravado = documentos.semLinkAssinado(texto);
    expect(gravado).toBe("Link das certidões do negócio:\n[link enviado]\nVálido até 14/12/2026.");
    expect(gravado).not.toContain("Tok3n_Compartilhamento-Longo9");
    expect(gravado).not.toMatch(/\/s\/certidoes\//);
  });

  it("o token do link do CM some INTEIRO do texto gravado (ele está na query); o link completo segue indo à pessoa", () => {
    const enviado = `Aqui está "Contrato.pdf" (versão 2):\n${LINK_DE_DOWNLOAD_DO_CM}\nO link vale por 10 minutos.`;
    const gravado = documentos.semLinkAssinado(enviado);
    expect(gravado).toBe('Aqui está "Contrato.pdf" (versão 2):\n[link enviado]\nO link vale por 10 minutos.');
    for (const pedaco of [TOKEN_DE_DOWNLOAD_DO_CM, TOKEN_DE_DOWNLOAD_DO_CM.split(".")[0]!, TOKEN_DE_DOWNLOAD_DO_CM.split(".")[1]!, "?t=", "max-documento"]) {
      expect(gravado).not.toContain(pedaco);
    }
    // O original (o que vai à pessoa) não foi tocado.
    expect(enviado).toContain(LINK_DE_DOWNLOAD_DO_CM);
  });

  it("cobre a forma nova, a antiga (defesa), pontuação e esquema em maiúsculas; para no espaço", () => {
    const novo = LINK_DE_DOWNLOAD_DO_CM;
    const antigo = `https://imobpro.ia.br/api/public/max-documento/${TOKEN_DE_DOWNLOAD_DO_CM}`;
    for (const [texto, esperado] of [
      [`veja ${novo}.`, "veja [link enviado]"],
      [`veja (${novo}) ok`, "veja ([link enviado] ok"],
      [`veja ${antigo} ok`, "veja [link enviado] ok"],
      [`veja HTTPS://IMOBPRO.IA.BR/API/PUBLIC/MAX-DOCUMENTO?t=${TOKEN_DE_DOWNLOAD_DO_CM} ok`, "veja [link enviado] ok"],
      [`${novo}\n${novo}`, "[link enviado]\n[link enviado]"],
      // Sem esquema: o token na query nunca fica no texto, mesmo se o modelo tirar o `https://`.
      [`veja imobpro.ia.br/api/public/max-documento?t=${TOKEN_DE_DOWNLOAD_DO_CM} ok`, "veja imobpro.ia.br[link enviado] ok"],
    ] as const) {
      const gravado = documentos.semLinkAssinado(texto);
      expect(gravado).toBe(esperado);
      expect(gravado).not.toContain(TOKEN_DE_DOWNLOAD_DO_CM.slice(0, 20));
      expect(documentos.temLinkAssinado(texto)).toBe(true);
    }
  });

  it("texto comum que só cita o nome do caminho, ou um caminho parecido, passa intacto", () => {
    for (const texto of [
      "O endpoint max-documento existe.",
      "Veja https://imobpro.ia.br/api/public/max-documentos/lista",
      "https://imobpro.ia.br/api/public/max-documentox?t=abcdefgh12345678",
      "https://imobpro.ia.br/deals/x?t=abcdefgh12345678",
    ]) {
      expect(documentos.temLinkAssinado(texto)).toBe(false);
      expect(documentos.semLinkAssinado(texto)).toBe(texto);
    }
  });

  it("as duas formas no mesmo texto, em qualquer origem, são trocadas; texto sem link passa intacto", () => {
    const texto = `${DOWNLOAD} e http://staging.exemplo.test/s/certidoes/OutroToken1234 fim`;
    expect(documentos.semLinkAssinado(texto)).toBe("[link enviado] e [link enviado] fim");
    expect(documentos.temLinkAssinado("Sem link nenhum, mas fala em /s/ e certidões.")).toBe(false);
    expect(documentos.semLinkAssinado("Sem link nenhum")).toBe("Sem link nenhum");
  });
});
