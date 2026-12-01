-- Trello #255 (Htly7kE8), build step 4d: the two visit push requests wait 30 seconds, not pg_net's default 5 (plan P15).
-- One night reorder is about 11 Jobber mutations; a push that runs longer than 5 seconds was cut off on our side while
-- the edge function kept going, so the request looked failed. The marker push already passes 30 s.
-- What changes, and nothing else: one argument added to the one net.http_post call in each of
--   public.fn_push_visit_to_jobber()                 (the trigger on every visit insert and update)
--   public.fn_request_jobber_push(bigint, text, jsonb) (the nets, the drift run, the buttons)
-- Both bodies copied from the live definitions, md5-guarded. Undo: 2026-12-01_rollback_push_timeout_30s.sql.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $pre$
BEGIN
  IF md5(pg_get_functiondef('public.fn_push_visit_to_jobber()'::regprocedure)) <> md5('CREATE OR REPLACE FUNCTION public.fn_push_visit_to_jobber()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''public''
AS $function$
DECLARE
  v_op      text;
  v_key     text;
  v_origin  text;
  v_changed jsonb := ''[]''::jsonb;
BEGIN
  IF current_setting(''app.suppress_jobber_push'', true) = ''on'' THEN
    RETURN NEW;
  END IF;

  v_op := CASE WHEN NEW.deleted_at IS NOT NULL OR NEW.visit_status IN (''cancelled'',''skipped'')
               THEN ''delete'' ELSE ''upsert'' END;

  IF v_op = ''delete''
     AND NEW.source IS DISTINCT FROM ''visit-calendar''
     AND NEW.source IS DISTINCT FROM ''supabase_cron'' THEN
    BEGIN
      v_origin := NULLIF(current_setting(''request.headers'', true), '''')::jsonb ->> ''origin'';
    EXCEPTION WHEN OTHERS THEN
      v_origin := NULL;
    END;
    IF v_origin IS NULL OR v_origin NOT LIKE ''http%'' THEN
      RETURN NEW;
    END IF;
  END IF;

  -- "On-purpose" diff. title and notes are now SEPARATE groups so a title-only edit never
  -- touches the Jobber instruction (and vice-versa).
  IF TG_OP = ''UPDATE'' THEN
    IF NEW.visit_date IS DISTINCT FROM OLD.visit_date
       OR NEW.start_at IS DISTINCT FROM OLD.start_at
       OR NEW.end_at   IS DISTINCT FROM OLD.end_at THEN
      v_changed := v_changed || to_jsonb(''schedule''::text);
    END IF;
    IF NEW.title IS DISTINCT FROM OLD.title THEN
      v_changed := v_changed || to_jsonb(''title''::text);
    END IF;
    IF NEW.notes IS DISTINCT FROM OLD.notes THEN
      v_changed := v_changed || to_jsonb(''notes''::text);
    END IF;
    IF NEW.team_rev IS DISTINCT FROM OLD.team_rev THEN
      v_changed := v_changed || to_jsonb(''crew''::text);
    END IF;
    IF NEW.line_items_rev IS DISTINCT FROM OLD.line_items_rev
       OR NEW.service_line_item_id IS DISTINCT FROM OLD.service_line_item_id THEN
      v_changed := v_changed || to_jsonb(''lineitems''::text);
    END IF;
    -- NEW 2026-07-10: completion is a two-way field-group. A deliberate complete/uncomplete
    -- (visit_status flips into ''completed'' or ''scheduled'') must reach Jobber via visitComplete/
    -- visitUncomplete. cancelled/skipped are NOT here (they set v_op=''delete'' above).
    IF NEW.visit_status IS DISTINCT FROM OLD.visit_status
       AND NEW.visit_status IN (''completed'',''scheduled'') THEN
      v_changed := v_changed || to_jsonb(''completion''::text);
    END IF;
  ELSE
    v_changed := ''["schedule","title","notes","crew","lineitems"]''::jsonb;  -- INSERT: full initial push
  END IF;

  SELECT decrypted_secret INTO v_key FROM vault.decrypted_secrets WHERE name = ''jobber_push_service_key'';
  IF v_key IS NULL THEN
    RAISE WARNING ''jobber_push_service_key vault secret missing; skipping push for visit %'', NEW.id;
    RETURN NEW;
  END IF;
  PERFORM net.http_post(
    url     := ''https://wbasvhvvismukaqdnouk.supabase.co/functions/v1/jobber-push-visit'',
    headers := jsonb_build_object(''Content-Type'', ''application/json'', ''Authorization'', ''Bearer '' || v_key),
    body    := jsonb_build_object(''op'', v_op, ''visit_id'', NEW.id, ''changed'', v_changed)
  );
  RETURN NEW;
END;
$function$
') THEN
    RAISE EXCEPTION 'fn_push_visit_to_jobber changed since it was read: rebuild this file'; END IF;
  IF md5(pg_get_functiondef('public.fn_request_jobber_push(bigint,text,jsonb)'::regprocedure)) <> md5('CREATE OR REPLACE FUNCTION public.fn_request_jobber_push(p_visit_id bigint, p_op text DEFAULT ''upsert''::text, p_changed jsonb DEFAULT ''["schedule", "title", "lineitems"]''::jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''public''
AS $function$
DECLARE v_key text;
BEGIN
  SELECT decrypted_secret INTO v_key FROM vault.decrypted_secrets WHERE name = ''jobber_push_service_key'';
  IF v_key IS NULL THEN RAISE WARNING ''jobber_push_service_key vault secret missing; skipping push for visit %'', p_visit_id; RETURN; END IF;
  -- p_changed defaults to the SAFE-IDEMPOTENT groups (schedule/title/lineitems), which is what this
  -- function hardcoded before 2026-09-09_1520, so a two-argument call is byte-identical to before.
  -- crew+notes stay excluded: empty-clobber-prone; the edge fn''s strict gate must only ever push
  -- them on a deliberate edit.
  -- A last-writer-wins push passes ''["schedule"]'': it is a decision about a start time and has no
  -- authority over the title or the line items (syncVisitLineItems mints shared JobLineItem objects
  -- on the job, and 80 of the 116 visits the reconciler touched in 45 days carry priced lines).
  PERFORM net.http_post(
    url     := ''https://wbasvhvvismukaqdnouk.supabase.co/functions/v1/jobber-push-visit'',
    headers := jsonb_build_object(''Content-Type'',''application/json'',''Authorization'',''Bearer ''||v_key),
    body    := jsonb_build_object(''op'', p_op, ''visit_id'', p_visit_id, ''changed'', coalesce(p_changed, ''["schedule","title","lineitems"]''::jsonb)));
END; $function$
') THEN
    RAISE EXCEPTION 'fn_request_jobber_push changed since it was read: rebuild this file'; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                 WHERE n.nspname = 'net' AND p.proname = 'http_post' AND pg_get_function_arguments(p.oid) ~ 'timeout_milliseconds') THEN
    RAISE EXCEPTION 'net.http_post takes no timeout_milliseconds here'; END IF;
END
$pre$;
CREATE OR REPLACE FUNCTION public.fn_push_visit_to_jobber()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_op      text;
  v_key     text;
  v_origin  text;
  v_changed jsonb := '[]'::jsonb;
BEGIN
  IF current_setting('app.suppress_jobber_push', true) = 'on' THEN
    RETURN NEW;
  END IF;

  v_op := CASE WHEN NEW.deleted_at IS NOT NULL OR NEW.visit_status IN ('cancelled','skipped')
               THEN 'delete' ELSE 'upsert' END;

  IF v_op = 'delete'
     AND NEW.source IS DISTINCT FROM 'visit-calendar'
     AND NEW.source IS DISTINCT FROM 'supabase_cron' THEN
    BEGIN
      v_origin := NULLIF(current_setting('request.headers', true), '')::jsonb ->> 'origin';
    EXCEPTION WHEN OTHERS THEN
      v_origin := NULL;
    END;
    IF v_origin IS NULL OR v_origin NOT LIKE 'http%' THEN
      RETURN NEW;
    END IF;
  END IF;

  -- "On-purpose" diff. title and notes are now SEPARATE groups so a title-only edit never
  -- touches the Jobber instruction (and vice-versa).
  IF TG_OP = 'UPDATE' THEN
    IF NEW.visit_date IS DISTINCT FROM OLD.visit_date
       OR NEW.start_at IS DISTINCT FROM OLD.start_at
       OR NEW.end_at   IS DISTINCT FROM OLD.end_at THEN
      v_changed := v_changed || to_jsonb('schedule'::text);
    END IF;
    IF NEW.title IS DISTINCT FROM OLD.title THEN
      v_changed := v_changed || to_jsonb('title'::text);
    END IF;
    IF NEW.notes IS DISTINCT FROM OLD.notes THEN
      v_changed := v_changed || to_jsonb('notes'::text);
    END IF;
    IF NEW.team_rev IS DISTINCT FROM OLD.team_rev THEN
      v_changed := v_changed || to_jsonb('crew'::text);
    END IF;
    IF NEW.line_items_rev IS DISTINCT FROM OLD.line_items_rev
       OR NEW.service_line_item_id IS DISTINCT FROM OLD.service_line_item_id THEN
      v_changed := v_changed || to_jsonb('lineitems'::text);
    END IF;
    -- NEW 2026-07-10: completion is a two-way field-group. A deliberate complete/uncomplete
    -- (visit_status flips into 'completed' or 'scheduled') must reach Jobber via visitComplete/
    -- visitUncomplete. cancelled/skipped are NOT here (they set v_op='delete' above).
    IF NEW.visit_status IS DISTINCT FROM OLD.visit_status
       AND NEW.visit_status IN ('completed','scheduled') THEN
      v_changed := v_changed || to_jsonb('completion'::text);
    END IF;
  ELSE
    v_changed := '["schedule","title","notes","crew","lineitems"]'::jsonb;  -- INSERT: full initial push
  END IF;

  SELECT decrypted_secret INTO v_key FROM vault.decrypted_secrets WHERE name = 'jobber_push_service_key';
  IF v_key IS NULL THEN
    RAISE WARNING 'jobber_push_service_key vault secret missing; skipping push for visit %', NEW.id;
    RETURN NEW;
  END IF;
  PERFORM net.http_post(
    url     := 'https://wbasvhvvismukaqdnouk.supabase.co/functions/v1/jobber-push-visit',
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_key),
    body    := jsonb_build_object('op', v_op, 'visit_id', NEW.id, 'changed', v_changed),
    timeout_milliseconds := 30000   -- Trello #255 P15: pg_net's 5 s default cut the edge function off mid-push
  );
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.fn_request_jobber_push(p_visit_id bigint, p_op text DEFAULT 'upsert'::text, p_changed jsonb DEFAULT '["schedule", "title", "lineitems"]'::jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_key text;
BEGIN
  SELECT decrypted_secret INTO v_key FROM vault.decrypted_secrets WHERE name = 'jobber_push_service_key';
  IF v_key IS NULL THEN RAISE WARNING 'jobber_push_service_key vault secret missing; skipping push for visit %', p_visit_id; RETURN; END IF;
  -- p_changed defaults to the SAFE-IDEMPOTENT groups (schedule/title/lineitems), which is what this
  -- function hardcoded before 2026-09-09_1520, so a two-argument call is byte-identical to before.
  -- crew+notes stay excluded: empty-clobber-prone; the edge fn's strict gate must only ever push
  -- them on a deliberate edit.
  -- A last-writer-wins push passes '["schedule"]': it is a decision about a start time and has no
  -- authority over the title or the line items (syncVisitLineItems mints shared JobLineItem objects
  -- on the job, and 80 of the 116 visits the reconciler touched in 45 days carry priced lines).
  PERFORM net.http_post(
    url     := 'https://wbasvhvvismukaqdnouk.supabase.co/functions/v1/jobber-push-visit',
    headers := jsonb_build_object('Content-Type','application/json','Authorization','Bearer '||v_key),
    body    := jsonb_build_object('op', p_op, 'visit_id', p_visit_id, 'changed', coalesce(p_changed, '["schedule","title","lineitems"]'::jsonb)),
    timeout_milliseconds := 30000);   -- Trello #255 P15
END; $function$;
DO $verify$
BEGIN
  IF pg_get_functiondef('public.fn_push_visit_to_jobber()'::regprocedure) !~ 'timeout_milliseconds := 30000'
     OR pg_get_functiondef('public.fn_request_jobber_push(bigint,text,jsonb)'::regprocedure) !~ 'timeout_milliseconds := 30000' THEN
    RAISE EXCEPTION 'VERIFY failed'; END IF;
END
$verify$;
COMMIT;
