create sequence public.apparel_order_number_seq start with 1001;
create sequence public.apparel_return_number_seq start with 1;

create table public.apparel_orders (
  id uuid primary key default gen_random_uuid(),
  order_number text not null unique,
  customer_name text not null check (length(btrim(customer_name)) between 1 and 160),
  customer_phone text not null check (length(btrim(customer_phone)) between 7 and 32),
  customer_email text check (customer_email is null or length(customer_email) <= 254),
  delivery_address text not null check (length(btrim(delivery_address)) between 1 and 1000),
  delivery_notes text not null default '' check (length(delivery_notes) <= 500),
  status text not null default 'pending_payment'
    check (status in ('pending_payment', 'paid', 'packed', 'shipped', 'delivered', 'cancelled', 'returned')),
  subtotal_minor bigint not null default 0 check (subtotal_minor between 0 and 100000000000),
  currency text not null default 'KES' check (currency = 'KES'),
  payment_reference text,
  payment_confirmed_by uuid references auth.users (id) on delete set null,
  payment_confirmed_at timestamptz,
  tracking_reference text,
  refund_reference text,
  created_by uuid references auth.users (id) on delete set null,
  request_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((payment_reference is null) = (payment_confirmed_at is null)),
  check ((payment_reference is null) = (payment_confirmed_by is null))
);

create unique index apparel_orders_request_id_unique
  on public.apparel_orders (request_id) where request_id is not null;
create index apparel_orders_status_created
  on public.apparel_orders (status, created_at desc, id desc);
create index apparel_orders_customer_search
  on public.apparel_orders (lower(customer_name), customer_phone);

create table public.apparel_order_items (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.apparel_orders (id) on delete restrict,
  variant_id uuid not null references public.product_variants (id) on delete restrict,
  product_name text not null,
  sku text not null,
  attributes jsonb not null default '[]'::jsonb check (jsonb_typeof(attributes) = 'array'),
  unit_price_minor bigint not null check (unit_price_minor between 0 and 100000000000),
  quantity integer not null check (quantity between 1 and 100),
  line_total_minor bigint not null check (line_total_minor between 0 and 100000000000),
  created_at timestamptz not null default now(),
  unique (order_id, variant_id),
  check (line_total_minor = unit_price_minor * quantity)
);

create index apparel_order_items_variant on public.apparel_order_items (variant_id, order_id);

create table public.apparel_order_events (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.apparel_orders (id) on delete restrict,
  actor_user_id uuid references auth.users (id) on delete set null,
  action text not null,
  previous_status text,
  next_status text,
  note text not null default '' check (length(note) <= 500),
  reference text,
  request_id text,
  created_at timestamptz not null default now()
);

create index apparel_order_events_order_created
  on public.apparel_order_events (order_id, created_at desc, id desc);

create table public.apparel_returns (
  id uuid primary key default gen_random_uuid(),
  return_number text not null unique,
  order_id uuid not null references public.apparel_orders (id) on delete restrict,
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  reason text not null check (length(btrim(reason)) between 1 and 500),
  decision_note text,
  created_by uuid references auth.users (id) on delete set null,
  resolved_by uuid references auth.users (id) on delete set null,
  request_id text,
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  check ((status = 'pending') = (resolved_at is null)),
  check ((status = 'pending') = (resolved_by is null))
);

create unique index apparel_returns_request_id_unique
  on public.apparel_returns (request_id) where request_id is not null;
create index apparel_returns_order_created
  on public.apparel_returns (order_id, created_at desc, id desc);
create index apparel_returns_status_created
  on public.apparel_returns (status, created_at desc, id desc);

create table public.apparel_return_items (
  id uuid primary key default gen_random_uuid(),
  return_id uuid not null references public.apparel_returns (id) on delete restrict,
  order_item_id uuid not null references public.apparel_order_items (id) on delete restrict,
  quantity integer not null check (quantity between 1 and 100),
  created_at timestamptz not null default now(),
  unique (return_id, order_item_id)
);

create index apparel_return_items_order_item on public.apparel_return_items (order_item_id);

create or replace view public.product_inventory_balances
with (security_invoker = true)
as
select
  variant_row.id as variant_id,
  product_row.id as product_id,
  product_row.name as product_name,
  product_row.status as product_status,
  product_row.archived_at as product_archived_at,
  variant_row.sku,
  variant_row.is_active,
  variant_row.reorder_threshold,
  coalesce(sum(movement.quantity_delta), 0)::integer as quantity_on_hand,
  (
    coalesce(sum(movement.quantity_delta), 0) - coalesce(reservations.quantity, 0)
  ) <= variant_row.reorder_threshold as is_low_stock,
  max(movement.created_at) as latest_movement_at,
  coalesce(attributes.items, '[]'::jsonb) as attributes,
  coalesce(reservations.quantity, 0)::integer as reserved_quantity,
  (
    coalesce(sum(movement.quantity_delta), 0) - coalesce(reservations.quantity, 0)
  )::integer as available_quantity
from public.product_variants as variant_row
join public.products as product_row on product_row.id = variant_row.product_id
left join public.inventory_movements as movement on movement.variant_id = variant_row.id
left join lateral (
  select coalesce(sum(order_item.quantity), 0)::bigint as quantity
  from public.apparel_order_items as order_item
  join public.apparel_orders as order_row on order_row.id = order_item.order_id
  where order_item.variant_id = variant_row.id
    and order_row.status in ('pending_payment', 'paid', 'packed')
) as reservations on true
left join lateral (
  select jsonb_agg(
    jsonb_build_object('name', attribute.name, 'value', attribute.value)
    order by attribute.position
  ) as items
  from public.product_attributes as attribute
  where attribute.variant_id = variant_row.id
) as attributes on true
group by
  variant_row.id,
  product_row.id,
  product_row.name,
  product_row.status,
  product_row.archived_at,
  variant_row.sku,
  variant_row.is_active,
  variant_row.reorder_threshold,
  attributes.items,
  reservations.quantity;

create or replace function public.list_admin_apparel_inventory(
  p_actor_user_id uuid,
  p_search text default '',
  p_availability text default 'all',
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
  all_count integer;
  low_stock_count integer;
  out_of_stock_count integer;
begin
  if not public.apparel_actor_has_permission(p_actor_user_id, 'apparel.inventory.read') then
    raise exception 'Inventory read permission is required.' using errcode = '42501';
  end if;
  if length(search_term) > 100 or p_availability is null or
     p_availability not in ('all', 'low_stock', 'out_of_stock', 'in_stock') or
     p_page is null or p_page < 1 or p_page > 100000 or
     p_limit is null or p_limit < 1 or p_limit > 100 then
    raise exception 'Inventory filters are invalid.' using errcode = '22023';
  end if;

  select
    count(*)::integer,
    (count(*) filter (where available_quantity <= reorder_threshold))::integer,
    (count(*) filter (where available_quantity = 0))::integer
  into all_count, low_stock_count, out_of_stock_count
  from public.product_inventory_balances;

  select count(*)::integer into total_count
  from public.product_inventory_balances as inventory
  where (
    search_term = ''
    or pg_catalog.strpos(lower(inventory.product_name || ' ' || inventory.sku), search_term) > 0
  )
  and (
    p_availability = 'all'
    or (p_availability = 'low_stock' and inventory.available_quantity <= inventory.reorder_threshold)
    or (p_availability = 'out_of_stock' and inventory.available_quantity = 0)
    or (p_availability = 'in_stock' and inventory.available_quantity > 0)
  );

  select coalesce(jsonb_agg(to_jsonb(inventory) order by inventory.product_name, inventory.sku), '[]'::jsonb)
  into item_rows
  from (
    select *
    from public.product_inventory_balances as inventory
    where (
      search_term = ''
      or pg_catalog.strpos(lower(inventory.product_name || ' ' || inventory.sku), search_term) > 0
    )
    and (
      p_availability = 'all'
      or (p_availability = 'low_stock' and inventory.available_quantity <= inventory.reorder_threshold)
      or (p_availability = 'out_of_stock' and inventory.available_quantity = 0)
      or (p_availability = 'in_stock' and inventory.available_quantity > 0)
    )
    order by inventory.product_name, inventory.sku
    limit p_limit
    offset (p_page - 1) * p_limit
  ) as inventory;

  return jsonb_build_object(
    'items', item_rows,
    'meta', jsonb_build_object(
      'page', p_page,
      'limit', p_limit,
      'total', total_count,
      'pages', case when total_count = 0 then 0 else ceil(total_count::numeric / p_limit)::integer end
    ),
    'summary', jsonb_build_object(
      'variants', all_count,
      'lowStock', low_stock_count,
      'outOfStock', out_of_stock_count
    )
  );
end
$$;

create function public.reject_apparel_order_history_mutation()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'Apparel order history is immutable.';
end
$$;

create trigger apparel_order_items_append_only
  before update or delete on public.apparel_order_items
  for each row execute function public.reject_apparel_order_history_mutation();
create trigger apparel_order_events_append_only
  before update or delete on public.apparel_order_events
  for each row execute function public.reject_apparel_order_history_mutation();
create trigger apparel_return_items_append_only
  before update or delete on public.apparel_return_items
  for each row execute function public.reject_apparel_order_history_mutation();

alter table public.apparel_orders enable row level security;
alter table public.apparel_order_items enable row level security;
alter table public.apparel_order_events enable row level security;
alter table public.apparel_returns enable row level security;
alter table public.apparel_return_items enable row level security;

revoke all on public.apparel_orders, public.apparel_order_items, public.apparel_order_events,
  public.apparel_returns, public.apparel_return_items from anon, authenticated;
grant select, insert, update, delete on public.apparel_orders, public.apparel_order_items,
  public.apparel_order_events, public.apparel_returns, public.apparel_return_items to service_role;
grant usage, select on sequence public.apparel_order_number_seq,
  public.apparel_return_number_seq to service_role;

create function public.list_admin_apparel_order_options(p_actor_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  item_rows jsonb;
begin
  if not (
    public.apparel_actor_has_permission(p_actor_user_id, 'apparel.orders.read')
    or public.apparel_actor_has_permission(p_actor_user_id, 'apparel.orders.write')
  ) then
    raise exception 'Order read permission is required.' using errcode = '42501';
  end if;

  select coalesce(jsonb_agg(to_jsonb(options) order by options.product_name, options.sku), '[]'::jsonb)
  into item_rows
  from (
    select
      variant.id as variant_id,
      product.name as product_name,
      variant.sku,
      price.amount_minor as unit_price_minor,
      coalesce(stock.quantity_on_hand, 0)::integer as quantity_on_hand,
      coalesce(reservations.quantity, 0)::integer as reserved_quantity,
      (coalesce(stock.quantity_on_hand, 0) - coalesce(reservations.quantity, 0))::integer as available_quantity,
      coalesce(attributes.items, '[]'::jsonb) as attributes
    from public.product_variants as variant
    join public.products as product on product.id = variant.product_id
    join public.product_prices as price
      on price.variant_id = variant.id and price.price_type = 'base'
    left join lateral (
      select sum(movement.quantity_delta)::bigint as quantity_on_hand
      from public.inventory_movements as movement
      where movement.variant_id = variant.id
    ) as stock on true
    left join lateral (
      select sum(order_item.quantity)::bigint as quantity
      from public.apparel_order_items as order_item
      join public.apparel_orders as order_row on order_row.id = order_item.order_id
      where order_item.variant_id = variant.id
        and order_row.status in ('pending_payment', 'paid', 'packed')
    ) as reservations on true
    left join lateral (
      select jsonb_agg(
        jsonb_build_object('name', attribute.name, 'value', attribute.value)
        order by attribute.position
      ) as items
      from public.product_attributes as attribute
      where attribute.variant_id = variant.id
    ) as attributes on true
    where product.status = 'published'
      and product.archived_at is null
      and variant.is_active
  ) as options;

  return jsonb_build_object('items', item_rows);
end
$$;

create function public.list_admin_apparel_orders(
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
  if p_status is null or p_status not in ('all', 'pending_payment', 'paid', 'packed', 'shipped', 'delivered', 'cancelled', 'returned')
    or length(search_term) > 100 or p_page is null or p_page < 1 or p_page > 100000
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

  select coalesce(jsonb_agg(to_jsonb(order_list) order by order_list.created_at desc, order_list.id desc), '[]'::jsonb)
  into item_rows
  from (
    select order_row.id, order_row.order_number, order_row.customer_name,
      order_row.customer_phone, order_row.status, order_row.subtotal_minor,
      order_row.currency, order_row.created_at,
      (select count(*)::integer from public.apparel_order_items as line where line.order_id = order_row.id) as item_count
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
      'pages', case when total_count = 0 then 0 else ceil(total_count::numeric / p_limit)::integer end
    )
  );
end
$$;

create function public.get_admin_apparel_order(p_actor_user_id uuid, p_order_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  order_row public.apparel_orders;
  item_rows jsonb;
  event_rows jsonb;
  return_rows jsonb;
begin
  if not (
    public.apparel_actor_has_permission(p_actor_user_id, 'apparel.orders.read')
    or public.apparel_actor_has_permission(p_actor_user_id, 'apparel.orders.write')
    or public.apparel_actor_has_permission(p_actor_user_id, 'apparel.returns.manage')
  ) then
    raise exception 'Order read permission is required.' using errcode = '42501';
  end if;

  select * into order_row from public.apparel_orders where id = p_order_id;
  if not found then
    raise exception 'Apparel order not found.' using errcode = 'P0002';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', line.id,
    'variantId', line.variant_id,
    'productName', line.product_name,
    'sku', line.sku,
    'attributes', line.attributes,
    'unitPriceMinor', line.unit_price_minor,
    'quantity', line.quantity,
    'lineTotalMinor', line.line_total_minor
  ) order by line.created_at, line.id), '[]'::jsonb)
  into item_rows
  from public.apparel_order_items as line
  where line.order_id = p_order_id;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', event.id,
    'actorUserId', event.actor_user_id,
    'action', event.action,
    'previousStatus', event.previous_status,
    'nextStatus', event.next_status,
    'note', event.note,
    'reference', event.reference,
    'createdAt', event.created_at
  ) order by event.created_at desc, event.id desc), '[]'::jsonb)
  into event_rows
  from public.apparel_order_events as event
  where event.order_id = p_order_id;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', return_row.id,
    'returnNumber', return_row.return_number,
    'status', return_row.status,
    'reason', return_row.reason,
    'decisionNote', return_row.decision_note,
    'createdAt', return_row.created_at,
    'resolvedAt', return_row.resolved_at,
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'orderItemId', return_item.order_item_id,
        'productName', order_line.product_name,
        'sku', order_line.sku,
        'quantity', return_item.quantity
      ) order by order_line.product_name, order_line.sku)
      from public.apparel_return_items as return_item
      join public.apparel_order_items as order_line on order_line.id = return_item.order_item_id
      where return_item.return_id = return_row.id
    ), '[]'::jsonb)
  ) order by return_row.created_at desc), '[]'::jsonb)
  into return_rows
  from public.apparel_returns as return_row
  where return_row.order_id = p_order_id;

  return jsonb_build_object(
    'order', to_jsonb(order_row),
    'items', item_rows,
    'events', event_rows,
    'returns', return_rows
  );
end
$$;

create function public.create_admin_apparel_order(
  p_actor_user_id uuid,
  p_order jsonb,
  p_request_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  existing_order_id uuid;
  order_id uuid;
  order_number text;
  item jsonb;
  item_snapshot jsonb;
  item_snapshots jsonb := '[]'::jsonb;
  selected_variant_id uuid;
  item_quantity integer;
  variant_snapshot record;
  unit_price bigint;
  line_total bigint;
  stock_on_hand bigint;
  reserved_quantity bigint;
  order_total numeric := 0;
  attribute_rows jsonb;
begin
  if not public.apparel_actor_has_permission(p_actor_user_id, 'apparel.orders.write') then
    raise exception 'Order write permission is required.' using errcode = '42501';
  end if;
  if p_order is null or jsonb_typeof(p_order) is distinct from 'object' then
    raise exception 'Order details are invalid.' using errcode = '22023';
  end if;
  if jsonb_typeof(p_order->'items') is distinct from 'array' then
    raise exception 'Order items are invalid.' using errcode = '22023';
  end if;
  if jsonb_array_length(p_order->'items') not between 1 and 30
    or length(btrim(coalesce(p_order->>'customerName', ''))) not between 1 and 160
    or length(btrim(coalesce(p_order->>'customerPhone', ''))) not between 7 and 32
    or length(btrim(coalesce(p_order->>'deliveryAddress', ''))) not between 1 and 1000
    or length(coalesce(p_order->>'deliveryNotes', '')) > 500 then
    raise exception 'Order details are invalid.' using errcode = '22023';
  end if;
  if nullif(btrim(coalesce(p_order->>'customerEmail', '')), '') is not null
    and length(btrim(p_order->>'customerEmail')) > 254 then
    raise exception 'Order email is invalid.' using errcode = '22023';
  end if;
  if exists (
    select 1
    from jsonb_array_elements(p_order->'items') as line(value)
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
    raise exception 'Order items are invalid.' using errcode = '22023';
  end if;
  if (
    select count(*) <> count(distinct value->>'variantId')
    from jsonb_array_elements(p_order->'items')
  ) then
    raise exception 'An order can contain each variant only once.' using errcode = '22023';
  end if;

  if p_request_id is not null then
    if p_request_id !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
      raise exception 'Order request ID is invalid.' using errcode = '22023';
    end if;
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_request_id, 0));
    select id into existing_order_id
    from public.apparel_orders
    where request_id = p_request_id;
    if found then
      return public.get_admin_apparel_order(p_actor_user_id, existing_order_id);
    end if;
  end if;

  for item in
    select value
    from jsonb_array_elements(p_order->'items')
    order by value->>'variantId'
  loop
    selected_variant_id := (item->>'variantId')::uuid;
    item_quantity := (item->>'quantity')::integer;

    select variant.id, variant.sku, variant.is_active, product.name as product_name,
      product.status as product_status, product.archived_at
    into variant_snapshot
    from public.product_variants as variant
    join public.products as product on product.id = variant.product_id
    where variant.id = selected_variant_id
    for update of variant;
    if not found then
      raise exception 'A selected product variant is unavailable.' using errcode = 'P0002';
    end if;
    if not variant_snapshot.is_active or variant_snapshot.product_status <> 'published' or
      variant_snapshot.archived_at is not null then
      raise exception 'A selected product variant is unavailable.' using errcode = 'P0002';
    end if;

    select amount_minor into unit_price
    from public.product_prices as price
    where price.variant_id = selected_variant_id and price.price_type = 'base';
    if not found then
      raise exception 'A selected product variant has no active price.' using errcode = 'P0002';
    end if;
    if unit_price not between 0 and 100000000000 then
      raise exception 'A selected product price exceeds the supported order limit.' using errcode = '22023';
    end if;

    select coalesce(sum(movement.quantity_delta), 0)
    into stock_on_hand
    from public.inventory_movements as movement
    where movement.variant_id = selected_variant_id;
    select coalesce(sum(order_item.quantity), 0)
    into reserved_quantity
    from public.apparel_order_items as order_item
    join public.apparel_orders as active_order on active_order.id = order_item.order_id
    where order_item.variant_id = selected_variant_id
      and active_order.status in ('pending_payment', 'paid', 'packed');
    if stock_on_hand - reserved_quantity < item_quantity then
      raise exception 'Insufficient available stock for a selected variant.' using errcode = 'P0001';
    end if;

    select coalesce(jsonb_agg(
      jsonb_build_object('name', attribute.name, 'value', attribute.value)
      order by attribute.position
    ), '[]'::jsonb)
    into attribute_rows
    from public.product_attributes as attribute
    where attribute.variant_id = selected_variant_id;

    if unit_price::numeric * item_quantity > 100000000000 then
      raise exception 'Order line total exceeds the supported limit.' using errcode = '22023';
    end if;
    line_total := (unit_price::numeric * item_quantity)::bigint;
    order_total := order_total + line_total;
    if order_total > 100000000000 then
      raise exception 'Order total exceeds the supported limit.' using errcode = '22023';
    end if;
    item_snapshot := jsonb_build_object(
      'variantId', selected_variant_id,
      'productName', variant_snapshot.product_name,
      'sku', variant_snapshot.sku,
      'attributes', attribute_rows,
      'unitPriceMinor', unit_price,
      'quantity', item_quantity,
      'lineTotalMinor', line_total
    );
    item_snapshots := item_snapshots || jsonb_build_array(item_snapshot);
  end loop;

  order_number := 'RFA-' || pg_catalog.lpad(nextval('public.apparel_order_number_seq')::text, 7, '0');
  insert into public.apparel_orders (
    order_number, customer_name, customer_phone, customer_email, delivery_address,
    delivery_notes, subtotal_minor, created_by, request_id
  ) values (
    order_number,
    btrim(p_order->>'customerName'),
    btrim(p_order->>'customerPhone'),
    nullif(btrim(coalesce(p_order->>'customerEmail', '')), ''),
    btrim(p_order->>'deliveryAddress'),
    btrim(coalesce(p_order->>'deliveryNotes', '')),
    order_total::bigint,
    p_actor_user_id,
    p_request_id
  )
  returning id into order_id;

  for item_snapshot in select value from jsonb_array_elements(item_snapshots)
  loop
    insert into public.apparel_order_items (
      order_id, variant_id, product_name, sku, attributes,
      unit_price_minor, quantity, line_total_minor
    ) values (
      order_id,
      (item_snapshot->>'variantId')::uuid,
      item_snapshot->>'productName',
      item_snapshot->>'sku',
      item_snapshot->'attributes',
      (item_snapshot->>'unitPriceMinor')::bigint,
      (item_snapshot->>'quantity')::integer,
      (item_snapshot->>'lineTotalMinor')::bigint
    );
  end loop;

  insert into public.apparel_order_events (
    order_id, actor_user_id, action, next_status, note, request_id
  ) values (
    order_id, p_actor_user_id, 'order_created', 'pending_payment',
    'Manual order created; inventory reserved.', p_request_id
  );

  insert into public.audit_logs (
    actor_user_id, action, entity_type, entity_id, after_data, request_id
  ) values (
    p_actor_user_id, 'apparel.order.created', 'apparel_order', order_id::text,
    jsonb_build_object('orderNumber', order_number, 'subtotalMinor', order_total, 'items', item_snapshots),
    p_request_id
  );

  return public.get_admin_apparel_order(p_actor_user_id, order_id);
end
$$;

create function public.transition_admin_apparel_order(
  p_actor_user_id uuid,
  p_order_id uuid,
  p_action text,
  p_note text default '',
  p_reference text default null,
  p_request_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  order_row public.apparel_orders;
  next_status text;
  line record;
  before_data jsonb;
begin
  if not public.apparel_actor_has_permission(p_actor_user_id, 'apparel.orders.write') then
    raise exception 'Order write permission is required.' using errcode = '42501';
  end if;
  if p_action is null or p_action not in ('confirm_payment', 'pack', 'ship', 'deliver', 'cancel')
    or length(btrim(coalesce(p_note, ''))) > 500
    or length(btrim(coalesce(p_reference, ''))) > 120 then
    raise exception 'Order action details are invalid.' using errcode = '22023';
  end if;

  select * into order_row from public.apparel_orders where id = p_order_id for update;
  if not found then
    raise exception 'Apparel order not found.' using errcode = 'P0002';
  end if;
  before_data := to_jsonb(order_row);

  if p_action = 'confirm_payment' then
    if length(btrim(coalesce(p_reference, ''))) not between 1 and 120 or
      length(btrim(coalesce(p_note, ''))) not between 1 and 500 then
      raise exception 'Manual payment confirmation requires a receipt reference and reason.' using errcode = '22023';
    end if;
    if order_row.status <> 'pending_payment' then
      raise exception 'Only pending orders can be marked paid.' using errcode = 'P0001';
    end if;
    next_status := 'paid';
    update public.apparel_orders
    set status = next_status, payment_reference = btrim(p_reference),
      payment_confirmed_by = p_actor_user_id, payment_confirmed_at = now(), updated_at = now()
    where id = p_order_id;
  elsif p_action = 'pack' then
    if order_row.status <> 'paid' then
      raise exception 'Only paid orders can be packed.' using errcode = 'P0001';
    end if;
    next_status := 'packed';
    update public.apparel_orders set status = next_status, updated_at = now() where id = p_order_id;
  elsif p_action = 'ship' then
    if length(btrim(coalesce(p_reference, ''))) not between 1 and 120 then
      raise exception 'A tracking or delivery reference is required.' using errcode = '22023';
    end if;
    if order_row.status <> 'packed' then
      raise exception 'Only packed orders can be shipped.' using errcode = 'P0001';
    end if;
    if not public.apparel_actor_has_permission(p_actor_user_id, 'apparel.inventory.write') then
      raise exception 'Inventory write permission is required to fulfil an order.' using errcode = '42501';
    end if;
    next_status := 'shipped';
    update public.apparel_orders
    set status = next_status, tracking_reference = btrim(p_reference), updated_at = now()
    where id = p_order_id;
    for line in
      select id, variant_id, sku, quantity
      from public.apparel_order_items
      where order_id = p_order_id
      order by variant_id
    loop
      perform 1 from public.product_variants where id = line.variant_id for update;
      insert into public.inventory_movements (
        variant_id, movement_type, quantity_delta, note, actor_user_id, request_id
      ) values (
        line.variant_id, 'sold', -line.quantity,
        'Order ' || order_row.order_number || ' shipped (' || line.sku || ')',
        p_actor_user_id, p_request_id
      );
    end loop;
  elsif p_action = 'deliver' then
    if order_row.status <> 'shipped' then
      raise exception 'Only shipped orders can be marked delivered.' using errcode = 'P0001';
    end if;
    next_status := 'delivered';
    update public.apparel_orders set status = next_status, updated_at = now() where id = p_order_id;
  else
    if length(btrim(coalesce(p_note, ''))) not between 1 and 500 then
      raise exception 'A cancellation reason is required.' using errcode = '22023';
    end if;
    if order_row.status not in ('pending_payment', 'paid') then
      raise exception 'Only unpaid or paid orders can be cancelled.' using errcode = 'P0001';
    end if;
    if order_row.status = 'paid' and length(btrim(coalesce(p_reference, ''))) not between 1 and 120 then
      raise exception 'A manual refund reference is required when cancelling a paid order.' using errcode = '22023';
    end if;
    next_status := 'cancelled';
    update public.apparel_orders
    set status = next_status,
      refund_reference = case when order_row.status = 'paid' then btrim(p_reference) else null end,
      updated_at = now()
    where id = p_order_id;
  end if;

  insert into public.apparel_order_events (
    order_id, actor_user_id, action, previous_status, next_status, note, reference, request_id
  ) values (
    p_order_id, p_actor_user_id, p_action, order_row.status, next_status,
    btrim(coalesce(p_note, '')), nullif(btrim(coalesce(p_reference, '')), ''), p_request_id
  );
  insert into public.audit_logs (
    actor_user_id, action, entity_type, entity_id, before_data, after_data, request_id
  ) values (
    p_actor_user_id, 'apparel.order.' || p_action, 'apparel_order', p_order_id::text,
    before_data,
    jsonb_build_object(
      'status', next_status,
      'reference', nullif(btrim(coalesce(p_reference, '')), ''),
      'note', btrim(coalesce(p_note, ''))
    ),
    p_request_id
  );

  return public.get_admin_apparel_order(p_actor_user_id, p_order_id);
end
$$;

create function public.create_admin_apparel_return(
  p_actor_user_id uuid,
  p_order_id uuid,
  p_return jsonb,
  p_request_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  order_row public.apparel_orders;
  existing_order_id uuid;
  return_id uuid;
  return_number text;
  line jsonb;
  order_item_id uuid;
  item_quantity integer;
  order_item public.apparel_order_items;
  already_reserved integer;
begin
  if not public.apparel_actor_has_permission(p_actor_user_id, 'apparel.returns.manage') then
    raise exception 'Return management permission is required.' using errcode = '42501';
  end if;
  if p_return is null or jsonb_typeof(p_return) is distinct from 'object' then
    raise exception 'Return details are invalid.' using errcode = '22023';
  end if;
  if jsonb_typeof(p_return->'items') is distinct from 'array' then
    raise exception 'Return items are invalid.' using errcode = '22023';
  end if;
  if jsonb_array_length(p_return->'items') not between 1 and 30
    or length(btrim(coalesce(p_return->>'reason', ''))) not between 1 and 500 then
    raise exception 'Return details are invalid.' using errcode = '22023';
  end if;
  if exists (
    select 1
    from jsonb_array_elements(p_return->'items') as line(value)
    where jsonb_typeof(line.value->'orderItemId') is distinct from 'string'
      or (line.value->>'orderItemId') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
      or jsonb_typeof(line.value->'quantity') is distinct from 'number'
      or (line.value->>'quantity') !~ '^[1-9][0-9]{0,2}$'
      or case
        when (line.value->>'quantity') ~ '^[1-9][0-9]{0,2}$'
          then (line.value->>'quantity')::integer not between 1 and 100
        else true
      end
  ) then
    raise exception 'Return items are invalid.' using errcode = '22023';
  end if;
  if (
    select count(*) <> count(distinct value->>'orderItemId')
    from jsonb_array_elements(p_return->'items')
  ) then
    raise exception 'A return can contain each order item only once.' using errcode = '22023';
  end if;
  if p_request_id is not null then
    if p_request_id !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
      raise exception 'Return request ID is invalid.' using errcode = '22023';
    end if;
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_request_id, 0));
    select order_id into existing_order_id from public.apparel_returns where request_id = p_request_id;
    if found then
      if existing_order_id <> p_order_id then
        raise exception 'Return request ID is already in use.' using errcode = 'P0001';
      end if;
      return public.get_admin_apparel_order(p_actor_user_id, p_order_id);
    end if;
  end if;

  select * into order_row from public.apparel_orders where id = p_order_id for update;
  if not found then
    raise exception 'Apparel order not found.' using errcode = 'P0002';
  end if;
  if order_row.status <> 'delivered' then
    raise exception 'Returns can only be opened for delivered orders.' using errcode = 'P0001';
  end if;

  for line in select value from jsonb_array_elements(p_return->'items') loop
    order_item_id := (line->>'orderItemId')::uuid;
    item_quantity := (line->>'quantity')::integer;
    select * into order_item from public.apparel_order_items
    where id = order_item_id and order_id = p_order_id;
    if not found then
      raise exception 'A selected order item was not found.' using errcode = 'P0002';
    end if;
    select coalesce(sum(return_item.quantity), 0)::integer
    into already_reserved
    from public.apparel_return_items as return_item
    join public.apparel_returns as return_row on return_row.id = return_item.return_id
    where return_item.order_item_id = order_item_id
      and return_row.status in ('pending', 'approved');
    if already_reserved + item_quantity > order_item.quantity then
      raise exception 'Return quantity exceeds the unreturned quantity.' using errcode = 'P0001';
    end if;
  end loop;

  return_number := 'RET-' || pg_catalog.lpad(nextval('public.apparel_return_number_seq')::text, 7, '0');
  insert into public.apparel_returns (
    return_number, order_id, reason, created_by, request_id
  ) values (
    return_number, p_order_id, btrim(p_return->>'reason'), p_actor_user_id, p_request_id
  )
  returning id into return_id;

  for line in select value from jsonb_array_elements(p_return->'items') loop
    insert into public.apparel_return_items (return_id, order_item_id, quantity)
    values (return_id, (line->>'orderItemId')::uuid, (line->>'quantity')::integer);
  end loop;

  insert into public.apparel_order_events (
    order_id, actor_user_id, action, previous_status, next_status, note, reference, request_id
  ) values (
    p_order_id, p_actor_user_id, 'return_requested', order_row.status, order_row.status,
    btrim(p_return->>'reason'), return_number, p_request_id
  );
  insert into public.audit_logs (
    actor_user_id, action, entity_type, entity_id, after_data, request_id
  ) values (
    p_actor_user_id, 'apparel.return.requested', 'apparel_return', return_id::text,
    jsonb_build_object(
      'orderId', p_order_id,
      'orderNumber', order_row.order_number,
      'reason', p_return->>'reason',
      'items', p_return->'items'
    ),
    p_request_id
  );

  return public.get_admin_apparel_order(p_actor_user_id, p_order_id);
end
$$;

create function public.review_admin_apparel_return(
  p_actor_user_id uuid,
  p_return_id uuid,
  p_decision text,
  p_decision_note text,
  p_request_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  return_row public.apparel_returns;
  order_row public.apparel_orders;
  line record;
  before_data jsonb;
  all_items_returned boolean;
begin
  if not public.apparel_actor_has_permission(p_actor_user_id, 'apparel.returns.manage') then
    raise exception 'Return management permission is required.' using errcode = '42501';
  end if;
  if p_decision is null or p_decision not in ('approve', 'reject')
    or length(btrim(coalesce(p_decision_note, ''))) not between 1 and 500 then
    raise exception 'Return decision details are invalid.' using errcode = '22023';
  end if;

  select * into return_row from public.apparel_returns where id = p_return_id for update;
  if not found then
    raise exception 'Apparel return not found.' using errcode = 'P0002';
  end if;
  if return_row.status <> 'pending' then
    raise exception 'This return has already been reviewed.' using errcode = 'P0001';
  end if;
  select * into order_row from public.apparel_orders where id = return_row.order_id for update;
  if not found then
    raise exception 'Apparel order not found.' using errcode = 'P0002';
  end if;

  if p_decision = 'approve' then
    if not public.apparel_actor_has_permission(p_actor_user_id, 'apparel.inventory.write') then
      raise exception 'Inventory write permission is required to approve a return.' using errcode = '42501';
    end if;
    for line in
      select return_item.order_item_id, return_item.quantity,
        order_item.variant_id, order_item.sku
      from public.apparel_return_items as return_item
      join public.apparel_order_items as order_item on order_item.id = return_item.order_item_id
      where return_item.return_id = p_return_id
      order by order_item.variant_id
    loop
      perform 1 from public.product_variants where id = line.variant_id for update;
    end loop;
  end if;

  before_data := to_jsonb(return_row);
  update public.apparel_returns
  set status = case when p_decision = 'approve' then 'approved' else 'rejected' end,
    decision_note = btrim(p_decision_note),
    resolved_by = p_actor_user_id,
    resolved_at = now()
  where id = p_return_id;

  if p_decision = 'approve' then
    for line in
      select return_item.order_item_id, return_item.quantity,
        order_item.variant_id, order_item.sku
      from public.apparel_return_items as return_item
      join public.apparel_order_items as order_item on order_item.id = return_item.order_item_id
      where return_item.return_id = p_return_id
      order by order_item.variant_id
    loop
      insert into public.inventory_movements (
        variant_id, movement_type, quantity_delta, note, actor_user_id, request_id
      ) values (
        line.variant_id, 'returned', line.quantity,
        'Return ' || return_row.return_number || ' for ' || order_row.order_number || ' (' || line.sku || ')',
        p_actor_user_id, p_request_id
      );
    end loop;

    select bool_and(
      coalesce((
        select sum(return_item.quantity)
        from public.apparel_return_items as return_item
        join public.apparel_returns as approved_return on approved_return.id = return_item.return_id
        where return_item.order_item_id = order_item.id
          and approved_return.status = 'approved'
      ), 0) >= order_item.quantity
    )
    into all_items_returned
    from public.apparel_order_items as order_item
    where order_item.order_id = order_row.id;
    if all_items_returned then
      update public.apparel_orders set status = 'returned', updated_at = now()
      where id = order_row.id;
    end if;
  end if;

  insert into public.apparel_order_events (
    order_id, actor_user_id, action, previous_status, next_status, note, reference, request_id
  ) values (
    order_row.id, p_actor_user_id,
    case when p_decision = 'approve' then 'return_approved' else 'return_rejected' end,
    order_row.status,
    case when all_items_returned then 'returned' else order_row.status end,
    btrim(p_decision_note), return_row.return_number, p_request_id
  );
  insert into public.audit_logs (
    actor_user_id, action, entity_type, entity_id, before_data, after_data, request_id
  ) values (
    p_actor_user_id, 'apparel.return.' || p_decision, 'apparel_return', p_return_id::text,
    before_data,
    jsonb_build_object(
      'status', case when p_decision = 'approve' then 'approved' else 'rejected' end,
      'decisionNote', btrim(p_decision_note),
      'inventoryRestocked', p_decision = 'approve'
    ),
    p_request_id
  );

  return public.get_admin_apparel_order(p_actor_user_id, order_row.id);
end
$$;

create function public.prevent_apparel_inventory_oversell_from_reservations()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  stock_before bigint;
  reserved_quantity bigint;
begin
  if new.quantity_delta < 0 then
    select coalesce(sum(movement.quantity_delta), 0)
    into stock_before
    from public.inventory_movements as movement
    where movement.variant_id = new.variant_id;
    select coalesce(sum(order_item.quantity), 0)
    into reserved_quantity
    from public.apparel_order_items as order_item
    join public.apparel_orders as order_row on order_row.id = order_item.order_id
    where order_item.variant_id = new.variant_id
      and order_row.status in ('pending_payment', 'paid', 'packed');
    if stock_before + new.quantity_delta < reserved_quantity then
      raise exception 'The movement would consume stock reserved for active orders.' using errcode = 'P0001';
    end if;
  end if;
  return new;
end
$$;

create trigger inventory_movements_reservation_guard
  before insert on public.inventory_movements
  for each row execute function public.prevent_apparel_inventory_oversell_from_reservations();

revoke all on function public.reject_apparel_order_history_mutation() from public, anon, authenticated;
revoke all on function public.prevent_apparel_inventory_oversell_from_reservations() from public, anon, authenticated;
revoke all on function public.list_admin_apparel_order_options(uuid) from public, anon, authenticated;
revoke all on function public.list_admin_apparel_orders(uuid, text, text, integer, integer) from public, anon, authenticated;
revoke all on function public.get_admin_apparel_order(uuid, uuid) from public, anon, authenticated;
revoke all on function public.create_admin_apparel_order(uuid, jsonb, text) from public, anon, authenticated;
revoke all on function public.transition_admin_apparel_order(uuid, uuid, text, text, text, text) from public, anon, authenticated;
revoke all on function public.create_admin_apparel_return(uuid, uuid, jsonb, text) from public, anon, authenticated;
revoke all on function public.review_admin_apparel_return(uuid, uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.list_admin_apparel_order_options(uuid) to service_role;
grant execute on function public.list_admin_apparel_orders(uuid, text, text, integer, integer) to service_role;
grant execute on function public.get_admin_apparel_order(uuid, uuid) to service_role;
grant execute on function public.create_admin_apparel_order(uuid, jsonb, text) to service_role;
grant execute on function public.transition_admin_apparel_order(uuid, uuid, text, text, text, text) to service_role;
grant execute on function public.create_admin_apparel_return(uuid, uuid, jsonb, text) to service_role;
grant execute on function public.review_admin_apparel_return(uuid, uuid, text, text, text) to service_role;
