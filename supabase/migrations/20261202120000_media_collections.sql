create table public.media_collections (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(btrim(name)) between 1 and 100),
  description text not null default '' check (length(description) <= 500),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  archived_at timestamptz
);

create unique index media_collections_active_name
  on public.media_collections (lower(name))
  where archived_at is null;

create table public.media_collection_assets (
  collection_id uuid not null references public.media_collections (id) on delete cascade,
  asset_id uuid not null references public.media_assets (id) on delete cascade,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (collection_id, asset_id)
);

create index media_collection_assets_asset on public.media_collection_assets (asset_id);

create function public.create_file_manager_collection(
  p_actor_user_id uuid,
  p_name text,
  p_description text,
  p_request_id text default null
)
returns public.media_collections
language plpgsql
security definer
set search_path = ''
as $$
declare
  saved_collection public.media_collections;
begin
  if not exists (
    select 1 from public.admin_profiles ap
    join public.role_permissions rp on rp.role_key = ap.role_key
    where ap.id = p_actor_user_id and ap.is_active
      and rp.permission_key = 'media.write'
  ) then
    raise exception 'Media write permission is required.' using errcode = '42501';
  end if;
  if length(btrim(coalesce(p_name, ''))) not between 1 and 100
    or length(coalesce(p_description, '')) > 500 then
    raise exception 'Collection details are invalid.' using errcode = '22023';
  end if;

  insert into public.media_collections (name, description, created_by)
  values (btrim(p_name), btrim(coalesce(p_description, '')), p_actor_user_id)
  returning * into saved_collection;

  insert into public.media_audit_logs (actor_user_id, action, details, request_id)
  values (
    p_actor_user_id, 'collection.created',
    pg_catalog.jsonb_build_object(
      'collection_id', saved_collection.id,
      'name', saved_collection.name
    ),
    p_request_id
  );
  return saved_collection;
end
$$;

create function public.update_file_manager_collection(
  p_actor_user_id uuid,
  p_collection_id uuid,
  p_name text,
  p_description text,
  p_request_id text default null
)
returns public.media_collections
language plpgsql
security definer
set search_path = ''
as $$
declare
  saved_collection public.media_collections;
begin
  if not exists (
    select 1 from public.admin_profiles ap
    join public.role_permissions rp on rp.role_key = ap.role_key
    where ap.id = p_actor_user_id and ap.is_active
      and rp.permission_key = 'media.write'
  ) then
    raise exception 'Media write permission is required.' using errcode = '42501';
  end if;
  if length(btrim(coalesce(p_name, ''))) not between 1 and 100
    or length(coalesce(p_description, '')) > 500 then
    raise exception 'Collection details are invalid.' using errcode = '22023';
  end if;

  update public.media_collections
  set name = btrim(p_name),
      description = btrim(coalesce(p_description, '')),
      updated_at = pg_catalog.now()
  where id = p_collection_id and archived_at is null
  returning * into saved_collection;
  if not found then
    raise exception 'Collection not found.' using errcode = 'P0002';
  end if;

  insert into public.media_audit_logs (actor_user_id, action, details, request_id)
  values (
    p_actor_user_id, 'collection.updated',
    pg_catalog.jsonb_build_object(
      'collection_id', saved_collection.id,
      'name', saved_collection.name
    ),
    p_request_id
  );
  return saved_collection;
end
$$;

create function public.archive_file_manager_collection(
  p_actor_user_id uuid,
  p_collection_id uuid,
  p_request_id text default null
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  collection_name text;
begin
  if not exists (
    select 1 from public.admin_profiles ap
    join public.role_permissions rp on rp.role_key = ap.role_key
    where ap.id = p_actor_user_id and ap.is_active
      and rp.permission_key = 'media.write'
  ) then
    raise exception 'Media write permission is required.' using errcode = '42501';
  end if;

  update public.media_collections
  set archived_at = pg_catalog.now(),
      updated_at = pg_catalog.now()
  where id = p_collection_id and archived_at is null
  returning name into collection_name;
  if not found then
    raise exception 'Collection not found.' using errcode = 'P0002';
  end if;

  insert into public.media_audit_logs (actor_user_id, action, details, request_id)
  values (
    p_actor_user_id, 'collection.archived',
    pg_catalog.jsonb_build_object(
      'collection_id', p_collection_id,
      'name', collection_name
    ),
    p_request_id
  );
  return true;
end
$$;

create function public.change_file_manager_collection_assets(
  p_actor_user_id uuid,
  p_collection_id uuid,
  p_asset_ids uuid[],
  p_add boolean,
  p_request_id text default null
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  changed_count integer;
begin
  if not exists (
    select 1 from public.admin_profiles ap
    join public.role_permissions rp on rp.role_key = ap.role_key
    where ap.id = p_actor_user_id and ap.is_active
      and rp.permission_key = 'media.write'
  ) then
    raise exception 'Media write permission is required.' using errcode = '42501';
  end if;
  if p_asset_ids is null or cardinality(p_asset_ids) not between 1 and 100 then
    raise exception 'Select between 1 and 100 assets.' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.media_collections
    where id = p_collection_id and archived_at is null
  ) then
    raise exception 'Collection not found.' using errcode = 'P0002';
  end if;
  if p_add and (
    select count(*) from public.media_assets
    where id = any(p_asset_ids) and archived_at is null
  ) <> cardinality(p_asset_ids) then
    raise exception 'One or more media assets were not found.' using errcode = 'P0002';
  end if;

  if p_add then
    with changed as (
      insert into public.media_collection_assets (collection_id, asset_id, created_by)
      select p_collection_id, ids.asset_id, p_actor_user_id
      from pg_catalog.unnest(p_asset_ids) as ids(asset_id)
      on conflict (collection_id, asset_id) do nothing
      returning asset_id
    )
    insert into public.media_audit_logs (
      actor_user_id, action, asset_id, details, request_id
    )
    select p_actor_user_id, 'collection.asset_added', changed.asset_id,
      pg_catalog.jsonb_build_object('collection_id', p_collection_id), p_request_id
    from changed;
    get diagnostics changed_count = row_count;
  else
    with changed as (
      delete from public.media_collection_assets
      where collection_id = p_collection_id and asset_id = any(p_asset_ids)
      returning asset_id
    )
    insert into public.media_audit_logs (
      actor_user_id, action, asset_id, details, request_id
    )
    select p_actor_user_id, 'collection.asset_removed', changed.asset_id,
      pg_catalog.jsonb_build_object('collection_id', p_collection_id), p_request_id
    from changed;
    get diagnostics changed_count = row_count;
  end if;
  return changed_count;
end
$$;

alter table public.media_collections enable row level security;
alter table public.media_collection_assets enable row level security;
revoke all on public.media_collections, public.media_collection_assets from anon, authenticated;
grant select, insert, update, delete on public.media_collections,
  public.media_collection_assets to service_role;

revoke all on function public.create_file_manager_collection(uuid, text, text, text)
  from public, anon, authenticated;
revoke all on function public.update_file_manager_collection(uuid, uuid, text, text, text)
  from public, anon, authenticated;
revoke all on function public.archive_file_manager_collection(uuid, uuid, text)
  from public, anon, authenticated;
revoke all on function public.change_file_manager_collection_assets(uuid, uuid, uuid[], boolean, text)
  from public, anon, authenticated;
grant execute on function public.create_file_manager_collection(uuid, text, text, text)
  to service_role;
grant execute on function public.update_file_manager_collection(uuid, uuid, text, text, text)
  to service_role;
grant execute on function public.archive_file_manager_collection(uuid, uuid, text)
  to service_role;
grant execute on function public.change_file_manager_collection_assets(uuid, uuid, uuid[], boolean, text)
  to service_role;
