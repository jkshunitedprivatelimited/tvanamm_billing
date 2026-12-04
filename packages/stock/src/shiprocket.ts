import { z } from 'zod';
import { StockError } from './errors';

// Provider contract: https://apidocs.shiprocket.in/
export interface CourierOrder {
  orderId: number;
  shipmentId: number;
  awb?: string | undefined;
  courier?: string | undefined;
  pickupRequested?: boolean | undefined;
}
export interface CourierTracking {
  statusCode: number;
  status: string;
  trackingUrl: string | null;
}
export interface ShiprocketGateway {
  findOrder(reference: string): Promise<CourierOrder | null>;
  createOrder(payload: Record<string, unknown>): Promise<CourierOrder>;
  assignAwb(shipmentId: number): Promise<{ awb: string; courier: string }>;
  requestPickup(shipmentId: number): Promise<void>;
  documents(shipmentId: number): Promise<{ labelUrl: string; manifestUrl: string }>;
  track(shipmentId: number): Promise<CourierTracking>;
}

const id = z.coerce.number().int().positive();
const httpsUrl = z.url().refine((v) => new URL(v).protocol === 'https:');
const orderResponse = z.object({ order_id: id, shipment_id: id });

/** A separate API user is configured by the business. Credentials stay server-side. */
export function httpShiprocketGateway(options: {
  email: string;
  password: string;
  fetch?: typeof fetch;
}): ShiprocketGateway {
  const request = options.fetch ?? fetch;
  let authentication: Promise<string> | undefined;
  const base = 'https://apiv2.shiprocket.in/v1/external';
  async function signIn(): Promise<string> {
    const response = await request(`${base}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: options.email, password: options.password }),
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok)
      throw new StockError(
        'conflict',
        'Courier sign-in failed. Check the API account configuration.',
      );
    return z.object({ token: z.string().min(1) }).parse(await response.json()).token;
  }
  async function call(endpoint: string, body?: unknown): Promise<unknown> {
    authentication ??= signIn().catch((error: unknown) => {
      authentication = undefined;
      throw error;
    });
    const token = await authentication;
    const response = await request(`${base}${endpoint}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'content-type': 'application/json', Authorization: `Bearer ${token}` },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(10000),
    });
    // Provider errors can contain customer data. Never expose the raw body.
    if (!response.ok)
      throw new StockError(
        'conflict',
        `Courier request was not confirmed (HTTP ${String(response.status)}). Retry to reconcile the existing booking.`,
      );
    return response.json();
  }
  return {
    async findOrder(reference) {
      const result = z
        .object({
          data: z.array(
            z.object({
              id,
              channel_order_id: z.union([z.string(), z.number()]),
              shipments: z.array(
                z.object({
                  id,
                  awb: z.string().nullish(),
                  courier: z.string().nullish(),
                  status: z.union([z.number(), z.string()]).nullish(),
                }),
              ),
            }),
          ),
        })
        .parse(
          await call(
            `/orders?filter_by=channel_order_id&filter=${encodeURIComponent(reference)}&per_page=100`,
          ),
        );
      const matches = result.data.filter((o) => String(o.channel_order_id) === reference);
      if (matches.length > 1)
        throw new StockError(
          'conflict',
          'Multiple courier orders match this dispatch. Central must review them.',
        );
      const match = matches[0];
      if (!match) return null;
      if (match.shipments.length !== 1 || !match.shipments[0])
        throw new StockError('conflict', 'The existing courier order needs shipment review.');
      const shipment = match.shipments[0];
      return {
        orderId: match.id,
        shipmentId: shipment.id,
        awb: shipment.awb?.length ? shipment.awb : undefined,
        courier: shipment.courier?.length ? shipment.courier : undefined,
        pickupRequested: [3, 4, 5, 6, 7, 17, 18, 19, 27, 42].includes(Number(shipment.status)),
      };
    },
    async createOrder(payload) {
      const result = orderResponse.parse(await call('/orders/create/adhoc', payload));
      return { orderId: result.order_id, shipmentId: result.shipment_id };
    },
    async assignAwb(shipmentId) {
      const result = z
        .object({
          awb_assign_status: z.literal(1),
          response: z.object({
            data: z.object({
              awb_code: z.string().min(1),
              courier_name: z.string().min(1),
            }),
          }),
        })
        .parse(await call('/courier/assign/awb', { shipment_id: shipmentId }));
      return { awb: result.response.data.awb_code, courier: result.response.data.courier_name };
    },
    async requestPickup(shipmentId) {
      z.object({ pickup_status: z.literal(1) }).parse(
        await call('/courier/generate/pickup', { shipment_id: [shipmentId] }),
      );
    },
    async documents(shipmentId) {
      const label = z
        .object({ label_created: z.literal(1), label_url: httpsUrl })
        .parse(await call('/courier/generate/label', { shipment_id: [shipmentId] }));
      const manifest = z
        .object({ status: z.literal(1), manifest_url: httpsUrl })
        .parse(await call('/manifests/generate', { shipment_id: [shipmentId] }));
      return { labelUrl: label.label_url, manifestUrl: manifest.manifest_url };
    },
    async track(shipmentId) {
      const result = z
        .object({
          tracking_data: z.object({
            shipment_status: z.number().int(),
            shipment_track: z.array(z.object({ current_status: z.string() })),
            track_url: httpsUrl.nullish(),
          }),
        })
        .parse(await call(`/courier/track/shipment/${String(shipmentId)}`));
      return {
        statusCode: result.tracking_data.shipment_status,
        status:
          result.tracking_data.shipment_track[0]?.current_status ?? 'Awaiting tracking update',
        trackingUrl: result.tracking_data.track_url ?? null,
      };
    },
  };
}

export function resolveShiprocketGateway(): ShiprocketGateway {
  const email = process.env.SHIPROCKET_EMAIL;
  const password = process.env.SHIPROCKET_PASSWORD;
  if (!email || !password)
    throw new StockError('conflict', 'Courier booking is not configured yet.');
  return httpShiprocketGateway({ email, password });
}
