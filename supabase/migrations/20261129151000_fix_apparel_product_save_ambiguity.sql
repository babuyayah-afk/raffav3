-- Qualify product-variant columns that share names with PL/pgSQL variables.
create or replace function public.save_admin_product(
  p_actor_user_id uuid,
  p_product jsonb,
  p_request_id text default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  saved_product public.products;
  existing_product public.products;
  variant jsonb;
  attribute record;
  category_id uuid;
  collection_id uuid;
  media jsonb;
  variant_id uuid;
  before_data jsonb;
  after_data jsonb;
  product_id uuid;
  next_status text;
  price_minor bigint;
  search_terms text;
  category_count integer;
  collection_count integer;
  active_variant_count integer;
  priced_variant_count integer;
begin
  if not public.apparel_actor_has_permission(p_actor_user_id, 'apparel.products.write') then
    raise exception 'Product write permission is required.' using errcode = '42501';
  end if;
  if p_product is null or jsonb_typeof(p_product) <> 'object' then
    raise exception 'Product fields are invalid.' using errcode = '22023';
  end if;
  if coalesce(jsonb_typeof(p_product->'variants'), '') <> 'array' then
    raise exception 'Product variants must be an array.' using errcode = '22023';
  end if;
  if jsonb_array_length(p_product->'variants') = 0 then
    raise exception 'Product fields are invalid.' using errcode = '22023';
  end if;

  next_status := p_product->>'status';
  if next_status is null or next_status not in ('draft', 'review', 'scheduled', 'published') then
    raise exception 'Product status is invalid.' using errcode = '22023';
  end if;
  if (next_status = 'scheduled') <> (p_product->>'scheduledAt' is not null) then
    raise exception 'Scheduled products require a publication date.' using errcode = '22023';
  end if;
  if exists (
    select 1
    from jsonb_array_elements(p_product->'variants') supplied_variant
    where supplied_variant ? 'priceMinor'
  ) and not public.apparel_actor_has_permission(p_actor_user_id, 'apparel.prices.write') then
    raise exception 'Product price permission is required.' using errcode = '42501';
  end if;

  if p_product ? 'id' and nullif(p_product->>'id', '') is not null then
    product_id := (p_product->>'id')::uuid;
    select * into existing_product
    from public.products product_row
    where product_row.id = product_id
    for update;
    if not found or existing_product.archived_at is not null then
      raise exception 'Product not found.' using errcode = 'P0002';
    end if;
    if not (
      (existing_product.status = next_status)
      or (existing_product.status = 'draft' and next_status in ('review', 'scheduled', 'published'))
      or (existing_product.status = 'review' and next_status in ('draft', 'scheduled', 'published'))
      or (existing_product.status = 'scheduled' and next_status in ('draft', 'published'))
      or (existing_product.status = 'published' and next_status = 'draft')
    ) then
      raise exception 'Product status transition is not allowed.' using errcode = '22023';
    end if;
    before_data := to_jsonb(existing_product);
    update public.products product_row
    set name = btrim(p_product->>'name'),
        slug = lower(btrim(p_product->>'slug')),
        description = btrim(coalesce(p_product->>'description', '')),
        status = next_status,
        scheduled_at = case when next_status = 'scheduled'
          then (p_product->>'scheduledAt')::timestamptz else null end,
        published_at = case
          when next_status = 'published' then coalesce(product_row.published_at, pg_catalog.now())
          when next_status = 'draft' then null
          else product_row.published_at
        end,
        updated_by = p_actor_user_id,
        updated_at = pg_catalog.now()
    where product_row.id = product_id
    returning product_row.* into saved_product;
  else
    insert into public.products (
      name, slug, description, status, scheduled_at, published_at,
      created_by, updated_by
    ) values (
      btrim(p_product->>'name'),
      lower(btrim(p_product->>'slug')),
      btrim(coalesce(p_product->>'description', '')),
      next_status,
      case when next_status = 'scheduled'
        then (p_product->>'scheduledAt')::timestamptz else null end,
      case when next_status = 'published' then pg_catalog.now() else null end,
      p_actor_user_id,
      p_actor_user_id
    )
    returning * into saved_product;
    product_id := saved_product.id;
  end if;

  update public.product_variants product_variant
  set is_active = false, updated_at = pg_catalog.now()
  where product_variant.product_id = saved_product.id;

  for variant in select value from jsonb_array_elements(p_product->'variants')
  loop
    if nullif(variant->>'id', '') is not null then
      variant_id := (variant->>'id')::uuid;
      update public.product_variants product_variant
      set sku = upper(btrim(variant->>'sku')),
          barcode = nullif(upper(btrim(coalesce(variant->>'barcode', ''))), ''),
          image_asset_id = nullif(variant->>'imageAssetId', '')::uuid,
          is_active = coalesce((variant->>'isActive')::boolean, true),
          updated_at = pg_catalog.now()
      where product_variant.id = variant_id
        and product_variant.product_id = saved_product.id;
      if not found then
        raise exception 'Product variant not found.' using errcode = 'P0002';
      end if;
    else
      insert into public.product_variants (
        product_id, sku, barcode, image_asset_id, is_active
      ) values (
        saved_product.id,
        upper(btrim(variant->>'sku')),
        nullif(upper(btrim(coalesce(variant->>'barcode', ''))), ''),
        nullif(variant->>'imageAssetId', '')::uuid,
        coalesce((variant->>'isActive')::boolean, true)
      )
      returning id into variant_id;
    end if;

    delete from public.product_attributes
    where public.product_attributes.variant_id = variant_id;
    if jsonb_typeof(variant->'attributes') = 'object' then
      for attribute in
        select key, value from jsonb_each_text(variant->'attributes')
      loop
        insert into public.product_attributes (variant_id, name, value, position)
        values (variant_id, btrim(attribute.key), btrim(attribute.value), 0);
      end loop;
    end if;

    if variant ? 'priceMinor' then
      price_minor := (variant->>'priceMinor')::bigint;
      insert into public.product_prices (
        variant_id, price_type, amount_minor, updated_by
      ) values (variant_id, 'base', price_minor, p_actor_user_id)
      on conflict (variant_id, price_type) do update set
        amount_minor = excluded.amount_minor,
        updated_by = excluded.updated_by,
        updated_at = pg_catalog.now();
    end if;
  end loop;

  select count(*) into category_count
  from jsonb_array_elements_text(coalesce(p_product->'categoryIds', '[]'::jsonb));
  if category_count <> (
    select count(*) from public.categories
    where id in (
      select value::uuid
      from jsonb_array_elements_text(coalesce(p_product->'categoryIds', '[]'::jsonb))
    ) and archived_at is null
  ) then
    raise exception 'One or more product categories are unavailable.' using errcode = '23503';
  end if;
  delete from public.product_categories
  where public.product_categories.product_id = saved_product.id;
  for category_id in
    select value::uuid
    from jsonb_array_elements_text(coalesce(p_product->'categoryIds', '[]'::jsonb))
  loop
    insert into public.product_categories (product_id, category_id)
    values (saved_product.id, category_id);
  end loop;

  select count(*) into collection_count
  from jsonb_array_elements_text(coalesce(p_product->'collectionIds', '[]'::jsonb));
  if collection_count <> (
    select count(*) from public.collections
    where id in (
      select value::uuid
      from jsonb_array_elements_text(coalesce(p_product->'collectionIds', '[]'::jsonb))
    ) and archived_at is null
  ) then
    raise exception 'One or more product collections are unavailable.' using errcode = '23503';
  end if;
  delete from public.product_collections
  where public.product_collections.product_id = saved_product.id;
  for collection_id in
    select value::uuid
    from jsonb_array_elements_text(coalesce(p_product->'collectionIds', '[]'::jsonb))
  loop
    insert into public.product_collections (product_id, collection_id)
    values (saved_product.id, collection_id);
  end loop;

  if jsonb_typeof(p_product->'media') = 'array' then
    delete from public.product_media
    where public.product_media.product_id = saved_product.id;
    for media in select value from jsonb_array_elements(p_product->'media')
    loop
      if nullif(media->>'variantId', '') is not null and not exists (
        select 1
        from public.product_variants product_variant
        where product_variant.id = (media->>'variantId')::uuid
          and product_variant.product_id = saved_product.id
      ) then
        raise exception 'Product image variant is unavailable.' using errcode = '23503';
      end if;
      insert into public.product_media (
        product_id, variant_id, asset_id, position, alt_text
      ) values (
        saved_product.id,
        nullif(media->>'variantId', '')::uuid,
        (media->>'assetId')::uuid,
        coalesce((media->>'position')::integer, 0),
        btrim(coalesce(media->>'altText', ''))
      );
    end loop;
  end if;
  delete from public.media_asset_usage
  where entity_type = 'product' and entity_id = saved_product.id;
  insert into public.media_asset_usage (asset_id, entity_type, entity_id)
  select distinct product_asset.asset_id, 'product', saved_product.id
  from (
    select product_media.asset_id
    from public.product_media
    where product_media.product_id = saved_product.id
    union
    select product_variant.image_asset_id
    from public.product_variants product_variant
    where product_variant.product_id = saved_product.id
      and product_variant.image_asset_id is not null
  ) product_asset
  on conflict do nothing;

  select pg_catalog.string_agg(term, ' ')
  into search_terms
  from (
    select saved_product.name as term
    union all
    select saved_product.description
    union all
    select variant_record.sku
    from public.product_variants variant_record
    where variant_record.product_id = saved_product.id
    union all
    select variant_record.barcode
    from public.product_variants variant_record
    where variant_record.product_id = saved_product.id
      and variant_record.barcode is not null
  ) terms;

  update public.products
  set search_text = coalesce(search_terms, ''),
      updated_at = pg_catalog.now()
  where id = saved_product.id
  returning * into saved_product;

  select count(*) into active_variant_count
  from public.product_variants product_variant
  where product_variant.product_id = saved_product.id and product_variant.is_active;
  select count(*) into priced_variant_count
  from public.product_variants variant_record
  join public.product_prices price on price.variant_id = variant_record.id
    and price.price_type = 'base'
  where variant_record.product_id = saved_product.id and variant_record.is_active;
  if active_variant_count = 0
      or (next_status in ('published', 'scheduled') and priced_variant_count <> active_variant_count) then
    raise exception 'Published or scheduled products need an active variant and a base price for every active variant.'
      using errcode = '22023';
  end if;

  select jsonb_build_object(
    'product', to_jsonb(saved_product),
    'variants', coalesce(jsonb_agg(jsonb_build_object(
      'id', variant_record.id,
      'sku', variant_record.sku,
      'barcode', variant_record.barcode,
      'isActive', variant_record.is_active,
      'attributes', (
        select coalesce(jsonb_object_agg(name, value), '{}'::jsonb)
        from public.product_attributes
        where public.product_attributes.variant_id = variant_record.id
      ),
      'prices', (
        select coalesce(jsonb_object_agg(price_type, amount_minor), '{}'::jsonb)
        from public.product_prices
        where public.product_prices.variant_id = variant_record.id
      )
    ) order by variant_record.sku), '[]'::jsonb)
  ) into after_data
  from public.product_variants variant_record
  where variant_record.product_id = saved_product.id;

  insert into public.audit_logs (
    actor_user_id, action, entity_type, entity_id, before_data, after_data, request_id
  ) values (
    p_actor_user_id,
    case when before_data is null then 'apparel.product.created' else 'apparel.product.updated' end,
    'product',
    saved_product.id::text,
    before_data,
    after_data,
    p_request_id
  );

  return saved_product.id;
end
$$;
