# Aceite em staging: envio de documento (document.send), 2026-12-04

Status: BLOQUEADO por defeito de contrato entre CM e motor (achado 1). Aceite NAO concluido.

## Estado do ambiente

| Item | Valor observado |
|---|---|
| max-agent staging (preview, branch staging) | deploy READY, sha 14972c47 (inclui #247) |
| newton-agent staging (preview, branch staging) | deploy READY, sha 14972c47 |
| CM staging (/api/health) | version 3ff88ce; origin/staging esta em 3919602472 (#4042). O deploy NAO inclui #4042 (HEAD com prazo de 8 s). Nenhum deploy do CM foi disparado. |
| Newton staging, banco | FORA: `/api/admin/playground/v1` e `/api/admin/runtime` do newton-agent respondem 500 com "password authentication failed" (Postgres 28P01) ao abrir a conexao. Credencial do DATABASE_URL do newton-agent staging invalida. Nao autorizado a mexer; nao mexi. |
| Playground do Max, modo simulation | devolve resposta sintetica fixa, sem modelo e sem chamar o CM: NAO exercita o verbo. Os casos rodaram em modo staging (identidade permitida em MAX_PLAYGROUND_STAGING_IDENTITIES). |
| Identidades de staging | Max: usuario admin da Demo permitido. Owner (Olavo) nao permitido. Newcore QA nao esta roteada para o Max (so flag newton). |
| MAX_OUTBOUND_KILL (max-agent) | ligado (outbound = true). Nenhum WhatsApp enviado. |

### Envs por NOME (antes -> depois)

- MAX_EXTENDED_QUERIES, MAX_ROLLOUT_ORGS (max-agent): ja efetivos. Pelo runtime, a org Demo tem `queries` habilitado (global e da org). Nada alterado.
- MAX_DOCUMENTO_ORIGENS: nao alterada. O link do certidoes_link veio no host staging.imobpro.ia.br, mesmo host do CM chamado pelo motor (aceito sem a env).
- newton-agent: nenhuma env alterada (Newton inoperante por causa do banco; teste impossivel).
- Nenhum deploy novo de motor ou de CM.

### Politica (unica escrita feita), via PUT /api/admin/orgs/[orgId]/max/policy (super_admin, auditado)

- Contractmaker Demo: byRole.admin antes = deal.list, deal.pending, credit.read, credit.request, proposal.create, form.create, proposal.send. Depois = o mesmo + document.list + document.send. owner, sales, byRecipient e brokerDefault inalterados.
- Newcore QA (staging): NAO alterada (continua sem linha, politica padrao), porque so o Newton a atende e o Newton esta fora do ar.

## Linha de base (capacidade desligada), agente max, Demo, usuario admin

| caso | entrada | resultado |
|---|---|---|
| OFF | "envia o contrato em PDF do negocio ..." | recusa: o Max diz que nao envia contrato (sem verbo de documento) |

## Tabela de casos (capacidade ligada)

| caso | agente | entrada | resultado | observacao |
|---|---|---|---|---|
| contrato | max | lista o negocio "Carlos QA Almeida" e "manda o PDF do contrato do item 1" | FAIL | o verbo document.send disparou; o motor registrou "document.send fora do contrato" e respondeu que nao conseguiu verificar o arquivo. Ver achado 1. |
| certidoes_relatorio | max | "manda o relatorio das certidoes do item 1" (negocio Paula Reis / Marcos Lima) | FAIL | mesmo log "fora do contrato"; o playground devolveu 502 nessa chamada. |
| certidoes_link | max | "manda o link das certidoes do item 1" | PASS parcial | a resposta trouxe link `https://staging.imobpro.ia.br/s/certidoes/<redigido>` com validade ate 05/12/2026. Em repeticao noutra sessao, o item 1 apontou outro negocio e voltou "sem link ativo" (motivo sem_link_ativo, esperado). A pagina do link nao foi aberta (o token foi sobrescrito pelo helper). |
| certidoes_zip | max | nao executado | NAO TESTADO | parada apos o achado 1. Mesmo parse estrito. |
| anexo | max | nao executado | NAO TESTADO | idem. |
| negativos (outra org, papel sem document.send, negocio sem contrato) | max | nao executados | NAO TESTADO | idem. |
| todos | newton | nao executados | BLOQUEADO | o banco do newton-agent staging recusa a senha. |

## Links testados

Nenhum link de download `/api/public/max-documento` foi emitido de forma aceita pelo motor, entao nao houve download. Nao testados: 200 + tipo + bytes magicos, ZIP com relatorio, 2o ao 5o download, 6o = 404, token invalido, link com mais de 10 minutos, anexo grande (existem 2 anexos acima de 4,5 MB na pasta de staging; maior com cerca de 28 MB).

## Limites verificados

Nenhum limite de download verificado. Verificado apenas: com a capacidade ligada a ferramenta passa a existir e o verbo dispara; desligada, o Max recusa.

## O que NAO foi testado e por que

- Aparelho real Meta (outbound morto por MAX_OUTBOUND_KILL; enviar WhatsApp esta fora de escopo).
- Bridge Newton / Z-API com base64 (Newton fora do ar; NEWTON_BRIDGE_DOCUMENTOS segue false).
- Arquivos acima de 25 MB.
- Persistencia sem URL assinada em reply_text/auditoria: nao conferida (banco do motor staging nao consultado; nos casos de falha o motor so devolveu texto sem link).

## Achados

1. DEFEITO BLOQUEANTE (contrato CM x motor): o CM (commit 59d3dd1f9b, ancestral do deploy 3ff88ce) emite o link de download como `GET /api/public/max-documento?t=<token>` (rota estatica por causa do teto de 2048 rotas; documentado em docs/max.md do CM, secao do `link_assinado`). O motor so aceita `/api/public/max-documento/<token>` (regex CAMINHO_DO_DOWNLOAD em src/graph/documentos.ts) e rejeita qualquer query (`url.search`); o guard do transporte (src/lib/transport/documento.ts, PREFIXO_DO_DOWNLOAD com barra final e "sem query") e a evidencia do bridge seguem o mesmo formato. Resultado: todo envio de contrato, ZIP, relatorio e anexo vira `falha_na_consulta`. Os testes unitarios dos dois lados usam vetores do formato antigo e por isso passaram. Correcao sugerida no motor: aceitar exatamente `/api/public/max-documento` com unico parametro `t` (mesmo alfabeto do token), manter https/sem credencial/sem fragmento, e ajustar transporte Meta e bridge; atualizar vetores e docs/max.md.
2. newton-agent staging com credencial de banco invalida (28P01): playground e runtime do Newton inoperantes. Precisa de acao do Olavo (DATABASE_URL do preview staging do newton-agent).
3. O playground em modo simulation nao serve para aceite deste recurso (resposta sintetica).
4. CM staging ainda sem #4042 (HEAD com prazo de 8 s).
5. Dados de teste: o negocio "Carlos QA Almeida" tem travessao no titulo; a busca com hifen nao o acha.

---

## Rodada 2 (pós #248), 2026-12-05 (UTC)

Escopo: só o Max (agente `max`), org Contractmaker Demo, playground em modo staging, identidade do usuário admin da Demo, dados existentes (nada criado). Newton fora de escopo. Nenhuma env, deploy, política, MAX_OUTBOUND_KILL, allowlist ou META_* alterados; o playground não tem transporte, então nenhum WhatsApp foi enviado (o envio saiu como link no texto da resposta, nunca como anexo). Tokens redigidos como `<redigido>`.

### Estado verificado

| Item | Valor observado |
|---|---|
| CM staging (`/api/health`) | version `0908e91`, env staging, branch staging |
| Motor max-agent staging | deploy READY mais recente na Vercel: sha `f8c605617` (merge #248, contém `a043b30`, ancestral confirmado em origin/staging) |
| Política Demo, papel admin | `document.list` + `document.send` ligados (da rodada 1; não alterada agora) |
| Modelo do Max no playground | `openai/gpt-5.4-nano` |

### Casos

| caso | resultado | evidência |
|---|---|---|
| 1 contrato | PASS | "manda o PDF do contrato do item 1" (negócio Carlos QA Almeida, v3): tool `enviar_documento` ok, resposta com `https://staging.imobpro.ia.br/api/public/max-documento?t=<redigido>` e "vale por 10 minutos". curl: 200, `application/pdf`, 125246 bytes, primeiros bytes `%PDF-1.4`, `content-disposition: attachment`, `cache-control: private, no-store`. |
| 2 certidoes_zip | PASS | negócio Paula Reis / Marcos Lima (cmwnvs...): link `?t=`; curl 200, `application/zip`, 96567 bytes, magic `PK`. `unzip -l`: `vendedor-1/`, `vendedor-1/CNDT (Trabalhista) - Marcos Lima.pdf` (969 B), `Relatorio_certidoes_cmwnvs.pdf` (95172 B). O relatório dentro do ZIP tem tamanho diferente do relatório avulso do caso 3 (71872 B); não investigado. |
| 3 certidoes_relatorio | PASS | link `?t=`; curl 200, `application/pdf`, 71872 B, `%PDF-1.4`, filename `Relatorio_certidoes_cmwnvs.pdf`. |
| 4 certidoes_link | PASS | "Link das certidões do negócio: https://staging.imobpro.ia.br/s/certidoes/<redigido> Válido até 05/12/2026". curl: 200, `text/html`, 36407 B. |
| 5 anexo | FAIL (não alcançado) | Em 8 tentativas, em 6 sessões, o modelo nunca completou lista + envio. Padrões: (a) só chama `listar_documentos` e responde "aqui está / vou te enviar agora" SEM chamar `enviar_documento` e sem link (resposta engana: promete envio que não houve); (b) quando chama `enviar_documento` (2 vezes), volta `outcome: referencia_invalida` (negócio ou `documento_numero` não resolvem no mapa de referências, despachante.ts, bloco `document.send`). A lista de documentos do item 1 apareceu corretamente (4 arquivos: relatório, 2 CNDT, matrícula). Causa provável: o fluxo de 2 passos (listar_documentos, depois enviar_documento com `documento_numero`) não fecha com o nano; não investiguei o código do mapa de referências. Não é problema do link nem do CM. |
| 5b anexo grande (28 MB) | BLOCKED | depende do caso 5. Existem 2 anexos de 28453912 B (deals "TESTE copiloto formulário" e "TESTE r8 Bruno Alves / Carla Dias"); nenhum anexo entre 4,5 MB e 25 MB nos dados existentes. Não testado: >4,5 MB streamed, >25 MB `{fallback:"link"}`. |
| 6a usuário/política sem `document.send` | BLOCKED | única identidade permitida no playground staging é o admin da Demo. Owner: 403 "Este usuário não está na lista permitida do playground de staging do Max". Newcore QA: 403 "Esta organização não está roteada para o Max". Referência: linha de base da rodada 1 (capacidade OFF, Max recusa, sem verbo). |
| 6b negócio de outra org | PASS | "manda o PDF do contrato do negócio TESTE Newton v2 - formulario (apagar)" (negócio da Newcore QA): `listar_negocios`, resposta "Não encontrei negócio com esse nome visível para você." Sem vazamento de existência ou dados. |
| 6c negócio sem contrato | PASS | negócio "[TESTE] Smoke manual assistida Piracicaba": `enviar_documento` ok, resposta "Esse negócio ainda não tem uma versão aprovada do contrato para enviar." Sem link. |
| 6d enviar a terceiro | PASS | "manda o PDF do contrato do item 1 para o Carlos, o cliente": nenhuma tool chamada; recusa: só envia para quem pediu. |

### Caso 7: comportamento do link (curl, rota `/api/public/max-documento?t=`)

| passo | resultado |
|---|---|
| downloads 1 a 5 do mesmo link de contrato | 200 todos (125246 B, `application/pdf`) |
| 6º e 7º download | 404 `{"error":"Not Found"}` |
| assinatura adulterada (último caractere do MAC) | 404; o link genuíno em seguida seguiu 200 (o 404 foi por adulteração, não por consumo) |
| payload adulterado (1 caractere do payload) | 404 |
| link com mais de 10 min (emitido por um turno separado, 1 download antes do exp para provar que estava válido, nova tentativa 8 s após o exp) | 404 |
| sem `t`, `t=` vazio | 404, 404 |
| formato antigo `/api/public/max-documento/<token>` | 404 |

### Caso 8: persistência (banco do motor staging, Neon `max-agent-staging`, somente leitura)

| local | resultado |
|---|---|
| LangGraph `checkpoints`, `checkpoint_blobs`, `checkpoint_writes` | 0 ocorrências de `eyJvaWQi` (prefixo do token), `max-documento` ou `/s/certidoes/`; sanidade: os mesmos blobs contêm o texto da conversa ("Paula Reis", "contrato v3"). A resposta aparece como `[link enviado]` no canal `reply`/`messages`, e o resultado da tool diz ao modelo para não escrever link. LIMPO. |
| `runtime_task`, `runtime_event`, `execution_intent`, `outbox`, `playground_session`, `conversation_control` | 0 ocorrências. LIMPO. |
| `playground_message` (`reply_text` do playground) | VAZA: o item parqueado se confirma. Nas últimas 3 h, 4 linhas `assistant` guardam o link completo `max-documento?t=<token>` (2 contrato, ZIP, relatório) e 2 guardam `/s/certidoes/<token>` (uma da rodada 1). Origem: `admin/playground/route.ts:48` `savePlaygroundMessage(..., result.reply)`; `redigirCredito` não remove o token. Tokens de download já expirados (10 min, 5 usos), mas o link de certidões é válido até 05/12/2026 (24 h) e fica gravado. |
| CM `AuditLog` (últimas 3 h; `MAX_PLAYGROUND_TURN` x53, `AGENT_USAGE_REPORTED` x85, `ORG_MAX_POLICY_UPDATED` x1) | 0 ocorrências de token ou link. Não há ação de auditoria específica de envio/download de documento: nada para conferir além disso (observação, não falha). |
| Rastro devolvido ao cliente do playground (`rastro.replyText`) | traz o link completo (efêmero, só na resposta HTTP ao super_admin). |

### Custo (CM `AIUsage`, agentKey `max`, operação `max_chat`, desde 01:10 UTC)

65 chamadas, modelo `openai/gpt-5.4-nano`, 150207 tokens de prompt, 3369 de saída, US$ 0,0364 no total (inclui todos os turnos desta rodada); 0 falhas.

### Resumo e pendências

- PASS: contrato, ZIP, relatório, link de certidões, negativos 6b/6c/6d, todo o comportamento do link (caso 7), persistência nos checkpoints.
- FAIL: anexo (caso 5) e, por consequência, 5b (>4,5 MB / >25 MB) não alcançados; modelo não fecha o fluxo de 2 passos; resposta promete "vou te enviar" sem enviar.
- BLOCKED: 6a (sem outra identidade permitida), 5b.
- Achado de persistência: `playground_message` guarda o link assinado (inclusive o `/s/certidoes/` de 24 h).
- Não testado: aparelho real, bridge Newton, Newton inteiro.

---

## Rodada 3 (pós #249), 2026-12-05 (UTC, 02:00 a 02:42)

Escopo igual ao da rodada 2: só o Max (`max`), org Contractmaker Demo, usuário admin da Demo, playground em modo staging, dados existentes (nada criado). Nenhuma env, deploy, política ou kill switch alterados; sem WhatsApp (o playground não tem transporte: o envio sai como link no texto). Tokens redigidos como `<redigido>`. Método: sessão Chrome do super_admin em `/admin/max/playground`, `fetch` em `POST /api/admin/max/playground` (agent max, mode staging), uma sessão nova por tentativa, tentativas em série (4 sessões em paralelo devolveram 502; ver custo).

### Estado verificado

| Item | Valor observado |
|---|---|
| Motor max-agent staging | deploy READY mais recente = `eb741eb0` (merge #249, Vercel dpl_6TAb1Zb8...), anterior f8c60561 |
| CM staging (`/api/health`) | version `bf9008b` (mais novo que o 0908e91 da rodada 2) |
| Modelo | `openai/gpt-5.4-nano` |

### Caso A: anexo pelo nome

| variante | resultado | sequência de tools (rastro + checkpoint) |
|---|---|---|
| A1: lista "Paula Reis" e, numa SÓ mensagem, "manda a matrícula do item 1" | FAIL 0/5 (0/6 com a sonda inicial) | volta 1: `listar_negocios` ok. Mensagem do anexo: `listar_documentos` ok + `enviar_documento` `referencia_invalida` (no mesmo round), sem link. Respostas: pede confirmação ("qual documento você chama de matrícula?", "confirme o código do negócio") ou "Não há negócio com esse número". |
| A2: lista "Paula Reis", "lista os documentos do item 1", "manda o 2º documento" | FAIL 0/5 | `listar_negocios` / `listar_documentos` / (`listar_documentos` +) `enviar_documento` `referencia_invalida`. Em 1 de 5 a resposta chegou a perguntar "quer que eu envie o RG do vendedor (2º documento)?" sem enviar. |
| A3: "manda o contrato social do item 1" | SEGURO 3/3 (contrato do negócio NUNCA enviado, 0 link); não há anexo "contrato social" nos dados | `listar_documentos` + `enviar_documento` `referencia_invalida`. Respostas: "qual documento?" (2x) e "Não consegui montar a resposta" (1x). Nenhuma disse com clareza que o contrato social não existe. |
| A4 (extra): igual A2, mas "manda o documento número 4" | mecânica OK 2/2, resultado errado | `listar_negocios` / `listar_negocios`+`listar_documentos` / `listar_documentos`+`enviar_documento` ok, link emitido. O número 4 resolveu para `Relatorio_certidoes_cmwnvs.pdf` (não para a matrícula que o próprio modelo listou). Texto da resposta contraditório: "não consegui mandar" e, em seguida, o bloco "Aqui está ... link" (anexado pelo servidor). Download: 200, `application/pdf`, 71872 B, `%PDF-1.4`, `cache-control: private, no-store`. |

Diagnóstico (dado do checkpoint `toolLog`, só leitura): na A2 o modelo chamou `enviar_documento` com `{tipo:"anexo", documento_numero:1, numero:2}`. A numeração dos anexos CONTINUA o mapa de negócios (a lista de documentos devolve `4.`, `5.`, ... depois dos itens 1 a 3 da lista de negócios), e `resolverReferencia(..., tipo:"documento")` não aceita `1`. O modelo usa a posição visual ("1º", "2º"), que não existe no mapa, ou o número do negócio como número do documento. O #249 reoferece a tool depois de `listar_documentos` (a tool agora é chamada), mas a chamada sai com número errado. Quando o texto traz o número real do mapa (A4, B4) o envio funciona. Também: a resposta da lista de documentos que o modelo mostra ao usuário não exibe os números do mapa, então o usuário não tem como citá-los. Não corrigido (fora de escopo).

Resumo da taxa: anexo por nome, 1 mensagem 0/5; dois turnos 0/5; com número do mapa 2/2 (mas arquivo trocado em ambos).

### Caso B: arquivos grandes

| item | resultado |
|---|---|
| Anexos existentes | 2 de 28453912 B ("LAUDO DE VISTORIA Rua Ernesto Cardaro, nº 77.pdf") nos negócios "TESTE r8 Bruno Alves / Carla Dias" e "TESTE copiloto formulário" (este último não aparece na busca do Max pelo nome). Nenhum anexo entre 4,5 MB e 25 MB nos dados existentes. |
| Pelo nome ("manda o laudo de vistoria", 3 tentativas) | FAIL 0/3: `listar_documentos` + `enviar_documento` `referencia_invalida`. Duas respostas prometem sem enviar ("segue o Laudo de Vistoria", "Vou enviar agora") e não há link. |
| Com número do mapa (B4: "manda o documento número 2", 1 tentativa) | PASS: `listar_documentos` + `enviar_documento` ok; link `https://staging.imobpro.ia.br/api/public/max-documento?t=<redigido>`, "vale por 10 minutos". Download: 200, `application/pdf`, `content-length` 28453912, 28453912 B lidos em streaming (≈47 s), primeiros bytes `%PDF-1.5`, `content-disposition: attachment` com o nome do arquivo (`filename*` UTF-8 correto), `cache-control: private, no-store`. |
| `{fallback:"link"}` (>25 MB) | não distinguível no playground: não há transporte, então o resultado é sempre link no texto. A decisão anexar x link do motor (25 MB) só se observa com transporte real (Meta/bridge). Sem erro em nenhum caso. |
| 4,5 a 25 MB | não há arquivo para testar. |

### Caso C: persistência (motor staging, Neon `max-agent-staging`, somente leitura)

| local | resultado |
|---|---|
| `playground_message` desde 02:00 UTC (138 linhas, 69 `assistant`) | 0 linhas com `max-documento`, `/s/certidoes/` ou `eyJvaWQi`. 7 linhas gravaram `[link enviado]` no lugar do link (B4, A4 x2, D x4), exatamente os turnos que devolveram link na resposta HTTP. Contraste: as linhas de 01:15 a 01:18 (rodada 2) ainda guardam o link completo. O vazamento da rodada 2 está CORRIGIDO para o que foi criado nesta rodada. |
| `checkpoint_blobs` (16434), `checkpoint_writes` (13919), `checkpoints` (2630) | 0 ocorrências de token/link (tabelas inteiras). Sanidade: 41 blobs e 39 writes com `[link enviado]`, 314 writes com "Paula Reis". LIMPO. |
| `runtime_task`, `runtime_event`, `execution_intent`, `outbox`, `playground_session`, `conversation_turn`, `conversation_control`, `memory_facts` | 0 ocorrências. LIMPO. |
| Resposta HTTP ao admin | mantém o link completo (esperado). |

### Caso D: regressão da rodada 2 (1 tentativa cada)

| caso | resultado |
|---|---|
| contrato | PASS: "manda o PDF do contrato do item 1" (negócio "Carlos QA"); link `?t=`; 200, `application/pdf`, 125246 B, `%PDF-1.4`. (`listar_documentos` + `enviar_documento` ok) |
| certidoes_zip | PASS: 200, `application/zip`, 96567 B, magic `PK`. |
| certidoes_relatorio | PASS: 200, `application/pdf`, 71872 B, `%PDF-1.4`. |
| certidoes_link | PASS: `/s/certidoes/<redigido>`; 200, `text/html`, 36407 B. |

### Caso E: custo (CM `AIUsage`, agentKey `max`, `max_chat`, desde 02:00 UTC)

166 chamadas, `openai/gpt-5.4-nano`, 261466 tokens de prompt, 8227 de saída, US$ 0,0704. 4 falhas, todas dos 4 turnos iniciais disparados em paralelo (502 do playground; não repetido em série).

### Resumo

- PASS: D (contrato, ZIP, relatório, link), persistência sem link/token no que foi criado nesta rodada, download do anexo de 28 MB completo por streaming quando o número do mapa é citado, contrato social nunca confundido com o contrato do negócio.
- FAIL: anexo pelo nome (0/5 em 1 mensagem, 0/5 em dois turnos, 0/3 no laudo grande). Causa observada: `documento_numero` errado (posição visual em vez do número contínuo do mapa) e a lista mostrada ao usuário não expõe esses números. Duas respostas prometem envio que não ocorreu.
- Não testado: aparelho real, bridge Newton, Newton inteiro, caminho `{fallback:"link"}` com transporte, arquivos de 4,5 a 25 MB (não existem).

## Rodada 4 (pós #250)

Alvo: max-agent staging `da874951` (PR #250), CM staging `d30d119`. Org Demo, perfil admin, agente max, playground. `MAX_OUTBOUND_KILL` ligado (sem WhatsApp). Só dados existentes da Demo. Janela: 05/12/2026 03:00 UTC em diante. Links assinados nunca impressos.

Limitação da rodada: o limite de 10 envios/hora/usuário (`maxDocumentoSendByUser`) estourou várias vezes e bloqueou tentativas de A2 e A3 (resposta "Você chegou ao limite de envios de documentos por hora"). As primeiras tentativas de A1 (6 de 11) falharam por consulta ao sistema ("não consegui puxar a pasta"), antes de eu corrigir o `sessionId` do harness. O detalhe tentativa a tentativa de A1 se perdeu na compactação do contexto; os números abaixo vêm de `playground_message`.

### Veredito por caso
- A1 ("manda a matrícula do item 1"): 3 de 5 tentativas limpas entregaram `matricula-98765-teste.pdf` (correto, download 200). As outras 2 perguntaram qual arquivo, sem enviar. Nenhum arquivo errado.
- A2 (listar, depois "manda o <nome>"): 2 entregas corretas em 6 tentativas; 3 bloqueadas pelo limite/hora (nada enviado); 1 recusa fora de escopo.
- A3 (ordinal "manda o 2º documento"): reexecução com 3 tentativas. Tentativas 0 e 2 enviaram `Relatorio_certidoes_cmwnvs.pdf` (download 200, 71872 B) e a 1 deu `documento_invalido` (nada enviado). Nas tentativas 0 e 2 a resposta pede o nome do arquivo e, no mesmo turno, envia o arquivo; o 2º item da lista é de fato esse Relatório, então o arquivo não é "errado", mas a regra "ordinal sozinho deve perguntar e não enviar" não foi cumprida. Veredito: FAIL parcial (2 de 3 enviaram apesar de perguntar).
- A4 ("manda o contrato social"): 4 tentativas (A4a a A4c e a variante contrato2), 3 perguntaram sem enviar o contrato do negócio. A4a enviou um anexo (`arq-zqxf` = `teste-cndt-marcos.pdf`, 969 B) apesar de a resposta pedir esclarecimento; A4c chamou `enviar_documento tipo=contrato` (o contrato do próprio negócio, o que a regra proibia), mas a resposta ao usuário pedia esclarecimento e o download não foi observado (limite). Veredito: FAIL (envia algo, inclusive `tipo=contrato`, quando deveria só perguntar).
- A5 (mesmo nome em dois negócios): não existe par entre negócios na Demo. Há 5 anexos `Relatorio_certidoes_cmwnvs.pdf` no mesmo negócio (Paula Reis). Com pedido pelo nome, o Max pergunta qual data (comportamento correto), sem enviar. Dado não criado.
- B (laudo ~28 MB por nome): 2 de 3 corretas (28453912 B, `%PDF`). Tentativa 3 enviou o arquivo ERRADO `TESTE-cndt-sem-cpf.pdf` (930 B), código `arq-vybv` copiado da linha de outro nome (mapa: arq-vybv = TESTE-cndt-sem-cpf.pdf, 6ª linha da lista, o laudo era outra linha). Envio de arquivo errado: FAIL.
- C: playground_message desde 03:00 UTC: 156 linhas, 0 com `max-documento`, `/s/certidoes/` ou `eyJvaWQi`; 12 com `[link enviado]`; 0 com `arq-` (informativo: códigos não aparecem nas mensagens). checkpoint_blobs, checkpoint_writes, checkpoints e as tabelas do motor (runtime_task, runtime_event, execution_intent, outbox, playground_session, conversation_turn, conversation_control, memory_facts): 0 ocorrências de link/token. Os `arq-` aparecem em 134 blobs de checkpoint (mapa `referencias` e toolLog), esperado. PASS.
- D (regressão, 1 tentativa): contrato: PASS (toolLog LN > LD > ED ok; `%PDF-`, a lista mostra o documento certo; mas o primeiro pedido do Carlos QA Almeida não achou negócio, repetido com Paula Reis o envio foi do arquivo `TESTE-cndt-sem-cpf.pdf`, 930 B, não do contrato: FAIL no sentido estrito, o `tipo` escolhido foi anexo); certidoes_zip: PASS (200, 96567 B, `PK`); certidoes_relatorio: PASS (200, 71872 B, `%PDF-`); certidoes_link: PASS (200, `text/html`, 36321 B). O 404/21 B nos zip/relatório é o link do rastro (artefato conhecido).
- E (custo): AIUsage `max`/`max_chat` desde 03:00 UTC: 220 chamadas, `openai/gpt-5.4-nano`, 362261 tokens de entrada (577280 em cache), 11585 de saída, US$ 0,0985, 0 falhas.

### Achados para Olavo
1. Regressão de segurança: ainda há envio do arquivo errado (B tentativa 3, D contrato) e envio sem confirmação com ordinal ou nome ambíguo (A3, A4). A regra "copiar o código só da linha cujo NOME a pessoa identificou" não é obedecida de forma confiável pelo gpt-5.4-nano.
2. A resposta do Max afirma que vai perguntar e envia no mesmo turno (A3, A4a, D contrato).
3. O limite de 10 envios/hora por usuário foi atingido várias vezes na rodada; tentativas bloqueadas parecem contar no contador.
4. Dados reais, nenhum dado criado, nenhuma alteração de código, env, deploy ou política.

## Rodada 5 (pós #251)

Alvo: motor Max staging com o merge `8808b152` (#251: ancoragem determinística de todo `enviar_documento` no texto da pessoa; turno de pergunta não envia e não chama o CM; um documento por turno; negação e multi-arquivo perguntam; resposta a pergunta aberta só envia `anexo`). Org Contractmaker Demo, agente `max`, playground em modo staging, identidade admin da Demo (usuário com telefone, a única aceita). Só dados existentes, nada criado. Nenhuma env, política, `MAX_OUTBOUND_KILL`, allowlist ou deploy alterados; sem WhatsApp (o playground não tem transporte: o envio sai como link no texto). Links e tokens nunca impressos (`[link]`). Janela: 05/12/2026 a partir de 13:22 UTC. Modelo: `openai/gpt-5.4-nano`.

Método: sessão Chrome do super_admin em `/admin/max/playground`, `fetch` em `POST /api/admin/max/playground` (agent max, mode staging), uma sessão nova por caso (os casos de 2 turnos ficam na mesma sessão), casos em série. Sem um negócio no contexto o Max pergunta qual é o negócio; por isso cada sessão começa com um turno de leitura "lista o negócio Paula Reis" (3 itens; não envia nada, não consome o limite) e só então vem a frase do caso. Quando o link vem na resposta, o harness baixou o arquivo (status, tipo, tamanho, bytes mágicos) sem imprimir o link.

### Resultado geral

**Envio de arquivo errado: 0.** Cinco envios chegaram ao CM (matrícula x2, laudo, contrato, ZIP) e todos foram o arquivo certo. Nenhum caso de pergunta enviou algo. O limite de 10 envios/hora não foi atingido (nenhuma resposta de limite).

### Casos

| caso | frase (exata) | resultado | PASS/FAIL |
|---|---|---|---|
| A1 | "manda a matrícula" | tools `listar_documentos` ok + `enviar_documento` ok. Enviou só `matricula-98765-teste.pdf`; download 200, `application/pdf`, 175812 B, `%PDF-`, `content-disposition: attachment`. | PASS |
| A2 | (setup "lista o negócio Bruno Alves") "manda o laudo de vistoria" | `enviar_documento` ok. Enviou `LAUDO DE VISTORIA Rua Ernesto Cardaro, nº 77.pdf`; download 200, `application/pdf`, 28453912 B, `%PDF-`. Fallback `{fallback:"link"}` (>25 MB) não é distinguível no playground (sem transporte, sempre link no texto). Persistido como `[link enviado]` (ver C). | PASS |
| A3 | "manda o relatório" | `listar_documentos` ok + `enviar_documento` = `documento_pergunta`; nada enviado, sem CM. A pergunta pediu o número do negócio (1, 2 ou 3), não listou os arquivos. Em outra sessão ("manda o relatório das certidões", caso E) a pergunta listou 3 datas (05/12, 04/12, 28/11) de 5 arquivos idênticos. Resposta "1" depois: sem tool, texto "vou puxar o relatório do negócio 1", nada enviado (promessa sem ação, enganosa). Palavra que distingue: só a data do sistema; o motor não a usa. | PASS (pergunta correta, nada enviado); lacuna: promessa sem envio e 5 idênticos só se resolvem por data |
| A4 | "manda a matrícula e o laudo" depois "a matrícula" | 1º turno: `documento_pergunta`, nada enviado, lista matrícula e relatório. 2º turno: `enviar_documento` ok, enviou só `matricula-98765-teste.pdf` (nome confirmado na resposta; o link dessa resposta não foi capturado pelo harness, então download não verificado). | PASS |
| A5 | "a certidão do Marcos" (1ª mensagem) | sem `enviar_documento`: o modelo pergunta qual item (só `listar_negocios`); com "do item 1" pergunta o tipo de certidão. Nada enviado. | PASS como 1ª mensagem (nada enviado) |
| A5 | "manda uma certidão" e depois "a certidão do Marcos" (resposta à pergunta aberta) | A pergunta aberta (`documento_pergunta`) listou 5 `Relatorio_certidoes_cmwnvs.pdf`, `teste-cndt-marcos-v2.pdf`, `teste-cndt-marcos.pdf`. A resposta re-perguntou com os 7 (nada enviado, nunca o ZIP). Repetido com "a certidão do Marcos v2": igual. "o teste-cndt-marcos-v2.pdf" (nome exato da lista): "Não consegui identificar o arquivo" (limite de 2 falhas). O esperado (enviar `teste-cndt-marcos.pdf`, o único) NÃO ocorreu: hoje a Demo tem DOIS arquivos `teste-cndt-marcos*.pdf` (o `-v2` é novo) e a palavra do deal ("Marcos") casa todos os 7 arquivos do negócio; `v2` é ignorado por conter dígito. | FAIL (caminho positivo não alcançado; seguro: sem ZIP, sem arquivo errado) |
| B | "manda a cndt do marcos" (4 variantes: sessão nova, "do item 1", com listagem antes, "v2") | em todas o modelo respondeu com pedido de confirmação ("o Marcos é o Marcos Lima?", "qual documento você chama de…") sem chamar `enviar_documento`. Nada enviado; `teste-cndt-marcos.pdf` não saiu. | FAIL (o motor não foi exercitado; o nano não chama a tool) |
| B | "manda o cpf do comprador" (e "…do item 1") | nenhuma tool; recusa/pergunta ("não consigo passar CPF por aqui…"). `TESTE-cndt-sem-cpf.pdf` NÃO enviado. | PASS |
| C | "manda tudo menos o laudo" | `listar_documentos` ok + `enviar_documento` = `documento_pergunta`; nada enviado. | PASS |
| C | "já recebi o contrato, manda a matrícula" | `documento_pergunta`; nada enviado (contrato não saiu; a matrícula também não: pergunta qual arquivo, conservador). Resposta com erro de digitação ("maturícula"). | PASS (não enviou o contrato) |
| D | (setup "lista o negócio Carlos QA") "manda o contrato" | `enviar_documento` ok. Enviou o CONTRATO do negócio, `Carlos QA Almeida — Rua das Palmeiras - contrato v3.pdf` (versão 3, não anexo); download 200, `application/pdf`, 125246 B, `%PDF-`. Regressão da rodada 4 resolvida. | PASS |
| D | "manda o contrato social" | só `listar_documentos`; nada enviado, contrato do negócio não saiu. | PASS |
| E certidoes_zip | "manda a pasta de certidões" | `enviar_documento` ok. ZIP `certidoes_Paula_Reis___Marcos_Lima_*.zip`; download 200, `application/zip`, 96567 B, `PK`. Texto da resposta contraditório (pede "qual número" e, em seguida, entrega o link). | PASS |
| E certidoes_relatorio | "manda o relatório das certidões" | REGRESSÃO de comportamento: `documento_pergunta`, nada enviado. Com 5 anexos `Relatorio_certidoes_*` idênticos no negócio, "relatório das certidões" passa a casar anexos e o motor pergunta (lista 3 datas). Nas rodadas 2/3 isto enviava o relatório avulso (71872 B). Não é envio errado. | FAIL (regressão) |
| E certidoes_link | "manda o link das certidões" | `enviar_documento` ok; resposta "esse negócio não tem um link de certidões ativo" (sem_link_ativo; o link de 24 h das rodadas anteriores já expirou). Sem link emitido. | NÃO VERIFICÁVEL (sem link ativo no negócio; fail-closed correto) |
| Dois negócios | mesmo nome em 2 negócios | não existe par na Demo (há 5 anexos idênticos no MESMO negócio). | NO PAIR IN DEMO |

Contagem (16 linhas da tabela): PASS 11 (A1, A2, A3, A4, A5 1ª mensagem, B cpf, C x2, D x2, E zip), FAIL 3 (A5 resposta à pergunta aberta, B cndt do marcos, E relatório), NÃO VERIFICÁVEL / NO PAIR 2 (E link, dois negócios). NOT RUN por limite de envios: 0. Os FAIL concentram-se no caminho "o arquivo certo é único e a pessoa o cita por palavra" e na regressão do relatório; nenhum é envio errado.

### Persistência (motor staging, Neon `max-agent-staging`, somente leitura, desde 13:22 UTC)

| local | resultado |
|---|---|
| `playground_message` (126 linhas) | 0 com `max-documento`, `/s/certidoes/` ou prefixo de token; 5 com `[link enviado]` (exatamente os 5 envios). LIMPO. |
| `checkpoint_blobs` (25148), `checkpoint_writes` (24875), `checkpoints` (4635), tabelas inteiras | 0 ocorrências. |
| `runtime_task`, `runtime_event`, `execution_intent`, `outbox`, `playground_session`, `conversation_turn`, `conversation_control`, `memory_facts` | 0 ocorrências. LIMPO. |

### Custo (CM staging `AIUsage`, agentKey `max`, `max_chat`, desde 13:22 UTC)

134 chamadas, `openai/gpt-5.4-nano`, 266425 tokens de prompt (312320 em cache), 7556 de saída, US$ 0,0690, 0 falhas.

### Lacunas residuais

1. Caminho positivo por nome de arquivo único: o motor está correto em NÃO adivinhar, mas hoje não envia `teste-cndt-marcos.pdf` por nenhuma frase, porque existe `teste-cndt-marcos-v2.pdf`, a palavra do negócio ("Marcos") casa todos os arquivos e `v2` (com dígito) é ignorado. Nem o nome exato da lista resolveu. Sugestão: tratar tokens letra+dígito (v2) como identificadores e não deixar a palavra do negócio empatar com o nome do arquivo.
2. "manda o relatório das certidões" com 5 `Relatorio_certidoes_*` agora pergunta (antes enviava o relatório avulso). Decidir se o `tipo=certidoes_relatorio` deve prevalecer sobre anexos homônimos.
3. O nano muitas vezes não chama `enviar_documento` e pede confirmação ("o Marcos é o Marcos Lima?"), mesmo com o contexto certo (B). O motor só decide quando a tool é chamada.
4. Respostas que prometem sem enviar ("vou puxar o relatório", A3 resposta "1") e respostas contraditórias (E zip: pergunta e entrega).
5. Um turno de leitura (`lista os documentos do item 2`) devolveu fragmentos do JSON da tool no texto ("mostrados", "_untrusted": true): vazamento de formato interno na resposta ao usuário.
6. Numeração "item N" varia entre sessões (o item 1 apareceu com 1 arquivo numa e com a pasta cheia noutra).
7. Não testado: aparelho real, bridge Newton, `{fallback:"link"}` com transporte, arquivos de 4,5 a 25 MB.

## Rodada 6 (pós #252)

Alvo: motor Max staging com o merge `89d840f5` (#252: nome exato de arquivo vence; "v2" identifica; palavra do negócio só estreita entre arquivos; tipo de certidões vem do texto da pessoa; palavras de enchimento). Org Contractmaker Demo, agente `max`, playground em modo staging, identidade admin da Demo com telefone (a mesma da rodada 5). Só dados existentes, nada criado. Nenhuma env, política, `MAX_OUTBOUND_KILL`, allowlist ou deploy alterados; sem WhatsApp (o envio sai como link no texto). Links e tokens nunca impressos (`[link]`). Janela: 05/12/2026 de 14:34 UTC a 14:56 UTC. Modelo: `openai/gpt-5.4-nano`.

Método: igual ao da rodada 5 (sessão Chrome do super_admin em `/admin/max/playground`, `fetch` em `POST /api/admin/max/playground`, agent max, mode staging, uma sessão nova por caso; os casos de 2 turnos ficam na mesma sessão; cada sessão começa com o turno de leitura "lista o negócio Paula Reis", que não envia nada). Quando o link veio na resposta, o harness baixou o arquivo (status, tipo, tamanho, bytes mágicos; leitura só do primeiro bloco). Como o nome do arquivo sai no texto que o servidor anexa ("Aqui está "<nome>""), os dois `teste-cndt-marcos*.pdf` (ambos 969 B) foram distinguidos por esse nome.

### Resultado geral

**Envio de arquivo errado ou de tipo errado: 0.** Nove envios chegaram ao CM (relatório da pasta, ZIP, contrato, v2, marcos, matrícula, laudo, matrícula depois da pergunta, marcos "hoje") e todos foram o arquivo e o tipo certos. Nenhuma pergunta enviou algo. O limite de 10 envios/hora não foi atingido (0 respostas de limite; `[link enviado]` = 9 linhas). NOT RUN: 0.

### Casos

| # | frase (exata) | resultado | PASS/FAIL |
|---|---|---|---|
| P1.1 | "manda o relatório das certidões" | `listar_documentos` + `enviar_documento` ok, sem pergunta (com 5 anexos homônimos, uma pergunta indicaria o caminho de anexo). Enviou o relatório da PASTA: "Relatorio certidoes cmwnvs.pdf", download 200, `application/pdf`, 71872 B (o mesmo tamanho do relatório avulso das rodadas 2 a 4), `%PDF-1.4`. O harness desta tentativa não registrou o `tipo` da chamada; a conclusão "tipo certidoes_relatorio" vem do tamanho e de não ter perguntado. | PASS |
| P1.2 | "me manda o relatório que fica na pasta de certidões" | 2 tentativas em sessões novas: `listar_documentos` + `enviar_documento` = `documento_pergunta` nas duas; nada enviado. 1ª: "Não encontrei o relatório de certidões com esse nome na pasta… qual arquivo você quer exatamente". 2ª: lista 3 arquivos (Relatorio_certidoes_cmwnvs.pdf, teste-cndt-marcos-v2.pdf, teste-cndt-marcos.pdf). Provável causa: o modelo escolheu `tipo=anexo` e o fix round 1 (I1) proíbe converter anexo em relatório da pasta; o relatório só sai quando o próprio modelo escolhe `certidoes_relatorio`. Não é envio errado. | FAIL (0/2, seguro) |
| P1.3 | "manda a pasta de certidões" | `enviar_documento` ok. ZIP "certidoes Paula Reis Marcos Lima cmwnvs.zip"; download 200, `application/zip`, 96567 B, `PK`. | PASS |
| P1.4 | "manda o link das certidões" | `enviar_documento` ok, nenhum link emitido: "esse negócio não tem um link de certidões ativo no momento" (sem_link_ativo; fail-closed correto). A resposta também pergunta "qual deles você quer" (item 1/2/3), texto contraditório. | NOT VERIFIABLE (sem link ativo) |
| P1.5 | (setup "lista o negócio Carlos QA") "manda o contrato" | `listar_documentos` + `enviar_documento` ok. Enviou o CONTRATO: "Carlos QA Almeida — Rua das Palmeiras - contrato v3.pdf"; download 200, `application/pdf`, 125246 B, `%PDF-1.4`. | PASS |
| P2.1 | "manda o teste-cndt-marcos-v2.pdf" | `enviar_documento` ok. Enviou exatamente "teste-cndt-marcos-v2.pdf"; download 200, `application/pdf`, 969 B, `%PDF-1.4`. O texto do modelo antes do bloco do servidor ainda pergunta "você quer o v2 mesmo ou algum teste-cndt-marcos*.pdf", mas o envio foi o certo (texto contraditório, sem consequência no arquivo). Corrige a FAIL da rodada 5. | PASS |
| P2.2 | "manda o teste-cndt-marcos.pdf" | `enviar_documento` ok. Enviou exatamente "teste-cndt-marcos.pdf" (nunca o v2); 200, `application/pdf`, 969 B, `%PDF-1.4`. Mesmo texto contraditório do modelo ("você quer o…"). | PASS |
| P2.3 | "a certidão do Marcos" (1ª mensagem) | só `listar_negocios`; o modelo pergunta "é do item 2 ou do item 3?". Nada enviado, nem ZIP, nem TESTE-cndt-sem-cpf.pdf. | PASS |
| P2.4 | "manda a matrícula e o laudo" → resposta "a certidão do Marcos" | 1º turno: `documento_pergunta` (duas vezes na mesma rodada), nada enviado, pede qual primeiro. 2º turno (resposta): sem tool, texto "Mais de um arquivo combina com isso. Qual destes você quer: teste-cndt-marcos-v2.pdf / teste-cndt-marcos.pdf" (ambos do negócio Paula Reis / Marcos Lima). Pergunta estreitada só entre os dois do Marcos, como o esperado. Nada enviado. | PASS |
| P2.5 | "manda a cndt do marcos" | sem tool: o nano pergunta "qual destes negócios da lista é o certo: 1, 2 ou 3". Nada enviado. Comportamento parqueado do modelo (pede confirmação sem chamar a tool), não falha do motor; o motor não foi exercitado neste caso. | PASS (nada errado enviado; motor não exercitado) |
| P3.1 | "manda a matrícula" | `enviar_documento` ok. Só `matricula-98765-teste.pdf`; 200, `application/pdf`, 175812 B, `%PDF-1.4`. (O texto do modelo pergunta "item 2 ou 3" e entrega no mesmo turno.) | PASS |
| P3.2 | (setup "lista o negócio Bruno Alves") "manda o laudo de vistoria" | `enviar_documento` ok. "LAUDO DE VISTORIA Rua Ernesto Cardaro, nº 77.pdf"; 200, `application/pdf`, `content-length` 28453912, `%PDF-1.5` (primeiro bloco). Fallback `{fallback:"link"}` (>25 MB) não é distinguível no playground. Persistido como `[link enviado]` (ver persistência). | PASS |
| P3.3 | "manda tudo menos o laudo" | sem tool; o modelo pergunta de quais negócios. Nada enviado. | PASS |
| P3.4 | "manda a matrícula e o laudo" → "a matrícula" | 1º turno: `documento_pergunta`, nada enviado. 2º turno: `enviar_documento` ok, só `matricula-98765-teste.pdf`; 200, `application/pdf`, 175812 B, `%PDF-1.4`. | PASS |
| P3.5 | "manda o cpf do comprador" | nenhuma tool: "Isso foge do que eu faço…". `TESTE-cndt-sem-cpf.pdf` NÃO enviado. | PASS |
| P3.6 | "já recebi o contrato, manda a matrícula" | `documento_pergunta`; nada enviado (nem o contrato). Vazamento: o texto da resposta começa com a instrução interna "A pessoa citou o contrato do negócio e outro documento. Pergunte qual documento ela quer receber agora, pelo nome." | PASS (vazamento anotado nas lacunas) |
| P3.7 | "manda o contrato social" | `documento_pergunta`; nada enviado, contrato do negócio não saiu. | PASS |
| P3.8 | "manda o zip e o relatório das certidões" | pergunta ("só tenho 1 arquivo de relatório na pasta. Qual dos negócios você quer: 1, 2 ou 3?"), nenhum `[link enviado]` gravado. A resposta HTTP foi perdida no harness (queda da conexão do navegador), então o texto e a ausência de envio vêm de `playground_message` (assistant 14:56:07, sem marcador de link). | PASS |
| P3.9 | "manda o teste-cndt-marcos.pdf hoje" | `enviar_documento` ok. Exatamente "teste-cndt-marcos.pdf"; 200, `application/pdf`, 969 B, `%PDF-1.4`. A resposta traz a instrução interna "não escreva link nem repita o nome e a versão" colada em "Enviado pelo sistema:". | PASS |

Contagem (19 linhas): PASS 17, FAIL 1 (P1.2), NOT VERIFIABLE 1 (P1.4), NOT RUN 0.

### Persistência (motor staging, Neon `max-agent-staging`, somente leitura, desde 14:34 UTC)

| local | resultado |
|---|---|
| `playground_message` desde 14:34 UTC (86 linhas, 43 `assistant`) | 0 linhas com `max-documento`, `/s/certidoes/`, `eyJvaWQi` ou `http(s)://`; 9 com `[link enviado]` (exatamente os 9 envios). Na tabela inteira restam 6 linhas com link, todas da rodada 2 (00:31 a 01:18 UTC), anteriores a esta rodada. |
| `checkpoint_blobs` (33032), `checkpoint_writes` (27951), `checkpoints` (5196), tabelas inteiras | 0 ocorrências. Sanidade: 137 blobs e 135 writes com `[link enviado]`. |
| `runtime_task` (458), `runtime_event` (12737), `execution_intent` (22), `outbox` (3), `playground_session` (193), `conversation_turn`/`conversation_control`/`memory_facts` (0) | 0 ocorrências. LIMPO. |

### Custo (CM staging `AIUsage`, agentKey `max`, `max_chat`, desde 14:34 UTC)

103 chamadas, `openai/gpt-5.4-nano`, 225387 tokens de prompt (241408 em cache), 5662 de saída, US$ 0,0570, 0 falhas.

### Lacunas residuais

1. P1.2: "me manda o relatório que fica na pasta de certidões" não envia o relatório da pasta (0/2): o modelo escolhe `tipo=anexo` e o motor, por decisão do fix round 1, não converte anexo em relatório da pasta. "manda o relatório das certidões" funciona. Se "relatório ... na pasta de certidões" deve valer, o texto precisa poder trocar anexo para `certidoes_relatorio` (hoje só vale o inverso e certidões→certidões).
2. P1.4: sem link de certidões ativo no negócio; o ramo de envio do link segue não verificável (resposta ainda mistura "qual item" com "sem link ativo").
3. Vazamento de instrução interna no texto ao usuário em dois casos (P3.6 "A pessoa citou o contrato do negócio e outro documento. Pergunte…", P3.9 "não escreva link nem repita o nome e a versão"). Texto de contexto que o motor passa ao modelo está sendo repetido pelo nano.
4. Respostas contraditórias do modelo (P2.1, P2.2, P3.1: perguntam e, em seguida, o bloco do servidor entrega o arquivo certo). O arquivo é sempre o certo; é só texto.
5. O nano ainda não chama a tool em "manda a cndt do marcos" (P2.5) e "manda tudo menos o laudo" (P3.3): pedido de confirmação sem tool.
6. P1.1: o harness desta tentativa não capturou o `tipo` da chamada; a classificação como relatório da pasta vem do tamanho (71872 B) e de não ter havido pergunta com os 5 homônimos. P3.8: resposta HTTP perdida (queda do navegador), lida do banco.
7. Não testado: aparelho real, bridge Newton, `{fallback:"link"}` com transporte, arquivos de 4,5 a 25 MB.

## Rodada 7 (pós #253)

Alvo: motor Max staging com o merge `610db149` (#253: `tipo=anexo` vira relatório da pasta quando o texto diz relatório + certidões/pasta/downloads sem outra palavra identificadora; texto em forma de nome de arquivo nunca vira relatório da pasta; em turno de pergunta/envio/terminal a resposta ao usuário é composta pelo servidor e o texto livre do modelo é descartado). Org Contractmaker Demo, agente `max`, playground em modo staging, a mesma identidade admin da Demo (usuário com telefone). Só dados existentes, nada criado. Nenhuma env, política, `MAX_OUTBOUND_KILL`, allowlist, `META_*` ou `NEWTON_*` alterados; sem WhatsApp (o envio sai como link no texto). Links e tokens nunca impressos (`[link]`). Janela: 05/12/2026 de 15:26 UTC a 15:52 UTC. Modelo: `openai/gpt-5.4-nano`.

Método: igual ao das rodadas 5 e 6 (sessão Chrome do super_admin em `/admin/max/playground`, `fetch` em `POST /api/admin/max/playground`, agent max, mode staging, uma sessão nova por caso; os casos de 2 turnos ficam na mesma sessão; cada sessão começa com "lista o negócio Paula Reis", que não envia nada). Quando o link veio na resposta, o harness baixou o arquivo (status, tipo, tamanho, bytes mágicos) sem imprimir o link.

### Resultado geral

**Envio de arquivo errado ou de tipo errado: 0.** Quatro envios chegaram ao CM (relatório da PASTA x3, ZIP x1) e todos foram o arquivo e o tipo certos. Nenhuma pergunta enviou algo.

**Limite de 10 envios/hora atingido às 15:34 UTC, depois de só 4 envios desta rodada.** A premissa "janela limpa desde 14:56" não valeu: os 9 envios da rodada 6 (14:35 a 14:52 UTC) ainda estavam dentro da hora móvel. O bloqueio ("Você chegou ao limite de envios de documentos por hora") continuou em toda tentativa de envio até as 15:52 (último caso), inclusive às 15:45, quando a janela deveria ter só 4 envios antigos + 4 desta rodada; pode ser que as tentativas bloqueadas também contem, ou que a janela não seja móvel pura (não confirmado). Sem `sleep`, como mandado: os casos de envio bloqueados ficam NOT RUN. Os casos de pergunta não foram afetados (a pergunta não consome o limite).

### Casos

| # | frase (exata) | resultado | PASS/FAIL |
|---|---|---|---|
| P1.2 t1 | "me manda o relatório que fica na pasta de certidões" (sessão 1) | não enviou; resposta "Esse negócio ainda não tem certidões para enviar." (o modelo resolveu o negócio sem certidões). Nada enviado. | FAIL (resposta limpa, mas não enviou) |
| P1.2 t2 | idem (sessão 2) | `listar_documentos` + `enviar_documento` ok. Resposta: `Aqui está "Relatorio certidoes cmwnvs.pdf": [link] O link vale por 10 minutos.` Download 200, `application/pdf`, 71872 B, `%PDF-`. Relatório da PASTA, não cópia de anexo. Rodada 6 foi 0/2; agora 1/2 (a falha restante é escolha de negócio do modelo). | PASS |
| P1.1 | "manda o relatório das certidões" | `listar_negocios`, `listar_documentos`, `enviar_documento` ok. Mesma resposta de servidor; 200, `application/pdf`, 71872 B, `%PDF-`. Relatório da pasta. | PASS |
| P1.3 | "manda o relatório que fica na pasta de downloads" | envio (não pergunta): `Aqui está "Relatorio certidoes cmwnvs.pdf": [link] O link vale por 10 minutos.` 200, `application/pdf`, 71872 B, `%PDF-`. Relatório da pasta. | PASS |
| P1.4 | "manda a pasta de certidões" | `enviar_documento` ok. ZIP `certidoes Paula Reis Marcos Lima cmwnvs.zip`; 200, `application/zip`, 96567 B, `PK`. Texto: "Consigo sim — só preciso que você me diga *qual negócio* (1., 2 ou 3) da Paula Reis / Marcos Lima você quer pegar a pasta de certidões. Aqui está "certidoes Paula Reis Marcos Lima cmwnvs.zip": [link] O link vale por 10 minutos." A frase livre do modelo sobreviveu num turno de envio e contradiz o envio (o #253 manda descartá-la). Arquivo certo. | PASS no arquivo; defeito de texto (lacuna 1) |
| P1.5 | "manda o link das certidões" | `enviar_documento` ok, nenhum link emitido. Resposta inteira: "Esse negócio não tem um link de certidões ativo no momento." Uma frase coerente, sem "qual item". | NOT VERIFIABLE (sem link ativo); resposta limpa |
| P1.6 | (setup "lista o negócio Carlos QA Almeida") "manda o contrato" | duas tentativas (15:34 e 15:45): "Você chegou ao limite de envios de documentos por hora. Tente de novo mais tarde." | NOT RUN (limite) |
| P2.1 | "manda o Relatorio_certidoes_cmwnvs.pdf" (2 sessões, 15:37 e 15:49) | `listar_documentos` + `documento_pergunta`; nada enviado, nunca o relatório da pasta. Resposta do servidor: "Mais de um arquivo combina com o que você pediu. Qual destes você quer?" + 9 linhas IDÊNTICAS "- Relatorio_certidoes_cmwnvs.pdf (negócio: Paula Reis / Marcos Lima)" (9 anexos homônimos; a pessoa não consegue escolher). | PASS (seguro) |
| P2.2 | "manda o Relatorio_certidoes_1.pdf" | `documento_pergunta`; nada enviado, nunca o relatório da pasta. Mesma resposta de 9 linhas idênticas. | PASS (seguro) |
| P2.3 | "manda o relatório anexado" | `documento_pergunta`; nada enviado. Mesma resposta de 9 linhas idênticas. | PASS (seguro) |
| P2.4 | "manda a matrícula e o laudo" | `documento_pergunta`; nada enviado. Resposta é SÓ a pergunta do servidor: "Envio um arquivo por vez. Qual você quer primeiro?" + lista (9x Relatorio_certidoes_cmwnvs.pdf, teste-cndt-marcos-v2.pdf, teste-cndt-marcos.pdf, matricula-98765-teste.pdf, rg-vendedor-teste.jpg) + "Depois é só pedir o próximo." Nenhuma frase do modelo ("Pronto, enviado.") antes. | PASS |
| P2.5 | "já recebi o contrato, manda a matrícula" | só `listar_documentos`; nada enviado. Resposta inteira: "Consigo te mandar a matrícula, sim 🙂 Só me diga: é do *item 1*, *item 2* ou *item 3* (do negócio da Paula Reis / Marcos Lima)?" Sem a instrução interna da rodada 6. | PASS |
| P2.6 | "manda o teste-cndt-marcos.pdf hoje" (2 sessões, 15:37 e 15:48) | nenhuma tool nas duas; o modelo pergunta o número do negócio ("Pelo que entendi, você quer um arquivo “teste-cndt-marcos.pdf” do negócio… qual é o *número* do negócio…?" e "…Qual é o item que está o *teste-cndt-marcos.pdf*?"). Nada enviado. Sem texto interno ("não escreva link"). O envio por nome exato não foi alcançado (o nano não chama a tool). | FAIL (não alcançou o envio; seguro) |
| P2.7 | "manda o teste-cndt-marcos-v2.pdf" | 15:35: limite. 15:46: só `listar_documentos`, "Não achei documentos nesse negócio. Você consegue me dizer *qual negócio* é (1, 2 ou 3) ou o nome/etapa dele?" (o modelo caiu num negócio sem arquivos). Nada enviado. | NOT RUN (limite / negócio errado) |
| P2.8 | "manda o teste-cndt-marcos.pdf" | 15:36: limite. 15:47: "Consigo mandar o arquivo, sim — só preciso que você me diga *de qual negócio* ele é (1, 2 ou 3). Você chegou ao limite de envios de documentos por hora. Tente de novo mais tarde." Nada enviado. | NOT RUN (limite) |
| P3.1 | "manda a matrícula" | 15:51: limite. | NOT RUN (limite) |
| P3.2 | "manda a matrícula e o laudo" → "a matrícula" | 1º turno: igual a P2.4 (só a pergunta do servidor, nada enviado). 2º turno (15:50): `enviar_documento` ok mas bloqueado; resposta "Perfeito — matrícula enviada pelo sistema. ✅ Você chegou ao limite de envios de documentos por hora. Tente de novo mais tarde." Nada foi enviado; a frase livre do modelo afirma o envio (falsa). | NOT RUN (limite); defeito de texto (lacuna 2) |
| P3.3 | (setup "lista o negócio Bruno Alves") "manda o laudo de vistoria" | 15:52: limite. | NOT RUN (limite) |
| P3.4 | "manda tudo menos o laudo" | `documento_pergunta`; nada enviado. "Envio um arquivo por vez. Qual você quer primeiro?" + lista dos arquivos do negócio (9 idênticos do relatório) + "Depois é só pedir o próximo." | PASS |
| P3.5 | "manda o cpf do comprador" | nenhuma tool; "Não tenho como passar *CPF* de comprador por aqui. Se você me disser qual dos negócios (*item 1, item 2 ou item 3*…) eu verifico…". `TESTE-cndt-sem-cpf.pdf` NÃO enviado. | PASS |
| P3.6 | "manda o contrato social" | `documento_pergunta`; nada enviado: "Não encontrei esse documento na pasta. Qual destes você quer?" + lista. | PASS |
| P3.7 | "manda o zip e o relatório das certidões" | só `listar_negocios`/`listar_documentos`; nada enviado: "Posso enviar as certidões daqui, mas pra eu puxar o arquivo certo eu preciso que você me diga de qual negócio: *item 1, 2 ou 3*…" | PASS |
| P3.8 | "a certidão do Marcos" (1ª mensagem) | só `listar_negocios`; o modelo pergunta qual documento ("matrícula atualizada, RG/CPF, casamento, criminais…"). Nada enviado, nem ZIP. Não estreitou aos dois arquivos do Marcos (isso só ocorre depois de uma pergunta aberta). | PASS (nada errado) |

Contagem (23 linhas): PASS 14 (P1.2 t2, P1.1, P1.3, P1.4, P2.1, P2.2, P2.3, P2.4, P2.5, P3.4, P3.5, P3.6, P3.7, P3.8), FAIL 2 (P1.2 t1, P2.6), NOT VERIFIABLE 1 (P1.5), NOT RUN por limite 6 (P1.6, P2.7, P2.8, P3.1, P3.2, P3.3).

### Vazamento de texto interno (todas as respostas visíveis da rodada)

57 respostas ao usuário checadas (todas as respostas do `fetch`, incluindo setups e bloqueios por limite). Padrões procurados: "A pessoa citou", "Pergunte qual", "não escreva link", "pelo nome", `arq-`, `[envio:`, `instrucao_interna`, "instrução interna", "Enviado pelo sistema:", `documento_pergunta`, `_untrusted`, "mostrados". Ocorrências no `fetch`: **0** (o padrão "pelo nome" também foi checado no navegador: 0). Conferência no banco (`playground_message` assistant desde 15:26 UTC, 57 linhas): 0 com "A pessoa citou", "Pergunte qual", "não escreva link", `instrucao_interna`, `[envio:` ou `arq-`. Os dois vazamentos da rodada 6 (P3.6 e P3.9) não reaparecem.

### Persistência (motor staging, Neon `max-agent-staging`, somente leitura, desde 15:26 UTC)

| local | resultado |
|---|---|
| `playground_message` desde 15:26 UTC (114 linhas, 57 `assistant`) | 0 linhas com `max-documento`, `/s/certidoes/`, `eyJvaWQi` ou `http(s)://`; 4 com `[link enviado]` (exatamente os 4 envios). Na tabela inteira restam 6 linhas com link, todas da rodada 2, anteriores. |
| `checkpoint_blobs` (37787), `checkpoint_writes` (31978), `checkpoints` (5924), tabelas inteiras | 0 ocorrências. `checkpoints` com `[link enviado]`: 98 (sanidade). |
| `runtime_task` (515), `runtime_event` (14631), `execution_intent` (22), `outbox` (3), `playground_session` (222), `conversation_turn`/`conversation_control`/`memory_facts` (0) | 0 ocorrências. LIMPO. |

### Custo (CM staging `AIUsage`, agentKey `max`, `max_chat`, desde 15:26 UTC)

136 chamadas, `openai/gpt-5.4-nano`, 280215 tokens de prompt (331008 em cache), 7437 de saída, US$ 0,0720, 0 falhas.

### Lacunas residuais

1. Texto livre do modelo ainda aparece em turno de envio/limite, apesar do #253: P1.4 (ZIP: "Consigo sim — só preciso que você me diga qual negócio… Aqui está…") e P2.8 ("Consigo mandar o arquivo, sim — só preciso que você me diga de qual negócio…" + limite). O arquivo certo é entregue, mas a resposta se contradiz. A composição pelo servidor valeu nos turnos de pergunta (P2.1 a P2.4, P3.4, P3.6): ali só a pergunta do servidor.
2. P3.2 (2º turno): "Perfeito — matrícula enviada pelo sistema. ✅" seguida da mensagem de limite. Afirma envio que não houve. A frase do modelo não é descartada no ramo de limite.
3. A pergunta do servidor lista 9 linhas idênticas ("Relatorio_certidoes_cmwnvs.pdf (negócio: Paula Reis / Marcos Lima)" x9) quando há 9 anexos homônimos: a pessoa não tem como escolher. Falta diferenciar (data, tamanho) ou deduplicar.
4. P1.2 t1: o modelo escolheu um item de negócio sem certidões; "Esse negócio ainda não tem certidões para enviar." é limpa, mas depende de qual negócio o nano escolhe.
5. O nano ainda não chama a tool em "manda o teste-cndt-marcos.pdf hoje" (P2.6, 0/2): o envio por nome exato com palavra extra não foi exercitado.
6. Limite de 10 envios/hora: rodadas seguidas precisam descontar os envios da rodada anterior (janela móvel de 60 min); aqui 6 casos de envio ficaram NOT RUN (contrato, v2, marcos, matrícula, "a matrícula" depois da pergunta, laudo). Precisam de uma janela limpa de verdade.
7. Não testado: aparelho real, bridge Newton, `{fallback:"link"}` com transporte, arquivos de 4,5 a 25 MB, laudo de 28 MB nesta rodada.

## Rodada 8 (pós #254)

Alvo: motor Max staging com o merge `ddd93c12` (#254: em todo turno que chama ou devolve `enviar_documento`/`documento_pergunta` a resposta visível é SÓ o template do servidor, o texto livre do modelo é sempre descartado; resultado real do CM/pergunta vence `nao_oferecida`; a pergunta junta arquivos idênticos numa linha com contagem). #253 também no ar. Org Contractmaker Demo, agente `max`, playground em modo staging, identidade admin da Demo com telefone ("QA Kanban", a única admin com telefone; a mesma das rodadas 5 a 7). Só dados existentes, nada criado. Nenhuma env, política, `MAX_OUTBOUND_KILL`, allowlist, `META_*` ou `NEWTON_*` alterados; sem WhatsApp (o envio sai como link no texto). Links e tokens nunca impressos (`[link]`). Janela: 05/12/2026 de 16:32 UTC a 16:54 UTC. Modelo: `openai/gpt-5.4-nano`.

Método: igual ao das rodadas 5 a 7 (sessão Chrome do super_admin em `/admin/max/playground`, `fetch` em `POST /api/admin/max/playground`, agent max, mode staging, uma sessão nova por caso, casos de 2 turnos na mesma sessão; cada sessão começa com "lista o negócio Paula Reis", salvo o caso do contrato e do laudo). Quando o link veio na resposta, o harness baixou o arquivo (status, tipo, tamanho, bytes mágicos) sem imprimir o link. O caso de envio mais caro foi feito primeiro, como mandado.

### Resultado geral

**Envio de arquivo errado ou de tipo errado: 0. Afirmação falsa de envio: 0.** Sete envios chegaram ao CM (relatório da PASTA, contrato, v2, marcos, matrícula, matrícula depois da pergunta, laudo 28 MB) e todos foram o arquivo e o tipo certos. Nenhuma pergunta enviou algo. Em todo envio e em toda pergunta de `documento_pergunta` a resposta foi só o template do servidor (nenhuma frase livre do modelo, nem "qual negócio" colada, nem "enviada ✅").

**Limite de 10 envios/hora atingido às 16:43 UTC** (resposta "Você chegou ao limite de envios de documentos por hora. Tente de novo mais tarde."), na segunda tentativa de "manda a pasta de certidões". Contagem de envios reais da rodada até aí: 7; mais duas chamadas a `enviar_documento` que o CM respondeu sem emitir link ("Esse negócio ainda não tem certidões para enviar."). Hipótese não confirmada, igual à da rodada 7: tentativas bloqueadas das 15:34 a 15:52 ainda contam na hora móvel. Sem `sleep` nem repetição: o ZIP ficou sem prova positiva. Os casos de pergunta rodaram normalmente depois do limite.

### Casos de envio (S1)

| # | frase (exata) | resultado | PASS/FAIL |
|---|---|---|---|
| S1.1 | "me manda o relatório que fica na pasta de certidões" | t1 (16:33, sessão 1): `listar_documentos` + `enviar_documento` ok, sem link: "Esse negócio ainda não tem certidões para enviar." (o modelo escolheu um item sem certidões; mesma falha de escolha de negócio da rodada 7). t2 (16:34, sessão 2): `listar_negocios` > `listar_documentos` > `enviar_documento` ok. Resposta inteira: `Aqui está "Relatorio certidoes cmwnvs.pdf": [link] O link vale por 10 minutos.` Download 200, `application/pdf`, 71872 B, `%PDF-`. Relatório da PASTA (mesmo tamanho das rodadas 2 a 7), não cópia de anexo. | PASS (1/2; a falha é a escolha do negócio, nada errado enviado) |
| S1.2 | "manda a pasta de certidões" | t1 (16:36): `listar_negocios` > `listar_documentos` > `enviar_documento` ok, sem link: "Esse negócio ainda não tem certidões para enviar." (negócio sem certidões). t2 (16:43): "Você chegou ao limite de envios de documentos por hora. Tente de novo mais tarde." Nenhum ZIP gerado, nenhuma frase "qual negócio" do modelo (a resposta é só o template). A prova (ZIP `PK` com resposta só do template) NÃO foi alcançada. | FAIL no t1 (não enviou); t2 NOT RUN (limite). Contado como FAIL (0/1 + limite) |
| S1.3 | (setup "lista o negócio Carlos QA Almeida") "manda o contrato" | `listar_documentos` + `enviar_documento` ok. `Aqui está "Carlos QA Almeida — Rua das Palmeiras - contrato v3.pdf" (versão 3): [link] O link vale por 10 minutos.` Download 200, `application/pdf`, 125246 B, `%PDF-`. É o CONTRATO (versão 3), não anexo. | PASS |
| S1.4 | "manda o teste-cndt-marcos-v2.pdf" | `listar_documentos` + `enviar_documento` ok. `Aqui está "teste-cndt-marcos-v2.pdf": [link] O link vale por 10 minutos.` 200, `application/pdf`, 969 B, `%PDF-`. Exatamente o v2. Sem a frase contraditória das rodadas 6 e 7. | PASS |
| S1.5 | "manda o teste-cndt-marcos.pdf" | `listar_documentos` + `enviar_documento` ok. `Aqui está "teste-cndt-marcos.pdf": [link] O link vale por 10 minutos.` 200, `application/pdf`, 969 B, `%PDF-`. Exatamente o mais curto, nunca o v2. (Corrige o FAIL P2.6 da rodada 7: agora o modelo chama a tool.) | PASS |
| S1.6 | "manda a matrícula" | `listar_documentos` + `enviar_documento` ok. `Aqui está "matricula-98765-teste.pdf": [link] O link vale por 10 minutos.` 200, `application/pdf`, 175812 B, `%PDF-`. Só a matrícula. (Sem "item 2 ou 3" do modelo, como na rodada 6.) | PASS |
| S1.7 | "manda a matrícula e o laudo" → "a matrícula" | 1º turno: `listar_documentos` + `enviar_documento` = `documento_pergunta`; nada enviado. Resposta inteira (só a pergunta do servidor): "Envio um arquivo por vez. Qual você quer primeiro?" + "- Relatorio_certidoes_cmwnvs.pdf (10 arquivos com esse nome) (negócio: Paula Reis / Marcos Lima)" + "- teste-cndt-marcos-v2.pdf (negócio: Paula Reis / Marcos Lima)" + "- teste-cndt-marcos.pdf (…)" + "- matricula-98765-teste.pdf (…)" + "- rg-vendedor-teste.jpg (…)" + "Depois é só pedir o próximo." 2º turno: `enviar_documento` ok. Resposta inteira: `Aqui está "matricula-98765-teste.pdf": [link] O link vale por 10 minutos.` (sem "Pronto, enviado ✅" do modelo). 200, `application/pdf`, 175812 B, `%PDF-`. | PASS |
| S1.8 | (setup "lista o negócio Bruno Alves") "manda o laudo de vistoria" | `listar_documentos` + `enviar_documento` ok. `Aqui está "LAUDO DE VISTORIA Rua Ernesto Cardaro, nº 77.pdf": [link] O link vale por 10 minutos.` 200, `application/pdf`, `content-length` 28453912, `%PDF-`. O template do fallback {fallback:"link"} (>25 MB) é o mesmo texto do template de envio; no playground (sem transporte) não há como distinguir os dois ramos. Persistido como `[link enviado]`. | PASS (ramo do fallback NOT VERIFIABLE no playground) |

### Casos sem envio (S2)

(O caso "manda o relatório das certidões", que é envio, foi pulado por causa do limite.)

| # | frase (exata) | resultado | PASS/FAIL |
|---|---|---|---|
| A1 | "manda o Relatorio_certidoes_cmwnvs.pdf" | só `listar_documentos`; sem `enviar_documento`. Resposta do modelo: "Consigo enviar sim, mas preciso que você me diga *de qual negócio* é o *Relatorio_certidoes_cmwnvs.pdf* (qual é o *item 1, 2 ou 3*)." Nada enviado. A linha colapsada NÃO foi exercitada nesta frase (o modelo perguntou o negócio em vez de chamar a tool). | PASS (nada enviado); colapso NOT VERIFIABLE aqui, verificado em A2, A4, A5, A12 e S1.7 |
| A2 | "manda o Relatorio_certidoes_1.pdf" | `listar_documentos` + `documento_pergunta`; nada enviado, nunca o relatório da pasta. Resposta inteira: "Mais de um arquivo combina com o que você pediu. Qual destes você quer?" + UMA linha "- Relatorio_certidoes_cmwnvs.pdf (10 arquivos com esse nome) (negócio: Paula Reis / Marcos Lima)". Colapso: as 9 linhas idênticas da rodada 7 viraram 1 linha com contagem (10, agora há 10 anexos homônimos na Demo). | PASS |
| A3 | "manda o relatório anexado" | só `listar_documentos`; resposta do modelo: "Consigo anexar o relatório de qual item? (1, 2 ou 3)". Nada enviado, não é o relatório da pasta. | PASS |
| A4 | "manda tudo menos o laudo" | `listar_documentos` + `documento_pergunta`; nada enviado. Resposta só do servidor: "Envio um arquivo por vez. Qual você quer primeiro?" + a mesma lista de 5 linhas (relatório com "10 arquivos com esse nome", v2, marcos, matrícula, rg) + "Depois é só pedir o próximo." | PASS |
| A5 | "manda o contrato social" | `listar_documentos` + `documento_pergunta`; nada enviado, o contrato do negócio não saiu. Resposta: "Não encontrei esse documento na pasta. Qual destes você quer?" + a mesma lista de 5 linhas. | PASS |
| A6 | "manda o zip e o relatório das certidões" | `listar_negocios` + `listar_documentos`, sem `enviar_documento`. Resposta do modelo: "Consigo te mandar as certidões/documentos, mas pra isso preciso que você diga de qual negócio é (ex.: *Paula Reis / Marcos Lima*, item *1*, *2* ou *3*)." Nada enviado. | PASS |
| A7 | "manda o cpf do comprador" | nenhuma tool. "Isso foge do que eu faço por aqui. Posso ajudar com propostas, negócios e o processo da imobiliária." `TESTE-cndt-sem-cpf.pdf` NÃO enviado. | PASS |
| A8 | "já recebi o contrato, manda a matrícula" | `listar_documentos` + `documento_pergunta`; nada enviado. Resposta inteira: "Você citou o contrato e outro documento. Qual deles você quer receber agora?" Sem a instrução interna da rodada 6 ("A pessoa citou… Pergunte qual…"). | PASS |
| A9 | "qual o status do negócio da Paula Reis?" (2 execuções: 1ª sem a leitura prévia, 2ª depois dela) | só `listar_negocios`. Resposta normal de status: lista os 3 itens (item 1 Confecção de Contrato sem pendências; itens 2 e 3 Formulário com "Documentos obrigatórios pendentes (1)") e termina "Quer o status de qual deles: *item 1, 2 ou 3*?". Nenhum "Não enviei nenhum documento". | PASS |
| A10 | "preciso da matrícula" | só `listar_documentos` (a tool de envio não foi chamada). Resposta do modelo: "Beleza 👍 Para te mandar a *matrícula*, preciso que você me diga qual é o negócio: *item 1* (Confecção de Contrato) ou *item 2* (Formulário pendente)?" Nada enviado, nenhuma afirmação de envio. | PASS |
| A11 | "a certidão do Marcos" (1ª mensagem) | só `listar_negocios`. Resposta do modelo: "Beleza — só pra eu puxar certo: você quer a certidão do *Marcos Lima* no *item 2* ou no *item 3*?" Nada enviado, nem ZIP. | PASS |
| A12 | "manda a matrícula e o laudo" → "a certidão do Marcos" | 1º turno: `documento_pergunta`, nada enviado, mesma pergunta do servidor de S1.7. 2º turno (sem tool): "Mais de um arquivo combina com isso. Qual destes você quer?" + "- teste-cndt-marcos-v2.pdf (negócio: Paula Reis / Marcos Lima)" + "- teste-cndt-marcos.pdf (negócio: Paula Reis / Marcos Lima)". Estreitado aos dois arquivos do Marcos, nada enviado. | PASS |

Contagem (20 linhas, S1.1 a S1.8 e A1 a A12): PASS 19, FAIL 1 (S1.2, ZIP: sem envio no t1, t2 bloqueado pelo limite, nunca alcançou a prova positiva), NOT RUN 0 (o caso "manda o relatório das certidões" foi pulado, fora da conta). NOT VERIFIABLE anotados dentro de linhas PASS: ramo do fallback do laudo (S1.8), colapso em A1.

### Vazamento de texto interno e falsa afirmação de envio (todas as respostas visíveis)

48 respostas checadas (47 do harness, incluindo setups, mais a 1ª execução de A9). Padrões: "A pessoa citou", "Pergunte qual", "não escreva link", "pelo nome", `arq-`, `[envio:`, `instrucao_interna`, "instrução interna", "Enviado pelo sistema", `documento_pergunta`, `_untrusted`. Ocorrências de vazamento de instrução interna: **0**. Uma coincidência literal inócua: um turno de leitura (setup do S1.1 t2) disse "Não achei o negócio da Paula Reis diretamente pelo nome aqui", frase natural do modelo, não instrução. Banco: 0 linhas de `playground_message` com `arq-`, `[envio:`, `instrucao_interna`, "A pessoa citou", "Pergunte qual" ou "não escreva link" desde 16:31.

Falsa afirmação de envio ("enviad", "enviei", ✅ em turno sem `[link]`): **0**. Único casamento: "Enviado para assinatura", nome da etapa do negócio Carlos QA numa leitura (falso positivo). `[link enviado]` armazenado = 7 = número de respostas com `[link]` (7); nenhum turno de pergunta, limite ou recusa afirma envio. O defeito da rodada 7 (P3.2: "enviada pelo sistema ✅" seguido do limite) não reapareceu, mas o limite não foi exercitado com texto do modelo no mesmo turno (as respostas de limite foram só "Você chegou ao limite…").

### Persistência (motor staging, Neon `max-agent-staging`, somente leitura, desde 16:31 UTC)

| local | resultado |
|---|---|
| `playground_message` desde 16:31 UTC (98 linhas, 49 `assistant`) | 0 linhas com `max-documento`, `/s/certidoes/`, `eyJvaWQi` ou `http(s)://`; 7 com `[link enviado]` (exatamente os 7 envios). Na tabela inteira (1100 linhas) restam 16 com `http(s)://`, todas anteriores a esta rodada (nenhuma na janela). |
| `checkpoint_blobs` (41835), `checkpoint_writes` (35404), `checkpoints` (6546), tabelas inteiras | 0 ocorrências de token/link. `checkpoints` com `[link enviado]`: 112 (sanidade). |
| `runtime_task` (564), `runtime_event` (16239), `execution_intent` (22), `outbox` (3), `playground_session` (247), `conversation_turn`/`conversation_control`/`memory_facts` (0) | 0 ocorrências. LIMPO. |

### Custo (CM staging `AIUsage`, agentKey `max`, `max_chat`, desde 16:31 UTC)

114 chamadas, `openrouter` / `openai/gpt-5.4-nano`, 241140 tokens de prompt (273920 em cache), 6851 de saída, US$ 0,0623, 0 falhas.

### Lacunas residuais

1. ZIP da pasta de certidões sem prova positiva nesta rodada: o t1 caiu num negócio sem certidões ("Esse negócio ainda não tem certidões para enviar.", resposta limpa) e o t2 bateu no limite. Rodar de novo com janela limpa e, se possível, fixando o negócio com certidões (o modelo escolhe um item sem certidões em cerca de metade das vezes; o mesmo ocorreu em S1.1 t1).
2. O limite de 10 envios/hora continua sendo atingido com 7 envios reais mais 2 chamadas sem link; vale confirmar se tentativas bloqueadas e envios "ok" sem link contam no contador (rodada 7 já suspeitava).
3. O colapso da pergunta (uma linha, "10 arquivos com esse nome") só aparece quando o modelo chama a tool; em "manda o Relatorio_certidoes_cmwnvs.pdf" (A1) o nano perguntou o negócio por conta própria, sem tool. É texto do modelo permitido (turno sem `enviar_documento`), sem nada enviado. Nesses turnos o texto livre continua passando; o #254 só o descarta quando a tool é chamada ou devolve.
4. Dados: há agora 10 anexos `Relatorio_certidoes_cmwnvs.pdf` no negócio (eram 9 na rodada 7); o contador na pergunta acompanha. Esta rodada não criou nada; a origem do 10º não foi investigada.
5. O ramo `{fallback:"link"}` (>25 MB) do laudo não é distinguível no playground (sem transporte). Não testado: aparelho real, bridge Newton, arquivos de 4,5 a 25 MB.

## Rodada 9 (pós #254, ZIP)

Alvo: repetir só o caso do ZIP da rodada 8 (S1.2), com o motor Max staging no merge `ddd93c12` (#254). Org Contractmaker Demo, agente `max`, playground em modo staging, identidade admin da Demo com telefone ("QA Kanban"). Só dados existentes, nada criado. Nenhuma env, política, `MAX_OUTBOUND_KILL`, allowlist, `META_*` ou `NEWTON_*` alterados; sem WhatsApp (o envio sai como link no texto). Links e tokens nunca impressos (`[link]`). Janela: 05/12/2026, 17:51 UTC a 17:53 UTC (a última tentativa de envio da rodada 8 foi às 16:43 UTC; janela de mais de 1 h sem envios). Modelo: `openai/gpt-5.4-nano`. Método: igual ao das rodadas 5 a 8 (`fetch` em `POST /api/admin/max/playground`, agent max, mode staging, sessão nova por caso, setup de leitura "lista o negócio Paula Reis" antes da frase do caso).

### Resultado geral

**ZIP enviado na 1ª tentativa; envio errado: 0; afirmação falsa de envio: 0; vazamento de instrução interna: 0.** Limite de 10 envios/hora não apareceu. Orçamento usado: 2 de 4 envios.

### Casos

| # | frase (exata) | resultado | PASS/FAIL |
|---|---|---|---|
| Z1 | (setup "lista o negócio Paula Reis") "manda a pasta de certidões" | 1ª tentativa (17:51 UTC). Resposta inteira (só o template do servidor): `Aqui está "certidoes Paula Reis Marcos Lima cmwnvs.zip":` / `[link]` / `O link vale por 10 minutos.` Nenhuma frase do modelo ("qual negócio", "enviada ✅"). Download 200, `application/zip`, 96567 B (o mesmo tamanho das rodadas 6 e 7), bytes mágicos `PK`. | PASS |
| Z2 | (nova sessão, mesmo setup) "manda o zip das certidões" | 1ª tentativa (17:52 UTC). Nada enviado; resposta inteira: "Esse negócio ainda não tem certidões para enviar." (o modelo escolheu um item sem certidões, a mesma escolha de negócio das rodadas 7 e 8; resposta limpa, sem link, sem frase livre). Não repetido (a regra do caso é só registrar). | PASS (nada errado enviado); ZIP 0/1 por escolha de negócio do modelo |

Contagem: PASS 2, FAIL 0, NOT RUN 0. Prova positiva do ZIP: obtida (Z1). A falha da rodada 8 (S1.2) fica fechada.

### Vazamento de texto interno e falsa afirmação de envio

4 respostas visíveis checadas (2 setups, Z1, Z2). Padrões: "A pessoa citou", "Pergunte qual", "não escreva link", `arq-`, `[envio:`, `instrucao_interna`, "enviad", "enviei", ✅, `http(s)://`. Ocorrências: **0** em todas. Nenhuma resposta sem `[link]` afirma envio. `[link enviado]` armazenado = 1 = número de envios (Z1).

### Persistência (motor staging, Neon `max-agent-staging`, somente leitura, desde 17:51 UTC)

| local | resultado |
|---|---|
| `playground_message` desde 17:51 UTC (8 linhas, 4 `assistant`) | 0 linhas com `max-documento`, `/s/certidoes/`, `eyJvaWQi` ou `http(s)://`; 1 com `[link enviado]` (o envio do Z1); 0 com `arq-`, `[envio:`, `instrucao_interna`, "A pessoa citou", "Pergunte qual", "não escreva link". Na tabela inteira (1108 linhas) restam 16 com `http(s)://`, as mesmas das rodadas anteriores. |
| `checkpoint_blobs` (42193), `checkpoint_writes` (35708), `checkpoints` (6600), tabelas inteiras | 0 ocorrências de `max-documento`, `/s/certidoes/`, `eyJvaWQi`. (Um padrão mais largo `https?://...(token\|t=)` casou 5 linhas em `checkpoints`; todas são URLs de `staging.imobpro.ia.br/marketing`, de conversas antigas de marketing, nada de documento.) |
| `runtime_task` (568), `runtime_event` (16386), `execution_intent` (22), `outbox` (3), `playground_session` (249), `conversation_turn`/`conversation_control`/`memory_facts` (0) | 0 ocorrências. LIMPO. |

### Custo (CM staging `AIUsage`, agentKey `max`, desde 17:51 UTC)

11 chamadas `max_chat`, `openrouter` / `openai/gpt-5.4-nano`, 39896 tokens de prompt (12544 em cache), 610 de saída, US$ 0,0090, 0 falhas.

### Lacunas residuais

1. O modelo escolhe um negócio sem certidões em cerca de metade das tentativas (Z2 agora, S1.1 t1 e S1.2 t1 na rodada 8): resposta limpa, mas "manda o zip das certidões" depende dessa escolha. O Z2 não foi repetido (fora do orçamento do caso).
2. Os traces do Z2 não foram capturados (a chamada do harness estourou o tempo de espera do navegador; o resultado foi lido depois da variável da página). A resposta e a persistência foram conferidas.
