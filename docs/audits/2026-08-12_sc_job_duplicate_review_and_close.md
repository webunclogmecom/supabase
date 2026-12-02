# 2026-08-12 — the "duplicate Service Call jobs", reviewed and mostly refuted

Fred, in order:

1. *"make sure all active and recurrent clients have their SC job correctly set and opened and to
   not be 2 of them each client only needs one SC without any line item, remember the SC only have
   line items on their visits not on the settings."*
2. *"fix the 3 job statuses and remove the duplicate SC jobs"*
3. (after the DB-side removal was refused, because Jobber held them all open)
   *"close the duplicate SC jobs in jobber"*

**Outcome: one job closed in Jobber. Six kept.** No DB row was deleted at any point.

**✅ Fred settled it the same day: *"a job goes per property."*** Only the 112-YA pair was ever a
duplicate. Everything else was a multi-site client correctly holding one Service Call per site. See
[the ruling](#-settled-by-fred-2026-08-12-a-job-goes-per-property-do-not-re-flag-this) before
re-opening this.

---

## What was actually closed

| | |
|---|---|
| Jobber job | **#99901049** (`ourjob` 1807), 112-YA Yan's Restaurant |
| was | `action_required`, property *1745 Cleveland Road*, **0 visits**, 0 line items |
| now | `archived` |
| control | #99900535 re-read after the mutation: still `upcoming`, still 7 visits |

It is the only one of the seven that pointed at a property **already served by another open SC**
(#99900535, same client, same property, same title). `DESTROY_ALL` was provably inert: Jobber
reported 0 visits in the pre-flight read taken seconds before the mutation, and our side holds 0
visits, 0 invoices, 0 line items and 0 `ops.visit_requests` against job 1807. `jobReopen` exists,
so it is reversible.

🛑 **DO NOT REPORT THIS AS "THE DUPLICATE SC PROBLEM IS FIXED".** 112-YA is Fred's **test client**,
and this job carries `notes = 'testing this feature'`, was INSERTed by `app_source='client-app'`
on 2026-07-31 17:27 and last edited 2026-08-06. It is test cleanup on the test account. **Zero
paying clients were remediated by this action.**

---

## 🛑 The other six are NOT duplicates, and the reason is the property

This is the **fourth** "duplicate" finding reversed in a single day by the same check. Pulled live
from the Jobber API, the seven open SC jobs sit at **six different service addresses**:

| client | job | Jobber # | property | visits | verdict |
|---|---|---|---|---|---|
| 112-YA | 766 | 99900535 | 1745 Cleveland Rd | 7 (1 **upcoming 08-16**) | keep |
| 112-YA | 1807 | 99901049 | 1745 Cleveland Rd ← **same** | 0 | **closed** |
| 128-MF | 1683 | 99900936 | site 1 | 0 | keep |
| 128-MF | 1791 | 99901035 | site 2 | 1 completed | keep (Fred) |
| 275-MLP | 1280 | 10001049 | site 1 | 1 completed | keep (Fred) |
| 275-MLP | 1790 | 99901034 | site 2 (street number **341**) | 0 | keep |
| 275-MLP | 1836 | 99901055 | site 3 | 1 completed | keep (Fred) |

*(Street addresses of the two real clients replaced by site numbers on 2026-12-02: this repo is public.)*

275-MLP is a **property manager with three sites**; 128-MF has two. A call at a second
site needs its own job, and **295 of the 297 jobs where the property is visible serve exactly one
property.** Job 1790 is the clincher: it is titled `"Service call - 341"` and its property is
literally *named* **`341`**. A human named that job after its site.

⚠ **The apparent counterexamples are not counterexamples.** 242-WYN (7 properties) and another
property manager (4) hold one SC each, but 4 of those 5 multi-site clients have never had a
single visit on that SC, so they have never faced a second-site call at all. Absence of a second
job is absence of a second call, not evidence of a one-per-client rule.

**⇒ The rule, for the fourth time today: before deleting anything as a duplicate, ask Jobber. If
Jobber has it, we are mirroring correctly and the fix belongs in Jobber, not here.**

### ✅ SETTLED BY FRED, 2026-08-12: a job goes PER PROPERTY. Do not re-flag this.

**Fred, verbatim:** *"About the jobs is because they have multiple properties and a job goes per
property."*

That is the rule, from the person who owns it, and it closes the question. A client with three
service addresses correctly holds three open Service Call jobs. **Nothing further is to be closed**,
including the three "finished" jobs listed below, which are kept.

🛑 **This will look like a duplicate again.** The shape (one client, several open jobs, same title)
is exactly what a duplicate looks like from a list, and it recurs by design every time a multi-site
client books a second call. Before acting on it: check the **property**, and if the properties
differ, it is correct. See the repo rule *"structure tells you what a thing DOES, never what it is
FOR"* in `CLAUDE.md`. This is the fifth instance of that failure in one day.

### Kept, not closed (record of what was considered)

Three of the six (1791, 1280, 1836) have their work **completed and already invoiced** with 0
incomplete visits, so closing them would have destroyed nothing and is normal Jobber lifecycle (378
SC jobs are already closed). They were put to Fred as a business call rather than a data fix, and
**he ruled to keep them**: a job goes per property, and these are three separate sites.

Two details surfaced while checking them, neither affected by the keep decision:
- **Job 1280 carries TWO paid invoices for the same amount** against a single completed visit.
  Possibly a legitimate re-issue, possibly a double charge. Raised with Fred; not acted on here.
- **Two of the three still have money outstanding**: 1791 has an invoice awaiting payment, 1836 one
  **past due**. (Invoice numbers and amounts removed 2026-12-02: this repo is public.) Closing a job does not touch its invoices, so this is
  independent of the lifecycle question, but "finished" is not the same as "settled".

---

## 🛑 Two measured gaps that silently disable checks this work depended on

### 1. Jobber holds an upcoming visit our mirror does not have

Job 766 has an **UPCOMING visit dated 2026-08-16** in Jobber. `public.visits` holds **zero rows
dated 2026-08-16** for 112-YA. Control in the same query: 748 alive fleet visits from 2026-08-08
onward, so the instrument works.

⚠ **This is NOT the documented test-client exclusion.** Both exclusion sets
(`webhook-jobber` `EXCLUDED_JOBBER_CLIENT_GIDS`, `sync-jobber-upcoming-visits`
`EXCLUDED_CLIENT_GIDS`) are `new Set<string>([])` — **empty**. 112-YA was un-excluded 2026-06-24 per
Fred. The surrounding comments still *name* 112-YA, which reads like a live exclusion and is not one.

⇒ **A pre-flight "does this job have visits?" check written against our own database returns a
false clean bill of health for exactly the job that must not be closed.** Every `jobClose` must
re-read visits **from Jobber** immediately before the mutation. That is what the script here did.

*(A reviewer reported this as "zero 112-YA visits on/after 2026-08-08, alive or soft-deleted". That
detail is wrong — there are 5, all soft-deleted `TEST-RLS do not service` rows dated 2026-09-15. The
substance stands: nothing on 08-16.)*

### 2. `public.line_items` cannot audit Fred's SC line-item rule at all

```
open Service Call jobs .................. 271
job-scoped line_items on them ..........   0
CONTROL job-scoped on open SA jobs .....  323   <- instrument works
total line_items rows .................. 6264
```

Jobber holds **49** job-scoped line items on job 766 alone, and 1 each on 1791/1280/1790/1836. We
mirror **none** of them, including for job 766 which is `upcoming` and therefore inside
`sync-jobber-job-drift`'s candidate predicate.

⇒ **Fred's rule — *"the SC only have line items on their visits not on the settings"* — CANNOT be
checked from our database.** A query answering "do any SC jobs carry job-scoped line items?" returns
0 for every client, forever, and that 0 is the mirror gap, not compliance. Every line-item fact in
this document came from the Jobber API for that reason.

*(766's 49 lines are all quantity 0. Per [`docs/audits/2026-07-18_qty0_line_item_residue_audit.md`](2026-07-18_qty0_line_item_residue_audit.md)
that is stranded per-visit-override residue from its 27 soft-deleted visits — **not** junk to delete.)*

### 3. 🛑 The root cause of the false "duplicate" reading: 50 open jobs had no `property_id`

This is the important one, because **it is what made real jobs look like duplicates.** Read from
our own database, 275-MLP's three open SC jobs all showed property = *(none)* — the exact signature
of a duplicate. Read from Jobber they sit at three different addresses.

```
open jobs missing property_id ....  50 / 451  (11%)
  open Service Call .............  41 / 271  (15%)
  open Service Agreement ........   6 / 176  (3%)   <- control
by month created:  Apr 0/25 (0%)  Jun 20/382 (5%)  Jul 27/38 (71%)  Aug 3/5 (60%)
```

⚠ **My first diagnosis was wrong and the data refuted it.** I attributed this to the property sweep
bug (no property to point at). Measured: all 50 carry a property in Jobber and **49 already had it
linked on our side.** The mechanism is *ordering* — `webhook-jobber:1105` reads
`if (propertyId) jobRow.property_id = propertyId`, so a job populated **before** its property exists
is **silently skipped** rather than erroring, and nothing re-populates it. The sweep bug widened the
window; the silent skip is the defect.

**Fixed the data** in [`2026-08-12_1550_backfill_job_property_id.sql`](../migrations/2026-08-12_1550_backfill_job_property_id.sql):
49 jobs linked, 0 cross-client, 0 billing rows, 1 remaining (job 1838, created 15:45 ET, self-heals
when the sweep links its property). A targeted one-column UPDATE, deliberately **not** a
`needs_populate` replay, which would have rewritten every field from stale raw and could have
reverted the three job statuses corrected at 14:20 today.

**⇒ NOT FIXED: the silent skip itself.** A job populated ahead of its property will still come out
NULL. That belongs in `handleJob`.

### 4. 166 clients have a NULL `client_code`, but only 6 of them matter

It first broke a query in this very audit: grouping open SC jobs by `client_code` collapsed every
null-code client into one row reading *"6 open SC jobs"* for a client that does not exist.
**Group by `client_id`.**

Measured properly: 160 ACTIVE and 6 INACTIVE. Of the 160, only **6 have an open job** and only 5
have ever had a visit. The other 154 are one-off Jobber customers (120 have an invoice, 40 have
nothing at all) plus obvious non-clients (`Doug Test`, `Example None`, `Truck Maintenance`,
`Parking`, two `NOT USE` rows, and four competing plumbers). The control makes the split clear:
123 ACTIVE clients **do** have a code and 92 of them have visits.

⇒ **The 154 are not assumed to be a defect.** `client_code` appears to mark the managed roster,
not every Jobber contact. Fred assigned codes to the 6 live ones
([`2026-08-12_1615`](../migrations/2026-08-12_1615_assign_client_codes_six_clients.sql), codes
301-306) and the rest were deliberately left alone. Do not re-flag all 160.

### 5. `000` is a reserved band and the code scheme did not say so

The code migration's duplicate-number assertion **refused on its first run** against a pre-existing
pair: `000-DP` (DUMP Pompano) and `000-DH` (Homestead Dump), both ACTIVE, both on number 0. They
are disposal facilities carried as clients, deliberately parked outside the customer sequence, so
this is a sentinel band like 700+ and **not** a 247-style collision.
[`client_code_scheme.md`](../reference/client_code_scheme.md) documented only the 700+ band, so any
uniqueness sweep written from it flags these two. Fixed there; bound such checks to `1..699`.

---

## Procedure notes for the next person

- **`jobClose` takes `modifyIncompleteVisitsBy: DESTROY_ALL`** (required, no default). It destroys
  Jobber's incomplete visits. Completed visits survive. There is no `jobDelete`.
- The close ran as a **direct GraphQL mutation**, not through `save-client-job`, because that
  function authenticates with `auth.getUser()` on a real staff session token. Consequence: our poll
  records the change as `app_source='jobber'` with a NULL actor, so **this file is the only record of
  who did it and why.** `audit.logs.changed_by` has never been populated (see repo `CLAUDE.md`).
- The script asserted five guards before sending anything: GID resolved from `entity_source_links`
  rather than hand-copied, `jobNumber` equals the expected value, the number is **not** the live
  sibling's, the client name matches, and Jobber reports 0 visits. **One guard fired on the first
  run** (`jobNumber` returns as a *number*, not a string, so `!==` against a string literal refused a
  correct job). It failed toward safety, which is the right direction, and was fixed by coercion —
  worth remembering, because a guard that fails safe is one nobody re-checks.
- If a close needs undoing, **do it within 14 days**: `sync-jobber-job-drift`'s recovery arm is
  capped at `updated_at >= now() - 14 days`, after which a Jobber-side reopen never reaches
  `public.jobs`. Three jobs needed a hand-written repair for exactly that gap earlier today
  ([`2026-08-12_1420`](../migrations/2026-08-12_1420_resync_three_job_statuses_from_jobber.sql)).

## Recurrence

**4 of the last 40 SC jobs landed on a client that already had an open one** (275-MLP twice). This
cleanup is a one-shot against a live producer; the same shape returns in roughly two weeks unless
the booking habit changes. That is a process question for Fred, not a schema one.
