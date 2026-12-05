# Newton bridge: envio de documento (PDF/ZIP) por WhatsApp

Investigação somente leitura, 04/12/2026 (seções 1 a 7 descrevem o estado ANTES da Task 5; a implementação e as decisões estão na seção "Decisões" no fim). Nenhuma rede tocada (exceto consulta à documentação pública da Z-API via Context7). Nenhum segredo lido ou impresso (`.env.local` do bridge: só os NOMES das variáveis e o valor não secreto `WHATSAPP_PROVIDER`).

Repos lidos:
- Bridge: `/Users/olavo/dev/imobpro/whatsapp-newton-bridge` (Next.js 16, hospedado na Vercel em `whatsapp.agentpro.ia.br`, README:11).
- Motor: `/Users/olavo/dev/imobpro/max-agent-document-send` (branch `feat/max-document-send-newton-bridge`, base 5dfe501).
- Snapshot do VPS: `/Users/olavo/dev/newton-vps-snapshot` (23/10/2026).

Observação de caminho: o helper `urlDeMidiaPermitida` está em `src/lib/transport/newton-media.ts`, não em `adapters/newton-media.ts`.

## 1. O `/api/send` já aceita documento/mídia?

Não. Só texto.

- `src/app/api/send/route.ts:7` (doc do contrato): `Body: { to, body, context?: { message_id } }`.
- `route.ts:32` tipa o corpo como `{ to?, body?, context? }`; `:39-41` exige `to` e `body` (sem `body` responde 400 `to e body obrigatórios`); `:43-48` valida `to` (`^\d{10,15}$` ou `^\d{10,25}-group$`).
- `route.ts:51-60`: chama `sendText` e responde `{ provider, messageId, raw }`; erro vira 500 `{ error, provider }` (`:61-65`). O `error` pode ecoar o corpo do provedor (o adapter do motor já descarta e guarda só o status, `newton-bridge.ts:58-61`).
- Auth: `Authorization: Bearer <BRIDGE_INTERNAL_TOKEN>` (`route.ts:17, 27-30`), comparação de string simples (`!==`), não em tempo constante; sem a env responde 503 (`:20-25`). `export const runtime = "nodejs"` (`:15`). Na época desta leitura a rota não declarava `maxDuration` (as duas rotas de webhook declaram 60: `webhook/route.ts:26`, `zapi-webhook/[secret]/route.ts:38`); a implementação da Task 5 passou a declarar `maxDuration = 60`.
- Limite de tamanho do corpo: não há código; vale o teto da plataforma (ver Q6/Q7).
- Nenhuma outra rota de envio existe: só `webhook`, `zapi-webhook/[secret]`, `salvy-sms-webhook`, `send`.
- `src/lib/whatsapp.ts:37-57`: a abstração só tem `sendText`; corta em 4096 (`:39`).
- README:164: "⏳ Mídia (imagem/doc com URL pública)" = outbound de mídia listado como pendente.
- Motor: `src/lib/transport/adapters/newton-bridge.ts:40` declara `documents: false`; teste `src/lib/__tests__/newton-bridge.test.ts:95` afirma isso; `docs/deploy-profiles.md:19` documenta "só texto".

## 2. Qual provedor está embaixo e o que isso implica

Dois provedores, escolhidos por `WHATSAPP_PROVIDER` (`whatsapp.ts:15-21`, default `meta`):
- `meta` (Cloud API oficial, `meta-cloud.ts:8` Graph v22.0).
- `zapi` (não oficial, WhatsApp Web por QR, `z-api.ts:3-12`).

Valor local de `WHATSAPP_PROVIDER` em `.env.local`: `zapi`. O motor assume o mesmo: `newton-bridge.ts:7` ("Z-API no número da Newcore") e `:13` ("a Z-API manda texto livre sempre"). O valor em produção na Vercel NÃO foi verificado (não toquei a rede).

Implicações para documento na Z-API:
- Sem janela de 24h e sem template (README:141). O ramo `window24h` do `sendDocument` do motor (`transport/index.ts`, `if (a.capabilities.window24h)`) é pulado para o `newton-bridge`.
- Endpoint de documento da Z-API (documentação pública, `developer.z-api.io/message/send-message-document`, via Context7): `POST {instanceBase}/send-document/{extension}` com `{ phone, document, fileName, caption? }`. `document` aceita URL ou Base64; `extension` (pdf, xlsx, docx...) vai no caminho. Limite de tamanho da Z-API e formato exato da resposta: NÃO verificados.
- O `instanceBase()` e os headers (`Client-Token`) já existem em `z-api.ts:20-30`; falta só uma função `sendDocument` análoga a `sendText` (`z-api.ts:270-288`).
- Risco de ban: README:92 e :144 ("Médio — número pode cair"). Mandar PDF a quem acabou de escrever é uso normal, mas é volume novo em número não oficial.
- Se um dia o provedor virar `meta`: documento seria `/media` + mensagem `document` (como o `prepararDocumento` do motor para a Meta, `src/lib/meta.ts:214-292`), com janela de 24h. Fora do escopo desta fase.

## 3. Mídia inbound hoje e mídia outbound existente

Inbound (existe, completo no código local):
- Meta: `meta-cloud.ts:66` tipa `document`; `webhook/route.ts:147-158` faz `getMediaUrl` + `downloadMedia` + base64 no forward (`meta-cloud.ts:149-168`).
- Z-API: `z-api.ts:49-55, 214-226` parseia `documentUrl/fileName/mimeType`; `zapi-webhook/[secret]/route.ts:154-163` baixa (`z-api.ts:247-253`, `fetch` sem auth) e manda base64 ao sidecar (`newton.ts:67`, `attachments[]`).
- Branch `origin/feat/newton-midia-url` (45946ff, 15/11/2026, NÃO mergeada em `origin/master`): troca o base64 por `mediaUrl` no corpo do `/agents/newton/run`, atrás de `NEWTON_V2_MEDIA` (desligada). É o que o motor consome em `newton-media.ts`.

Outbound de mídia: não existe em lugar nenhum, nem sem uso. Busca por `send-document|send-file|send-image|sendDocument` no `src` do bridge (master local) e por `send-document` no histórico git (`git log --all -S`): zero resultados. No snapshot do sidecar, "documento" aparece só em lógica de grupo/porteiro (`agent-run*.js`, `groups*.js`, `porteiro.js`), sem envio de arquivo. A única saída de WhatsApp do sidecar é via `WHATSAPP_BRIDGE_URL/TOKEN` (`proposal-tracker.js:17`), isto é, o mesmo `/api/send` de texto.

## 4. O repo local bate com a produção?

Não há como provar. Evidências e lacunas:
- Local `master` = 4adc2e8 (16/10/2026). `origin/master` = ddc7218 (26/10/2026, "rotear DM de telefones opt-in para o Newton v2", #5), 2 arquivos a mais (`newton.ts` +60, `zapi-webhook` +1). O clone local está atrás do remoto. `origin/feat/newton-midia-url` está 2 commits à frente de `origin/master`, sem merge.
- Árvore de trabalho limpa (só `.claude/` não rastreado).
- O bridge NÃO roda no VPS. Está na Vercel (README:11, `package.json` Next 16.2.5). O `newton-vps-snapshot` é cópia do SIDECAR (`openclaw-mvzp-sidecar-1`, container `node:20-alpine`), do compose e dos MCP servers (snapshot README); não contém o código do bridge. O sidecar chama o bridge via `WHATSAPP_BRIDGE_URL/TOKEN` (`ENV_NAMES.md`).
- O bridge não tem endpoint de versão/health (`find src`: só as 4 rotas acima). Não existe `.vercel/` nem `vercel.json` local; não sei se o projeto Vercel está ligado ao GitHub (auto-deploy) ou se o deploy é por CLI. O README só documenta `npx vercel link` + `npx vercel --prod` (README:72-79). Neste ambiente de trabalho não consultei a Vercel.
- Consequência: "sem git no VPS" não se aplica ao bridge. O procedimento de deploy é o da Vercel (conta do Olavo); quem pode: o Olavo (ou quem tiver acesso ao projeto Vercel). Antes de qualquer mudança é preciso confirmar na Vercel qual commit está no ar e o valor de `WHATSAPP_PROVIDER`.
- O sidecar legado também chama `/api/send` com `{to, body}`: qualquer mudança tem de ser aditiva.

## 5. Allowlist `urlDeMidiaPermitida`

`src/lib/transport/newton-media.ts:53-71`:
- Entrada string, 1 a 2048 caracteres (`MAX_URL_CHARS`, `:27`); `new URL()` válido.
- `https:` obrigatório; recusa usuário, senha e porta (`:63-64`).
- Host em minúsculas, sem ponto final; recusa vazio, `localhost`, `*.localhost` e qualquer IP literal (`isIP`, inclui `[::1]`) (`:65-68`).
- Host precisa ser IGUAL a um item de `NEWTON_MEDIA_HOSTS` (lista separada por vírgula, lida a cada chamada, `:37-42`); subdomínio só com entrada explícita `*.dominio` (não cobre o apex) (`:69`). Env vazia recusa tudo.
- A lista existe para o storage da Z-API no INBOUND (docstring `:44-52`; `docs/deploy-profiles.md:84`).

Para o host do Contractmaker: NÃO pôr o host do CM em `NEWTON_MEDIA_HOSTS` (misturaria a allowlist de entrada, storage de terceiro, com a de saída, nosso domínio). Já existe o helper certo para o envio: `src/lib/transport/documento.ts::urlDeDocumentoPermitida`, que exige `https`, sem credencial/porta/fragmento, host dentro de `origensDeDocumento()` e a forma EXATA `/api/public/max-documento?t=<token>` (caminho sem barra final; query só com o parâmetro `t`, valor `[A-Za-z0-9_.-]{8,}`; a forma antiga em path é recusada). Os hosts vêm do host de `CONTRACTMAKER_API_URL` (via `imobproBase()`) mais a env `MAX_DOCUMENTO_ORIGENS`. Para incluir o CM: nenhuma mudança de código, só garantir `CONTRACTMAKER_API_URL` ou `MAX_DOCUMENTO_ORIGENS` no deploy `newton-agent` (subdomínio de rede/staging do CM entram na segunda).

## 6. Protocolo mínimo proposto

```
POST {NEWTON_BRIDGE_URL}/api/send        Authorization: Bearer <BRIDGE_INTERNAL_TOKEN>
{ "to": "<dm|grupo>", "document": { "url": "https://<host-cm>/api/public/max-documento?t=<token>",
  "filename": "contrato.pdf", "mime": "application/pdf", "caption"?: "..." },
  "context"?: { "message_id": "..." } }
-> 200 { provider, messageId, raw }      (mesmo formato do texto)
```
`body` deixa de ser obrigatório quando houver `document`; os dois juntos = erro 400.

Quem baixa a URL: opção recomendada = o BRIDGE baixa (C). Comparação:

| Opção | Resumo | Veredito |
|---|---|---|
| A. Bridge repassa a URL à Z-API (`document: <url>`) | Zero bytes no bridge | Rejeitada: a credencial (link assinado, 10 min, 5 downloads) vai a um terceiro que a loga, pode refazer o download (gasta os 5) e não respeita nosso teto de 25 MB nem nossa recusa de redirect |
| B. Motor baixa e manda base64 no corpo do `/api/send` | Reaproveita `prepararDocumento`-like | Rejeitada: corpo de função serverless da Vercel tem teto de 4,5 MB (documentado pela Vercel, NÃO reverificado hoje); base64 infla 33%, então só caberiam ~3 MB reais, longe dos 25 MB |
| C. Motor só valida; bridge baixa da origem do CM, converte e chama `send-document/{ext}` da Z-API com base64 | Credencial fica entre dois serviços nossos; corpo para o bridge é JSON pequeno | Recomendada |

Detalhes de C:
- Motor: `prepareDocument` roda `urlDeDocumentoPermitida` (sem baixar, nada gasta do limite de 5) e devolve o trio para o envio; `sendPreparedDocument` faz o POST acima dentro do cinto. `DocumentoPreparado` hoje só tem `mediaId` (`types.ts:133-139`); precisa de um campo para a URL (preferível a esconder a URL em `mediaId`). Mime/filename passam por `nomeDeArquivoSeguro` e allowlist de mime (pdf, zip).
- Bridge: reimplementar a validação (defesa em profundidade, não confiar só no motor): `https`, sem credencial/porta/fragmento, host IGUAL a env nova (ex.: `BRIDGE_DOCUMENT_HOSTS`), caminho EXATO `/api/public/max-documento` com a query só `?t=<token>`, sem IP/localhost; `fetch` sem credencial, `redirect: "manual"` (ou `error`), teto de bytes conferido no `Content-Length` e na leitura em pedaços (25 MB, igual ao motor), corpo vazio recusado, `%PDF`/magic bytes conferidos se `mime` for PDF; extensão da Z-API derivada do `mime` (allowlist), nunca do nome.
- Segredo em log: o bridge loga hoje com `console` e o erro da Z-API pode ecoar (`z-api.ts:285`). Para documento, logar só host e motivo; nunca URL (o caminho é a credencial), nunca o corpo base64. Resposta de erro sem eco da URL.
- Limites de execução: `/api/send` não declara `maxDuration`; a rota precisa de `export const maxDuration = 60` (como os webhooks). Memória: buffer de até 25 MB + base64 (~33 MB) + JSON em memória, aceitável para uma função de 1 GB; vale baixar o teto deste canal com `MAX_DOCUMENTO_ENVIO_MAX_BYTES` (o motor já lê essa env) para ~10 MB até medir.
- Idempotência: não há chave. O cinto do motor pode reenviar após timeout de 15 s (`NEWTON_BRIDGE_TIMEOUT_MS`, `http.ts:29`) e duplicar o arquivo ao cliente, além de gastar mais downloads do link. O timeout do envio de documento precisa ser maior que o do texto (download + upload à Z-API), e o bridge deve devolver rápido OU aceitar `idempotencyKey` simples. Decidido na Task 5: timeout próprio de 45 s (`NEWTON_BRIDGE_DOCUMENT_TIMEOUT_MS`) e lacuna de idempotência aceita e documentada (ver "Decisões").
- Aditivo: texto continua idêntico (sidecar legado usa o mesmo endpoint).

## 7. Riscos e bloqueios

- Exige mudança no bridge (nova função `sendDocument` em `z-api.ts`, ramo em `whatsapp.ts`/`send/route.ts`, env de hosts, `maxDuration`) e deploy na Vercel pelo Olavo. O motor sozinho não resolve. Por isso o veredito não é VIABLE puro.
- Estado de produção do bridge desconhecido: clone local atrás do remoto, branch de mídia por URL não mergeada, sem endpoint de versão. Confirmar na Vercel o commit no ar e `WHATSAPP_PROVIDER=zapi` antes de implementar.
- Se o bridge em produção estiver em `meta` (improvável pelo contexto), o envio livre de documento fica sujeito à janela de 24h e o plano muda.
- Z-API não oficial: ban de número (README:144). Mitigar com piloto restrito (`assertWhatsAppPilotRecipient` já existe no motor) e nunca disparo em massa (regra do projeto: só corretores).
- Z-API: limite de tamanho do base64 e formato da resposta de `send-document` não verificados; testar com um PDF pequeno e um de ~10 MB num número de teste antes de liberar 25 MB.
- Teto de corpo de 4,5 MB da Vercel é a razão de a opção B não servir; não foi reverificado hoje na documentação da Vercel.
- O link do CM é credencial de 10 min/5 downloads: retentativas do cinto e duplo download (motor + bridge) comem as cotas; com a opção C o motor não baixa, então o orçamento é de 1 download por tentativa e 4 retentativas.
- Dados de cliente (contratos) trafegam em memória do bridge, sem persistência; nada de gravar o arquivo em disco/log.
- O deploy de staging do Newton roda sem `NEWTON_BRIDGE_*` (`docs/deploy-profiles.md:52`): teste ponta a ponta exige um número Z-API de teste real, ou mock do bridge.

## Recomendação

1. Opção C: o bridge baixa do host do CM (allowlist própria, `redirect` recusado, teto 25 MB, magic bytes) e envia por `send-document/{ext}` da Z-API em base64; o motor só valida a URL com `urlDeDocumentoPermitida` e faz o POST.
2. Protocolo: `POST /api/send` com `{ to, document: { url, filename, mime, caption? }, context? }`, mesma resposta `{ provider, messageId, raw }`, aditivo ao contrato de texto.
3. No bridge: env `BRIDGE_DOCUMENT_HOSTS`, `maxDuration = 60`, logs só com host e motivo, erro sem eco de URL ou corpo; no motor: adicionar a URL em `DocumentoPreparado`, timeout próprio maior que 15 s e `documents: true` só depois do bridge no ar.
4. Antes de codar: confirmar na Vercel o commit no ar e o provedor; testar `send-document` com PDF pequeno e de ~10 MB num número de teste; decidir idempotência.
5. Não reutilizar `NEWTON_MEDIA_HOSTS` (é do inbound da Z-API); o host do CM entra por `CONTRACTMAKER_API_URL`/`MAX_DOCUMENTO_ORIGENS`.

## Bloqueios

- Nenhum impeditivo técnico. Pré-requisitos: mudança no bridge e deploy pelo Olavo; confirmação do estado de produção do bridge (commit e provedor); validação dos limites da Z-API; decisão sobre idempotência do reenvio.

## Decisões (Task 5)

Implementação feita nos dois repos. O lado do bridge existe só na branch `feat/send-document` do clone `/Users/olavo/dev/imobpro/whatsapp-newton-bridge-document` (base `ddc7218`, que é `origin/master`); nada foi enviado ao remoto nem implantado. O lado do motor está nesta branch.

- A. Protocolo: o motor faz `POST {bridge}/api/send` com `{to, document: {url, filename, mime, caption?}, context?}` e recebe `{provider, messageId, raw}`. O BRIDGE baixa a URL assinada do CM (10 min, até 5 downloads) e chama a Z-API `send-document/{ext}` com base64. A URL nunca vai à Z-API nem a log. O motor nunca manda base64.
- B. Guarda de download no bridge: só `https`; sem usuário/senha; sem porta; host IGUAL a um item de `BRIDGE_DOCUMENT_HOSTS` (sem diferença de caixa; vazia recusa tudo); caminho EXATO `/api/public/max-documento` e query composta só do parâmetro `t` (um, `[A-Za-z0-9_.-]{8,}`; sem fragmento; a forma antiga em path é recusada); sem IP literal nem `localhost`; `redirect: "error"`; teto duro `BRIDGE_DOCUMENT_MAX_BYTES` (padrão 10 MB, conferido no `Content-Length` e nos bytes lidos, cancelando o leitor); timeout de download de cerca de 20 s; `maxDuration = 60`; mesma autenticação da rota atual; `NEWTON_MEDIA_HOSTS` NÃO é reutilizada; log só com host e código do motivo (nunca a URL nem a query: o token vai nela). O bridge ainda confere magic bytes (`%PDF-` ou assinatura ZIP).
- C. Validação: `to` obrigatório; com `document`, o envio é de documento (`caption` opcional); sem `body` nem `document` = 400; `body` e `document` juntos = 400; `filename` obrigatório e higienizado (120 caracteres); mime só `application/pdf`, `application/zip` ou `application/x-zip-compressed`. Erro da Z-API segue o mesmo mapeamento do texto (500 com `{error, provider}`, sem eco de corpo base64).
- D. Idempotência: a lacuna é aceita e fica documentada. Se o cinto do motor repetir um envio (replay após timeout), o arquivo pode chegar duas vezes ao cliente e gastar mais um download do link. Mitigação: timeout de 45 s no motor (o pior caso somado do bridge é 20 s de download + 20 s de Z-API = 40 s, abaixo dos 45 s; mesmo assim, se o motor estourar o próprio prazo, vira fallback para o link com o bridge ainda concluindo, e o arquivo e o link podem chegar juntos; o prazo por anexo respeita o orçamento do turno de 60 s) e `context` repassado. Sem chave de idempotência nesta fase.
- E. Testes do bridge: vitest novo (`npm test`) e script `typecheck`, registrados no commit do bridge. O bridge não tinha teste algum antes.
- F. Adapter `newton-bridge` no motor:
  - `capabilities().documents` vem de `NEWTON_BRIDGE_DOCUMENTOS === "true"` (lido a cada chamada, padrão desligado; o merge é inerte).
  - `prepareDocument` NÃO baixa nada: valida com a mesma trava da Meta (`urlDeDocumentoPermitida`; hosts = host de `CONTRACTMAKER_API_URL` + `MAX_DOCUMENTO_ORIGENS`), confere destino e mime e higieniza nome e legenda. A validação roda ANTES do cinto.
  - `sendPreparedDocument` faz um único POST ao bridge com o timeout `NEWTON_BRIDGE_DOCUMENT_TIMEOUT_MS = 45_000` e fica dentro do cinto. Erro lança só o motivo (`newton_bridge_documento_http_<status>`, `_timeout`, `_rede`), sem URL.
  - 2xx = `SendResult`; 4xx, 5xx, rede, timeout, URL ou mime recusados = `{fallback: "link"}` (o link segue em texto).
  - `DocumentoPreparado` ganhou `url?` e `mime?`; `mediaId` virou opcional e o `enviarDocumentoPreparado` da Meta recusa preparo sem `mediaId`.
  - Regra da janela: `newton-bridge` declara `window24h: false`, então o transporte pula o portão de janela da Meta. A regra de idade da mensagem recebida (23 h) de `transportePodeAnexar` continua valendo no grafo, para qualquer transporte com `documents: true`.
- G: `sem-nome-fixo.test.ts` segue verde; a capability `document.send` segue desligada por padrão; com a env ausente nada observável muda (capabilities, textos e envio de texto idênticos).

Correções a esta nota em relação à primeira versão: o helper `urlDeMidiaPermitida` fica em `src/lib/transport/newton-media.ts`; a rota `/api/send` agora declara `maxDuration`; a autenticação da rota é comparação de string simples; o bridge passou a existir na branch `feat/send-document`; o motor usa timeout de 45 s para anexo.

Não verificado: o commit e o provedor (`WHATSAPP_PROVIDER`) do bridge em produção; o limite de tamanho real e a resposta de `send-document` da Z-API contra a instância real (a doc foi lida via Context7, nenhuma chamada real foi feita); o comportamento ponta a ponta com um número Z-API de teste; a política de teto de corpo da Vercel.
