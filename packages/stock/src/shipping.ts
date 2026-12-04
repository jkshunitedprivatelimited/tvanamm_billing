import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  withStockActorContext,
  stockSystemContext,
  type StockPool,
  type StockPoolClient,
} from '@jksh/db';
import { ensureStockAllowed, assertWarehouseAccess, type StockActor } from './authorize';
import { StockError } from './errors';
import { assertPrepaidOrder } from './prepaid';
import { shipmentPreparationSchema, shipmentPreparationMissing } from './shipment-preparation';
import { resolveShiprocketGateway, type ShiprocketGateway } from './shiprocket';
import { recordStockAudit } from './audit';
import { stockSystemActor } from './authorize';
import { getStockOrder } from './stock-orders';

const scopeSchema = z.object({
  organizationId: z.uuid(),
  outletIds: z.array(z.uuid()).min(1),
  warehouseIds: z.array(z.uuid()).min(1),
  itemIds: z.array(z.uuid()).min(1),
  pickupLocations: z.array(z.string().trim().min(1)).min(1),
});
async function shippingScope(client: StockPoolClient) {
  const { rows } = await client.query<{ key: string; enabled: boolean; config: unknown }>(
    "select key,enabled,config from stock.feature_flags where key in ('stock.enabled','stock.shipping.enabled')",
  );
  const flag = rows.find((r) => r.key === 'stock.shipping.enabled');
  if (!rows.find((r) => r.key === 'stock.enabled')?.enabled || !flag?.enabled) return null;
  const scope = scopeSchema.safeParse(flag.config);
  if (!scope.success)
    throw new StockError('conflict', 'Courier pilot configuration is incomplete.');
  return scope.data;
}

interface Booking {
  dispatch_id: string;
  reference: string;
  payload: Record<string, unknown>;
  provider_order_id: string | null;
  provider_shipment_id: string | null;
  awb: string | null;
  courier: string | null;
  pickup_requested: boolean;
  label_url: string | null;
  manifest_url: string | null;
  tracking_status: string | null;
  tracking_url: string | null;
  needs_review: boolean;
  last_checked_at: Date | null;
  lease_until: Date | null;
}
function publicBooking(row: Booking) {
  return {
    dispatchId: row.dispatch_id,
    reference: row.reference,
    awb: row.awb,
    courier: row.courier,
    pickupRequested: row.pickup_requested,
    labelUrl: row.label_url,
    manifestUrl: row.manifest_url,
    trackingStatus: row.tracking_status,
    trackingUrl: row.tracking_url,
    needsReview: row.needs_review,
    lastCheckedAt: row.last_checked_at?.toISOString() ?? null,
    complete: !!(row.awb && row.pickup_requested && row.label_url && row.manifest_url),
  };
}
export type CourierBookingView = ReturnType<typeof publicBooking>;

/** Courier state never acknowledges physical receipt, adjusts stock, or issues refunds. */
export async function listCourierDispatches(
  pool: StockPool,
  actor: StockActor,
  orderId: string,
  warehouseId: string,
) {
  ensureStockAllowed(actor, 'stock.dispatch.operate');
  assertWarehouseAccess(actor, warehouseId);
  return withStockActorContext(pool, stockSystemContext(), async (c) => {
    const { rows } = await c.query<{ id: string; dispatch_number: string; status: string }>(
      `select id,dispatch_number,status from stock.stock_dispatches
       where organization_id=$1 and stock_order_id=$2 and warehouse_id=$3 order by created_at`,
      [actor.organizationId, orderId, warehouseId],
    );
    const bookings = (
      await c.query<Booking>(
        'select * from stock.courier_bookings where organization_id=$1 and dispatch_id=any($2::uuid[])',
        [actor.organizationId, rows.map((r) => r.id)],
      )
    ).rows;
    return rows.map((r) => {
      const booking = bookings.find((b) => b.dispatch_id === r.id);
      return {
        id: r.id,
        number: r.dispatch_number,
        status: r.status,
        booking: booking ? publicBooking(booking) : null,
      };
    });
  });
}

/** A durable lease serializes external effects without holding a DB connection over HTTP. */
export async function bookCourierDispatch(
  pool: StockPool,
  actor: StockActor,
  dispatchId: string,
  gateway?: ShiprocketGateway,
) {
  ensureStockAllowed(actor, 'stock.dispatch.operate');
  const provider = gateway ?? resolveShiprocketGateway();
  const leaseId = randomUUID();
  const claimed = await withStockActorContext(pool, stockSystemContext(), async (c) => {
    const scope = await shippingScope(c);
    if (scope?.organizationId !== actor.organizationId)
      throw new StockError('forbidden', 'Courier booking is not enabled for this workspace.');
    const dispatch = (
      await c.query<{
        id: string;
        stock_order_id: string;
        warehouse_id: string;
        status: string;
        dispatch_number: string;
        created_at: Date;
        outlet_id: string;
      }>(
        `select d.*,o.outlet_id from stock.stock_dispatches d join stock.stock_orders o on o.id=d.stock_order_id
        where d.id=$1 and d.organization_id=$2`,
        [dispatchId, actor.organizationId],
      )
    ).rows[0];
    if (!dispatch) throw new StockError('not_found', 'Dispatch not found');
    assertWarehouseAccess(actor, dispatch.warehouse_id);
    if (
      !scope.outletIds.includes(dispatch.outlet_id) ||
      !scope.warehouseIds.includes(dispatch.warehouse_id)
    )
      throw new StockError('forbidden', 'This delivery is outside the courier pilot.');
    await assertPrepaidOrder(c, actor, dispatch.stock_order_id);
    await c.query('select pg_advisory_xact_lock(hashtextextended($1,0))', [
      `courier:${dispatchId}`,
    ]);
    let booking = (
      await c.query<Booking>(
        'select * from stock.courier_bookings where dispatch_id=$1 for update',
        [dispatchId],
      )
    ).rows[0];
    if (booking && publicBooking(booking).complete) return { booking, complete: true };
    if (dispatch.status !== 'dispatched')
      throw new StockError('conflict', 'Only a dispatched parcel can be booked.');
    if (booking?.lease_until && booking.lease_until.getTime() > Date.now())
      throw new StockError('conflict', 'This courier booking is being processed. Refresh shortly.');
    if (!booking) {
      const draft = (
        await c.query<{ details: unknown }>(
          'select details from stock.shipment_preparations where stock_order_id=$1 and warehouse_id=$2 and organization_id=$3',
          [dispatch.stock_order_id, dispatch.warehouse_id, actor.organizationId],
        )
      ).rows[0];
      if (!draft) throw new StockError('conflict', 'Save the parcel preparation first.');
      const details = shipmentPreparationSchema.parse(draft.details);
      const missing = shipmentPreparationMissing(details);
      if (missing.length)
        throw new StockError(
          'validation',
          `Complete the parcel preparation: ${missing.join(', ')}`,
        );
      if (!scope.pickupLocations.includes(details.pickupLocation))
        throw new StockError('forbidden', 'This pickup location is outside the courier pilot.');
      if (!z.email().safeParse(details.recipientEmail).success)
        throw new StockError(
          'validation',
          'Enter the receiver email required for courier booking.',
        );
      if ([details.lengthCm, details.widthCm, details.heightCm].some((n) => n === null || n <= 0.5))
        throw new StockError(
          'validation',
          'Courier parcel dimensions must be greater than 0.5 cm.',
        );
      const phone = details.recipientPhone.replace(/^\+?91(?=\d{10}$)/, '');
      if (!/^[6-9]\d{9}$/.test(phone))
        throw new StockError('validation', 'Enter a valid Indian receiver mobile number.');
      const lines = (
        await c.query<{
          item_id: string;
          name: string;
          sku: string;
          base_unit: string;
          quantity: string;
          paise: string;
          gst_rate: string;
          hsn_code: string | null;
        }>(
          `select l.item_id,i.name,i.sku,i.base_unit,sum(l.qty_base)::text quantity,
                sum(round(l.qty_base*o.unit_price_paise))::text paise,o.gst_rate,o.hsn_code
         from stock.stock_dispatch_lines l join stock.stock_order_lines o on o.id=l.stock_order_line_id
         join stock.items i on i.id=l.item_id where l.stock_dispatch_id=$1
         group by l.item_id,i.name,i.sku,i.base_unit,o.gst_rate,o.hsn_code`,
          [dispatchId],
        )
      ).rows;
      if (!lines.length || lines.some((l) => !scope.itemIds.includes(l.item_id)))
        throw new StockError(
          'forbidden',
          'Every parcel product must be approved for the courier pilot.',
        );
      const totalPaise = lines.reduce((n, l) => n + Number(l.paise), 0);
      if (!Number.isSafeInteger(totalPaise) || totalPaise <= 0)
        throw new StockError('validation', 'The parcel value cannot be sent to the courier.');
      const reference = `JKSH-${dispatchId}`;
      const payload = {
        order_id: reference,
        order_date: dispatch.created_at.toLocaleString('sv-SE', { timeZone: 'Asia/Kolkata' }),
        pickup_location: details.pickupLocation,
        billing_customer_name: details.recipientName,
        billing_last_name: '',
        billing_address: details.address,
        billing_city: details.city,
        billing_state: details.state,
        billing_pincode: details.pincode,
        billing_country: 'India',
        billing_email: details.recipientEmail,
        billing_phone: phone,
        shipping_is_billing: true,
        // Each line is the measured quantity in one invoiced lot, never a guessed pack count.
        order_items: lines.map((l) => ({
          name: `${l.name} (${l.quantity} ${l.base_unit})`,
          sku: l.sku,
          units: 1,
          selling_price: Number(l.paise) / 100,
          tax: Number(l.gst_rate),
          ...(l.hsn_code ? { hsn: l.hsn_code } : {}),
        })),
        payment_method: 'Prepaid',
        sub_total: totalPaise / 100,
        length: details.lengthCm,
        breadth: details.widthCm,
        height: details.heightCm,
        weight: details.weightKg,
        invoice_number: dispatch.dispatch_number,
      };
      booking = (
        await c.query<Booking>(
          `insert into stock.courier_bookings(dispatch_id,organization_id,outlet_id,warehouse_id,reference,payload)
        values($1,$2,$3,$4,$5,$6) returning *`,
          [
            dispatchId,
            actor.organizationId,
            dispatch.outlet_id,
            dispatch.warehouse_id,
            reference,
            JSON.stringify(payload),
          ],
        )
      ).rows[0];
      if (!booking) throw new StockError('conflict', 'Could not save courier request');
      await recordStockAudit(c, {
        action: 'courier.booking_requested',
        actorRequest: actor.request,
        accountId: actor.accountId,
        organizationId: actor.organizationId,
        subjectType: 'stock_dispatch',
        subjectId: dispatchId,
      });
    }
    await c.query(
      "update stock.courier_bookings set lease_id=$2,lease_until=now()+interval '2 minutes',updated_at=now() where dispatch_id=$1",
      [dispatchId, leaseId],
    );
    return { booking, complete: false };
  });
  if (claimed.complete) return publicBooking(claimed.booking);
  let booking = claimed.booking;
  const update = async (sql: string, values: unknown[]) => {
    const row = await withStockActorContext(
      pool,
      stockSystemContext(),
      async (c) =>
        (
          await c.query<Booking>(
            `update stock.courier_bookings set ${sql},updated_at=now() where dispatch_id=$1 and lease_id=$2 returning *`,
            [dispatchId, leaseId, ...values],
          )
        ).rows[0],
    );
    if (!row) throw new StockError('conflict', 'Courier request changed. Refresh before retrying.');
    booking = row;
  };
  try {
    const recovered = await provider.findOrder(booking.reference);
    if (recovered) {
      if (
        booking.provider_shipment_id &&
        Number(booking.provider_shipment_id) !== recovered.shipmentId
      )
        throw new StockError('conflict', 'Courier shipment reference does not match');
      await update(
        'provider_order_id=$3,provider_shipment_id=$4,awb=coalesce($5,awb),courier=coalesce($6,courier),pickup_requested=pickup_requested or $7',
        [
          recovered.orderId,
          recovered.shipmentId,
          recovered.awb ?? null,
          recovered.courier ?? null,
          recovered.pickupRequested ?? false,
        ],
      );
    }
    if (!booking.provider_shipment_id) {
      // Lookup first recovers a provider success whose acknowledgement was lost.
      // The same external reference is always reused; Shiprocket rejects duplicate references.
      const created = await provider.createOrder(booking.payload);
      await update('provider_order_id=$3,provider_shipment_id=$4', [
        created.orderId,
        created.shipmentId,
      ]);
    }
    const shipmentId = Number(booking.provider_shipment_id);
    if (!booking.awb) {
      const assigned = await provider.assignAwb(shipmentId);
      await update('awb=$3,courier=$4', [assigned.awb, assigned.courier]);
    }
    if (!booking.pickup_requested) {
      await provider.requestPickup(shipmentId);
      await update('pickup_requested=true', []);
    }
    if (!booking.label_url || !booking.manifest_url) {
      const docs = await provider.documents(shipmentId);
      await update('label_url=$3,manifest_url=$4', [docs.labelUrl, docs.manifestUrl]);
    }
    await update('needs_review=false', []);
    return publicBooking(booking);
  } catch {
    await update('needs_review=true', []).catch(() => undefined);
    throw new StockError(
      'conflict',
      'Courier booking is not fully confirmed. Retry this dispatch to recover the same booking; do not create another parcel.',
    );
  } finally {
    await withStockActorContext(pool, stockSystemContext(), (c) =>
      c.query(
        'update stock.courier_bookings set lease_id=null,lease_until=null where dispatch_id=$1 and lease_id=$2',
        [dispatchId, leaseId],
      ),
    );
  }
}

const reviewStatuses = new Set([
  8, 9, 10, 12, 13, 14, 16, 20, 21, 22, 23, 24, 25, 40, 41, 44, 45, 46, 47, 75, 76, 77,
]);

export async function listOrderCourierBookings(
  pool: StockPool,
  actor: StockActor,
  orderId: string,
) {
  await getStockOrder(pool, actor, orderId);
  return withStockActorContext(pool, stockSystemContext(), async (c) =>
    (
      await c.query<Booking>(
        `select b.* from stock.courier_bookings b join stock.stock_dispatches d on d.id=b.dispatch_id
     where d.stock_order_id=$1 and b.organization_id=$2 order by b.created_at`,
        [orderId, actor.organizationId],
      )
    ).rows.map(publicBooking),
  );
}

/** Bounded polling; oldest observations are refreshed first. No external mutations. */
export async function runCourierTrackingCycle(pool: StockPool, gateway?: ShiprocketGateway) {
  const scope = await withStockActorContext(pool, stockSystemContext(), shippingScope);
  if (!scope) return { paused: true, scanned: 0, failed: 0 };
  const pending = await withStockActorContext(
    pool,
    stockSystemContext(),
    async (c) =>
      (
        await c.query<{ dispatch_id: string }>(
          `select dispatch_id from stock.courier_bookings
      where organization_id=$1 and outlet_id=any($2::uuid[]) and warehouse_id=any($3::uuid[])
      and provider_shipment_id is not null and (tracking_status_code is null or tracking_status_code not in (7,8,10,12,24,44,45))
      and (last_checked_at is null or last_checked_at<now()-interval '5 minutes')
      order by last_checked_at nulls first limit 5`,
          [scope.organizationId, scope.outletIds, scope.warehouseIds],
        )
      ).rows,
  );
  if (!pending.length) return { paused: false, scanned: 0, failed: 0 };
  const provider = gateway ?? resolveShiprocketGateway();
  const results = await Promise.allSettled(
    pending.map((row) =>
      refreshCourierDispatch(
        pool,
        stockSystemActor(scope.organizationId),
        row.dispatch_id,
        provider,
      ),
    ),
  );
  return {
    paused: false,
    scanned: results.length,
    failed: results.filter((r) => r.status === 'rejected').length,
  };
}
export async function refreshCourierDispatch(
  pool: StockPool,
  actor: StockActor,
  dispatchId: string,
  gateway?: ShiprocketGateway,
) {
  ensureStockAllowed(actor, 'stock.dispatch.operate');
  const booking = await withStockActorContext(
    pool,
    stockSystemContext(),
    async (c) =>
      (
        await c.query<Booking & { warehouse_id: string }>(
          'select * from stock.courier_bookings where dispatch_id=$1 and organization_id=$2',
          [dispatchId, actor.organizationId],
        )
      ).rows[0],
  );
  if (!booking?.provider_shipment_id)
    throw new StockError('not_found', 'No courier shipment is linked yet');
  assertWarehouseAccess(actor, booking.warehouse_id);
  const tracking = await (gateway ?? resolveShiprocketGateway()).track(
    Number(booking.provider_shipment_id),
  );
  return withStockActorContext(pool, stockSystemContext(), async (c) => {
    const row = (
      await c.query<Booking>(
        `update stock.courier_bookings set tracking_status=$3,tracking_status_code=$4,tracking_url=$5,
      needs_review=$6,last_checked_at=now(),updated_at=now() where dispatch_id=$1 and organization_id=$2 returning *`,
        [
          dispatchId,
          actor.organizationId,
          tracking.status,
          tracking.statusCode,
          tracking.trackingUrl,
          reviewStatuses.has(tracking.statusCode),
        ],
      )
    ).rows[0];
    if (!row) throw new StockError('not_found', 'Courier shipment not found');
    return publicBooking(row);
  });
}
