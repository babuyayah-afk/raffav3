# RAFA Admin File Manager

The File Manager uses the existing Supabase `media_assets` library,
`media_asset_usage` references, and private Supabase Storage `showcase-media`
bucket. Asset metadata and file bytes therefore use the same storage provider
as the apparel and website media pickers.

## Database and storage setup

Apply `supabase/migrations/20261201200000_enterprise_media_library.sql` and
`supabase/migrations/20261202120000_media_collections.sql` to the same Supabase
project used by the backend. The migrations add folder and asset metadata,
reusable tags and collections, optimized image versions, upload jobs,
append-only media audit records, and `media_usage`, which mirrors the existing
reference table so current product and showcase links remain visible. The
enterprise media migration also configures the existing `showcase-media` bucket
as private, with a 50 MB limit and the supported File Manager MIME types.
No Firebase project or additional storage credentials are required.

The backend uses its existing Supabase service-role client to upload files and
create short-lived signed preview/download URLs. Keep the bucket private; never
put the Supabase service-role key in frontend configuration. The backend
service-role credentials must remain server-side.

New uploads use UUID object paths independent of folder names. Supabase Storage
holds originals and optimized variants, while Supabase database rows store
their bucket and object-path references. Apparel product media can select these
assets from the existing media library.

RLS is enabled for the new metadata tables. Browser clients do not receive
write access; protected backend routes use `media.read` and `media.write`, and
the database mutation functions independently verify the actor's active
Supabase profile and `media.write` role permission. Existing role assignments
for media access are reused.

## Upload configuration

`RAFA_MEDIA_MAX_FILE_BYTES` optionally lowers the backend's per-file limit.
It must be an integer from 1 through 52,428,800; the default is 52,428,800
bytes. The admin upload picker accepts up to 20 files at a time and sends at
most two uploads concurrently. Set the same file-size limit in the backend
deployment environment and ensure any reverse proxy accepts requests of that
size.
`RAFA_MEDIA_MAX_UPLOAD_COUNT` optionally sets the number of files that can be
queued at once (1–100, default 20). The admin reads both limits from the
authenticated File Manager configuration endpoint.

Image bytes are checked and decoded before upload. The backend records image
dimensions and writes WebP optimized and thumbnail variants. Other supported
file types are checked against their content signatures or strict UTF-8 text
decoding. Unsupported types, including SVG and archive formats, are rejected.

## Protected API

- `GET /api/admin/file-manager/assets` — paginated search, folder, type, date,
  size, recent/starred and sort filters; returns signed previews and usage.
- `GET /api/admin/file-manager/folders` and `POST .../folders` — nested folder
  navigation and creation.
- `GET /api/admin/file-manager/collections`, `POST .../collections`,
  `PATCH .../collections/:id`, and `DELETE .../collections/:id` — create,
  rename, and soft-archive reusable asset collections.
- `POST .../collections/:id/assets` and `DELETE .../collections/:id/assets` —
  add selected assets to a collection or remove its membership without deleting
  the underlying assets. The asset listing accepts `collectionId` for a
  paginated collection view.
- `POST /api/admin/file-manager/upload` — one validated binary upload per
  request; the dashboard manages the multi-file queue and retry/cancel UI.
- `PATCH /api/admin/file-manager/assets/:id` — display name, alt text,
  description, category, reusable tags, starred state and folder.
- `POST /api/admin/file-manager/archive` — soft-archives unreferenced assets.

Archives retain their private Storage objects. Referenced assets are rejected
with their usage records rather than being made unavailable or physically
deleted. Reassign or remove a reference in its owning content workflow before
archiving. Permanent object deletion and reference reassignment are
intentionally not exposed by this initial File Manager workflow.

## Validation

Run the focused backend checks and production build with:

```powershell
node --test backend/test/file-manager-routes.test.js backend/test/file-manager-upload.test.js
npm run build
```
