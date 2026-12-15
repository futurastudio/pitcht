-- One-shot, additive migration. If the table already exists, stop for review.
-- Settings keeps its support fallback until this migration is installed.
begin;
set local lock_timeout = '2s';
set local statement_timeout = '10s';

create table public.account_deletion_requests (
  user_id uuid primary key references auth.users(id) on delete cascade,
  request_id uuid not null unique default gen_random_uuid(),
  requested_at timestamptz not null default now(),
  status text not null default 'pending' check (status in ('pending', 'reviewing'))
);

alter table public.account_deletion_requests enable row level security;
revoke all on public.account_deletion_requests from public, anon, authenticated, service_role;
grant select, insert (user_id) on public.account_deletion_requests to service_role;
comment on table public.account_deletion_requests is
  'Verified deletion requests for operator review. One per account. Never cancels billing or erases user data.';
commit;

-- Operator review in the restricted SQL editor, oldest requests first:
-- select request_id, requested_at, status, user_id
-- from public.account_deletion_requests order by requested_at;
--
-- Confirm ownership against the exact auth UUID before marking a request
-- reviewing. Check live billing separately. A request never authorizes a
-- cancellation, customer removal or refund. Reconcile all private storage
-- prefixes and dependent rows before authorizing any account removal.
-- Escalate mismatches. Keep requests open until the work is verified.
-- Only removal of the referenced auth user clears the corresponding row.
