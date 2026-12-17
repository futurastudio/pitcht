\set ON_ERROR_STOP on
-- Disposable cluster only. Never run the fixture setup on a hosted project.
create role anon;
create role authenticated;
create schema auth;
create schema storage;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.owner',true),'')::uuid $$;
create table public.sessions (id uuid primary key, user_id uuid not null, session_type text check(session_type in ('internship-interview','presentation','job-interview','sales-pitch')), context text not null,status text not null);
create table public.questions (id uuid primary key, session_id uuid references public.sessions(id),question_text text not null, question_type text not null,difficulty int check(difficulty between 1 and 5),position int not null);
create table public.recordings(id uuid primary key, session_id uuid references public.sessions(id),question_id uuid references public.questions(id),video_url text,transcript text,duration int,eye_contact_percentage int,gaze_stability int,dominant_emotion text,emotion_confidence int,presence_score int);
create table storage.objects (name text,bucket_id text,metadata jsonb);
alter table public.sessions enable row level security;
alter table public.recordings enable row level security;
alter table public.questions enable row level security;
alter table storage.objects enable row level security;
create policy owner on public.sessions using (user_id=auth.uid());
create policy owner on public.questions using (session_id in (select id from public.sessions where user_id=auth.uid()));
create policy owner on public.recordings using (session_id in (select id from public.sessions where user_id=auth.uid()));
create policy owner on storage.objects using (bucket_id='recordings' and split_part(name,'/',1)=auth.uid()::text);
grant usage on schema auth,storage to authenticated;
grant select,insert,update on all tables in schema public, storage to authenticated;
\ir ../../practice_saves.sql
do $$ begin
  assert not has_function_privilege('anon','public.start_pitcht_session(uuid,uuid,text,text,jsonb)','execute');
  assert not has_function_privilege('anon','public.save_pitcht_take(uuid,uuid,uuid,text,bigint,int,jsonb)','execute');
end $$;
set role authenticated;
do $$
declare
  u uuid := gen_random_uuid(); s uuid := gen_random_uuid(); t uuid := gen_random_uuid();
  q uuid := gen_random_uuid(); r uuid := gen_random_uuid();
  payload jsonb := jsonb_build_array(jsonb_build_object('id',q,'text','Why here?','type','behavioral','difficulty',3));
  bad jsonb := jsonb_build_object('id',gen_random_uuid(),'text','Bad','type','other','difficulty',9);
  path text := u::text||'/'||s::text||'/'||r::text||'.webm';
begin
  perform set_config('test.owner',u::text,true);
  begin
    perform public.start_pitcht_session(s,u,'internship-interview','sample',payload||bad); raise exception 'bad question accepted';
  exception when check_violation then null; end;
  assert (select count(*)=0 from public.sessions);
  assert (select count(*)=0 from public.questions);
  begin perform public.start_pitcht_session(s,u,'job-interview','sample','[]'); raise exception 'empty accepted';
  exception when invalid_parameter_value then null; end;
  assert public.start_pitcht_session(s,u,'internship-interview','sample',payload)=s;
  assert public.start_pitcht_session(s,u,'internship-interview','sample',payload)=s;
  assert (select count(*)=1 from public.sessions);
  assert (select count(*)=1 and min(position)=0 from public.questions);
  begin perform public.start_pitcht_session(s,u,'presentation','other',payload); raise exception 'changed request accepted';
  exception when invalid_parameter_value then null; end;
  begin perform public.start_pitcht_session(t,u,'presentation','other',payload); raise exception 'question reused';
  exception when unique_violation then null; end;
  assert not exists(select 1 from public.sessions where id=t);
  begin perform public.save_pitcht_take(r,s,q,'webm',123456,7,'{}'); raise exception 'missing upload accepted';
  exception when no_data_found then null; end;
  insert into storage.objects values(path,'recordings','{"size":123456}');
  begin perform public.save_pitcht_take(r,s,q,'webm',112,7,'{}'); raise exception 'short upload accepted';
  exception when no_data_found then null; end;
  begin perform public.save_pitcht_take(r,s,gen_random_uuid(),'webm',123456,7,'{}'); raise exception 'wrong question';
  exception when insufficient_privilege then null; end;
  assert public.save_pitcht_take(r,s,q,'webm',123456,7,'{}')=r;
  update public.recordings set transcript='Saved coaching' where id=r;
  assert public.save_pitcht_take(r,s,q,'webm',123456,7,'{}')=r;
  assert (select count(*)=1 and min(transcript)='Saved coaching' from public.recordings);
  perform set_config('test.owner',gen_random_uuid()::text,true);
  begin perform public.start_pitcht_session(s,u,'internship-interview','sample',payload); raise exception 'wrong account';
  exception when insufficient_privilege then null; end;
  begin perform public.save_pitcht_take(r,s,q,'webm',123456,7,'{}'); raise exception 'wrong account';
  exception when insufficient_privilege then null; end;
  assert (select count(*)=0 from public.recordings);
  raise notice 'PASS permissions, rollback, empty, replay, collision, owner, incomplete uploads, transcript preservation';
end $$;
