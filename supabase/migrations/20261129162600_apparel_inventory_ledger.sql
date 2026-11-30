alter table public.product_variants
  add column reorder_threshold integer not null default 0
    check (reorder_threshold between 0 and 2000000000);

create table public.inventory_movements (
  id uuid primary key default gen_random_uuid(),
  variant_id uuid not null references public.product_variants (id) on delete restrict,
  movement_type text not null
    check (movement_type in ('opening', 'received', 'sold', 'returned', 'adjusted')),
  quantity_delta integer not null check (quantity_delta <> 0),
  note text not null check (length(btrim(note)) between 1 and 500),
  actor_user_id uuid references auth.users (id) on delete set null,
  request_id text,
  created_at timestamptz not null default now(),
  check (
    (movement_type in ('opening', 'received', 'returned') and quantity_delta > 0)
    or (movement_type = 'sold' and quantity_delta < 0)
    or movement_type = 'adjusted'
  )
);

create index inventory_movements_variant_created
  on public.inventory_movements (variant_id, created_at desc, id desc);
create index inventory_movements_created
  on public.inventory_movements (created_at desc);

create function public.reject_inventory_movement_mutation()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'Inventory movements are immutable.';
end
$$;

create trigger inventory_movements_append_only
  before update or delete on public.inventory_movements
  for each row execute function public.reject_inventory_movement_mutation();

create view public.product_inventory_balances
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
  coalesce(sum(movement.quantity_delta), 0) <= variant_row.reorder_threshold as is_low_stock,
  max(movement.created_at) as latest_movement_at,
  coalesce(attributes.items, '[]'::jsonb) as attributes
from public.product_variants as variant_row
join public.products as product_row on product_row.id = variant_row.product_id
left join public.inventory_movements as movement on movement.variant_id = variant_row.id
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
  attributes.items;

create function public.list_admin_apparel_inventory(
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
  if length(search_term) > 100 or
     p_availability not in ('all', 'low_stock', 'out_of_stock', 'in_stock') or
     p_page < 1 or p_page > 100000 or p_limit < 1 or p_limit > 100 then
    raise exception 'Inventory filters are invalid.' using errcode = '22023';
  end if;

  select
    count(*)::integer,
    (count(*) filter (where quantity_on_hand <= reorder_threshold))::integer,
    (count(*) filter (where quantity_on_hand = 0))::integer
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
    or (p_availability = 'low_stock' and inventory.quantity_on_hand <= inventory.reorder_threshold)
    or (p_availability = 'out_of_stock' and inventory.quantity_on_hand = 0)
    or (p_availability = 'in_stock' and inventory.quantity_on_hand > 0)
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
      or (p_availability = 'low_stock' and inventory.quantity_on_hand <= inventory.reorder_threshold)
      or (p_availability = 'out_of_stock' and inventory.quantity_on_hand = 0)
      or (p_availability = 'in_stock' and inventory.quantity_on_hand > 0)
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

create function public.record_admin_apparel_inventory_movement(
  p_actor_user_id uuid,
  p_variant_id uuid,
  p_movement_type text,
  p_quantity_delta integer,
  p_note text,
  p_request_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  variant_row public.product_variants;
  movement_row public.inventory_movements;
  stock_before bigint;
  stock_after bigint;
begin
  if not public.apparel_actor_has_permission(p_actor_user_id, 'apparel.inventory.write') then
    raise exception 'Inventory write permission is required.' using errcode = '42501';
  end if;
  if p_movement_type not in ('opening', 'received', 'sold', 'returned', 'adjusted') or
     p_quantity_delta = 0 or
     (p_movement_type in ('opening', 'received', 'returned') and p_quantity_delta < 1) or
     (p_movement_type = 'sold' and p_quantity_delta > -1) or
     p_quantity_delta not between -2000000000 and 2000000000 or
     length(btrim(coalesce(p_note, ''))) not between 1 and 500 then
    raise exception 'Inventory movement details are invalid.' using errcode = '22023';
  end if;

  select * into variant_row
  from public.product_variants as variant
  where variant.id = p_variant_id
  for update;
  if not found then
    raise exception 'Product variant not found.' using errcode = 'P0002';
  end if;

  if p_movement_type = 'opening' and exists (
    select 1
    from public.inventory_movements as movement
    where movement.variant_id = p_variant_id
      and movement.movement_type = 'opening'
  ) then
    raise exception 'Opening stock has already been recorded for this variant.' using errcode = 'P0001';
  end if;

  select coalesce(sum(movement.quantity_delta), 0)
  into stock_before
  from public.inventory_movements as movement
  where movement.variant_id = p_variant_id;
  stock_after := stock_before + p_quantity_delta;
  if stock_after < 0 then
    raise exception 'The movement would reduce stock below zero.' using errcode = 'P0001';
  end if;
  if stock_after > 2000000000 then
    raise exception 'The resulting stock exceeds the supported limit.' using errcode = '22023';
  end if;

  insert into public.inventory_movements (
    variant_id, movement_type, quantity_delta, note, actor_user_id, request_id
  ) values (
    p_variant_id, p_movement_type, p_quantity_delta, btrim(p_note),
    p_actor_user_id, p_request_id
  )
  returning * into movement_row;

  insert into public.audit_logs (
    actor_user_id, action, entity_type, entity_id, before_data, after_data, request_id
  ) values (
    p_actor_user_id,
    'apparel.inventory.movement.recorded',
    'product_variant_inventory',
    p_variant_id::text,
    jsonb_build_object('quantityOnHand', stock_before),
    jsonb_build_object(
      'quantityOnHand', stock_after,
      'movement', to_jsonb(movement_row)
    ),
    p_request_id
  );

  return jsonb_build_object(
    'movement', to_jsonb(movement_row),
    'quantityOnHand', stock_after,
    'reorderThreshold', variant_row.reorder_threshold,
    'isLowStock', stock_after <= variant_row.reorder_threshold
  );
end
$$;

create function public.set_admin_apparel_reorder_threshold(
  p_actor_user_id uuid,
  p_variant_id uuid,
  p_reorder_threshold integer,
  p_request_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  variant_row public.product_variants;
  stock_on_hand bigint;
begin
  if not public.apparel_actor_has_permission(p_actor_user_id, 'apparel.inventory.write') then
    raise exception 'Inventory write permission is required.' using errcode = '42501';
  end if;
  if p_reorder_threshold not between 0 and 2000000000 then
    raise exception 'Reorder threshold is invalid.' using errcode = '22023';
  end if;

  select * into variant_row
  from public.product_variants as variant
  where variant.id = p_variant_id
  for update;
  if not found then
    raise exception 'Product variant not found.' using errcode = 'P0002';
  end if;
  select coalesce(sum(movement.quantity_delta), 0)
  into stock_on_hand
  from public.inventory_movements as movement
  where movement.variant_id = p_variant_id;

  update public.product_variants as variant
  set reorder_threshold = p_reorder_threshold,
      updated_at = pg_catalog.now()
  where variant.id = p_variant_id;

  insert into public.audit_logs (
    actor_user_id, action, entity_type, entity_id, before_data, after_data, request_id
  ) values (
    p_actor_user_id,
    'apparel.inventory.reorder_threshold.updated',
    'product_variant_inventory',
    p_variant_id::text,
    jsonb_build_object(
      'reorderThreshold', variant_row.reorder_threshold,
      'quantityOnHand', stock_on_hand
    ),
    jsonb_build_object(
      'reorderThreshold', p_reorder_threshold,
      'quantityOnHand', stock_on_hand
    ),
    p_request_id
  );

  return jsonb_build_object(
    'variantId', p_variant_id,
    'reorderThreshold', p_reorder_threshold,
    'quantityOnHand', stock_on_hand,
    'isLowStock', stock_on_hand <= p_reorder_threshold
  );
end
$$;

create function public.reconcile_admin_apparel_inventory(
  p_actor_user_id uuid,
  p_variant_id uuid,
  p_counted_quantity integer,
  p_note text,
  p_request_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  variant_row public.product_variants;
  movement_row public.inventory_movements;
  stock_before bigint;
  difference bigint;
begin
  if not public.apparel_actor_has_permission(p_actor_user_id, 'apparel.inventory.write') then
    raise exception 'Inventory write permission is required.' using errcode = '42501';
  end if;
  if p_counted_quantity not between 0 and 2000000000 or
     length(btrim(coalesce(p_note, ''))) not between 1 and 500 then
    raise exception 'Inventory reconciliation details are invalid.' using errcode = '22023';
  end if;

  select * into variant_row
  from public.product_variants as variant
  where variant.id = p_variant_id
  for update;
  if not found then
    raise exception 'Product variant not found.' using errcode = 'P0002';
  end if;
  select coalesce(sum(movement.quantity_delta), 0)
  into stock_before
  from public.inventory_movements as movement
  where movement.variant_id = p_variant_id;
  difference := p_counted_quantity - stock_before;

  if difference <> 0 then
    insert into public.inventory_movements (
      variant_id, movement_type, quantity_delta, note, actor_user_id, request_id
    ) values (
      p_variant_id, 'adjusted', difference::integer, btrim(p_note),
      p_actor_user_id, p_request_id
    )
    returning * into movement_row;
  end if;

  insert into public.audit_logs (
    actor_user_id, action, entity_type, entity_id, before_data, after_data, request_id
  ) values (
    p_actor_user_id,
    'apparel.inventory.reconciled',
    'product_variant_inventory',
    p_variant_id::text,
    jsonb_build_object('quantityOnHand', stock_before),
    jsonb_build_object(
      'quantityOnHand', p_counted_quantity,
      'difference', difference,
      'movement', case when movement_row.id is null then null else to_jsonb(movement_row) end,
      'note', btrim(p_note)
    ),
    p_request_id
  );

  return jsonb_build_object(
    'variantId', p_variant_id,
    'quantityOnHand', p_counted_quantity,
    'difference', difference,
    'reorderThreshold', variant_row.reorder_threshold,
    'isLowStock', p_counted_quantity <= variant_row.reorder_threshold,
    'movement', case when movement_row.id is null then null else to_jsonb(movement_row) end
  );
end
$$;

alter table public.inventory_movements enable row level security;
revoke all on public.inventory_movements, public.product_inventory_balances
  from anon, authenticated;
grant select on public.inventory_movements, public.product_inventory_balances to service_role;

revoke all on function public.list_admin_apparel_inventory(uuid, text, text, integer, integer)
  from public, anon, authenticated;
revoke all on function public.record_admin_apparel_inventory_movement(uuid, uuid, text, integer, text, text)
  from public, anon, authenticated;
revoke all on function public.set_admin_apparel_reorder_threshold(uuid, uuid, integer, text)
  from public, anon, authenticated;
revoke all on function public.reconcile_admin_apparel_inventory(uuid, uuid, integer, text, text)
  from public, anon, authenticated;
grant execute on function public.list_admin_apparel_inventory(uuid, text, text, integer, integer)
  to service_role;
grant execute on function public.record_admin_apparel_inventory_movement(uuid, uuid, text, integer, text, text)
  to service_role;
grant execute on function public.set_admin_apparel_reorder_threshold(uuid, uuid, integer, text)
  to service_role;
grant execute on function public.reconcile_admin_apparel_inventory(uuid, uuid, integer, text, text)
  to service_role;
