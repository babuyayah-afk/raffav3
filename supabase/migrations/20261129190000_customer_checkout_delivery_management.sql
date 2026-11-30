create sequence public.apparel_delivery_quote_number_seq start with 1;

create table public.apparel_delivery_zones (
  id uuid primary key default gen_random_uuid(),
  area_name text not null check (length(btrim(area_name)) between 1 and 100),
  slug text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  display_order integer not null default 0,
  standard_fee_minor bigint not null check (standard_fee_minor between 0 and 100000000000),
  express_fee_minor bigint check (express_fee_minor is null or express_fee_minor between 0 and 100000000000),
  standard_window text check (standard_window is null or length(standard_window) <= 120),
  express_window text check (express_window is null or length(express_window) <= 120),
  available_days smallint[] not null default array[1,2,3,4,5,6,7]::smallint[]
    check (array_position(available_days, null) is null and
      available_days <@ array[1,2,3,4,5,6,7]::smallint[]),
  free_delivery_eligible boolean not null default true,
  special_handling_fee_minor bigint not null default 0
    check (special_handling_fee_minor between 0 and 100000000000),
  minimum_order_minor bigint not null default 0
    check (minimum_order_minor between 0 and 100000000000),
  active boolean not null default true,
  restricted_from timestamptz,
  restricted_until timestamptz,
  restriction_message text not null default '' check (length(restriction_message) <= 300),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (restricted_until is null or restricted_from is null or restricted_until > restricted_from)
);

create unique index apparel_delivery_zones_area_name_unique
  on public.apparel_delivery_zones (lower(area_name));
create index apparel_delivery_zones_active_order
  on public.apparel_delivery_zones (active, display_order, area_name);

create table public.apparel_delivery_settings (
  id boolean primary key default true check (id),
  dispatch_origin text not null default 'Nairobi CBD'
    check (length(btrim(dispatch_origin)) between 1 and 120),
  minimum_order_minor bigint not null default 0
    check (minimum_order_minor between 0 and 100000000000),
  free_delivery_enabled boolean not null default false,
  free_delivery_threshold_minor bigint
    check (free_delivery_threshold_minor is null or
      free_delivery_threshold_minor between 0 and 100000000000),
  free_delivery_applies_to_express boolean not null default false,
  handling_fees_minor jsonb not null default
    '{"bulky":0,"fragile":0,"perishable":0,"event":0}'::jsonb
    check (jsonb_typeof(handling_fees_minor) = 'object'),
  custom_quote_requests_enabled boolean not null default true,
  restricted_from timestamptz,
  restricted_until timestamptz,
  restriction_message text not null default '' check (length(restriction_message) <= 300),
  updated_by uuid references auth.users (id) on delete set null,
  updated_at timestamptz not null default now(),
  check (restricted_until is null or restricted_from is null or restricted_until > restricted_from)
);

insert into public.apparel_delivery_settings (id) values (true)
on conflict (id) do nothing;

insert into public.apparel_delivery_zones (
  area_name, slug, display_order, standard_fee_minor
)
values
  ('CBD', 'cbd', 10, 15000),
  ('Ngara', 'ngara', 20, 20000),
  ('Pangani', 'pangani', 30, 20000),
  ('Westlands', 'westlands', 40, 25000),
  ('Parklands', 'parklands', 50, 25000),
  ('Kilimani', 'kilimani', 60, 25000),
  ('Upper Hill', 'upper-hill', 70, 25000),
  ('South B', 'south-b', 80, 25000),
  ('South C', 'south-c', 90, 30000),
  ('Hurlingham', 'hurlingham', 100, 30000),
  ('Lavington', 'lavington', 110, 30000),
  ('Eastleigh', 'eastleigh', 120, 25000),
  ('Industrial Area', 'industrial-area', 130, 25000),
  ('Kasarani', 'kasarani', 140, 35000),
  ('Roysambu', 'roysambu', 150, 35000),
  ('Donholm', 'donholm', 160, 30000),
  ('Umoja', 'umoja', 170, 35000),
  ('Embakasi', 'embakasi', 180, 35000),
  ('Karen', 'karen', 190, 45000),
  ('Ruaka', 'ruaka', 200, 40000),
  ('Ruiru', 'ruiru', 210, 50000),
  ('Rongai', 'rongai', 220, 50000),
  ('Syokimau', 'syokimau', 230, 50000)
on conflict (slug) do nothing;

create table public.apparel_product_delivery_handling (
  product_id uuid not null references public.products (id) on delete cascade,
  handling_class text not null
    check (handling_class in ('bulky', 'fragile', 'perishable')),
  created_at timestamptz not null default now(),
  primary key (product_id, handling_class)
);

create table public.apparel_delivery_quote_requests (
  id uuid primary key default gen_random_uuid(),
  request_number text not null unique,
  request_id uuid not null unique,
  customer_name text not null check (length(btrim(customer_name)) between 2 and 160),
  customer_email text not null check (length(btrim(customer_email)) <= 254),
  customer_phone text not null check (length(btrim(customer_phone)) between 7 and 32),
  delivery_address text not null check (length(btrim(delivery_address)) between 1 and 1000),
  area_text text not null check (length(btrim(area_text)) between 2 and 160),
  items jsonb not null check (jsonb_typeof(items) = 'array'),
  status text not null default 'pending'
    check (status in ('pending', 'quoted', 'accepted', 'declined', 'converted')),
  quoted_fee_minor bigint check (quoted_fee_minor is null or quoted_fee_minor between 0 and 100000000000),
  estimate text not null default '' check (length(estimate) <= 120),
  response_note text not null default '' check (length(response_note) <= 1000),
  expires_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((status in ('quoted', 'accepted', 'converted')) = (quoted_fee_minor is not null))
);

create index apparel_delivery_quote_requests_status_created
  on public.apparel_delivery_quote_requests (status, created_at desc);

alter table public.apparel_orders
  add column order_source text not null default 'manual'
    check (order_source in ('manual', 'website')),
  add column delivery_zone_id uuid references public.apparel_delivery_zones (id) on delete set null,
  add column delivery_zone_name text not null default '',
  add column delivery_method text check (delivery_method is null or delivery_method in ('standard', 'express')),
  add column delivery_estimate text not null default '',
  add column delivery_fee_minor bigint not null default 0
    check (delivery_fee_minor between 0 and 100000000000),
  add column handling_fee_minor bigint not null default 0
    check (handling_fee_minor between 0 and 100000000000),
  add column delivery_discount_minor bigint not null default 0
    check (delivery_discount_minor between 0 and 100000000000),
  add column total_minor bigint generated always as
    (subtotal_minor + delivery_fee_minor + handling_fee_minor - delivery_discount_minor) stored,
  add column payment_source text not null default 'offline'
    check (payment_source in ('offline', 'mpesa')),
  add column payment_token_hash text,
  add column payment_phone text,
  add column payment_expires_at timestamptz not null default (now() + interval '48 hours');

do $$
declare
  constraint_row record;
begin
  for constraint_row in
    select conname
    from pg_catalog.pg_constraint
    where conrelid = 'public.apparel_orders'::regclass
      and contype = 'c'
      and pg_catalog.pg_get_constraintdef(oid) like '%payment_confirmed_by%'
  loop
    execute pg_catalog.format(
      'alter table public.apparel_orders drop constraint %I',
      constraint_row.conname
    );
  end loop;
end
$$;

alter table public.apparel_orders
  add constraint apparel_orders_payment_confirmation_consistent check (
    (payment_reference is null and payment_confirmed_at is null and payment_confirmed_by is null)
    or (payment_reference is not null and payment_confirmed_at is not null
      and (payment_confirmed_by is not null or payment_source = 'mpesa'))
  );
alter table public.apparel_orders
  add constraint apparel_orders_total_nonnegative check (total_minor >= 0);

create function public.prevent_manual_mpesa_payment_confirmation()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.payment_source = 'mpesa'
    and new.payment_source = 'mpesa'
    and old.payment_reference is null
    and new.payment_reference is not null
    and new.payment_confirmed_by is not null then
    raise exception 'M-Pesa orders must be verified by Daraja.' using errcode = 'P0001';
  end if;
  return new;
end
$$;

create trigger apparel_orders_prevent_manual_mpesa_confirmation
  before update of payment_reference, payment_confirmed_by, payment_source
  on public.apparel_orders
  for each row execute function public.prevent_manual_mpesa_payment_confirmation();

create index apparel_orders_source_created
  on public.apparel_orders (order_source, created_at desc);
create index apparel_orders_payment_expiry
  on public.apparel_orders (payment_expires_at)
  where status = 'pending_payment';
create unique index apparel_orders_payment_token_hash_unique
  on public.apparel_orders (payment_token_hash)
  where payment_token_hash is not null;

create table public.apparel_mpesa_attempts (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.apparel_orders (id) on delete restrict,
  request_id uuid not null,
  checkout_request_id text unique,
  merchant_request_id text,
  payment_phone text not null check (length(payment_phone) between 7 and 32),
  amount_minor bigint not null check (amount_minor between 0 and 100000000000),
  status text not null default 'initiating'
    check (status in ('initiating', 'pending', 'paid', 'failed', 'expired')),
  receipt_number text,
  result_code text,
  result_description text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (order_id, request_id)
);

create index apparel_mpesa_attempts_order_created
  on public.apparel_mpesa_attempts (order_id, created_at desc);

insert into public.permissions (permission_key, description)
values
  ('apparel.delivery.read', 'View delivery zones, rates, restrictions, and quote requests.'),
  ('apparel.delivery.manage', 'Manage delivery zones, rates, handling fees, and quote requests.')
on conflict (permission_key) do nothing;

insert into public.role_permissions (role_key, permission_key)
values
  ('admin', 'apparel.delivery.read'),
  ('admin', 'apparel.delivery.manage'),
  ('manager', 'apparel.delivery.read'),
  ('manager', 'apparel.delivery.manage'),
  ('viewer', 'apparel.delivery.read')
on conflict (role_key, permission_key) do nothing;

alter table public.apparel_delivery_zones enable row level security;
alter table public.apparel_delivery_settings enable row level security;
alter table public.apparel_product_delivery_handling enable row level security;
alter table public.apparel_delivery_quote_requests enable row level security;
alter table public.apparel_mpesa_attempts enable row level security;

revoke all on public.apparel_delivery_zones, public.apparel_delivery_settings,
  public.apparel_product_delivery_handling, public.apparel_delivery_quote_requests,
  public.apparel_mpesa_attempts from anon, authenticated;
grant select, insert, update, delete on public.apparel_delivery_zones,
  public.apparel_delivery_settings, public.apparel_product_delivery_handling,
  public.apparel_delivery_quote_requests, public.apparel_mpesa_attempts to service_role;
grant usage, select on sequence public.apparel_delivery_quote_number_seq to service_role;

create function public.calculate_public_apparel_delivery_quote(
  p_items jsonb,
  p_zone_id uuid,
  p_method text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  settings_row public.apparel_delivery_settings;
  zone_row public.apparel_delivery_zones;
  item_row jsonb;
  variant_row record;
  item_snapshot jsonb;
  item_snapshots jsonb := '[]'::jsonb;
  selected_classes text[] := array[]::text[];
  class_name text;
  item_quantity integer;
  item_subtotal bigint;
  subtotal bigint := 0;
  delivery_fee bigint;
  handling_fee bigint;
  delivery_discount bigint := 0;
  total bigint;
  fee_value jsonb;
begin
  if jsonb_typeof(p_items) is distinct from 'array'
    or jsonb_array_length(p_items) not between 1 and 30
    or p_zone_id is null
    or p_method not in ('standard', 'express') then
    raise exception 'Delivery quote details are invalid.' using errcode = '22023';
  end if;
  if exists (
    select 1
    from jsonb_array_elements(p_items) as line(value)
    where jsonb_typeof(line.value->'variantId') is distinct from 'string'
      or (line.value->>'variantId') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
      or jsonb_typeof(line.value->'quantity') is distinct from 'number'
      or (line.value->>'quantity') !~ '^[1-9][0-9]{0,2}$'
      or case
        when (line.value->>'quantity') ~ '^[1-9][0-9]{0,2}$'
          then (line.value->>'quantity')::integer not between 1 and 100
        else true
      end
  ) or (
    select count(*) <> count(distinct value->>'variantId')
    from jsonb_array_elements(p_items)
  ) then
    raise exception 'Delivery quote items are invalid.' using errcode = '22023';
  end if;

  select * into settings_row
  from public.apparel_delivery_settings as setting
  where setting.id;
  select * into zone_row
  from public.apparel_delivery_zones as zone
  where zone.id = p_zone_id and zone.active;
  if not found then
    raise exception 'The selected delivery area is not available.' using errcode = 'P0002';
  end if;
  if (settings_row.restricted_from is null or settings_row.restricted_from <= now())
    and (settings_row.restricted_until is null or settings_row.restricted_until > now())
    and settings_row.restriction_message <> '' then
    raise exception '%', settings_row.restriction_message using errcode = 'P0001';
  end if;
  if zone_row.restriction_message <> ''
    and (zone_row.restricted_from is null or zone_row.restricted_from <= now())
    and (zone_row.restricted_until is null or zone_row.restricted_until > now()) then
    raise exception '%', coalesce(nullif(zone_row.restriction_message, ''), 'Delivery is temporarily unavailable in this area.')
      using errcode = 'P0001';
  end if;

  for item_row in
    select line.value
    from jsonb_array_elements(p_items) as line(value)
    order by line.value->>'variantId'
  loop
    item_quantity := (item_row->>'quantity')::integer;
    perform 1
    from public.product_variants as variant
    where variant.id = (item_row->>'variantId')::uuid
    for update;
    if not found then
      raise exception 'A selected product variant is unavailable.' using errcode = 'P0002';
    end if;
    select variant.id, variant.sku, variant.is_active, product.name as product_name,
      product.status as product_status, product.archived_at,
      price.amount_minor as price_minor,
      coalesce(stock.quantity_on_hand, 0) - coalesce(reservations.quantity, 0) as available_quantity,
      coalesce(attributes.items, '[]'::jsonb) as attributes,
      coalesce(handling.classes, array[]::text[]) as handling_classes
    into variant_row
    from public.product_variants as variant
    join public.products as product on product.id = variant.product_id
    left join public.product_prices as price
      on price.variant_id = variant.id and price.price_type = 'base'
    left join lateral (
      select sum(movement.quantity_delta)::bigint as quantity_on_hand
      from public.inventory_movements as movement
      where movement.variant_id = variant.id
    ) as stock on true
    left join lateral (
      select sum(order_item.quantity)::bigint as quantity
      from public.apparel_order_items as order_item
      join public.apparel_orders as active_order on active_order.id = order_item.order_id
      where order_item.variant_id = variant.id
        and active_order.status in ('pending_payment', 'paid', 'packed')
    ) as reservations on true
    left join lateral (
      select jsonb_agg(jsonb_build_object('name', attribute.name, 'value', attribute.value)
        order by attribute.position) as items
      from public.product_attributes as attribute
      where attribute.variant_id = variant.id
    ) as attributes on true
    left join lateral (
      select array_agg(handling_row.handling_class) as classes
      from public.apparel_product_delivery_handling as handling_row
      where handling_row.product_id = product.id
    ) as handling on true
    where variant.id = (item_row->>'variantId')::uuid;
    if not found or not variant_row.is_active or variant_row.product_status <> 'published'
      or variant_row.archived_at is not null or variant_row.price_minor is null then
      raise exception 'A selected product variant is unavailable.' using errcode = 'P0002';
    end if;
    if variant_row.available_quantity < item_quantity then
      raise exception 'Insufficient available stock for a selected variant.' using errcode = 'P0001';
    end if;
    item_subtotal := variant_row.price_minor * item_quantity;
    subtotal := subtotal + item_subtotal;
    if subtotal > 100000000000 then
      raise exception 'Order subtotal exceeds the supported limit.' using errcode = '22023';
    end if;
    selected_classes := array(
      select distinct class_row.class_name
      from unnest(selected_classes || variant_row.handling_classes) as class_row(class_name)
    );
    item_snapshot := jsonb_build_object(
      'variantId', variant_row.id,
      'productName', variant_row.product_name,
      'sku', variant_row.sku,
      'attributes', variant_row.attributes,
      'unitPriceMinor', variant_row.price_minor,
      'quantity', item_quantity,
      'lineTotalMinor', item_subtotal
    );
    item_snapshots := item_snapshots || jsonb_build_array(item_snapshot);
  end loop;

  if subtotal < greatest(settings_row.minimum_order_minor, zone_row.minimum_order_minor) then
    raise exception 'The order does not meet the minimum for this delivery area.' using errcode = '22023';
  end if;
  if p_method = 'express' then
    if zone_row.express_fee_minor is null then
      raise exception 'Express delivery is not configured for this area.' using errcode = '22023';
    end if;
    delivery_fee := zone_row.express_fee_minor;
  else
    delivery_fee := zone_row.standard_fee_minor;
  end if;

  handling_fee := zone_row.special_handling_fee_minor;
  if p_method = 'standard' or settings_row.free_delivery_applies_to_express then
    if settings_row.free_delivery_enabled and zone_row.free_delivery_eligible
      and settings_row.free_delivery_threshold_minor is not null
      and subtotal >= settings_row.free_delivery_threshold_minor then
      delivery_discount := delivery_fee;
    end if;
  end if;
  foreach class_name in array selected_classes
  loop
    fee_value := settings_row.handling_fees_minor->class_name;
    if fee_value is not null and fee_value::text ~ '^[0-9]+$' then
      handling_fee := handling_fee + (fee_value::text)::bigint;
    end if;
  end loop;
  total := subtotal + delivery_fee + handling_fee - delivery_discount;
  if total > 100000000000 then
    raise exception 'Order total exceeds the supported limit.' using errcode = '22023';
  end if;

  return jsonb_build_object(
    'items', item_snapshots,
    'subtotalMinor', subtotal,
    'deliveryZoneId', zone_row.id,
    'deliveryZoneName', zone_row.area_name,
    'deliveryMethod', p_method,
    'deliveryEstimate', coalesce(
      case when p_method = 'express' then zone_row.express_window else zone_row.standard_window end,
      'Schedule to be confirmed'
    ),
    'deliveryDays', zone_row.available_days,
    'deliveryFeeMinor', delivery_fee,
    'handlingFeeMinor', handling_fee,
    'deliveryDiscountMinor', delivery_discount,
    'totalMinor', total
  );
end
$$;

create function public.create_public_apparel_checkout_order(
  p_order jsonb,
  p_request_id uuid,
  p_payment_token_hash text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  existing_row public.apparel_orders;
  quote_row jsonb;
  order_id uuid;
  order_number text;
  item_row jsonb;
  item_snapshot jsonb;
  customer_name text;
begin
  if p_order is null or jsonb_typeof(p_order) is distinct from 'object'
    or p_request_id is null
    or p_payment_token_hash !~ '^[0-9a-f]{64}$'
    or jsonb_typeof(p_order->'items') is distinct from 'array'
    or length(btrim(coalesce(p_order->>'firstName', ''))) not between 1 and 80
    or length(btrim(coalesce(p_order->>'lastName', ''))) not between 1 and 80
    or length(btrim(coalesce(p_order->>'customerPhone', ''))) not between 7 and 32
    or length(btrim(coalesce(p_order->>'deliveryAddress', ''))) not between 1 and 1000
    or length(btrim(coalesce(p_order->>'deliveryArea', ''))) not between 1 and 160
    or length(coalesce(p_order->>'deliveryNotes', '')) > 500 then
    raise exception 'Checkout details are invalid.' using errcode = '22023';
  end if;
  if nullif(btrim(coalesce(p_order->>'customerEmail', '')), '') is not null
    and (length(btrim(p_order->>'customerEmail')) > 254
      or p_order->>'customerEmail' !~* '^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$') then
    raise exception 'A valid checkout email address is required.' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_request_id::text, 0));
  select * into existing_row
  from public.apparel_orders as order_row
  where order_row.request_id = p_request_id::text;
  if found then
    if existing_row.payment_token_hash <> p_payment_token_hash then
      raise exception 'The checkout request ID has already been used.' using errcode = 'P0001';
    end if;
    return jsonb_build_object(
      'id', existing_row.id,
      'orderNumber', existing_row.order_number,
      'status', existing_row.status,
      'totalMinor', existing_row.total_minor,
      'paymentExpiresAt', existing_row.payment_expires_at,
      'reused', true
    );
  end if;

  quote_row := public.calculate_public_apparel_delivery_quote(
    p_order->'items',
    nullif(p_order->>'deliveryZoneId', '')::uuid,
    coalesce(p_order->>'deliveryMethod', 'standard')
  );
  if (quote_row->>'totalMinor')::bigint % 100 <> 0 then
    raise exception 'M-Pesa checkout totals must be whole Kenyan shillings.' using errcode = '22023';
  end if;
  customer_name := btrim(p_order->>'firstName') || ' ' || btrim(p_order->>'lastName');
  order_number := 'RFA-' || pg_catalog.lpad(nextval('public.apparel_order_number_seq')::text, 7, '0');
  insert into public.apparel_orders (
    order_number, customer_name, customer_phone, customer_email, delivery_address,
    delivery_notes, subtotal_minor, created_by, request_id,
    order_source, delivery_zone_id, delivery_zone_name, delivery_method,
    delivery_estimate, delivery_fee_minor, handling_fee_minor,
    delivery_discount_minor, payment_source, payment_token_hash, payment_phone
  ) values (
    order_number,
    customer_name,
    btrim(p_order->>'customerPhone'),
    nullif(btrim(coalesce(p_order->>'customerEmail', '')), ''),
    btrim(p_order->>'deliveryAddress') || ', ' || btrim(p_order->>'deliveryArea') ||
      ', ' || btrim(coalesce(p_order->>'deliveryCity', 'Nairobi')) ||
      case when nullif(btrim(coalesce(p_order->>'deliveryPostcode', '')), '') is null
        then '' else ', ' || btrim(p_order->>'deliveryPostcode') end,
    btrim(coalesce(p_order->>'deliveryNotes', '')),
    (quote_row->>'subtotalMinor')::bigint,
    null,
    p_request_id::text,
    'website',
    (quote_row->>'deliveryZoneId')::uuid,
    quote_row->>'deliveryZoneName',
    quote_row->>'deliveryMethod',
    quote_row->>'deliveryEstimate',
    (quote_row->>'deliveryFeeMinor')::bigint,
    (quote_row->>'handlingFeeMinor')::bigint,
    (quote_row->>'deliveryDiscountMinor')::bigint,
    'mpesa',
    p_payment_token_hash,
    btrim(coalesce(p_order->>'paymentPhone', p_order->>'customerPhone'))
  ) returning id into order_id;

  for item_row in select value from jsonb_array_elements(quote_row->'items')
  loop
    insert into public.apparel_order_items (
      order_id, variant_id, product_name, sku, attributes,
      unit_price_minor, quantity, line_total_minor
    ) values (
      order_id,
      (item_row->>'variantId')::uuid,
      item_row->>'productName',
      item_row->>'sku',
      item_row->'attributes',
      (item_row->>'unitPriceMinor')::bigint,
      (item_row->>'quantity')::integer,
      (item_row->>'lineTotalMinor')::bigint
    );
  end loop;
  insert into public.apparel_order_events (
    order_id, action, previous_status, next_status, note, request_id
  ) values (
    order_id, 'website_checkout_created', null, 'pending_payment',
    'Customer checkout created; payment and stock reservation expire after 48 hours.',
    p_request_id::text
  );

  return jsonb_build_object(
    'id', order_id,
    'orderNumber', order_number,
    'status', 'pending_payment',
    'subtotalMinor', quote_row->'subtotalMinor',
    'deliveryFeeMinor', quote_row->'deliveryFeeMinor',
    'handlingFeeMinor', quote_row->'handlingFeeMinor',
    'deliveryDiscountMinor', quote_row->'deliveryDiscountMinor',
    'totalMinor', quote_row->'totalMinor',
    'paymentExpiresAt', (select payment_expires_at from public.apparel_orders where id = order_id)
  );
end
$$;

create function public.create_public_apparel_delivery_quote_request(
  p_request jsonb,
  p_request_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  existing_row public.apparel_delivery_quote_requests;
  quote_id uuid;
  request_number text;
  selected_items jsonb;
begin
  if p_request is null or jsonb_typeof(p_request) is distinct from 'object'
    or p_request_id is null
    or jsonb_typeof(p_request->'items') is distinct from 'array'
    or jsonb_array_length(p_request->'items') not between 1 and 30
    or length(btrim(coalesce(p_request->>'customerName', ''))) not between 2 and 160
    or length(btrim(coalesce(p_request->>'customerPhone', ''))) not between 7 and 32
    or length(btrim(coalesce(p_request->>'customerEmail', ''))) > 254
    or p_request->>'customerEmail' !~* '^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$'
    or length(btrim(coalesce(p_request->>'deliveryAddress', ''))) not between 1 and 1000
    or length(btrim(coalesce(p_request->>'areaText', ''))) not between 2 and 160 then
    raise exception 'Delivery quote request details are invalid.' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.apparel_delivery_settings as setting
    where setting.id and setting.custom_quote_requests_enabled
  ) then
    raise exception 'Custom delivery quotes are temporarily unavailable.' using errcode = 'P0001';
  end if;
  if exists (
    select 1
    from jsonb_array_elements(p_request->'items') as line(value)
    where jsonb_typeof(line.value->'variantId') is distinct from 'string'
      or (line.value->>'variantId') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
      or jsonb_typeof(line.value->'quantity') is distinct from 'number'
      or (line.value->>'quantity') !~ '^[1-9][0-9]{0,2}$'
      or case
        when (line.value->>'quantity') ~ '^[1-9][0-9]{0,2}$'
          then (line.value->>'quantity')::integer not between 1 and 100
        else true
      end
  ) then
    raise exception 'Quote request items are invalid.' using errcode = '22023';
  end if;
  select * into existing_row
  from public.apparel_delivery_quote_requests as quote_request
  where quote_request.request_id = p_request_id;
  if found then
    return jsonb_build_object('id', existing_row.id, 'requestNumber', existing_row.request_number, 'status', existing_row.status);
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
    'variantId', variant.id,
    'quantity', (line.value->>'quantity')::integer,
    'productName', product.name,
    'sku', variant.sku
  )), '[]'::jsonb)
  into selected_items
  from jsonb_array_elements(p_request->'items') as line(value)
  join public.product_variants as variant
    on variant.id = (line.value->>'variantId')::uuid and variant.is_active
  join public.products as product
    on product.id = variant.product_id and product.status = 'published' and product.archived_at is null;
  if jsonb_array_length(selected_items) <> jsonb_array_length(p_request->'items') then
    raise exception 'A selected product variant is unavailable.' using errcode = 'P0002';
  end if;
  request_number := 'RAQ-' || pg_catalog.lpad(nextval('public.apparel_delivery_quote_number_seq')::text, 7, '0');
  insert into public.apparel_delivery_quote_requests (
    request_number, request_id, customer_name, customer_email, customer_phone,
    delivery_address, area_text, items
  ) values (
    request_number,
    p_request_id,
    btrim(p_request->>'customerName'),
    lower(btrim(p_request->>'customerEmail')),
    btrim(p_request->>'customerPhone'),
    btrim(p_request->>'deliveryAddress'),
    btrim(p_request->>'areaText'),
    selected_items
  ) returning id into quote_id;
  return jsonb_build_object('id', quote_id, 'requestNumber', request_number, 'status', 'pending');
end
$$;

create function public.begin_public_apparel_mpesa_attempt(
  p_order_id uuid,
  p_request_id uuid,
  p_payment_phone text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  order_row public.apparel_orders;
  has_pending_attempt boolean;
begin
  select * into order_row
  from public.apparel_orders as apparel_order
  where apparel_order.id = p_order_id
    and apparel_order.order_source = 'website'
    and apparel_order.payment_source = 'mpesa'
  for update;
  if not found then
    raise exception 'Checkout order not found.' using errcode = 'P0002';
  end if;
  if order_row.status <> 'pending_payment' or order_row.payment_expires_at <= now() then
    raise exception 'The payment reservation has expired.' using errcode = 'P0001';
  end if;

  select exists (
    select 1
    from public.apparel_mpesa_attempts as attempt
    where attempt.order_id = p_order_id
      and attempt.status in ('initiating', 'pending')
  ) into has_pending_attempt;
  if has_pending_attempt then
    raise exception 'An M-Pesa payment attempt is already pending.' using errcode = 'P0001';
  end if;

  insert into public.apparel_mpesa_attempts (
    order_id, request_id, payment_phone, amount_minor, status
  ) values (
    p_order_id, p_request_id, p_payment_phone, order_row.total_minor, 'initiating'
  );
  return jsonb_build_object(
    'id', order_row.id,
    'orderNumber', order_row.order_number,
    'status', order_row.status,
    'totalMinor', order_row.total_minor,
    'paymentExpiresAt', order_row.payment_expires_at
  );
end
$$;

create function public.fail_public_apparel_mpesa_attempt(
  p_order_id uuid,
  p_request_id uuid,
  p_result_description text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.apparel_mpesa_attempts as attempt
  set status = 'failed',
      result_description = left(coalesce(p_result_description, ''), 300),
      updated_at = now()
  where attempt.order_id = p_order_id
    and attempt.request_id = p_request_id
    and attempt.status = 'initiating';
  return found;
end
$$;

create function public.record_public_apparel_mpesa_attempt(
  p_order_id uuid,
  p_request_id uuid,
  p_checkout_request_id text,
  p_merchant_request_id text,
  p_payment_phone text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  order_row public.apparel_orders;
  attempt_row public.apparel_mpesa_attempts;
begin
  select * into order_row
  from public.apparel_orders as apparel_order
  where apparel_order.id = p_order_id
  for update;
  if not found or order_row.order_source <> 'website' then
    raise exception 'Checkout order not found.' using errcode = 'P0002';
  end if;
  if order_row.status <> 'pending_payment' or order_row.payment_expires_at <= now() then
    raise exception 'The payment reservation has expired.' using errcode = 'P0001';
  end if;
  update public.apparel_mpesa_attempts as attempt
  set checkout_request_id = p_checkout_request_id,
      merchant_request_id = p_merchant_request_id,
      payment_phone = p_payment_phone,
      status = 'pending',
      updated_at = now()
  where attempt.order_id = p_order_id
    and attempt.request_id = p_request_id
    and attempt.status = 'initiating'
  returning * into attempt_row;
  if not found then
    raise exception 'Payment attempt could not be finalized.' using errcode = 'P0001';
  end if;
  return jsonb_build_object('id', attempt_row.id, 'status', attempt_row.status);
end
$$;

create function public.get_public_apparel_mpesa_attempt(p_checkout_request_id text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  attempt_row public.apparel_mpesa_attempts;
  order_row public.apparel_orders;
begin
  select * into attempt_row
  from public.apparel_mpesa_attempts as attempt
  where attempt.checkout_request_id = p_checkout_request_id;
  if not found then
    raise exception 'Payment attempt not found.' using errcode = 'P0002';
  end if;
  select * into order_row from public.apparel_orders as apparel_order where apparel_order.id = attempt_row.order_id;
  return jsonb_build_object(
    'orderId', order_row.id,
    'orderNumber', order_row.order_number,
    'orderStatus', order_row.status,
    'paymentExpiresAt', order_row.payment_expires_at,
    'expectedAmountMinor', attempt_row.amount_minor,
    'paymentPhone', attempt_row.payment_phone,
    'attemptStatus', attempt_row.status
  );
end
$$;

create function public.complete_public_apparel_mpesa_payment(
  p_checkout_request_id text,
  p_result_code text,
  p_result_description text,
  p_receipt_number text,
  p_payment_phone text,
  p_amount_minor bigint
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  attempt_row public.apparel_mpesa_attempts;
  order_row public.apparel_orders;
  normalized_expected_phone text;
  normalized_received_phone text;
begin
  select * into attempt_row
  from public.apparel_mpesa_attempts as attempt
  where attempt.checkout_request_id = p_checkout_request_id
  for update;
  if not found then
    raise exception 'Payment attempt not found.' using errcode = 'P0002';
  end if;
  select * into order_row
  from public.apparel_orders as apparel_order
  where apparel_order.id = attempt_row.order_id
  for update;
  if attempt_row.status = 'paid' then
    return jsonb_build_object('orderNumber', order_row.order_number, 'status', order_row.status);
  end if;
  if p_result_code <> '0' then
    update public.apparel_mpesa_attempts
      set status = case when order_row.payment_expires_at <= now() then 'expired' else 'failed' end,
          result_code = p_result_code,
          result_description = left(coalesce(p_result_description, ''), 300),
          updated_at = now()
    where id = attempt_row.id;
    return jsonb_build_object('orderNumber', order_row.order_number, 'status', order_row.status);
  end if;
  normalized_expected_phone := regexp_replace(attempt_row.payment_phone, '[^0-9]', '', 'g');
  normalized_received_phone := regexp_replace(coalesce(p_payment_phone, ''), '[^0-9]', '', 'g');
  if p_receipt_number is null or length(btrim(p_receipt_number)) not between 4 and 32
    or p_amount_minor <> attempt_row.amount_minor
    or normalized_received_phone <> normalized_expected_phone
    or order_row.status <> 'pending_payment'
    or order_row.payment_expires_at <= now() then
    update public.apparel_mpesa_attempts
      set status = case when order_row.payment_expires_at <= now() then 'expired' else 'failed' end,
          result_code = 'verification_mismatch',
          result_description = 'The verified payment did not match the reserved order.',
          updated_at = now()
    where id = attempt_row.id;
    return jsonb_build_object(
          'orderNumber', order_row.order_number,
          'status', order_row.status,
          'verification', 'mismatch'
    );
  end if;

  update public.apparel_orders
    set status = 'paid',
        payment_reference = btrim(p_receipt_number),
        payment_confirmed_at = now(),
        payment_confirmed_by = null,
        updated_at = now()
  where id = order_row.id;
  update public.apparel_mpesa_attempts
    set status = 'paid',
        receipt_number = btrim(p_receipt_number),
        result_code = '0',
        result_description = left(coalesce(p_result_description, 'Payment confirmed by Daraja.'), 300),
        updated_at = now()
  where id = attempt_row.id;
  insert into public.apparel_order_events (
    order_id, action, previous_status, next_status, note, reference
  ) values (
    order_row.id, 'mpesa_payment_confirmed', 'pending_payment', 'paid',
    'M-Pesa payment verified through Daraja.', btrim(p_receipt_number)
  );
  return jsonb_build_object('orderNumber', order_row.order_number, 'status', 'paid');
end
$$;

create function public.get_public_apparel_checkout_status(
  p_order_number text,
  p_payment_token_hash text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  order_row public.apparel_orders;
begin
  select * into order_row
  from public.apparel_orders as apparel_order
  where apparel_order.order_number = p_order_number
    and apparel_order.order_source = 'website'
    and apparel_order.payment_token_hash = p_payment_token_hash;
  if not found then
    raise exception 'Checkout order not found.' using errcode = 'P0002';
  end if;
  return jsonb_build_object(
    'orderNumber', order_row.order_number,
    'status', order_row.status,
    'customerName', order_row.customer_name,
    'customerPhone', order_row.customer_phone,
    'deliveryAddress', order_row.delivery_address,
    'deliveryZoneName', order_row.delivery_zone_name,
    'deliveryEstimate', order_row.delivery_estimate,
    'subtotalMinor', order_row.subtotal_minor,
    'deliveryFeeMinor', order_row.delivery_fee_minor,
    'handlingFeeMinor', order_row.handling_fee_minor,
    'deliveryDiscountMinor', order_row.delivery_discount_minor,
    'totalMinor', order_row.total_minor,
    'paymentReference', order_row.payment_reference,
    'paymentExpiresAt', order_row.payment_expires_at,
    'paymentAttemptStatus', (
      select attempt.status
      from public.apparel_mpesa_attempts as attempt
      where attempt.order_id = order_row.id
      order by attempt.created_at desc, attempt.id desc
      limit 1
    ),
    'items', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'productName', line.product_name,
        'sku', line.sku,
        'attributes', line.attributes,
        'unitPriceMinor', line.unit_price_minor,
        'quantity', line.quantity,
        'lineTotalMinor', line.line_total_minor
      ) order by line.created_at, line.id), '[]'::jsonb)
      from public.apparel_order_items as line
      where line.order_id = order_row.id
    )
  );
end
$$;

create function public.get_public_apparel_checkout_for_payment(
  p_order_number text,
  p_payment_token_hash text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  order_row public.apparel_orders;
begin
  select * into order_row
  from public.apparel_orders as apparel_order
  where apparel_order.order_number = p_order_number
    and apparel_order.order_source = 'website'
    and apparel_order.payment_token_hash = p_payment_token_hash
  for update;
  if not found then
    raise exception 'Checkout order not found.' using errcode = 'P0002';
  end if;
  if order_row.status <> 'pending_payment' or order_row.payment_expires_at <= now() then
    raise exception 'The payment reservation has expired or is no longer payable.' using errcode = 'P0001';
  end if;
  return jsonb_build_object(
    'id', order_row.id,
    'orderNumber', order_row.order_number,
    'status', order_row.status,
    'totalMinor', order_row.total_minor,
    'paymentPhone', order_row.payment_phone,
    'paymentExpiresAt', order_row.payment_expires_at,
    'latestPaymentAttemptStatus', (
      select attempt.status
      from public.apparel_mpesa_attempts as attempt
      where attempt.order_id = order_row.id
      order by attempt.created_at desc, attempt.id desc
      limit 1
    )
  );
end
$$;

create function public.save_admin_apparel_product_delivery_handling(
  p_actor_user_id uuid,
  p_product_id uuid,
  p_handling_classes text[]
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  handling_class text;
begin
  if not public.apparel_actor_has_permission(p_actor_user_id, 'apparel.delivery.manage') then
    raise exception 'Delivery management permission is required.' using errcode = '42501';
  end if;
  if p_product_id is null or p_handling_classes is null
    or cardinality(p_handling_classes) > 3
    or exists (
      select 1
      from unnest(p_handling_classes) as handling_row(handling_class)
      where handling_row.handling_class not in ('bulky', 'fragile', 'perishable')
    )
    or cardinality(p_handling_classes) <> (
      select count(distinct handling_row.handling_class)
      from unnest(p_handling_classes) as handling_row(handling_class)
    ) then
    raise exception 'Product handling classifications are invalid.' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.products as product
    where product.id = p_product_id and product.archived_at is null
  ) then
    raise exception 'Product not found.' using errcode = 'P0002';
  end if;
  delete from public.apparel_product_delivery_handling as handling_row
  where handling_row.product_id = p_product_id;
  foreach handling_class in array p_handling_classes
  loop
    insert into public.apparel_product_delivery_handling (product_id, handling_class)
    values (p_product_id, handling_class);
  end loop;
  return true;
end
$$;

create function public.expire_pending_apparel_checkout_orders()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  order_row record;
  expired_count integer := 0;
begin
  for order_row in
    select apparel_order.id, apparel_order.status
    from public.apparel_orders as apparel_order
    where apparel_order.status = 'pending_payment'
      and apparel_order.order_source = 'website'
      and apparel_order.payment_expires_at <= now()
    order by apparel_order.payment_expires_at
    for update skip locked
  loop
    update public.apparel_orders
      set status = 'cancelled', updated_at = now()
    where id = order_row.id and status = 'pending_payment';
    if found then
      update public.apparel_mpesa_attempts
        set status = 'expired', updated_at = now()
      where order_id = order_row.id and status in ('initiating', 'pending');
      insert into public.apparel_order_events (
        order_id, action, previous_status, next_status, note
      ) values (
        order_row.id, 'checkout_expired', 'pending_payment', 'cancelled',
        'Unpaid customer checkout expired after 48 hours; reserved stock was released.'
      );
      expired_count := expired_count + 1;
    end if;
  end loop;
  return expired_count;
end
$$;

create or replace function public.list_admin_apparel_orders(
  p_actor_user_id uuid,
  p_status text default 'all',
  p_search text default '',
  p_page integer default 1,
  p_limit integer default 50
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  search_term text := lower(btrim(coalesce(p_search, '')));
  total_count integer;
  item_rows jsonb;
begin
  if not (
    public.apparel_actor_has_permission(p_actor_user_id, 'apparel.orders.read')
    or public.apparel_actor_has_permission(p_actor_user_id, 'apparel.orders.write')
  ) then
    raise exception 'Order read permission is required.' using errcode = '42501';
  end if;
  if p_status is null or p_status not in (
    'all', 'pending_payment', 'paid', 'packed', 'shipped', 'delivered', 'cancelled', 'returned'
  ) or length(search_term) > 100 or p_page is null or p_page < 1 or p_page > 100000
    or p_limit is null or p_limit < 1 or p_limit > 100 then
    raise exception 'Order filters are invalid.' using errcode = '22023';
  end if;

  select count(*)::integer into total_count
  from public.apparel_orders as order_row
  where (p_status = 'all' or order_row.status = p_status)
    and (
      search_term = ''
      or pg_catalog.strpos(lower(
        order_row.order_number || ' ' || order_row.customer_name || ' ' ||
        order_row.customer_phone || ' ' || coalesce(order_row.customer_email, '')
      ), search_term) > 0
    );

  select coalesce(jsonb_agg(to_jsonb(order_list)
    order by order_list.created_at desc, order_list.id desc), '[]'::jsonb)
  into item_rows
  from (
    select order_row.id, order_row.order_number, order_row.customer_name,
      order_row.customer_phone, order_row.status, order_row.subtotal_minor,
      order_row.delivery_fee_minor, order_row.handling_fee_minor,
      order_row.delivery_discount_minor, order_row.total_minor,
      order_row.delivery_method, order_row.delivery_zone_name,
      order_row.order_source, order_row.payment_source, order_row.currency,
      order_row.created_at,
      (select count(*)::integer
        from public.apparel_order_items as line
        where line.order_id = order_row.id) as item_count
    from public.apparel_orders as order_row
    where (p_status = 'all' or order_row.status = p_status)
      and (
        search_term = ''
        or pg_catalog.strpos(lower(
          order_row.order_number || ' ' || order_row.customer_name || ' ' ||
          order_row.customer_phone || ' ' || coalesce(order_row.customer_email, '')
        ), search_term) > 0
      )
    order by order_row.created_at desc, order_row.id desc
    limit p_limit offset (p_page - 1) * p_limit
  ) as order_list;

  return jsonb_build_object(
    'items', item_rows,
    'meta', jsonb_build_object(
      'page', p_page,
      'limit', p_limit,
      'total', total_count,
      'pages', case when total_count = 0 then 0
        else ceil(total_count::numeric / p_limit)::integer end
    )
  );
end
$$;

revoke all on function public.calculate_public_apparel_delivery_quote(jsonb, uuid, text) from public, anon, authenticated;
revoke all on function public.create_public_apparel_checkout_order(jsonb, uuid, text) from public, anon, authenticated;
revoke all on function public.create_public_apparel_delivery_quote_request(jsonb, uuid) from public, anon, authenticated;
revoke all on function public.begin_public_apparel_mpesa_attempt(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.fail_public_apparel_mpesa_attempt(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.record_public_apparel_mpesa_attempt(uuid, uuid, text, text, text) from public, anon, authenticated;
revoke all on function public.get_public_apparel_mpesa_attempt(text) from public, anon, authenticated;
revoke all on function public.complete_public_apparel_mpesa_payment(text, text, text, text, text, bigint) from public, anon, authenticated;
revoke all on function public.get_public_apparel_checkout_status(text, text) from public, anon, authenticated;
revoke all on function public.get_public_apparel_checkout_for_payment(text, text) from public, anon, authenticated;
revoke all on function public.save_admin_apparel_product_delivery_handling(uuid, uuid, text[]) from public, anon, authenticated;
revoke all on function public.expire_pending_apparel_checkout_orders() from public, anon, authenticated;
grant execute on function public.calculate_public_apparel_delivery_quote(jsonb, uuid, text) to service_role;
grant execute on function public.create_public_apparel_checkout_order(jsonb, uuid, text) to service_role;
grant execute on function public.create_public_apparel_delivery_quote_request(jsonb, uuid) to service_role;
grant execute on function public.begin_public_apparel_mpesa_attempt(uuid, uuid, text) to service_role;
grant execute on function public.fail_public_apparel_mpesa_attempt(uuid, uuid, text) to service_role;
grant execute on function public.record_public_apparel_mpesa_attempt(uuid, uuid, text, text, text) to service_role;
grant execute on function public.get_public_apparel_mpesa_attempt(text) to service_role;
grant execute on function public.complete_public_apparel_mpesa_payment(text, text, text, text, text, bigint) to service_role;
grant execute on function public.get_public_apparel_checkout_status(text, text) to service_role;
grant execute on function public.get_public_apparel_checkout_for_payment(text, text) to service_role;
grant execute on function public.save_admin_apparel_product_delivery_handling(uuid, uuid, text[]) to service_role;
grant execute on function public.expire_pending_apparel_checkout_orders() to service_role;
