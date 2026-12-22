-- Run in Supabase SQL Editor. Only aggregated results leave PostgreSQL.
create or replace function public.dashboard_trends(
  p_from date, p_to date, p_filter text, p_catalogues jsonb
) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  grain text := case when p_to - p_from < 45 then 'day'
                     when p_to - p_from < 120 then 'week' else 'month' end;
  result jsonb;
begin
  if not exists (select 1 from public.profiles
    where id = auth.uid() and "isActive" and role = 'admin') then
    raise exception 'Active admin required';
  end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 400 then
    raise exception 'Invalid report dates';
  end if;

  with mapping as (
    select distinct on (lower(trim(t))) lower(trim(t)) as kind, c->>'key' as lob
    from jsonb_array_elements(p_catalogues) with ordinality as catalogues(c, pos)
    cross join lateral jsonb_array_elements_text(c->'orderTypes') as types(t)
    order by lower(trim(t)), pos
  ), scoped as not materialized (
    select o.id, o."orderDate" as day, nullif(o."customerId", '') as buyer,
      coalesce(nullif(trim(o."orderType"), ''), 'غير محدد') as channel,
      o."orderStatus" as status, coalesce(o."orderTotal", 0) as amount,
      coalesce(nullif(trim(o."orderReceiver"), ''), trim(o."createdBy"), '') as receiver
    from public.orders o left join mapping m on m.kind = lower(trim(o."orderType"))
    where p_filter = 'all' or case when p_filter = 'exclude_instashop'
      then coalesce(m.lob, 'online') <> 'instashop' else coalesce(m.lob, 'online') = p_filter end
  ), history as (
    select day, buyer, status, amount, channel, id
    from scoped where day between (date_trunc('month', p_from::timestamp) - interval '1 month')::date and p_to
  ), selected as (
    select date_trunc(grain, day::timestamp)::date as bucket, buyer, status, amount, channel,
      exists (select 1 from public.complaints c where c."linkedOrderId" = h.id) as complained
    from history h where day >= p_from
  ), metrics as (
    select bucket, count(*) as orders,
      count(*) filter (where status = 'لاغي') as cancelled,
      count(*) filter (where status = 'تم') as delivered,
      count(*) filter (where status = 'تم' and complained) as complaints,
      count(distinct buyer) filter (where status = 'تم') as active,
      count(buyer) filter (where status = 'تم') as identified,
      sum(amount) filter (where status = 'تم' and buyer is not null) as buyer_revenue
    from selected group by grouping sets ((bucket), ())
  ), mix as (
    select bucket, jsonb_object_agg(channel, revenue) as channels, sum(revenue) as revenue
    from (
      select bucket, channel, sum(amount) as revenue from selected where status = 'تم'
      group by grouping sets ((bucket, channel), (channel))
    ) x group by bucket
  ), targets as (
    select bucket, sum(quantity) as units from (
      select date_trunc(grain, d."deliveredAt" at time zone 'Africa/Cairo')::date as bucket, i.quantity
      from public.order_delivery d join scoped o on o.id = d."orderId"
      join public.order_items i on i."orderId" = o.id
      join public.products p on p.id = i."productId"
      where d."deliveryStatus" = 'تم التوصيل' and o.status is distinct from 'لاغي'
        and o.receiver <> 'الفرع' and p."isTargeted" and i.quantity > 0
        and d."deliveredAt" >= (p_from::timestamp at time zone 'Africa/Cairo')
        and d."deliveredAt" < ((p_to + 1)::timestamp at time zone 'Africa/Cairo')
    ) items group by grouping sets ((bucket), ())
  ), periods as (
    select d::date as bucket from generate_series(date_trunc(grain, p_from::timestamp),
      p_to::timestamp, ('1 ' || grain)::interval) d
    union all select null::date
  ), points as (
    select b.bucket, jsonb_build_object(
      'start', greatest(b.bucket, p_from),
      'end', least((b.bucket + ('1 ' || grain)::interval)::date - 1, p_to),
      'orders', coalesce(m.orders, 0), 'delivered', coalesce(m.delivered, 0),
      'cancelled', coalesce(m.cancelled, 0), 'complaints', coalesce(m.complaints, 0),
      'active', coalesce(m.active, 0), 'identified', coalesce(m.identified, 0),
      'buyerRevenue', coalesce(m.buyer_revenue, 0), 'revenue', coalesce(x.revenue, 0),
      'channels', coalesce(x.channels, '{}'::jsonb), 'units', coalesce(t.units, 0)
    ) as point
    from periods b
    left join metrics m on m.bucket is not distinct from b.bucket
    left join mix x on x.bucket is not distinct from b.bucket
    left join targets t on t.bucket is not distinct from b.bucket
  ), buyers as (
    select date_trunc('month', day::timestamp)::date as month, buyer,
      bool_or(day >= p_from) as in_range
    from history where status = 'تم' and buyer is not null group by 1, 2
  ), cohorts as (
    select d::date as month, count(prev.buyer) as base, count(curr.buyer) as retained
    from generate_series(date_trunc('month', p_from::timestamp), p_to::timestamp, interval '1 month') d
    left join buyers prev on prev.month = (d - interval '1 month')::date
    left join buyers curr on curr.month = d::date and curr.buyer = prev.buyer and curr.in_range
    group by d
  )
  select jsonb_build_object('grain', grain,
    'total', (select point from points where bucket is null),
    'points', (select jsonb_agg(point order by bucket) from points where bucket is not null),
    'cohorts', (select jsonb_agg(c order by month) from cohorts c)
  ) into result;
  return result;
end;
$$;
revoke execute on function public.dashboard_trends(date,date,text,jsonb) from public, anon;
grant execute on function public.dashboard_trends(date,date,text,jsonb) to authenticated;
notify pgrst, 'reload schema';
