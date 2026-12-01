-- Standalone, Awin-free PG17 Customer AI Metering & Budget Controls (pgqkucqoscjgxabfgwtr).
-- Unapplied proposal; requires Sam & Queen clearance before apply.
-- Replaces legacy Awin-coupled catalog_staff_ai_limits.sql / catalog_ai_cost_controls.sql
-- dependency on matchlatch_awin_products / matchlatch_refresh_requests for isolated Customer Preview.
-- Shared advisory lock 9118944 serializes all styling + web_discovery reservations against the $5.00 hard cap / $3.00 alert.

CREATE TABLE IF NOT EXISTS public.matchlatch_ai_usage (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  reserved_usd numeric NOT NULL DEFAULT 0.02,
  input_tokens integer NOT NULL DEFAULT 0,
  output_tokens integer NOT NULL DEFAULT 0,
  actual_usd numeric,
  outcome text NOT NULL DEFAULT 'reserved',
  operation text NOT NULL DEFAULT 'styling',
  search_calls integer NOT NULL DEFAULT 0
);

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
  IF month_cost + 0.02 > 5 OR n >= 10 OR mine >= 5 OR recent >= 2 THEN
    RETURN pg_catalog.jsonb_build_object('allowed', false, 'alert', month_cost >= 3);
  END IF;
  INSERT INTO public.matchlatch_ai_usage (user_id, operation, reserved_usd)
  VALUES (p_user, 'styling', 0.02)
  RETURNING id INTO usage_id;
  RETURN pg_catalog.jsonb_build_object('allowed', true, 'usage_id', usage_id, 'remaining', 4 - mine, 'alert', month_cost + 0.02 >= 3);
END;
$$;

REVOKE ALL ON FUNCTION public.matchlatch_ai_reserve(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.matchlatch_ai_reserve(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.matchlatch_ai_meter(p_id uuid, p_input integer, p_output integer, p_outcome text)
RETURNS void
LANGUAGE sql
SECURITY INVOKER
SET search_path = ''
AS $$
  UPDATE public.matchlatch_ai_usage
     SET input_tokens = GREATEST(0, p_input),
         output_tokens = GREATEST(0, p_output),
         actual_usd = (GREATEST(0, p_input) * 0.75 + GREATEST(0, p_output) * 4.5) / 1000000,
         outcome = pg_catalog.left(p_outcome, 30)
   WHERE id = p_id;
$$;

REVOKE ALL ON FUNCTION public.matchlatch_ai_meter(uuid, integer, integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.matchlatch_ai_meter(uuid, integer, integer, text) TO service_role;
