create table public.website_analytics_daily (
  activity_date date not null,
  hour_utc smallint not null check (hour_utc between 0 and 23),
  page_path text not null check (
    page_path in ('/', '/index.html', '/apparels.html', '/contact.html', '/cart.html')
  ),
  page_views bigint not null default 0 check (page_views >= 0),
  updated_at timestamptz not null default now(),
  primary key (activity_date, hour_utc, page_path)
);

create index website_analytics_daily_date
  on public.website_analytics_daily (activity_date desc, page_path);

alter table public.website_analytics_daily enable row level security;
revoke all on public.website_analytics_daily from public, anon, authenticated;
grant select, insert, update on public.website_analytics_daily to service_role;

create function public.record_public_website_page_view(
  p_page_path text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_page_path is null
      or p_page_path not in ('/', '/index.html', '/apparels.html', '/contact.html', '/cart.html') then
    raise exception 'Website analytics event is invalid.' using errcode = '22023';
  end if;

  insert into public.website_analytics_daily as daily (
    activity_date, hour_utc, page_path, page_views, updated_at
  )
  values (
    pg_catalog.timezone('UTC', pg_catalog.now())::date,
    extract(hour from pg_catalog.timezone('UTC', pg_catalog.now()))::smallint,
    p_page_path,
    1,
    pg_catalog.now()
  )
  on conflict (activity_date, hour_utc, page_path) do update
  set page_views = daily.page_views + 1,
      updated_at = pg_catalog.now();
end
$$;

revoke all on function public.record_public_website_page_view(text)
  from public, anon, authenticated;
grant execute on function public.record_public_website_page_view(text)
  to service_role;

create function public.get_admin_analytics(
  p_actor_user_id uuid,
  p_period_days integer default 30
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  has_reports boolean;
  can_inquiries boolean;
  can_quotes boolean;
  can_bookings boolean;
  can_finance_bookings boolean;
  can_orders boolean;
  can_inventory boolean;
  can_customers boolean;
  can_audit boolean;
  can_users boolean;
  can_website boolean;
  start_date date;
  overview_metrics jsonb;
  overview_trend jsonb;
  inquiry_types jsonb;
  commerce_funnel jsonb;
  commerce_statuses jsonb;
  commerce_monthly jsonb;
  finance_metrics jsonb;
  finance_trend jsonb;
  finance_waterfall jsonb;
  operations_statuses jsonb;
  operations_heatmap jsonb;
  inventory_metrics jsonb;
  inventory_treemap jsonb;
  inventory_movement jsonb;
  admin_timeline jsonb;
  admin_actions jsonb;
  admin_roles jsonb;
  website_daily jsonb;
  website_pages jsonb;
  website_heatmap jsonb;
begin
  if p_period_days is null or p_period_days not in (7, 30, 90, 365) then
    raise exception 'Analytics period is invalid.' using errcode = '22023';
  end if;
  if not public.stage4_actor_has_permission(p_actor_user_id, 'dashboard.read')
      and not public.stage4_actor_has_permission(p_actor_user_id, 'reports.read') then
    raise exception 'Dashboard read permission is required.' using errcode = '42501';
  end if;

  has_reports := public.stage4_actor_has_permission(p_actor_user_id, 'reports.read');
  can_inquiries := has_reports or public.stage4_actor_has_permission(p_actor_user_id, 'inquiries.read');
  can_quotes := has_reports or public.stage4_actor_has_permission(p_actor_user_id, 'quotes.read');
  can_bookings := has_reports
    or public.stage4_actor_has_permission(p_actor_user_id, 'bookings.read')
    or public.stage4_actor_has_permission(p_actor_user_id, 'calendar.read');
  can_finance_bookings := has_reports
    or public.stage4_actor_has_permission(p_actor_user_id, 'bookings.read');
  can_orders := has_reports or public.stage4_actor_has_permission(p_actor_user_id, 'apparel.orders.read');
  can_inventory := has_reports or public.stage4_actor_has_permission(p_actor_user_id, 'apparel.inventory.read');
  can_customers := has_reports or public.stage4_actor_has_permission(p_actor_user_id, 'customers.read');
  can_audit := has_reports or public.stage4_actor_has_permission(p_actor_user_id, 'audit.read');
  can_users := public.stage4_actor_has_permission(p_actor_user_id, 'users.read');
  can_website := has_reports or public.stage4_actor_has_permission(p_actor_user_id, 'content.read');
  start_date := current_date - (p_period_days - 1);

  select pg_catalog.jsonb_build_array(
    pg_catalog.jsonb_build_object('key', 'inquiries', 'label', 'Inquiries',
      'value', case when can_inquiries then (
        select pg_catalog.count(*) from public.inquiries
        where can_inquiries and created_at >= start_date::timestamptz
      ) else null end),
    pg_catalog.jsonb_build_object('key', 'quotes', 'label', 'Quotes',
      'value', case when can_quotes then (
        select pg_catalog.count(*) from public.quotes
        where can_quotes and archived_at is null and created_at >= start_date::timestamptz
      ) else null end),
    pg_catalog.jsonb_build_object('key', 'bookings', 'label', 'Bookings',
      'value', case when can_bookings then (
        select pg_catalog.count(*) from public.bookings
        where can_bookings and created_at >= start_date::timestamptz and status <> 'cancelled'
      ) else null end),
    pg_catalog.jsonb_build_object('key', 'customers', 'label', 'Customers',
      'value', case when can_customers then (
        select pg_catalog.count(*) from public.customers
        where can_customers and archived_at is null
      ) else null end),
    pg_catalog.jsonb_build_object('key', 'apparelOrders', 'label', 'Apparel orders',
      'value', case when can_orders then (
        select pg_catalog.count(*) from public.apparel_orders
        where can_orders and created_at >= start_date::timestamptz and status <> 'cancelled'
      ) else null end)
  )
  into overview_metrics;

  with days as (
    select series::date as activity_date
    from pg_catalog.generate_series(start_date, current_date, interval '1 day') as series
  ),
  inquiry_counts as (
    select pg_catalog.timezone('UTC', created_at)::date as activity_date, pg_catalog.count(*) as amount
    from public.inquiries
    where can_inquiries and created_at >= start_date::timestamptz
    group by 1
  ),
  booking_counts as (
    select pg_catalog.timezone('UTC', created_at)::date as activity_date, pg_catalog.count(*) as amount
    from public.bookings
    where can_bookings and status <> 'cancelled' and created_at >= start_date::timestamptz
    group by 1
  ),
  cash_counts as (
    select payment_day as activity_date, pg_catalog.sum(amount_minor) as amount_minor
    from (
      select pg_catalog.timezone('UTC', received_at)::date as payment_day, amount_minor
      from public.booking_payments
      where can_finance_bookings and received_at >= start_date::timestamptz
      union all
      select pg_catalog.timezone('UTC', payment_confirmed_at)::date, subtotal_minor
      from public.apparel_orders
      where can_orders and payment_confirmed_at >= start_date::timestamptz
        and status not in ('cancelled', 'returned')
    ) as payments
    group by payment_day
  )
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'date', days.activity_date,
    'inquiries', case when can_inquiries then coalesce(inquiry_counts.amount, 0) else null end,
    'bookings', case when can_bookings then coalesce(booking_counts.amount, 0) else null end,
    'cashMinor', case when can_finance_bookings or can_orders then coalesce(cash_counts.amount_minor, 0) else null end
  ) order by days.activity_date), '[]'::jsonb)
  into overview_trend
  from days
  left join inquiry_counts using (activity_date)
  left join booking_counts using (activity_date)
  left join cash_counts using (activity_date);

  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'name', type, 'value', amount
  ) order by amount desc), '[]'::jsonb)
  into inquiry_types
  from (
    select type, pg_catalog.count(*) as amount
    from public.inquiries
    where can_inquiries and created_at >= start_date::timestamptz
    group by type
  ) as type_counts;

  select pg_catalog.jsonb_build_array(
    pg_catalog.jsonb_build_object('stage', 'Inquiries', 'value', case when can_inquiries then (
      select pg_catalog.count(*) from public.inquiries
      where can_inquiries and created_at >= start_date::timestamptz
    ) else null end),
    pg_catalog.jsonb_build_object('stage', 'Quoted', 'value', case when can_inquiries and can_quotes then (
      select pg_catalog.count(distinct quote.inquiry_id)
      from public.quotes as quote
      join public.inquiries as inquiry on inquiry.id = quote.inquiry_id
      where can_inquiries and can_quotes and quote.archived_at is null
        and inquiry.created_at >= start_date::timestamptz
    ) else null end),
    pg_catalog.jsonb_build_object('stage', 'Booked', 'value', case when can_inquiries and can_bookings then (
      select pg_catalog.count(distinct booking.source_inquiry_id)
      from public.bookings as booking
      join public.inquiries as inquiry on inquiry.id = booking.source_inquiry_id
      where can_inquiries and can_bookings and booking.status <> 'cancelled'
        and inquiry.created_at >= start_date::timestamptz
    ) else null end)
  )
  into commerce_funnel;

  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'name', status, 'value', amount
  ) order by amount desc), '[]'::jsonb)
  into commerce_statuses
  from (
    select status, pg_catalog.count(*) as amount
    from public.inquiries
    where can_inquiries and created_at >= start_date::timestamptz
    group by status
  ) as status_counts;

  with months as (
    select date_trunc('month', series)::date as month_start
    from pg_catalog.generate_series(
      date_trunc('month', start_date::timestamptz),
      date_trunc('month', current_date::timestamptz),
      interval '1 month'
    ) as series
  ),
  booking_counts as (
    select date_trunc('month', created_at)::date as month_start, pg_catalog.count(*) as amount
    from public.bookings
    where can_bookings and status <> 'cancelled' and created_at >= start_date::timestamptz
    group by 1
  ),
  order_counts as (
    select date_trunc('month', created_at)::date as month_start, pg_catalog.count(*) as amount
    from public.apparel_orders
    where can_orders and status <> 'cancelled' and created_at >= start_date::timestamptz
    group by 1
  )
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'month', months.month_start,
    'bookings', case when can_bookings then coalesce(booking_counts.amount, 0) else null end,
    'apparelOrders', case when can_orders then coalesce(order_counts.amount, 0) else null end
  ) order by months.month_start), '[]'::jsonb)
  into commerce_monthly
  from months
  left join booking_counts using (month_start)
  left join order_counts using (month_start);

  select pg_catalog.jsonb_build_array(
    pg_catalog.jsonb_build_object('key', 'bookedMinor', 'label', 'Booking value',
      'value', case when can_finance_bookings then coalesce((
        select pg_catalog.sum(agreed_price_minor) from public.bookings
        where can_finance_bookings and status <> 'cancelled'
          and created_at >= start_date::timestamptz
      ), 0) else null end),
    pg_catalog.jsonb_build_object('key', 'receivedMinor', 'label', 'Payments received',
      'value', case when can_finance_bookings or can_orders then coalesce((
        select pg_catalog.sum(amount_minor) from public.booking_payments
        where can_finance_bookings and received_at >= start_date::timestamptz
      ), 0) + coalesce((
        select pg_catalog.sum(subtotal_minor) from public.apparel_orders
        where can_orders and payment_confirmed_at >= start_date::timestamptz
          and status not in ('cancelled', 'returned')
      ), 0) else null end),
    pg_catalog.jsonb_build_object('key', 'outstandingMinor', 'label', 'Booking balance due',
      'value', case when can_finance_bookings then coalesce((
        select pg_catalog.sum(greatest(
          booking.agreed_price_minor - coalesce(paid.amount_minor, 0), 0
        ))
        from public.bookings as booking
        left join (
          select booking_id, pg_catalog.sum(amount_minor) as amount_minor
          from public.booking_payments group by booking_id
        ) as paid on paid.booking_id = booking.id
        where can_finance_bookings and booking.status in ('scheduled', 'confirmed')
      ), 0) else null end)
  )
  into finance_metrics;

  with days as (
    select series::date as activity_date
    from pg_catalog.generate_series(start_date, current_date, interval '1 day') as series
  ),
  payments as (
    select payment_day as activity_date, pg_catalog.sum(amount_minor) as amount_minor
    from (
      select pg_catalog.timezone('UTC', received_at)::date as payment_day, amount_minor
      from public.booking_payments
      where can_finance_bookings and received_at >= start_date::timestamptz
      union all
      select pg_catalog.timezone('UTC', payment_confirmed_at)::date, subtotal_minor
      from public.apparel_orders
      where can_orders and payment_confirmed_at >= start_date::timestamptz
        and status not in ('cancelled', 'returned')
    ) as payment_rows
    group by payment_day
  )
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'date', days.activity_date,
    'receivedMinor', case when can_finance_bookings or can_orders
      then coalesce(payments.amount_minor, 0) else null end
  ) order by days.activity_date), '[]'::jsonb)
  into finance_trend
  from days left join payments using (activity_date);

  select pg_catalog.jsonb_build_array(
    pg_catalog.jsonb_build_object('label', 'Agreed booking value', 'value',
      case when can_finance_bookings then coalesce((select pg_catalog.sum(agreed_price_minor) from public.bookings
        where can_finance_bookings and status <> 'cancelled'
          and created_at >= start_date::timestamptz), 0) else null end),
    pg_catalog.jsonb_build_object('label', 'Booking payments received', 'value',
      case when can_finance_bookings or can_orders then
        coalesce((select pg_catalog.sum(amount_minor) from public.booking_payments
          where can_finance_bookings and received_at >= start_date::timestamptz), 0)
        + coalesce((select pg_catalog.sum(subtotal_minor) from public.apparel_orders
          where can_orders and payment_confirmed_at >= start_date::timestamptz
            and status not in ('cancelled', 'returned')), 0)
        else null end),
    pg_catalog.jsonb_build_object('label', 'Balance due', 'value',
      case when can_finance_bookings then coalesce((
        select pg_catalog.sum(greatest(
          booking.agreed_price_minor - coalesce(paid.amount_minor, 0), 0
        ))
        from public.bookings as booking
        left join (
          select booking_id, pg_catalog.sum(amount_minor) as amount_minor
          from public.booking_payments group by booking_id
        ) as paid on paid.booking_id = booking.id
        where can_finance_bookings and booking.status in ('scheduled', 'confirmed')
      ), 0) else null end)
  )
  into finance_waterfall;

  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'name', status, 'value', amount
  ) order by amount desc), '[]'::jsonb)
  into operations_statuses
  from (
    select status, pg_catalog.count(*) as amount
    from public.bookings
    where can_bookings and created_at >= start_date::timestamptz
    group by status
  ) as booking_status_counts;

  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'weekday', weekday, 'hour', hour_of_day, 'value', amount
  ) order by weekday, hour_of_day), '[]'::jsonb)
  into operations_heatmap
  from (
    select extract(isodow from booking_date)::integer as weekday,
      coalesce(extract(hour from start_time)::integer, 12) as hour_of_day,
      pg_catalog.count(*) as amount
    from public.bookings
    where can_bookings and status <> 'cancelled'
      and created_at >= start_date::timestamptz
    group by 1, 2
  ) as booking_heat;

  select pg_catalog.jsonb_build_object(
    'variants', pg_catalog.count(*),
    'lowStock', pg_catalog.count(*) filter (where available_quantity <= reorder_threshold),
    'outOfStock', pg_catalog.count(*) filter (where available_quantity <= 0),
    'unitsAvailable', coalesce(pg_catalog.sum(available_quantity), 0)
  )
  into inventory_metrics
  from public.product_inventory_balances
  where can_inventory;

  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'name', product_name, 'value', units_available
  ) order by units_available desc), '[]'::jsonb)
  into inventory_treemap
  from (
    select product_name, pg_catalog.sum(available_quantity) as units_available
    from public.product_inventory_balances
    where can_inventory
    group by product_name
    order by units_available desc
    limit 12
  ) as stock_by_product;

  with days as (
    select series::date as activity_date
    from pg_catalog.generate_series(start_date, current_date, interval '1 day') as series
  ),
  movements as (
    select pg_catalog.timezone('UTC', created_at)::date as activity_date,
      pg_catalog.sum(quantity_delta) as units_delta
    from public.inventory_movements
    where can_inventory and created_at >= start_date::timestamptz
    group by 1
  )
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'date', days.activity_date, 'unitsDelta', coalesce(movements.units_delta, 0)
  ) order by days.activity_date), '[]'::jsonb)
  into inventory_movement
  from days left join movements using (activity_date);

  with days as (
    select series::date as activity_date
    from pg_catalog.generate_series(start_date, current_date, interval '1 day') as series
  ),
  actions as (
    select pg_catalog.timezone('UTC', created_at)::date as activity_date,
      pg_catalog.count(*) as amount
    from public.audit_logs
    where can_audit and created_at >= start_date::timestamptz
    group by 1
  )
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'date', days.activity_date, 'actions', case when can_audit then coalesce(actions.amount, 0) else null end
  ) order by days.activity_date), '[]'::jsonb)
  into admin_timeline
  from days left join actions using (activity_date);

  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'name', action, 'value', amount
  ) order by amount desc), '[]'::jsonb)
  into admin_actions
  from (
    select action, pg_catalog.count(*) as amount
    from public.audit_logs
    where can_audit and created_at >= start_date::timestamptz
    group by action
    order by amount desc
    limit 8
  ) as action_counts;

  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'name', role_key, 'value', amount
  ) order by amount desc), '[]'::jsonb)
  into admin_roles
  from (
    select role_key, pg_catalog.count(*) as amount
    from public.admin_profiles
    where can_users and is_active
    group by role_key
  ) as profile_roles;

  with days as (
    select series::date as activity_date
    from pg_catalog.generate_series(start_date, current_date, interval '1 day') as series
  ),
  views as (
    select activity_date, pg_catalog.sum(page_views) as amount
    from public.website_analytics_daily
    where can_website and activity_date >= start_date
    group by activity_date
  )
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'date', days.activity_date, 'pageViews', coalesce(views.amount, 0)
  ) order by days.activity_date), '[]'::jsonb)
  into website_daily
  from days left join views using (activity_date);

  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'name', page_path, 'value', amount
  ) order by amount desc), '[]'::jsonb)
  into website_pages
  from (
    select page_path, pg_catalog.sum(page_views) as amount
    from public.website_analytics_daily
    where can_website and activity_date >= start_date
    group by page_path
    order by amount desc
    limit 10
  ) as page_counts;

  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'hour', hour_utc, 'value', amount
  ) order by hour_utc), '[]'::jsonb)
  into website_heatmap
  from (
    select hour_utc, pg_catalog.sum(page_views) as amount
    from public.website_analytics_daily
    where can_website and activity_date >= start_date
    group by hour_utc
  ) as hour_counts;

  return pg_catalog.jsonb_build_object(
    'range', pg_catalog.jsonb_build_object(
      'days', p_period_days, 'from', start_date, 'to', current_date
    ),
    'access', pg_catalog.jsonb_build_object(
      'inquiries', can_inquiries,
      'quotes', can_quotes,
      'bookings', can_bookings,
      'bookingFinance', can_finance_bookings,
      'orders', can_orders,
      'customers', can_customers,
      'inventory', can_inventory,
      'audit', can_audit,
      'users', can_users,
      'website', can_website
    ),
    'overview', pg_catalog.jsonb_build_object(
      'metrics', overview_metrics, 'daily', overview_trend, 'inquiryTypes', inquiry_types
    ),
    'commerce', pg_catalog.jsonb_build_object(
      'funnel', commerce_funnel, 'inquiryStatuses', commerce_statuses, 'monthly', commerce_monthly
    ),
    'finance', pg_catalog.jsonb_build_object(
      'metrics', finance_metrics, 'daily', finance_trend, 'waterfall', finance_waterfall
    ),
    'operations', pg_catalog.jsonb_build_object(
      'bookingStatuses', operations_statuses, 'bookingHeatmap', operations_heatmap
    ),
    'inventory', pg_catalog.jsonb_build_object(
      'metrics', inventory_metrics, 'treemap', inventory_treemap, 'movement', inventory_movement
    ),
    'administration', pg_catalog.jsonb_build_object(
      'timeline', admin_timeline, 'actions', admin_actions, 'roles', admin_roles
    ),
    'website', pg_catalog.jsonb_build_object(
      'daily', website_daily, 'pages', website_pages, 'hourly', website_heatmap
    )
  );
end
$$;

revoke all on function public.get_admin_analytics(uuid, integer)
  from public, anon, authenticated;
grant execute on function public.get_admin_analytics(uuid, integer)
  to service_role;
