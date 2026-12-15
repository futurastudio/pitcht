-- Only extend the existing SMS trigger set. Abort on schema drift.
begin;
set local lock_timeout = '2s';
set local statement_timeout = '10s';
lock table public.sms_messages in access exclusive mode;

do $guard$
declare
  prior text;
begin
  select pg_get_expr(conbin, conrelid) into strict prior
    from pg_constraint
   where conrelid = 'public.sms_messages'::regclass
     and conname = 'sms_messages_trigger_check'
     and contype = 'c' and convalidated;

  if replace(prior, '"trigger"', 'trigger') is distinct from
    $expected$(trigger = ANY (ARRAY['inactivity_nudge'::text, 'weekly_recap'::text, 'score_milestone'::text, 'score_decline'::text, 'user_reply'::text]))$expected$
  then
    raise exception 'Unexpected SMS trigger constraint. Review before replacing.';
  end if;
end
$guard$;

alter table public.sms_messages
  drop constraint sms_messages_trigger_check,
  add constraint sms_messages_trigger_check check (trigger in (
    'inactivity_nudge', 'weekly_recap', 'score_milestone', 'score_decline',
    'user_reply', 'ai_reply'
  ));
commit;
