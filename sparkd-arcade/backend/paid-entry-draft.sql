-- Apply after competition-verification-draft.sql in an isolated database.
begin;
create table if not exists public.sparkd_runner_weeks (
  week_start date primary key check (extract(isodow from week_start) = 1)
);
create table if not exists public.sparkd_runner_entry_quotes (
  id uuid primary key default gen_random_uuid(),
  wallet text not null references public.sparkd_elites_profiles(wallet),
  week_start date not null references public.sparkd_runner_weeks(week_start),
  raw_amount bigint not null check (raw_amount between 1 and 1000000000000000),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create table if not exists public.sparkd_runner_entries (
  wallet text not null references public.sparkd_elites_profiles(wallet),
  week_start date not null references public.sparkd_runner_weeks(week_start),
  signature text not null unique,
  quote_id uuid not null unique references public.sparkd_runner_entry_quotes(id),
  entered_at timestamptz not null default now(),
  primary key (wallet, week_start)
);
alter table public.sparkd_runner_entry_quotes
  add column if not exists signed_transaction text unique;
grant update(signed_transaction) on public.sparkd_runner_entry_quotes to service_role;

alter table public.sparkd_elites_runs
  add column if not exists runner_entry_quote uuid references public.sparkd_runner_entry_quotes(id);
alter table public.sparkd_runner_weeks enable row level security;
alter table public.sparkd_runner_entry_quotes enable row level security;
alter table public.sparkd_runner_entries enable row level security;
revoke all on public.sparkd_runner_weeks, public.sparkd_runner_entry_quotes, public.sparkd_runner_entries from public, anon, authenticated;
grant select on public.sparkd_runner_weeks to service_role;
grant select, insert on public.sparkd_runner_entry_quotes, public.sparkd_runner_entries to service_role;

create or replace function public.sparkd_runner_paid_launched()
returns boolean
language sql stable security invoker set search_path = ''
as $$
  select exists(select 1 from public.sparkd_runner_weeks
    where now() >= week_start::timestamp at time zone 'America/Chicago')
$$;

revoke all on function public.sparkd_runner_paid_launched() from public, anon, authenticated;
grant execute on function public.sparkd_runner_paid_launched() to service_role;

create or replace function public.sparkd_runner_open_week()
returns date
language sql stable security invoker set search_path = ''
as $$
  select week_start from public.sparkd_runner_weeks
   where now() >= week_start::timestamp at time zone 'America/Chicago'
     and now() < (week_start::timestamp + interval '5 days 18 hours') at time zone 'America/Chicago'
$$;

create or replace function public.sparkd_runner_issue_quote(p_wallet text, p_raw bigint)
returns jsonb
language plpgsql security invoker set search_path = ''
as $$
declare
  w date := public.sparkd_runner_open_week();
  quote public.sparkd_runner_entry_quotes;
begin
  perform 1 from public.sparkd_elites_profiles where wallet=p_wallet for update;
  if not found or w is null or exists(select 1 from public.sparkd_runner_entries where wallet=p_wallet and week_start=w)
     or exists(select 1 from public.sparkd_elites_runs where wallet=p_wallet and week_start=w) then
    raise exception 'Entry unavailable';
  end if;
  select * into quote from public.sparkd_runner_entry_quotes where wallet=p_wallet and week_start=w
    and expires_at>now() order by created_at desc limit 1;
  if not found then
    insert into public.sparkd_runner_entry_quotes(wallet,week_start,raw_amount,expires_at)
      values(p_wallet,w,p_raw,least(now()+interval '2 minutes',(w::timestamp+interval '5 days 18 hours') at time zone 'America/Chicago'))
      returning * into quote;
  end if;
  return jsonb_build_object('id',quote.id,'rawAmount',quote.raw_amount::text,'expiresAt',quote.expires_at);
end;
$$;

create or replace function public.sparkd_runner_bind_receipt(p_wallet text,p_quote uuid,p_signature text)
returns boolean
language plpgsql security invoker set search_path = ''
as $$
begin
  update public.sparkd_runner_entry_quotes set signed_transaction=p_signature
   where id=p_quote and wallet=p_wallet and expires_at>now() and signed_transaction is null;
  return exists(select 1 from public.sparkd_runner_entry_quotes
    where id=p_quote and wallet=p_wallet and signed_transaction=p_signature);
end;
$$;

revoke all on function public.sparkd_runner_bind_receipt(text,uuid,text) from public, anon, authenticated;
grant execute on function public.sparkd_runner_bind_receipt(text,uuid,text) to service_role;

create or replace function public.sparkd_runner_accept_entry(p_wallet text, p_quote uuid, p_signature text)
returns boolean
language plpgsql security invoker set search_path = ''
as $$
begin
  insert into public.sparkd_runner_entries(wallet,week_start,signature,quote_id)
    select wallet,week_start,p_signature,id from public.sparkd_runner_entry_quotes
    where id=p_quote and wallet=p_wallet and signed_transaction=p_signature
  on conflict do nothing;
  return exists(select 1 from public.sparkd_runner_entries
    where wallet=p_wallet and quote_id=p_quote and signature=p_signature);
end;
$$;

create or replace function public.sparkd_runner_reserve_paid(p_wallet text, p_seed bigint, p_rules text)
returns jsonb
language plpgsql security invoker set search_path = ''
as $$
declare
  entry_quote uuid;
  run jsonb;
begin
  select quote_id into entry_quote from public.sparkd_runner_entries
    where wallet=p_wallet and week_start=public.sparkd_runner_open_week();
  if entry_quote is null then
    raise exception 'Entry required or competition closed';
  end if;
  run := public.sparkd_elites_reserve_competition(p_wallet,p_seed,p_rules);
  update public.sparkd_elites_runs set runner_entry_quote=entry_quote where id=(run->>'id')::uuid;
  return run;
end;
$$;

create or replace function public.sparkd_runner_paid_podium(p_week date)
returns table(place bigint, wallet text, username text, score bigint, reward_usd integer)
language sql stable security invoker set search_path = ''
as $$
  with best as (
    select distinct on (r.wallet) r.wallet,r.verified_score,r.finished_at
      from public.sparkd_elites_runs r
      join public.sparkd_runner_entries e
        on e.quote_id=r.runner_entry_quote and e.wallet=r.wallet and e.week_start=r.week_start
     where r.week_start=p_week and r.competition_rules='sparkd-competition-v1'
       and r.verified_score is not null and r.finished_at is not null
     order by r.wallet,r.verified_score desc,r.finished_at,r.id
  ), ranked as (
    select row_number() over(order by b.verified_score desc,b.finished_at,b.wallet) as place,
      b.wallet,p.username,b.verified_score
      from best b join public.sparkd_elites_profiles p on p.wallet=b.wallet
  )
  select r.place,r.wallet,r.username,r.verified_score,(array[12,10,8,6,4])[r.place::integer]
    from ranked r where r.place<=5 order by r.place
$$;

create or replace function public.sparkd_runner_paid_top5()
returns table(username text, score bigint)
language sql stable security invoker set search_path = ''
as $$
  select p.username,p.score from public.sparkd_runner_paid_podium(
    date_trunc('week',now() at time zone 'America/Chicago')::date
  ) p order by p.place
$$;

create table if not exists public.sparkd_runner_payout_rosters (
  week_start date primary key references public.sparkd_runner_weeks(week_start),
  frozen_at timestamptz not null default now()
);
create table if not exists public.sparkd_runner_payout_jobs (
  id uuid not null unique default gen_random_uuid(),
  week_start date not null references public.sparkd_runner_payout_rosters(week_start),
  place smallint not null check (place between 1 and 5),
  wallet text not null,
  score bigint not null,
  reward_usd integer not null check (reward_usd=(array[12,10,8,6,4])[place]),
  primary key (week_start,place),
  unique (week_start,wallet)
);
alter table public.sparkd_runner_payout_jobs
  add column if not exists lease uuid,
  add column if not exists retry_at timestamptz not null default now(),
  add column if not exists state text not null default 'queued'
    check (state in ('queued','paid','review')),
  add column if not exists amount_lamports bigint,
  add column if not exists prepared_transaction text,
  add column if not exists idempotency_key uuid,
  add column if not exists last_valid_block_height bigint,
  add column if not exists signature text unique;

alter table public.sparkd_runner_payout_rosters enable row level security;
alter table public.sparkd_runner_payout_jobs enable row level security;
revoke all on public.sparkd_runner_payout_rosters,public.sparkd_runner_payout_jobs from public,anon,authenticated;
grant select,insert on public.sparkd_runner_payout_rosters,public.sparkd_runner_payout_jobs to service_role;

grant update(lease,retry_at,state,amount_lamports,prepared_transaction,idempotency_key,last_valid_block_height,signature)
  on public.sparkd_runner_payout_jobs to service_role;

create or replace function public.sparkd_runner_claim_payout()
returns setof public.sparkd_runner_payout_jobs
language sql security invoker set search_path = ''
as $$
  update public.sparkd_runner_payout_jobs
     set lease=gen_random_uuid(),retry_at=now()+interval '2 minutes'
   where id=(
     select id from public.sparkd_runner_payout_jobs where state='queued' and retry_at<=now()
      order by retry_at,week_start,place for update skip locked limit 1
   )
   returning *
$$;

revoke all on function public.sparkd_runner_claim_payout() from public,anon,authenticated;
grant execute on function public.sparkd_runner_claim_payout() to service_role;

create or replace function public.sparkd_runner_freeze_podium(p_week date)
returns integer
language plpgsql security invoker set search_path = ''
as $$
declare
  inserted integer;
begin
  -- Leave the entire 30-minute replay window for the last eligible run.
  if p_week is null or now() <= (p_week::timestamp+interval '5 days 18 hours 30 minutes') at time zone 'America/Chicago' then
    raise exception 'Competition replay window is still open';
  end if;
  insert into public.sparkd_runner_payout_rosters(week_start) values(p_week) on conflict do nothing;
  if not found then return 0; end if;
  insert into public.sparkd_runner_payout_jobs(week_start,place,wallet,score,reward_usd)
    select p_week,p.place,p.wallet,p.score,p.reward_usd from public.sparkd_runner_paid_podium(p_week) p;
  get diagnostics inserted = row_count;
  return inserted;
end;
$$;

revoke all on function public.sparkd_runner_freeze_podium(date) from public,anon,authenticated;
grant execute on function public.sparkd_runner_freeze_podium(date) to service_role;

revoke all on function public.sparkd_runner_paid_podium(date), public.sparkd_runner_paid_top5() from public, anon, authenticated;
grant execute on function public.sparkd_runner_paid_podium(date), public.sparkd_runner_paid_top5() to service_role;

revoke all on function public.sparkd_runner_open_week(), public.sparkd_runner_accept_entry(text,uuid,text),
  public.sparkd_runner_reserve_paid(text,bigint,text), public.sparkd_runner_issue_quote(text,bigint) from public, anon, authenticated;
grant execute on function public.sparkd_runner_open_week(), public.sparkd_runner_accept_entry(text,uuid,text),
  public.sparkd_runner_reserve_paid(text,bigint,text), public.sparkd_runner_issue_quote(text,bigint) to service_role;
commit;
