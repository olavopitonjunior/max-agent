import type { Candidate } from "@/lib/identity";
import { packsDoPerfil, capabilitiesDosPacks, type ToolPack } from "@/packs";

/**
 * Capabilities do Max e a resolução da política efetiva de um sujeito.
 *
 * ── O que este módulo NÃO faz, e é o ponto mais importante dele ────────────
 *
 * **Ele não decide nada.** O `gate` chama `resolverPolitica` uma vez por turn e
 * guarda o resultado em `state.policy`; nenhum call-site consome esse campo
 * ainda. O consumo entra no PR 6, junto com as tools de leitura que a política
 * de fato governa.
 *
 * Isso é deliberado e foi condição de aprovação do PR 4. A regra 2 da
 * governança ("receptor primeiro, inerte") cria uma janela entre o deploy deste
 * repo e o do ImobPro, e nessa janela `politica` chega **ausente** — que por
 * fail-closed significa NENHUMA capability. Se este PR já filtrasse as tools
 * oferecidas pela política, o efeito em produção seria o Max **parar de propor
 * criação de formulário**: `propor_criacao` é a única capability que ele
 * exerce hoje, e ela sumiria em silêncio até o outro lado subir. Regressão, não
 * inércia. O teste `politica ausente NÃO tira propor_criacao` existe para que
 * essa distinção não dependa de alguém lembrar dela.
 *
 * ── Fail-closed é sobre o que a política CONCEDE ──────────────────────────
 *
 * Ausência de política = nenhuma capability (regra 3 da governança).
 *
 * ⚠️ **Desde o PR 2 do plano de 05/10 isto vale também para a ESCRITA.** A
 * `propor_criacao` passou pelo despachante (`despachante.ts`) e exige
 * `form.create` (venda/locação) ou `proposal.create` (proposta). O que tornava
 * isso regressão no PR 4 — nenhuma org conceder `form.create` — deixou de ser
 * verdade: o `POLITICA_PADRAO` do ImobPro concede as duas a todo papel (`"*"`).
 * Perfil indisponível, porém, AGORA tira a criação do turn: fail-closed é o
 * preço aceito de a escrita obedecer à política.
 *
 * ── ⚠️ Duas coisas que quem escrever o PR 6 PRECISA ler antes ─────────────
 *
 * **1. Esta resolução NÃO aplica o RBAC.** A fórmula da spec §3.1 tem quatro
 * termos, e o quarto é "o que o RBAC do ImobPro permite àquele userId". Ele
 * **não é aplicado aqui** e não tem como ser: o RBAC mora no outro servidor.
 * `state.policy` é o teto do que se pode OFERECER, e nada mais. Quem volta a
 * ler este campo não pode concluir que ele já vem cruzado com permissão — o
 * cruzamento acontece no `where` do `scope-query` (PR 5), no ImobPro.
 *
 * **2. Para `kind: "user"` há uma segunda trava; para `kind: "broker"` NÃO
 * HÁ.** Um `SplitRecipient` não tem `User`, logo não tem `EffectivePermissions`
 * e não passa por `dealScopeWhere`/`proposalScopeWhere`. Para ele, o
 * `brokerDefault` (mais o `byRecipient`) é o **único** freio que existe — e o
 * `allow` de um override SOMA ao default, então ele é a única porta pela qual
 * este módulo ALARGA alguma coisa.
 *
 * Isso corrige uma versão anterior deste cabeçalho, que afirmava sem ressalva
 * que "quais linhas voltam continua sendo decidido pelo RBAC". Verdadeiro para
 * usuário, **falso para corretor comissionado** — e a diferença é exatamente
 * onde um erro custa PII de cliente. A projeção por tipo de sujeito (regra 5
 * da governança), entregue no PR 5, é o que cerca esse caso no servidor.
 *
 * ── `role` pode estar arbitrariamente velho ───────────────────────────────
 *
 * Uma versão anterior deste arquivo dizia "até 15 min, o TTL do cache de
 * identidade". **Falso.** Quem já desambiguou de qual imobiliária fala é
 * resolvido pela `phone_org_choice`, que devolve o candidato GRAVADO na hora da
 * escolha e nunca revarre — e aquela tabela não tem TTL, por decisão (é
 * escolha da pessoa, não cache). Duas consequências reais:
 *
 *  - candidato gravado ANTES desta entrega não tem `role` nenhum, e resolve
 *    para `[]` — fail-closed, seguro, e silencioso;
 *  - papel rebaixado continua congelado, então revogar o papel não revoga o
 *    que se oferece.
 *
 * Tolerável hoje **porque nada consome** e porque, para usuário, o servidor
 * ainda estreita. Não é tolerável quando o PR 6 ligar as leituras: ver a dívida
 * nomeada na §6.3 da spec.
 */

/**
 * O catálogo. Capability que não está aqui não existe — nem para conceder, nem
 * para negar.
 *
 * `audio.reply` já entra, embora só o PR 10 vá consumi-la: capability é string
 * gravada em JSON no banco do ImobPro, e declarar o nome antes de precisar dele
 * evita a migração de dado que a renomeação exigiria depois.
 */
export const CAPABILITIES = [
  "deal.list",
  "deal.detail",
  "deal.pending",
  "proposal.list",
  "proposal.detail",
  "proposal.create",
  /**
   * Disparo da proposta para assinatura (05/10/2026, decisão do Olavo). Entra
   * no catálogo ANTES de existir tool que a declare: o ImobPro já a emite no
   * padrão (`POLITICA_PADRAO`), e sem o nome aqui ela seria descartada como
   * desconhecida — o que hoje é inofensivo, mas faria o PR 6 nascer com a
   * política "sem efeito" em produção até alguém lembrar deste arquivo. Mesma
   * posição da lista do ImobPro (`lib/max/capabilities.ts`), que o teste de
   * paridade compara literal a literal.
   */
  "proposal.send",
  /**
   * Excluir proposta pelo Max (decisão do Olavo, 09/10/2026). Capability
   * própria, e não a de enviar: exclusão é definitiva, e a imobiliária pode
   * querer o Max enviando sem excluir. O ImobPro ainda cobra `PROPOSAL_DELETE`
   * do papel. Mesma posição da lista do ImobPro (teste de paridade).
   */
  "proposal.delete",
  "form.create",
  "notify.manual",
  "audio.reply",
  /**
   * Crédito Upestate (M2, 11/10/2026). `credit.read`: `credit.preflight` e
   * `credit.status`; `credit.request`: `lead.upsert` e (M3) `credit.request`.
   * FORA do `POLITICA_PADRAO` do ImobPro: a org liga em `/admin/max`. Mesma
   * posição da lista de lá (teste de paridade).
   */
  "credit.read",
  "credit.request",
  /**
   * Captação pelo Max (P8/P9, 16/10/2026). `captacao.create`: `captacao.options`,
   * `captacao.create` e `captacao.preflight`; `captacao.send`: o envio para
   * assinatura; `captacao.list`: listar e conferir. FORA do `POLITICA_PADRAO`
   * do ImobPro (a org liga em `/admin/max`), e o papel "Max (agente)" não as
   * tem: os verbos rodam com a RBAC do sujeito. Mesma posição da lista de lá
   * (teste de paridade).
   */
  "captacao.create",
  "captacao.send",
  "captacao.list",
  /**
   * Captação v2/PR7 (19/10/2026, par do contractmaker#1863): autorização de
   * reaproveitamento pelo Max. `captacao.autorizacao.pedir`: o corretor pede
   * (verbo `captacao.autorizacao.pedir`). `captacao.autorizacao.decidir`: o
   * gerente lista e decide (verbos `.listar` e `.decidir`). FORA do
   * `POLITICA_PADRAO` do ImobPro (fail-closed; a org liga em `/admin/max`), e
   * o papel "Max (agente)" não as tem. Posições 16 e 17 FIXAS (0-based):
   * mesma posição da lista de lá (teste de paridade).
   */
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
  /**
   * Atividades v2 (22/10/2026, par do contractmaker PR11): criar, comentar, concluir e
   * recusar atividade pelo WhatsApp. Posição 26 (0-based), FIXA. Fora do
   * padrão (`POLITICA_PADRAO`): nasce DESLIGADA, a org liga. A leitura (`activity.list`
   * e `activity.get`) segue na capability que já existia.
   */
  "activity.write",
  /**
   * Modelos autônomos PR 7b (24/10/2026, par do contractmaker): leitura "decisões
   * pendentes da imobiliária" (verbo `template.decisions`). Só User com a área de
   * Modelos; decidir segue na tela. Fora do padrão: nasce DESLIGADA, a org liga.
   * Posição 27 (0-based), FIXA.
   */
  "template.decisions",
  /**
   * Pendências e avisos (24/10/2026, par do contractmaker): `pending.summary` é a
   * leitura "o que tenho pendente" (formulários, propostas e atividades; até 5
   * itens + total exato; o servidor recorta por papel). `prefs.self` deixa o
   * usuário mudar, pela conversa, as PRÓPRIAS preferências de aviso (horário do
   * relatório e antecedência do lembrete). Posições 28 e 29 (0-based), FIXAS,
   * logo após `template.decisions`: mesma posição da lista de lá (teste de paridade).
   * `activity.write` segue como estava.
   */
  "pending.summary",
  "prefs.self",
  "google.calendar.read",
  "google.calendar.write",
  "google.tasks.write",
  /**
   * Avisos da fila do copiloto no `pending.summary` (copiloto 2.8b, 15/11/2026, par do
   * contractmaker#3130): o bloco `avisos` só sai para o papel que a tem. Posição 33
   * (0-based), FIXA, ao FIM, depois de `google.tasks.write`. FORA do `POLITICA_PADRAO`
   * do ImobPro (fail-closed): a org liga em `/admin/max`, e papel com entrada própria
   * não herda o curinga. Sem ela o Max nem pede o bloco.
   */
  "pending.avisos",
  /**
   * PR-O4cat (16/11/2026, par do contractmaker `feat/max-o4cat`): três leituras
   * nascidas reservadas (INERTES, nasce OFF). `certidao.status` (status de certidões,
   * tool `situacao_certidoes`, PR-O4b), `document.list` (documentos do negócio, tool
   * `listar_documentos`, PR-O4c) e `charge.status` (cobranças do negócio, tool
   * `status_cobranca`, PR-O4d, só leitura) já ganharam verbo e tool: hoje nenhuma resta
   * inerte. Seguem fora do padrão e do `brokerDefault` (fail-closed): a org liga em
   * `/admin/max`. Posições 34, 35 e 36 FIXAS (0-based, ao FIM, nesta ordem): mesma
   * posição da lista do ImobPro (teste de paridade).
   */
  "certidao.status",
  "document.list",
  "charge.status",
  /**
   * Leitura de documento pelo Max (15/11/2026, par do contractmaker PR5, max.md
   * §18.13.13): foto/PDF recebido no WhatsApp vai ao servidor, que devolve os
   * campos lidos SUGERIDOS para conferir (verbo `document.read`, nunca grava).
   * Nasce DESLIGADA e FORA do `POLITICA_PADRAO` do ImobPro: a org liga no
   * editor da política. Só para `kind: "user"`: o servidor recusa o corretor
   * comissionado (403 `verbo_requer_sujeito_usuario`) e este módulo nunca a
   * resolve para ele (`SO_USUARIO`), nem por `brokerDefault` nem por
   * `byRecipient.allow`. Posição 37 (0-based), FIXA
   * (renumerada em 17/11/2026: 33 a 36 são da produção: `pending.avisos`,
   * `certidao.status`, `document.list`, `charge.status`); `document.text.edit`
   * é a 38, logo depois.
   */
  "document.read",
  /**
   * Correção de texto do documento por IA (15/11/2026, par do contractmaker #3140, max.md
   * §18.13.14): o corretor pede a mudança de um trecho da proposta ou da captação, vê o
   * antes/depois e só um SIM explícito aplica (verbos `proposal.text.suggest|apply` e
   * `captacao.text.suggest|apply`, TODOS de escrita). Nasce DESLIGADA e FORA do
   * `POLITICA_PADRAO` do ImobPro, e só para `kind: "user"` (`SO_USUARIO`): o corretor
   * comissionado nunca a recebe, nem por `brokerDefault` nem por `byRecipient.allow`.
   * Posição 38 (0-based), FIXA (renumerada em 17/11/2026, depois de `document.read` na 37);
   * `document.send` é a 39, logo depois.
   */
  "document.text.edit",
  /**
   * Envio de documento ao WhatsApp de quem pede (4/12/2026, par do contractmaker, max.md
   * §19.5.1): o contrato aprovado, o ZIP ou o relatório das certidões, o link de compartilhamento
   * das certidões ou um anexo da pasta. Um verbo de LEITURA (`document.send`): o servidor valida
   * escopo e permissão da tela, e devolve um link assinado de 10 minutos; o arquivo só sai para a
   * PRÓPRIA pessoa que pediu. Nasce DESLIGADA e FORA do `POLITICA_PADRAO` do ImobPro, e só para
   * `kind: "user"` (`SO_USUARIO`): o corretor comissionado nunca a recebe, nem por `brokerDefault`
   * nem por `byRecipient.allow`. Posição 39 (0-based), FIXA.
   */
  "document.send",
  /**
   * Desempenho pelo WhatsApp (fatia 6c, 27/12/2026, par do contractmaker `MAX_CAPABILITIES`, max.md
   * §11.9 e §18.15): `desempenho.get` é a leitura das próprias metas, check-ins, combinados do 1:1 e
   * posição no ranking (a lista do time só para quem lidera); as outras quatro são ESCRITAS (responder
   * o check-in, lembrar o check-in de um liderado, agendar 1:1 e marcar combinado como feito), sempre
   * proposta + confirmação humana. Todas nascem DESLIGADAS: FORA do `POLITICA_PADRAO` do ImobPro e do
   * `brokerDefault`, a org liga uma a uma em `/admin/max`, e só para `kind: "user"` (`SO_USUARIO`): o
   * corretor comissionado nunca as recebe. Posições 40, 41, 42, 43 e 44 (0-based), FIXAS, ao FIM,
   * nesta ordem: NUNCA reordenar nem inserir antes.
   */
  "desempenho.get",
  "desempenho.checkin.responder",
  "desempenho.checkin.lembrar",
  "desempenho.um_a_um.agendar",
  "desempenho.combinado.concluir",
] as const;

export type Capability = (typeof CAPABILITIES)[number];

/**
 * O catálogo DESTE deploy: o núcleo (`CAPABILITIES`, espelhado no ImobPro pelo
 * teste de paridade) mais as capabilities que os packs do perfil introduzem,
 * sem repetir. Sem packs, é o núcleo, na mesma ordem.
 */
export function capabilitiesDoDeploy(packs: readonly ToolPack[] = packsDoPerfil()): string[] {
  return [...new Set<string>([...CAPABILITIES, ...capabilitiesDosPacks(packs)])];
}

// Capability de pack é string fora do tipo `Capability` até a Fase 2 tipá-la;
// com os packs vazios de hoje, este conjunto é exatamente o núcleo.
const CATALOGO = new Set<string>(capabilitiesDoDeploy());

/**
 * A política como o ImobPro a emite, em `GET /api/agents/profile`.
 *
 * Todos os campos são opcionais **de propósito**: durante a janela da regra 2 a
 * rota ainda não os devolve, e um parse que exigisse a forma completa
 * transformaria "o emissor ainda não subiu" em erro de turn.
 */
export interface MaxPolicy {
  /** `{ [rolePreset]: Capability[] }` — papel ausente = nenhuma (fail-closed). */
  byRole?: Record<string, string[]> | null;
  /** `{ [splitRecipientId]: { allow?, deny? } }`. `deny` vence sempre. */
  byRecipient?: Record<string, { allow?: string[]; deny?: string[] }> | null;
  /** Preset de quem é corretor comissionado sem override. Fail-closed. */
  brokerDefault?: string[] | null;
}

/**
 * Capabilities que só um USUÁRIO da plataforma pode ter. O corretor comissionado
 * não passa pelo RBAC do servidor, e estas leem documento de cliente: o `allow`
 * de um override ou o `brokerDefault` as listarem não as concede a ele. O
 * servidor também recusa; esta é a segunda trava, do lado que oferece.
 */
const SO_USUARIO: ReadonlySet<Capability> = new Set<Capability>([
  "document.read",
  "document.text.edit",
  "document.send",
  "desempenho.get",
  "desempenho.checkin.responder",
  "desempenho.checkin.lembrar",
  "desempenho.um_a_um.agendar",
  "desempenho.combinado.concluir",
]);

/**
 * Capability desconhecida é IGNORADA, não é erro.
 *
 * Um rollback de código para uma versão com catálogo menor não pode quebrar a
 * política que uma versão mais nova gravou — ela simplesmente concede menos.
 * Erro aqui transformaria rollback em indisponibilidade.
 */
function apenasConhecidas(lista: unknown): Capability[] {
  // `Array.isArray` e não `?? []`: `maxPolicy` chega de `get<T>()` no `cm.ts`,
  // que é um cast NÃO VALIDADO de JSON de rede. Um `byRole: { sales: "x" }`
  // — emissor antigo, linha editada à mão — faria `.filter` lançar dentro do
  // `gate`, que não tem catch, e o turn morreria. O módulo promete o oposto
  // logo acima ("erro aqui transformaria rollback em indisponibilidade"), e a
  // promessa não pode depender de o outro lado estar bem-comportado.
  if (!Array.isArray(lista)) return [];
  return lista.filter((c): c is Capability => typeof c === "string" && CATALOGO.has(c));
}

/**
 * Busca em `byRole` por propriedade PRÓPRIA, dizendo se a chave EXISTE.
 *
 * `politica.byRole["constructor"]` num objeto vindo de JSON.parse devolveria a
 * função do protótipo, não `undefined` — e ela não é array, então o guard acima
 * já a converteria em `[]`. O `hasOwn` torna isso explícito em vez de acidental.
 */
function chaveDoPapel(politica: MaxPolicy, role: string): { presente: boolean; valor: unknown } {
  const mapa = politica.byRole;
  if (!mapa || typeof mapa !== "object") return { presente: false, valor: undefined };
  const presente = Object.hasOwn(mapa, role);
  return { presente, valor: presente ? (mapa as Record<string, unknown>)[role] : undefined };
}

/**
 * A chave de papel que vale para qualquer papel sem entrada própria.
 *
 * Um papel cuja chave de política fosse o próprio `"*"` leria `byRole["*"]`
 * pelo caminho explícito — o mesmo valor que o curinga daria. Os dois
 * caminhos colapsam; não há dupla leitura nem atalho.
 */
export const CURINGA = "*";

/**
 * A política efetiva deste sujeito nesta org.
 *
 * Resolvida UMA vez por turn, no `gate`. Resolver por chamada de tool
 * multiplicaria round-trips dentro do laço do PR 6.
 *
 * `politica` ausente/nula → `[]`. É o caso da janela de deploy e o caso do
 * tenant que nunca configurou nada — os dois querem a mesma resposta.
 */
export function resolverPolitica(params: {
  politica: MaxPolicy | null | undefined;
  sujeito: Candidate;
  /**
   * A **chave de política** deste sujeito, resolvida no servidor
   * (`GET /api/agents/user-scope`) e buscada por turn.
   *
   * Deixou de ter default. Antes ela caía no `role` do próprio candidato — e
   * aquele candidato é gravado na `phone_org_choice`, que não tem TTL: o papel
   * congelava na hora da pergunta de desambiguação, e papel customizado virava
   * o literal `"custom"` para todo mundo do tenant. Ver o aviso no
   * `UserCandidate`.
   *
   * `null` é resultado NORMAL e fail-closed — telefone que não resolve, org
   * fora do ar, membership degenerada. Resolve para NENHUMA capability, nunca
   * para um default: adivinhar aqui seria a política ALARGANDO.
   *
   * Ignorado quando `sujeito.kind === "broker"`, que não tem papel.
   */
  role: string | null;
}): Capability[] {
  const { politica, sujeito } = params;
  if (!politica) return [];

  if (sujeito.kind === "broker") {
    const base = apenasConhecidas(politica.brokerDefault);
    const mapa = politica.byRecipient;
    const over =
      mapa && typeof mapa === "object" && Object.hasOwn(mapa, sujeito.splitRecipientId)
        ? mapa[sujeito.splitRecipientId]
        : undefined;
    return aplicarOverride(base, over).filter((c) => !SO_USUARIO.has(c));
  }

  // Sem chave de papel (telefone que não resolve, membership degenerada) é
  // NENHUMA — nem o curinga. O curinga é para quem é membro e tem papel.
  const role = params.role?.trim();
  if (!role) return [];

  /**
   * Chave explícita vence — inclusive `[]`, que é a org dizendo "este papel
   * não". Só quando o papel NÃO tem entrada própria vale o curinga `"*"`.
   *
   * Por que o curinga existe (2026-09-22, decisão do Olavo): o padrão de
   * leituras vale para "usuário da plataforma, qualquer papel". Papel
   * customizado chega como `custom:<CustomRole.id>` — um id por org —, e um
   * padrão que enumerasse chaves nunca o alcançaria: justamente o estagiário
   * e o diretor da casa ficariam sem nada. `"*"` é a forma de dizer "qualquer
   * papel" sem conhecer os ids.
   *
   * Não é a política ALARGANDO por adivinhação: o `"*"` só existe se quem
   * emite a política o escreveu. Ausente, o comportamento é o de antes.
   */
  // UMA função de checagem (hasOwn em mapa válido) para os dois lookups: duas
  // cópias do mesmo guard divergiriam no primeiro ajuste, e a divergência aqui
  // é a política alargando por acidente.
  const propria = chaveDoPapel(politica, role);
  if (propria.presente) return apenasConhecidas(propria.valor);
  return apenasConhecidas(chaveDoPapel(politica, CURINGA).valor);
}


/**
 * `deny` vence `allow` — sempre, e sem exceção configurável.
 *
 * Uma negação que pudesse ser revertida por uma concessão em outro nível
 * obrigaria quem lê a política a simular a ordem de avaliação para saber o que
 * ela faz. Com `deny` soberano, a resposta a "esta pessoa pode?" é uma busca,
 * não uma simulação.
 */
function aplicarOverride(
  base: Capability[],
  over: { allow?: string[]; deny?: string[] } | undefined
): Capability[] {
  if (!over) return base;
  if (!over || typeof over !== "object") return base;
  const deny = new Set(apenasConhecidas(over.deny));
  const comAllow = new Set([...base, ...apenasConhecidas(over.allow)]);
  return [...comAllow].filter((c) => !deny.has(c));
}

/** Açúcar de leitura para os call-sites do PR 6. */
export function permite(policy: Capability[], cap: Capability): boolean {
  return policy.includes(cap);
}
