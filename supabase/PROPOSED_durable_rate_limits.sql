-- SEC-09 Proposed Atomic Durable Rate Limit Migration (PG17 / Non-Prod Customer Supabase)
-- Unapplied proposal; requires Sam & Queen clearance before apply on pgqkucqoscjgxabfgwtr.
-- Hardened SECURITY DEFINER with empty search_path (`SET search_path = ''`) and fully qualified identifiers.
-- Enforces atomic cross-instance, restart-safe fixed-window limits with zero PUBLIC/anon/authenticated access.

CREATE TABLE IF NOT EXISTS public.matchlatch_rate_limits (
  bucket_key text PRIMARY KEY,
  window_start timestamptz NOT NULL,
  request_count integer NOT NULL CHECK (request_count >= 0),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

ALTER TABLE public.matchlatch_rate_limits ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.matchlatch_rate_limits FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.matchlatch_rate_limits TO service_role;

CREATE OR REPLACE FUNCTION public.matchlatch_rate_limit_check(
  p_bucket_key text,
  p_limit integer,
  p_window_seconds integer DEFAULT 60
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := pg_catalog.now();
  v_window_sec integer := pg_catalog.greatest(1, pg_catalog.least(COALESCE(p_window_seconds, 60), 86400));
  v_limit integer := pg_catalog.greatest(1, pg_catalog.least(COALESCE(p_limit, 60), 100000));
  v_window_start timestamptz;
  v_count integer;
  v_allowed boolean;
  v_retry_after integer;
BEGIN
  IF p_bucket_key IS NULL OR pg_catalog.length(pg_catalog.btrim(p_bucket_key)) < 16 OR pg_catalog.length(p_bucket_key) > 128 THEN
    RAISE EXCEPTION 'INVALID_RATE_LIMIT_BUCKET_KEY';
  END IF;

  INSERT INTO public.matchlatch_rate_limits (bucket_key, window_start, request_count, updated_at)
  VALUES (p_bucket_key, v_now, 1, v_now)
  ON CONFLICT (bucket_key) DO UPDATE
  SET
    window_start = CASE
      WHEN public.matchlatch_rate_limits.window_start + pg_catalog.make_interval(secs => v_window_sec) <= v_now
        THEN v_now
      ELSE public.matchlatch_rate_limits.window_start
    END,
    request_count = CASE
      WHEN public.matchlatch_rate_limits.window_start + pg_catalog.make_interval(secs => v_window_sec) <= v_now
        THEN 1
      ELSE public.matchlatch_rate_limits.request_count + 1
    END,
    updated_at = v_now
  RETURNING window_start, request_count INTO v_window_start, v_count;

  v_allowed := v_count <= v_limit;
  v_retry_after := pg_catalog.greatest(
    1,
    pg_catalog.ceil(EXTRACT(EPOCH FROM (v_window_start + pg_catalog.make_interval(secs => v_window_sec) - v_now)))::integer
  );

  RETURN pg_catalog.jsonb_build_object(
    'allowed', v_allowed,
    'count', v_count,
    'limit', v_limit,
    'retry_after_seconds', v_retry_after
  );
END;
$$;

REVOKE ALL ON FUNCTION public.matchlatch_rate_limit_check(text, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.matchlatch_rate_limit_check(text, integer, integer) TO service_role;
