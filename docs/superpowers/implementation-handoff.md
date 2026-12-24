# Max — pacote de implementação

Este documento descreve o código desta branch, não uma implantação. A ativação depende do runbook, das permissões de cada organização e da validação em staging. O [workflow interativo](workflow/max-superpoderes.html) reúne a arquitetura entregue e a expansão planejada; o catálogo do runtime informa o que está instalado e habilitado.

## Fronteira da entrega

| Área | Implementação nesta entrega | Onde acompanhar |
| --- | --- | --- |
| Conversa e fluxos atuais | LangGraph existente, contexto por sujeito, tarefas/intents duráveis, orçamento, isolamento de memória e proteção no envio | Max `src/lib/runtime`, `src/graph`, `src/lib/inbound.ts` |
| Propostas, formulários, crédito e captação | Executores existentes preservados; confirmação, identidade e política continuam no servidor | Catálogo e trace por execução |
| Consultas | `notification.list`, `activity.list`, `metrics.get`, `property.list`, `property.detail`, `contract.status`, com projeção e paginação | `MAX_EXTENDED_QUERIES` e capabilities por organização |
| Atendimento humano | Fila, dono único, envio com controle de versão, resultado incerto e devolução explícita ao bot | ImobPro `/settings/max/atendimento` |
| Marketing | Brief, texto/roteiro, arte SVG, QA e vídeo assíncrono; marca/modelos/cotas governados; biblioteca pessoal | ImobPro `/marketing` e tools `marketing.*` |
| Administração | Catálogo real, indicadores, tarefas/intents incertos e cancelamento restrito a tarefas ainda em fila | `/admin/max/catalog`, `/admin/max/runtime` |
| Playground | Mesmo grafo, simulação sem efeitos, staging com identidade sintética permitida, histórico, trace e export para eval | `/admin/max/playground` |
| Avaliação | Replay determinístico com rede bloqueada, fixtures sintéticas e contratos compartilhados | `vitest.runtime-eval.config.ts`, `docs/contracts` |
| Expansão | Slots de catálogo para pesquisa/Deep Agents, agenda, documentos, locação e financeiro | `planned`, sem executor habilitado |

Não foi criado um microserviço por agente. Max coordena fluxos especializados; o pipeline de marketing executa workers determinísticos no ImobPro e emite seus eventos reais. Não há LLM criativo oculto nessa etapa. A integração MCP deve reutilizar os serviços autorizados; este pacote não instala MCPs externos nem transforma os itens futuros em tools executáveis.

## Mudanças visíveis no playground

O operador escolhe organização, pessoa, modo e sessão. A identidade efetiva vem do servidor. Simulação é o padrão; staging exige autorização explícita no ImobPro e allowlist de contatos sintéticos no Max. O trace mostra eventos emitidos pela execução, versões e passos de marketing reconhecidos. Sessões isoladas não acessam checkpoints do WhatsApp.

Exportar um eval não copia a conversa: gera estrutura de teste sem texto livre, argumentos ou identificadores. O autor insere conteúdo sintético, define expectativas e marca a revisão antes do replay. Esse ensaio mede roteamento e controle de efeitos. Qualidade conversacional e estética exigem rubrica e avaliação humana antes da ampliação do canário.

## Dependências de ativação

Aplicar as migrações e seguir a ordem do [runbook](runtime-operations.md). Os dois serviços precisam compartilhar os contratos `max-runtime-v1.json` e `max-marketing-v1.json`. Flags de runtime, handoff, marketing e consultas novas permanecem OFF até habilitação. Cada recurso exige também seleção explícita da organização em `MAX_ROLLOUT_ORGS`; o catálogo aceita `orgId` e informa a disponibilidade efetiva desse tenant.

Vídeo exige credenciais próprias, template Creatomate auditado e fixado por hash, estimativa de custo que inclua narração, armazenamento privado e cota explícita. O custo técnico fica na administração; o corretor confirma uma unidade de sua cota. A conclusão proativa inicial usa o sino do ImobPro. Não foi habilitado envio proativo de conclusão de marketing pelo WhatsApp.

Artes são SVG com fotos reais referenciadas. Exportar uma imagem raster autocontida é uma evolução posterior; publicação social, avatar e editor livre também estão fora desta versão. Render real pago, validação estética e smoke com credenciais de staging permanecem gates da ativação, não resultados presumidos dos testes locais.

## Bases e reuso rastreável

| Repositório | Base da implementação | Destino da revisão |
| --- | --- | --- |
| Max | `26b4a4fbd140db249188af1ff6ceee5dd56dffc3` | `staging` |
| ImobPro | `5f072bfb821f355393ab7af91f46acb00fb68c68` | `staging` |

As mudanças preexistentes nas duas cópias de trabalho originais foram preservadas; o trabalho acontece em worktrees `feat/max-superpowers`. Não há upgrade de LangGraph neste pacote.

O ImobPro registra em `docs/marketing/provenance.json` as adaptações do Rankd nos commits `867132f8215587a500e984285f0975d20ae21655` e `75c3ad628c4b4f28e4e4a59aa98b7871dc517528`, além das práticas de copy/edição do repositório `coreyhaines31/marketingskills` em `e85f3cbc2e4a79bf33b2a12e9bdd9087d414735b`, com aviso MIT. Não foram compartilhados banco, autenticação, usuários, faturamento ou chaves do Rankd.

## Antes de promover

1. Conferir as verificações registradas nas PRs coordenadas e aplicar as migrações numa base de staging com restauração ensaiada.
2. Validar permissões e isolamento com dois tenants, dois sujeitos e contatos sintéticos; testar perda de ACK, takeover, apagamento e revogação durante execução.
3. Configurar marca, template e cota de teste; revisar texto, composição, narração, custo e tempo de um render autorizado em staging.
4. Definir responsáveis pelo atendimento, por jobs `unknown`, por alertas e pelo canário. Resultado incerto não autoriza repetir cobrança ou envio.
5. Promover por organização após aprovação humana; manter receptores e reconciliação ativos durante rollback.

O pacote não configura ambiente remoto, não aplica migração em produção e não promove as branches automaticamente.

As verificações finais e os commits de código validados estão em [validation.md](validation.md).

### Retomar marketing pelo estúdio

O Max abre um rascunho durável para card ou carrossel. Ao anunciar um imóvel, o usuário escolhe entre os imóveis visíveis. Pedidos educativos ou institucionais usam apenas o briefing. A escolha leva a uma URL autenticada do ImobPro formada com o ID opaco. “Meus rascunhos” e “próximas pautas” consultam o serviço pela sessão corrente. O Max preserva a compatibilidade com jobs já aguardando confirmação ou acompanhamento. A API do ImobPro deve disponibilizar os verbos descritos em `docs/contracts/max-marketing-drafts-v1.json` antes de liberar o novo fluxo na organização piloto. O pedido “Retome o rascunho” com o link do estúdio ou com o ID consulta diretamente aquela peça, inclusive quando ela já saiu da lista das oito mais recentes.

#### Card com imóvel: propostas, escolha e arte final pelo WhatsApp

Só o card com imóvel muda; carrossel e peça sem imóvel seguem com o link. Tudo é determinístico (sem modelo) em `src/graph/studio-drafts.ts`, com quatro verbos do ImobPro, todos com a capacidade `marketing.generate` (e `canWrite`):

1. Criado o card com imóvel, o Max chama `marketing.draft_proposals {draftId, instruction}` (instrução = o pedido do corretor, até 300 caracteres; sem chave, é leitura, mas usa modelo de IA no backend: com `MAX_PAID_KILL=true` o verbo devolve 503 `paid_disabled`, o Max nem o chama e a criação cai na resposta de antes, com o link). `outcome: "proposals"` vira UMA mensagem com a folha de propostas, o texto `Montei 3 propostas. Indico a N: <motivo>` e 3 botões (`1 · Preço`, `2 · Foto`, `3 · Frase`, ids `op:1..3`); pendência `studio_proposals` por 30 minutos. `unsupported`, erro ou resposta inválida: a resposta de antes (link do estúdio), sem pendência.
2. `1`, `2` ou `3` (botão ou texto; também `proposta 2`, `a 2`, `opção 2`, `segunda`, `a primeira`, `terceira`) chama `marketing.draft_apply {token}` (chave = `messageId`) e mostra a prévia com `Gerar` e `Ajustar` (`op:gerar`, `op:ajustar`); pendência `studio_review` por 30 minutos. Conversa curta (`ok`, `oi`) repete `Escolha 1, 2 ou 3, ou diga cancelar.`; texto de outro assunto segue o caminho normal do Max.
3. `gerar` chama `marketing.draft_render {draftId}` (chave = `messageId`; **cobra 1 arte da cota do corretor**, está sob `MAX_PAID_KILL`). Uma chamada por clique; depois de qualquer falha o Max NUNCA reenvia com outra chave: encerra e manda o link do estúdio. Sucesso: o card, o story (legenda `Story`), `Legenda para copiar:` e o link para o vídeo/edição. Em `studio_review` o texto livre só vira `marketing.draft_adjust` (gasta cota de IA) se vier logo depois de `Ajustar` (a pendência guarda `aguardandoAjuste: true`, desligado depois de UM ajuste) ou se for claramente uma edição da peça (começa com verbo de edição como troca, muda, coloca, tira, deixa, aumenta, encurta, destaca, usa, quero/prefiro + palavra da peça, ou cita foto, frase, título, texto, preço, chamada, composição, legenda; pergunta com `?` não conta). Qualquer outra coisa não chama o backend. `marketing.draft_adjust {draftId, instruction}` (chave = `messageId`); `applied` mostra a nova prévia, `refused` repete a mensagem do CM, 429 (`marketing_limite_edicao_ia`) encerra com o link.
4. A pendência não prende a conversa: vence em 30 minutos, `cancelar` a encerra, pedido de peça nova na revisão a solta. Texto que não é comando do estúdio nem edição (negócio, atividade, código de negócio...) segue o caminho normal do Max como se não houvesse pendência (`desvioDoEstudio` em `studio-drafts.ts`, usado por `conduzir`), e a pendência CONTINUA viva até vencer, para o corretor voltar e dizer `gerar`; ela só é solta se esse turno abrir etapa ou lista própria (confirmação, fluxo, lista numerada), para um `sim` ou `2` seguinte não cair no estúdio. Vencida e sem ser comando do estúdio, é solta.

Como a saída chega ao canal: o passo devolve uma lista ordenada de `SaidaDoTurno` (`src/lib/transport/saidas.ts`: texto, botões com imagem opcional, imagem). `reply` continua sendo a forma texto (histórico, `reply_text`, retentativa); a forma rica só existe no turno que rodou o grafo, em `TURNO_CRU` -> `TurnResult.saidas` -> `inbound.ts`, e os links assinados das imagens (10 minutos) nunca vão ao checkpoint, ao banco nem ao log. `planejarSaidas(saidas, capacidades)` decide por provedor: Meta = mensagem interativa com a imagem no cabeçalho e imagem avulsa (`type: "image"`, `transport.sendImage`); Newton = texto numerado (`Responda 1, 2 ou 3.`) e a imagem como DOCUMENTO `image/jpeg` (`propostas.jpg`, `previa.jpg`, `arte-feed.jpg`, `arte-story.jpg`) só com `NEWTON_BRIDGE_DOCUMENTOS=true`; sem imagem nem documento, texto com o link do estúdio. A capacidade de imagem é a presença de `sendImage` no adapter. Toda URL passa por `urlDeDocumentoPermitida` antes de ir à Meta ou ao bridge. Na Meta a imagem NUNCA vai por link (a Meta baixaria depois de aceitar, sem aviso): o motor baixa do CM (mesmos limites e timeout do documento; só `image/jpeg` ou `image/png`, até 5 MB), sobe em `/media` e envia por id, tanto a imagem avulsa (`transport.sendImage`, com a janela de 23 h e o prazo do turno como o documento) quanto o cabeçalho do interativo (`prepararImagemDeCabecalho`). Se o preparo falha, o interativo sai SEM cabeçalho e com o link do estúdio no corpo dos botões (até 1024 caracteres) e no texto reserva; a imagem avulsa vira UM texto com o link do estúdio por arte (e o mesmo acontece com as que faltam quando o prazo do turno acaba: nunca silêncio depois de arte cobrada); `MAX_OUTBOUND_KILL`, o modo playground e o piloto valem para a imagem como para o texto. Falha do primeiro envio derruba como o texto (a retentativa reenvia só o `reply_text`, sem imagem); falha de um envio posterior só é registrada.

No playground (`POST /api/admin/playground`, `MAX_PLAYGROUND=true`, assinatura HMAC), a resposta traz `saidas` e `envioPrevisto: {transporte, passos}`: o que SERIA enviado (interativo com `imagemUrl`, imagem, documento), já que em staging `MAX_OUTBOUND_KILL=true`. O link de imagem é credencial de 10 minutos: por padrão o parâmetro `t` sai redigido (`t=<redigido>`) em `saidas` e `envioPrevisto`; o link inteiro só volta se o corpo do pedido trouxer `mostrarLinks: true`. As escritas (`draft_create`, `apply`, `adjust`, `render`) só rodam em `mode: "staging"` com identidade sintética; em `simulation` o executor as nega.

### Dossiê do corretor para o proprietário pelo WhatsApp

Determinístico (sem modelo) em `src/graph/dossie.ts`, chamado por `marketingStep` antes do estúdio e atrás do mesmo rollout `marketing` (`MAX_MARKETING` + `MAX_ROLLOUT_ORGS`). Dois verbos do ImobPro em `VERBOS_DE_ACAO`, sem capability nova (as posições do catálogo são espelhadas com a plataforma): `dossie.create` (escrita, `x-idempotency-key` obrigatória, capability `marketing.generate`) e `dossie.list` (leitura, `marketing.read`). Só usuário cadastrado (`canWrite`); nada é enviado a terceiros pelo agente, o corretor recebe o link e o PDF para encaminhar.

1. Gatilho por texto: "dossiê", "dossie", "me apresenta pro proprietário", "apresentação minha para o proprietário" (sem acento também). Pedido de arte/estúdio (`arte`, `card`, `post`, `carrossel`...) e de estudo de mercado nunca entram aqui. "meus dossiês" e "quais dossiês" listam (`dossie.list`, até 5, com `aberto em dd/mm` ou `ainda não aberto` e o link).
2. Pergunta UMA coisa por vez: o nome do proprietário, depois o bairro (a cidade é opcional e vem junto: "Jardim, Santo André"). O que já vier no pedido ("dossiê pro Roberto e Helena no Jardim") não é perguntado de novo.
3. Confirmação curta com `Gerar` / `Cancelar` (`op:gerar`, `op:cancelar`); sem botão (Newton, `MAX_INTERACTIVE=off`), `Responda 1 para gerar ou 2 para cancelar.` Pendência `dossie_destinatarios` / `dossie_bairro` / `dossie_confirmacao` por 10 minutos.
4. `dossie.create` com chave = `messageId` do turno de confirmação; se a resposta não chegar, a pendência fica e a retentativa reusa a MESMA chave (o servidor devolve o mesmo dossiê, nunca cria dois). Erros viram texto fixo em português (sem permissão, limite/validação com a mensagem da plataforma, ou "Não consegui gerar o dossiê agora...").
5. A pendência não prende a conversa: outro assunto ou etapa vencida solta a pendência (`desvioDoDossie`, ligado em `conduzir`), e "1"/"2" com a confirmação aberta nunca viram toque de aviso.
