import { z } from 'zod';
import { withStockActorContext, stockSystemContext, type StockPool } from '@jksh/db';

const schema = z.object({ organizationId: z.uuid(), outletIds: z.array(z.uuid()).max(500) });

/** null means counting is not enabled; [] means opening quantities are still needed. */
export async function getOutletCountItemIds(
  pool: StockPool,
  organizationId: string,
  outletId: string,
): Promise<string[] | null> {
  return withStockActorContext(pool, stockSystemContext(), async (client) => {
    const { rows } = await client.query<{ key: string; enabled: boolean; config: unknown }>(
      "select key,enabled,config from stock.feature_flags where key in ('stock.enabled','stock.owner_portal.enabled')",
    );
    const portal = rows.find((r) => r.key === 'stock.owner_portal.enabled');
    if (!rows.find((r) => r.key === 'stock.enabled')?.enabled || !portal?.enabled) return null;
    const parsed = schema.safeParse(portal.config);
    if (
      !parsed.success ||
      parsed.data.organizationId !== organizationId ||
      !parsed.data.outletIds.includes(outletId)
    )
      return null;
    const settings = await client.query(
      'select 1 from stock.outlet_stock_settings where organization_id=$1 and outlet_id=$2 and tracking_enabled',
      [organizationId, outletId],
    );
    if (!settings.rowCount) return null;
    const items = await client.query<{ item_id: string }>(
      `select distinct t.item_id from stock.item_tracking_starts t
       join stock.stock_locations l on l.id=t.stock_location_id
       where l.organization_id=$1 and l.outlet_id=$2 and l.kind='sellable' and l.is_active`,
      [organizationId, outletId],
    );
    return items.rows.map((r) => r.item_id);
  });
}

/** Fail closed. Configuration does not replace franchise/organization membership. */
export async function listOwnerPilotOutlets(
  pool: StockPool,
  organizationId: string,
  franchiseId: string,
): Promise<string[]> {
  return withStockActorContext(pool, stockSystemContext(), async (client) => {
    const { rows } = await client.query<{ key: string; enabled: boolean; config: unknown }>(
      "select key,enabled,config from stock.feature_flags where key in ('stock.enabled','stock.owner_portal.enabled')",
    );
    const master = rows.find((r) => r.key === 'stock.enabled');
    const portal = rows.find((r) => r.key === 'stock.owner_portal.enabled');
    if (!master?.enabled || !portal?.enabled) return [];
    const parsed = schema.safeParse(portal.config);
    if (!parsed.success || parsed.data.organizationId !== organizationId) return [];
    const outlets = await client.query<{ outlet_id: string }>(
      `select outlet_id from stock.outlet_stock_settings
       where organization_id=$1 and franchise_id=$2 and outlet_id=any($3::uuid[]) and tracking_enabled`,
      [organizationId, franchiseId, parsed.data.outletIds],
    );
    return outlets.rows.map((r) => r.outlet_id);
  });
}
