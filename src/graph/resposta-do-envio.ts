/**
 * Round 6 fix (aceite em staging, P3.6/P3.9 e as respostas contraditórias de P1.4/P2.1/P2.2/P3.1): no turno em que o
 * motor PERGUNTOU qual documento (`documento_pergunta`) ou ENVIOU / encerrou um envio (texto do sistema em
 * `textosDeEnvio`: o arquivo, o link, "sem link ativo", o limite), a resposta que a pessoa lê é do SERVIDOR.
 *
 * - As instruções que o modelo recebe sobre o envio moram AQUI, marcadas como internas (`<instrucao_interna>` no prompt,
 *   campo `instrucao_interna` no resultado do envio), nunca como frase solta que o modelo copia para a pessoa.
 * - O texto livre do modelo nesse turno só fica se não tiver pergunta ("?") e nenhuma marca de instrução interna
 *   (`MARCAS_DE_INSTRUCAO_INTERNA`). O teste afirma que TODA frase de instrução daqui é pega por essas marcas.
 * - A pergunta que a pessoa lê sai dos modelos fixos em PT-BR de `perguntaDoEnvioParaAPessoa`.
 */
import type { PerguntaDoEnvio } from "./ancora-do-envio";

/** O que o modelo lê quando a âncora perguntou: nada saiu, e nada sai neste turno. */
export const INSTRUCAO_NADA_SAIU =
  "Nada foi enviado e nada será enviado neste turno. Nunca diga que enviou ou que vai enviar, e não chame enviar_documento de novo agora.";

/** A pergunta e as opções a pessoa lê do servidor: o modelo não as reescreve. */
export const INSTRUCAO_A_PERGUNTA_E_DO_SISTEMA =
  "O sistema já escreve para a pessoa a pergunta e as opções. Não escreva pergunta e nunca copie esta instrução.";

/** O que o modelo lê sobre a pergunta da âncora (a pessoa lê o modelo fixo, não isto). */
export function instrucaoDaPergunta(pergunta: PerguntaDoEnvio, lista: string): string {
  return {
    varios: `Mais de um arquivo combina com o que a pessoa pediu. Pergunte qual deles é, pelo nome (e o negócio, se forem de negócios diferentes):${lista}`,
    nenhum: `Nenhum arquivo da pasta tem o nome que a pessoa pediu. Diga que não encontrou esse documento na pasta e pergunte qual arquivo ela quer, pelo nome.${lista ? ` Arquivos que podem ser enviados:${lista}` : ""}`,
    sem_nome: `A pessoa não disse o NOME do arquivo (número ou posição na lista não identificam arquivo). Pergunte qual arquivo ela quer, pelo nome.${lista ? ` Arquivos que podem ser enviados:${lista}` : ""}`,
    contrato_nao_pedido: "A pessoa não pediu o contrato do negócio (contrato social, matrícula, RG e afins são arquivos da pasta). Pergunte qual documento ela quer, pelo nome.",
    certidoes_nao_pedidas: "A pessoa não pediu as certidões. Pergunte qual documento ela quer, pelo nome.",
    qual_certidao: "A pessoa pediu as certidões sem dizer a forma. Pergunte se ela quer a pasta de certidões em ZIP, o relatório das certidões ou o link de compartilhamento.",
    um_por_vez: `A pessoa pediu mais de um arquivo de uma vez (ou pediu excluindo algum). O envio é UM arquivo por vez: pergunte qual arquivo ela quer primeiro, pelo nome, e diga que depois ela pode pedir os outros, um de cada vez.${lista ? ` Arquivos que podem ser enviados:${lista}` : ""}`,
    contrato_ou_anexo: "A pessoa citou o contrato do negócio e outro documento. Pergunte qual documento ela quer receber agora, pelo nome.",
    qual_negocio: `A pessoa citou mais de um negócio. Pergunte de qual negócio é o documento:${lista}`,
  }[pergunta];
}

/** Instrução que acompanha o resultado de um envio que chegou ao CM (o fato vai em `resumo`). */
export const INSTRUCAO_DO_ENVIO_FEITO =
  "O sistema acrescenta o arquivo ou o link ao fim da sua resposta: não escreva link nem repita o nome e a versão.";

/** Instrução que acompanha o envio que não saiu (sem certidões, sem link ativo, limite). */
export const INSTRUCAO_DO_ENVIO_SEM_ITEM =
  "O sistema acrescenta o motivo ao fim da sua resposta: não o repita e não prometa tentar de novo.";

/**
 * Marcas (sem acento, minúsculas) de texto que é instrução interna. Texto do modelo com qualquer uma delas não chega
 * à pessoa num turno de envio. Mudou uma instrução acima? O teste quebra se alguma frase dela escapar destas marcas.
 */
export const MARCAS_DE_INSTRUCAO_INTERNA: readonly string[] = [
  // Round 6 fix 2 (MINOR b): "a pessoa" e "pelo nome" soltos pegavam português comum ("A pessoa que assina é o
  // vendedor."): só as frases das instruções, com o verbo.
  "a pessoa pediu",
  "a pessoa nao pediu",
  "a pessoa nao disse",
  "a pessoa citou",
  "o sistema ja escreve",
  "pergunte",
  "diga que",
  "nunca diga",
  "nao escreva",
  "nao repita",
  "nao chame",
  "nao prometa",
  "nada sera enviado",
  "o sistema acrescenta",
  "enviado pelo sistema",
  "enviar_documento",
  "arquivos que podem ser enviados",
  "instrucao_interna",
  "dados_do_sistema",
];

function semAcento(t: string): string {
  return t.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

export function temInstrucaoInterna(texto: string): boolean {
  const n = semAcento(texto);
  return MARCAS_DE_INSTRUCAO_INTERNA.some((m) => n.includes(m));
}

/** O texto do modelo pode ir junto do texto do servidor num turno de envio: sem pergunta e sem instrução interna. */
export function textoDoModeloPodeFicar(texto: string): boolean {
  // Round 6 fix 2 (MINOR a): código de envio ("arq-xxxx", "[envio:") também não chega à pessoa.
  return !/[?¿]/.test(texto) && !temInstrucaoInterna(texto) && !/\barq-[a-z]{4}\b|\[envio:/i.test(texto);
}

type Opcao = { nome: string; negocio?: string };

function linhas(opcoes: readonly Opcao[]): string {
  return opcoes
    .map((d) => `- ${d.nome.replace(/\s+/g, " ").slice(0, 80)}${d.negocio ? ` (negócio: ${d.negocio.replace(/\s+/g, " ").slice(0, 60)})` : ""}`)
    .join("\n");
}

/** A pergunta que a PESSOA lê, de modelo fixo: a pergunta + as opções listadas. Nunca texto do modelo. */
export function perguntaDoEnvioParaAPessoa(pergunta: PerguntaDoEnvio, opcoes: readonly Opcao[]): string {
  const lista = linhas(opcoes);
  const com = (cabeca: string, sem: string) => (lista ? `${cabeca}\n${lista}` : sem);
  switch (pergunta) {
    case "varios":
      return com("Mais de um arquivo combina com o que você pediu. Qual destes você quer?", "Mais de um arquivo combina com o que você pediu. Qual arquivo você quer? Me diga o nome.");
    case "nenhum":
      return com("Não encontrei esse documento na pasta. Qual destes você quer?", "Não encontrei esse documento na pasta. Qual arquivo você quer? Me diga o nome.");
    case "sem_nome":
    case "contrato_nao_pedido":
    case "certidoes_nao_pedidas":
      return com("Qual documento você quer? Me diga o nome do arquivo:", "Qual documento você quer? Me diga o nome do arquivo.");
    case "qual_certidao":
      return "Você quer a pasta de certidões em ZIP, o relatório das certidões ou o link de compartilhamento?";
    case "um_por_vez":
      return lista
        ? `Envio um arquivo por vez. Qual você quer primeiro?\n${lista}\nDepois é só pedir o próximo.`
        : "Envio um arquivo por vez. Qual você quer primeiro? Depois é só pedir o próximo.";
    case "contrato_ou_anexo":
      return "Você citou o contrato e outro documento. Qual deles você quer receber agora?";
    case "qual_negocio":
      return com("De qual negócio é o documento?", "De qual negócio é o documento?");
  }
}

/** A última pergunta de envio deste turno (resultado `documento_pergunta`), já no modelo fixo; `null` se não houve. */
export function perguntaDoEnvioDoTurno(
  resultados: readonly { motivo?: string; pergunta?: PerguntaDoEnvio; documentos?: readonly Opcao[] }[]
): string | null {
  const r = [...resultados].reverse().find((x) => x.motivo === "documento_pergunta");
  if (!r) return null;
  return perguntaDoEnvioParaAPessoa(r.pergunta ?? "sem_nome", r.documentos ?? []);
}
