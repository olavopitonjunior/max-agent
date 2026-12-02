import { NextRequest, NextResponse } from "next/server";
import { requireCronSecret } from "@/lib/auth";
import { dispatchDue } from "@/lib/outbox";
import { reconcile } from "@/lib/delivery";
import { connectionStatus } from "@/lib/transport";
import { observeConnection } from "@/lib/connection";
import { alertarRepresados } from "@/lib/alerta-represados";
import { processarFollowups } from "@/lib/followup";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * Cron do outbox — o único lugar que de fato manda notificação proativa.
 *
 * Roda a cada minuto das 7h às 22h59 de São Paulo e a cada 30 min das 23h às
 * 6h59 (ver `vercel.json`; horários em UTC lá). A maioria das execuções não acha
 * nada e custa uma query indexada; o que importa é que uma mensagem que chegou
 * às 3h saia às 7h em minutos, não na hora seguinte.
 *
 * Por que a madrugada é espaçada (02/12/2026): com passada a cada minuto o
 * Postgres (Neon) nunca suspende, e o piso de compute 24h era a maior linha da
 * fatura. Nos 30 dias medidos, 0 notificações saíram e 5 de 273 turnos foram
 * entre 23h e 7h. Custo aceito: à noite, a ficha da pausa e a conferência de
 * envio saem com até 30 min de atraso, e o alerta de "canal cego" (15 passadas)
 * só fecha a conta já de manhã.
 *
 * Auth: `CRON_SECRET`. A Vercel manda `Authorization: Bearer $CRON_SECRET` nos
 * crons dela; sem essa checagem qualquer um dispararia o envio da fila.
 */
export async function GET(req: NextRequest) {
  const denied = requireCronSecret(req);
  if (denied) return denied;

  // Âncora do orçamento da passada: o prazo do seed no `dispatchDue` é
  // medido daqui, e não do início do despacho — ver o doc de `seedDeadline`.
  const iniciadoEm = Date.now();

  try {
    /**
     * ── Pergunta SEMPRE, uma vez por passada (F7) ────────────────────────
     *
     * Antes o estado da instância só era checado dentro do `dispatchDue`, e só
     * quando havia fila vencida — de propósito, para a execução vazia não
     * custar nada. O efeito colateral: **com a fila vazia, uma queda era
     * invisível para o cron**. E queda com fila vazia importa igual, porque o
     * INBOUND também para: quem escrever para o Max não recebe resposta.
     *
     * A resposta é repassada ao `dispatchDue`, que por isso não pergunta de
     * novo — o total de chamadas ao `/status` não muda quando há fila; sobe em
     * uma por minuto quando não há.
     *
     * `null` = a pergunta FALHOU (404, 5xx, timeout, formato desconhecido).
     * Não é "desconectada": tratar como queda mandaria alguém repárear a
     * instância à toa (lição de 21/08). O despacho segue em fail-open.
     *
     * Mas a máquina de estado É informada, como `inacessivel`: ela exige
     * quinze passadas seguidas assim antes de acreditar (contra duas de uma
     * leitura definitiva), e aí alerta "o Max está cego há 15 min". Até
     * 12/09 o `null` não observava nada — e foi por isso que dois dias de
     * assinatura cancelada passaram sem e-mail: a Z-API respondia 400, isso
     * era exceção, e exceção era silêncio. O 400 de assinatura hoje vem como
     * `inoperante` (leitura definitiva); o resto cai aqui.
     */
    const status = await connectionStatus().catch((err) => {
      console.warn(
        "[cron/outbox] não deu pra checar a instância:",
        err instanceof Error ? err.message : String(err)
      );
      return null;
    });

    // Nunca lança; um alerta quebrado não pode quebrar o despacho.
    await observeConnection(
      status
        ? { connected: status.connected, fonte: "cron", motivo: status.inoperante?.motivo }
        : { connected: false, fonte: "cron", motivo: "inacessivel" }
    );

    // Conferências proativas (avisa o corretor quando um envio de captação que voltou 202 termina).
    // ANTES do despacho: a mensagem que ela enfileira sai nesta mesma passada. Nunca lança.
    const followups = await processarFollowups();

    const totals = await dispatchDue(50, status, iniciadoEm);

    /**
     * O ENVIO recusou por assinatura/credencial depois de o `/status` ter
     * dito "conectada": leitura defasada. A recusa é evento (fonte `envio`,
     * age na primeira discordância) — sem isto o cron releria "conectada" a
     * cada minuto, zeraria a confirmação e a queda nunca seria anunciada.
     */
    if (totals.inoperante) {
      await observeConnection({
        connected: false,
        fonte: "envio",
        motivo: totals.inoperante.motivo,
      });
    }
    // Reconciliação na MESMA passada, depois do despacho (sem cron novo):
    // marca `unconfirmed` o que ficou sem callback e reporta desfechos ao
    // Contractmaker. Falha aqui não desfaz envio nenhum.
    // Falha vira marcador no payload, não `null`: um reconcile morto por
    // semanas com o cron respondendo 200 limpo seria invisível ao monitoramento
    // (achado do code review).
    const rec = await reconcile().catch((err) => {
      const message = err instanceof Error ? err.message : String(err);
      console.error("[cron/outbox] reconcile falhou:", message);
      return { error: message };
    });
    // Represados há mais de 24h: no máximo um e-mail por dia. Nunca lança. O
    // prazo é o que sobra do `maxDuration` (60s) desta passada.
    const represados = await alertarRepresados(60_000 - (Date.now() - iniciadoEm));
    if (totals.blocked > 0) {
      // Nível de erro, e não info: fila represada por canal fora do ar é o
      // estado que precisa acordar alguém. `dispatchDue` já logou o detalhe.
      const inop = totals.inoperante ?? status?.inoperante;
      console.error(
        `[cron/outbox] ${totals.blocked} represada(s) — instância ` +
          (inop ? `inoperante (${inop.motivo})` : "desemparelhada")
      );
    } else if (totals.claimed > 0) {
      console.log(
        `[cron/outbox] ${totals.sent} enviadas, ${totals.failed} falhas de ${totals.claimed}`
      );
    }
    return NextResponse.json({ ...totals, reconcile: rec, ...(followups.claimed > 0 ? { followups } : {}), ...(represados ? { alertaRepresados: true } : {}) });
  } catch (err) {
    // Nunca 500 silencioso: o cron da Vercel não repete no mesmo minuto, e um
    // erro engolido aqui é fila parada sem ninguém saber.
    const message = err instanceof Error ? err.message : String(err);
    console.error("[cron/outbox] falhou:", message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
