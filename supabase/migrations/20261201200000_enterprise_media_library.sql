create table public.media_folders (
  id uuid primary key default gen_random_uuid(),
  parent_id uuid references public.media_folders (id) on delete restrict,
  name text not null check (length(btrim(name)) between 1 and 100),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  archived_at timestamptz
);

create unique index media_folders_name_per_parent
  on public.media_folders (coalesce(parent_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(name))
  where archived_at is null;

alter table public.media_assets
  add column display_name text not null default '',
  add column description text not null default '',
  add column category text not null default '',
  add column file_extension text not null default '',
  add column storage_provider text not null default 'supabase'
    check (storage_provider = 'supabase'),
  add column storage_bucket text not null default 'showcase-media',
  add column width integer,
  add column height integer,
  add column duration_seconds numeric(12, 3),
  add column processing_status text not null default 'ready'
    check (processing_status in ('queued', 'processing', 'ready', 'failed')),
  add column is_starred boolean not null default false,
  add column content_hash text,
  add column updated_at timestamptz not null default now(),
  add column folder_id uuid references public.media_folders (id) on delete restrict,
  add column search_text text generated always as (
    coalesce(original_name, '') || ' ' ||
    coalesce(display_name, '') || ' ' ||
    coalesce(description, '') || ' ' ||
    coalesce(category, '') || ' ' ||
    coalesce(alt_text, '') || ' ' ||
    coalesce(metadata::text, '')
  ) stored;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'showcase-media',
  'showcase-media',
  false,
  52428800,
  array[
    'image/jpeg', 'image/png', 'image/webp', 'image/avif',
    'application/pdf', 'video/mp4', 'video/webm', 'text/plain', 'text/csv'
  ]
)
on conflict (id) do update set
  public = false,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

update public.media_assets
set display_name = original_name,
    file_extension = 'webp',
    storage_bucket = 'showcase-media'
where display_name = '';

create function public.normalize_media_asset_metadata()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.display_name = '' then
    new.display_name := new.original_name;
  end if;
  if new.file_extension = '' then
    new.file_extension := coalesce(
      nullif(pg_catalog.split_part(new.storage_path, '.', 2), ''),
      ''
    );
  end if;
  if tg_op = 'UPDATE' then
    new.updated_at := pg_catalog.now();
  end if;
  return new;
end
$$;

create trigger media_assets_normalize_metadata
  before insert or update on public.media_assets
  for each row execute function public.normalize_media_asset_metadata();

create index media_assets_folder_created
  on public.media_assets (folder_id, created_at desc)
  where archived_at is null;
create index media_assets_size on public.media_assets (file_size_bytes desc);
create index media_assets_type on public.media_assets (content_type);
create index media_assets_starred_created
  on public.media_assets (created_at desc)
  where is_starred and archived_at is null;
create unique index media_assets_content_hash_unique
  on public.media_assets (content_hash)
  where content_hash is not null;
create index media_assets_search_text
  on public.media_assets using gin (to_tsvector('simple', search_text));

create table public.media_tags (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(btrim(name)) between 1 and 50),
  slug text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  archived_at timestamptz
);

create table public.media_asset_tags (
  asset_id uuid not null references public.media_assets (id) on delete cascade,
  tag_id uuid not null references public.media_tags (id) on delete restrict,
  created_at timestamptz not null default now(),
  primary key (asset_id, tag_id)
);

create index media_asset_tags_tag on public.media_asset_tags (tag_id, asset_id);

create table public.media_versions (
  id uuid primary key default gen_random_uuid(),
  asset_id uuid not null references public.media_assets (id) on delete cascade,
  variant text not null check (variant in ('thumbnail', 'optimized', 'responsive')),
  storage_provider text not null default 'supabase'
    check (storage_provider = 'supabase'),
  storage_bucket text not null,
  storage_path text not null unique,
  content_type text not null,
  file_size_bytes bigint not null check (file_size_bytes > 0),
  width integer,
  height integer,
  created_at timestamptz not null default now(),
  unique (asset_id, variant, width, height)
);

create table public.media_upload_jobs (
  id uuid primary key default gen_random_uuid(),
  asset_id uuid references public.media_assets (id) on delete set null,
  original_name text not null,
  status text not null check (status in ('queued', 'uploading', 'processing', 'completed', 'failed', 'cancelled')),
  error_message text not null default '',
  uploaded_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index media_upload_jobs_actor_created
  on public.media_upload_jobs (uploaded_by, created_at desc);

create table public.media_audit_logs (
  id bigint generated always as identity primary key,
  actor_user_id uuid references auth.users (id) on delete set null,
  action text not null,
  asset_id uuid,
  folder_id uuid,
  details jsonb not null default '{}'::jsonb,
  request_id text,
  created_at timestamptz not null default now()
);

create index media_audit_logs_created on public.media_audit_logs (created_at desc);
create index media_audit_logs_asset on public.media_audit_logs (asset_id, created_at desc);

create function public.reject_media_audit_mutation()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'Media audit records are append-only.';
end
$$;

create trigger media_audit_logs_append_only
  before update or delete on public.media_audit_logs
  for each row execute function public.reject_media_audit_mutation();

create table public.media_usage (
  asset_id uuid not null references public.media_assets (id) on delete cascade,
  entity_type text not null,
  entity_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (asset_id, entity_type, entity_id)
);

insert into public.media_usage (asset_id, entity_type, entity_id, created_at)
select asset_id, entity_type, entity_id, created_at
from public.media_asset_usage
on conflict (asset_id, entity_type, entity_id) do nothing;

create function public.sync_media_usage_library()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op in ('UPDATE', 'DELETE') then
    delete from public.media_usage
    where asset_id = old.asset_id
      and entity_type = old.entity_type
      and entity_id = old.entity_id;
  end if;
  if tg_op in ('INSERT', 'UPDATE') then
    insert into public.media_usage (asset_id, entity_type, entity_id, created_at)
    values (new.asset_id, new.entity_type, new.entity_id, new.created_at)
    on conflict (asset_id, entity_type, entity_id) do update
      set created_at = excluded.created_at;
    return new;
  end if;
  return old;
end
$$;

create trigger media_asset_usage_sync_library
  after insert or update or delete on public.media_asset_usage
  for each row execute function public.sync_media_usage_library();

create function public.register_file_manager_asset(
  p_actor_user_id uuid,
  p_asset_id uuid,
  p_upload_job_id uuid,
  p_storage_provider text,
  p_storage_bucket text,
  p_storage_path text,
  p_original_name text,
  p_display_name text,
  p_content_type text,
  p_file_extension text,
  p_file_size_bytes bigint,
  p_content_hash text,
  p_alt_text text,
  p_description text,
  p_category text,
  p_width integer,
  p_height integer,
  p_folder_id uuid,
  p_versions jsonb,
  p_request_id text default null
)
returns public.media_assets
language plpgsql
security definer
set search_path = ''
as $$
declare
  asset public.media_assets;
begin
  if not exists (
    select 1 from public.admin_profiles ap
    join public.role_permissions rp on rp.role_key = ap.role_key
    where ap.id = p_actor_user_id and ap.is_active
      and rp.permission_key = 'media.write'
  ) then
    raise exception 'Media write permission is required.' using errcode = '42501';
  end if;
  if coalesce(p_storage_provider, '') <> 'supabase'
      or coalesce(p_storage_bucket, '') <> 'showcase-media'
      or p_storage_path !~ '^[0-9a-f-]{36}/original\.[a-z0-9]{1,10}$'
      or p_content_type not in (
        'image/jpeg', 'image/png', 'image/webp', 'image/avif',
        'application/pdf', 'video/mp4', 'video/webm',
        'text/plain', 'text/csv'
      )
      or p_file_size_bytes not between 1 and 52428800
      or length(btrim(p_original_name)) not between 1 and 255
      or length(btrim(p_display_name)) not between 1 and 160
      or length(coalesce(p_alt_text, '')) > 500
      or length(coalesce(p_description, '')) > 2000
      or length(coalesce(p_category, '')) > 80
      or p_versions is null or jsonb_typeof(p_versions) <> 'array' then
    raise exception 'Media asset metadata is invalid.' using errcode = '22023';
  end if;

  insert into public.media_assets (
    id, storage_provider, storage_bucket, storage_path, original_name, display_name,
    content_type, file_extension, file_size_bytes, content_hash,
    alt_text, description, category, width, height, folder_id, uploaded_by
  ) values (
    p_asset_id, p_storage_provider, p_storage_bucket, p_storage_path, btrim(p_original_name),
    btrim(p_display_name), p_content_type, p_file_extension,
    p_file_size_bytes, p_content_hash, coalesce(p_alt_text, ''),
    coalesce(p_description, ''), coalesce(p_category, ''), p_width, p_height,
    p_folder_id,
    p_actor_user_id
  )
  returning * into asset;

  insert into public.media_versions (
    asset_id, variant, storage_provider, storage_bucket, storage_path, content_type,
    file_size_bytes, width, height
  )
  select
    asset.id,
    version.variant,
    version.storage_provider,
    version.storage_bucket,
    version.storage_path,
    version.content_type,
    version.file_size_bytes,
    version.width,
    version.height
  from pg_catalog.jsonb_to_recordset(p_versions) as version(
    variant text,
    storage_provider text,
    storage_bucket text,
    storage_path text,
    content_type text,
    file_size_bytes bigint,
    width integer,
    height integer
  );

  update public.media_upload_jobs
  set asset_id = asset.id, status = 'completed', updated_at = pg_catalog.now()
  where id = p_upload_job_id and uploaded_by = p_actor_user_id;

  insert into public.media_audit_logs (
    actor_user_id, action, asset_id, details, request_id
  ) values (
    p_actor_user_id, 'asset.uploaded', asset.id,
    pg_catalog.jsonb_build_object(
      'original_name', asset.original_name,
      'content_type', asset.content_type,
      'file_size_bytes', asset.file_size_bytes
    ), p_request_id
  );
  return asset;
end
$$;

create function public.update_file_manager_asset(
  p_actor_user_id uuid,
  p_asset_id uuid,
  p_display_name text,
  p_alt_text text,
  p_description text,
  p_category text,
  p_is_starred boolean,
  p_folder_id uuid,
  p_tags text[],
  p_request_id text default null
)
returns public.media_assets
language plpgsql
security definer
set search_path = ''
as $$
declare
  before_asset public.media_assets;
  saved_asset public.media_assets;
  tag_name text;
  tag_slug text;
  tag_id uuid;
begin
  if not exists (
    select 1 from public.admin_profiles ap
    join public.role_permissions rp on rp.role_key = ap.role_key
    where ap.id = p_actor_user_id and ap.is_active
      and rp.permission_key = 'media.write'
  ) then
    raise exception 'Media write permission is required.' using errcode = '42501';
  end if;
  if length(btrim(coalesce(p_display_name, ''))) not between 1 and 160
      or length(coalesce(p_alt_text, '')) > 500
      or length(coalesce(p_description, '')) > 2000
      or length(coalesce(p_category, '')) > 80
      or coalesce(cardinality(p_tags), 0) > 30
      or exists (
        select 1
        from pg_catalog.unnest(coalesce(p_tags, array[]::text[])) as tag_values(value)
        where length(btrim(value)) not between 1 and 50
      )
      or p_is_starred is null then
    raise exception 'Media asset details are invalid.' using errcode = '22023';
  end if;
  if p_folder_id is not null and not exists (
    select 1 from public.media_folders
    where id = p_folder_id and archived_at is null
  ) then
    raise exception 'Folder not found.' using errcode = 'P0002';
  end if;
  select * into before_asset from public.media_assets
  where id = p_asset_id and archived_at is null for update;
  if not found then
    raise exception 'Media asset not found.' using errcode = 'P0002';
  end if;
  update public.media_assets set
    display_name = btrim(p_display_name),
    alt_text = coalesce(p_alt_text, ''),
    description = coalesce(p_description, ''),
    category = coalesce(p_category, ''),
    is_starred = p_is_starred,
    folder_id = p_folder_id,
    metadata = pg_catalog.jsonb_set(
      coalesce(metadata, '{}'::jsonb),
      '{file_manager_tags}',
      coalesce(pg_catalog.to_jsonb(p_tags), '[]'::jsonb),
      true
    ),
    updated_at = pg_catalog.now()
  where id = p_asset_id
  returning * into saved_asset;
  delete from public.media_asset_tags where asset_id = p_asset_id;
  for tag_name in
    select distinct on (pg_catalog.lower(btrim(value))) btrim(value)
    from pg_catalog.unnest(coalesce(p_tags, array[]::text[])) as tag_values(value)
    order by pg_catalog.lower(btrim(value)), btrim(value)
  loop
    tag_slug := pg_catalog.btrim(
      pg_catalog.regexp_replace(pg_catalog.lower(tag_name), '[^a-z0-9]+', '-', 'g'),
      '-'
    );
    if tag_slug = '' then
      raise exception 'Tags must contain at least one letter or number.' using errcode = '22023';
    end if;
    insert into public.media_tags (name, slug)
    values (tag_name, tag_slug)
    on conflict (slug) do update set name = excluded.name
    returning id into tag_id;
    insert into public.media_asset_tags (asset_id, tag_id)
    values (p_asset_id, tag_id);
  end loop;
  insert into public.media_audit_logs (
    actor_user_id, action, asset_id, details, request_id
  ) values (
    p_actor_user_id, 'asset.updated', p_asset_id,
    pg_catalog.jsonb_build_object(
      'before', pg_catalog.to_jsonb(before_asset),
      'after', pg_catalog.to_jsonb(saved_asset),
      'tags', coalesce(to_jsonb(p_tags), '[]'::jsonb)
    ), p_request_id
  );
  return saved_asset;
end
$$;

create function public.archive_file_manager_assets(
  p_actor_user_id uuid,
  p_asset_ids uuid[],
  p_request_id text default null
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  asset public.media_assets;
  archived_count integer := 0;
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

  for asset in
    select * from public.media_assets
    where id = any(p_asset_ids) and archived_at is null
    order by id for update
  loop
    if exists (
      select 1 from public.media_usage usage
      where usage.asset_id = asset.id
    ) then
      raise exception 'Asset % is in use and cannot be archived.', asset.id
        using errcode = '23503';
    end if;
    update public.media_assets set archived_at = pg_catalog.now()
    where id = asset.id;
    insert into public.media_audit_logs (
      actor_user_id, action, asset_id, details, request_id
    ) values (
      p_actor_user_id, 'asset.archived', asset.id,
      pg_catalog.jsonb_build_object('original_name', asset.original_name),
      p_request_id
    );
    archived_count := archived_count + 1;
  end loop;
  if archived_count <> cardinality(p_asset_ids) then
    raise exception 'One or more media assets were not found.' using errcode = 'P0002';
  end if;
  return archived_count;
end
$$;

create function public.create_file_manager_folder(
  p_actor_user_id uuid,
  p_name text,
  p_parent_id uuid,
  p_request_id text default null
)
returns public.media_folders
language plpgsql
security definer
set search_path = ''
as $$
declare
  folder public.media_folders;
begin
  if not exists (
    select 1 from public.admin_profiles ap
    join public.role_permissions rp on rp.role_key = ap.role_key
    where ap.id = p_actor_user_id and ap.is_active
      and rp.permission_key = 'media.write'
  ) then
    raise exception 'Media write permission is required.' using errcode = '42501';
  end if;
  if length(btrim(coalesce(p_name, ''))) not between 1 and 100 then
    raise exception 'Folder names must be between 1 and 100 characters.' using errcode = '22023';
  end if;
  if p_parent_id is not null and not exists (
    select 1 from public.media_folders
    where id = p_parent_id and archived_at is null
  ) then
    raise exception 'Parent folder not found.' using errcode = 'P0002';
  end if;
  insert into public.media_folders (name, parent_id, created_by)
  values (btrim(p_name), p_parent_id, p_actor_user_id)
  returning * into folder;
  insert into public.media_audit_logs (
    actor_user_id, action, folder_id, details, request_id
  ) values (
    p_actor_user_id, 'folder.created', folder.id,
    pg_catalog.jsonb_build_object('name', folder.name, 'parent_id', folder.parent_id),
    p_request_id
  );
  return folder;
end
$$;

alter table public.media_folders enable row level security;
alter table public.media_tags enable row level security;
alter table public.media_asset_tags enable row level security;
alter table public.media_versions enable row level security;
alter table public.media_upload_jobs enable row level security;
alter table public.media_audit_logs enable row level security;
alter table public.media_usage enable row level security;

revoke all on public.media_folders, public.media_tags, public.media_asset_tags,
  public.media_versions, public.media_upload_jobs, public.media_audit_logs,
  public.media_usage from anon, authenticated;
grant select, insert, update, delete on public.media_folders, public.media_tags,
  public.media_asset_tags, public.media_versions, public.media_upload_jobs,
  public.media_audit_logs, public.media_usage to service_role;
grant usage, select on sequence public.media_audit_logs_id_seq to service_role;

revoke all on function public.register_file_manager_asset(
  uuid, uuid, uuid, text, text, text, text, text, text, text, bigint, text,
  text, text, text, integer, integer, uuid, jsonb, text
) from public, anon, authenticated;
revoke all on function public.update_file_manager_asset(
  uuid, uuid, text, text, text, text, boolean, uuid, text[], text
) from public, anon, authenticated;
revoke all on function public.archive_file_manager_assets(uuid, uuid[], text)
  from public, anon, authenticated;
revoke all on function public.create_file_manager_folder(uuid, text, uuid, text)
  from public, anon, authenticated;
grant execute on function public.register_file_manager_asset(
  uuid, uuid, uuid, text, text, text, text, text, text, text, bigint, text,
  text, text, text, integer, integer, uuid, jsonb, text
) to service_role;
grant execute on function public.update_file_manager_asset(
  uuid, uuid, text, text, text, text, boolean, uuid, text[], text
) to service_role;
grant execute on function public.archive_file_manager_assets(uuid, uuid[], text)
  to service_role;
grant execute on function public.create_file_manager_folder(uuid, text, uuid, text)
  to service_role;

