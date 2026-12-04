import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Stock from '@jksh/stock';

vi.mock('@/server/http', () => ({
  apiJson: (body: unknown, init?: ResponseInit) => Response.json(body, init),
  jsonError: () => Response.json({ error: 'internal' }, { status: 500 }),
}));
vi.mock('@/server/pool', () => ({ db: () => ({ name: 'billing' }) }));
vi.mock('@/server/stock', () => ({ stockDb: () => ({ name: 'stock' }) }));
vi.mock('@jksh/identity', () => ({ receiveLowStockNotification: vi.fn() }));
vi.mock('@jksh/stock', async (importOriginal) => ({
  ...(await importOriginal<typeof Stock>()),
  runStockEventCycle: vi.fn(),
  runLowStockAlertCycle: vi.fn(),
  runCourierTrackingCycle: vi.fn(),
  reconcileCrossSystem: vi.fn(),
  monitorStockWorker: vi.fn((_pool, _worker, run: () => Promise<unknown>) => run()),
}));
import {
  runStockEventCycle,
  runLowStockAlertCycle,
  monitorStockWorker,
  reconcileCrossSystem,
  runCourierTrackingCycle,
} from '@jksh/stock';
import { POST } from './route';

const secret = 'test-scheduler-secret-more-than-32-characters';
const eventResult = {
  paused: false,
  reason: null,
  organizationId: '01000000-0000-4000-8000-000000000001',
  delivery: { delivered: 0, skipped: 0, failed: 0, deadLettered: 0 },
  inbox: { processed: 0, failed: 0, deadLettered: 0 },
  results: { recorded: 0, failed: 0, deadLettered: 0 },
};
const request = (token = secret) =>
  new Request('https://example.test/api/v1/stock/scheduled-cycle', {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
  });
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('STOCK_SCHEDULER_SECRET', secret);
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-04T03:15:00Z'));
  vi.mocked(runStockEventCycle).mockResolvedValue(eventResult);
  vi.mocked(runCourierTrackingCycle).mockResolvedValue({ paused: true, scanned: 0, failed: 0 });
  vi.mocked(runLowStockAlertCycle).mockResolvedValue({
    paused: false,
    reason: null,
    scanned: 1,
    delivered: 1,
    failed: 0,
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe('scheduled Stock processing', () => {
  it('rejects an invalid scheduler token before touching either database', async () => {
    expect((await POST(request('wrong'))).status).toBe(401);
    expect(monitorStockWorker).not.toHaveBeenCalled();
  });
  it('monitors both workers and includes the alert result', async () => {
    const response = await POST(request());
    expect(response.status).toBe(200);
    expect(vi.mocked(monitorStockWorker).mock.calls.map((c) => c[1])).toEqual([
      'events',
      'alerts',
      'shipping',
    ]);
    expect(await response.json()).toMatchObject({
      alerts: { scanned: 1, delivered: 1 },
      delivery: { failed: 0 },
    });
  });
  it('returns a failed scheduler response for a failed result delivery', async () => {
    vi.mocked(runStockEventCycle).mockResolvedValue({
      ...eventResult,
      results: { recorded: 0, failed: 1, deadLettered: 0 },
    });
    expect((await POST(request())).status).toBe(503);
  });
  it('still runs alerts when event processing throws without exposing the exception', async () => {
    vi.mocked(runStockEventCycle).mockRejectedValue(new Error('private connection details'));
    const response = await POST(request());
    expect(response.status).toBe(503);
    expect(runLowStockAlertCycle).toHaveBeenCalledOnce();
    expect(await response.text()).not.toContain('private connection details');
  });
  it('records hourly reconciliation after event processing', async () => {
    vi.setSystemTime(new Date('2026-12-04T04:00:00Z'));
    await POST(request());
    expect(reconcileCrossSystem).toHaveBeenCalledWith(
      expect.anything(),
      eventResult.organizationId,
    );
  });
});
