-- The original INSERT policy was named for service_role but applied to PUBLIC.
-- Restrict only that policy. Preserve authenticated owners' existing SELECT access.
begin;
set local lock_timeout = '2s';
set local statement_timeout = '10s';
lock table public.sms_messages in access exclusive mode;

do $guard$
begin
  if not (select relrowsecurity from pg_class where oid = 'public.sms_messages'::regclass)
    or not exists (
      select 1 from pg_policies
      where schemaname = 'public' and tablename = 'sms_messages'
        and policyname = 'Service role can insert sms_messages'
        and cmd = 'INSERT' and permissive = 'PERMISSIVE'
        and roles = array['public']::name[] and with_check = 'true'
    ) or exists (
      select 1 from pg_policies
      where schemaname = 'public' and tablename = 'sms_messages'
        and cmd in ('ALL', 'INSERT', 'UPDATE', 'DELETE')
        and policyname <> 'Service role can insert sms_messages'
    )
  then
    raise exception 'Unexpected SMS message policies. Review before restricting inserts.';
  end if;
end
$guard$;

alter policy "Service role can insert sms_messages"
  on public.sms_messages to service_role;
commit;
