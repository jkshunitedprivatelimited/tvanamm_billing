-- One durable provider reference per physical dispatch, including partial orders.
create table stock.courier_bookings (
  dispatch_id uuid primary key references stock.stock_dispatches(id),
  organization_id uuid not null,
  outlet_id uuid not null,
  warehouse_id uuid not null references stock.warehouses(id),
  reference text not null unique,
  payload jsonb not null,
  provider_order_id bigint unique,
  provider_shipment_id bigint unique,
  awb text,
  courier text,
  pickup_requested boolean not null default false,
  label_url text,
  manifest_url text,
  tracking_status text,
  tracking_status_code integer,
  tracking_url text,
  needs_review boolean not null default false,
  last_checked_at timestamptz,
  lease_id uuid,
  lease_until timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table stock.courier_bookings enable row level security;
grant select,insert,update on stock.courier_bookings to stock_api;
create policy courier_bookings_system on stock.courier_bookings for all to stock_api
  using(stock.is_system()) with check(stock.is_system());
create index courier_bookings_tracking_idx on stock.courier_bookings(last_checked_at nulls first);

alter table stock.worker_status drop constraint worker_status_worker_check;
alter table stock.worker_status add constraint worker_status_worker_check
  check(worker in ('events','alerts','shipping'));
