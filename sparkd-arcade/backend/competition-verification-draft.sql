-- Staging migration draft for the deployed SPARKD ELITES schema.
begin;

alter table public.sparkd_elites_runs
  add column if not exists competition_rules text;

create or replace function public.sparkd_elites_reserve_competition(
  p_wallet text, p_seed bigint, p_rules text
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  reserved public.sparkd_elites_runs;
begin
  if p_seed is null or p_seed not between 1 and 4294967295
     or p_rules is distinct from 'sparkd-competition-v1' then
    raise exception 'Invalid competition rules or seed';
  end if;

  reserved := public.sparkd_elites_reserve(p_wallet);
  update public.sparkd_elites_runs
     set seed = p_seed, competition_rules = p_rules
   where id = reserved.id;
  return jsonb_build_object('id', reserved.id, 'attempt', reserved.attempt,
    'seed', p_seed, 'rulesVersion', p_rules);
end;
$$;

create or replace function public.sparkd_elites_finish_test(
  p_wallet text, p_run uuid, p_score bigint
)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  update public.sparkd_elites_runs
     set reported_score = p_score, finished_at = now()
   where id = p_run and wallet = p_wallet and finished_at is null
     and competition_rules is null;
  if not found then
    raise exception 'Invalid run';
  end if;
end;
$$;

create or replace function public.sparkd_elites_finish_competition(
  p_wallet text, p_run uuid, p_rules text, p_seed bigint, p_score bigint
)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if p_score is null or p_score < 0 or p_score > 100000000 then
    raise exception 'Invalid verified score';
  end if;
  update public.sparkd_elites_runs
     set verified_score = p_score, finished_at = now()
   where id = p_run and wallet = p_wallet and finished_at is null
     and competition_rules = p_rules and seed = p_seed
     and started_at > now() - interval '30 minutes';
  return found;
end;
$$;

create or replace function public.sparkd_elites_verified_top5()
returns table(username text, score bigint)
language sql
stable
security invoker
set search_path = ''
as $$
  with best as (
    select distinct on (r.wallet) r.wallet, r.verified_score, r.finished_at
      from public.sparkd_elites_runs r
     where r.week_start=date_trunc('week', now() at time zone 'America/Chicago')::date
       and r.competition_rules = 'sparkd-competition-v1'
       and r.verified_score is not null and r.finished_at is not null
     order by r.wallet, r.verified_score desc, r.finished_at, r.id
  )
  select p.username, b.verified_score
    from best b join public.sparkd_elites_profiles p on p.wallet=b.wallet
   order by b.verified_score desc, b.finished_at, b.wallet
   limit 5
$$;

revoke all on function public.sparkd_elites_reserve_competition(text,bigint,text) from public, anon, authenticated;
revoke all on function public.sparkd_elites_finish_competition(text,uuid,text,bigint,bigint) from public, anon, authenticated;
revoke all on function public.sparkd_elites_finish_test(text,uuid,bigint) from public, anon, authenticated;
revoke all on function public.sparkd_elites_verified_top5() from public, anon, authenticated;
grant execute on function public.sparkd_elites_reserve_competition(text,bigint,text) to service_role;
grant execute on function public.sparkd_elites_finish_competition(text,uuid,text,bigint,bigint) to service_role;
grant execute on function public.sparkd_elites_finish_test(text,uuid,bigint) to service_role;
grant execute on function public.sparkd_elites_verified_top5() to service_role;

commit;
