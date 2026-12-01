-- Development-only metering; retain all pre-existing RLS policies.
-- Hardened for idempotent PG17 rerun safety (IF NOT EXISTS / CREATE OR REPLACE).
alter table public.matchlatch_ai_usage add column if not exists operation text not null default 'styling';
alter table public.matchlatch_ai_usage add column if not exists search_calls integer not null default 0;
alter table public.matchlatch_ai_usage add column if not exists reconciled_at timestamptz;
create or replace function public.matchlatch_commerce_reserve(p_user uuid) returns jsonb language plpgsql security invoker set search_path='' as $$
declare spent numeric;global_count integer;mine integer;recent integer;usage_id uuid;
begin
 if p_user is null then raise exception 'INVALID_USER_ID'; end if;
 perform pg_catalog.pg_advisory_xact_lock(9118944);
 select coalesce(sum(greatest(reserved_usd,coalesce(actual_usd,0))),0) into spent from public.matchlatch_ai_usage where created_at>=pg_catalog.date_trunc('month',pg_catalog.now() at time zone 'UTC') at time zone 'UTC';
 select count(*) into global_count from public.matchlatch_ai_usage where operation='web_discovery' and created_at>=pg_catalog.date_trunc('day',pg_catalog.now() at time zone 'UTC') at time zone 'UTC';
 select count(*),count(*) filter(where created_at>pg_catalog.now()-interval '1 minute') into mine,recent from public.matchlatch_ai_usage where user_id=p_user and operation='web_discovery' and created_at>=pg_catalog.date_trunc('day',pg_catalog.now() at time zone 'UTC') at time zone 'UTC';
 if spent+.10>5 or global_count>=5 or mine>=2 or recent>=1 then return pg_catalog.jsonb_build_object('allowed',false,'alert',spent>=3);end if;
 insert into public.matchlatch_ai_usage(user_id,operation,reserved_usd) values(p_user,'web_discovery',.10) returning id into usage_id;
 return pg_catalog.jsonb_build_object('allowed',true,'usage_id',usage_id,'alert',spent+.10>=3);
end $$;
revoke all on function public.matchlatch_commerce_reserve(uuid) from public,anon,authenticated;
grant execute on function public.matchlatch_commerce_reserve(uuid) to service_role;
create or replace function public.matchlatch_commerce_meter(p_id uuid,p_input integer,p_output integer,p_calls integer,p_outcome text) returns jsonb language plpgsql security invoker set search_path='' as $$
declare v_input integer:=greatest(0,coalesce(p_input,0));v_output integer:=greatest(0,coalesce(p_output,0));v_calls integer:=greatest(0,coalesce(p_calls,0));v_outcome text:=coalesce(nullif(pg_catalog.btrim(pg_catalog.left(coalesce(p_outcome,''),30)),''),'failed_usage_unknown');v_settled boolean:=false;
begin
 if p_id is null then return pg_catalog.jsonb_build_object('settled',false); end if;
 if v_outcome='reserved' then v_outcome:='invalid_outcome'; end if;
 update public.matchlatch_ai_usage set input_tokens=v_input,output_tokens=v_output,search_calls=v_calls,actual_usd=(v_input*.75+v_output*4.5)/1000000+v_calls*.01,outcome=v_outcome where id=p_id and operation='web_discovery' and outcome='reserved' and reconciled_at is null;
 v_settled:=FOUND;
 return pg_catalog.jsonb_build_object('settled',v_settled);
end $$;
revoke all on function public.matchlatch_commerce_meter(uuid,integer,integer,integer,text) from public,anon,authenticated;
grant execute on function public.matchlatch_commerce_meter(uuid,integer,integer,integer,text) to service_role;
