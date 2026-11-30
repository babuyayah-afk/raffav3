create table public.products (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(btrim(name)) between 1 and 160),
  slug text not null,
  description text not null default '',
  status text not null default 'draft'
    check (status in ('draft', 'review', 'scheduled', 'published', 'archived')),
  scheduled_at timestamptz,
  published_at timestamptz,
  search_text text not null default '',
  created_by uuid references auth.users (id) on delete set null,
  updated_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  archived_at timestamptz,
  check (status = 'scheduled' or scheduled_at is null)
);

create unique index products_slug_unique on public.products (lower(slug));
create index products_status_updated_at
  on public.products (status, updated_at desc)
  where archived_at is null;
create index products_search_text on public.products using gin (to_tsvector('simple', search_text));

create table public.categories (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(btrim(name)) between 1 and 80),
  slug text not null,
  description text not null default '',
  display_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  archived_at timestamptz
);

create unique index categories_slug_unique on public.categories (lower(slug));
create index categories_display_order on public.categories (display_order, name)
  where archived_at is null;

create table public.collections (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(btrim(name)) between 1 and 100),
  slug text not null,
  description text not null default '',
  display_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  archived_at timestamptz
);

create unique index collections_slug_unique on public.collections (lower(slug));
create index collections_display_order on public.collections (display_order, name)
  where archived_at is null;

create table public.product_variants (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null references public.products (id) on delete restrict,
  sku text not null check (length(btrim(sku)) between 1 and 64),
  barcode text check (barcode is null or length(btrim(barcode)) between 1 and 64),
  image_asset_id uuid references public.media_assets (id) on delete restrict,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index product_variants_sku_unique on public.product_variants (upper(sku));
create unique index product_variants_barcode_unique
  on public.product_variants (upper(barcode)) where barcode is not null;
create index product_variants_product_active
  on public.product_variants (product_id, is_active, sku);

create table public.product_attributes (
  id uuid primary key default gen_random_uuid(),
  variant_id uuid not null references public.product_variants (id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 40),
  value text not null check (length(btrim(value)) between 1 and 80),
  position integer not null default 0
);

create unique index product_attributes_variant_name
  on public.product_attributes (variant_id, lower(name));
create index product_attributes_name_value
  on public.product_attributes (lower(name), lower(value));

create table public.product_prices (
  id uuid primary key default gen_random_uuid(),
  variant_id uuid not null references public.product_variants (id) on delete restrict,
  price_type text not null default 'base'
    check (price_type in ('base', 'compare_at')),
  amount_minor bigint not null check (amount_minor >= 0),
  currency text not null default 'KES' check (currency = 'KES'),
  updated_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (variant_id, price_type)
);

create table public.product_categories (
  product_id uuid not null references public.products (id) on delete restrict,
  category_id uuid not null references public.categories (id) on delete restrict,
  created_at timestamptz not null default now(),
  primary key (product_id, category_id)
);

create index product_categories_category on public.product_categories (category_id, product_id);

create table public.product_collections (
  product_id uuid not null references public.products (id) on delete restrict,
  collection_id uuid not null references public.collections (id) on delete restrict,
  created_at timestamptz not null default now(),
  primary key (product_id, collection_id)
);

create index product_collections_collection
  on public.product_collections (collection_id, product_id);

create table public.product_media (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null references public.products (id) on delete restrict,
  variant_id uuid references public.product_variants (id) on delete restrict,
  asset_id uuid not null references public.media_assets (id) on delete restrict,
  position integer not null default 0 check (position >= 0),
  alt_text text not null default '' check (length(alt_text) <= 300),
  created_at timestamptz not null default now(),
  unique (product_id, variant_id, position)
);

create index product_media_product_position on public.product_media (product_id, position);
create index product_media_asset on public.product_media (asset_id);
create unique index product_media_position_unique
  on public.product_media (product_id, coalesce(variant_id, '00000000-0000-0000-0000-000000000000'::uuid), position);

insert into public.categories (name, slug, display_order)
values
  ('Clothing', 'clothing', 10),
  ('Shoes', 'shoes', 20),
  ('Handbags', 'handbags', 30),
  ('Accessories', 'accessories', 40)
on conflict do nothing;

insert into public.collections (name, slug, display_order)
values
  ('New arrivals', 'new-arrivals', 10),
  ('Featured edit', 'featured-edit', 20)
on conflict do nothing;

alter table public.products enable row level security;
alter table public.categories enable row level security;
alter table public.collections enable row level security;
alter table public.product_variants enable row level security;
alter table public.product_attributes enable row level security;
alter table public.product_prices enable row level security;
alter table public.product_categories enable row level security;
alter table public.product_collections enable row level security;
alter table public.product_media enable row level security;

revoke all on public.products, public.categories, public.collections,
  public.product_variants, public.product_attributes, public.product_prices,
  public.product_categories, public.product_collections, public.product_media
  from anon, authenticated;
grant select, insert, update, delete on public.products, public.categories,
  public.collections, public.product_variants, public.product_attributes,
  public.product_prices, public.product_categories, public.product_collections,
  public.product_media to service_role;

create or replace function public.apparel_actor_has_permission(
  p_actor_user_id uuid,
  p_permission text
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.admin_profiles profile
    join public.role_permissions role_permission
      on role_permission.role_key = profile.role_key
    where profile.id = p_actor_user_id
      and profile.is_active
      and role_permission.permission_key = p_permission
  );
$$;

create function public.save_admin_product(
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
    from public.products
    where id = product_id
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
    update public.products
    set name = btrim(p_product->>'name'),
        slug = lower(btrim(p_product->>'slug')),
        description = btrim(coalesce(p_product->>'description', '')),
        status = next_status,
        scheduled_at = case when next_status = 'scheduled'
          then (p_product->>'scheduledAt')::timestamptz else null end,
        published_at = case
          when next_status = 'published' then coalesce(published_at, pg_catalog.now())
          when next_status = 'draft' then null
          else published_at
        end,
        updated_by = p_actor_user_id,
        updated_at = pg_catalog.now()
    where id = product_id
    returning * into saved_product;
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

  update public.product_variants
  set is_active = false, updated_at = pg_catalog.now()
  where product_id = saved_product.id;

  for variant in select value from jsonb_array_elements(p_product->'variants')
  loop
    if nullif(variant->>'id', '') is not null then
      variant_id := (variant->>'id')::uuid;
      update public.product_variants
      set sku = upper(btrim(variant->>'sku')),
          barcode = nullif(upper(btrim(coalesce(variant->>'barcode', ''))), ''),
          image_asset_id = nullif(variant->>'imageAssetId', '')::uuid,
          is_active = coalesce((variant->>'isActive')::boolean, true),
          updated_at = pg_catalog.now()
      where id = variant_id and product_id = saved_product.id;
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

    delete from public.product_attributes where product_attributes.variant_id = variant_id;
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
  delete from public.product_categories where product_categories.product_id = saved_product.id;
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
  delete from public.product_collections where product_collections.product_id = saved_product.id;
  for collection_id in
    select value::uuid
    from jsonb_array_elements_text(coalesce(p_product->'collectionIds', '[]'::jsonb))
  loop
    insert into public.product_collections (product_id, collection_id)
    values (saved_product.id, collection_id);
  end loop;

  if jsonb_typeof(p_product->'media') = 'array' then
    delete from public.product_media where product_media.product_id = saved_product.id;
    for media in select value from jsonb_array_elements(p_product->'media')
    loop
      if nullif(media->>'variantId', '') is not null and not exists (
        select 1
        from public.product_variants
        where id = (media->>'variantId')::uuid
          and product_id = saved_product.id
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
  from public.product_variants
  where product_id = saved_product.id and is_active;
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
        where product_attributes.variant_id = variant_record.id
      ),
      'prices', (
        select coalesce(jsonb_object_agg(price_type, amount_minor), '{}'::jsonb)
        from public.product_prices
        where product_prices.variant_id = variant_record.id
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

create function public.archive_admin_product(
  p_actor_user_id uuid,
  p_product_id uuid,
  p_request_id text default null
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  existing_product public.products;
begin
  if not public.apparel_actor_has_permission(p_actor_user_id, 'apparel.products.write') then
    raise exception 'Product write permission is required.' using errcode = '42501';
  end if;
  select * into existing_product
  from public.products
  where id = p_product_id and archived_at is null
  for update;
  if not found then return false; end if;

  update public.products
  set status = 'archived',
      scheduled_at = null,
      archived_at = pg_catalog.now(),
      updated_by = p_actor_user_id,
      updated_at = pg_catalog.now()
  where id = p_product_id;

  insert into public.audit_logs (
    actor_user_id, action, entity_type, entity_id, before_data, after_data, request_id
  ) values (
    p_actor_user_id, 'apparel.product.archived', 'product', p_product_id::text,
    to_jsonb(existing_product),
    jsonb_build_object('status', 'archived'),
    p_request_id
  );
  return true;
end
$$;

create function public.save_admin_apparel_taxonomy(
  p_actor_user_id uuid,
  p_type text,
  p_item jsonb,
  p_request_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  item_id uuid;
  category public.categories;
  collection public.collections;
  before_data jsonb;
  after_data jsonb;
  entity_type text;
  name_limit integer;
begin
  if not public.apparel_actor_has_permission(p_actor_user_id, 'apparel.products.write') then
    raise exception 'Product write permission is required.' using errcode = '42501';
  end if;
  if coalesce(p_type, '') not in ('categories', 'collections')
      or p_item is null or jsonb_typeof(p_item) <> 'object' then
    raise exception 'Taxonomy fields are invalid.' using errcode = '22023';
  end if;

  entity_type := case when p_type = 'categories' then 'apparel_category' else 'apparel_collection' end;
  name_limit := case when p_type = 'categories' then 80 else 100 end;
  if length(btrim(coalesce(p_item->>'name', ''))) not between 1 and name_limit
      or length(btrim(coalesce(p_item->>'slug', ''))) not between 1 and 120
      or (p_item->>'slug') !~ '^[a-z0-9]+(-[a-z0-9]+)*$'
      or length(coalesce(p_item->>'description', '')) > 1200 then
    raise exception 'Taxonomy fields are invalid.' using errcode = '22023';
  end if;

  if nullif(p_item->>'id', '') is not null then
    item_id := (p_item->>'id')::uuid;
  end if;

  if p_type = 'categories' then
    if item_id is not null then
      select * into category from public.categories
      where id = item_id and archived_at is null for update;
      if not found then raise exception 'Taxonomy item not found.' using errcode = 'P0002'; end if;
      before_data := to_jsonb(category);
      update public.categories set
        name = btrim(p_item->>'name'),
        slug = lower(btrim(p_item->>'slug')),
        description = btrim(coalesce(p_item->>'description', '')),
        display_order = coalesce((p_item->>'displayOrder')::integer, 0),
        updated_at = pg_catalog.now()
      where id = item_id returning * into category;
    else
      insert into public.categories (name, slug, description, display_order)
      values (
        btrim(p_item->>'name'), lower(btrim(p_item->>'slug')),
        btrim(coalesce(p_item->>'description', '')),
        coalesce((p_item->>'displayOrder')::integer, 0)
      ) returning * into category;
      item_id := category.id;
    end if;
    after_data := to_jsonb(category);
  else
    if item_id is not null then
      select * into collection from public.collections
      where id = item_id and archived_at is null for update;
      if not found then raise exception 'Taxonomy item not found.' using errcode = 'P0002'; end if;
      before_data := to_jsonb(collection);
      update public.collections set
        name = btrim(p_item->>'name'),
        slug = lower(btrim(p_item->>'slug')),
        description = btrim(coalesce(p_item->>'description', '')),
        display_order = coalesce((p_item->>'displayOrder')::integer, 0),
        updated_at = pg_catalog.now()
      where id = item_id returning * into collection;
    else
      insert into public.collections (name, slug, description, display_order)
      values (
        btrim(p_item->>'name'), lower(btrim(p_item->>'slug')),
        btrim(coalesce(p_item->>'description', '')),
        coalesce((p_item->>'displayOrder')::integer, 0)
      ) returning * into collection;
      item_id := collection.id;
    end if;
    after_data := to_jsonb(collection);
  end if;

  insert into public.audit_logs (
    actor_user_id, action, entity_type, entity_id, before_data, after_data, request_id
  ) values (
    p_actor_user_id,
    case when before_data is null then 'apparel.taxonomy.created' else 'apparel.taxonomy.updated' end,
    entity_type,
    item_id::text,
    before_data,
    after_data,
    p_request_id
  );
  return after_data;
end
$$;

create function public.archive_admin_apparel_taxonomy(
  p_actor_user_id uuid,
  p_type text,
  p_item_id uuid,
  p_request_id text default null
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  before_data jsonb;
  entity_type text;
begin
  if not public.apparel_actor_has_permission(p_actor_user_id, 'apparel.products.write') then
    raise exception 'Product write permission is required.' using errcode = '42501';
  end if;
  if p_type = 'categories' then
    select to_jsonb(category) into before_data from public.categories category
    where id = p_item_id and archived_at is null for update;
    if before_data is null then return false; end if;
    update public.categories set archived_at = pg_catalog.now(), updated_at = pg_catalog.now()
    where id = p_item_id;
    entity_type := 'apparel_category';
  elsif p_type = 'collections' then
    select to_jsonb(collection) into before_data from public.collections collection
    where id = p_item_id and archived_at is null for update;
    if before_data is null then return false; end if;
    update public.collections set archived_at = pg_catalog.now(), updated_at = pg_catalog.now()
    where id = p_item_id;
    entity_type := 'apparel_collection';
  else
    raise exception 'Taxonomy type is invalid.' using errcode = '22023';
  end if;
  if before_data is null then return false; end if;

  insert into public.audit_logs (
    actor_user_id, action, entity_type, entity_id, before_data, after_data, request_id
  ) values (
    p_actor_user_id, 'apparel.taxonomy.archived', entity_type, p_item_id::text,
    before_data, jsonb_build_object('id', p_item_id, 'archived', true), p_request_id
  );
  return true;
end
$$;

create function public.publish_due_apparel_products()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  due_product public.products;
  published_count integer := 0;
begin
  for due_product in
    select * from public.products
    where status = 'scheduled'
      and scheduled_at <= pg_catalog.now()
      and archived_at is null
    order by scheduled_at
    for update skip locked
  loop
    update public.products set
      status = 'published',
      scheduled_at = null,
      published_at = coalesce(published_at, pg_catalog.now()),
      updated_by = null,
      updated_at = pg_catalog.now()
    where id = due_product.id;

    insert into public.audit_logs (
      actor_user_id, action, entity_type, entity_id, before_data, after_data
    ) values (
      null, 'apparel.product.scheduled_published', 'product', due_product.id::text,
      to_jsonb(due_product),
      jsonb_build_object(
        'id', due_product.id,
        'status', 'published',
        'published_at', coalesce(due_product.published_at, pg_catalog.now())
      )
    );
    published_count := published_count + 1;
  end loop;
  return published_count;
end
$$;

revoke all on function public.apparel_actor_has_permission(uuid, text)
  from public, anon, authenticated;
revoke all on function public.save_admin_product(uuid, jsonb, text)
  from public, anon, authenticated;
revoke all on function public.archive_admin_product(uuid, uuid, text)
  from public, anon, authenticated;
revoke all on function public.save_admin_apparel_taxonomy(uuid, text, jsonb, text)
  from public, anon, authenticated;
revoke all on function public.archive_admin_apparel_taxonomy(uuid, text, uuid, text)
  from public, anon, authenticated;
revoke all on function public.publish_due_apparel_products()
  from public, anon, authenticated;
grant execute on function public.save_admin_product(uuid, jsonb, text)
  to service_role;
grant execute on function public.archive_admin_product(uuid, uuid, text)
  to service_role;
grant execute on function public.save_admin_apparel_taxonomy(uuid, text, jsonb, text)
  to service_role;
grant execute on function public.archive_admin_apparel_taxonomy(uuid, text, uuid, text)
  to service_role;
grant execute on function public.publish_due_apparel_products()
  to service_role;
