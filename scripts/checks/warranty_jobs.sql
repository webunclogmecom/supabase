-- Warranty of Drainage subscriptions: live jobs whose only service is code 08 (Trello #179, Fred 2026-11-06; rules from
-- Trello #274, 2026-12-08). Run as owner, read only. Every row below but the CONTROL is a job to look at.
-- The rules live in ONE place, public.fn_warranty_billing_items(), which also feeds Fred's daily health email
-- (cron warranty-billing-health, 13:19 UTC, migration 2026-12-08_1100). Change them there, never here.
--   ended           past its end date: Jobber stops asking for invoices (062-TCE, ended 2026-07-21, Sep + Nov missed)
--   never_invoices  billed per visit (VISIT_BASED or per_visit) with no visits: Jobber never asks. 169-TCE #10000308
--                   was exactly this and missed Jun, Aug and Oct 2026. An earlier version of this file called a
--                   visit_based job on a schedule "fine" and only flagged per_visit: that was wrong.
--   no_schedule     Fixed price with no invoice schedule: Jobber never asks
--   late            no invoice for longer than its schedule plus 10 days
--   ends_soon       ends within 45 days: someone must extend it in Jobber, nothing renews it
--   scan_empty      the function read no warranty job at all, so its silence proves nothing
--   no_frequency_zero (this file only) it holds a visit frequency, which does nothing (the generator never books 08).
--                   99901010 (081-TCE) is left out: Jobber's own Frequency field says 60, it is billed every 2 months and
--                   has no visits (read in Jobber 2026-12-28, noted harmless twice before in the Client App changelog)
-- CONTROL: must read at least 1, or this file is reading nothing.
with f as (select public.fn_warranty_billing_items() v)
select 'CONTROL: live warranty-only jobs read' as issue, (select v->>'scanned' from f) as detail
union all
select i->>'issue', i->>'reason' from f, jsonb_array_elements(f.v->'items') i
union all
select 'no_frequency_zero', j.job_number || ' ' || c.client_code || ' frequency ' || j.frequency_days
  from public.jobs j
  join public.clients c on c.id = j.client_id
 where j.job_status not in ('archived', 'destroyed')
   and j.title not ilike '%test%'
   and not public.fn_is_non_customer(c.id)
   and coalesce(j.frequency_days, 0) <> 0
   and j.job_number <> '99901010'
   and exists (select 1 from public.line_items li where li.job_id = j.id and li.visit_id is null and li.invoice_id is null and li.name ~ '^0?8[[:space:]]*-')
   and not exists (select 1 from public.line_items li where li.job_id = j.id and li.visit_id is null and li.invoice_id is null and li.name ~ '^0?[1-7][[:space:]]*-')
order by 1;
