create table public.apparel_inventory_adjustment_batches (
  request_id uuid primary key,
  actor_user_id uuid references auth.users (id) on delete set null,
  payload_hash text not null,
  row_count integer not null check (row_count between 1 and 500),
  created_at timestamptz not null default now()
);

create table public.apparel_inventory_alerts (
  id uuid primary key default gen_random_uuid(),
  variant_id uuid not null references public.product_variants (id) on delete restrict,
  quantity_available integer not null,
  reorder_threshold integer not null,
  opened_at timestamptz not null default now(),
  resolved_at timestamptz
);

create unique index apparel_inventory_alerts_one_active_per_variant
  on public.apparel_inventory_alerts (variant_id)
  where resolved_at is null;
create index apparel_inventory_alerts_opened
  on public.apparel_inventory_alerts (opened_at desc)
  where resolved_at is null;

create table public.apparel_inventory_alert_email_outbox (
  alert_id uuid primary key references public.apparel_inventory_alerts (id) on delete restrict,
  attempts integer not null default 0 check (attempts between 0 and 8),
  next_attempt_at timestamptz not null default now(),
  sent_at timestamptz,
  last_error text
);

alter table public.apparel_inventory_adjustment_batches enable row level security;
alter table public.apparel_inventory_alerts enable row level security;
alter table public.apparel_inventory_alert_email_outbox enable row level security;
revoke all on public.apparel_inventory_adjustment_batches,
  public.apparel_inventory_alerts,
  public.apparel_inventory_alert_email_outbox
  from public, anon, authenticated, service_role;

create function public.preview_admin_apparel_inventory_adjustments(
  p_actor_user_id uuid,
  p_rows jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  input_row record;
  line_number integer;
  line_text text;
  sku_value text;
  delta_text text;
  delta_value bigint;
  note_value text;
  duplicate_count integer;
  variant_id uuid;
  stock_on_hand integer;
  reserved_quantity integer;
  threshold_value integer;
  error_message text;
  preview_items jsonb := '[]'::jsonb;
  valid_count integer := 0;
  row_count integer;
begin
  if not public.apparel_actor_has_permission(p_actor_user_id, 'apparel.inventory.write') then
    raise exception 'Inventory write permission is required.' using errcode = '42501';
  end if;
  if p_rows is null or jsonb_typeof(p_rows) is distinct from 'array' then
    raise exception 'Inventory adjustment rows must be an array.' using errcode = '22023';
  end if;
  row_count := jsonb_array_length(p_rows);
  if row_count < 1 or row_count > 500 then
    raise exception 'A bulk adjustment must contain 1 to 500 rows.' using errcode = '22023';
  end if;

  for input_row in
    select value, ordinality
    from jsonb_array_elements(p_rows) with ordinality
  loop
    line_text := input_row.value->>'line';
    line_number := case
      when line_text ~ '^[1-9][0-9]{0,5}$' then line_text::integer
      else input_row.ordinality::integer + 1
    end;
    sku_value := btrim(coalesce(input_row.value->>'sku', ''));
    delta_text := btrim(coalesce(input_row.value->>'quantityDelta', ''));
    note_value := btrim(coalesce(input_row.value->>'note', ''));
    delta_value := null;
    variant_id := null;
    stock_on_hand := null;
    reserved_quantity := null;
    threshold_value := null;
    error_message := null;

    if jsonb_typeof(input_row.value) is distinct from 'object' or
       sku_value !~ '^[A-Za-z0-9][A-Za-z0-9._/-]{0,119}$' then
      error_message := 'SKU is missing or invalid.';
    elsif delta_text !~ '^-?[0-9]{1,10}$' then
      error_message := 'Quantity delta must be a whole number.';
    else
      delta_value := delta_text::bigint;
      if delta_value = 0 or abs(delta_value) > 2000000000 then
        error_message := 'Quantity delta must be non-zero and within the supported limit.';
      elsif length(note_value) not between 1 and 500 then
        error_message := 'A reason of 1-500 characters is required.';
      else
        select count(*) into duplicate_count
        from jsonb_array_elements(p_rows) as other_row(value)
        where lower(btrim(coalesce(other_row.value->>'sku', ''))) = lower(sku_value);
        if duplicate_count > 1 then
          error_message := 'This SKU appears more than once in the file.';
        else
          select variant.id, balance.quantity_on_hand, balance.reserved_quantity,
            variant.reorder_threshold
          into variant_id, stock_on_hand, reserved_quantity, threshold_value
          from public.product_variants as variant
          join public.product_inventory_balances as balance
            on balance.variant_id = variant.id
          where lower(variant.sku) = lower(sku_value)
          limit 1;
          if not found then
            error_message := 'SKU was not found.';
          elsif stock_on_hand + delta_value < reserved_quantity then
            error_message := 'Adjustment would reduce stock below units reserved for orders.';
          elsif stock_on_hand + delta_value > 2000000000 then
            error_message := 'Resulting stock exceeds the supported limit.';
          end if;
        end if;
      end if;
    end if;

    if error_message is null then
      valid_count := valid_count + 1;
    end if;
    preview_items := preview_items || jsonb_build_array(jsonb_build_object(
      'line', line_number,
      'sku', sku_value,
      'variantId', variant_id,
      'quantityDelta', delta_value,
      'note', note_value,
      'quantityOnHand', stock_on_hand,
      'reservedQuantity', reserved_quantity,
      'resultingQuantity', case
        when stock_on_hand is null or delta_value is null then null
        else stock_on_hand + delta_value
      end,
      'reorderThreshold', threshold_value,
      'valid', error_message is null,
      'error', error_message
    ));
  end loop;

  return jsonb_build_object(
    'items', preview_items,
    'valid', valid_count = row_count,
    'total', row_count,
    'validCount', valid_count,
    'errorCount', row_count - valid_count
  );
end
$$;

create function public.record_admin_apparel_inventory_bulk_adjustments(
  p_actor_user_id uuid,
  p_rows jsonb,
  p_request_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  locked_variant_id uuid;
  preview_result jsonb;
  preview_item jsonb;
  batch_inserted uuid;
  existing_actor_id uuid;
  existing_payload_hash text;
  applied_count integer := 0;
  row_count integer;
begin
  if not public.apparel_actor_has_permission(p_actor_user_id, 'apparel.inventory.write') then
    raise exception 'Inventory write permission is required.' using errcode = '42501';
  end if;
  if p_request_id is null then
    raise exception 'A request ID is required for a bulk adjustment.' using errcode = '22023';
  end if;
  if p_rows is null or jsonb_typeof(p_rows) is distinct from 'array' then
    raise exception 'Inventory adjustment rows must be an array.' using errcode = '22023';
  end if;
  row_count := jsonb_array_length(p_rows);
  if row_count < 1 or row_count > 500 then
    raise exception 'A bulk adjustment must contain 1 to 500 rows.' using errcode = '22023';
  end if;

  insert into public.apparel_inventory_adjustment_batches (
    request_id, actor_user_id, payload_hash, row_count
  ) values (
    p_request_id, p_actor_user_id, md5(p_rows::text), row_count
  )
  on conflict (request_id) do nothing
  returning request_id into batch_inserted;
  if batch_inserted is null then
    select batch.actor_user_id, batch.payload_hash
    into existing_actor_id, existing_payload_hash
    from public.apparel_inventory_adjustment_batches as batch
    where batch.request_id = p_request_id;
    if existing_actor_id is distinct from p_actor_user_id
      or existing_payload_hash is distinct from md5(p_rows::text) then
      raise exception 'The request ID was already used for a different adjustment batch.'
        using errcode = '22023';
    end if;
    return jsonb_build_object(
      'requestId', p_request_id,
      'applied', 0,
      'replayed', true
    );
  end if;

  for locked_variant_id in
    select variant.id
    from public.product_variants as variant
    where lower(variant.sku) in (
      select distinct lower(btrim(coalesce(row_value.value->>'sku', '')))
      from jsonb_array_elements(p_rows) as row_value(value)
    )
    order by variant.id
    for update
  loop
    null;
  end loop;

  preview_result := public.preview_admin_apparel_inventory_adjustments(p_actor_user_id, p_rows);
  if not coalesce((preview_result->>'valid')::boolean, false) then
    raise exception 'One or more inventory adjustments are invalid.' using errcode = 'P0001';
  end if;

  for preview_item in
    select value from jsonb_array_elements(preview_result->'items')
  loop
    insert into public.inventory_movements (
      variant_id, movement_type, quantity_delta, note, actor_user_id, request_id
    ) values (
      (preview_item->>'variantId')::uuid,
      'adjusted',
      (preview_item->>'quantityDelta')::integer,
      preview_item->>'note',
      p_actor_user_id,
      p_request_id::text
    );

    insert into public.audit_logs (
      actor_user_id, action, entity_type, entity_id, before_data, after_data, request_id
    ) values (
      p_actor_user_id,
      'apparel.inventory.bulk_adjustment.recorded',
      'product_variant_inventory',
      preview_item->>'variantId',
      jsonb_build_object('quantityOnHand', preview_item->'quantityOnHand'),
      jsonb_build_object(
        'quantityOnHand', preview_item->'resultingQuantity',
        'quantityDelta', preview_item->'quantityDelta',
        'note', preview_item->'note',
        'batchRequestId', p_request_id,
        'csvLine', preview_item->'line'
      ),
      p_request_id::text
    );
    applied_count := applied_count + 1;
  end loop;

  return jsonb_build_object(
    'requestId', p_request_id,
    'applied', applied_count,
    'replayed', false
  );
end
$$;

create function public.list_admin_apparel_inventory_alerts(p_actor_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  alert_items jsonb;
begin
  if not public.apparel_actor_has_permission(p_actor_user_id, 'apparel.inventory.read') then
    raise exception 'Inventory read permission is required.' using errcode = '42501';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', alert.id,
    'variantId', alert.variant_id,
    'productName', product.name,
    'sku', variant.sku,
    'quantityAvailable', balance.available_quantity,
    'reorderThreshold', alert.reorder_threshold,
    'openedAt', alert.opened_at,
    'emailStatus', case
      when outbox.sent_at is not null then 'sent'
      when outbox.attempts >= 8 then 'failed'
      else 'pending'
    end,
    'emailAttempts', outbox.attempts,
    'emailError', outbox.last_error
  ) order by alert.opened_at desc), '[]'::jsonb)
  into alert_items
  from public.apparel_inventory_alerts as alert
  join public.product_variants as variant on variant.id = alert.variant_id
  join public.products as product on product.id = variant.product_id
  join public.product_inventory_balances as balance on balance.variant_id = variant.id
  left join public.apparel_inventory_alert_email_outbox as outbox on outbox.alert_id = alert.id
  where alert.resolved_at is null
    and balance.available_quantity <= balance.reorder_threshold;
  return jsonb_build_object('items', alert_items);
end
$$;

create function public.refresh_admin_apparel_inventory_alerts()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  created_count integer;
begin
  update public.apparel_inventory_alerts as alert
  set quantity_available = balance.available_quantity,
      reorder_threshold = balance.reorder_threshold
  from public.product_inventory_balances as balance
  where balance.variant_id = alert.variant_id
    and alert.resolved_at is null
    and balance.available_quantity <= balance.reorder_threshold;

  update public.apparel_inventory_alerts as alert
  set resolved_at = pg_catalog.now()
  where alert.resolved_at is null
    and not exists (
      select 1
      from public.product_inventory_balances as balance
      where balance.variant_id = alert.variant_id
        and balance.available_quantity <= balance.reorder_threshold
    );

  with new_alerts as (
    insert into public.apparel_inventory_alerts (
      variant_id, quantity_available, reorder_threshold
    )
    select balance.variant_id, balance.available_quantity, balance.reorder_threshold
    from public.product_inventory_balances as balance
    where balance.available_quantity <= balance.reorder_threshold
    on conflict (variant_id) where resolved_at is null do nothing
    returning id
  )
  insert into public.apparel_inventory_alert_email_outbox (alert_id)
  select id from new_alerts;
  get diagnostics created_count = row_count;
  return created_count;
end
$$;

create function public.list_pending_apparel_inventory_alert_emails()
returns table (
  alert_id uuid,
  product_name text,
  sku text,
  quantity_available integer,
  reorder_threshold integer,
  opened_at timestamptz,
  attempts integer
)
language sql
security definer
set search_path = ''
as $$
  with due as (
    select queue.alert_id
    from public.apparel_inventory_alert_email_outbox as queue
    where queue.sent_at is null
      and queue.attempts < 8
      and queue.next_attempt_at <= pg_catalog.now()
    order by queue.next_attempt_at, queue.alert_id
    limit 50
    for update skip locked
  ),
  claimed as (
    update public.apparel_inventory_alert_email_outbox as queue
    set next_attempt_at = pg_catalog.now() + interval '10 minutes'
    from due
    where queue.alert_id = due.alert_id
    returning queue.alert_id, queue.attempts
  )
  select alert.id, product.name, variant.sku, balance.available_quantity,
    alert.reorder_threshold, alert.opened_at, claimed.attempts
  from claimed
  join public.apparel_inventory_alerts as alert on alert.id = claimed.alert_id
  join public.product_variants as variant on variant.id = alert.variant_id
  join public.products as product on product.id = variant.product_id
  join public.product_inventory_balances as balance on balance.variant_id = variant.id
  order by alert.opened_at
$$;

create function public.mark_apparel_inventory_alert_email_sent(p_alert_id uuid)
returns boolean
language sql
security definer
set search_path = ''
as $$
  update public.apparel_inventory_alert_email_outbox
  set sent_at = pg_catalog.now(), last_error = null
  where alert_id = p_alert_id and sent_at is null
  returning true
$$;

create function public.retry_apparel_inventory_alert_email(
  p_alert_id uuid,
  p_error text,
  p_next_attempt_at timestamptz
)
returns boolean
language sql
security definer
set search_path = ''
as $$
  update public.apparel_inventory_alert_email_outbox
  set attempts = attempts + 1,
      next_attempt_at = p_next_attempt_at,
      last_error = left(coalesce(p_error, 'Email delivery failed.'), 500)
  where alert_id = p_alert_id and sent_at is null and attempts < 8
  returning true
$$;

revoke all on function public.preview_admin_apparel_inventory_adjustments(uuid, jsonb)
  from public, anon, authenticated;
revoke all on function public.record_admin_apparel_inventory_bulk_adjustments(uuid, jsonb, uuid)
  from public, anon, authenticated;
revoke all on function public.list_admin_apparel_inventory_alerts(uuid)
  from public, anon, authenticated;
revoke all on function public.refresh_admin_apparel_inventory_alerts()
  from public, anon, authenticated;
revoke all on function public.list_pending_apparel_inventory_alert_emails()
  from public, anon, authenticated;
revoke all on function public.mark_apparel_inventory_alert_email_sent(uuid)
  from public, anon, authenticated;
revoke all on function public.retry_apparel_inventory_alert_email(uuid, text, timestamptz)
  from public, anon, authenticated;

grant execute on function public.preview_admin_apparel_inventory_adjustments(uuid, jsonb)
  to service_role;
grant execute on function public.record_admin_apparel_inventory_bulk_adjustments(uuid, jsonb, uuid)
  to service_role;
grant execute on function public.list_admin_apparel_inventory_alerts(uuid)
  to service_role;
grant execute on function public.refresh_admin_apparel_inventory_alerts()
  to service_role;
grant execute on function public.list_pending_apparel_inventory_alert_emails()
  to service_role;
grant execute on function public.mark_apparel_inventory_alert_email_sent(uuid)
  to service_role;
grant execute on function public.retry_apparel_inventory_alert_email(uuid, text, timestamptz)
  to service_role;
