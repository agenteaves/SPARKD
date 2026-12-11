-- First paid competition approved for December 14, 2026.
-- Apply only after the verified scoring and paid entry migrations, and
-- after the compatible Edge Function and browser build are live.
insert into public.sparkd_runner_weeks(week_start)
values (date '2026-12-14')
on conflict (week_start) do nothing;
