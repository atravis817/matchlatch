-- Standalone, Awin-free PG17 Customer AI Metering & Budget Controls (pgqkucqoscjgxabfgwtr).
-- Unapplied proposal; requires Sam & Queen clearance before apply.
-- Replaces legacy Awin-coupled catalog_staff_ai_limits.sql / catalog_ai_cost_controls.sql
-- dependency on matchlatch_awin_products / matchlatch_refresh_requests for isolated Customer Preview.
-- Shared advisory lock 9118944 serializes all styling + web_discovery reservations against the $5.00 hard cap / $3.00 alert.

CREATE TABLE IF NOT EXISTS public.matchlatch_ai_usage (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  reserved_usd numeric NOT NULL DEFAULT 0.025,
  input_tokens integer NOT NULL DEFAULT 0,
  output_tokens integer NOT NULL DEFAULT 0,
  actual_usd numeric,
  outcome text NOT NULL DEFAULT 'reserved',
  operation text NOT NULL DEFAULT 'styling',
  search_calls integer NOT NULL DEFAULT 0,
  reconciled_at timestamptz,
  reconciliation_note text,
  reconciliation_count integer NOT NULL DEFAULT 0,
  reconciliation_final boolean NOT NULL DEFAULT false
);

ALTER TABLE public.matchlatch_ai_usage ADD COLUMN IF NOT EXISTS reconciled_at timestamptz;
ALTER TABLE public.matchlatch_ai_usage ADD COLUMN IF NOT EXISTS reconciliation_note text;
ALTER TABLE public.matchlatch_ai_usage ADD COLUMN IF NOT EXISTS reconciliation_count integer NOT NULL DEFAULT 0;
ALTER TABLE public.matchlatch_ai_usage ADD COLUMN IF NOT EXISTS reconciliation_final boolean NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS matchlatch_ai_usage_user_time
  ON public.matchlatch_ai_usage (user_id, created_at);

ALTER TABLE public.matchlatch_ai_usage ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.matchlatch_ai_usage FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.matchlatch_ai_usage TO service_role;

CREATE OR REPLACE FUNCTION public.matchlatch_ai_reserve(p_user uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  n integer;
  mine integer;
  recent integer;
  month_cost numeric;
  usage_id uuid;
BEGIN
  IF p_user IS NULL THEN
    RAISE EXCEPTION 'INVALID_USER_ID';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(9118944);
  SELECT COALESCE(SUM(GREATEST(reserved_usd, COALESCE(actual_usd, 0))), 0)
    INTO month_cost
    FROM public.matchlatch_ai_usage
   WHERE created_at >= pg_catalog.date_trunc('month', pg_catalog.now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';
  SELECT COUNT(*)
    INTO n
    FROM public.matchlatch_ai_usage
   WHERE created_at >= pg_catalog.date_trunc('day', pg_catalog.now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';
  SELECT COUNT(*), COUNT(*) FILTER (WHERE created_at > pg_catalog.now() - interval '1 minute')
    INTO mine, recent
    FROM public.matchlatch_ai_usage
   WHERE user_id = p_user
     AND created_at >= pg_catalog.date_trunc('day', pg_catalog.now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';
  IF month_cost + 0.025 > 5 OR n >= 10 OR mine >= 5 OR recent >= 2 THEN
    RETURN pg_catalog.jsonb_build_object('allowed', false, 'alert', month_cost >= 3);
  END IF;
  INSERT INTO public.matchlatch_ai_usage (user_id, operation, reserved_usd)
  VALUES (p_user, 'styling', 0.025)
  RETURNING id INTO usage_id;
  RETURN pg_catalog.jsonb_build_object('allowed', true, 'usage_id', usage_id, 'remaining', 4 - mine, 'alert', month_cost + 0.025 >= 3);
END;
$$;

REVOKE ALL ON FUNCTION public.matchlatch_ai_reserve(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.matchlatch_ai_reserve(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.matchlatch_ai_meter(p_id uuid, p_input integer, p_output integer, p_outcome text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_input integer := GREATEST(0, COALESCE(p_input, 0));
  v_output integer := GREATEST(0, COALESCE(p_output, 0));
  v_outcome text := COALESCE(NULLIF(pg_catalog.btrim(pg_catalog.left(COALESCE(p_outcome, ''), 30)), ''), 'failed_usage_unknown');
  v_settled boolean := false;
BEGIN
  IF p_id IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('settled', false);
  END IF;
  IF v_outcome = 'reserved' THEN
    v_outcome := 'invalid_outcome';
  END IF;
  UPDATE public.matchlatch_ai_usage
     SET input_tokens = v_input,
         output_tokens = v_output,
         actual_usd = (v_input * 0.75 + v_output * 4.5) / 1000000,
         outcome = v_outcome
   WHERE id = p_id
     AND operation = 'styling'
     AND outcome = 'reserved'
     AND reconciled_at IS NULL;
  v_settled := FOUND;
  RETURN pg_catalog.jsonb_build_object('settled', v_settled);
END;
$$;

REVOKE ALL ON FUNCTION public.matchlatch_ai_meter(uuid, integer, integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.matchlatch_ai_meter(uuid, integer, integer, text) TO service_role;

CREATE OR REPLACE FUNCTION public.matchlatch_ai_reconcile_usage(
  p_id uuid,
  p_actual_usd numeric,
  p_input integer DEFAULT NULL,
  p_output integer DEFAULT NULL,
  p_note text DEFAULT 'reconciled',
  p_final boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_outcome text;
  v_prev_usd numeric;
  v_new_usd numeric;
  v_final boolean;
  v_count integer;
  v_note text := COALESCE(NULLIF(pg_catalog.btrim(pg_catalog.left(COALESCE(p_note, ''), 120)), ''), 'reconciled');
BEGIN
  IF p_id IS NULL
     OR p_actual_usd IS NULL
     OR NOT (p_actual_usd >= 0 AND p_actual_usd <= 100)
     OR p_final IS NULL
     OR (p_input IS NOT NULL AND p_input < 0)
     OR (p_output IS NOT NULL AND p_output < 0) THEN
    RETURN pg_catalog.jsonb_build_object('reconciled', false, 'reason', 'invalid_arguments');
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(9118944);
  SELECT outcome, COALESCE(actual_usd, 0), reconciliation_final, reconciliation_count
    INTO v_outcome, v_prev_usd, v_final, v_count
    FROM public.matchlatch_ai_usage
   WHERE id = p_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('reconciled', false, 'reason', 'not_found');
  END IF;
  IF v_final THEN
    RETURN pg_catalog.jsonb_build_object('reconciled', false, 'reason', 'already_finalized', 'outcome', v_outcome, 'actual_usd', v_prev_usd);
  END IF;
  IF NOT (
    v_outcome IN (
      'reserved',
      'failed',
      'failed_usage_unknown',
      'request_failed',
      'parse_failed',
      'empty_output',
      'invalid_schema',
      'unmetered_usage_retained'
    )
    OR pg_catalog.left(v_outcome, 5) = 'http_'
  ) THEN
    RETURN pg_catalog.jsonb_build_object('reconciled', false, 'reason', 'outcome_not_reconcilable', 'outcome', v_outcome);
  END IF;
  IF p_actual_usd < v_prev_usd THEN
    RETURN pg_catalog.jsonb_build_object('reconciled', false, 'reason', 'non_monotonic_decrease', 'previous_usd', v_prev_usd, 'requested_usd', p_actual_usd);
  END IF;
  v_new_usd := GREATEST(v_prev_usd, p_actual_usd);
  UPDATE public.matchlatch_ai_usage
     SET input_tokens = CASE WHEN p_input IS NOT NULL THEN GREATEST(input_tokens, p_input) ELSE input_tokens END,
         output_tokens = CASE WHEN p_output IS NOT NULL THEN GREATEST(output_tokens, p_output) ELSE output_tokens END,
         actual_usd = v_new_usd,
         reconciled_at = pg_catalog.now(),
         reconciliation_note = v_note,
         reconciliation_count = v_count + 1,
         reconciliation_final = p_final
   WHERE id = p_id;
  RETURN pg_catalog.jsonb_build_object(
    'reconciled', true,
    'outcome', v_outcome,
    'previous_usd', v_prev_usd,
    'actual_usd', v_new_usd,
    'reconciliation_count', v_count + 1,
    'reconciliation_final', p_final
  );
END;
$$;

REVOKE ALL ON FUNCTION public.matchlatch_ai_reconcile_usage(uuid, numeric, integer, integer, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.matchlatch_ai_reconcile_usage(uuid, numeric, integer, integer, text, boolean) TO service_role;
