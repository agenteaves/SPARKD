begin;
alter table public.sparkd_runner_entry_quotes add column if not exists treasury text;

create or replace function public.sparkd_runner_issue_sol_quote(p_wallet text, p_raw bigint, p_treasury text)
returns jsonb
language plpgsql security invoker set search_path = ''
as $$
declare
  w date := public.sparkd_runner_open_week();
  quote public.sparkd_runner_entry_quotes;
begin
  perform 1 from public.sparkd_elites_profiles where wallet=p_wallet for update;
  if not found or w is null or p_treasury is null or p_wallet=p_treasury or exists(select 1 from public.sparkd_runner_entries where wallet=p_wallet and week_start=w)
     or exists(select 1 from public.sparkd_elites_runs where wallet=p_wallet and week_start=w) then
    raise exception 'Entry unavailable';
  end if;
  select * into quote from public.sparkd_runner_entry_quotes where wallet=p_wallet and week_start=w
    and expires_at>now() and treasury=p_treasury order by created_at desc limit 1;
  if not found then
    insert into public.sparkd_runner_entry_quotes(wallet,week_start,raw_amount,treasury,expires_at)
      values(p_wallet,w,p_raw,p_treasury,least(now()+interval '2 minutes',(w::timestamp+interval '5 days 18 hours') at time zone 'America/Chicago'))
      returning * into quote;
  end if;
  return jsonb_build_object('id',quote.id,'lamports',quote.raw_amount::text,'treasury',quote.treasury,'expiresAt',quote.expires_at);
end;
$$;

revoke all on function public.sparkd_runner_issue_sol_quote(text,bigint,text) from public, anon, authenticated;
grant execute on function public.sparkd_runner_issue_sol_quote(text,bigint,text) to service_role;
commit;
