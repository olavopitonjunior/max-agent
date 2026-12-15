# Newton: "Contrato pronto" já oferece os documentos

Data: 15/12/2026. Repos: `max-agent` (motor, perfil newton) e `contractmaker` (monta o aviso).

## Por quê

Quando o escritório parceiro (Costa e Cancilleri) marca **"Contrato pronto"** num negócio da Newcore, a
equipe recebe o aviso pelo Newton e, em seguida, pede o PDF à mão. Em 15/12 a Adélia pediu "Manda em PDF"
do Cód 21663 e o Newton recusou (ela não tinha `document.send`; corrigido na política no mesmo dia). O
pedido do Olavo: no próprio aviso, o Newton já **oferece** trazer os documentos, dando opções.

Volume: 78 avisos "Contrato pronto" em 60 dias, cada um para todos os gerentes/admins com opt-in (9 pessoas
no 21659).

## Como é hoje

- O parceiro usa o atalho `contrato_pronto` (`NOTICE_SHORTCUTS`, CM `lib/external/notices/constants.ts`). O
  CM cria uma `Notification` `activity_partner_notice` por pessoa, com `metadata.dealId`, `maxParams`
  (`quem`, `escritorio`, `aviso`, `negocio`) e `whatsappLinkUrl`.
- O WhatsApp sai pelo roteador para o Newton como **texto, sem `aviso` estruturado**: `montar.ts` não tem
  definição para `activity_partner_notice`.
- O motor já aceita resposta numérica a aviso (`src/lib/aviso/numero.ts`): "1"–"3" valem por 12 h e só se o
  aviso foi a última coisa enviada ao telefone e não houve turno depois. A ação vira payload `av:` e vai ao
  `rotearBotaoDeAviso` (`src/lib/aviso-botao.ts`).
- O envio de documentos existe (`document.send`, tipos `contrato`, `certidoes_zip`, `certidoes_relatorio`,
  `certidoes_link`, `anexo`). O CM confere escopo do negócio e permissão da tela e devolve um link assinado.
  O motor anexa o arquivo.

## Objetivos

1. O aviso "Contrato pronto" termina com as opções, uma por linha (formato do `render.ts`):
   `*1* Contrato em PDF` / `*2* Documentos da pasta` / `*3* Certidões (ZIP)`.
2. "1" manda o PDF do contrato **daquele negócio**. "3" manda o ZIP das certidões. "2" lista a pasta do
   negócio e pergunta qual arquivo, que vai um por vez.
3. Texto livre após o aviso ("manda o contrato", "me manda a matrícula", "agora manda as certidões") resolve
   para o negócio do aviso, sem a pessoa repetir o código, **por 12 h** (decisão do Olavo, 15/12), inclusive
   depois de outras respostas. O foco acaba antes se chegar outro aviso `contrato_pronto` (passa a valer o
   novo) ou se o texto citar outro negócio (vale o texto, só naquele turno).
4. Os números "1/2/3" seguem a regra atual dos avisos: valem até a primeira resposta (`numero.ts:103`,
   `houveRespostaDepois`). Depois disso, o segundo pedido vai por texto livre (objetivo 3).

## Fora do escopo

- Max e orgs RE/MAX: nenhum delas tem `document.send`; o aviso delas fica como está.
- Outros atalhos (`trabalho_concluido`) e avisos de texto livre do parceiro.
- Enviar o PDF sem perguntar (rejeitado: 9 anexos por contrato).

## Anti-objetivos (falhou mesmo que funcione)

- Mandar documento de um negócio que a pessoa não vê na tela (o CM continua decidindo; o motor nunca alarga).
- O "1" de um aviso velho, ou de outro aviso, disparar envio.
- Opção que aparece e depois responde "não posso" (ex.: pessoa sem `document.send`).
- Mudar o texto ou o comportamento dos avisos do Max.

## Abordagens consideradas

| | O que é | Troca |
|---|---|---|
| A. Opções numeradas | `aviso` estruturado com 3 ações novas; "1/2/3" vai ao roteador | Previsível, sem modelo; quem escreve frase fica sem |
| **B. Opções + texto livre (ESCOLHIDA)** | A + o motor lembra o negócio do último aviso de contrato pronto, e o texto livre usa esse negócio | Cobre os dois jeitos de responder; mais código e depende do modelo nano no texto livre |
| C. Só texto livre | Frase no aviso + contexto para o modelo | Menos CM; menos previsível |
| D. Anexar sem perguntar | PDF junto com o aviso | Descartada: ruído para 9 pessoas |

O Olavo escolheu **B** em 15/12.

## Desenho

### CM (contractmaker)

1. `ACOES_AVISO` ganha `enviar_contrato`, `enviar_pasta` e `enviar_certidoes`. O contrato `aviso` é "fonte
   única nos dois repos": no CM `apps/web/src/lib/notifications/aviso/tipos.ts` (par de teste
   `__tests__/aviso-schema-par.ts`), no motor `src/lib/aviso/schema.ts`. Muda junto.
2. `montar.ts` ganha a definição de `activity_partner_notice` **só quando o atalho é `contrato_pronto`**. Hoje
   o atalho não está no metadata, só o rótulo em `maxParams.aviso`. Gravar `metadata.atalho = "contrato_pronto"`
   na criação do aviso, sem casar pelo texto do rótulo. `MontarAvisoParams` ganha o atalho e a informação de
   `document.send` do destinatário.
3. **Exceção à regra de gestor (decisão minha, 15/12):** hoje gerente e admin recebem sempre nível A, só
   `abrir` (`montar.ts`, ramo `equipe`). Os destinatários do "Contrato pronto" são justamente gerentes/admins
   (a Adélia é gerente), então este aviso sai com as ações para eles. A regra de gestor segue igual para
   todos os outros tipos.
4. As ações entram só se a **política efetiva do destinatário** tem `document.send` (papel → `byRole[papel]`
   ou `*`). Sem a capability, o aviso sai como hoje (só o link). `alvoId` = `dealId`.
5. O `aviso` é lido de `metadata.aviso` (`user-channels.ts`): ligar `montar` nesse caminho para este tipo,
   por destinatário (cada um tem papel/política próprios).
6. Texto: a `frase` (≤300) leva quem, escritório e negócio ("Costa e Cancilleri Advogados avisou: contrato
   pronto no Cód 21659 - Diana Silva."). Pode encurtar o texto de hoje; nenhum dado some (escritório e
   negócio ficam). Limite de 3 ações (`AVISO_ACOES_BOTOES_MAX`): as 3 de envio; o link do negócio vai no
   `link` do aviso, como hoje.

### Motor (max-agent)

1. `ACOES_AVISO` idem; `render.ts` ganha os rótulos numerados (`ROTULO_NUMERADO`) das 3 ações.
2. `rotearBotaoDeAviso` hoje devolve só `{reply, fluxo, evento}` e não anexa nada; anexos só saem do
   `despachante` dentro de um turno de modelo. **Decisão minha:** o ramo de aviso no grafo
   (`graph.ts`, desvio do payload `av:`) ganha o mesmo canal de `anexos`/`textosDeEnvio` do despachante,
   reaproveitando a função que hoje transforma a resposta do CM em anexo (sem duplicar regra de entrega).
   As 3 ações novas chamam o `document.send` com `negocio_id = alvoId` e o tipo:
   - `enviar_contrato` → `contrato`;
   - `enviar_certidoes` → `certidoes_zip`;
   - `enviar_pasta` → `document.list` do negócio, resposta com os arquivos e pergunta "qual deles?"; a
     escolha seguinte segue o fluxo de envio de anexo que já existe: a lista grava os códigos `arq-xxxx` em
     `referencias` e abre `envioEmAberto` (`graph.ts`), como o `listar_documentos` faz hoje.
   Antes de chamar: `document.send` na política efetiva do turno (de novo, não confiar no aviso). Recusa do
   CM (`nao_encontrado`, `sem_versao`, `sem_certidoes`) vira frase curta ("Esse negócio ainda não tem
   contrato gerado" etc.).
3. **Texto livre (negócio em foco por 12 h):** o foco é derivado, sem estado novo: a linha mais recente da
   outbox para o telefone com aviso `contrato_pronto`, `status = sent`, enviada há ≤12 h e cujo `deal_id`
   (ou `alvoId` das ações) é o negócio. Sem a regra "sem turno depois" (essa vale só para os números). Um
   aviso `contrato_pronto` mais novo substitui o anterior. **Decisão minha:** o foco entra no turno como
   uma referência sintética de um item no mapa `referencias` (o mesmo que o despachante usa para resolver
   `negocio_id`, `despachante.ts` ~430–470), então o pedido de arquivo sem código resolve para ele pelo
   caminho que já existe. `continuidade.ts` não serve (só converte proposta em negócio e se afasta de
   pedido de documento). Se o texto citar outro negócio, vale o texto naquele turno; o foco continua para
   os seguintes. O foco só é montado com `document.send` na política do turno.
4. Só no perfil newton nesta entrega (o Max não recebe as ações porque o CM não as monta para orgs sem
   `document.send`; o motor não precisa de trava de perfil, mas os testes cobrem o Max inalterado).

## Testes e aceite

- CM: unitários de `montar.ts` (com e sem `document.send`, atalho `trabalho_concluido` sem ações).
- CM: gerente/admin recebem as ações só neste aviso; outros tipos seguem nível A.
- Motor: roteador com as 3 ações (sucesso com anexo, recusa do CM, sem política, aviso expirado, "1" depois de
  outro aviso); texto livre "manda o contrato" e "me manda a matrícula" logo após o aviso; "agora manda as
  certidões" 1 h e 3 turnos depois (foco vivo), 13 h depois (sem foco), depois de um aviso mais novo (foco
  no novo) e citando outro código (vale o texto); Max byte a byte igual.

## Tamanho

Projeto de 2 PRs, cada um com review: CM (tipos + montar + metadata do atalho + exceção de gestor) e motor
(ações, canal de anexo no ramo de aviso, foco de 12 h). O maior pedaço é o canal de anexo fora do turno de
modelo.
- Aceite em prod, só no 3228: aviso `contrato_pronto` simulado num negócio TESTE da Newcore (padrão do smoke
  de 02/12), responder "1", "2" + nome do arquivo, "3" e "manda o contrato".

## Deixado para quem implementa

- Texto exato da frase do aviso e das recusas (seguir a persona do Newton; curto).
- Onde exatamente injetar o "negócio em foco" no grafo (preferir o mecanismo já usado pela continuidade).
- Ordem dos PRs: CM primeiro (aviso inerte sem o motor: ação desconhecida é descartada pelo
  `.catch(undefined)`, o texto de hoje sai). Conferir isso no teste antes de contar com ele.
