begin;
set local lock_timeout = '2s';
set local statement_timeout = '12s';

-- One lease and an opaque last-seen map. Never store account data or media here.
create table public.pitcht_recovery_clock (
  singleton boolean primary key default true check (singleton),
  worker uuid, expires timestamptz, seen jsonb not null default '{}'
);
alter table public.pitcht_recovery_clock enable row level security;
revoke all on public.pitcht_recovery_clock from public, anon, authenticated, service_role;
grant select, update on public.pitcht_recovery_clock to service_role;
insert into public.pitcht_recovery_clock default values;

-- Read Storage metadata only. All copies and expiry use the Storage API.
create function public.pitcht_recovery_scan(p_worker uuid, p_release boolean default false)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  prior jsonb;
  inventory jsonb;
  remembered jsonb;
begin
  if p_worker is null then raise exception 'Worker required'; end if;
  if p_release then
    update public.pitcht_recovery_clock set worker=null,expires=null where worker=p_worker;
    return jsonb_build_object('released',found);
  end if;
  update public.pitcht_recovery_clock set worker=p_worker, expires=now()+interval '6 minutes'
    where singleton and (worker is null or worker=p_worker or expires<now()) returning seen into prior;
  if not found then return '{"busy":true}'::jsonb; end if;

  if (select count(*) from storage.buckets where id in ('recordings','pitcht-recording-recovery')
      and public is false) <> 2 then raise exception 'Expected private buckets'; end if;
  -- Fail closed if an object policy could expose the separate recovery bucket.
  if not (select relrowsecurity from pg_class where oid='storage.objects'::regclass)
    or exists (select from pg_policies where schemaname='storage' and tablename='objects'
      and (coalesce(qual,with_check,'') not like '%bucket_id = ''recordings''::text%'
        or coalesce(with_check,qual,'') not like '%bucket_id = ''recordings''::text%'
        or lower(coalesce(qual,'')||coalesce(with_check,'')) like '% or %'))
  then raise exception 'Review storage isolation'; end if;

  with eligible as (
    select o.name as path, (o.metadata->>'size')::bigint as bytes, o.metadata->>'eTag' as tag,
      'v1/'||encode(sha256(convert_to(concat_ws(':',s.user_id,s.id,q.id,r.id,o.name),'UTF8')),'hex')
      ||'-'||encode(sha256(convert_to(concat_ws(':',o.id,o.version),'UTF8')),'hex') as key
    from public.recordings r
      join public.sessions s on s.id=r.session_id
      join public.questions q on q.id=r.question_id and q.session_id=s.id
      join storage.objects o on o.bucket_id='recordings' and o.name=r.video_url
        and o.owner_id=s.user_id::text and o.version is not null
        and split_part(o.name,'/',1)=s.user_id::text and split_part(o.name,'/',2)=s.id::text
    where not exists (select from public.account_deletion_requests d where d.user_id=s.user_id)
  ), copies as (
    select b.name as key,(b.metadata->>'size')::bigint as bytes, b.metadata->>'eTag' as tag,
      case when e.key is not null and e.bytes=(b.metadata->>'size')::bigint then now()
        else coalesce((prior->>b.name)::timestamptz,b.created_at) end as seen
    from storage.objects b left join eligible e on e.key=b.name
    where b.bucket_id='pitcht-recording-recovery'
  )
  select jsonb_build_object('at',now(),
    'sources',coalesce((select jsonb_agg(e) from eligible e),'[]'),
    'copies',coalesce((select jsonb_agg(c) from copies c),'[]'),
    'unlinked',(select count(*) from storage.objects o where o.bucket_id='recordings'
      and not exists (select from public.recordings r where r.video_url=o.name)),
    'missing',(select count(*) from public.recordings r where not exists
      (select from storage.objects o where o.bucket_id='recordings' and o.name=r.video_url))),
    coalesce((select jsonb_object_agg(key,seen) from copies),'{}')
    into inventory,remembered;
  update public.pitcht_recovery_clock set seen=remembered where worker=p_worker;
  return inventory;
end $$;
revoke all on function public.pitcht_recovery_scan(uuid,boolean) from public, anon, authenticated;
grant execute on function public.pitcht_recovery_scan(uuid,boolean) to service_role;
notify pgrst, 'reload schema';
commit;
