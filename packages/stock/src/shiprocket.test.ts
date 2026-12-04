import { describe, expect, it, vi } from 'vitest';
import { httpShiprocketGateway } from './shiprocket';

describe('Shiprocket HTTP contract', () => {
  it('shares a login across concurrent tracking reads and never sends credentials to other hosts', async () => {
    const request = vi.fn<typeof fetch>(async (url, init) => {
      expect(String(url).startsWith('https://apiv2.shiprocket.in/v1/external/')).toBe(true);
      if (String(url).endsWith('/auth/login')) return Response.json({ token: 'test-token' });
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer test-token');
      return Response.json({
        tracking_data: {
          shipment_status: 18,
          shipment_track: [{ current_status: 'IN TRANSIT' }],
          track_url: 'https://shiprocket.co/tracking/123',
        },
      });
    });
    const gateway = httpShiprocketGateway({
      email: 'api@example.test',
      password: 'private',
      fetch: request,
    });
    const results = await Promise.all([gateway.track(12), gateway.track(13)]);
    expect(results[0]).toMatchObject({ statusCode: 18, status: 'IN TRANSIT' });
    expect(request.mock.calls.filter(([url]) => String(url).endsWith('/auth/login'))).toHaveLength(
      1,
    );
  });
  it('requires an exact external reference when recovering an existing order', async () => {
    const request = vi.fn<typeof fetch>(async (url) =>
      Response.json(
        String(url).endsWith('/auth/login')
          ? { token: 'test-token' }
          : {
              data: [
                { id: 1, channel_order_id: 'OTHER', shipments: [{ id: 10 }] },
                {
                  id: 2,
                  channel_order_id: 'JKSH-test',
                  shipments: [{ id: 20, awb: 'AWB20', courier: 'Carrier', status: 3 }],
                },
              ],
            },
      ),
    );
    const gateway = httpShiprocketGateway({
      email: 'api@example.test',
      password: 'private',
      fetch: request,
    });
    expect(await gateway.findOrder('JKSH-test')).toMatchObject({
      orderId: 2,
      shipmentId: 20,
      awb: 'AWB20',
      pickupRequested: true,
    });
    expect(await gateway.findOrder('NO-MATCH')).toBeNull();
  });
  it('does not expose provider errors containing customer details', async () => {
    const request = vi.fn<typeof fetch>(async (url) =>
      String(url).endsWith('/auth/login')
        ? Response.json({ token: 'test-token' })
        : new Response('private customer address', { status: 500 }),
    );
    const gateway = httpShiprocketGateway({
      email: 'api@example.test',
      password: 'private',
      fetch: request,
    });
    await expect(gateway.createOrder({})).rejects.toThrow(/HTTP 500/);
    await expect(gateway.createOrder({})).rejects.not.toThrow(/private customer address/);
  });
  it('rejects unsafe document links from the provider', async () => {
    const request = vi.fn<typeof fetch>(async (url) =>
      Response.json(
        String(url).endsWith('/auth/login')
          ? { token: 'test-token' }
          : { label_created: 1, label_url: 'javascript:alert(1)' },
      ),
    );
    const gateway = httpShiprocketGateway({
      email: 'api@example.test',
      password: 'private',
      fetch: request,
    });
    await expect(gateway.documents(12)).rejects.toThrow();
  });
});
