# Newton: "Contrato pronto" já oferece os documentos — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** quando o escritório parceiro marca "Contrato pronto", o aviso do Newton termina com `*1* Contrato em PDF` / `*2* Documentos da pasta` / `*3* Certidões (ZIP)`, a resposta numérica entrega o arquivo, e por 12 h o texto livre ("manda as certidões") vale para o negócio do aviso.

**Architecture:** o CM passa a montar um `aviso` estruturado para `activity_partner_notice` com o atalho `contrato_pronto`, com 3 ações novas e `alvoId = dealId`, só para quem tem `document.send` na política. O motor rende as 3 ações no modo numerado. O roteador de aviso (`av:`) ganha o canal de anexo que hoje só o despachante tem, reaproveitando o parse e o render do envio. O foco de 12 h é derivado sem estado a partir da outbox e entra como uma referência sintética de negócio.

**Tech Stack:** CM = Next.js/Prisma/vitest (`~/dev/contractmaker`, pnpm). Motor = Node/LangGraph/vitest (`~/dev/imobpro/max-agent`). Ambos partem de `origin/staging`.

**Spec:** `docs/superpowers/specs/2026-12-15-newton-contrato-pronto-documentos-design.md` (max-agent, commit f3e3790).

## Global Constraints

- Só o perfil Newton (Newcore). No Max/RE-MAX o texto e o comportamento ficam byte a byte iguais.
- Rótulos exatos: `Contrato em PDF`, `Documentos da pasta`, `Certidões (ZIP)`. Uma ação por linha, no formato numerado que já existe (`*1* …`).
- Mapeamento: `enviar_contrato` → `document.send` `tipo: "contrato"`; `enviar_certidoes` → `tipo: "certidoes_zip"`; `enviar_pasta` → `document.list` (lista a pasta e pergunta qual arquivo).
- As ações só entram no aviso quando a política efetiva do destinatário tem `document.send`. O motor confere `document.send` de novo na política do turno.
- Números valem só até a primeira resposta (`houveRespostaDepois`, que já existe) e por no máximo 12 h (`NUMERO_VALIDADE_MS`). O foco do texto livre vale 12 h (`FOCO_DO_AVISO_MS = 12 * 60 * 60 * 1000`) e é trocado por um aviso de contrato pronto mais novo.
- O escopo nunca alarga: o CM continua conferindo o negócio e a permissão de exportar de cada tipo em `document.send`. O motor nunca manda id cru que não veio do aviso.
- Gerente/admin recebem as ações SÓ neste aviso (exceção à regra "equipe = nível A só com abrir").
- Na janela de deploy, o PR do CM sai antes. Ação desconhecida no motor antigo precisa cair fora sem quebrar o aviso, o que é provado por teste na Task 4.
- Testes do CM em fila: `~/.claude/bin/vitest-fila.sh run <caminho>`.

## Review Focus

1. **"1" depois de outra conversa.** A Adélia recebe o aviso, conversa sobre outro negócio e depois digita "1". Nada é enviado; o "1" segue como mensagem normal. Coberto pelo teste `numero vencido por resposta posterior` na Task 5.
2. **Pessoa sem `document.send` responde "manda o contrato".** O foco do aviso NÃO é injetado e o modelo não recebe a referência sintética. Teste `sem document.send não há foco` na Task 7.
3. **Aviso de outro tipo mais recente que o de contrato pronto.** O "1" casa com o aviso mais recente (regra que já existe). O foco do texto livre continua no contrato pronto, porque a consulta filtra pelas ações de envio. Teste `foco ignora aviso de outro tipo` na Task 7.
4. **CM recusa o envio** (`nao_encontrado`, `sem_versao`, `sem_certidoes`). A pessoa lê a frase curta de motivo que já existe em `renderEnvioDeDocumento` e nunca vê um erro técnico. Teste `recusa do CM vira frase` na Task 5.
5. **Destinatário removido da org entre o aviso e o "1".** O `document.send` falha no CM (membership) e o motor mostra a frase de falha, sem anexo. Teste `consulta falha → texto sem anexo` na Task 5.

---

## PR 1 — CM (`~/dev/contractmaker`, branch `feat/aviso-contrato-pronto-documentos` a partir de `origin/staging`)

### Task 1: Ações de envio no contrato `aviso` (CM)

**Files:**
- Modify: `apps/web/src/lib/notifications/aviso/tipos.ts` (`ACOES_AVISO`)
- Test: `apps/web/src/lib/notifications/aviso/__tests__/aviso-schema-par.ts` (espelho do schema do motor)

**Interfaces:**
- Produces: `AcaoAviso` passa a incluir `"enviar_contrato" | "enviar_pasta" | "enviar_certidoes"`, nesta ordem, no fim de `ACOES_AVISO`.

- [ ] **Step 1:** No teste do par, acrescente as 3 ações ao espelho e um caso `aceita aviso com as ações de envio`: um aviso nível A com `acoes: [{id:"abrir"},{id:"enviar_contrato",alvoId:"d1"},{id:"enviar_pasta",alvoId:"d1"},{id:"enviar_certidoes",alvoId:"d1"}]` e `forma: "lista"` faz `safeParse(...).success === true`. Note que 4 ações excedem `AVISO_ACOES_BOTOES_MAX=3`, por isso `forma: "lista"`.
- [ ] **Step 2:** `~/.claude/bin/vitest-fila.sh run apps/web/src/lib/notifications/aviso` → FAIL (enum).
- [ ] **Step 3:** Acrescente as 3 ações a `ACOES_AVISO`.
- [ ] **Step 4:** Mesmo comando → PASS.
- [ ] **Step 5:** Commit `feat(aviso): ações de envio de documento no contrato v1`.

### Task 2: `montarAviso` para o aviso "Contrato pronto" do parceiro

**Files:**
- Modify: `apps/web/src/lib/notifications/aviso/montar.ts` (`MontarAvisoParams`, `Definicao`, `DEFINICOES`, regra `equipe`)
- Test: `apps/web/src/lib/notifications/aviso/__tests__/montar.test.ts`

**Interfaces:**
- Consumes: Task 1.
- Produces:
  - `MontarAvisoParams.atalho?: string`, `MontarAvisoParams.dealId?: string`, `MontarAvisoParams.politica: { activityWrite: boolean; documentSend?: boolean }`.
  - `MontarAvisoParams.parceiro?: { quem: string; escritorio: string }`.
  - `Definicao.acoesParaEquipe?: boolean`.
  - `montarAviso({ evento: "activity_partner_notice", atalho: "contrato_pronto", dealId, dealTitle, link, perfil, parceiro, politica })` → `Aviso` com `acoes = [abrir, enviar_contrato, enviar_pasta, enviar_certidoes]` (as 3 últimas com `alvoId: dealId`) e `forma: "lista"`.

- [ ] **Step 1:** Testes:
  - `contrato_pronto com document.send oferece as 3 ações` (perfil `responsavel`): espera os ids acima, `alvoId === "d1"` e o título `"Contrato pronto"`. A frase contém `escritorio` e o nome do negócio.
  - `gerente também recebe as ações neste aviso`: perfil `gerente`, mesmas ações.
  - `sem document.send só abre`: `politica.documentSend` ausente → `acoes` = `[{id:"abrir"}]`.
  - `outro atalho do parceiro não tem definição`: `atalho: "trabalho_concluido"` → `null`.
  - `sem dealId só abre`.
- [ ] **Step 2:** Rode → FAIL.
- [ ] **Step 3:** Defina `activity_partner_notice` em `DEFINICOES`, válida só quando `p.atalho === "contrato_pronto"` (se não, `montarAviso` devolve `null`):
  - `nivel: "A"`, `titulo: "Contrato pronto"`, `rotuloLink: "Abrir o negócio"`, `acoesParaEquipe: true`;
  - `fato`/`frase` com `parceiro.quem` e `parceiro.escritorio`, por exemplo `${quem}, do escritório ${escritorio}, marcou o contrato de *${n}* como pronto.`, usando `dado()` nos três valores.
  - Onde a regra `equipe` corta as ações para `abrir`, pule o corte quando `def.acoesParaEquipe`.
- [ ] **Step 4:** Rode → PASS, e a suíte de `montar` inteira continua verde.
- [ ] **Step 5:** Commit `feat(aviso): aviso estruturado do contrato pronto do parceiro`.

### Task 3: Gravar atalho + aviso por destinatário na notificação do parceiro

**Files:**
- Modify: `apps/web/src/lib/external/notices/notify.ts` (`NoticeNotifyInput.atalho`, `metadata.atalho`, `metadata.aviso` por destinatário)
- Modify: o chamador de `notifyPartnerNotice` que conhece o atalho (procure `notifyPartnerNotice(` em `apps/web/src/lib/external/notices/`) para repassar `atalho`
- Test: `apps/web/src/lib/external/notices/__tests__/notify.test.ts`

**Interfaces:**
- Consumes: `montarAviso` (Task 2); `getMaxPolicy(orgId)` (`lib/max/policy.ts`); `roleKeyPermiteCapability(policy, roleKey, "document.send")` (`lib/max/policy-check.ts`).
- Produces: `Notification.metadata.atalho` (string) e, só no atalho `contrato_pronto`, `metadata.aviso` (o `Aviso` daquela pessoa). `user-channels.ts` já repassa `readAviso(metadata)` ao Max, sem mudança.

- [ ] **Step 1:** Testes, com Prisma/emit mockados como no arquivo atual:
  - `contrato_pronto grava aviso com envio para quem tem document.send`: 2 destinatários, um com papel cuja política tem a capability e outro sem. O primeiro recebe `metadata.aviso.acoes` com `enviar_contrato`; o segundo só `abrir`. Os dois recebem `metadata.atalho === "contrato_pronto"`.
  - `outro atalho não grava aviso`: `metadata.aviso` fica ausente e `maxParams` igual ao de hoje.
  - `falha ao ler política não derruba o envio`: com `getMaxPolicy` lançando, o emit ainda sai sem `aviso`.
- [ ] **Step 2:** Rode → FAIL.
- [ ] **Step 3:** Leia a política uma vez por chamada e os papéis dos ativos numa consulta (`OrgMembership` por `userId in`). Mapeie o papel para o `perfil` (`gerente` → `"gerente"`, `admin`/`owner` → `"admin"`, resto → `"responsavel"`). O link do aviso é o `whatsappLinkUrl` absoluto. `whatsappLinkUrl` e `maxParams` continuam gravados como hoje.
- [ ] **Step 4:** Rode → PASS; depois `pnpm -C apps/web tsc --noEmit` limpo.
- [ ] **Step 5:** Commit `feat(parceiros): contrato pronto leva aviso com envio de documentos`. Abra o PR para `staging` depois do gate do `orchestrator`.

---

## PR 2 — Motor (`max-agent`, branch `feat/newton-contrato-pronto-documentos` a partir de `origin/staging`, que já contém o design)

### Task 4: Ações novas no schema e no modo numerado

**Files:**
- Modify: `src/lib/aviso/schema.ts` (`ACOES_AVISO`), `src/lib/aviso/render.ts` (`ROTULO_NUMERADO`)
- Test: `src/lib/aviso/__tests__/render.test.ts`, `src/lib/aviso/__tests__/schema.test.ts`

**Interfaces:**
- Produces: `ROTULO_NUMERADO.enviar_contrato = "Contrato em PDF"`, `enviar_pasta = "Documentos da pasta"`, `enviar_certidoes = "Certidões (ZIP)"`. `acoesNumeradas(aviso)` devolve as 3, nesta ordem.

- [ ] **Step 1:** Testes:
  - `contrato pronto numera as 3 ações`: o texto rendido contém `*1* Contrato em PDF`, `*2* Documentos da pasta` e `*3* Certidões (ZIP)`, um por linha, e a linha 👉 do link.
  - `ação desconhecida não derruba o aviso` (garantia da janela de deploy): rode o parse do aviso que o `enqueue` usa com `acoes: [{id:"abrir"},{id:"acao_futura"}]`. O aviso inteiro deve virar `undefined` e a linha sair como texto simples (`.catch(undefined)`) sem lançar.
  - Os snapshots de avisos do Max ficam iguais.
- [ ] **Step 2:** `npx vitest run src/lib/aviso` → FAIL.
- [ ] **Step 3:** Acrescente as 3 ações a `ACOES_AVISO` e os 3 rótulos a `ROTULO_NUMERADO`. Atenção: esses rótulos começam com maiúscula, ao contrário dos atuais, porque a spec fixa o texto.
- [ ] **Step 4:** Rode → PASS.
- [ ] **Step 5:** Commit `feat(aviso): rótulos numerados das ações de envio`.

### Task 5: Envio a partir do toque/número do aviso

**Files:**
- Create: `src/lib/aviso/envio.ts`
- Modify: `src/lib/aviso-botao.ts` (desvio para as 3 ações antes de `COM_LINK`/`COM_TRAVA`), `src/lib/atividade-botao.ts` (`RespostaDoBotao` ganha campos opcionais)
- Test: `src/lib/aviso/__tests__/envio.test.ts`, `src/lib/__tests__/aviso-botao.test.ts`

**Interfaces:**
- Consumes: `lerDocumentoParaEnviar`, `lerMotivoSemEnvio`, `renderEnvioDeDocumento`, `transportePodeAnexar` (`src/graph/documentos.ts`); `numerarLista` (`src/graph/referencias.ts`); `consultarEscopo` (passada como dep).
- Produces:
  - `RespostaDoBotao` += `anexos?: AnexoDeSaida[]; textosDeEnvio?: string[]; referencias?: MapaDeReferencias | null`.
  - `executarEnvioDoAviso(p: { acao: "enviar_contrato" | "enviar_pasta" | "enviar_certidoes"; negocioId: string; policy: string[]; consultar: (verb: string, args: Record<string, unknown>) => Promise<ScopeResult | null>; fromPhone: string; inboundEmMs: number; agora: number; turno: string }): Promise<RespostaDoBotao>`.

- [ ] **Step 1:** Testes de `executarEnvioDoAviso`, com `consultar` falso:
  - `"1" manda o contrato`: `consultar("document.send", {negocio_id:"d1", tipo:"contrato"})` devolve 1 item válido. Resultado: `anexos.length === 1`, `textosDeEnvio.length === 1` e `evento === "aviso_botao_envio_ok"`.
  - `"3" manda certidoes_zip`: `tipo` enviado é `"certidoes_zip"`.
  - `"2" lista a pasta`: chama `document.list` com `{negocio_id:"d1"}` e devolve `referencias` com itens `tipo:"documento"` e `pai:"d1"`. O `reply` lista os arquivos e termina perguntando qual mandar. `anexos` vem vazio.
  - `recusa do CM vira frase`: `motivo:"sem_versao"` → `anexos` vazio e `reply` = o texto de motivo de `renderEnvioDeDocumento`.
  - `consulta falha → texto sem anexo`: `consultar` → `null` → `reply === TEXTO_ENVIO_FALHOU` (constante nova: `"Não consegui buscar o arquivo agora. Tente de novo em instantes."`).
  - `sem document.send não envia`: `policy` sem a capability → `consultar` não é chamado e `reply === "Você não tem permissão para receber documentos por aqui."`.
- [ ] **Step 2:** Teste no roteador: `rotearBotaoDeAviso` com payload `av:<row>:enviar_contrato` sobre uma linha cujo `aviso.acoes` tem `enviar_contrato` com `alvoId:"d1"` chama `executarEnvioDoAviso` com `negocioId:"d1"`, tirado da ação gravada e nunca do payload. Na mesma linha, `numero vencido por resposta posterior`: `payloadDoNumero` devolve `null` quando houve inbound depois do envio do aviso. Isso já existe, mas fixe com as ações novas.
- [ ] **Step 3:** Rode → FAIL.
- [ ] **Step 4:** Implemente `envio.ts`, aplicando no item do CM o mesmo parse estrito do despachante (`despachante.ts`, bloco `document.send`). Em `aviso-botao.ts`, desvie as 3 ações para ele. Sem trava `aviso_toque`, porque pedir o PDF duas vezes é legítimo e o CM tem freio de envios por hora.
- [ ] **Step 5:** Rode → PASS.
- [ ] **Step 6:** Commit `feat(aviso): responder ao contrato pronto envia o documento`.

### Task 6: Ligar o anexo do aviso ao turno no grafo

**Files:**
- Modify: `src/graph/graph.ts`, ramo `if (payloadDeAviso)` (~linha 1159)
- Test: `src/graph/__tests__/aviso-envio.graph.test.ts`

**Interfaces:**
- Consumes: `RespostaDoBotao.anexos/textosDeEnvio/referencias` (Task 5).
- Produces: o update do ramo de aviso devolve `anexos`, `textosDeEnvio` e `referencias` quando presentes. O `reply` do turno é `textosDeEnvio.join("\n\n")` quando houver envio. O link real passa pelo mesmo `TURNO_CRU` do despachante: o update atravessa a mesma função de blindagem que os outros nós usam, e o state só guarda `MARCADOR_LINK_ENVIADO`.

- [ ] **Step 1:** Teste de grafo com CM falso, como os testes de envio existentes. Inbound `"1"` depois de um aviso `contrato_pronto` na outbox: a saída do turno tem 1 anexo com a URL real, o checkpoint não tem a URL e `toolLog[0].outcome === "aviso_botao_envio_ok"`.
- [ ] **Step 2:** Rode → FAIL.
- [ ] **Step 3:** No ramo do aviso, crie `ctx.policy` e passe a dep `consultar` (fechando `consultarEscopo` com `orgId/rawPhone/subject`). Espalhe os campos novos no return.
- [ ] **Step 4:** Rode → PASS, e `npx vitest run src/graph` verde.
- [ ] **Step 5:** Commit `feat(graph): anexo no turno do toque de aviso`.

### Task 7: Foco de 12 h do negócio do aviso no texto livre

**Files:**
- Create: `src/lib/aviso/foco.ts`
- Modify: `src/graph/graph.ts` (antes do despachante, só no perfil Newton), `src/graph/prompt.ts` (`buildSystemPrompt` param `focoDoAviso`)
- Test: `src/lib/aviso/__tests__/foco.test.ts`, `src/graph/__tests__/aviso-foco.graph.test.ts`

**Interfaces:**
- Produces:
  - `FOCO_DO_AVISO_MS = 12 * 60 * 60 * 1000`.
  - `focoDoContratoPronto(phone: string, agora: number, dados?: { ultimo(phone: string, desde: Date): Promise<{ id: string; aviso: Aviso | null; title: string } | null> }): Promise<{ negocioId: string; rotulo: string } | null>`. A consulta padrão é: `outbox WHERE phone=$1 AND status='sent' AND sent_at >= $2 AND aviso->'acoes' @> '[{"id":"enviar_contrato"}]' ORDER BY sent_at DESC LIMIT 1`. `negocioId` = `alvoId` de `enviar_contrato`; `rotulo` = `aviso.negocio ?? title`.
  - `comFocoDoAviso(mapa: MapaDeReferencias | null, foco: { negocioId: string; rotulo: string }, agora: number, turno: string): { mapa: MapaDeReferencias; n: number }`. Se o negócio já está no mapa válido, devolve o `n` dele. Se não, acrescenta como item `tipo:"negocio"` com o próximo `n` (`acrescentarReferencias`) ou cria o mapa com `n = 1` quando não há mapa válido.
  - `buildSystemPrompt({..., focoDoAviso?: { rotulo: string; n: number } | null })` acrescenta na parte variável do turno, fora do bloco estável: `Negócio do último aviso de contrato pronto: <rotulo> (número <n>). Pedido de documento sem negócio citado é deste.`
- [ ] **Step 1:** Testes de `foco.ts`:
  - `foco vale 1 h depois e após 3 turnos`: o aviso tem 1 h, há inbounds depois e o resultado é `{negocioId:"d1"}`.
  - `foco expira em 12 h`: aviso com 13 h → `null`.
  - `aviso mais novo troca o foco`: a consulta já ordena, então teste com o falso devolvendo o mais novo.
  - `foco ignora aviso de outro tipo`: aviso sem `enviar_contrato` não conta (é o filtro da consulta; teste o SQL com o banco de teste, se o repo tiver, senão o falso).
  - `comFocoDoAviso` não duplica um negócio já listado e numera o próximo.
- [ ] **Step 2:** Teste de grafo:
  - `"manda as certidões"` sem código, 1 h depois do aviso → o despachante chama `document.send` com `negocio_id:"d1"` e `tipo:"certidoes_zip"`;
  - `sem document.send não há foco`: `focoDoContratoPronto` não é chamado e não aparece linha no prompt;
  - `outro código vence`: com `"manda o contrato do 21663"`, o negócio citado vence via `negocioDoTextoPeloNome`, que já existe.
- [ ] **Step 3:** Rode → FAIL.
- [ ] **Step 4:** Implemente. No grafo, calcule o foco uma vez por turno, só se `perfil === "newton"`, `policy` tem `document.send` e o turno não é de fluxo determinístico. Passe o mapa resultante ao despachante e ao prompt. Grave `referencias` no state apenas se o turno realmente usou a referência sintética. Se não usou, o mapa sintético não substitui a última lista da pessoa.
- [ ] **Step 5:** Rode → PASS; depois `npx vitest run` inteiro e `npx tsc --noEmit` limpos. Os snapshots do Max ficam sem diff.
- [ ] **Step 6:** Commit `feat(newton): foco de 12h no negócio do contrato pronto`. Abra o PR para `staging` depois do gate do `orchestrator`.

### Task 8: Aceite

- [ ] Staging: com o CM PR 1 e o motor PR 2 em staging, marque "Contrato pronto" num negócio TESTE da Newcore pelo portal do parceiro e confira que chegam o aviso com as 3 linhas, o "1" com o PDF, o "2" com a lista e a escolha, o "3" com o ZIP e "manda o contrato" 1 h depois.
- [ ] Prod: smoke só no 3228 (Olavo) com negócio TESTE, sem disparar para outros destinatários. Promover o motor a `master` só com aval do Olavo, porque `master` deploya o newton-agent de prod.
