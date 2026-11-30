insert into public.permissions (permission_key, description) values
  ('security.sessions.read', 'View current and historical administrator sessions.'),
  ('security.sessions.revoke', 'Revoke the administrator’s own sessions.'),
  ('security.sessions.manage_all', 'View and revoke sessions for all administrators.'),
  ('security.policy.manage', 'Update administrator session security policies.')
on conflict (permission_key) do nothing;

insert into public.role_permissions (role_key, permission_key)
select roles.role_key, permissions.permission_key
from public.roles as roles
cross join (
  values ('security.sessions.read'), ('security.sessions.revoke')
) as permissions(permission_key)
where roles.role_key in ('admin', 'manager', 'inquiry_staff', 'catalogue_staff', 'viewer')
on conflict (role_key, permission_key) do nothing;

insert into public.role_permissions (role_key, permission_key)
select 'admin', permission_key
from unnest(array[
  'security.sessions.manage_all',
  'security.policy.manage'
]::text[]) as permissions(permission_key)
on conflict (role_key, permission_key) do nothing;
