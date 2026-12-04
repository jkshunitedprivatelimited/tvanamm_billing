import { createHash, timingSafeEqual } from 'node:crypto';
import {
  reconcileCrossSystem,
  runStockEventCycle,
  runLowStockAlertCycle,
  monitorStockWorker,
  stockWorkerFailed,
  runCourierTrackingCycle,
} from '@jksh/stock';
import { receiveLowStockNotification } from '@jksh/identity';
import { apiJson, jsonError } from '@/server/http';
import { db } from '@/server/pool';
import { stockDb } from '@/server/stock';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

function authorized(request: Request): boolean {
  const secret = process.env.STOCK_SCHEDULER_SECRET ?? '';
  if (secret.length < 32) return false;
  const header = request.headers.get('authorization') ?? '';
  const given = header.startsWith('Bearer ') ? header.slice(7) : '';
  // Hash both sides so the comparison is constant-time regardless of length.
  const a = createHash('sha256').update(given).digest();
  const b = createHash('sha256').update(secret).digest();
  return given.length > 0 && timingSafeEqual(a, b);
}

/**
 * Called every minute by pg_cron (Billing database, job `stock-event-cycle`)
 * through pg_net. Same work as Central's manual "Check stock updates": drain
 * Billing sale events into Stock, deduct recipe stock, send results back.
 * A cross-system reconciliation run is recorded once an hour.
 */
export async function POST(request: Request) {
  try {
    if (!authorized(request)) {
      return apiJson({ error: 'unauthorized' }, { status: 401 });
    }
    const billing = db();
    const stock = stockDb();
    // Each worker records its own outcome. An event-processing outage must not
    // prevent alerts from running (or hide the alert worker's status).
    const [events, alerts, shipping] = await Promise.allSettled([
      monitorStockWorker(stock, 'events', () => runStockEventCycle(billing, stock)),
      monitorStockWorker(stock, 'alerts', () =>
        runLowStockAlertCycle(stock, (event) => receiveLowStockNotification(billing, event)),
      ),
      monitorStockWorker(stock, 'shipping', () => runCourierTrackingCycle(stock)),
    ]);
    const result = events.status === 'fulfilled' ? events.value : null;
    const alertResult = alerts.status === 'fulfilled' ? alerts.value : null;
    const shippingResult = shipping.status === 'fulfilled' ? shipping.value : null;
    const hourly = new Date().getUTCMinutes() === 0;
    const reconciliation =
      result && !result.paused && hourly && result.organizationId
        ? await reconcileCrossSystem(stock, result.organizationId)
        : null;
    const failed =
      !result ||
      !alertResult ||
      !shippingResult ||
      stockWorkerFailed(result) ||
      stockWorkerFailed(alertResult) ||
      stockWorkerFailed(shippingResult);
    return apiJson(
      {
        ...result,
        events: result ?? { error: 'event_cycle_failed' },
        alerts: alertResult ?? { error: 'alert_cycle_failed' },
        shipping: shippingResult ?? { error: 'courier_tracking_failed' },
        reconciliation,
        ...(failed ? { error: 'stock_cycle_failed' } : {}),
      },
      { status: failed ? 503 : 200 },
    );
  } catch (error) {
    return jsonError(error);
  }
}
