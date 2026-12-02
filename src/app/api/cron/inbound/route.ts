import { expireLeases } from "@/lib/runtime/store";
import { NextRequest, NextResponse } from "next/server";
import { requireCronSecret } from "@/lib/auth";
import { podarTextoDaFila, sweepInbound } from "@/lib/inbound";
import { pruneOldFacts } from "@/lib/memory";
import { pruneOldTurns } from "@/lib/turnlog";
import { podarPedidosDeDuvida } from "@/lib/aceite";
import { refreshTemplates } from "@/lib/templates/refresh";
import { syncCustosMeta } from "@/lib/custos/meta-analytics";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * Cron da fila de ENTRADA — a rede de segurança das respostas.
 *
 * O caminho normal é o `waitUntil` do próprio webhook, que responde em segundos.
 * Este cron existe para o que aquele caminho não garante: a function pode ser
 * morta antes de terminar, e aí a linha fica em `processing` sem ninguém para
 * retomá-la. Sem esta varredura, "o Max não respondeu" seria um estado
 * permanente e invisível.
 *
 * Roda a cada minuto das 7h às 22h59 de São Paulo e a cada 30 min na madrugada
 * (ver `vercel.json` e o porquê no cron do outbox). A maioria das execuções não
 * acha nada — o custo é uma query no índice parcial. As podas de hora em hora
 * continuam rodando de madrugada: `*\/30` também cai no minuto 0.
 *
 * Auth: `CRON_SECRET`, igual ao do outbox. Sem ela, qualquer um forçaria o
 * reprocessamento da fila.
 */
export async function GET(req: NextRequest) {
  const denied = requireCronSecret(req);
  if (denied) return denied;

  try {
    // Admission flags never stop recovery of work already accepted. Migrations precede deployment.
    await expireLeases();
    const totals = await sweepInbound();
    // Carona no cron que já existe, mas UMA vez por hora (minuto 0): o TTL é
    // de meio ano — varrer a tabela sem índice de updated_at a cada minuto
    // eram 1440 seq scans/dia por nada (achado do code review). Falha não
    // atrapalha a varredura — memória é opcional, resposta não.
    if (new Date().getMinutes() === 0) {
      const podados = await pruneOldFacts().catch((err) => {
        console.warn(
          "[cron/inbound] poda de memória falhou:",
          err instanceof Error ? err.message : String(err)
        );
        return 0;
      });
      if (podados > 0) console.log(`[cron/inbound] ${podados} fato(s) vencidos podados`);

      // Mesma carona, mesmo motivo: a poda da auditoria apaga TEXTO de turns
      // antigos e preserva as métricas. O que a plataforma precisa para
      // entender custo não é o que a pessoa disse.
      const anonimizados = await pruneOldTurns().catch((err) => {
        console.warn(
          "[cron/inbound] poda de auditoria falhou:",
          err instanceof Error ? err.message : String(err)
        );
        return 0;
      });
      if (anonimizados > 0) {
        console.log(`[cron/inbound] ${anonimizados} turn(s) anonimizados por idade`);
      }

      // A fila guarda a fala e a resposta: depois de 30 dias, só o fato do turno.
      const filaPodada = await podarTextoDaFila().catch((err) => {
        console.warn(
          "[cron/inbound] poda da fila falhou:",
          err instanceof Error ? err.message : String(err)
        );
        return 0;
      });
      if (filaPodada > 0) console.log(`[cron/inbound] ${filaPodada} linha(s) da fila sem texto por idade`);

      // Pedido de dúvida que ninguém usou guarda telefone e nome à toa.
      const pedidos = await podarPedidosDeDuvida().catch((err) => {
        console.warn(
          "[cron/inbound] poda de pedidos de dúvida falhou:",
          err instanceof Error ? err.message : String(err)
        );
        return 0;
      });
      if (pedidos > 0) console.log(`[cron/inbound] ${pedidos} pedido(s) de dúvida vencidos podados`);

      // Status dos templates direto da Meta: o webhook de status NÃO chega
      // (02/10/2026), e sem isto um template aprovado nunca seria usado.
      // Sem META_WABA_ID não há o que consultar — o envio segue fail-closed.
      if (process.env.META_WABA_ID) {
        // Custo real da Meta dos últimos dias (aba Custos do /admin/max), em
        // PARALELO com o refresh: os dois somados em série apertariam o
        // maxDuration. Falhar aqui não atrasa nada além do painel de custo.
        const custos = syncCustosMeta()
          .then((s) => {
            if (s.linhas > 0) console.log(`[cron/inbound] custos meta: ${s.linhas} linha(s) ${s.moeda} ${s.numero}`);
          })
          .catch((err) =>
            console.warn(
              "[cron/inbound] custos meta falhou:",
              err instanceof Error ? err.message : String(err)
            )
          );
        const r = await refreshTemplates().catch((err) => {
          console.warn(
            "[cron/inbound] refresh de templates falhou:",
            err instanceof Error ? err.message : String(err)
          );
          return [];
        });
        await custos;
        const mudou = r.filter((x) => x.acao !== "igual");
        const erros = new Set(r.map((x) => (x.acao === "erro" ? x.erro : null)));
        if (r.length > 0 && r.every((x) => x.acao === "erro") && erros.size === 1) {
          // A listagem falhou: o mesmo erro para todos — uma linha, não 22.
          console.warn(`[cron/inbound] templates: listagem falhou (${[...erros][0]})`);
        } else if (mudou.length > 0) {
          const problema = mudou.some((x) => x.acao === "erro" || x.acao === "diverge");
          (problema ? console.warn : console.log)(
            `[cron/inbound] templates: ${mudou
              .map((x) => (x.acao === "erro" ? `${x.name}=erro(${x.erro})` : `${x.name}=${x.acao}`))
              .join(", ")}`
          );
        }
      }
    }
    if (totals.blocked > 0) {
      // O motivo (desemparelhada × inoperante) já saiu no log do
      // `podeResponder`, uma linha acima desta.
      console.error(
        `[cron/inbound] ${totals.blocked} sem resposta — instância fora de serviço`
      );
    } else if (totals.claimed > 0) {
      console.log(
        `[cron/inbound] ${totals.done} respondidas, ${totals.retry} pra retentar, ` +
          `${totals.failed} falhas de ${totals.claimed}`
      );
    }
    return NextResponse.json(totals);
  } catch (err) {
    // Nunca 500 silencioso: o cron da Vercel não repete no mesmo minuto, e um
    // erro engolido aqui é fila parada sem ninguém saber.
    const message = err instanceof Error ? err.message : String(err);
    console.error("[cron/inbound] falhou:", message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
