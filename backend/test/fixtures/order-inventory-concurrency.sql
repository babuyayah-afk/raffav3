do $$
declare
  actor_id constant uuid := '06100000-0000-4000-8000-000000000001';
  product_id constant uuid := '06100000-0000-4000-8000-000000000002';
  fixture_variant_id constant uuid := '06100000-0000-4000-8000-000000000003';
  current_stock bigint;
begin
  insert into auth.users (id)
  values (actor_id)
  on conflict (id) do nothing;

  insert into public.admin_profiles (id, display_name, role_key)
  values (actor_id, 'Local concurrency test actor', 'manager')
  on conflict (id) do nothing;

  insert into public.products (
    id, name, slug, description, status, published_at, search_text,
    created_by, updated_by
  ) values (
    product_id,
    'Local concurrency test product',
    'local-concurrency-test-product',
    'Disposable local-only fixture for the inventory concurrency acceptance test.',
    'published',
    now(),
    'local concurrency test product',
    actor_id,
    actor_id
  )
  on conflict (id) do nothing;

  insert into public.product_variants (id, product_id, sku, is_active)
  values (fixture_variant_id, product_id, 'S6-CONCURRENCY-LOCAL', true)
  on conflict (id) do nothing;

  insert into public.product_prices (variant_id, price_type, amount_minor, updated_by)
  values (fixture_variant_id, 'base', 1000, actor_id)
  on conflict (variant_id, price_type) do nothing;

  if not exists (
    select 1
    from public.inventory_movements
    where inventory_movements.variant_id = fixture_variant_id
      and movement_type = 'opening'
  ) then
    perform public.record_admin_apparel_inventory_movement(
      actor_id,
      fixture_variant_id,
      'opening',
      5,
      'Local-only concurrency acceptance fixture',
      'stage-six-concurrency-fixture'
    );
  end if;

  select coalesce(sum(quantity_delta), 0)
  into current_stock
  from public.inventory_movements
  where inventory_movements.variant_id = fixture_variant_id;

  if current_stock <> 5 then
    raise exception 'Concurrency fixture must have exactly five on-hand units; found %.', current_stock;
  end if;
end
$$;
