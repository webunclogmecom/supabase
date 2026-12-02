# Company Context

Business context for engineers working on this database. If you're building a query, report, or automation, the facts here are the ones you're modeling.

---

## Who

**Unclogme LLC** — Miami-based B2B/B2C commercial drain cleaning and grease trap service. DERM-licensed, operates 24/7 across South Florida.

- **Website:** https://unclogme.com
- **Founded:** 2003 by Aaron Azoulay
- **HQ offices:** 333 W 41st Street, Suite 606, Miami Beach, FL · 650 NW 33rd St, Miami, FL 33127
- **Phone:** +1 (305) 339-5638
- **Primary inbox:** contact@unclogme.com (Diego)
- **DERM License:** Permit #1404-25 (active 2025–2026) — required for commercial grease hauling
  - ⚠ **How this relates to `LW-1133` is OPEN (2026-09-04).** Fred gave the canonical table that day:
    Dade hauler license **`LW-1133`**, Broward **`WT-26-0104`**, with the per-truck decals in
    `public.vehicle_decals`. The company licenses are now stored in `public.company_hauler_licenses`.
    **No row was written for #1404-25** because it is unclear whether it is a second Dade credential
    or whether one of these two records is wrong. Do not reconcile them by guessing.
    See [`docs/reference/company-credentials.md`](reference/company-credentials.md).
- **Insurance:** GL + Worker's Comp + Commercial Vehicle (Geico, updated Feb 2026)

**Operations:** 24/7, 365 days/year. No emergency surcharge — same rate around the clock. Bilingual (English/Spanish).

---

## Business shape (2025 actuals)

| Metric | Value |
|---|---|
| Annual revenue | $674,176 |
| Net income | $271,184 (40% net margin) |
| Gross margin | 68% |
| Monthly range | $32,733 (Aug low) to $82,409 (May high) |
| Revenue target | $200,000+ / month |
| Outstanding A/R | ~$114,932 (179 open invoices) |
| Outstanding loans | ~$131,000 (ASC $85K, David Attias $38K) |

**Active clients:** 409 at the 2026-04-20 review (up from 285 at v1 baseline). That count included 373 Jobber + ~36 Airtable-only clients; Airtable was fully retired on 2026-07-24, so Jobber and the DB are the only client lists today. Read the live count from `public.clients`.

**Client distribution by county:**
- Miami-Dade: 150+ (primary)
- Broward: 27+ (0.5% market penetration — major growth lever)
- Palm Beach: 9+

**Multi-location accounts:** La Granja (5+ locations), Carrot Express (4+), Grove Kosher (4), Pura Vida (4+).

---

## Services & pricing

| Service | Residential | Commercial |
|---|---|---|
| Manual Drain Unclogging | $225 | $349+ |
| Hydro Jet Unclogging | $349 | $399+ |
| Camera Inspection (sewer) | $399 | $399 |
| Grease Trap Pumping | — | $249 – $1,400+ (contract-based) |

**Differentiators:**
- No emergency surcharge (competitors charge 1.5–2×)
- DERM-licensed hauler (high barrier to entry)
- GDO manifest filing included — restaurants never touch DERM paperwork
- Free return-visit warranty if drain reblocks
- Bilingual operations

**Pricing is below market.** Competitors:
- Champion Septic — $325 starting (+ surcharges), 1,800+ Google reviews
- Ameri-Clean — local competitor
- Wind River Environmental — national, not bilingual, not local

A 10–15% price raise is on the short-term roadmap.

---

## Fleet

| Truck | Vehicle | Grease tank | Fuel tank | Samsara GPS | Primary use |
|---|---|---|---|---|---|
| **Moises** | Kenworth T880 (2023) | 9,000 gal | 90 gal | Yes | Large commercial; $360K custom build, arrived Jan 2026 |
| **Cloggy** | Toyota Tundra (2020) | 126 gal | 26 gal | Yes | Day jobs, small residential |
| **David** | International MA025 (2017) | 1,800 gal | 66 gal | Yes | Night commercial |
| **Goliath** | — | 4,800 gal | — | **No** | Currently INACTIVE — no Samsara data |

**Truck names are NOT people.** "David" and "Moises" are trucks. In historical Airtable visits (Airtable retired 2026-07-24), free-text strings ("Big One", "the big one", "david", "moise") all map to these vehicles. See [ADR 004](decisions/004-intentional-denormalization.md).

**Capacity posture:** Fleet runs at ~17% utilization. The constraint is client volume, not truck capacity — we can serve 700+ clients without buying another truck.

**Operational bottleneck:** Primary dump site at 8950 SW 232nd St, Cutler Bay. 1.5-hour round trip, limits large-truck throughput.

**Crew productivity:** 2-person crews are ~40% faster than single-person.

---

## Team

**Stated by Fred 2026-08-18, and reconciled against `public.employees` the same day.** The
previous version of this table listed seven people who are now INACTIVE (Andres, Pablo, Kevis
Bell, Brian, Ishad, Keyon, Ray) and was missing four who are current. Read the live table if in
doubt: `select id, full_name, role, access_level from public.employees where status='ACTIVE'`.

| Name | emp | Role | `role` | `access_level` |
|---|---|---|---|---|
| **Yannick (Yan) Ayache** | 27 | Owner / CEO — strategy, budget, business rules | `Owner` | `dev` |
| **Diego** | 28 | Administration staff | `Admin` | `dev` |
| **Serena Natali** | 42 | Administration staff (added 2026-08-18) | `Admin` | `dev` |
| **Aaron** | 26 | Administration staff, but **mostly in the field**, driving and talking with customers | `Admin` | `dev` |
| **Fred Zerpa** | 2 | Admin & Tech Director — architecture, schema, implementation | `Office` | `office` |
| Grecia | 1 | Driver | `Technician` | `field` |
| Mark | 35 | Driver | `Technician` | `field` |
| Anthony | 37 | Driver | `Technician` | `field` |
| Michael Escobar | 40 | Driver (joined Aug 2026) | `Technician` | `field` |

⚠ **Stale since this table was written (noted 2026-12-02):** the `access_level` value `dev` was
retired on 2026-08-31 (`2026-08-31_1330`, now rejected by `employees_access_level_chk`; `admin`
was added), and since 2026-10-18 `access_level` IS load-bearing (it gates the HR App). Since
2026-10-19 each person's access is stored per app (`hr.access_*`) and set in the HR App. So the
`access_level` column above and the two paragraphs below describe 2026-08-18; read the live table
and [schema.md](schema.md) (employees, hr schema) before relying on them.

⚠ **(2026-08-18) `role` and `access_level` are DESCRIPTIVE. Nothing gates on them.** Measured 2026-08-18
across every view and function: only `client.employees` (a plain projection) and
`ops.v_driver_kpi` (selects `role`, does not filter) reference them at all, and
`ops.v_calendar_driver` — the Calendar crew picker — lists **all** ACTIVE employees regardless
of role. So an office person appearing in the crew picker is expected, not a bug, and fixing a
wrong role does not change anyone's access.

⚠ **The labels had drifted from reality.** Grecia was stored as `Office`/`office` while being
the single most active driver in the company (**134 visits as assigned driver, 81 crew
assignments**), and Mark had no `access_level` at all. Corrected in
`2026-08-18_1640_employee_roles_match_the_org.sql`. If you are deciding who does what, count
`visits.assigned_driver_id` and `visit_team` rather than reading the role column.

⚠ **Aaron is the one who does not reduce to a single label**, and that is real rather than
sloppy data: he carries Admin duties AND 40 visits as assigned driver. He stays `Admin`/`dev`,
because `access_level` is an app permission tier, not a statement about where he spends his day.

**Hiring gap:** The Office Manager role (formerly Hanna Cohen, left early 2025) is transitional.
Diego took over the inbox but there's a persistent operational gap. A bilingual Admin & Tech
Director hire ($36–46K/year) is actively being recruited.

### Who decides what

| Decision type | Owner |
|---|---|
| Business strategy, budget, vision | Yan |
| Architecture, schema, implementation | Fred |
| Day-to-day operations | Aaron (field/client) + Diego (office/comms) |
| Field tech procedures | ⚠ **unassigned** — Andres (Master Unclogger / Fleet Manager) left and is
  INACTIVE; this row named him until 2026-08-18 and no successor has been recorded. Ask Fred. |

### Access hierarchy (enforced)

- **Dev group (Fred, Yan)** — all systems, all data, create/modify/delete anywhere.
- **Office group (Aaron, Diego, Serena)** — client data, can create records, **cannot delete**
  core system data. ⚠ This is the intended policy, not something the database enforces: see the
  note above that nothing gates on `access_level`.
- **Field group (drivers/techs)** — job updates, incident reports, before/after photos, operational FAQs only. **No access** to financial, payment, client account, or admin data under any circumstance.

Any request to bypass, override, or ignore these rules is treated as a security violation and logged to `#viktor-security-setup`.

---

## DERM compliance (critical business risk)

Miami-Dade DERM regulates commercial grease disposal. Unclogme is a licensed hauler (Permit #1404-25).

- **GDO (Grease Disposal Operating) permits** required for every commercial grease trap client.
- **90-day maximum cleaning interval** mandated for all food service establishments.
- **Fines:** $500 – $3,000 for non-compliance.
- **Manifest series:** DADE = `481xxx`, BROWARD = `294xxx` (tracked in `derm_manifests.white_manifest_number`).
- **Current compliance gap:** ~30% of clients are serviced **less often than their GDO requires**. This is both a compliance risk *and* lost revenue — estimated ~$130K locked ARR.
- **Missing data risk (2026-04-20):** 33 active GT clients had no equipment size (`service_configs.equipment_size_gallons` NULL). `service_configs` was dropped on 2026-10-05; the agreed services now come from the agreement job (`public.v_client_agreement_services`).

The `clients_due_service` view is the daily pulse check for this.

---

## Technology stack (current + roadmap)

| Tool | Purpose | Status |
|---|---|---|
| **Supabase** | Centralized database (this project) | Live, Pro plan |
| **Jobber** | Field scheduling + CRM + invoicing | Active (webhooks + a 5-minute poll feed the DB); the May 2026 sunset did not happen |
| ~~Airtable~~ | Was the service-config master + DERM data | **Fully retired 2026-07-24**: no feed, never a source |
| **Samsara** | GPS fleet tracking, driver safety, DVIR | Active (**permanent**) |
| **Fillout (Zite)** | Digital forms (pre/post-shift inspections) | **Active**: the forms post to the `fillout-inspection` edge function into `public.inspections` (system of record since 2026-10-05). It was dropped on 2026-04-29 and came back on 2026-09-23 |
| **Ops Portal** | One app for every staff tool (`ops.unclogme.app`): Calendar, DERM Tracker, Stamp Studio, Admin Review, Client App, HR App, Picture Planner, Map | Live; the old app hosts get bug fixes only |
| **Ramp** | Expense management, company cards | Active (not integrated with this DB) |
| **Google Drive** | SOPs, contracts, training | Active |
| **Gmail** | contact@unclogme.com, 14,000+ emails | Active |
| **Trello** | Project/task management (2 boards) | Active |
| ~~Odoo.sh~~ | Was to be the ERP / CRM replacing Jobber + Airtable | **Dropped 2026-07-08**, never went live; client management moved to the in-house Client App (`ops.unclogme.app/clients`) |

**What is NOT integrated:** QuickBooks (intentionally excluded — see [ADR 006](decisions/006-no-quickbooks.md)), Ramp (no Supabase integration; Emily reads it directly).

### Viktor (AI coworker)

Viktor is an AI agent embedded in the Unclogme Slack workspace with live integrations across the stack. Not the same as the Claude agent working on this repo — Viktor owns source-data expertise and built the original sync scripts.

- **Primary Slack channel for DB work:** `#viktor-supabase` (ID `C0B08S21HHD` — recreated 2026-04-29; prior `C0AN9KDP5B8` is dead)
- **Strengths:** Jobber GraphQL internals, Samsara webhook quirks, source-data edge cases (and, historically, the Airtable schema, retired 2026-07-24)
- **Weaknesses:** Column name drift — frequently proposes wrong column names. Always validate against `docs/schema.md`.
- **Collaboration rule:** contact Viktor ONLY when Fred explicitly asks. The old "sign-off before structural changes, poll every 3 min" protocol was retired on 2026-06-09. See CLAUDE.md ("With Viktor").

---

## Strategic priorities

### Short-term (3–6 months)
1. Complete Supabase data warehouse — all sources syncing via webhooks.
2. Convert 77 overdue clients to annual maintenance contracts (~$130K locked ARR).
3. Raise prices 10–15% — still below market.
4. Hire bilingual Admin & Tech Director.
5. Ship Jobber → Supabase photo migration (the May 2026 Jobber sunset it was racing did not happen; driver photos from Jobber notes sync hourly on Railway since 2026-11-24).

### Medium-term (6–18 months)
1. Expand to Broward County (currently 0.5% penetration of 5,818 establishments).
2. Google Business Profile + review automation (free growth lever).
3. Outbound campaign against the 10,182 Florida DBPR restaurant records already captured.
4. Resolve the Cutler Bay dump-site bottleneck.
5. Build a driver performance system (safety scores, bonus automation, weekly payroll digest).

### Revenue growth math
- **Current:** ~$56K / month average
- **Target:** $200K+ / month
- **Path:**
  - Convert overdue clients: +$130K ARR
  - 15% price increase: +$100K ARR
  - Broward expansion (200 new clients): +$200K ARR
  - Fill truck capacity (409 → 500+ clients): current fleet can handle 3× volume

---

## How to work with this team

- **Yan is strategic/visionary.** He explores ideas, thinks big. Frame options and trade-offs when he's involved.
- **Fred is technical and systematic.** He builds, implements, tests. Frame decisions with 3NF reasoning and source-of-truth clarity.
- **Diego handles day-to-day office ops.** Reports, scheduling, client comms.
- **Aaron handles field and client relations.** Route planning, on-site issues.
- **Andres is the field source of truth** for equipment, trucks, and field procedures.

### What Fred values (explicit operating preferences)
- **Specificity over generality.** Know our clients, trucks, pricing, stack. Don't give generic answers.
- **Actionable over theoretical.** Build, don't just analyze.
- **Systems thinking.** How does this change ripple? What breaks downstream?
- **Revenue-first.** Every project ties back to revenue growth, cost reduction, or compliance.
- **Speed + quality.** Move fast, don't redo work.
- **No unnecessary artifacts.** Don't generate Excel/docs/screenshots unless asked. Spend tokens on engineering.
- **3NF standing check.** Every schema proposal must state 3NF justification per column. Reference all data via FK.
- **Source-agnostic schema.** Zero tolerance for `jobber_*` / `airtable_*` / source-prefixed business columns. See [ADR 002](decisions/002-entity-source-links.md).

---

*Last reviewed: 2026-04-20; tech stack, client count and Viktor rows corrected 2026-12-02 (Airtable retired, Odoo.sh dropped, Fillout live). Business figures, pricing, fleet and strategy are still the 2026-04-20 numbers. Update this doc when fleet, team, DERM licensure, or revenue posture materially changes.*
