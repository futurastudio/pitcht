-- Additive. Existing clients continue to use their current tables and policies.
begin;
set local lock_timeout = '2s';
set local statement_timeout = '10s';

-- One request key for all retries of this exact set of generated questions.
create function public.start_pitcht_session(
  p_id uuid, p_owner uuid, p_type text, p_context text, p_questions jsonb
) returns uuid language plpgsql security invoker set search_path = '' as $$
declare
  expected jsonb;
  actual jsonb;
begin
  if auth.uid() is null or p_owner is distinct from auth.uid() then
    raise exception 'Sign in again' using errcode = '42501';
  end if;
  if p_id is null or p_context is null or length(p_context) > 20000
    or jsonb_typeof(p_questions) is distinct from 'array'
    or jsonb_array_length(p_questions) not between 1 and 50 then
    raise exception 'Invalid practice setup' using errcode = '22023';
  end if;
  insert into public.sessions(id, user_id, session_type, context, status)
    values (p_id, p_owner, p_type, p_context, 'in_progress')
    on conflict (id) do nothing;
  if found then
    insert into public.questions(id, session_id, question_text, question_type, difficulty, position)
      select (q->>'id')::uuid, p_id, nullif(btrim(q->>'text'), ''), nullif(btrim(q->>'type'), ''),
             coalesce((q->>'difficulty')::int, 3), n - 1
      from jsonb_array_elements(p_questions) with ordinality as t(q,n);
  else
    select jsonb_agg(jsonb_build_array((q->>'id')::uuid, btrim(q->>'text'), btrim(q->>'type'),
      coalesce((q->>'difficulty')::int,3)) order by n) into expected
      from jsonb_array_elements(p_questions) with ordinality as t(q,n);
    select jsonb_agg(jsonb_build_array(q.id, q.question_text, q.question_type, q.difficulty)
      order by q.position) into actual
    from public.sessions s join public.questions q on q.session_id=s.id
    where s.id=p_id and s.user_id=p_owner and s.status='in_progress'
      and s.session_type=p_type and s.context=p_context;
    if actual is distinct from expected then
      raise exception 'Practice request mismatch' using errcode = '22023';
    end if;
  end if;
  return p_id;
end $$;

-- Never commit a new row without the right account, question and complete upload.
-- Replaying a committed upload cannot overwrite later transcript or coaching work.
create function public.save_pitcht_take(
  p_id uuid, p_session uuid, p_question uuid, p_extension text,
  p_bytes bigint, p_duration int, p_metrics jsonb
) returns uuid language plpgsql security invoker set search_path = '' as $$
declare
  owner_id uuid := auth.uid();
  object_path text := owner_id::text || '/' || p_session::text || '/' || p_id::text || '.' || p_extension;
begin
  if owner_id is null or p_id is null or p_extension is null or p_extension not in
     ('webm','mp4','m4a','audio.webm','mov','mkv') or p_bytes is null or p_bytes < 1
     or p_duration is null or p_duration < 0 then
    raise exception 'Invalid take' using errcode = '22023';
  end if;
  if not exists (select 1 from public.sessions s join public.questions q on q.session_id=s.id
     where s.id=p_session and s.user_id=owner_id and q.id=p_question and s.status='in_progress') then
    raise exception 'Invalid practice question' using errcode = '42501';
  end if;
  if not exists (select 1 from storage.objects o where o.bucket_id='recordings'
       and o.name=object_path and (o.metadata->>'size')::bigint=p_bytes) then
    raise exception 'Upload not confirmed' using errcode = 'P0002';
  end if;
  insert into public.recordings(id,session_id,question_id,video_url,transcript,duration,
    eye_contact_percentage,gaze_stability,dominant_emotion,emotion_confidence,presence_score)
  values (p_id,p_session,p_question,object_path,'',p_duration,
    (p_metrics->>'eye_contact_percentage')::int,(p_metrics->>'gaze_stability')::int,
    p_metrics->>'dominant_emotion',(p_metrics->>'emotion_confidence')::int,(p_metrics->>'presence_score')::int)
  on conflict (id) do nothing;
  if not found and not exists (select 1 from public.recordings r
     where r.id=p_id and r.session_id=p_session and r.question_id=p_question and r.video_url=object_path) then
    raise exception 'Recording request mismatch' using errcode = '22023';
  end if;
  return p_id;
end $$;

revoke all on function public.start_pitcht_session(uuid,uuid,text,text,jsonb) from public, anon;
revoke all on function public.save_pitcht_take(uuid,uuid,uuid,text,bigint,int,jsonb) from public, anon;
grant execute on function public.start_pitcht_session(uuid,uuid,text,text,jsonb) to authenticated;
grant execute on function public.save_pitcht_take(uuid,uuid,uuid,text,bigint,int,jsonb) to authenticated;
notify pgrst, 'reload schema';
commit;
