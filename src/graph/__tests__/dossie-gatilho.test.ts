import { it, expect } from "vitest";
import { pedidoDeDossie } from "../dossie";
const criar = ["quero meu dossiê","gera meu dossiê","faz um dossiê pro Roberto e Helena no Jardim","dossiê do corretor","dossiê para o proprietário","dossiê pra proprietária Ana","me apresenta pro proprietário","apresentação minha para o proprietário","dossiê","me manda meu dossiê","dossiê pra Ana","dossiê da Helena no Jardim","me apresenta pra dona Maria","preciso de um dossiê","monta um dossiê para o seu Carlos","quero um dossiê novo pro casal do Jardim"];
const nulo = ["me manda o dossiê do imóvel da rua Bahia","dossiê de crédito do comprador","anexa o dossiê na captação","o dossiê do cliente João tá pronto?","dossiê de documentos","dossiê da venda","faz o aviso pro proprietário, o dossiê eu vejo depois","quero saber se o dossiê da Ana chegou?","preciso do dossiê do inquilino","preciso do dossiê do fiador","dossiê pra seguradora","o dossiê pra caixa tá pronto","quero cadastrar a captação e depois o dossiê","preciso mandar o formulário pro proprietário e o dossiê","preciso dos documentos pro dossiê","quero excluir o dossiê da Ana","quero ver o dossiê do João","quais os documentos do dossiê","preciso mandar os documentos do dossiê de crédito","quero saber se o dossiê do imóvel chegou","faz a ficha, o dossiê do cliente já foi","manda o dossiê pra Ana"];
it("só pedido explícito abre; dossiê de outro assunto, envio e consulta ficam de fora", () => {
  const erros: string[] = [];
  for (const f of criar) if (pedidoDeDossie(f) !== "criar") erros.push(`NAO ABRIU: ${f} -> ${pedidoDeDossie(f)}`);
  for (const f of nulo) if (pedidoDeDossie(f) !== null) erros.push(`ABRIU: ${f} -> ${pedidoDeDossie(f)}`);
  if (pedidoDeDossie("meus dossiês") !== "listar") erros.push("meus dossiês");
  expect(erros).toEqual([]);
});
