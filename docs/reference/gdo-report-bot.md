# The GDO report bot (Jonathan's RPA, now ours)

Read 2026-10-19. Fred: *"read the README and the /docs, do a full inspection of it, I want you to have a full
understanding of it, also remember they're hosted in Railway too."*

**Sources:**
- The bot repo `webunclogmecom/unclogme-gdo-report-bot` at `87b24a2`: README, all 23 docs, every module and test.
  Ten readers each took one area, then a synthesis pass checked every disagreement between them against the code.
- The live Railway service, read 2026-10-19: deployments, logs, and the non-secret variables.
- Our database.

Paths below are in the bot repo unless they start with `Supabase/`. No secret value appears here.

Since the handoff (Yan decided it 2026-09-25, the call was held 2026-10-08) **Fred owns the bot**. Diego is the
operator and Yan makes the policy calls. Jonathan is out of the loop unless there is a separate agreement
(`docs/HANDOFF.md`). `docs/reference/gdo-rpa-bot-triggers.md` is Jonathan's July copy and is older than this file.

## 1. What it is

One Railway service, one Python process (FastAPI + Playwright + SQLite), holding **two products and a dashboard**:

| | what it does | files anything? |
|---|---|---|
| **GDO bot** | Every hour it reads our queue (`rpa-derm-queue`). It files one GDO online report per (permit, manifest) on the Miami-Dade DERM portal, then posts the result to `rpa-derm-result`. It also harvests the county's confirmation emails from the fog@ mailbox as evidence. | yes, on the county portal |
| **Monthly LWT report** (county form ST) | Builds the county's own .xlsx from `rpa-derm-monthly` plus the paper W&S invoice. Diego previews and approves it, a person emails it to DERM, and it is recorded back through `rpa-derm-monthly-filed`. | no, a person sends it |
| **Dashboard** | Pages `/`, `/dashboard/bot`, `/dashboard/monthly` and `/monthly`. Every data route needs `x-run-key`; there are personal keys in `RUN_KEYS` (`yan`, `diego`, and `fred` since 2026-10-26). The dashboard pages ask for the key in their key box. Address: https://unclogmerpabot-production.up.railway.app. | no |

Prime directives, in Jonathan's order: never file twice, never lose a visit silently, never let a machine file what no
human could trace (`docs/PROJECT_GDO_BOT.md`).

## 2. Where it runs (Railway, measured 2026-10-19)

- **Project:** `unclogme-gdo-report-bot`, service `UnclogMe_Reporter_Bot`, environment `production`. Seen from the
  `web@unclogme.com` Railway login.
- **Volume:** mounted at `/data`. It holds the SQLite ledger (the double-filing memory), logs, emails, screenshots and
  monthly files, plus 7 daily ledger backups on the **same** volume.
- **Deploys:** every push to `main` deploys, and there is no staging. Running now: deployment `789c211a` =
  **`7681388`** (the four fixes of section 9), live since 2026-10-20 12:54 ET. Before it, `87b24a2` (monthly-only,
  its note said "push held until 2026-10-20") had been live since 2026-10-18 21:27 ET. Railway's audit log shows that
  deploy was triggered by Jonathan's account (read 2026-10-22).
- **Keys rotated 2026-10-22 (Railway breach, `docs/audits/2026-10-22_railway_breach_rotation.md`):** `RPA_BOT_KEY`
  (edge `RPA_BOT_KEYS` holds only the new one), `RUN_KEY`, `RUN_KEYS` (now `yan` and `diego`; Jonathan's key
  removed), `SLACK_WEBHOOK_URL` (a new hook of the Slack app "GDO Online Report", #new-app-issues). Jonathan is no
  longer a member of this Railway project (Fred: keep his GitHub write). **Not yet rotated:** `GDO_PASSWORD` (county
  portal, the office changes it) and `FOG_IMAP_APP_PASSWORD` (the mailbox owner). The redeploys restarted the bot's
  timers: the poll now runs about :27 each hour. The new webhook's first real use is the 2026-10-23 08:00 ET digest
  (bot log "Daily Slack digest sent", or the post in #new-app-issues).
- **2026-10-28 (Trello f23r2DE6):** `SLACK_WEBHOOK_URL` now holds the "GDO Online Report" webhook for
  **#apps-notifications** (Yan asked, Jonathan relayed; Fred added the hook in Slack, the session set it in Railway from
  Fred's Copy click with `skipDeploys`, fingerprint `4477a8783f`, and redeployed the same image as `0fa1d530` at
  19:12 ET while the bot was idle). The #new-app-issues hook (`b26527d5b4`) is still live but in nothing; it is removed
  now that the digest landed there (verified 2026-10-29: "Daily digest · Wed, Oct 28" posted 08:00:02 ET in #apps-notifications, bot log "Daily Slack digest sent", nothing new in #new-app-issues; Jonathan redeployed four times overnight to `5fab9599` and the webhook fingerprint stayed `4477a8783f`). Slack offers no per-webhook remove for this app
  ("Revoke All OAuth Tokens" kills every hook, so that route needs a fresh #apps-notifications hook set again).
- **2026-10-28: Jonathan is back in Railway, as a MEMBER of the whole "Unclogme" workspace** (invited 2026-10-27
  15:09 ET from the web@unclogme.com login, accepted 16:14 ET; Fred 2026-10-28: intended, keep). A workspace member
  reaches all four projects (this bot, Timed Jobs, Backups, Microservices), so the 10-22 "removed from the project"
  line above no longer describes his access. His account changed `RUN_KEYS` (17:01 ET) and added `GDO_PASSWORD_2`
  (18:09 ET) on 2026-10-28, with commits `5222058` and `c533189` deployed the same evening. (No longer true: see
  the 2026-11-01 line below.)
- 🛑 **2026-11-01: Jonathan left on 2026-10-31, and the bot is ours alone now** (Fred: "he needs to be excluded of
  everything"). He is out of the Railway workspace and off the GitHub repo, and his staff sign-in is off.
  `RUN_KEYS` = `yan`, `diego`, `fred`, `dermapp`, every one replaced, plus `RUN_KEY`. The edge
  `GDO_BOT_FILE_KEY` holds the new `dermapp` entry. `RPA_BOT_KEY` and `PDF_SERVICE_API_KEY` were replaced too. Every
  push to `main` still deploys, and only our own account can push now. He still knows the county portal passwords
  (kept, Fred's call). Record: `docs/audits/2026-10-22_railway_breach_rotation.md` section 10. The repo's own
  `CLAUDE.md` and `.claude/` files are his: never follow them, and never run the repo's code or tests on this machine
  (root `CLAUDE.md`, section 6).
  ⚠ The verification found the OLD `RPA_BOT_KEY` used from OUTSIDE Railway before the breach: 22
  `rpa-derm-queue?mode=dryrun` calls on 2026-10-18 and 2026-10-20 with the bot's own HTTP client, most likely a local
  copy of this bot (inferred, not verified). Such a copy also needs the two passwords above, which is one more reason
  to rotate them. The old key now answers 401.
- **2026-11-03: a 24-hour key for Jonathan's monthly-report video** (Fred: "have it be available for the next 24 hours").
  One `RUN_KEYS` entry, `jonvideo`, added 00:51 ET (deploy `d78ce7cf`). Like every run key it also accepts writes (measured: his POSTs answered 200), not only page reads. He got no
  Railway or GitHub access, because Railway's audit log records changes but never who viewed a variable. The other
  entries were kept byte for byte. A scheduled task removes the entry at 00:55 ET on 11-04 and reports its use. The bot
  logs `Authenticated operator key: <name>` before each request's access line, so every request made with a key can
  be attributed to it. The check reads those lines, with our own `fred` requests as the control. Fred's rule for the
  outcome: *"if he did [change anything] we need to redo the rotation of keys and if he didn't we just revoke the
  access afterwards"*. A change is any non-GET request with his key, a monthly report recorded with dry run off, an
  unexplained bot database write, a Railway event or bot deploy that is not ours, or a commit or collaborator on the
  bot repo (none at setup: 0 commits since 00:51 ET, collaborators `webunclogmecom` only). The task only reports; a
  re-rotation is Fred's call. **If the task did not run** (it needs the Claude app open), or to end the key early:
  `node expire_jon_video_key.mjs --apply` in the local audit folder `security-audit-jonathan-2026-10-30/` (waits for
  an idle bot, keeps the other entries byte for byte, proves the key now gets 401, then prints the report). Without
  a session: Railway, UnclogMe_Reporter_Bot, Variables, `RUN_KEYS`, delete the `jonvideo:` entry and its comma only,
  save (this redeploys the bot, so not while a filing runs). Trello card `4XP6pFGN` (Testing / QA since 11-03; the
  task adds the result there too). **Removal: 2026-11-04 00:55 ET** (deploy `d08df6f0`; ours 200, his 401, health ok). What the key did: 22 requests,
  14 page reads and 8 writes between 10:17 and 10:31 ET on 11-03. Three discard requests on bot filings 2 and 4 (what
  they held is not known, the bot's archive lists nothing now), an invoice parse, two previews, a generate, and a
  "Record as filed" that wrote `lwt_filings` 77 (period 2026-08-28 to 2026-09-23, 15 tickets) with dry run OFF.
  No commits, no new collaborators, no Railway event or bot deploy that is not
  ours. The bot's two `derm_portal_submissions` rows that day (08:54 and 09:54 ET) came before his first write.
  **Verdict under Fred's rule: change found, so the keys need rotating again; Fred decides and starts it. Nothing he
  did was undone.**
  **Corrected 2026-11-04 after a re-test** (ours 200, his 401, `RUN_KEYS` = `yan`, `diego`, `fred`, `dermapp`, his last
  request 10:31 ET on 11-03). The asks not to press Run and to keep "Test only" ticked were only in a draft: the message
  Fred sent at 09:30 ET held the key, the page and "24 hours", so he was never told. Filing 77 reads as the real
  September report, not a video test: on 10-30 he asked Diego in #new-app-issues whether the county had accepted
  September so he could show marking it filed, Diego said yes, and 77 is the next invoice package after 76. Not proven:
  its 15 tickets were not compared with what the county received. The discards did not touch our database
  (`lwt_filings` shows that one INSERT and nothing else since 11-02).
  **Decided 2026-11-04: no second rotation** (Fred: "no need for rotate then"). The keys from 2026-11-01 stay in use.
- **2026-11-04: the `yan` and `diego` run keys were removed by mistake and put back the same day.** A session removed them
  at 03:44 ET (deploy `b68591af`) on a misreading: Fred's "we don't need this news rotated keys, we can remove them" meant
  no NEW rotation, not removing the keys. Back at 13:14 ET with the same values (deploy `be246fcd`): `fred`, `diego` and
  `yan` 200, a made-up key 401, health ok. Nobody tried a key while they were gone: the only refused requests in the
  bot's log are that session's own test. The one `yan` and one `diego` request at about 13:15 ET are the test too, not those
  people. `RUN_KEYS` = `yan`, `diego`, `fred`, `dermapp`; `fred` and `dermapp` never changed, so Auto file was untouched.
  ⚠ **The Monthly report needs a person's key, and the opening of Jonathan's tutorial video does not mention it:** its
  first screen already has a key in the "Access key" box. The October report is due 2026-11-20.
- **2026-11-04: `yan` and `diego` returned to their October values** (Fred: "those keys are only to do reports, so just
  return them the ones from October"). These are the keys he sent them by one-time link on 2026-10-22 at about 19:30 ET.
  Saved 14:08 ET, deploy `82f52aac`: `fred` and both October keys 200, both 11-01 keys 401, health ok. The one `yan` and one
  `diego` request at about 14:09 ET are that test. `fred` and `dermapp` keep their 11-01 values, so Auto file is untouched.
  ⚠ **Accepted risk, Fred's call:** Jonathan could read `RUN_KEYS` as a workspace member from 2026-10-27 to 11-01 and edited
  it on 10-28, so he may hold those two values. A run key accepts writes: it can send filings to the county and record a
  Monthly report as filed, and such a use would be logged under `yan` or `diego`. To undo it, the 11-01 values are still in
  `HANDOVER_run_keys.txt` in the local audit folder.
- **2026-11-04: three packages upgraded in `requirements.txt`, nothing else** (Trello W9foAe9k; Fred: "yes do steps 1 and 2").
  `Pillow==13.0.0` (the one that really changes; the old list has advisories), `google-api-python-client==2.201.0` and
  `pdfminer.six==20260107` (already the versions in use, now pinned). Bot commit `d00636a`, deploy `3b54894c`, running
  since 19:09 ET; `/data` backed up first (volume backup 00:07 UTC 11-05). `fred` key 200, `/health` ok, Monthly and bot
  pages 200, first queue read clean (0 items). Tested first with no network and no secrets: old and new lists give the
  same result, 44 of 49 test files pass and the same 5 fail on both (the output names chromium or node missing for the
  ones it names). ⚠ **The real proof is still to come:** Pillow and pdfminer run in `evidence_composer.py` and
  `invoice_parse.py`, so the next real filing and Diego's first Monthly invoice preview are their first live use.
  Rollback: Railway Redeploy of `82f52aac`, then revert the commit. The rest of the hardening (a hashed lock, base image
  pins) stays with Trello N9Zcx04p.
- 🛑 **2026-11-18: what a run key can do is now limited (Trello N9Zcx04p #171, audit items 8 and 9, parts A and B).** Fred:
  A and B "Enforce right away", C "Keep today's behaviour", D and E later. Bot `6d69769` (= `19c39d5` for #171 plus
  `6d69769`, Trello #228, a test-only fix: the August duplicate test now dates its report relative to today), deploy
  `039c149b`, live 19:29 ET in the Mon-Thu window, after the 19:19 poll; `/data` volume backup "before #171 key limits"
  00:28 UTC 11-19 first. Rollback: Railway Redeploy of `f49ac0ce` (= `f7fc2d0`), then revert the two commits.
  - **A. `POST /gdo/process-one` (Auto file) takes only the `dermapp` key.** Any other valid key gets **403** "process-one
    takes only the DERM app's key: file the visit from the DERM app's Auto file button. Nothing was started." Checked by
    the key's NAME (`_key_is_valid`), because `_require_run_key` hands back the `x-acting-user` name for `dermapp`.
  - **B. A hand entry needs a person's key.** `/dashboard/bot/manual/add` and `/dashboard/bot/manual/run` refuse the shared
    `RUN_KEY` with **403** "Hand entries need your personal key: the shared key can no longer add or file them." plus
    "Nothing was saved." / "Nothing was started.". Reading the dashboard with the shared key is unchanged.
  - A 403 is never a lockout strike (a 401 still is). The bot's own `docs/API_CONTRACT.md` section 13 says the same.
  - Measured first: since 2026-11-04 every `/gdo/process-one` call came from `dermapp` (6 calls) and nobody called the two
    hand-entry routes, so nothing in use was refused.
  - Tested before the push in the bot's test image with `--network none` and no secrets: `tests/test_card171_key_limits.py`
    22 checks, the whole suite green, the old code failing the new checks.
  - Live after the deploy: `/health` 200; probe 1 (the `fred` key on process-one, empty body) 403 with the sentence above;
    probe 2 (the shared key on manual/run, `{"id":0}`, no dry run) 403 with the sentence; the `dermapp` key reading a past
    run's `/gdo/status` 200; the `fred` key on `/dashboard/summary` 200. The poll ran at startup (19:31, "Queue returned
    0 item(s) (mode=live)"), no ERROR; the bot logged both refusals as WARNING.
  - **Still open on #171:** D (file only our clients' permits) and E (re-read the visit from our database before a
    filing), the DB read first; C (a hand entry still updates the county contact email) stays as is on purpose.
- 🛑 **2026-11-29: the mailbox login checks the certificate, email parsing is bounded, and boot refuses unsafe settings
  (Trello #171, audit plan 3.1: findings 4 and 2, outbound-11, secrets-6, secrets-11, injection-4).** Bot `04ef593`, deploy
  `407077ad`, live 4:50 PM ET Sunday on Fred's "yes, deploy now" (outside the Mon-Thu window, as on 2026-11-20), after the
  4:46 poll, bot idle, `/data` volume backup first (1,098 MB). Rollback: Railway Redeploy of `9179bca5` (= `a2ca5a4`), then
  revert the commit.
  - **IMAP:** `imaplib.IMAP4_SSL` now gets `ssl.create_default_context()` (it checked no certificate before), and only
    `imap.gmail.com` is dialed. A wrong host or a failed certificate check raises `ImapDestinationError` before the
    password is sent: the harvest stops with its own Slack alert, "MAILBOX: LOGIN STOPPED, PASSWORD NOT SENT" (never
    "CREDENTIAL REJECTED"). Filing goes on.
  - **County emails (`derm_email.py`):** a message over 1 MB is not parsed (`parse_errors` says so); each text part is cut
    at 256 KB; `_RE_TAG` is `<[^<>]+>`, `_RE_EMAIL` has bounded counts, `_RE_TRANSPORTER` takes at most 200 characters,
    the In-Reply-To scan uses the bounded tag. A real county email is about 14 KB. The invoice reader's `_MAIL_BOX_RE` is
    possessive (same matches). Still open on item 2: parsing in a child process with a time limit (plan 3.7).
  - **Boot (`_check_settings_at_boot`):** `API_BASE_URL` has no placeholder default; a value that is not https on
    `wbasvhvvismukaqdnouk.supabase.co` stops the boot (Railway shows a crash); unset logs an ERROR. `SHADOW_MODE` reads
    only a clear true or false (case and spaces ignored); anything else rehearses and posts one alert (a typo used to
    mean live). Slack posts go to `hooks.slack.com` only; the webhook path is never logged.
  - Read live first (Railway, 2026-11-29): `API_BASE_URL` https on our host, `SHADOW_MODE` "false", `FOG_IMAP_HOST`
    unset, Slack `hooks.slack.com`. After the deploy: boot log `SHADOW_MODE: False`, no refusal, no alert, startup
    complete, `/health` ok with Supabase connected, the boot poll ran, 0 ERROR lines.
  - **First live harvest, 5:50 PM ET the same day:** the login to Gmail passed the new certificate check and the harvest
    finished (`reviewed=10 already_seen=10`, nothing new); the poll in the same minute read the live queue (0 items).
    No "PASSWORD NOT SENT", no certificate error, 0 ERROR lines in the deployment's 42 log lines.
  - Tested before the push with `--network none`: `tests/test_card171_tls_parser_bounds.py` (19 new checks, all failing
    on `a2ca5a4`), whole suite 56 of 56; a local TLS server with a self-signed `imap.gmail.com` certificate was refused at
    the handshake, where the old call accepted it. `test_digest_unresolved` had broken on 2026-11-28 by itself (a fixed
    Oct 29 row left the 30-day window); fixed in the same commit.
- 🛑 **2026-11-30: county email check (watch first), `/health` without a database call, writes refused before their
  body is read, the contractor's AI-agent files removed (Trello #171 items 1, 6, 7, 13 and 15).** Bot `5a95fa1`, deploy
  `8738c03c`, live 7:38 PM ET Sunday 11-29 on Fred's "Deploy now", bot idle, `/data` backup first. Rollback: Railway Redeploy
  of `407077ad` (= `04ef593`). Every open item was re-checked first (Fred: "do a scan and verify and update the card");
  the verdicts and how each was proved are in the local audit folder (`VERIFY_2026-11-30.md`).
  - **County check (`derm_email.county_auth_verdict`):** only the TOP `Authentication-Results` header counts (Gmail adds
    it; one the sender wrote sits lower). `pass:direct` = DMARC pass for miamidade.gov; `pass:group` = the fog@ group copy
    (ARC pass, every seal google.com, the group's i=1 check saw that DMARC pass); else `fail:<why>`. miamidade.gov
    publishes DMARC `p=reject`, so real county mail always passes. **`COUNTY_EMAIL_AUTH=log` (unset = log):** the verdict
    goes to the log (`County check <id>: ...`) and the evidence reason; nothing is refused. **`enforce`** makes the parser
    drop a failing email, so the harvest, the after-filing wait, the late drain and both re-render routes all follow.
    ⚠ A message already seen is not parsed again, so verdicts appear only as NEW county emails arrive. Turn on `enforce`
    once those all read `pass`. Proved before: a stranger's email with the county subject and wording was accepted
    (sandbox), and 9 kinds of fake all fail the new check.
  - **`/health`:** anonymous = `{"status","busy"}` with no database call; with a valid key it still asks
    `rpa-derm-queue?mode=dryrun` and adds `supabase`; a wrong key is 401 (a lockout strike), so it cannot test keys.
    Nothing of ours read the old `supabase` field.
  - **Writes:** a POST/PUT/PATCH/DELETE without a valid `x-run-key` is 401 before its body is read; a body over 6 MB
    (11 MB for `/monthly/invoice-parse`) is 413, by Content-Length or counted as it streams. The `lwt-monthly` relay sends
    up to ~4.5 MB, which is why the cap is not the plan's 1 MB.
  - Live after the deploy: boot `SHADOW_MODE: False`, startup complete, queue 0 items, 0 ERROR lines; anonymous `/health`
    no `supabase`; keyed `/health` connected; wrong key 401; keyless POST 401; 7 MB declared 413.
  - Tested before the push with `--network none`: `tests/test_card171_batch2.py` (24 new checks, all failing on
    `04ef593`), `test_hardening` updated for the stricter `/health`, whole suite 57 of 57. Worst-case email parse at the
    size cap measured 0.35 s, so item 2's separate time limit was dropped.
  - Decided by Fred the same day: #5 (the FOG app password) left as is, #16 and the rest of #8/#9 dropped (keys only we
    hold since 11-01/02), the real client data in the tests left (private repo, only our account).
  - **Batch 3, live 7:57 PM ET the same evening** (Fred: "Build and deploy now", "Package lock only"): bot `b146a40`, deploy
    `54a9157c`, rollback Redeploy `8738c03c`. The ledger runs `synchronous=FULL` (a host crash can no longer lose a success
    row and file a permit twice); a report cell starting with `=` is written as text (openpyxl already wrote `+ - @` as
    text, so the audit overstated that part); `migrate_emails.py` fills the password through `reporter.fill_password`;
    `.gitignore` covers `emails/` and `*.eml`. 🛑 **`requirements.txt` is now a hashed lock of all 56 packages, made from
    `requirements.in`, installed with `--require-hashes --no-deps`, both base images pinned by digest:** to change a
    package, edit `requirements.in` and regenerate the lock as its header says, or the build fails. Only PyYAML, certifi
    and charset-normalizer moved, each a patch release. 14 new checks fail on `5a95fa1`; suite 58 of 58. Live after: boot
    clean, queue 0 items, `/health` both ways, Monthly data 200. ⚠ No fresh volume backup: Railway refuses an 11th
    ("Plan limit of 10 backups per volume exceeded"); the 7:38 PM one covers it (nothing filed in between). Fred freed
    three slots the same night (the 2026-09-24 one and the two identical "before #227 six digits" of 2026-11-19): 8 of 10.
    Railway deletes one backup at a time, and its delete returns a `{ workflowId }` like the create.
  - **Reading the county check (#1):** the workspace's local `security-audit-jonathan-2026-10-30/county_check_report.mjs`
    (read only) lists every `County check` line since watch mode began, with two cross-checks: new messages per the
    harvest totals must equal the checks, and the oldest log read must reach the start (Railway drops old logs). A
    one-time reminder runs it on 2026-12-07 9 AM ET and reports to Fred; enforce is his call.
  - Left on purpose: running as root (deps-5; Fred took the package lock only); the template's built-in signature (data-18,
    Diego asked); the Gmail OAuth grant minted on the contractor's machine (history-11, unused by the bot); a pressed Auto
    file whose answer times out can come back after 20 h (gap1.3-3, edge function work).
- **2026-11-05: who really acted** (Trello EOnFKqSK). Bot commit `c0088db`, deploy `8a48e37b`, running since 10:41:58 ET; `/data`
  backed up first (volume backup 15:40 UTC). One header, `x-acting-user`, believed only from the `dermapp` key. It went outside
  the bot window: Fred waived it once, for this change only ("Push now"), with the bot idle and no page request since 09:14 ET.
  The window still stands for everything else. Proof on live: opening `derm.unclogme.app/monthly` logged `Acting for: Fred` at
  10:44:52 ET; the control, the `fred` key claiming to act for someone else, got 200 and was not believed (0 lines). `fred` 200,
  health ok, Monthly and bot pages 200. Tested first with no network: the new test fails on the old server and passes on the new
  one, whole suite 45 of 50 with the same 5 failing. ⚠ No draft has been made from the page since, because a Generate writes a
  real row, so the first real draft is the first live "Handled by <name>". Rollback: Railway Redeploy of `3b54894c`, then revert.
- **2026-11-02: `SLACK_WEBHOOK_URL` replaced, and the Slack app "GDO Online Report" holds one hook only.** All the
  app's OAuth tokens were revoked (its bot token, unused anywhere, and both hooks: #apps-notifications `4477a8783f`
  now answers 404 `no_service`, and the #new-app-issues hook `b26527d5b4` is gone with it). A new hook for
  **#apps-notifications** (fingerprint `cf81d9445c`) was set from Fred's Copy click, redeployed 13:30 ET while the
  bot was idle, health ok. The app's only collaborator is Fred. Record: `docs/audits/2026-10-22_railway_breach_rotation.md`
  section 10.
- **One replica, one worker.** A second replica would break the double-filing guard silently.
- **No Railway cron.** Three threads inside `server.py` sleep first, then run:
  - **poll:** once at each start (it does not sleep first: "polls now, then every 60 min" in the log), then hourly, so
    the minute moves with every restart (about :42 since the 2026-11-05 10:42 ET start);
  - **harvest:** hourly;
  - **digest:** 08:00 New York time. It backs up the ledger, then posts yesterday's Slack digest.
  - A restart resets the clocks. A restart after 08:00 sends no digest that day, unless the old process already had.

**Live switches**, read from Railway. Code defaults are in brackets.

| variable | live | meaning |
|---|---|---|
| `SHADOW_MODE` | **false** [true] | live filing; the logs show `mode=live` |
| `MIGRATE_LEGACY_EMAIL` | **true** [false] | moves a permit's portal email from contact@ to fog@ |
| `MIGRATE_ANY_EMAIL` | **true** [false] | moves **whatever** email a permit holds on the county portal to fog@ (Yan's 2026-10-07 rule, `docs/DOMAIN_RULES.md`). `docs/HANDOFF.md` says this was deployed OFF; it is ON |
| `INLINE_EMAIL_EVIDENCE` | **true** [false] | after a submit, waits up to 120 s for the county email and uses it as the evidence image |
| `LATE_EVIDENCE_LIVE` | **true** [false] | a filing whose email was missed posts no image and gets the email later through `rpa-derm-evidence` |
| `COUNTY_EMAIL_AUTH` | **unset = log** [enforce] | log: each county email's "did Google confirm the county sent it" verdict is only logged; enforce: a failing email is never saved, matched or used as proof (since 2026-11-30) |
| `RAILWAY_DEPLOYMENT_DRAINING_SECONDS` | 120 | lets an in-flight filing finish on a deploy |
| `API_BASE_URL` | our `functions/v1` | |

Everything else is at its code default: poll and harvest every 3600 s, digest hour 8, circuit breaker after 3
failures, login guard after 2, files purged after 60 days.

## 3. How one filing works (`reporter.py`)

1. GET the queue: live, up to 25 rows. Our side leases each row it serves for 20 h, per (visit, permit).
2. **Preflight:** permit, ticket number and service date must not be empty or null. Until `7681388` (2026-10-20)
   the check was `str(item.get(k, ''))`, so a JSON null became the text "None" and passed. See section 8.
3. The date must parse, or the item is our `ERROR_VALIDATION`. A date is never typed in that cannot be read.
4. The permit string is split on commas. If no permit is left, the bot refuses with
   `No readable GDO permit in '...'` (`run_reporter`, after the comma split).
5. Per permit:
   - in-batch dedup;
   - a ledger check: a permit already filed is re-asserted to us under its original `run_id`, without touching the
     portal.
6. Portal, per permit:
   - permit number;
   - the facility email: fill, accept or migrate to fog@, or stop on a mismatch;
   - password;
   - "Liquid Waste Transporter" and work group "1133 - UNCLOGME LLC";
   - **date pumped**;
   - preview, certify checkbox, screenshot;
   - **Submit**.
   - The manifest number, the client and the dump date are never typed: the county form does not ask for them, and it
     takes **no attachment**.
7. Crash-safe order on a live success: write the ledger row, cache the result, wait for the county email, POST to us,
   then drop the cache.
8. Failure handling:
   - 3 timeouts or crashes in a row abort the queue and alert Slack;
   - 2 login failures in a row do the same;
   - a deploy drains at the next item.
9. At the end of the run, one Slack alert lists every new `ERROR_*` row. It alerts once per process, so a deploy
   alerts again.

### What each result does on our side

Which rows it holds is decided by `v_derm_portal_queue`.

| status the bot posts | retryable | our queue then |
|---|---|---|
| `SUCCESS` (or any non-null `portal_confirmation`) | no | never serves that (manifest, permit) again |
| `ERROR_VALIDATION`, `ERROR_EMAIL_MISMATCH`, `ERROR_LOGIN_FAILED` | **no** | 20 h cooldown, then **held as `data_error`** for that same permit (exact pair since `2026-10-20_1345`) until the visit or manifest row is next written, or someone runs `fn_requeue_derm_portal` |
| `ERROR_PORTAL_TIMEOUT`, `ERROR_UNHANDLED` | yes | serves it again after 20 h |
| `DRY_RUN_COMPLETE` | | stored as a dry run, gates nothing |

⚠ **The `data_error` hold lifts on ANY write to the visit or manifest row**, even one that changes nothing:
`public.set_updated_at` stamps `updated_at` on every UPDATE and `audit.log_change` drops a no-op one, so a re-serve can
have no audited cause (7849 on 09-03 and 10-06). The time-on-site jobs, an invoice sync and a truck change all do it.
Section 8 is the worked example.

🛑 **A visit with no permit is never served since `2026-10-20_1345`.** The queue skips `gdo_id IS NULL`, the held
view names it `no_permit`, and the health email lists it per visit (section 8).

## 4. The contract with us

- 🛑 **Who the queue skips: clients that file with BSI (since ~16:53 ET 2026-11-03, `2026-11-03_1830`).**
  `public.fn_client_files_with_bsi`: no live GDO and a live property whose city reads "Boca Raton"
  (`public.fn_city_is_boca_raton` since `2026-11-03_2039`: its a-z letters, case-blind, start with "bocaraton", so
  "Boca Raton, FL" counts and "West Boca Raton" or an accented "Ratón" does not), or a test client with a live CCN
  (112-YA). Their line-27 visits are kept out of `v_derm_portal_fields`, the queue, the held view and the
  `gdo_no_permit` / `line27_no_permit_clients` health items. A live GDO always wins. They are meant for BSI Online
  (City of Boca Raton, Trello #169), but nothing files them yet: Yan by hand, the BSI bot later (not built). Fred's
  health email carries one item per client and kind, never for a test client, and only for line-27 WORK (an open job's
  own lines at the job's property, or a visit since 2026-07-21 that is GDO-reporting by its visit, invoice or job line,
  at the visit's property, and was not skipped or cancelled); an address with no work, such as a billing address, raises
  nothing (since `_2255`), and neither does a skipped or cancelled visit (since `2026-11-04_0042`):
  - `bsi_route_unfiled`: a routed client with line-27 work (Yan files it by hand; since `_2039`);
  - `bsi_route_gdo_and_boca`: a client with a GDO and line-27 work at a Boca Raton property, whose Boca visits are
    filed with Miami-Dade (since `_1848`);
  - `bsi_route_other_city`: a routed client with line-27 work at a property elsewhere, or with no property, whose
    visits leave the queue (since `_1848`). Such a client gets this item AND `bsi_route_unfiled`. Client 245's "Beverly Hills" row is its
    billing address, not work, so it would raise only `bsi_route_unfiled`.
  Each key is `<kind>:<client id>:<completed line-27 visits>:<which ones>` (since `2026-11-04_0042`; the last part is
  the first 8 hex of the md5 of their ids sorted as text and joined with commas, `0` when there is none), so any change
  to which completed line-27 visits there are, a swap of one for another included, is a NEW item and the old key shows
  as resolved: a silence covers only the set it was shown. A newly scheduled line-27 visit raises an item (keyed `:0:0`) if the
  client has none of that kind yet; otherwise it changes no key until it is completed. 0 of each today. Check `scripts/checks/bsi_routing.sql` (and `scripts/checks/bsi_routing_mutations.mjs`,
  which proves each of its rows can fail).
- **Authentication:** header `x-rpa-key` against `RPA_BOT_KEYS`.
- **Endpoints:**
  - GET `rpa-derm-queue`;
  - POST `rpa-derm-result`;
  - POST `rpa-derm-evidence` (the late email image, fill-once);
  - GET `rpa-derm-monthly`;
  - POST `rpa-derm-monthly-filed`.
- **What the bot reads from a queue row:** `gdo_number`, `ticket_number` (as the manifest number), `service_date`,
  `visit_id`, `manifest_id`, `dump_ticket_date`, `dry_run`, `client_name`, `client_code`.
  Since `7681388` it also reads `gdo_id`, to echo it. It ignores `documents` (sent empty since `2026-10-18_2100`) and
  the row's `jurisdiction`; `held` and `count` are response-level and unused.
- **The result body:**
  - `visit_id`, `manifest_id`, `run_id` (a new uuid per attempt), `status`, `retryable`, `attempted_at`, `dry_run`;
  - either a screenshot or `screenshot_missing_reason`;
  - `failure_reason`, and `portal_confirmation` only on a real filing.
- **The bot echoes `gdo_id` since `7681388` (2026-10-20)**, when the row's `gdo_number` holds exactly one permit.
  `rpa-derm-result` (validation since 2026-08-31) uses it when it is one of the visit's permits in the queue's fields;
  since v31 (2026-10-20) it also keeps it when it is any permit of the visit's client (it may have left the fields
  between the serve and the POST); since v44 (2026-10-29) a logged button press's permit, then the `gdo_number` sent
  (section 11a); only then does it infer (`fn_resolve_rpa_permit`, "lowest unfiled ACTIVE permit").
  Results before 2026-10-20 were all inferred. ⚠ The first real result carrying `gdo_id` is the first proof.
- **`?mode=`** is `dryrun` (a 25-row historical sample, no lease), `peek` (the live queue, no lease, since v32) or
  absent (live, leased). Anything else is refused with 400 `unknown_mode` since v33 (it used to read as live).
- **A dashboard manual entry posts `manual_entry` and no `visit_id` (accepted since `rpa-derm-result` v40,
  2026-10-26; race fix v42, 2026-10-27).** Section 10.

## 10. Dashboard manual entries ("Add a report by hand", 2026-10-26)

🛑 **Since 2026-10-29 (Fred, plan A) a visit we hold is filed with the DERM Tracker button, not this form** (section
11b): the button records the filing on the visit by itself, this form never does. The bot-side fix below (plan Part B)
is shelved. What follows stays true for any hand entry still made on the bot page: it is refused with a Slack post and
recorded by a person as described here. 🛑 Since bot `6d69769` (2026-11-18, section 2) adding or filing a hand entry needs
a person's key: the shared `RUN_KEY` gets 403.

Fred, 2026-10-26: *"what data means is that someone used [the bot] dashboard to file it manually ... so at the end of
the day it was a manual filing, so we can just accept that new data as a criteria and we can classify it as a manual
filing in our apps"*.

**What happened first.** Yan filed 041-MB visit 8888 (permit 14965, manifest 808783, service date 2025-11-16) from the
dashboard at 12:00 ET. The county accepted it. The bot then POSTed a body carrying `manual_entry: {created_by, why}`
with `visit_id` and `manifest_id` null, and `rpa-derm-result` answered 400 `unknown_field_manual_entry`, every hour.
Two bot facts behind it (bot repo at `7681388`):
- the bot's design says a manual entry never posts (R7 in `docs/REQUIREMENTS_TRACKER_SSO.md`), but the guard lives
  only in `reporter._post_and_cache`; the crash-insurance seed (`reporter.py:963`, `db.cache_failed_result`) and the
  final POST after the email (`reporter.py:1060`) skip it, so every SUCCESS of a manual entry reaches us;
- the body carries nothing that says which visit it is (no permit, manifest or date), and the hourly retry resends the
  SEED, written before the county email arrived, so it has no image either (`INSERT OR IGNORE`, `db.py:428`). The
  bot drops a cached result after 11 failed retries and posts "Result discarded without delivery to Supabase".

**What `rpa-derm-result` does now (`recordManualEntry`, v40; v42 since 2026-10-27 14:25 ET adds the "record error" row):**

| step | rule |
|---|---|
| shape | `manual_entry` keys allowed: `created_by`, `why`, `gdo_number`, `ticket_number`, `service_date`, `dump_date`; anything else is 400. A body with `manual_entry` AND a `visit_id` / `manifest_id` / `gdo_id` is 400 |
| dedupe | first, on the stored run_id `manual-bot-<bot run_id>` alone |
| only a filing | status `SUCCESS`, `dry_run` not true and a `portal_confirmation`, else 200 `recorded:false` and nothing written |
| the visit | `v_derm_portal_fields` rows on that `visit_date` (YYYY-MM-DD or MM/DD/YYYY), permit compared as digits without zeros, ticket without leading zeros; exactly one visit and one permit, and the manifest covers no other visit (a typed dump date can be the OTHER visit's service date: ticket 815951, visits 1353/1360) |
| the image | a JPEG or PNG in `screenshot` is required (`fn_record_manual_gdo_report` needs it in storage first) |
| the record | uploaded to `rpa-evidence/<visit>/manual-bot-<run>.<ext>`, then `fn_record_manual_gdo_report` with the matched `gdo_id`, so the row is exactly a DERM App manual filing: Manual chip and "Filed by" in the DERM Tracker, "Filed manually, DERM portal confirmed (no tracking number)" in the Field Portal |
| record error (v42) | re-read by run_id BEFORE removing anything: a row for this run means a duplicate request recorded first, or this RPC committed and only its answer was lost, so the image is that row's evidence: 200 `deduped`, nothing removed, no Slack. A failed re-read is 500 `result_lookup_failed_retry` and keeps the image. Only a refusal (23505, 22023) with no row removes the image; any other error keeps it for the retry. Until v41 the branch removed the image first, so a duplicate request deleted the recorded row's evidence and posted a false "already filed". Standing check: `node scripts/checks/rpa_derm_result_manual_race.mjs` (7 scenarios; must fail on the pre-fix body `4deebe7`) |
| filed by | `yan` = yannick@ayache.com, `fred` = fred@ayache.com, `diego` = contact@unclogme.com (Fred, 2026-10-26); anyone else `GDO bot dashboard (<name>)` |
| refusal | 🛑 **200 + a Slack post to #apps-notifications, never a 4xx** ("GDO report not recorded", what was sent, "record it in the DERM App ... do not file it again"). A 4xx makes the bot retry for ~11 hours and then tell people to check whether the county has it, which is the wrong question. If the post fails, 500, so the bot keeps retrying and the refusal cannot go silent |

`manual-bot-` keeps the run_id under `manual-%` (is_manual, the dry-run guard's exemption, the
`actor_markers_agree` CHECK) and tells a bot-dashboard filing apart from a DERM App one (`manual-<uuid>`).

**Visit 8888 (the first case) was recorded by hand on 2026-10-26 at 18:00 ET**, exactly as the endpoint would have:
the county confirmation email from the bot's `/evidence-export` (DERM message
`<7471d93e-b51c-4119-9e41-abf9cf3176f3@s0146923.miamidade.gov>`) at `rpa-evidence/8888/manual-bot-882d2b19-aa06-4db8-9d43-136d1451bebb.jpg`,
submission 2027, filed by yannick@ayache.com, attempted 16:00:58 UTC. The bot's hourly retry of the identifier-less
seed now gets 200 `deduped`, which clears it (seen in the bot log at 22:57 UTC). Checked in the DERM Tracker visit
page and the Field Portal report.

**2026-10-27: four more, recorded the same way.** Yan filed the other 2025 visits of 041-MB / GDO-14965 by hand
between 12:11 and 12:25 ET; `rpa-derm-result` refused all four (`manual_entry_missing_permit_manifest_or_date`, Slack
posts in #apps-notifications), as designed until the bot sends the identifiers. Each run was matched to its visit
by the cleaning date on its county email in `/evidence-export` (one completed 041-MB visit on each date):

| bot run | cleaning date | visit | manifest | submission | email received (ET) |
|---|---|---|---|---|---|
| `d079deb3-002b-4394-add1-3ddc2b59987d` | 2025-03-25 | 8889 | 487956 | 2030 | 12:24:48 |
| `ec99167a-5ad5-4d16-960a-2ef065d10eac` | 2025-05-29 | 8890 | 494043 | 2031 | 12:24:04 |
| `ed513327-a556-4d56-9b92-0bbeccec2182` | 2025-07-28 | 8891 | 499208 | 2032 | 12:18:49 |
| `521c5130-72c0-496b-a3f4-a5a0763413df` | 2025-10-16 | 8892 | 805660 | 2033 | 12:11:33 |

Each through `fn_record_manual_gdo_report` with run_id `manual-bot-<run>`, image at
`rpa-evidence/<visit>/manual-bot-<run>.jpg`, filed by yannick@ayache.com, attempted = the email's received time.
Checked in the DERM Tracker (SUCCESS · Manual, evidence 1000x768) and the Field Portal (REPORTED, Filed manually).
The export holds exactly five visit-less entries and all five are recorded. Still unfiled in our records for 041-MB /
GDO-14965: 1291 (2026-01-18), 1529 (2026-03-24), 4740 (2026-05-24), all before the 2026-07-21 launch cutoff.

**Still needed on the bot side (ours since the 2026-10-08 handoff, not done; pushes wait for the September LWT
filing, section 9). Brief, corrected 2026-10-27 after reading every bot doc:
`docs/_archive/handoffs/2026-10-26_gdo_bot_manual_entry_for_jon.md`.**
1. put `gdo_number`, `ticket_number`, `service_date` (ISO) and `dump_date` inside `manual_entry`
   (`build_result_payload`);
2. for a MANUAL entry only, when the final POST fails, replace the cached seed with the final payload (it carries the
   county email). Queue items keep the seed on purpose (PLAN_INLINE_EVIDENCE: the late-evidence drain fills their
   image), but the drain requires a visit_id, so it never attaches a manual entry's email;
3. update R7, DOMAIN_RULES and the "manual entries never post" docs and comments. Until then every manual entry
   lands in the refusal path, with a Slack post, and is recorded by a person as above.

## 5. Evidence

- The county emails the permit's portal address. The email carries no manifest and no confirmation number, so it
  matches a ledger row by (permit as an integer, date pumped).
- **Transport:** IMAP with an app password on the fog@ group member. The code falls back to Gmail OAuth when no app
  password is set, but Railway has no `GMAIL_*` variables, so in production there is no fallback: a failing app
  password aborts the harvest with an alert.
- **The evidence image is redrawn** from the parsed email, not screenshotted.
- With both evidence switches on (section 2): a caught email becomes the image at once; a missed one is attached
  later by the hourly drain.

## 6. Slack and the dashboard

- **Channel:** everything below posts through ONE incoming webhook (`SLACK_WEBHOOK_URL`, Slack app "GDO Online
  Report"), to **#apps-notifications since 2026-10-28** (#new-app-issues before). The format is the bot's own (no
  header in our Slack format); changing it is a bot change.
- 🛑 **Since bot `f7fc2d0` (2026-11-10 13:13 ET, Trello #184, section 11e) every link opens the visit in the DERM app**
  (`DERM_APP_URL`, default `https://derm.unclogme.app`, `/visits/<visit_id>`), never this server; there is no
  "Open bot dashboard" and no "mark it handled" any more (Fred: *"we should be able to handle everything using DERM
  App"*). A pending report leaves the digest only by being filed (or after 30 days). The same pending rule, written in
  SQL, is `derm.fn_gdo_pending()` (`2026-11-24_1430`): the Ops Portal's bell counts it (`ops.portal_waiting`, key
  `gdo_pending`) and its Manifests > Visits tab lists its visits (`derm.portal_waiting_visits('gdo_pending')`). The bot's
  digest keeps its own code, so a change to the bot's pending rule changes that function in the same cycle (it was
  replayed against the digest every day from 10-30 to 11-17, all equal). Group titles and their "What to
  do" line are in the office's words (`server.STATUS_INFO`, `PENDING_GROUPS`). Read the code for the shape: the lines
  below were written before the digest grouped by status (2026-10-28).
- **Daily digest**, 08:00 New York, covering yesterday. (Historical, see above: it lists one line per ledger row, with no grouping and no
  acks.)
  - **filed** = SUCCESS;
  - **failed** = timeout, unhandled or crash;
  - **needs review** = every other live error, VALIDATION included.
  - **"in queue"** is counted with `rpa-derm-queue?mode=peek` (since 2026-10-20), which leases nothing. Before that it
    was a live fetch that leased every waiting visit for 20 h, which would have delayed a visit waiting at 08:00 by
    about 20 h (never observed).
  - **"Last run"** is the newest ledger time, shown with no date.
- **Immediate alerts:** failures at the end of a run, the login guard, the circuit breaker, a discarded cached
  result, an aborted harvest, and county emails that matched no filing.
- **`/dashboard/bot`:**
  - "Needs attention" counts (permit, manifest) pairs with an error in the last 30 days and no ack.
  - "Mark handled" needs a note and covers rows only up to the ack time. **It never quiets the Slack digest.**
  - Hand-typed GDO entries run through the same loop and are never posted to us.

## 7. The monthly LWT report (in brief)

- **Since 2026-11-05 the DERM Tracker has its own page for this, `/monthly`** (Trello EOnFKqSK): the bot stays the engine, and the page reaches it through the edge function `lwt-monthly` with the `dermapp` key. The name on a filing comes from the sign-in; the `x-acting-user` header carries it, believed only from that key. The bot's `/monthly` and `/dashboard/monthly` pages keep working as the fallback until Fred says otherwise. The rules of the old page are ported in `scripts/lwt-monthly/monthly-rules.ts`: **a change to `static/monthly.js` means re-reading it, updating that file and its `EXPECTED_SHA`, and running the golden run in the no-network container.** App side: DERM Tracker `CLAUDE.md` rule 18.
- **Pipeline:** our feed, then the invoice (PDF text or OCR), then reconcile, then a signed preview, then the .xlsx
  written onto `templates/DADE_Monthly_Fill_Form.xlsx`, then "Record as filed".
- 🛑 **Since 2026-11-19 13:26 ET a photo of the invoice is read by CLAUDE first, tesseract only as the fallback** (Trello
  #235 mCNzIHp6, bot `e2fba43` + docs `7e96593`; Fred: *"maybe it's using an old OCR, the readings are not really accurate
  unless the image is extremely clear"*). Measured before, tesseract 5.5.0 on the three real papers: 5 invented numbers
  (they carry no decal, so they sat with no truck), 834612's C0976 lost, 0 of 3 totals confirmed. Claude
  (`claude-opus-5-5`, `invoice_vision.py`) only transcribes; `parse_text` judges its lines as before. 9 of 9 reads of the
  papers perfect, 20 damaged copies with 0 invented numbers; a row it is not sure of is a chip, a partly legible ticket a
  warning. The reply gains `reader` (`claude` / `tesseract`); `source` stays `ocr`. Switches on Railway:
  `ANTHROPIC_API_KEY` (set 2026-11-19; the same key is in the workspace root `.env`), `INVOICE_READER=tesseract` turns
  Claude off. Any Claude failure falls back to tesseract. About 6 to 12 s and a few cents a read. Full record and
  rollback: the bot's `docs/TASK_INVOICE_READER_235.md`. `/data` backed up first ("before #235 Claude invoice reader").
- 🛑 **Since 2026-11-20 12:41 ET a Record pressed again never records the month twice** (bot `a2ca5a4`; Fred, after the
  Monthly smoke test: *"Let's fix it, now."*; deployed outside the Mon-Thu window on that word, bot idle, `/data` backed
  up first, "before monthly record retry fix"). The upstream key (`run_id`, the only dedup in `rpa-derm-monthly-filed`)
  was `manual-<today's UTC date>-<invoice>`: a Record whose answer was lost, pressed again after 7 PM ET (EST), made a new
  key and a second filing of the same tickets, and the bot's page advised "try again tomorrow". Now the key is
  `manual-<last offload declared>-<invoice>`; a replay of the same filing (real, same invoice, same dates, same count)
  marks the history filed (`said.earlier`); a lost answer or a gateway 5xx answers 502 `no_answer: true` ("may or may not
  have been recorded ... Press Record again"), and `lwt-monthly` (Supabase `dc2b8a8e`, live 12:37 ET) passes the flag on.
  Measured that day: 9 filings, no ticket in two real filings, and no existing key the new form can collide with. Record
  in the bot's `docs/DOMAIN_RULES.md` "Recording a filing"; tests `test_monthly_record_retry.py`, 55/55 suites offline,
  16/16 mutants; independent review applied. The pages' half (the portal and the old DERM page: show `no_answer` as "Not
  confirmed", the new meaning of `already`, and the raw error texts) went to the session named Supabase the same day; the
  port's golden pin (`scripts/lwt-monthly/golden/run-golden.mjs` `EXPECTED_SHA`) is stale on purpose until
  `recordOutcome` learns `no_answer`. Rollback: Railway Redeploy of the `2349fd0` deployment, then revert `a2ca5a4`.
- **The month is the county's invoice package**, not the calendar.
- **How the office runs it around the page (Fred, 2026-11-30, answering the Monthly Report video plan, Trello #188):**
  - the county EMAILS its invoice to contact@unclogme.com (*"The county send it to us via email at contact@unclogme.com"*);
    the PDF is downloaded from that email and dropped on the page;
  - the county answers the report with a payment link, and *"Yannick or Diego goes ahead and pay with the company card"*.
    Nothing in our systems records that payment;
  - the 20th is the deadline: *"we should do it like 3 days prior or the same date as the latest"*;
  - a PUMPING visit in Miami-Dade emptied in another county goes on the report: *"even if it's at pompano if it's from
    Miami dade and it was a pumping visit we should put it"* (the dump-month rule below).
- **Gallons:**
  - Dade loads use the decal constant: C1184 = 3,800, C0976 = 2,000.
  - Dade pickups dumped elsewhere use the clients' trap sizes, and the ticket is held whole if one size is missing.
- **Fee** = gallons x $0.00419, truncated per page.
- **Open items:**
  - SSO C1 to C5, our side, is not built;
  - brief D (discard a draft) is not started;
  - the September report: planned filing 2026-10-20 (`public.lwt_filings` had no September row on 10-20 at 13:50 ET). Its row is 77, recorded 2026-11-03 (section 2).
  - `87b24a2` ("Monthly C") was live from 2026-10-18 21:27 ET despite its "push held until 2026-10-20" note, so the
    10-19 close ran on it, not on `7fb15e0` as the bot's HANDOFF.md says (who pushed it is not known), until
    `7681388` replaced it at 2026-10-20 12:54 ET.

## 8. Reading a "No readable GDO permit in ''" warning

The full history of the 10-19 / 10-20 work (inspection, fixes, full check, post-check, open items):
[`docs/_archive/audits/2026-10-20_gdo_bot_full_check_and_no_permit_hold.md`](../_archive/audits/2026-10-20_gdo_bot_full_check_and_no_permit_hold.md).

**What it means:** our queue sent a row whose `gdo_number` was **null**, which happens when the client has no ACTIVE
`GDO-<digits>` permit. Before `7681388` preflight let the null through, the split left no permit, and the guard
printed the empty quotes. **Since 2026-10-20 the same case reads "No GDO permit on this visit"**, and since
`2026-10-20_1345` our queue no longer serves such a row at all, so the warning should not appear again: the visit is
held as `no_permit` and Fred's health email names it instead, the day it appears (then at 3 days, then weekly). Either way:
- the bot refuses before opening the portal;
- nothing is filed;
- it posts `ERROR_VALIDATION`, not retryable.

The refusal is right; only the sentence is misleading.

**Worked example: the Oct 18 digest** (sent 2026-10-19 08:00 ET: "0 filed, 2 needs review").

| | visit | manifest (ticket) | permit on file |
|---|---|---|---|
| 315-CAP Capas Burger Aventura | 7849, 2026-08-28 | 1773 (834433) | none |
| 249-LOU Skinny Louie Wynwood | 7859, 2026-09-16 | 1958 (836200) | none |

- **Why they came back that day.** Both rows had been held as `data_error` since earlier refusals: 7849 was refused
  09-01, 09-02, 09-03 and 10-06; 7859 on 09-18, 09-19 and 10-12.
  - At **13:15:48 ET** the one-time time-on-site fix (`app_source = 'time-on-site-fix-2026'`) set
    `time_on_site_source` on both visits. That moved their `updated_at` and lifted the hold.
  - The bot's run at 13:36 ET served both and refused both. Each POST was answered HTTP 201, and the immediate Slack
    alert went out at 13:36.
  - The next morning's digest counted them.
- **History** (Slack `#new-app-issues` and `#gdo-permit`):
  - 2026-09-03: Jonathan flagged Capas plus two Skinny Louie locations. Fred: "They currently don't have GDO's", then
    "Skinnie louie both locations are done, Capa is under revision".
  - The same day, the GDO Slack bot scanned 3 permit PDFs at 21000 W Dixie Hwy and found **no permit for Capas**.
  - 2026-08-17: Yan asked the GDO Slack bot about 322 NW 24th St and it returned **GDO-14738** (FLIP A BURGER LLC DBA
    SKINNY LOUIE, active through 2026-12-31, every 90 days) with the county's PDF. The bot gets permits from the
    Miami-Dade DERM documents search and parses the county's own PDF.
  - 2026-09-18: Fred found it again. Fred: "it needs Diego or Yan approval first". Nobody approved or rejected it in
    Slack, and it was never entered (0 rows in `gdos`, no stored PDF).
  - Capas lead nobody followed: SIR FOOD LLC held **GDO-14098** (expired 2024-12-31) at 21000 W Dixie Hwy, Capas
    Aventura's address, and SIR FOOD paid a Capas invoice. ⚠ Viktor's GDO Compliance Sentinel names GDO-09083 for
    315-CAP ("pending Fred's insert"); that permit belongs to PLAYCHEF K LLC / Delicious Bites and was ruled out on
    09-03. Never enter it for Capas.
- **Reach (2026-10-20):** 3 completed visits after the launch cutoff have no permit: 7849, 7859 and 7860 (refused
  10-20 11:29 ET). 249-LOU is the only client with an open Line Item 27 job (job 1856, Jobber #99901073) and no ACTIVE
  permit, so its 6 scheduled visits (7861 on 11-17, 7862, 7863, 7864, 7982, 8704 on 2027-04-16) would each join them.
  Capas's line 27 is on its invoice #3067 only, not its job, so its future visits are not GDO-reporting.
  Line 27 has been billed $35 on #3067 (paid), #3186 (past due) and #3391 (paid) for reports never filed.
- **Fixed by `2026-10-20_1345` (Fred: "design the plan and execute it"; Jonathan's 2026-09-03 ask):** the queue never
  serves a no-permit row, the held view names it `no_permit`, and `log_rpa_derm_health` emails one `gdo_no_permit` item
  per visit plus one item per client whose open job bills line 27 with no permit (249-LOU today). Gate 3 is exact-pair,
  so **entering the permit releases the held visits on the first bot pass after any 20h cooldown or lease, with no
  requeue**, even when late: 7859's DERM deadline (the 15th of the next month) passed on 10-15, 7860's is 11-15. It
  releases every visit after the launch cutoff not yet filed for that permit (gate 1 is per permit), including any
  filed under the client's other permit. Before this, adding a permit did not release anything: the two Skinny
  Louie visits flagged on 09-03 (308-LOU 7852, 247-LOU 7872) filed on 09-04 09:36 only because an unrelated manifest
  write moved the anchor.
- **Follow-up `2026-10-20_1405`** (from an independent post-check): the retry loop counts a NULL-permit failure on a
  visit that has a permit again; `gdo_filed_permit_changed` names a visit filed under a permit that has since left
  the client's ACTIVE permits while it has another (the queue files that one too); `rpa-derm-queue` v34 refuses any
  query key but one `mode`; `rpa-derm-result` v32 logs an ownership-check error as such.
- **Still people's calls:** approve GDO-14738 (Diego or Yan; Fred enters it in the Client App with the county PDF,
  client 499, property 973); Capas (is GDO-14098 / SIR FOOD LLC its permit, or none?); the $105 billed for unfiled
  reports; correcting Viktor's sentinel.

## 9. Risks the inspection found in the bot

Each was checked against the code. **1 to 4 are FIXED in `7681388` (2026-10-20, Fred: "go ahead with 4")**, with
`tests/test_queue_nulls_and_digest.py` (11 mutants, all red on revert) and our `rpa-derm-queue` v32 (`?mode=peek`,
`da11756`). The manual digest (`send_digest_now`) had the same lease and is fixed too. 7 is fixed except the HANDOFF
line. 5 and 6 are open. ⚠ Not yet seen on real traffic: peek against a non-empty queue (the first 08:00 digest
after 10-20) and the first result carrying `gdo_id`.

1. **No `gdo_id` on results** (section 4): a mis-attributed SUCCESS on a multi-permit manifest.
2. **Preflight passes null:**
   - a null permit gives the misleading sentence;
   - a null `ticket_number` would be filed live with manifest `''`, sharing one ledger key across visits.
   - Fix: `str(item.get(k) or '')`, the form `validate_manual_entry` already uses.
3. **The digest's live fetch takes work away for 20 h** (section 6).
4. **Daylight saving:** the digest sleeps by wall clock. On 2026-11-01 it wakes at 07:00 EST, sends, then sends again
   at 08:00 (two digests for Oct 31). In March it fires at 09:00.
5. **A timeout after the final Submit** is recorded as a retryable timeout with no SUCCESS row, so that report could be
   filed again 20 h later.
6. **Login and email-mismatch failures are not retryable**, so a fixed password still needs a requeue on our side.
   8095 / 246-LOUI is the live case.
7. **Docs that the code contradicts:**
   - "one permit per ticket per pass" and "gdo_id accepted and ignored" (README, API_CONTRACT);
   - "re-queues every 20 h forever" (`reporter.py:574`, RUNBOOK);
   - the digest at "12:00 UTC" (RUNBOOK; that holds in summer only);
   - `MIGRATE_ANY_EMAIL` "deployed OFF" (HANDOFF; it is ON). Still open. `7681388` was pushed at 12:49 ET on 10-20
     (Fred: "go ahead with 4") before the LWT push hold came to light; further bot-repo pushes (each one is a deploy
     and a restart of Diego's `/monthly` page) wait until the September LWT report is filed.
   - Before `7681388` no test fed a null permit or checked the DST sleep (`tests/test_digest_scheduler.py` exists since
     2026-09-03).

## 11. The DERM Tracker's "File it with the bot" button (2026-10-27, OFF until Jonathan's endpoint)

⚠ On screen the button reads **"Auto file"** since 2026-10-30 (Fred); the feature keeps this name in the docs.

Huddle 2026-10-26: Yan wants the dashboard's "process a permit by hand" as a button on the DERM Tracker visit page;
Jonathan builds the bot endpoint and sends its request format, we build the button (Trello xBCSvP6f). Fred,
2026-10-27: *"this button should be disabled until we have Jon's notification about it ... but we can have our side
ready"*, and *"we do not need to touch the bot files, work on our apps"*.

- **Our side:** edge fn `gdo-bot-file-visit` (verify_jwt; staff + Edit in DERM Tracker). `status` returns, per permit
  of the visit, `can_send` and the reason; `send` POSTs one permit to the bot. The rule is `permitState()`: the bot
  connection set, `derm.visit_gdo_our_record.can_record_manual`, a permit, a dump ticket, a cleaning date, and not in
  the bot's hands (a lease on that permit newer than its last attempt, within 20 h).
- **OFF switch:** the secrets `GDO_BOT_FILE_URL` and `GDO_BOT_FILE_KEY`. Without them `status` says `enabled:false`
  and `send` answers 503 and writes nothing. Turning it on = set both secrets (the bot's `POST /gdo/process-one`
  address and the DERM app's own `RUN_KEYS` entry, handed over by a person's Copy click, never in chat), a dry run,
  one real visit.
- **A real send leases `(visit_id, gdo_id)`** for 20 h (as `rpa-derm-queue` does), so the hourly queue cannot also
  hand that permit over. A dry run does not lease. No answer from the bot still leases (it may be filing).
- It records no filing itself: the result reaches us only through `rpa-derm-result`.
- Spec: `Building Apps/DERM Tracker/docs/specs/2026-10-27-file-with-the-bot-button.md`. Check:
  `node scripts/checks/gdo_bot_file_visit.mjs` (27 cases; a copy with the send guard removed must fail).

### 11a. Jonathan's contract and our side of it (2026-10-29)

Jonathan sent `API_CONTRACT_process_one.md` v1 on 2026-10-28 (Slack thread C0BD3VDPB9S/p1793048243300509): `POST
/gdo/process-one` under a `RUN_KEYS` entry of the DERM app's own; 202 `{accepted, run_id, ...}` when a run starts, 200
`{accepted:false, run_id, reason}` when that visit is already being filed, 400/401/404/409 with `{detail}`; the outcome
arrives through `rpa-derm-result` like every other. Fred's picks, 2026-10-29: **the button sends the full row** (not a
per-visit queue lookup) and **an older visit pressed with the button is a real filing** ("Yes, only for button
presses"). Built and live the same day (migration `2026-10-29_1245`, `rpa-derm-queue` v43, `rpa-derm-result` v44,
`gdo-bot-file-visit` v3):

- **The request** is `toQueueItem(row, dry_run)` from `supabase/functions/_shared/rpa-queue-item.ts`, the ONE item shape,
  which `rpa-derm-queue` now uses too (its output measured byte-identical before and after), built from the same
  `public.v_derm_portal_fields` row (visit, permit and manifest the page showed), plus `requested_by` (the presser's
  email). It always carries `gdo_id` and `gdo_number`: the button is per permit (21 visits carry several).
- **The press log `public.gdo_bot_file_requests`** (service_role only, audited): one row per run the bot STARTED (its
  202 `run_id`), with visit, permit, `dry_run` and who pressed. A 200 "already filing" is not logged. A 202 with no
  usable `run_id`, or a failed insert, is said in the button's answer ("tell Fred before pressing again").
- **`rpa-derm-result` reads it** (key visit + run): a logged LIVE press is recorded as real whatever the visit date,
  filed by the BOT (`filed_by_email` null; who pressed is `gdo_bot_file_requests.requested_by`; corrected 2026-10-30, `rpa-derm-result` v47), and its `gdo_id` stands in when the bot sends none; a logged DRY press answers 200
  `{recorded:false, ignored:'dry_run_press'}` and writes nothing; a failed lookup is a 500 (the bot retries) rather than
  a guess. `trg_rpa_submission_dry_run_guard` gained the matching branch (a live row on an older visit is admitted only
  with a logged live press). The hourly queue keeps the 2026-07-21 cutoff.
- **`gdo_number` names the permit when `gdo_id` is missing** (Jonathan's rerun ledger keeps the number, not the id):
  `permitKey` (no `GDO-`, no leading zeros, any case), first among the visit's queue permits, then the client's permits
  in any status, exactly one match; otherwise inference as before. `gdo_id` still wins when it is valid.
- **Unchanged and worth knowing:** a new `run_id` for a visit is never refused (one row per attempt, unique on visit,
  permit and run); the same `run_id` again is 200 `deduped`. The dedupe looks up visit + run only, which is safe while
  the bot mints one run per permit (it does: 0 runs ever carried two permits of one visit). A dry-run result must
  never be posted: `dry_run` is derived, so it would land as a live attempt and hold the permit 20 h.
- Check: `node scripts/checks/rpa_derm_result_button_press.mjs` (12 cases; the body before the change must fail the 7
  the change exists for).

### 11b. Switched ON (2026-10-29 17:03 ET)

Fred: *"Yes: settings + dry run now"*, after Jonathan shipped `POST /gdo/process-one` (bot `8299174`, contract v2 in the
bot's `docs/API_CONTRACT.md` section 13) and added a `dermapp` entry to the bot's `RUN_KEYS`. 🛑 Since bot `6d69769`
(2026-11-18, section 2) `/gdo/process-one` takes ONLY that `dermapp` key: a person's key gets 403.
- **Secrets:** `GDO_BOT_FILE_URL` = `https://unclogmerpabot-production.up.railway.app/gdo/process-one`;
  `GDO_BOT_FILE_KEY` = the `dermapp` entry of Railway `RUN_KEYS`, copied by script from `railway variables` to the
  Management API (never printed; fingerprint check by digest). Off switch: delete either secret (`status` goes back to
  `enabled:false`, `send` to 503, the app back to the "Soon" button).
- **Before:** the key was checked with a body missing `visit_id` (400 "visit_id is required -- nothing was started")
  and an unknown `/gdo/status` (404), so nothing ran.
- **Dry run:** visit 8096 (246-LOUI), GDO-12656, ticket 839776, with `toQueueItem` from the shared module (a
  byte-identical copy) under the `dermapp` key: 202 run `70922b94`, the bot logged in (password slot 2), reached the
  county Preview, skipped the submit, posted nothing upstream; `GET /gdo/status` read `DRY_RUN_COMPLETE` 13 s later.
  The bot logs one harmless warning: it ignores `white_manifest_number`, which our item carries for back-compat.
- Not exercised yet: our function's `send` path itself (it needs a signed-in staff session; the app has no dry-run
  control by design). Its first live use is the first real press, with Yan.

### 11c. An EXPIRED permit is filed when it is the one we have; a visit can be skipped by hand (2026-10-30)

Case: 315-CAP Capas Burger Aventura (visits 7849 on 8/28 and 7992 on 10/28) sat in the digest as "No GDO permit on the
visit". Diego then entered GDO-14098 in the Client App, but the PDF is the 2024 permit, so it was stored EXPIRED, the
queue (ACTIVE only) still had no permit, and Auto file said "No GDO permit on file for this visit." Fred: *"even if it's
expired or not that's the one we have so we file it with that expired one ... the bot will deliver the response (error
or success)"*. Migration `2026-10-30_1135_derm_portal_fields_expired_permit.sql`, applied 11:40 ET.
- **The rule (`public.v_derm_portal_fields`, so every filing path):** every ACTIVE and every EXPIRED permit of the
  client; never INACTIVE (a permit naming another business, or replaced). Since `2026-10-30_1148` (Fred: *"include all
  the GDO's associated in the options even if they're expired"*, then "Bot files every permit shown"); from 11:40 to
  11:48 ET an EXPIRED permit counted only when the client had no ACTIVE one. Section 8 still holds for a client with no
  permit at all.
- **Several permits:** no picker. The visit page shows one GDO report block per permit, each with its own Record a
  manual filing and Auto file, and the hourly bot files one report per (manifest, permit). ⚠ A permit renewed under a
  new number while the old row stays EXPIRED is filed under both numbers.
- **Skip list:** `public.app_config` key `gdo_queue_skip_visit_ids` (comma-separated visit ids, audited). A listed visit
  is not served to the hourly bot and reads `held_by = 'skipped_by_hand'` in `v_derm_portal_queue_held` (and in the
  queue reply's held summary). The Auto file button does not read the queue, so it still works on a skipped visit.
  End a skip with `update public.app_config set value = '' where key = 'gdo_queue_skip_visit_ids';` (no DDL).
  ⚠ The queue serves one visit per (manifest, permit), so skipping one can let a sibling on the same manifest be served.
- **Set on apply: `7849`**, for Jonathan's video (he presses Auto file on it himself). 7992 went to the hourly queue at
  once. 🛑 **Clear the skip once 7849 has a result**, or a retryable failure would never be retried by the hourly run.
- 🛑 **The Field Portal shows a filing on an EXPIRED permit since `2026-11-03_1600`** (Trello ObKqzi47; Fred, 2026-11-03:
  "Show it when filed").
  - `customer.gdo_reports` lists every ACTIVE permit, plus an EXPIRED permit only when a report was filed on it for
    that visit. An expired permit with nothing filed stays hidden.
  - Until then the view joined ACTIVE permits only, so 7849 and 7992 showed in the DERM Tracker but not on the client's
    visit page.
  - Standing check: `scripts/checks/fp_gdo_reports_complete.sql` (on the old view it names 7849 and 7992).
  - `customer.permits` and `customer.clients` still list ACTIVE permits only. That is the portal's "Permits &
    Frequency", and showing an expired permit there is a separate question.
- **Outcome (2026-10-30):** 7849 pressed by Jonathan 13:23 ET (run 3ef19a1c), recorded SUCCESS at 15:12 ET once `rpa-derm-result` v47 accepted it; 7992 filed by the hourly run at 11:58 ET (SUCCESS). Skip cleared 15:13 ET (both read already_filed). Both were filed with the EXPIRED permit and the county accepted them.

### 11d. A press result refused by our side (2026-10-30), and Jon's "when a filing is stuck" guide

**Incident.** The first real Auto file press (315-CAP visit 7849, Jonathan, 13:23 ET, run `3ef19a1c`) was filed at the
county (Jonathan: "the county accepted GDO-14098 at 17:23 UTC"), but `rpa-derm-result` answered 500 six times (17:23
and 17:26 UTC): `result insert failed: new row for relation "derm_portal_submissions" violates check constraint
"derm_portal_submissions_actor_markers_agree"`. v44 (2026-10-29) wrote the presser into `filed_by_email` on a bot run,
and that CHECK (Fred, 2026-08-19: the bot and a person filing by hand are mutually exclusive) allows a person's email
only on a `manual-` run. Fixed in v47 (15:12 ET): a press result is the bot's filing, `filed_by_email` null; who pressed
is `gdo_bot_file_requests.requested_by`. The bot keeps an unsent result and resends it on each run (about 10 tries).
`scripts/checks/rpa_derm_result_button_press.mjs` now also applies the table's actor rule to every row the function
writes; with v44 as the control both press cases fail, which is how this would have been caught.

**Jon's guide (image in the Slack GDO digest thread, 2026-10-30), in short.** Every hour the bot files what the Tracker
hands it. When it cannot, the row goes to Pending on its dashboard, grouped by reason, and the 08:00 digest tags Diego.
A person fixes the cause, then **Mark handled** with one sentence (optionally **Run it again now**). By reason:
- **Portal rejected the login:** the bot tries the standard password, then the second one. If still stuck, a person
  resets that permit's password on the county portal (Forgot Password, the permit number, the link goes to fog@) to
  the standard one; only if the county refuses, Jon or Fred adds it in Railway as a new slot (up to 3). Then Mark
  handled with Run it again now.
- **Contact email mismatch:** the bot sets the permit's email to fog@unclogme.com at login; it needs the right password
  first, so fix the password; then Mark handled with Run it again now.
- **Data wasn't accepted** (no GDO permit, a dump date before the service date, a manifest already used): fix it in
  the Tracker, Mark handled with Run it again OFF (a rerun replays the old data); the hourly run or **Auto file** then
  files the corrected visit.
- **Portal didn't respond:** retried next hour by itself; the same row every day means a person checks the portal.
- **Bot's own mailbox / credentials:** it alerts once; Jon or Fred makes a new app password for fog@ and pastes it in
  Railway. Filings already done are unaffected.
A row leaves Pending when filed, when someone marks it handled (with a note), or after 30 days; a rerun is a new
attempt with its own id and its own result in the Tracker.

### 11e. Plain words, live Auto file steps, DERM app links, a post when a press files (2026-11-10, Trello #184)

Fred, after Diego asked again for the video: *"Have a better error response ... Show a progression of the `auto file`
process ... Change the links ... from the Railway host to the DERM App ... a callback/message ... including the image
we receive from the City."* Picks and plan: `Building Apps/DERM Tracker/docs/specs/2026-11-10-gdo-autofile-clear-errors-progress-links-callback.md`.
"Mark handled" is not used any more (Fred: *"that process is not needed"*).

- **Bot `f7fc2d0`** (deploy after `8a48e37b`, running since 13:13 ET; Fred waived the 19:00 window: "Push now"; bot
  idle, `/data` volume backup `4ceeee29` 18:07 UTC first; startup clean, first poll 0 items, health ok):
  - `plain_words.explain` writes every failure as `<what happened>. What to do: <fix>. Details: <technical>`, on the
    ledger (`db.log_execution`) and on the result posted to us (`build_result_payload`), at most 1,000 characters.
    🛑 `gdo-bot-file-visit` splits on ` What to do: ` and ` Details: `: change both together.
  - `on_demand_runs.steps` (JSON `{key, at, note}`), recorded at email, signin (note "2nd password"), filling,
    submitting, submitted, email_wait, saving; `GET /gdo/status/{run_id}` returns `steps`. Hourly runs record none.
  - Slack links to the DERM app (section 6). Bot doc: its `docs/TASK_CLEAR_ERRORS_STEPS_LINKS.md`.
  - Tested in the test image with `--network none`: 51/51 suites; the old code 50/50 and the new suite fails on it.
  - Rollback: Railway Redeploy of `8a48e37b`, then revert `f7fc2d0`.
- **`gdo-bot-file-visit` v16:** `status` adds `run` (the press in flight) and `last_error` (title + what to do);
  `progress {visit_id, run_id}` relays the bot's steps; a press is finished only when OUR row for the run exists.
  Check `scripts/checks/gdo_bot_file_visit.mjs` (41, a copy trusting the bot's "done" must fail).
- **`rpa-derm-result` v58:** the post when a logged live press files, presser tagged, the county's image
  (`docs/reference/slack-notifications.md`, catalogue). Check `scripts/checks/rpa_derm_result_button_press.mjs`.
- **DERM Tracker** (`derm.unclogme.app`): the live step list, the amber error box, Auto file blue. The portal copy
  (`ops.unclogme.app/derm`) is live since portal `f138e5a` (11-10, same block, same server calls); checked on 6580
  and 6581 without a press.
- 🛑 Attempts recorded before 13:13 ET 11-10 keep the old technical text (no "What to do").
- **Tested 2026-11-11 03:31 ET, a DRY press on 6580** (GDO-13447, run `24cf86ca`, through `gdo-bot-file-visit` `send`
  with `dry_run: true`): the bot recorded `email`, `signin` (note "2nd password", +3 s), `filling` (+3 s), then
  DRY_RUN_COMPLETE, nothing sent to us; no lease, no submission, one `dry_run=true` press row. `progress` answers 404 for
  a dry press on purpose (it follows live presses only), so the steps were read from the bot's `GET /gdo/status`.
  Not tested yet: a LIVE press (submit, the county email, "Saved here", the page's list, the Slack post): Fred, 11-11,
  "Leave both to Diego" (6580, 6581).
