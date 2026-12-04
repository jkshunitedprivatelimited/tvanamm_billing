import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createStockPool, type StockPool } from '@jksh/db';
import { stockMigrate } from '@jksh/db/stock-migrate';
import { stockSystemActor } from './authorize';
import { createItem, createWarehouse, configureOutletStock, getItemBalances } from './inventory';
import { postMovements } from './ledger';
import { publishCatalogItem } from './supply-catalog';
import {
  createStockOrder,
  submitStockOrderForPayment,
  confirmCheckoutCallback,
  reconcileStockOrderPayment,
  getStockOrder,
} from './stock-orders';
import { approveStockOrder, allocateStockOrder, dispatchStockOrder } from './dispatch';
import { saveShipmentPreparation } from './shipment-preparation';
import { setStockFeatureFlag } from './offline';
import { signCheckout, stubRazorpayGateway, type RazorpayPayment } from './razorpay';
import {
  bookCourierDispatch,
  refreshCourierDispatch,
  listOrderCourierBookings,
  runCourierTrackingCycle,
} from './shipping';
import type { CourierOrder, ShiprocketGateway } from './shiprocket';

const RUN = !!process.env.STOCK_DATABASE_URL;
const ORG = '01000000-0000-4000-8000-000000000001';
const sys = stockSystemActor(ORG);
let pool: StockPool;
beforeAll(async () => {
  if (RUN) {
    pool = createStockPool();
    await stockMigrate(pool);
  }
});
afterAll(async () => {
  if (RUN) {
    await setStockFeatureFlag(pool, sys, 'stock.shipping.enabled', false);
    await setStockFeatureFlag(pool, sys, 'stock.enabled', false);
    await pool.end();
  }
});

async function fixture() {
  const outletId = randomUUID(),
    franchiseId = randomUUID();
  const location = await configureOutletStock(pool, sys, {
    organizationId: ORG,
    outletId,
    franchiseId,
  });
  const item = await createItem(pool, sys, {
    organizationId: ORG,
    sku: randomUUID(),
    name: 'Test shipping cups',
    itemType: 'packaging',
    dimension: 'count',
    baseUnit: 'each',
  });
  const wh = await createWarehouse(pool, sys, {
    organizationId: ORG,
    code: randomUUID(),
    name: 'Test shipping warehouse',
  });
  await postMovements(pool, [
    {
      organizationId: ORG,
      stockLocationId: wh.locationIds.sellable!,
      itemId: item.id,
      quantity: '10',
      movementType: 'receipt',
      sourceDocType: 'test.seed',
      idempotencyKey: randomUUID(),
    },
  ]);
  const catalog = await publishCatalogItem(pool, sys, {
    organizationId: ORG,
    itemId: item.id,
    gstInclusivePricePaise: 105,
    gstRate: 5,
    hsnCode: '4823',
  });
  const order = await createStockOrder(pool, sys, {
    organizationId: ORG,
    outletId,
    franchiseId,
    orderNumber: randomUUID(),
    lines: [{ supplyCatalogItemId: catalog.id, qtyBase: '2' }],
  });
  const payments = new Map<string, RazorpayPayment>();
  const payment = stubRazorpayGateway({ keySecret: 'test', payments });
  const submitted = await submitStockOrderForPayment(pool, sys, order.id, payment);
  const paymentId = `pay_${randomUUID()}`;
  payments.set(paymentId, {
    id: paymentId,
    order_id: submitted.razorpayOrderId,
    amount: submitted.amountPaise,
    currency: 'INR',
    status: 'captured',
  });
  await confirmCheckoutCallback(
    pool,
    sys,
    {
      orderId: order.id,
      razorpayPaymentId: paymentId,
      razorpaySignature: signCheckout(submitted.razorpayOrderId, paymentId, 'test'),
    },
    payment,
  );
  await reconcileStockOrderPayment(pool, sys, order.id, payment);
  await saveShipmentPreparation(pool, sys, order.id, wh.id, {
    expectedRevision: 0,
    details: {
      paymentMethod: 'prepaid',
      pickupLocation: 'Test pickup',
      recipientName: 'Receiver',
      recipientPhone: '9876543210',
      recipientEmail: 'receiver@example.test',
      address: 'Test address',
      city: 'Hyderabad',
      state: 'Telangana',
      pincode: '500001',
      weightKg: 1,
      lengthCm: 10,
      widthCm: 10,
      heightCm: 10,
      carrierAcceptanceConfirmed: true,
    },
  });
  await approveStockOrder(pool, sys, order.id);
  await allocateStockOrder(pool, sys, order.id, wh.id);
  const dispatch = await dispatchStockOrder(pool, sys, order.id, {
    warehouseId: wh.id,
    dispatchNumber: randomUUID(),
  });
  await setStockFeatureFlag(pool, sys, 'stock.enabled', true);
  const scope = {
    organizationId: ORG,
    outletIds: [outletId],
    warehouseIds: [wh.id],
    itemIds: [item.id],
    pickupLocations: ['Test pickup'],
  };
  await setStockFeatureFlag(pool, sys, 'stock.shipping.enabled', true, scope);
  const providerId = Math.floor(Math.random() * 100000000) + 1;
  const gateway = {
    findOrder: vi.fn<ShiprocketGateway['findOrder']>().mockResolvedValue(null),
    createOrder: vi
      .fn<ShiprocketGateway['createOrder']>()
      .mockResolvedValue({ orderId: providerId, shipmentId: providerId + 100000000 }),
    assignAwb: vi
      .fn<ShiprocketGateway['assignAwb']>()
      .mockResolvedValue({ awb: 'TEST-AWB', courier: 'Test courier' }),
    requestPickup: vi.fn<ShiprocketGateway['requestPickup']>().mockResolvedValue(undefined),
    documents: vi.fn<ShiprocketGateway['documents']>().mockResolvedValue({
      labelUrl: 'https://example.test/label',
      manifestUrl: 'https://example.test/manifest',
    }),
    track: vi.fn<ShiprocketGateway['track']>().mockResolvedValue({
      statusCode: 10,
      status: 'RTO DELIVERED',
      trackingUrl: 'https://example.test/track',
    }),
  };
  return {
    outletId,
    item,
    wh,
    orderId: order.id,
    dispatchId: dispatch.dispatchId,
    locationId: location.sellableLocationId,
    scope,
    gateway,
  };
}

describe.skipIf(!RUN)('Courier booking and reconciliation', () => {
  it('serializes duplicate bookings and keeps courier actions separate from the stock ledger', async () => {
    const f = await fixture();
    let release!: () => void, started!: () => void;
    const blocked = new Promise<void>((r) => {
      release = r;
    });
    const entered = new Promise<void>((r) => {
      started = r;
    });
    f.gateway.findOrder.mockImplementationOnce(async () => {
      started();
      await blocked;
      return null;
    });
    const before = await getItemBalances(pool, sys, f.item.id);
    const first = bookCourierDispatch(pool, sys, f.dispatchId, f.gateway);
    await entered;
    try {
      await expect(bookCourierDispatch(pool, sys, f.dispatchId, f.gateway)).rejects.toMatchObject({
        code: 'conflict',
      });
    } finally {
      release();
    }
    expect(await first).toMatchObject({ complete: true, awb: 'TEST-AWB' });
    expect(await bookCourierDispatch(pool, sys, f.dispatchId, f.gateway)).toMatchObject({
      complete: true,
    });
    expect(f.gateway.createOrder).toHaveBeenCalledTimes(1);
    expect(f.gateway.createOrder.mock.calls[0]?.[0]).toMatchObject({
      payment_method: 'Prepaid',
      sub_total: 2.1,
      order_items: [{ units: 1, selling_price: 2.1 }],
    });
    expect(await getItemBalances(pool, sys, f.item.id)).toEqual(before);
  });
  it('recovers a lost create acknowledgement using the same external reference', async () => {
    const f = await fixture();
    const created: CourierOrder = {
      orderId: Math.floor(Math.random() * 100000000) + 500000000,
      shipmentId: Math.floor(Math.random() * 100000000) + 700000000,
      awb: 'RECOVERED',
      courier: 'Recovered courier',
      pickupRequested: true,
    };
    f.gateway.createOrder.mockRejectedValueOnce(
      new Error('provider committed but connection broke'),
    );
    await expect(bookCourierDispatch(pool, sys, f.dispatchId, f.gateway)).rejects.toMatchObject({
      code: 'conflict',
    });
    f.gateway.findOrder.mockResolvedValueOnce(created);
    expect(await bookCourierDispatch(pool, sys, f.dispatchId, f.gateway)).toMatchObject({
      complete: true,
      awb: 'RECOVERED',
    });
    expect(f.gateway.createOrder).toHaveBeenCalledTimes(1);
    expect(f.gateway.assignAwb).not.toHaveBeenCalled();
    expect(f.gateway.requestPickup).not.toHaveBeenCalled();
  });
  it('requires the pilot scope, warehouse permission and verified payment before calling the provider', async () => {
    const f = await fixture();
    await setStockFeatureFlag(pool, sys, 'stock.shipping.enabled', true, {
      ...f.scope,
      itemIds: [randomUUID()],
    });
    await expect(bookCourierDispatch(pool, sys, f.dispatchId, f.gateway)).rejects.toMatchObject({
      code: 'forbidden',
    });
    await setStockFeatureFlag(pool, sys, 'stock.shipping.enabled', true, f.scope);
    await expect(
      bookCourierDispatch(
        pool,
        { ...sys, request: 'admin', role: 'warehouse_manager', warehouseIds: [] },
        f.dispatchId,
        f.gateway,
      ),
    ).rejects.toMatchObject({ code: 'forbidden' });
    await pool.query(
      "update stock.stock_order_payments set status='failed' where stock_order_id=$1",
      [f.orderId],
    );
    await expect(bookCourierDispatch(pool, sys, f.dispatchId, f.gateway)).rejects.toMatchObject({
      code: 'payment_unverified',
    });
    expect(f.gateway.createOrder).not.toHaveBeenCalled();
  });
  it('flags a returned parcel for review without restocking or refunding it and scopes owner reads', async () => {
    const f = await fixture();
    await bookCourierDispatch(pool, sys, f.dispatchId, f.gateway);
    const before = await getItemBalances(pool, sys, f.item.id);
    expect(await runCourierTrackingCycle(pool, f.gateway)).toMatchObject({
      paused: false,
      scanned: 1,
      failed: 0,
    });
    expect((await listOrderCourierBookings(pool, sys, f.orderId))[0]).toMatchObject({
      needsReview: true,
      trackingStatus: 'RTO DELIVERED',
    });
    expect(await getItemBalances(pool, sys, f.item.id)).toEqual(before);
    expect((await getStockOrder(pool, sys, f.orderId)).status).toBe('dispatched');
    expect(await listOrderCourierBookings(pool, stockSystemActor(randomUUID()), f.orderId)).toEqual(
      [],
    );
    await expect(
      listOrderCourierBookings(
        pool,
        { ...sys, request: 'admin', role: 'franchise_owner', franchiseId: randomUUID() },
        f.orderId,
      ),
    ).rejects.toThrow();
    f.gateway.track.mockResolvedValue({ statusCode: 7, status: 'DELIVERED', trackingUrl: null });
    expect(await refreshCourierDispatch(pool, sys, f.dispatchId, f.gateway)).toMatchObject({
      needsReview: false,
      trackingStatus: 'DELIVERED',
    });
    expect((await getStockOrder(pool, sys, f.orderId)).status).toBe('dispatched');
  });
});
