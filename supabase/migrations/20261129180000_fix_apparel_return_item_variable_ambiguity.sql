create or replace function public.create_admin_apparel_return(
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
  selected_order_item_id uuid;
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
    selected_order_item_id := (line->>'orderItemId')::uuid;
    item_quantity := (line->>'quantity')::integer;
    select * into order_item from public.apparel_order_items
    where id = selected_order_item_id and order_id = p_order_id;
    if not found then
      raise exception 'A selected order item was not found.' using errcode = 'P0002';
    end if;
    select coalesce(sum(return_item.quantity), 0)::integer
    into already_reserved
    from public.apparel_return_items as return_item
    join public.apparel_returns as return_row on return_row.id = return_item.return_id
    where return_item.order_item_id = selected_order_item_id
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
