# City and client email logic

*Written 2026-09-03. Covers every path that mails a municipality or a customer about a visit.*

Read this before changing anything that sends mail. Two apps send to the city, one cron sends to the
city unattended, and one path sends to the customer. They share one letter template and nothing else.

---

## The four senders

| # | Trigger | Edge function | Goes to | Attachment |
|---|---|---|---|---|
| 1 | **Admin Review**, "send to city" on a reviewed visit | `send-visit-photos-email` | municipality | Job Completion Report (FP Service Report), photos optional |
| 2 | **DERM Tracker**, "Send to City" on a manifest | `send-derm-email` (`target: 'city'`) | municipality | FP Service Report, which EMBEDS the FOG eManifest and the WWTP receipt |
| 3 | **cron `city-email-sweep`**, `7 * * * *` | `send-derm-email` (`target: 'city'`) | municipality | same as 2 |
| 4 | **DERM Tracker**, "Send to client" | `send-derm-email` (`target: 'client'`) | the customer | same report |

**Where #1 can be called from (2026-11-09, `b47992c4`):** `send-visit-photos-email` and its sibling `rotate-photo` answer a
browser only from `https://admin.unclogme.app` and, since Admin Review moved into the Ops Portal, `https://ops.unclogme.app`
(`ALLOWED_ORIGINS` in each). The old host stays: both run until Fred retires it. Proven live from the portal on 112-YA visit
8113 that day: a send to fred@ayache.com (send 422, delivered) and a rotation to 90 and back. Both functions write with the
service key, so their own audit rows read `send-visit-photos-email` and `sql` from either host. A third app calling either
needs its origin added here first, or the browser blocks the call and the app shows a generic error.

🛑 **1 and 2 are DIFFERENT EMAILS ABOUT DIFFERENT MOMENTS, and that is correct.** #1 goes out when
the service is completed, before the waste has been offloaded, so its letter carries a blue note
saying the manifests will follow. #2 goes out after the manifest is filed and blacked out, and IS
that follow-up. Fred, 2026-09-02: *"when we send an Email for the city at the Admin Review App is
different than when we try to send it at the DERM App, which is not of a problem."*

---

## The Monthly Report to the county: a fifth sender (2026-11-21, Trello #238)

`lwt-monthly` action `send_email { id, format, expect_tickets }` (Ops Portal, Monthly report, check step, Send Email).
Not a visit email: it carries the month's Liquid Waste Transporter report to Miami-Dade.
- **From and reply-to** `UnclogMe <contact@unclogme.com>`, so the county's reply (its payment link and invoice) reaches the
  office inbox. **To** `public.app_config` `lwt_county_email`, never the caller's: SET since 2026-11-29 (the address Diego
  gave in the card's Slack thread; empty answers 409 `no_county_email` and the pages keep the button off). **Cc**
  `public.app_config` `lwt_county_cc` (comma separated, since 2026-11-29, `lwt-monthly` v7: Diego's own address at his
  ask), on a REAL county send only, never a test copy; an address there that cannot be read stops the send
  (`bad_county_cc`) rather than sending without the copy. `overview` returns both (`county_email`, `county_cc`). Values
  are not written in this public repo.
- **Cc and Bcc typed in the window (A4, since 2026-11-29, `lwt-monthly` v8; Fred: "any email can get a copy if it's
  typed out").** `send_email` takes `cc` and `bcc` (arrays): each a real address (`COPY_RE`), lower-cased, at most 10 per
  list, repeats and the county address dropped; anything else answers 400 `bad_copy` before a draft or an email. When
  the page sends either list, the lists are what go and the setting is only the window's starting CC; a page that sends
  neither (the Ops Portal until its hand-off lands) gets the setting as before. The server blocks no outside address:
  the warning ("Make sure this is someone you trust.") is the page's (`scripts/lwt-monthly/app/copy-list.ts`). Every send
  records `cc_emails` and `bcc_emails` in `derm.lwt_monthly_sends` (`2026-11-29_2040`). The Idempotency-Key stays one per
  report and file type, so a second press within 24 hours with other copies is refused by Resend, never a second email
  to the county.
- **The letter** is `supabase/functions/lwt-monthly/letter.ts`: the city letter's shell (logo, contact line, licence footer,
  imported from `_shared/city-letter.ts`, which exports those pieces since 2026-11-21 with its output unchanged), a Report
  Details panel (hauler and licence, period, county invoice, tickets, gallons) and the file card. Fixed copy, facts only from
  the bot's filing row.
- **The file** is the report's saved .xlsx, printed to PDF by the pdf-service when PDF is picked (`makePdf`, shared with
  `download_pdf`), named `LWT_report_<YYYY-MM>.<pdf|xlsx>`. Idempotency-Key `lwt-county:<filing id>:<format>` (one county
  email per report and type for 24 hours).
- **Then** the report is recorded as filed with the session's email (the record action's own bot call); `recorded` is true
  only when the bot's `said.state` is `recorded`. Send first, record second.
- **Log** `derm.lwt_monthly_sends` (service key only, opted out of audit: it is the record), with the Resend id; no delivery
  chip yet (needs a `v_email_delivery` branch).
- **Tests** `test_to` (only @ayache.com / @unclogme.com, refused otherwise): an INTERNAL TEST strip, `[TEST]` subject, never
  recorded, logged `is_test`. Check `scripts/checks/lwt_monthly_edge.mjs`.

## "Has this visit's city email gone?": one view (2026-10-12)

The four senders log to two tables (`visit_photo_email_sends` for #1, `derm_email_sends` for #2 to #4), and until
2026-10-12 every reader picked one of them. **`public.v_visit_city_email_state`** reads both and gives each live visit
one state (`sent`, `report_sent_manifest_follows`, `not_derm`, `not_for_city`, `no_city_email`, `before_go_live`,
`waiting_manifest`, `needs_city_email`, `not_completed`). The 11 AM Admin Review post reads it.
**`public.v_visit_city_email_sends`** (2026-10-12) lists every real city send of a visit from both logs (who, which
app, or the automatic email, and whether the manifest went); since 2026-10-12 ~20:40 ET the Admin Review card and
dialog and the DERM Tracker visit page and /manifests show it. Fred, 2026-10-12: sending more than once is fine, so
nothing blocks a re-send. A daily check (`notification-health`) compares the 11 AM post with the raw send logs.
⚠ A city email sent from someone's own mailbox, outside both apps, is recorded nowhere and still reads as not sent.

## "Did it arrive?": what Resend reported (2026-10-14)

Asked after Hallandale Beach told Diego they "never received" A La Carte's Oct 9 email. Resend showed it Delivered to
both inboxes; the "overdue" notice was the city's own FOG BMP portal reminder, which our email does not clear.
- **Store:** `public.email_events` (edge fn `webhook-resend`, Svix-signed; never purged; Resend itself keeps 30 days).
  **Status:** `public.v_email_delivery`, one row per Resend email, counted on the To line. Both send-history views
  carry `delivery_status`, `delivery_at`, `delivery_detail`; client sends have `public.v_client_email_sends`.
- **Open tracking ON since 2026-10-14** (`links.unclogme.com`); click tracking OFF on purpose (spam filters).
- 🛑 **A city email never reads Opened:** every one Bccs the archive `derm@ayache.com`, and Resend credits one open
  to every recipient (measured). City opens are stored for the D5 decision (a separate archive email) around
  2026-11-18, never shown.
- **An "open" can be a machine:** a test read Opened 8 s after delivery while still unread in Gmail.
- **Every past send (77) reads Delivered** (Fred): 22 confirmed by Resend, 55 assumed (older than 30 days).
- **Bounces, missing reports and partial delivery** reach Fred's daily health email.
- Apps: Admin Review and the DERM Tracker show a chip on every email line (`Building Apps/CLAUDE.md` rule 1e).
- The Ops Portal's Clients pages read one client's emails (both kinds, with To, Cc, Bcc, the copy we hold and these
  three delivery columns as the view gives them) through `client.get_client_emails` (2026-11-14):
  [client-page-reads.md](client-page-reads.md), B3.
Full design, research and decisions: `docs/superpowers/specs/2026-10-14-email-delivery-status-audit.md`.

### Resend Forge on unclogme.com (2026-11-20): activated, NOT carrying our email, and keep it that way for now

Fred activated **Resend Forge** ("Auto configure") on the `unclogme.com` sending domain on 2026-11-20, with
`frg.unclogme.com` as its Return-Path. What it is, from Resend's docs (https://resend.com/docs/resend-forge, read
2026-11-20): Resend's own sending engine on IPs it operates, replacing the engine it has used for years (today our
Return-Path `send.unclogme.com` reports to `feedback-smtp.us-east-1.amazonses.com`, i.e. Amazon SES underneath).
Same API, same SMTP, same webhooks; no code change. Activation needs ONE CNAME, at the chosen Return-Path subdomain,
pointing at Forge; "Auto configure" asks the DNS host (GoDaddy, `ns53/ns54.domaincontrol.com`, a Domain Connect host)
to add it. After it verifies the domain reads **Ready**, and Resend then moves sending over gradually (**Active** when it
routes through Forge). If Forge cannot deliver, Resend falls back to the old engine on its own. Forge runs only in
`us-east-1`; a Dedicated IP domain cannot use it.

- 🛑 **Forge does not support open or click tracking yet, and our open tracking is ON** (since 2026-10-14, above). Resend:
  a domain with tracking on can be activated, "but its email keeps going through the current infrastructure until you
  turn tracking off". So with tracking on, **nothing we send moves to Forge**: today's delivery is unchanged.
- 🛑 **Do not turn open tracking off to get Forge.** Every "Opened" we show comes from it: the delivery chip on every
  email line (Building Apps rule 1e), the client page's email list, and the Mon/Wed/Fri 11 AM `unopened-email-reminder`
  post in #apps-notifications (`public.fn_unopened_emails`). Off, every email would read "delivered, not opened" and that
  post would list them all. Measured 2026-11-20: 18 city emails in 14 days, 2 of them Opened. Revisit when Resend's docs
  say Forge tracks opens.
- ⚠ **The record was not there when checked (2026-11-20, 7:08 PM ET):** `frg.unclogme.com` does not exist at GoDaddy's own
  name server (`ns53.domaincontrol.com`, every record type) nor at 8.8.8.8 / 1.1.1.1, so the Domain Connect step did not
  finish (the GoDaddy authorization window) or is still landing. Harmless either way: Resend says the domain "keeps
  sending at all times while we verify". To finish: Resend, Domains, unclogme.com, Configuration, "Finish Forge setup",
  then Auto configure again or add the CNAME it shows by hand at GoDaddy. The name must be free (a CNAME cannot sit beside
  other records at that name). Check: `Resolve-DnsName frg.unclogme.com -Type CNAME -Server ns53.domaincontrol.com`.
- Nothing else in DNS changes: SPF, DKIM (`resend._domainkey`), DMARC (`p=none`) and Google's MX stay as they are. Forge
  for RECEIVING (an MX change) is not ours: unclogme.com mail is received by Google Workspace.

---

## Which cities get the email, and the Broward cities we cannot reach (2026-10-12)

**The rule.** A city email goes to the inboxes in `properties.city_emails` of the property the visit was set at, and
nowhere else. A visit whose property has none reads `no_city_email`: it is never on the 11 AM list and never swept.
That is by design, not a gap in the list. Fred, 2026-10-12, on which cities: *"Broward, surfside and hallandale"*.

**Inboxes on file (2026-10-12):** Surfside 39 properties (three added by `2026-10-12_1530`), Hallandale Beach 19,
Miami Beach 1. No other city has one.

**The Broward cities we have clients in but no address for** (active clients, measured 2026-10-12):

| city | properties | visits since go-live (2026-09-15) reading `no_city_email` | what was found |
|---|---|---|---|
| Fort Lauderdale | 17 | 7 | no published FOG address |
| Hollywood | 14 | 2 | no published FOG address |
| Pembroke Pines | 3 | 1 | no email: haulers upload to a portal, `pembroke.carmody.co` (questions: dnaranjo@ppines.com) |
| Pompano Beach | 3 | 0 | no published FOG address |
| Plantation | 1 | 0 | no published FOG address |

Found by web research on 2026-10-12 (read only, nothing written). So today none of these cities gets a copy from us.

**The law, read on leg.state.fl.us on 2026-10-12.** Florida Statutes s. 403.0741 (grease waste removal and disposal):
- (3)(a): the hauler documents each removal and disposal with a service manifest.
- (3)(d): **within 30 days after disposal, the hauler sends a completed, signed manifest to the originator (the
  restaurant), the county where the originator is, and the municipality where the originator is.**
- (3)(e): the originator and the hauler each keep a signed copy on site for 1 year.
- (6)(a): local governments may receive manifest copies and violation reports from haulers.

⚠ That is our reading of the text, not legal advice. **OPEN (Fred, with Jonathan):** whether we must still send a copy
to a city that publishes no address, and whether Broward County collects the copies for its cities. Nothing is built
for it.

**To add a city once its address is known:** put the address in `city_emails` on each property in that city (the
Client App property dialog, or a migration like `2026-10-12_1530`). ⚠ The city's visits since go-live then move from
`no_city_email` to `needs_city_email` at once and appear on the next 11 AM list (10 visits today, table above), so
send those or expect them. The Pembroke Pines portal cannot be reached by the mailers: it would be a manual upload, or
a bot of its own.

---

## One letter, one file

Both city senders render `supabase/functions/_shared/city-letter.ts`. Before 2026-09-02 they each
built their own, and a municipality received two visibly different letters from the same company for
the same job: the DERM one was plain prose with no service-details panel, no attachment card, no
phone number and no licensed-hauler footer, and it signed off *"Thanks again for your hard work, and
feel free to recommend us to the restaurants in your city ;-)"*.

**Only five things are parameterised. Everything else is fixed copy to a regulator.**

| parameter | what it does |
|---|---|
| `clientName` / `address` / `visitDate` | the SERVICE DETAILS panel |
| `serviceType` | defaults to the fixed `Grease Trap Cleaning` label |
| `card` | the attachment card, or `null` for no card at all |
| `manifestsToFollow` | the blue "a second email is coming" note |
| `isTest` | the internal test strip above the letter |

🛑 **THE BODY IS NOT A REQUEST PARAMETER, ON PURPOSE.** If the caller could pass body text, the
caller would choose what a regulator reads. To change the wording you edit that file and redeploy.

🛑 **DO NOT REINTRODUCE A LOCAL BUILDER.** Two copies of a regulator-facing letter is the trap this
repo already paid for with the base64 encoder (see the OOM section in `CLAUDE.md`): the second copy
is the one nobody re-tests. The markup was extracted mechanically by
`scripts/probes/email/build_city_letter.py`, which asserts every substitution; re-run it rather than
hand-editing if the source template moves.

⚠ **The subjects still differ** and were deliberately not unified: `Grease Trap Service Completed`
for the completion notice, `DERM Manifest for <client>` for the manifest submission. They describe
genuinely different emails. Fred asked for how it LOOKS, and the body is what he was shown.

### Card copy by sender

| sender | card title | card subtitle |
|---|---|---|
| Admin Review | `Job Completion Report` | `Service details only` |
| DERM, report attached | `Service Report` | `Manifest Form & Transporter Manifest` |
| DERM, nothing attached | **no card at all** | |

That last row matters: a letter with no attachment is a real branch (Fred, 2026-08-26, the letter
still goes out) and it must not show a card promising a document that does not exist.

---

## The preview is rendered by the sender, not re-typed beside it

`send-derm-email` accepts `preview: true`. It returns `{ ok, preview, target, subject, html, text,
is_test }` and the DERM Tracker renders that `html` in a sandboxed iframe.

🛑 **WHY, AND WHY NOT JUST FIX THE WORDS.** The dialog used to carry its own hand-written copy of the
body. When the real letter moved into `_shared/city-letter.ts` the copy stayed behind, so an operator
previewed *"Thanks again for your hard work, and feel free to recommend us to the restaurants in your
city ;-)"* while the municipality received the structured letter. Editing the app's copy would have
fixed that day and guaranteed the next drift. **A preview that is generated by the sender cannot
lie.**

🛑 **THE EARLY RETURN IS THE SAFETY PROPERTY.** The branch sits ABOVE both send loops, so nothing
downstream is reachable: no Resend call, no `derm_email_sends` row, no PDF render. Do not move it
below anything. Proven rather than argued: two live preview calls returned 200 with the letter while
`derm_email_sends` stayed at 122 rows, and the response has no `sent` key.

⚠ It renders the letter as a **successful** send would look, with the attachment card the normal
outcome produces. It cannot know whether the renderer will fail, and doing a real render to draw a
preview would put a 60-second PDF job behind opening a dialog.

⚠ Its address and date come from the manifest and the client's property, not from the rendered
report, which is what supplies them on a real send. Close, not identical.

Re-runnable check: `scripts/probes/email/derm_email_preview_probe.js <manifest_id> <client_id>
[city|client]`. It asserts the new copy is present, the old line is absent, and there is no `sent`
key.

---

## `include_photos`

Added 2026-09-03 because `send-derm-email` called the renderer with `include_photos: true`
**hardcoded**, so every report a municipality has ever received from that path carried the photos.

- Request field on `send-derm-email`. **Absent means true**, so every existing caller is unchanged.
  Only an explicit `false` turns photos off.
- Threaded through `renderVisitReport` and `buildReportAttachment` to both the city and client loops.
- Recorded in `public.derm_email_sends.include_photos`. The rendered PDF is not stored anywhere, so
  without that column there is no way to tell later whether a regulator submission carried the
  photographs. NULL on the 110 rows that predate the flag, deliberately not backfilled.
- The Admin Review side already had this as `visit_photo_email_sends.include_photos`.
- **Per recipient since 2026-09-11.** Each entry of `recipients[]` may carry its own
  `include_photos: true|false`; anything else means "not stated" and the body-level flag applies.
  The automatic sweep uses this to give each manifest the photo choice of the Admin Review send
  that unlocked it (`derm.v_city_email_queue.manual_include_photos`). The rendered PDF and the
  `derm_email_sends.include_photos` row for that recipient both use the per-recipient value.

⚠ **A visit whose photos are all unclassified renders the SAME pdf either way.** Photo roles in
`public.photo_links` are only `other` and `attachment`; the before/after split lives in
`public.photo_classifications.service_phase`. Visit 6347 has 42 photos and zero classified, so both
renders came back byte-identical at 271 KB. **That is a test that cannot discriminate, not a passing
test** - pick a visit with classified photos (6568 has 39, 6617 has 18) when verifying this flag.

---

## The manual-send gate (2026-09-11)

The automatic city email is no longer "24 hours after blackout, unconditionally". Fred, 2026-09-11:
*"An automatic email to the city, can only be send when: We've send an email to the client first
without the DERM Manifests, if it has the DERM Manifest when we manually send it, then skip the
automatic email to the city for that visit ... the automatic email should follow the same selection
[with or without the classified photos]."*

Per (manifest, client) in `derm.v_city_email_candidates`, evaluated from `visit_photo_email_sends`
(the Admin Review send log) over the live visits of that client on that manifest:

| newest relevant `status = sent` row | status | automatic email |
|---|---|---|
| any row with `include_manifest = true` | `suppressed_manual` | never (the report already carried the manifest) |
| no row with `include_manifest = false` | `awaiting_manual_send` | not yet, whatever the blackout state |
| a row with `include_manifest = false` | `waiting` / `before_go_live` / `ready` | at `greatest(blacked_at, manual_sent_at) + city_email_delay`, with `include_photos` = that row's `include_photos` |
| (any) a city row in `derm_email_sends`, e.g. **Send to city** pressed in the DERM Tracker | `already_sent` | never: the DERM app sends the manifest itself (Fred, 2026-09-11) |

`include_manifest` NULL (rows before the column existed) is reconstructed from timing since
`2026-09-11_2310`: sent before `blacked_at` = without the manifest (unlocks, `manual_inferred = true`),
sent at or after it = with (suppresses), because `derm_manifest_url` is only written at blackout. Test rows
(`is_test = true`) count for both while `city_email_live_sends` is not `true`; once live, only real
sends do. `include_manifest` is `customer.work_orders.derm_manifest_url IS NOT NULL` at send time,
the DERM manifest only, never the WWTP receipt (narrowed 2026-09-11 in the sender and in
`public.v_visit_report_manifest` together).

✅ **Go-live coupling, closed 2026-09-15:** `send-visit-photos-email` (v35) no longer has `IS_TEST`; it
resolves the To address from the visit's property, logs `is_test = false`, refuses a body `test_recipient`
with 400 `test_recipient_retired`, and BCCs the compliance archive like `send-derm-email`. Sender 1 is
now a real regulator submission and the unlocking send for sender 3.

## The gates, and what "test mode" means

Everything lives in `public.app_config`, which is audited. **Production since 2026-09-15 09:07 ET**
(`2026-09-15_0907_city_email_go_live.sql`); the table shows the production values.

| key | today | effect |
|---|---|---|
| `city_email_live_sends` | **`true`** | when `false`, every city send is forced to the test recipient and logged `is_test=true` |
| `city_email_test_recipient` | **empty** | where gated sends land; must stay empty in production (a value here is copied into every sweep body and honoured even with the gate open) |
| `client_email_live_sends` | **`true`** | the CUSTOMER-facing send is LIVE and reaching real addresses |
| `city_email_start_from` | **`2026-09-15 13:07:34.336825+00`** | the automatic sweep's on/off switch AND backlog cutoff in one value; `infinity` = OFF |
| `city_email_delay` | `24 hours` | how long after the blackout the automatic email may go, once a manual send has unlocked it (see below) |
| `city_email_retry_after` | `20 hours` | stops a re-send loop |
| `city_email_batch_limit` | `5` | per sweep run |

**What was test-mode scaffolding, and went at cutover (all done 2026-09-15):**

1. The **INTERNAL TEST strip** above the letter. It is keyed on `isTest`, which is keyed on
   `test_recipient`, so it disappears by itself the moment the gate opens. Nothing to remove.
2. **`city_email_test_recipient`** must be cleared, or every automatic email keeps going to Fred and
   is logged `is_test=true`, which also means the `already_sent` guard never matches and the sweep
   retries the same manifests forever.
3. The ADMIN REVIEW dialog's **test-recipient field and Test mode box** (Fred, 2026-08-16: "On prod it needs
   to send directly to the correct email set for it"; the memory note
   `project_city_email_test_modal_must_be_removed_at_prod` is about this dialog, not the DERM one).
   Removed 2026-09-15: the dialog shows a read-only To line from `public.v_visit_city_email.city_emails`.
4. The DERM Tracker city dialog's **Test mode banner and prefilled test address**. Removed 2026-09-15: it
   opens in real mode with a To line per recipient from `derm.v_manifest_recipient_city_emails`; typing
   an internal address into the optional field still sends a deliberate test copy.

### 🛑 Cutover order, and it is not one statement (shipped 2026-09-15 as one transaction; kept as the rule for any future flip)

```sql
-- 0. FIRST: no test address may be sitting in properties.city_emails, or the sweep mails it as a
--    real municipality. Known: 009-CN property 42 has held fred@ayache.com.
select c.client_code, p.id, p.city_emails
  from public.properties p join public.clients c on c.id = p.client_id
 where p.deleted_at is null and p.city_emails && array['fred@ayache.com','test@example.com'];

-- 1. open the gate BEFORE clearing the recipient
update public.app_config set value = 'true' where key = 'city_email_live_sends';

-- 2. now clear it. Doing this FIRST returns 503 city_gate_misconfigured on every DERM email,
--    city and client, because the recipient regex rejects an empty string while the gate is shut.
update public.app_config set value = ''     where key = 'city_email_test_recipient';

-- 3. LAST. This is the switch that admits manifests, so nothing moves until it lands, and it also
--    sets the backlog cutoff: anything blacked out before this instant is never swept.
update public.app_config set value = now()::text where key = 'city_email_start_from';
```

Verify on the first sweep, which runs at `:07`. A real send writes `is_test = false` with a
municipal address:

```sql
select recipient_type, is_test, recipient_email, include_photos,
       sent_at at time zone 'America/New_York'
  from public.derm_email_sends where sent_at > now() - interval '2 hours' order by id desc;
```

⚠ **Before go-live `city-email-sweep` ran hourly and sent nothing** because `city_email_start_from = infinity` admitted nothing; since 2026-09-15 it admits pairs whose `GREATEST(blacked_at, manual_sent_at)` is after the go-live instant. A cron that has been running
harmlessly for days is a far better thing to switch on than one whose first execution is also its
first real send.

⚠ Read `derm.v_city_email_candidates.status`, never the queue view, to see why a manifest is not
going out. `no_city_email` dominating is the normal shape of this system, not a gap.

---

## Safety properties worth not breaking

- **The FOG-document guard is `derm.fn_fog_documents()`, in both loops** (2026-09-13): a redacted
  Miami-Dade sheet OR a Broward per-visit FDEP sheet satisfies it; nothing else does. Skip reasons
  `no_fog_document` (no document for any of this client's visits on the manifest) and
  `fog_lookup_failed` (the RPC did not answer). Do not re-implement the rule by reading the two
  tables: that is how the consumers diverged before `2026-09-09_0100`. The city loop no longer
  requires `derm_manifests.derm_address_url`; an FDEP-only manifest has none.
- **The city inbox is resolved through THE VISIT'S PROPERTY, never the client's property list**
  (2026-09-12). With `recipients[].property_id` the sender narrows to that property; without it,
  it resolves `manifest_visits -> visits (this client, not deleted) -> property_id` and narrows to
  those, skipping `no_property` when there are none. `client_id` stays on the query either way. The
  preview letter takes its address the same way. The three DERM-app flags (`derm.manifests.
  city_total_count`, `derm.manifest_recipients.has_city_email`, `derm.visits.has_city_email`) use the
  same rule (`2026-09-12_2015_derm_app_city_inbox_from_visit_property.sql`), so what the app offers and what the sender does agree.
- **`test_recipient` is what makes a smoke test safe**, decisively: `toList = testRecipient ? [testRecipient] : cityEmails`,
  and `CITY_BCC` is dropped when it is set. `scripts/probes/derm_email_smoke.js` always sends it.
- It must run **server-side**: `send-derm-email` is origin-restricted to `derm.unclogme.app`, so a
  browser call from anywhere else dies at the preflight with a bare `TypeError: Failed to fetch`,
  which looks like a broken function and is not one.
- **An unrecognised `test_recipient` is REFUSED (400), never ignored** - ignoring it would fall
  through to the real municipal recipients.
- The **base64 encoder is duplicated** in `send-derm-email` and `send-visit-photos-email` and must
  stay byte-identical; `scripts/probes/b64_chunked_test.js` reads both and fails on drift.
- `MAX_REPORT_BYTES` is **8 MiB** here, deliberately not the sibling's 25 MiB: this function loops
  over recipients in one invocation and the sibling sends one email per invocation.
