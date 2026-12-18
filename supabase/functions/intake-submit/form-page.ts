// ============================================================================
// form-page.ts — the collector form, step 4.2 of the build plan
// ============================================================================
// Served as HTML from GET on intake-submit itself. That choice is the whole reason
// the Client App's "Create link" already emits
// `<supabase url>/functions/v1/intake-submit?t=<token>`: no new origin, no DNS, no
// entry in audit.log_change's Origin CASE, and no second deploy target. The page
// talks to the same URL it was served from, so it cannot point at the wrong project.
// (Since 2026-09-25 the GET 302s to planner.unclogme.app/intake.html, which is this
// page built by scripts/intake-collector/build.mjs; the served copy here is unused.)
//
// NO BUILD STEP, NO FRAMEWORK, NO CDN. One string. A driver opens this in a parking
// lot on a phone that may be on one bar; every byte here is the whole download.
//
// 🛑 MOBILE FIRST, THEN PC (Fred, 2026-09-25). The base styles are the phone layout
//    (360-390px, one hand, outdoors): 44px+ touch targets, 16px+ inputs (iOS zooms
//    below that), a slim fixed bar. Wider touch screens only add space in @media
//    blocks. A mouse or trackpad at 600px and up (never iOS) gets the smaller PC
//    scale in the LAST @media block (Fred: on a laptop it looked big, chunky, bold).
//    Check every change at 360 and 390 touch, 768 touch, 768 mouse and 1280 mouse.
//
// 🛑 IT SHIPS NO KEY. The endpoint is verify_jwt=false and answers with no apikey
//    header, so the page needs no credential and must never be given one. If someone
//    later adds an anon key to this file, the token stops being the only gate.
//
// DRAFT SAFETY. Answers are written to localStorage under the token on every change.
// Fred's decision 6 put this on unauthenticated phones outdoors; a dropped connection
// or a backgrounded tab must not cost a survey that took 20 minutes.
//
// ⚠ ANSWER SHAPE. Values are sent BARE ({ "access_entry.gate": "yes" }). index.ts
//   wraps anything that is not already { value } before it is stored, so the shape
//   public.fn_intake_answered reads is produced in exactly one place, server-side.
//
// ⚠ PHOTOS. What is SENT holds ONLY paths the SERVER handed back from `upload`, so a
//   photo that failed halfway can never reach the record. The local blob preview is
//   display data and is stripped before submit.
// 🛑 PHOTOS WAIT ON THE PHONE UNTIL SUBMIT (Trello #220, Fred 2026-11-17: "The store photo
//   locally first on the device ... and if they try to submit the form it shows an error
//   like with the internet issue and the form stays with the data"). A picked photo is
//   kept in IndexedDB (key TOKEN|lid) and its draft entry is {lid, t, note}. Submit sends
//   each one (upload, PUT, attach), saving every step on the entry ({up:{path,url,at,put}}),
//   so a retry resumes: a slot already handed out is reused while its signed URL lives (the
//   server gives at most 60 per form). Only then are the answers sent. Any failure keeps
//   every answer and photo on the phone. A phone that cannot keep a photo (no IndexedDB,
//   private mode, full) sends it at once, as before (NOLOCAL).
//
// ⚠ RE-RENDER. render() rebuilds the question list on every answer (visibility can
//   change). It puts focus and the caret back on the control that had them, and a
//   typed field re-renders one tick AFTER blur, so tapping from one field to the next
//   keeps the keyboard on the new field.
//
// ⚠ TEST HOOKS (scratchpad collector-test.mjs, see docs/reference/client-intake-system.md
//   rule 17): #ttl #sub #main #foot #who #send #cnt; one .q per question with its
//   <label> as a direct child; Yes / No buttons; per photos question two input[type=file] (the camera one
//   has capture=environment, so pick the other with :not([capture])), a textarea.pcm per photo and a .note
//   "N photo(s) attached"; "Use my location" and a .pin "Pinned at <lat>, <lng>" (with a map, since 2026-10-21: the .pin
//   is ABOVE the address box, red .pin.ask until a pin is placed, and the button sits in .aslot beside the box; below
//   480px only its pin icon shows, the words stay as its accessible name);
//   version 3 (photo_note_required): the (i) is a .ib button beside the label and its hint the .qi under it; each photo has
//   a Remove (.prm) that asks first in the card (.rmq, Keep / Remove); after Submit an empty explanation box is
//   .pcm.bad and #fmsg holds the .nt panel with "Show me".
//   errors are .err. The two build.mjs anchors (the charset line and the EP line)
//   must stay byte for byte.
// ============================================================================

export const FORM_HTML = String.raw`<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="color-scheme" content="only light">
<meta name="theme-color" content="#ffffff">
<title>Site survey</title>
<style>
:root{color-scheme:only light;--bg:#f4f4f5;--card:#fff;--ink:#18181b;--ink2:#3f3f46;--mut:#52525b;--line:#e4e4e7;--line2:#8e8e96;--or:#f14714;--or2:#c93a0f;--ort:#fff4ef;--ok:#15803d;--okt:#f0fdf4;--bad:#b91c1c;--badt:#fef2f2}
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
html{-webkit-text-size-adjust:100%;text-size-adjust:100%}
body{margin:0;overflow-wrap:anywhere;background:var(--bg);color:var(--ink);font:16px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;}
button{font:inherit;color:inherit;cursor:pointer;touch-action:manipulation}
button:focus-visible,input:focus-visible,textarea:focus-visible{outline:3px solid var(--ink);outline-offset:2px}
button:active{filter:brightness(.96)}
svg{display:block;flex:none}
.wrap{width:100%;max-width:680px;margin:0 auto;padding-left:max(16px,env(safe-area-inset-left));padding-right:max(16px,env(safe-area-inset-right))}
.hide{display:none!important}
#main [data-f],#who{scroll-margin-bottom:calc(var(--fh,80px) + 16px)}
header{background:#fff;border-top:4px solid var(--or);border-bottom:1px solid var(--line);padding-top:calc(14px + env(safe-area-inset-top));padding-bottom:18px}
.brand{display:flex;align-items:center;gap:8px;font-size:12px;font-weight:800;letter-spacing:.09em;text-transform:uppercase;color:var(--or2)}
.brand i{width:8px;height:8px;border-radius:50%;background:var(--or)}
header h1{margin:8px 0 0;font-size:22px;line-height:1.25;font-weight:800;color:var(--ink);overflow-wrap:anywhere}
header p{margin:4px 0 0;font-size:15px;color:var(--mut);overflow-wrap:anywhere}
.intro{margin:18px 2px 0;font-size:15px;color:var(--ink2)}
.card,.q{background:var(--card);border:1px solid var(--line);border-radius:16px;padding:16px;margin-top:10px}
.card.part{border-left:4px solid #f14714;padding:12px 14px;font-size:15px;line-height:1.45}
.part b{display:block;font-weight:700}
.part span{color:var(--ink2)}
.q>label,.card>label{display:block;font-size:17px;font-weight:700;line-height:1.35;margin-bottom:12px;overflow-wrap:anywhere}
.tag{font-size:14px;font-weight:500;color:var(--mut)}
.hint{margin:8px 2px 0;font-size:14px;color:var(--mut)}
/* A category is one sheet (Fred, 2026-12-18, C2: "sectioned them by the same categorization of the questions when scheduling
   them"): the Schedule window's six, with its icons and count. No overflow rule: the address list hangs over its box. */
.sec{margin-top:16px;background:var(--card);border:1px solid var(--line);border-radius:16px}
.sech{display:flex;align-items:center;gap:10px;padding:12px 16px;border-bottom:1px solid var(--line);border-radius:15px 15px 0 0;background:#fafafa}
.si{flex:none;width:34px;height:34px;border-radius:10px;background:#e4e4e7;color:var(--ink2);display:grid;place-items:center}
.si svg{width:18px;height:18px}
.sech h2{flex:1;min-width:0;margin:0;font-size:19px;font-weight:800;color:var(--ink)}
.sech .sc{font-size:13px;font-weight:600;color:var(--mut);white-space:nowrap}
.sech .sc.done{color:var(--ok)}
.sec>.q{margin:0;border:0;border-radius:0;background:none}
.sec>.q+.q{border-top:1px solid var(--line)}
/* A question and everything it opens are one block (Fred, 2026-12-18, Q1: "everything that is linked to another thing to be
   on the same wide box"): .kids holds what an answer opened, along an orange line; a second level has a paler one. */
.kids{display:grid;gap:20px;margin-top:16px;padding-left:15px;border-left:3px solid var(--or)}
.kids .kids{border-left-color:#f9b49a}
.q .sub{margin:0;padding:0;border:0;border-radius:0;background:none}
.kids .sub>label{font-size:16px;font-weight:600;margin-bottom:10px}
.sub.hi>.ib{top:-11px;right:-11px}
.sub .qi{margin-top:-2px}
.cg{display:grid;gap:18px}
.trap{display:grid;gap:24px}
.sub+.trap,.trap+.trap{border-top:1px solid var(--line);padding-top:20px}
.th{margin:0;font-size:17px;font-weight:800;line-height:1.3}
.th+.sub{margin-top:-8px}
.lead{margin:0 0 -4px;font-size:14px;color:var(--mut)}
.kept{margin-top:10px;font-size:14px;color:var(--mut)}
@media (min-width:600px){.cg{grid-template-columns:minmax(0,1fr) minmax(0,1fr);column-gap:24px}}
@media (max-width:399px){.kids .db input{padding-left:8px;padding-right:24px}.kids .du{right:7px}}
input[type=text],input[type=number],input[type=time],textarea{display:block;width:100%;min-width:0;font:inherit;font-size:16px;min-height:52px;padding:12px 14px;border:1.5px solid var(--line2);border-radius:12px;background:#fff;color:var(--ink);-webkit-appearance:none;appearance:none}
textarea{min-height:104px;resize:vertical}
input:focus,textarea:focus{outline:none;border-color:var(--or);box-shadow:0 0 0 3px rgba(241,71,20,.18)}
input::placeholder,textarea::placeholder{color:#a1a1aa}
.opts{display:grid;gap:8px}
.yn{display:grid;grid-template-columns:1fr 1fr;gap:8px}
.opt{display:flex;align-items:center;gap:12px;width:100%;min-width:0;min-height:54px;padding:12px 14px;border:1.5px solid var(--line2);border-radius:12px;background:#fff;text-align:left;font-size:16px;font-weight:600}
.yn .opt{justify-content:center}
.dot{flex:none;width:22px;height:22px;border-radius:50%;border:2px solid var(--line2);display:grid;place-items:center;background:#fff}
.opt[aria-pressed=true]{border-color:var(--or);background:var(--ort);color:var(--ink)}
.opt[aria-pressed=true] .dot{border-color:var(--or);background:var(--or);color:#fff}
.step{display:grid;grid-template-columns:56px minmax(0,1fr) 56px;gap:8px;max-width:280px}
.step button{min-height:54px;border:1.5px solid var(--line2);border-radius:12px;background:#fff;font-size:26px;font-weight:600;line-height:1;display:grid;place-items:center}
.step button:disabled,.step button[aria-disabled=true]{opacity:.35;cursor:default}
.step input{text-align:center;font-size:20px;font-weight:700}
.dims{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;max-width:420px}
.dim{display:block;min-width:0;font-size:13px;font-weight:600;color:var(--mut)}
.dl{display:block;margin-bottom:6px}
.db{position:relative;display:block}
.db input{padding-left:10px;padding-right:30px}
.du{position:absolute;right:10px;top:50%;transform:translateY(-50%);font-size:14px;font-weight:400;color:var(--mut);pointer-events:none}
.act{display:flex;align-items:center;justify-content:center;gap:10px;width:100%;min-height:54px;padding:12px 16px;border:1.5px solid transparent;border-radius:12px;background:var(--bg);font-size:16px;font-weight:700}
.act svg{color:var(--or)}
.pin{margin-top:10px;font-size:14px;color:var(--mut)}
.pin.set{color:var(--ok);font-weight:600}
.gst{margin-top:4px;font-size:14px;color:var(--mut)}
.pin.top{margin:0 0 10px}
.pin.ask{color:var(--bad);font-weight:600}
.arow{display:flex;align-items:flex-start;gap:8px;margin-bottom:10px}
.arow .asr{flex:1;min-width:0;margin-bottom:0}
.aslot .act{width:auto;min-height:52px;padding:0 14px;white-space:nowrap}
@media (max-width:479px){.aslot .act{width:52px;padding:0}.aslot .act span{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}}
.map{height:280px;border-radius:12px;overflow:hidden;border:1px solid var(--line);background:#e4e4e7;margin-bottom:10px}
.map.wait{display:grid;place-items:center;color:var(--mut);font-size:14px;font-weight:600}
/* The address suggestions are ONE dropdown hanging from the box (Fred, 2026-09-29, variant A): absolute, so it lies
   over the map instead of pushing it down; z-index 3 keeps it under the sticky Submit bar (5). */
.asr{position:relative;z-index:3;margin-bottom:10px}
.asr input[aria-expanded=true]{border-bottom-left-radius:0;border-bottom-right-radius:0;border-bottom-color:var(--line);box-shadow:none}
.alist{position:absolute;left:0;right:0;background:#fff;border:1.5px solid var(--or);border-top:0;border-radius:0 0 12px 12px;box-shadow:0 14px 30px rgba(24,24,27,.16),0 2px 6px rgba(24,24,27,.08);overflow:hidden}
.alist:empty{display:none}
.asug{display:block;width:100%;min-height:52px;margin:0;padding:7px 14px;border:0;border-top:1px solid var(--line);border-radius:0;background:#fff;color:var(--ink);text-align:left;font-size:16px;line-height:1.25}
.asug:first-child{border-top:0}
.asug.on{background:var(--ort)}
.asug .m{display:block;font-weight:600}
.asug .s{display:block;margin-top:1px;font-size:13px;color:var(--mut)}
.ahint:not(:empty){margin-top:6px;font-size:14px;color:var(--mut)}
.act:disabled{opacity:.6;cursor:default}
.days{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:6px}
.day{min-height:48px;padding:0;border:1.5px solid var(--line2);border-radius:10px;background:#fff;font-size:14px;font-weight:700;white-space:nowrap;overflow-wrap:normal}
.day[aria-pressed=true]{background:var(--or2);border-color:var(--or2);color:#fff}
.hl{margin-top:14px}
.hh{display:grid;grid-template-columns:44px minmax(0,1fr) 22px minmax(0,1fr);gap:6px;font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;color:var(--mut);margin:0 0 6px}
.hr{display:grid;grid-template-columns:44px minmax(0,1fr) 22px minmax(0,1fr);gap:6px;align-items:center;margin-bottom:8px}
.hr .dn{font-weight:700;font-size:15px}
.hr .to{text-align:center;color:var(--mut);font-size:13px}
.hr input[type=time]{padding:10px 6px;text-align:center;min-height:48px}
.hr .rh{grid-column:2/-1;margin-top:-2px;font-size:13px;font-weight:600;color:var(--ok)}
.hr .rh:empty{display:none}
.chips{display:flex;flex-wrap:wrap;gap:8px;margin-top:12px}
.chip{min-height:44px;padding:10px 16px;border:1.5px solid var(--line2);border-radius:999px;background:#fff;font-size:15px;font-weight:600}
.ph{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;margin-top:12px}
.pi{display:flex;flex-direction:column;gap:6px;min-width:0}
.ph .pi .t{aspect-ratio:4/3}
.ph textarea.pcm{min-height:64px;resize:none;line-height:1.3}
.ph .t{aspect-ratio:1;border-radius:10px;overflow:hidden;background:#f4f4f5;border:1px solid var(--line);display:grid;place-items:center;color:var(--mut);font-size:12px;font-weight:600;text-align:center}
.ph img{width:100%;height:100%;object-fit:cover;display:block}
.note{margin:8px 2px 0;font-size:14px;color:var(--mut)}
.note.ok{color:var(--ok);font-weight:600}
.err{display:flex;align-items:flex-start;gap:10px;background:var(--badt);border:1px solid #fecaca;color:var(--bad);border-radius:12px;padding:12px 12px 12px 14px;margin:10px 0 0;font-size:15px;font-weight:600}
.err span{flex:1}
.err button{flex:none;min-height:44px;min-width:56px;padding:4px 12px;border:1px solid #fecaca;border-radius:8px;background:#fff;font-size:13px;font-weight:700;color:var(--bad)}
footer{position:sticky;bottom:0;z-index:5;margin-top:28px;background:#fff;border-top:1px solid var(--line);box-shadow:0 -6px 20px rgba(24,24,27,.06);padding-top:10px;padding-bottom:calc(10px + env(safe-area-inset-bottom))}
#fmsg .err{margin:0 0 10px}
#net .off{margin:0 0 10px;padding:8px 12px;font-size:14px}
.bar{display:flex;align-items:center;gap:14px}
.prog{flex:1;min-width:0;min-height:48px;display:flex;flex-direction:column;justify-content:center;padding:0;border:0;background:none;text-align:left}
#cnt{font-size:14px;font-weight:700;color:var(--ink2);line-height:1.3;overflow-wrap:normal}
.pb{height:6px;border-radius:99px;background:var(--line);margin-top:7px;overflow:hidden}
.pb i{display:block;height:100%;width:0;background:var(--or);border-radius:inherit;transition:width .25s}
#send{flex:none;min-height:56px;min-width:132px;padding:0 24px;border:0;border-radius:14px;background:var(--or);color:#fff;font-size:19px;font-weight:800}
#send:active{background:var(--or2)}
#send:disabled{background:var(--line);color:var(--ink2);cursor:default}
.ph .t.send{background:var(--ort);color:var(--or2)}
.ph .t{position:relative}
.ph .t .st{position:absolute;left:6px;bottom:6px;max-width:calc(100% - 12px);padding:2px 8px;border-radius:999px;background:rgba(255,255,255,.94);box-shadow:0 1px 2px rgba(0,0,0,.12);font-size:11px;font-weight:600;line-height:16px;color:var(--mut);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ph .t .st.ok{color:var(--ok)}
.q.flash{border-radius:12px;outline:3px solid rgba(241,71,20,.55);outline-offset:-6px}.q.sub.flash{outline-offset:6px}
.cf{background:var(--ort);border:1px solid #fbc4ae;border-radius:12px;padding:12px 14px;margin:0 0 10px;font-size:15px;font-weight:600}
.cf .row{display:flex;gap:8px;margin-top:10px}
.cf button{flex:1;min-height:48px;border-radius:10px;font-weight:700;font-size:15px}
.cf .go{border:0;background:var(--or2);color:#fff}
.cf .no{border:1.5px solid var(--line2);background:#fff}
.off{background:#fffbeb;border:1px solid #fde68a;color:#92400e;border-radius:12px;padding:12px 14px;margin-top:14px;font-size:15px;font-weight:600}
.big{text-align:center;padding:48px 8px}
.big .ic{width:64px;height:64px;border-radius:50%;margin:0 auto 16px;display:grid;place-items:center;background:var(--okt);color:var(--ok)}
.big h2{margin:0 0 8px;font-size:22px}
.big p{margin:6px 0;color:var(--ink2)}
/* Question list version 3 (Fred, 2026-09-30): the (i), the required explanation, Remove. */
.q{position:relative}
.q.hi>label{padding-right:40px}
.ib{position:absolute;top:8px;right:8px;width:44px;height:44px;padding:0;border:0;background:none;display:grid;place-items:center}
.ib span{width:22px;height:22px;border-radius:50%;border:1.5px solid var(--line2);background:#fff;color:var(--mut);font:italic 700 13px/1 Georgia,"Times New Roman",serif;display:grid;place-items:center}
.ib[aria-expanded=true] span{border-color:var(--or2);background:var(--ort);color:var(--or2)}
.qi{margin:-4px 2px 12px;font-size:14px;color:var(--mut);text-wrap:pretty}
.pi{position:relative}
.prm{position:absolute;top:0;right:0;width:44px;height:44px;padding:0;border:0;background:none;display:grid;place-items:center}
.prm span{width:30px;height:30px;border-radius:50%;background:#fff;color:var(--bad);display:grid;place-items:center;box-shadow:0 1px 4px rgba(24,24,27,.28)}
.ph .t.rmg{opacity:.45}
.rmq{background:var(--badt);border:1px solid #fecaca;border-radius:12px;padding:8px 10px;color:var(--bad);font-size:14px;font-weight:600}
.rmq .row{display:flex;flex-direction:column;gap:6px;margin-top:6px}
.rmq button{min-height:44px;border-radius:10px;font-size:14px;font-weight:700}
.rmq .no{border:1.5px solid var(--line2);background:#fff;color:var(--ink)}
.rmq .go{border:0;background:var(--bad);color:#fff}
.ph textarea.pcm.bad{border-color:var(--bad);background:var(--badt)}
.ph textarea.pcm.bad:focus{box-shadow:0 0 0 3px rgba(185,28,28,.18)}
@media (max-width:399px){.hh,.hr{grid-template-columns:minmax(0,1fr) 22px minmax(0,1fr)}.hh span:first-child{display:none}.hr .dn{grid-column:1/-1;margin-top:4px}.hr .rh{grid-column:1/-1}}
@media (max-width:359px){.days{gap:4px}.day{font-size:13px}}
@media (min-width:600px){.opts{grid-template-columns:1fr 1fr}.days{gap:8px}.ph{grid-template-columns:repeat(auto-fill,minmax(180px,1fr))}}
@media (hover:hover){.opt:hover,.day:hover,.chip:hover,.step button:hover{border-color:#a1a1aa}.opt[aria-pressed=true]:hover,.day[aria-pressed=true]:hover{border-color:var(--or2)}.act:hover{background:var(--line)}#send:hover:not(:disabled){background:var(--or2)}}
@media (min-width:768px){
header{padding-bottom:26px}header h1{font-size:28px}
.map{height:360px}
.card,.q{padding:20px 22px;margin-top:12px}
.sech{padding:14px 22px}
.intro{font-size:16px}
footer{padding-top:14px;padding-bottom:calc(14px + env(safe-area-inset-bottom))}
#send{min-width:180px}
}
@media (max-height:500px){footer{position:static}}
@media (prefers-reduced-motion:reduce){.pb i{transition:none}}
/* PC scale (Fred, 2026-09-25: on a laptop the phone-sized controls look big, chunky and bold). Only a
   precise pointer that can hover (mouse or trackpad), 600px and wider, and never iOS: a phone, a touch
   tablet and an iPad with a trackpad keep the phone scale above untouched. 600px, not 768px, so a laptop
   window snapped to half the screen gets it too. Heights and type follow the Page Builder bar Fred
   approved. Only two weights, 400 and 600: Segoe UI has no 500 and Chrome on Windows draws 500 as
   Semibold. This block must stay the LAST rule in the style sheet. */
@media (min-width:600px) and (hover:hover) and (pointer:fine){@supports not (-webkit-touch-callout:none){
body{font-size:15px}
.wrap{max-width:640px}
button:focus-visible{outline-width:2px}
header{padding-bottom:18px}
.brand{font-size:11px;font-weight:600}
header h1{margin-top:6px;font-size:22px;font-weight:600}
header p{font-size:14px}
.intro{margin-top:16px;font-size:14px}
.intro,.hint,.note{text-wrap:pretty}
.card,.q{padding:16px 20px;margin-top:10px}
.q>label,.card>label{margin-bottom:10px;font-size:15px;font-weight:600}
.tag{font-size:13px;font-weight:400}
.hint,.note,.pin,.gst{font-size:13px}
.sech{padding:10px 20px}
.sech h2{font-size:17px;font-weight:600}
.sech .sc{font-size:12px;font-weight:400}
.si{width:28px;height:28px;border-radius:8px}
.si svg{width:16px;height:16px}
.kids{gap:18px;margin-top:14px}
.kids .sub>label{font-size:14px;margin-bottom:8px}
.th{font-size:15px;font-weight:600}
.lead,.kept{font-size:13px}
input[type=text],input[type=number],input[type=time],textarea{min-height:40px;padding:8px 12px;font-size:14px}
textarea{min-height:84px}
.opt{min-height:40px;padding:8px 12px;gap:10px;font-size:14px;font-weight:400}
.dot{width:18px;height:18px}
.opt:hover,.day:hover,.chip:hover,.step button:hover{border-color:var(--ink2)}
.step{grid-template-columns:40px minmax(0,1fr) 40px;max-width:200px}
.step button{min-height:40px;font-size:20px;font-weight:400}
.step input{font-size:16px;font-weight:600}
.dims{max-width:330px}
.dim{font-size:12px;font-weight:400}
.dl{margin-bottom:4px}
.db input{padding-left:10px;padding-right:28px}
.du{font-size:13px}
.act{width:fit-content;min-height:38px;padding:8px 14px;gap:8px;font-size:14px;font-weight:600}
.act svg{width:18px;height:18px}
.act.cam{display:none}
.aslot .act{min-height:40px;padding:0 12px}
.ph textarea.pcm{min-height:52px}
.asug{min-height:44px;padding:4px 12px;font-size:14px;line-height:1.2}
.asug .s{font-size:13px}
.day{min-height:36px;font-size:13px;font-weight:600}
.hh{font-size:11px;font-weight:600}
.hr .dn{font-size:14px;font-weight:600}
.hr input[type=time]{min-height:36px;padding:6px}
.hr .rh{font-size:12px;font-weight:400}
.chip{min-height:32px;padding:6px 14px;font-size:13px;font-weight:400}
.pin.set,.note.ok{font-weight:400}
.err{padding:10px 10px 10px 12px;font-size:14px;font-weight:400}
.err button{min-height:30px;min-width:48px;font-size:12px;font-weight:600}
footer{padding-top:8px;padding-bottom:calc(8px + env(safe-area-inset-bottom))}
.prog{min-height:36px}
#cnt{font-size:12px;font-weight:400}
.pb{height:4px;margin-top:5px}
#send{min-height:36px;min-width:96px;padding:0 16px;border-radius:10px;font-size:14px;font-weight:600}
.cf{padding:10px 12px;font-size:14px;font-weight:400}
.cf button{flex:none;min-height:34px;padding:0 14px;font-size:14px;font-weight:600}
.off{font-size:14px;font-weight:400}
.big h2{font-size:20px;font-weight:600}
.ib{top:10px;right:10px;width:32px;height:32px}
.sub.hi>.ib{top:-6px;right:-5px}
.qi{font-size:13px}
.prm{width:32px;height:32px}
.prm span{width:26px;height:26px}
.rmq{font-size:13px}
.rmq button{min-height:32px;font-size:13px;font-weight:600}
}}
</style></head>
<body>
<header><div class="wrap">
  <div class="brand"><i></i>UnclogMe · Site survey</div>
  <h1 id="ttl">Site survey</h1><p id="sub">Loading...</p>
</div></header>
<main id="main" class="wrap">
  <div id="pre" class="hide">
    <p class="intro">UnclogMe asked for a few details about this site. Answer what you can. Your answers save on this device as you go, so you can come back to this page.</p>
    <div class="card"><label for="who">Your name</label><input type="text" id="who" placeholder="First and last name" autocomplete="name" autocapitalize="words" maxlength="120" enterkeyhint="done"><div class="hint">So the office knows who filled this in.</div><div id="whoerr"></div></div>
  </div>
  <div id="qs"></div>
</main>
<footer id="foot" class="hide"><div class="wrap">
  <div id="net"></div>
  <div id="fmsg"></div>
  <div class="bar"><button class="prog" id="prog" type="button" title="Show the next question to answer"><div id="cnt" aria-live="polite"></div><div class="pb" aria-hidden="true"><i id="pfill"></i></div></button><button id="send" type="button">Submit</button></div>
</div></footer>
<script>
var EP=location.pathname, TOKEN=new URLSearchParams(location.search).get('t')||'';
var F=null, A={}, DAYS=['mon','tue','wed','thu','fri','sat','sun'], busy=0, ERR={}, PEND={}, CUT={}, GEO={}, SENDING=false, LEFT=0, DONE=false, CF=null, WAIT=null;
var DAYN={mon:'Mon',tue:'Tue',wed:'Wed',thu:'Thu',fri:'Fri',sat:'Sat',sun:'Sun'};
// Version 3 state that must survive render(), which rebuilds every card on each answer and each photo landing: INFO (an
// open (i)), NOTE_BAD (Submit found an unexplained photo: its box stays red), NT (the panel's text), RMQ (a Remove asking
// Keep / Remove), RMB (a Remove on its way) and RMV (how many are on their way; Submit waits for them).
var INFO={}, NOTE_BAD=false, NT=null, RMQ={}, RMB={}, RMV=0;
var KEY='intake-draft-'+TOKEN;
// #220: photos wait on the phone. One IndexedDB record per photo, key TOKEN|lid, value {b: ArrayBuffer, t: type}
// (localStorage holds text only, about 5 MB). Every failure is a rejected promise. PV: preview URLs by lid; PVL: 1 loading, -1 gone.
var PV={}, PVL={}, NOLOCAL=false, IDBP=null;
var NOCONN='No connection. Try again later.';
function idb(){ if(!IDBP) IDBP=new Promise(function(res,rej){ try{ if(!window.indexedDB) return rej(new Error('no indexedDB')); var rq=indexedDB.open('unclogme-intake',1); rq.onupgradeneeded=function(){ rq.result.createObjectStore('photos') }; rq.onsuccess=function(){ res(rq.result) }; rq.onerror=function(){ rej(rq.error||new Error('idb open')) }; rq.onblocked=function(){ rej(new Error('idb blocked')) } }catch(e){ rej(e) } }); return IDBP }
function idbTx(mode,fn){ return idb().then(function(db){ return new Promise(function(res,rej){ var tx, out; try{ tx=db.transaction('photos',mode); var r=fn(tx.objectStore('photos')); if(r) r.onsuccess=function(){ out=r.result } }catch(e){ return rej(e) } tx.oncomplete=function(){ res(out) }; tx.onerror=function(){ rej(tx.error||new Error('idb')) }; tx.onabort=function(){ rej(tx.error||new Error('idb abort')) } }) }) }
function idbPut(k,v){ return idbTx('readwrite',function(s){ return s.put(v,k) }) }
function idbGet(k){ return idbTx('readonly',function(s){ return s.get(k) }) }
function idbDel(k){ return idbTx('readwrite',function(s){ return s.delete(k) }).catch(function(){}) }
function idbClearForm(){ return idbTx('readwrite',function(s){ return s.delete(IDBKeyRange.bound(TOKEN+'|',TOKEN+'|￿')) }).catch(function(){}) }
function pid(p){ return (p&&typeof p==='object'&&(p.path||p.lid))||'' }
var IC={
  check:'<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>',
  big:'<svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>',
  cam:'<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg>',
  img:'<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="m21 16-5-5-9 9"/></svg>',
  pin:'<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 21s-7-6.3-7-11a7 7 0 1 1 14 0c0 4.7-7 11-7 11z"/><circle cx="12" cy="10" r="2.5"/></svg>',
  trash:'<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14M10 11v6M14 11v6"/></svg>'
};
function api(b){b.token=TOKEN;return fetch(EP,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(b)}).then(function(r){return r.json().then(function(j){j._s=r.status;return j})})}
function esc(s){return String(s==null?'':s).replace(/[&<>"]/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]})}
function save(){if(DONE)return;try{localStorage.setItem(KEY,JSON.stringify(A))}catch(e){}}
function load(){try{var v=localStorage.getItem(KEY);if(v)A=JSON.parse(v)||{}}catch(e){A={}}}
function byAttr(name,val,root){ var es=(root||document).querySelectorAll('['+name+']'); for(var i=0;i<es.length;i++){ if(es[i].getAttribute(name)===val) return es[i] } return null }
function glide(n){ try{ n.scrollIntoView({behavior:(window.matchMedia&&matchMedia('(prefers-reduced-motion: reduce)').matches)?'auto':'smooth',block:'center'}) }catch(e){ n.scrollIntoView() } }
function el(tag,cls,txt){var e=document.createElement(tag);if(cls)e.className=cls;if(txt!=null)e.textContent=txt;return e}
// An error stays until the collector dismisses it or fixes the thing it is about; it never fades out.
function errBox(msg,onClose){var d=el('div','err');d.setAttribute('role','alert');d.appendChild(el('span','',msg));var x=el('button','','OK');x.type='button';x.onclick=onClose||function(){d.remove()};d.appendChild(x);return d}
function show(m){CF=null;WAIT=null;NT=null;var box=document.getElementById('fmsg');if(!box||document.getElementById('foot').classList.contains('hide')){var e0=errBox(m);document.getElementById('main').prepend(e0);return e0}box.innerHTML='';var e1=errBox(m,function(){box.innerHTML='';WAIT=null});box.appendChild(e1);return e1}
function waitText(gb){ return (busy>0||RMV>0)?(gb?'Wait for the photos and the location to finish, then submit.':(busy>0?'Wait for the photos to finish sending, then submit.':'Wait for the photo to be removed, then submit.')):'Wait for the location to finish, then submit.' }

// show_if is "<key>=<value>" (the value may be empty: the parent was left blank; since question list version 4 it may
// be a list "A|B": shown when the parent is any of them, each trimmed) or "<key>>N" (the
// parent is a number above N). The operator is the FIRST "=" or ">", both sides trimmed, and a
// follow-up is shown only if its parent was itself shown. public.fn_intake_applicable and the Client
// App's Schedule dialog read it exactly the same way: change all three together.
var HHMM=/^([01][0-9]|2[0-3]):[0-5][0-9]$/, NUM=/^\s*-?[0-9]+(\.[0-9]+)?\s*$/, THRESHOLD=/^-?[0-9]+(\.[0-9]+)?$/;
function cond(show){
  if(!show) return null;
  var e=show.indexOf('='), g=show.indexOf('>');
  var p=(e<0&&g<0)?-1:(e<0?g:(g<0?e:Math.min(e,g)));
  if(p<0) return null;
  return {k:show.slice(0,p).trim(), op:show.charAt(p), v:show.slice(p+1).trim()};
}
function findQ(k){
  var sec=(F&&F.form&&F.form.sections)||[];
  for(var i=0;i<sec.length;i++){var qs=sec[i].questions||[];for(var j=0;j<qs.length;j++){var q=qs[j];if(q&&typeof q==='object'&&q.key===k)return q}}
  return null;
}
function visible(q, depth){
  depth=depth||0;
  if(depth>=10) return true;                       // a cycle in an authored tree: stay visible
  var c=cond(q&&q.show_if); if(!c) return true;
  var raw=A[c.k], got=(raw==null)?'':String(raw);
  if(c.op==='='){ if((c.v.indexOf('|')<0?[c.v]:c.v.split('|').map(function(x){return x.trim()})).indexOf(got.trim())<0) return false; }
  else { if(!(NUM.test(got)&&THRESHOLD.test(c.v)&&Number(got)>Number(c.v))) return false; }
  var parent=findQ(c.k);
  return parent ? visible(parent, depth+1) : true;
}
function setA(k,v){ if(v===''||v==null) delete A[k]; else A[k]=v; save(); render(); }
// Rebuilding the list while a pointer is down replaces the control under it, and that click is lost
// (measured on a PC: typing a count, then clicking anything). A rebuild asked for then waits until the
// pointer is released and its click has run.
var PRESS=0, PT=0, QUEUE=[], FT=null;          // PRESS: 0 idle, 1 pointer down, 2 released, waiting for its click
function afterPress(fn){ if(PRESS&&Date.now()-PT<4000) QUEUE.push(fn); else setTimeout(fn,0) }
function flush(){ PRESS=0; clearTimeout(FT); var q=QUEUE; QUEUE=[]; if(q.length) setTimeout(function(){ q.forEach(function(f){f()}) },0) }
document.addEventListener('pointerdown',function(e){ if(e.button>0) return; PRESS=1; PT=Date.now(); clearTimeout(FT); FT=setTimeout(flush,4000) },true);
// After release, wait for the click (a phone fires it after pointerup); if none comes (a scroll, a drag), go anyway.
document.addEventListener('pointerup',function(){ if(PRESS){ PRESS=2; clearTimeout(FT); FT=setTimeout(flush,450) } },true);
document.addEventListener('pointercancel',flush,true);
document.addEventListener('click',function(){ if(PRESS===2) flush() });
// Safari (every iPhone) never focuses a tapped button, so the last text box keeps the focus, render() gives it back after the
// rebuild and Safari scrolls the page to that box (Fred, 2026-10-01: a tap on an answer jumped the page up). Focus the tapped
// button first, as Chrome does, so render() gives the focus back to the button the collector is looking at.
document.addEventListener('click',function(e){ var b=e.target&&e.target.closest&&e.target.closest('#qs button[data-f]'); if(b&&document.activeElement!==b) try{ b.focus({preventScroll:true}) }catch(x){} },true);
// Keys some other question's show_if reads. Only an answer to one of these can show or hide a question.
function isParent(k){
  var sec=(F&&F.form&&F.form.sections)||[];
  for(var i=0;i<sec.length;i++){var qs=sec[i].questions||[];for(var j=0;j<qs.length;j++){var c=cond(qs[j]&&qs[j].show_if);if(c&&c.k===k)return true}}
  return false;
}
// A typed answer. Rebuilding the list on every blur used to swallow the next tap (the button under the
// finger was replaced mid-tap), so a typed answer only rebuilds when it can show or hide a question,
// and then one tick later, after the next control has focus; render() gives focus back to its copy.
function typed(k,v){
  if(v===''||v==null) delete A[k]; else A[k]=v; save();
  if(isParent(k)) afterPress(render); else counts();
}

function counts(){
  if(!F||DONE) return;
  var req={}; (F.requested||[]).forEach(function(k){req[k]=1});
  // 'shown' counts the questions that decide Complete: visible and not optional, the same set
  // public.fn_intake_missing counts. An optional question is still rendered and still sent.
  var shown=0, answered=0, per={};
  ((F.form||{}).sections||[]).forEach(function(s){
    (s.questions||[]).forEach(function(q){ if(!req[q.key]||!visible(q)) return;
      var id=HOME[q.key]||String(s.id||s.title), o=per[id]=per[id]||{s:0,a:0,bare:false};   // the sheet it is drawn on
      // Version 3: a section holding a photo with no explanation shows no "Done" (display only: the totals are unchanged).
      if(noteReq()&&bareIn(q)>0) o.bare=true;
      if(q.optional) return; shown++; o.s++; if(isAns(q)){ answered++; o.a++ } });
  });
  for(var pid0 in per){ var sc=byAttr('data-sc',pid0), so=per[pid0]; if(!sc) continue;
    sc.textContent=so.s?(so.a===so.s?(so.bare?'':'Done'):so.a+' of '+so.s):''; sc.className='sc'+((so.s&&so.a===so.s&&!so.bare)?' done':'') }
  LEFT=shown-answered;
  document.getElementById('cnt').textContent=answered+' of '+shown+' answered'+(busy?', uploading '+busy+'...':'')+(RMV?', removing '+RMV+'...':'');
  document.getElementById('pfill').style.width=(shown?Math.round(100*answered/shown):0)+'%';
  var sb=document.getElementById('send');
  var gb=geoBusy();
  if(!SENDING){ sb.disabled=busy>0||RMV>0||gb; sb.textContent=busy?'Sending...':(RMV?'Removing...':(gb?'Locating...':'Submit')) }
  if(WAIT){ if(busy===0&&RMV===0&&!gb){ var fw=document.getElementById('fmsg'); if(fw) fw.innerHTML=''; WAIT=null } else WAIT.textContent=waitText(gb) }
  if(CF){ if(LEFT>0) CF.textContent=cfText(); else { var fm0=document.getElementById('fmsg'); if(fm0) fm0.innerHTML=''; CF=null } }
  // Version 3: the explanations panel says again how many are left on every change; at 0 it goes, and the red with it.
  if(NT){ var ux=unexplained(); if(ux.length) NT.textContent=ntText(ux); else { var fn0=document.getElementById('fmsg'); if(fn0) fn0.innerHTML=''; NT=null; NOTE_BAD=false } }
}
// Question list version 3 (Fred, 2026-09-30: "everytime you add a pic you need to put explaination"): the form's snapshot
// says photo_note_required, so every photo sent needs an explanation. Forms on lists 1 and 2 keep the optional comment.
function noteReq(){ return !!(F&&F.form&&F.form.photo_note_required===true) }
// Fred's short word for a card ("Access", "Control panel", "Capacity"); on the card only. Every other reader, the panel
// below included, shows the label ("Access" alone would read like "Photos of the access point").
function qname(q){ if(HEAD[q.key]&&q.group_label) return q.group_label; return (typeof q.short==='string'&&q.short.trim())?q.short.trim():q.label }
function bareIn(q){ var v=A[q.key]; if(q.type!=='photos'||!Array.isArray(v)) return 0; return v.filter(function(p){ return p&&typeof p==='object'&&(p.path||p.lid)&&!(typeof p.note==='string'&&p.note.trim()) }).length }
// The photos Submit sends (requested, visible, photos) that have no explanation, per question, in form order.
function unexplained(){ var req={}, out=[]; (F.requested||[]).forEach(function(k){req[k]=1});
  ((F.form||{}).sections||[]).forEach(function(s){ (s.questions||[]).forEach(function(q){ if(q&&typeof q==='object'&&req[q.key]&&visible(q)){ var n=bareIn(q); if(n) out.push({q:q,n:n}) } }) });
  return out }
function ntText(ux){ var t=0; ux.forEach(function(x){t+=x.n}); return t+(t===1?' photo needs':' photos need')+' an explanation: '+ux.map(function(x){ return x.q.label+' ('+x.n+')' }).join(', ')+'. Write what each photo shows in the box under it.' }
// The panel above Submit (the confirm panel's look), with ONE button. "Show me" finds the first empty box at the moment of
// the tap (the one found at Submit may have been rebuilt since) and focuses it inside the tap, so a phone opens its keyboard.
function showNotes(ux){ var fm=document.getElementById('fmsg'); fm.innerHTML=''; CF=null; WAIT=null;
  var box=el('div','cf nt'); box.setAttribute('role','alert'); NT=el('div','',ntText(ux)); box.appendChild(NT);
  var row=el('div','row'), go=el('button','go','Show me'); go.type='button';
  go.onclick=function(){ var bs=document.querySelectorAll('textarea.pcm[aria-required="true"]'), b=null; for(var i=0;i<bs.length;i++){ if(!bs[i].value.trim()){ b=bs[i]; break } } if(b){ glide(b); try{ b.focus({preventScroll:true}) }catch(e){} } };
  row.appendChild(go); box.appendChild(row); fm.appendChild(box);
  try{ box.scrollIntoView({block:'nearest'}) }catch(e){}
}
function geoBusy(){ for(var k in GEO){ if(GEO[k]&&GEO[k].busy){ var gq=findQ(k); if(gq&&visible(gq)) return true } }
  for(var mk in MAPS){ if(MAPS[mk]&&MAPS[mk].picking){ var mq=findQ(mk); if(mq&&visible(mq)) return true } }   // an address lookup still running
  return false }
function cfText(){ return LEFT+(LEFT===1?' question is':' questions are')+' still blank. Once you submit, this form cannot be changed.' }
// The first visible question that still needs an answer (the ones that decide Complete).
function nextBlank(){
  var req={}; (F.requested||[]).forEach(function(k){req[k]=1});
  var secs=(F.form||{}).sections||[];
  for(var i=0;i<secs.length;i++){var qs=secs[i].questions||[];for(var j=0;j<qs.length;j++){var q=qs[j];
    if(req[q.key]&&visible(q)&&!q.optional&&!isAns(q)) return byAttr('data-q',q.key)}}
  return null;
}
function goBlank(){
  var c=nextBlank(); if(!c) return false;
  glide(c);
  c.classList.add('flash'); setTimeout(function(){c.classList.remove('flash')},1400);
  return true;
}

// ---- one block per question and everything it opens (Fred, 2026-12-18) ----
// The icons of the Schedule window's categories (lucide), by section id; a section it does not know has none.
var SI={site_map:'<path d="M14.106 5.553a2 2 0 0 0 1.788 0l3.659-1.83A1 1 0 0 1 21 4.619v12.764a1 1 0 0 1-.553.894l-4.553 2.277a2 2 0 0 1-1.788 0l-4.212-2.106a2 2 0 0 0-1.788 0l-3.659 1.83A1 1 0 0 1 3 19.381V6.618a1 1 0 0 1 .553-.894l4.553-2.277a2 2 0 0 1 1.788 0z"/><path d="M15 5.764v15"/><path d="M9 3.236v15"/>',
  access_entry:'<path d="M11 20H2"/><path d="M11 4.562v16.157a1 1 0 0 0 1.242.97L19 20V5.562a2 2 0 0 0-1.515-1.94l-4-1A2 2 0 0 0 11 4.561z"/><path d="M11 4H8a2 2 0 0 0-2 2v14"/><path d="M14 12h.01"/><path d="M22 20h-3"/>',
  access_hours:'<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
  grease_trap:'<path d="M10 20a1 1 0 0 0 .553.895l2 1A1 1 0 0 0 14 21v-7a2 2 0 0 1 .517-1.341L21.74 4.67A1 1 0 0 0 21 3H3a1 1 0 0 0-.742 1.67l7.225 7.989A2 2 0 0 1 10 14z"/>',
  lift_station:'<path d="M5 3h14"/><path d="m18 13-6-6-6 6"/><path d="M12 7v14"/>',
  water_tank:'<path d="M12 22a7 7 0 0 0 7-7c0-2-1-3.9-3-5.5s-3.5-4-4-6.5c-.5 2.5-2 4.9-4 6.5C6 11.1 5 13 5 15a7 7 0 0 0 7 7z"/>'};
// KIDS: what each question on screen opened, in form order (from show_if, so any list is drawn this way). HOME: the sheet a
// question is drawn on (an older list keeps the lift station's photos in a section of their own). HEAD: drawn under a heading.
var KIDS={}, HOME={}, HEAD={};
function isCount(q){ return q.type==='number'&&(typeof q.max!=='number'||q.max<=100) }
// Questions one after the other inside a block. Two counts in a row share a line from 600 px (Fred: "put them side to side").
// "group" names the part a question belongs to (Grease trap 2); the headings show only when there is more than one part.
function put(list,into){
  var names=[], part=null, cur=null;
  list.forEach(function(q){ if(q.group&&names.indexOf(q.group)<0) names.push(q.group) });
  for(var i=0;i<list.length;i++){ var q=list[i], to=into;
    if(names.length>1&&q.group){ if(q.group!==cur){ cur=q.group; part=el('div','trap'); part.appendChild(el('h3','th',cur)); into.appendChild(part) } HEAD[q.key]=1; to=part }
    if(q.lead) to.appendChild(el('div','lead',q.lead));
    if(isCount(q)&&list[i+1]&&isCount(list[i+1])&&!KIDS[q.key]&&!KIDS[list[i+1].key]){ var g=el('div','cg'); g.appendChild(sub(q)); g.appendChild(sub(list[++i])); to.appendChild(g) }
    else to.appendChild(sub(q));
  }
}
function sub(q){ var d=block(q); d.classList.add('sub'); return d }
function block(q){ var d=field(q), say=leftOut(q); if(say) d.appendChild(el('div','kept',say)); opened(KIDS[q.key],d); return d }
function opened(list,d){ if(!list||!list.length) return; var w=el('div','kids'); put(list,w); d.appendChild(w) }
// What was given the other way stays on the phone and is not sent: say so, nobody should lose a photo without knowing.
function leftOut(q){ var v=A[q.key], out=''; if(!q.needs||typeof v!=='string'||!v) return '';
  (q.options||[]).forEach(function(o){ if(o===v||out) return; var ph=0, ty=false;
    (q.needs[o]||[]).forEach(function(k){ var c=findQ(k); if(!c||!isAns(c)) return; if(c.type==='photos') ph+=A[k].length; else ty=true });
    if(ph) out=(ph===1?'Your photo is':'Your '+ph+' photos are')+' kept here but not sent. Pick '+o+' to send '+(ph===1?'it':'them')+' instead.';
    else if(ty) out='What you typed is kept here but not sent. Pick '+o+' to send it instead.' });
  return out }
// A draft from before version 10 has photos or a typed size but not the question that now opens them: answer it, once.
function adopt(){ ((F.form||{}).sections||[]).forEach(function(s){ (s.questions||[]).forEach(function(q){ if(!q.needs||A[q.key]) return;
  (q.options||[]).some(function(o){ var has=(q.needs[o]||[]).some(function(k){ var c=findQ(k); return !!c&&isAns(c) }); if(has) A[q.key]=o; return has }) }) }); save() }

function render(){
  if(!F||DONE) return;
  var ae=document.activeElement, fk=(ae&&ae.getAttribute)?ae.getAttribute('data-f'):null, s0=null, s1=null;
  if(fk){ try{ s0=ae.selectionStart; s1=ae.selectionEnd }catch(e){} }
  var sx=window.scrollX, sy=window.scrollY;   // a rebuild never moves the page; checked again after the focus is given back
  var m=document.getElementById('qs'); m.innerHTML='';
  var req={}; (F.requested||[]).forEach(function(k){req[k]=1});
  var rendered=0; KIDS={}; HOME={}; HEAD={};
  var on={}, secs=(F.form||{}).sections||[], par=function(q){ var c=cond(q.show_if); return c&&on[c.k]?c.k:null };
  secs.forEach(function(s){ (s.questions||[]).forEach(function(q){ if(req[q.key]&&visible(q)) on[q.key]=q }) });
  secs.forEach(function(s){ (s.questions||[]).forEach(function(q){ if(!on[q.key]) return; rendered++; var p=par(q); if(p) (KIDS[p]=KIDS[p]||[]).push(q) }) });
  secs.forEach(function(s){
    var qs=(s.questions||[]).filter(function(q){return on[q.key]&&!par(q)});
    if(!qs.length) return;
    var id=String(s.id||s.title), mark=function(q){ HOME[q.key]=id; (KIDS[q.key]||[]).forEach(mark) }; qs.forEach(mark);
    var sec=el('section','sec'), hd=el('div','sech');
    if(SI[s.id]){ var ic=el('span','si'); ic.setAttribute('aria-hidden','true'); ic.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">'+SI[s.id]+'</svg>'; hd.appendChild(ic) }
    hd.appendChild(el('h2','',s.title));
    var sc=el('span','sc'); sc.setAttribute('data-sc',id); hd.appendChild(sc); sec.appendChild(hd);
    for(var qi=0;qi<qs.length;qi++){
      // Count questions in a row are one grid, and what any of them opens comes after the whole grid (the grease trap's four).
      var run=[]; while(qi+run.length<qs.length&&isCount(qs[qi+run.length])) run.push(qs[qi+run.length]);
      if(run.length<2){ sec.appendChild(block(qs[qi])); continue }
      var b=el('div','q'), g=el('div','cg'), all=[];
      run.forEach(function(q){ var d=field(q); d.classList.add('sub'); g.appendChild(d); all=all.concat(KIDS[q.key]||[]) });
      b.appendChild(g); opened(all,b); sec.appendChild(b); qi+=run.length-1;
    }
    m.appendChild(sec);
  });
  if(!rendered) m.innerHTML='<div class="big"><h2>Nothing to collect</h2><p>This form has no questions on it. Tell the office.</p></div>';
  counts();
  if(fk){
    var n=byAttr('data-f',fk);
    // At a limit the same control can be gone or disabled (- at 0, + at the maximum, "Every day" once all
    // seven are ticked): keep the keyboard in the same question instead of dropping it to the page, and
    // prefer a button (focusing the number box would open the phone keyboard).
    if(!n||n.disabled){ var qk=fk.split(/[:=]/)[0], card=byAttr('data-q',qk); n=null;
      if(card){ var cs=card.querySelectorAll('[data-f]'); for(var pass=0;pass<2&&!n;pass++){ for(var ci=0;ci<cs.length;ci++){ if(!cs[ci].disabled&&(pass||cs[ci].tagName==='BUTTON')){ n=cs[ci]; break } } } } }
    if(n){ try{ n.focus({preventScroll:true}); if(s0!=null&&n.setSelectionRange&&n.getAttribute('data-f')===fk) n.setSelectionRange(s0,s1) }catch(e){} }
  }
  if(window.scrollY!==sy||window.scrollX!==sx) window.scrollTo(sx,sy);
}
// A question with "needs" (version 10: how the grease trap's size is given) is answered when one of the questions its answer
// names is: one photo, or one filled box. public.fn_intake_missing reads it the same way: change both together.
function needOk(q){ var v=A[q.key], l=(typeof v==='string'&&q.needs[v]||[]).filter(function(k){ return (F.requested||[]).indexOf(k)>=0 });
  return !l.length||l.some(function(k){ var c=findQ(k); return !!c&&isAns(c) }) }
function isAns(q){if(q.needs&&typeof q.needs==='object'&&typeof A[q.key]==='string'&&A[q.key].trim()!==''&&!needOk(q)) return false;var v=A[q.key];if(v==null)return false;if(q.type==='weekly_hours'){if(typeof v!=='object'||Array.isArray(v))return false;var ks=Object.keys(v);return ks.length>0&&ks.every(function(d){var w=v[d]||{};return HHMM.test(w.open||'')&&HHMM.test(w.close||'')})}if(typeof v==='string')return v.trim()!=='';if(Array.isArray(v))return v.length>0;if(typeof v==='object')return Object.keys(v).length>0;return true}

// A satellite map per pin question (Fred, 2026-09-25: "a pin that we can move, like the Picture Planner
// has"). Loaded only when a pin question is on screen AND the load reply carries a key; with no key, a
// refused key or no signal the question keeps just "Use my location". render() rebuilds the list on every
// answer, so each map is built once and its node moved into the new card (a new map would refetch tiles
// and lose the zoom). Measured 2026-09-25: Maps sends Google the page origin and path, never the fragment,
// so the #code stays on the phone.
var MAPS={}, GM=0;                               // GM: 0 not loaded, 1 loading, 2 ready, -1 unavailable
function gmLoad(){
  if(GM) return; GM=1;
  var fail=function(){ GM=-1; afterPress(render) };
  window.gm_authFailure=fail;                    // Google calls this when the key is refused
  window.gmReady=function(){ GM=2; afterPress(render) };
  var s=document.createElement('script'); s.async=true; s.onerror=fail;
  s.src='https://maps.googleapis.com/maps/api/js?key='+encodeURIComponent(F.maps_key)+'&callback=gmReady&v=weekly&loading=async';
  document.head.appendChild(s);
}
function pinIcon(k){
  var gt=/gt_location$/.test(k), c=gt?'#dc2626':'#f14714', t=gt?'GT':'T';
  var svg='<svg xmlns="http://www.w3.org/2000/svg" width="40" height="52" viewBox="0 0 40 52"><path d="M20 50S37 30 37 19a17 17 0 0 0-34 0c0 11 17 31 17 31z" fill="'+c+'" stroke="#fff" stroke-width="3"/><text x="20" y="24" font-family="Arial,sans-serif" font-size="'+(gt?13:17)+'" font-weight="800" fill="#fff" text-anchor="middle">'+t+'</text></svg>';
  return {url:'data:image/svg+xml;charset=UTF-8,'+encodeURIComponent(svg),scaledSize:new google.maps.Size(40,52),anchor:new google.maps.Point(20,50)};
}
function mapFor(q,v){
  if(!F||!F.maps_key||GM<0) return null;
  if(GM!==2){ gmLoad(); return el('div','map wait','Loading the map...') }
  var p=F.property||{}, home=(p.lat!=null&&p.lng!=null)?{lat:Number(p.lat),lng:Number(p.lng)}:null;
  var pos=(v&&v.lat!=null)?{lat:Number(v.lat),lng:Number(v.lng)}:null, at=pos?pos.lat+','+pos.lng:'';
  var M=MAPS[q.key];
  if(!M){
    var box=el('div','map'); box.setAttribute('aria-label',q.label+': map. Tap where it is to drop the pin.');
    var map=new google.maps.Map(box,{center:pos||home||{lat:25.77,lng:-80.19},zoom:pos?20:(home?19:11),mapTypeId:'hybrid',tilt:0,
      gestureHandling:'cooperative',clickableIcons:false,disableDefaultUI:true,zoomControl:true,fullscreenControl:true});
    // ponytail: google.maps.Marker is deprecated (still supported); AdvancedMarkerElement needs a map id.
    var mk=new google.maps.Marker({map:pos?map:null,position:pos,draggable:true,icon:pinIcon(q.key),title:q.label});
    var put=function(ll){
      if(DONE) return;
      A[q.key]={lat:Number(ll.lat().toFixed(6)),lng:Number(ll.lng().toFixed(6))};   // placed by hand: no GPS accuracy
      // A pin placed by hand wins: stop a "Use my location" search still running, or its answer would
      // land later and silently move the pin back (the collector may be standing far from the spot).
      if(GEO[q.key]&&GEO[q.key].stop) GEO[q.key].stop();
      M.at=A[q.key].lat+','+A[q.key].lng; delete GEO[q.key]; save(); afterPress(render);
    };
    // A pin placed by hand also wins over an address lookup still in flight (cancel), for the same reason.
    map.addListener('click',function(e){ if(e.latLng){ cancel(); mk.setPosition(e.latLng); mk.setMap(map); put(e.latLng) } });
    mk.addListener('dragend',function(e){ if(e.latLng){ cancel(); put(e.latLng) } });
    // Type an address to move the map (Fred, 2026-09-27: the collector may be far from where the truck will
    // park). Places API (New) through the same key; the pin lands on the address, then it is dragged to the
    // exact spot. The box lives with the map (built once, moved on each render) so typing is never lost.
    var wrap=el('div'), sr=el('div','asr'), inp=el('input'), list=el('div','alist'), hint=el('div','ahint'), lid='al-'+q.key.replace(/[^A-Za-z0-9_-]/g,'-');
    inp.type='text'; inp.setAttribute('autocomplete','off'); inp.setAttribute('enterkeyhint','search'); inp.maxLength=200;
    inp.placeholder='Type an address to move the map'; inp.setAttribute('aria-label',q.label+': type an address to move the map');
    // It starts with the property's address, plus ", city" unless the address already has ", city" (Fred, 2026-09-30). Set
    // ONCE, here, so a render never replaces what the collector typed; a .value write fires no input event, so nothing is
    // searched, no list opens and the map does not move on load. A city inside a street name (N Miami Ave) still gets it.
    var pa=String(p.address||'').trim(), pc=String(p.city||'').trim();
    var addr0=(pa&&pc&&pa.toLowerCase().indexOf(', '+pc.toLowerCase())<0)?pa+', '+pc:pa; inp.value=addr0;
    inp.setAttribute('data-f',q.key+':addr');     // render() gives focus and the caret back (the phone keyboard stays open)
    // A combobox (2026-09-29): the suggestions are one listbox hanging from the box; the focus stays in the box,
    // the arrows move a highlight (aria-activedescendant), Enter takes the highlighted row.
    inp.setAttribute('role','combobox'); inp.setAttribute('aria-autocomplete','list'); inp.setAttribute('aria-expanded','false'); inp.setAttribute('aria-controls',lid);
    list.id=lid; list.setAttribute('role','listbox'); list.setAttribute('aria-label','Address suggestions');
    hint.setAttribute('role','status'); sr.appendChild(inp); sr.appendChild(list); sr.appendChild(hint);
    // "Use my location" sits next to the box (Fred, 2026-10-21, Trello 1Mej1zDX). The button is rebuilt on every render
    // and dropped into this slot; the box and the map stay the ones built here.
    var arow=el('div','arow'), slot=el('div','aslot'); arow.appendChild(sr); arow.appendChild(slot);
    wrap.appendChild(arow); wrap.appendChild(box);
    // S.seq: only the newest search or pick may act. S.for: the text the list on screen was found for. S.hi: the highlighted row.
    var S={tok:null,t:0,seq:0,for:null,hi:-1}, say=function(t){ hint.textContent=t };
    var shut=function(){ list.textContent=''; S.hi=-1; inp.setAttribute('aria-expanded','false'); inp.removeAttribute('aria-activedescendant') };
    var hi=function(i){ var rs=list.children; S.hi=i;
      for(var j=0;j<rs.length;j++){ rs[j].classList.toggle('on',j===i); rs[j].setAttribute('aria-selected',j===i?'true':'false') }
      if(rs[i]) inp.setAttribute('aria-activedescendant',rs[i].id); else inp.removeAttribute('aria-activedescendant') };
    // Every new search, pick, clear or hand pin goes through bump(): the pending search is cancelled, any
    // reply still on its way is dropped, and an address lookup stops holding Submit.
    var bump=function(){ clearTimeout(S.t); S.seq++; if(M&&M.picking){ M.picking=false; counts() } return S.seq };
    var cancel=function(){ bump(); shut(); S.for=null; if(/^Finding that address/.test(hint.textContent)) say('') };
    var pick=function(pp){
      var my=bump(), pl=pp.toPlace(); S.tok=null; S.for=null;     // Place Details ends the Places session
      M.picking=true; counts(); say('Finding that address...');
      setTimeout(function(){ if(my===S.seq&&M.picking){ bump(); say('Could not open that address. Try again, or move the map by hand.') } },15000);
      pl.fetchFields({fields:['location','formattedAddress']}).then(function(){
        if(my!==S.seq) return; M.picking=false; shut();
        var ll=pl.location; if(!ll){ counts(); say('Could not find that address on the map. Move the map by hand.'); return }
        if(pl.formattedAddress) inp.value=pl.formattedAddress;
        try{ inp.blur() }catch(e){}                   // close the phone keyboard so the pin is in view
        map.panTo(ll); map.setZoom(20); mk.setPosition(ll); mk.setMap(map); put(ll);
        say('Pin placed at that address. Drag it to the exact spot.');
      }).catch(function(){ if(my!==S.seq) return; M.picking=false; counts(); say('Could not open that address. Try again, or move the map by hand.') });
    };
    // auto: Enter was pressed before this text had its own list, so take the first answer for THIS text.
    var find=function(txt,auto){
      var my=bump();
      google.maps.importLibrary('places').then(function(lib){
        if(!S.tok) S.tok=new lib.AutocompleteSessionToken();
        var req={input:txt,sessionToken:S.tok,includedRegionCodes:['us']};
        if(home) req.locationBias={center:home,radius:50000};
        return lib.AutocompleteSuggestion.fetchAutocompleteSuggestions(req);
      }).then(function(r){
        if(my!==S.seq) return; shut();
        var sg=((r&&r.suggestions)||[]).map(function(s){ return s.placePrediction }).filter(Boolean).slice(0,5);
        if(!sg.length){ say('No address found. Try the number, the street and the city.'); return }
        if(auto){ pick(sg[0]); return }
        S.for=txt; say('');
        sg.forEach(function(pp,i){
          var b=el('button','asug'); b.type='button'; b.id=lid+'-'+i; b.tabIndex=-1; b.setAttribute('role','option'); b.setAttribute('aria-selected','false');
          b.appendChild(el('span','m',pp.mainText?pp.mainText.text:pp.text.text));
          if(pp.secondaryText) b.appendChild(el('span','s',pp.secondaryText.text));
          // Pressing a row leaves the focus (and the phone keyboard) in the box, so the blur below never closes the list first.
          b.onpointerdown=b.onmousedown=function(ev){ ev.preventDefault() };
          b.onmouseenter=function(){ hi(i) };
          b.onclick=function(){ pick(pp) }; list.appendChild(b);
        });
        inp.setAttribute('aria-expanded','true');
      }).catch(function(){ if(my!==S.seq) return; shut(); say('Address search is not available right now. Move the map by hand.') });
    };
    inp.oninput=function(){
      clearTimeout(S.t); var txt=inp.value.trim();
      if(txt.length<3){ bump(); shut(); S.for=null; say(''); return }
      S.t=setTimeout(function(){ find(txt) },350);
    };
    // Enter takes the highlighted row, else the first, of a list found for the text in the box NOW, never one left from
    // earlier text. The arrows move the highlight and wrap around.
    inp.onkeydown=function(e){
      var rs=list.children, n=rs.length;
      if(e.key==='Escape'){ bump(); shut(); S.for=null; return }
      if((e.key==='ArrowDown'||e.key==='ArrowUp')&&n){ e.preventDefault(); hi(e.key==='ArrowDown'?(S.hi+1)%n:(S.hi<=0?n-1:S.hi-1)); return }
      if(e.key!=='Enter') return; e.preventDefault();
      var txt=inp.value.trim(); if(txt.length<3) return;
      if(n&&S.for===txt){ (rs[S.hi]||rs[0]).click(); return }
      if(txt===addr0&&A[q.key]) return;     // the untouched address never moves a pin already placed (a placed pin wins)
      find(txt,true);
    };
    // The list lies over the map, so leaving the box (a tap outside, Tab) closes it like Escape; a lookup already
    // running is left to finish. Checked a tick later: render() moves this box into the new card and gives the focus back.
    inp.onblur=function(){ setTimeout(function(){ if(document.activeElement===inp) return; if(M&&M.picking) shut(); else { bump(); shut(); S.for=null } },0) };
    M=MAPS[q.key]={box:box,wrap:wrap,slot:slot,map:map,mk:mk,at:at,cancel:cancel,picking:false};
  }
  // A pin set another way (Use my location, a restored draft) moves the marker and brings it into view.
  if(at!==M.at){ M.at=at; if(pos){ M.mk.setPosition(pos); M.mk.setMap(M.map); M.map.panTo(pos); if(M.map.getZoom()<19) M.map.setZoom(20) } else M.mk.setMap(null) }
  return M.wrap;
}

var NID=0;
function toggle(q,value,text,cls,cur){
  var b=el('button','opt'+(cls?' '+cls:'')); b.type='button'; b.setAttribute('data-f',q.key+'='+value);
  var on=cur===value; b.setAttribute('aria-pressed',on?'true':'false');
  var dot=el('span','dot'); dot.setAttribute('aria-hidden','true'); if(on) dot.innerHTML=IC.check;
  b.appendChild(dot); b.appendChild(el('span','',text));
  b.onclick=function(){ if(A[q.key]!==value) setA(q.key,value) };
  return b;
}
function hint(w){ if(!w||!HHMM.test(w.open||'')||!HHMM.test(w.close||'')) return ''; return w.open===w.close?'Any time':(w.close<w.open?'Overnight, closes '+hrs12(w.close)+' the next day':'') }
function hrs12(t){var h=Number(t.slice(0,2)),mi=t.slice(3);return (h%12||12)+':'+mi+' '+(h<12?'AM':'PM')}

// The numbers of a stored "48 x 24 x 36 in" (or of an older draft typed like 23"x17"x16"), one per box; '' for an empty box.
function dimParts(v,n){
  var out=[],i; for(i=0;i<n;i++) out.push('');
  if(typeof v!=='string') return out;
  var m=v.trim().replace(/\s*(in|inch|inches)\.?\s*$/i,'').split(/\s*[x×*]\s*/i);
  if(m.length!==n) return out;
  for(i=0;i<n;i++){ var p=m[i].replace(/\s*("|in|inch|inches|”|″)\.?\s*$/i,''); if(p==='?') p=''; else if(!/^\d+(\.\d+)?$/.test(p)) return out.map(function(){return ''}); out[i]=p }
  return out;
}

function field(q){
  var d=el('div','q'), id='f'+(++NID); d.setAttribute('data-q',q.key);
  var lab=el('label'); lab.id=id+'l'; lab.textContent=qname(q);
  var pc=cond(q.show_if), pq=pc&&findQ(pc.k), oneOf=!!(pq&&pq.needs&&Object.keys(pq.needs).some(function(o){ return pq.needs[o].indexOf(q.key)>=0 }));
  if(q.optional&&!oneOf){ lab.appendChild(document.createTextNode(' ')); lab.appendChild(el('span','tag','(optional)')) }
  d.appendChild(lab);
  // Version 3: an (i) beside the label opens a short hint under it (the question's "info"). The open state lives in INFO, so
  // a redraw (a photo landing, another answer) never closes it. Beside the label, never inside it (a label holds one control).
  if(typeof q.info==='string'&&q.info.trim()){
    d.classList.add('hi');
    var hn=el('div','qi',q.info.trim()); hn.id=id+'i'; hn.hidden=!INFO[q.key];
    var ib=el('button','ib'); ib.type='button'; ib.setAttribute('aria-label','More about this question'); ib.setAttribute('aria-controls',hn.id);
    ib.setAttribute('aria-expanded',INFO[q.key]?'true':'false'); ib.setAttribute('data-f',q.key+':info'); ib.appendChild(el('span','','i'));
    ib.onclick=function(){ INFO[q.key]=!INFO[q.key]; hn.hidden=!INFO[q.key]; ib.setAttribute('aria-expanded',INFO[q.key]?'true':'false') };
    d.appendChild(ib); d.appendChild(hn);
  }
  var t=q.type, v=A[q.key];
  if(ERR[q.key]) d.appendChild(errBox(ERR[q.key],function(){delete ERR[q.key];render()}));
  if(CUT[q.key]) d.appendChild(errBox(CUT[q.key],function(){delete CUT[q.key];render()}));
  if(t==='yes_no'){
    var w=el('div','yn'); w.setAttribute('role','group'); w.setAttribute('aria-labelledby',lab.id);
    w.appendChild(toggle(q,'yes','Yes','',v)); w.appendChild(toggle(q,'no','No','',v));
    d.appendChild(w);
  } else if(t==='choice'){
    var w2=el('div','opts'); w2.setAttribute('role','group'); w2.setAttribute('aria-labelledby',lab.id);
    (q.options||[]).forEach(function(o){ w2.appendChild(toggle(q,o,o,'',v)) });
    d.appendChild(w2);
  } else if(t==='number'){
    var mn=typeof q.min==='number'?q.min:0, mx=typeof q.max==='number'?q.max:null;
    var n=el('input'); n.type='number'; n.id=id; lab.htmlFor=id; n.inputMode='numeric'; n.step='1'; n.min=String(mn); if(mx!=null) n.max=String(mx);
    n.setAttribute('data-f',q.key); n.value=(v==null?'':v); n.addEventListener('wheel',function(){ if(document.activeElement===n) n.blur() },{passive:true});
    if(mx==null||mx<=100){
      // Small counts get - and + buttons: no keyboard needed on a phone. From empty, - answers the
      // lowest value (0: none) and + answers one.
      var st=el('div','step'); st.setAttribute('role','group'); st.setAttribute('aria-labelledby',lab.id);
      var minus=el('button','','−'); minus.type='button'; minus.setAttribute('aria-label','One less'); minus.setAttribute('data-f',q.key+':-');
      var plus=el('button','','+'); plus.type='button'; plus.setAttribute('aria-label','One more'); plus.setAttribute('data-f',q.key+':+');
      var num=function(){ return (n.value===''||isNaN(Number(n.value)))?null:Number(n.value) };
      var sync=function(){ var c0=num(); minus.setAttribute('aria-disabled',(c0!=null&&c0<=mn)?'true':'false'); plus.setAttribute('aria-disabled',(mx!=null&&c0!=null&&c0>=mx)?'true':'false') };
      minus.onclick=function(){ var c0=num(); if(c0==null) setA(q.key,mn); else if(c0>mn) setA(q.key,c0-1) };
      plus.onclick=function(){ var c0=num(), nx=(c0==null)?Math.max(mn,1):c0+1; if(mx==null||nx<=mx) setA(q.key,nx) };
      n.onchange=function(){ typed(q.key,n.value===''?'':Number(n.value)); sync() };
      sync();
      st.appendChild(minus); st.appendChild(n); st.appendChild(plus); d.appendChild(st);
    } else {
      n.onchange=function(){ typed(q.key,n.value===''?'':Number(n.value)) };
      d.appendChild(n);
    }
  } else if(t==='text'&&Array.isArray(q.dims)&&q.dims.length){
    // One answer typed in several number boxes (Fred, 2026-12-18: "3 fields of L x W x H ... inches"). It is stored as ONE
    // line, "48 x 24 x 36 in" (a box left empty is "?"), so the server, the office's pages and the size lookup read it as
    // the typed text it replaces. An older draft typed as free text fills the boxes only when it reads as exactly that
    // many numbers with x between them; otherwise it stays as typed until the person fills a box.
    var un=typeof q.unit==='string'?q.unit:'', dn=q.dims.length, parts=dimParts(v,dn);
    var dw=el('div','dims'); dw.setAttribute('role','group'); dw.setAttribute('aria-labelledby',lab.id);
    q.dims.forEach(function(name,i){
      var c=el('label','dim'); c.appendChild(el('span','dl',String(name)));
      var bx=el('span','db'), xi=el('input'); xi.type='text'; xi.inputMode='decimal'; xi.autocomplete='off'; xi.maxLength=6; xi.setAttribute('enterkeyhint','next'); xi.setAttribute('data-f',q.key+':d'+i); xi.value=parts[i];
      xi.oninput=function(){
        var raw=xi.value.replace(',','.').replace(/[^0-9.]/g,''), dot=raw.indexOf('.'); if(dot>=0) raw=raw.slice(0,dot+1)+raw.slice(dot+1).replace(/\./g,'');
        if(raw!==xi.value) xi.value=raw;
        parts[i]=raw.replace(/\.$/,'');
        var some=parts.some(function(p){return p!==''});
        if(some) A[q.key]=parts.map(function(p){return p===''?'?':p}).join(' x ')+(un?' '+un:''); else delete A[q.key];
        save(); counts();
      };
      bx.appendChild(xi); if(un) bx.appendChild(el('span','du',un)); c.appendChild(bx); dw.appendChild(c);
    });
    d.appendChild(dw);
  } else if(t==='text'&&q.single_line){
    var x1=el('input'); x1.type='text'; x1.autocomplete='off'; x1.setAttribute('enterkeyhint','next'); x1.id=id; lab.htmlFor=id; x1.setAttribute('data-f',q.key); x1.value=(v==null?'':v); if(typeof q.max_chars==='number') x1.maxLength=q.max_chars;
    x1.oninput=function(){A[q.key]=x1.value;save();counts()}; x1.onblur=function(){typed(q.key,x1.value)}; d.appendChild(x1);
  } else if(t==='text'){
    var x=el('textarea'); x.id=id; lab.htmlFor=id; x.setAttribute('data-f',q.key); x.maxLength=4000; x.value=(v==null?'':v);
    x.oninput=function(){A[q.key]=x.value;save();counts()}; x.onblur=function(){typed(q.key,x.value)}; d.appendChild(x);
  } else if(t==='weekly_hours'){
    var cur2=(v&&typeof v==='object'&&!Array.isArray(v))?v:{};
    // A newly ticked day copies the hours of the first day already ticked, so Mon to Fri is five taps.
    var tpl=function(){ for(var i=0;i<DAYS.length;i++){ var w0=cur2[DAYS[i]]; if(w0) return {open:w0.open,close:w0.close} } return {open:'08:00',close:'17:00'} };
    var commit=function(){ setA(q.key, Object.keys(cur2).length?cur2:'') };
    var dz=el('div','days'); dz.setAttribute('role','group'); dz.setAttribute('aria-labelledby',lab.id);
    DAYS.forEach(function(day){
      var b=el('button','day',DAYN[day]); b.type='button'; b.setAttribute('data-f',q.key+':'+day);
      b.setAttribute('aria-pressed',cur2[day]?'true':'false');
      b.onclick=function(){ if(cur2[day]) delete cur2[day]; else cur2[day]=tpl(); commit() };
      dz.appendChild(b);
    });
    d.appendChild(dz);
    var on=DAYS.filter(function(day){return !!cur2[day]});
    if(on.length){
      var hl=el('div','hl'), hh=el('div','hh'); hh.setAttribute('aria-hidden','true');
      hh.appendChild(el('span','','Day')); hh.appendChild(el('span','','Opens')); hh.appendChild(el('span')); hh.appendChild(el('span','','Closes'));
      hl.appendChild(hh);
      on.forEach(function(day){
        var row=el('div','hr'), w1=cur2[day];
        row.appendChild(el('span','dn',DAYN[day]));
        var o=el('input'); o.type='time'; o.value=w1.open||''; o.setAttribute('aria-label',DAYN[day]+' opens'); o.setAttribute('data-f',q.key+':'+day+':o');
        var c=el('input'); c.type='time'; c.value=w1.close||''; c.setAttribute('aria-label',DAYN[day]+' closes'); c.setAttribute('data-f',q.key+':'+day+':c');
        var rh=el('span','rh');
        // A time edit saves in place: rebuilding on every segment put the caret back on the hour and
        // turned a typed 09:30 into 00:00. Only the hint under the row changes.
        o.onchange=c.onchange=function(){ if(!cur2[day]) return; cur2[day]={open:o.value,close:c.value}; A[q.key]=cur2; save(); counts(); rh.textContent=hint(cur2[day]) };
        row.appendChild(o); row.appendChild(el('span','to','to')); row.appendChild(c);
        rh.textContent=hint(w1); row.appendChild(rh);
        hl.appendChild(row);
      });
      d.appendChild(hl);
    }
    var ch=el('div','chips');
    var all=el('button','chip','Every day'); all.type='button'; all.setAttribute('data-f',q.key+':all');
    all.onclick=function(){ var t0=tpl(); DAYS.forEach(function(day){ if(!cur2[day]) cur2[day]={open:t0.open,close:t0.close} }); commit() };
    var any=el('button','chip','Open 24 hours'); any.type='button'; any.setAttribute('data-f',q.key+':any');
    any.onclick=function(){ var ds=on.length?on:DAYS; ds.forEach(function(day){ cur2[day]={open:'00:00',close:'00:00'} }); commit() };
    if(on.length<7) ch.appendChild(all);
    ch.appendChild(any); d.appendChild(ch);
    d.appendChild(el('div','note','Tap the days we can come, then set the times. A closing time earlier than the opening time means overnight.'));
  } else if(t==='gps_pin'){
    var pinned=v&&v.lat!=null, G=GEO[q.key]||{};
    if(G.err) d.appendChild(errBox(G.err,function(){ delete GEO[q.key].err; render() }));
    var mw=mapFor(q,v), MM=(mw&&MAPS[q.key]&&MAPS[q.key].wrap===mw)?MAPS[q.key]:null;
    var b3=el('button','act'); b3.type='button'; b3.setAttribute('data-f',q.key+':gps'); b3.setAttribute('aria-describedby',lab.id); b3.innerHTML=IC.pin;
    b3.appendChild(el('span','',G.busy?'Finding your spot...':(pinned?'Use my location again':'Use my location'))); b3.disabled=!!G.busy;
    var out=el('div','pin'+(pinned&&!G.busy?' set':(G.busy||!MM?'':' ask'))); out.setAttribute('role','status');
    out.textContent=G.busy?'Finding your spot...':(pinned?('Pinned at '+Number(v.lat).toFixed(6)+', '+Number(v.lng).toFixed(6)):(mw?'Tap the map where it is, then drag the pin to the exact spot. Or stand next to it and use your location.':'Stand next to it, then tap.'));
    var gst=el('div','gst');
    gst.textContent=G.busy?(G.acc!=null?'Accurate to about '+G.acc+' m so far.':''):((pinned&&v.accuracy_m)?'Accurate to about '+v.accuracy_m+' m.':'');
    // The first fix outdoors is often a rough cell or Wi-Fi position. Listen for up to 20 seconds, keep
    // the most precise fix, and stop early once it is within 15 m. The state lives in GEO, so a redraw
    // (a photo finishing, another answer) keeps "Finding your spot..." and any error on screen.
    b3.onclick=function(){
      if(MAPS[q.key]&&MAPS[q.key].cancel) MAPS[q.key].cancel();
      if(!navigator.geolocation){ GEO[q.key]={err:'This phone or browser will not share a location.'}; render(); return }
      var st={busy:true,acc:null}, best=null, done=false, wid=null, tm=null; GEO[q.key]=st;
      var stop=function(){ done=true; if(wid!=null) navigator.geolocation.clearWatch(wid); clearTimeout(tm); st.busy=false };
      st.stop=stop;
      var finish=function(){
        if(done) return; stop();
        if(DONE) return;
        if(best){ delete GEO[q.key]; A[q.key]={lat:best.latitude,lng:best.longitude,accuracy_m:Math.round(best.accuracy||0)}; save(); afterPress(render) }
        else { st.err='Could not find this spot. Step outside if you can, then tap again.'; afterPress(render) }
      };
      wid=navigator.geolocation.watchPosition(function(p){
        if(done) return;
        if(!best||p.coords.accuracy<best.accuracy) best={latitude:p.coords.latitude,longitude:p.coords.longitude,accuracy:p.coords.accuracy};
        st.acc=Math.round(best.accuracy); afterPress(render);
        if(best.accuracy<=15) finish();
      },function(e){
        if(done||best) return; stop(); if(DONE) return;
        st.err=(e&&e.code===1)?'This page is not allowed to use your location. Allow location for this page in your browser or phone settings, then tap again.':'Could not find this spot. Step outside if you can, then tap again.';
        afterPress(render);
      },{enableHighAccuracy:true,maximumAge:0,timeout:20000});
      tm=setTimeout(finish,20000);
      render();
    };
    // With a map: the instruction above the address box, in red until the pin is placed, and the button beside the box
    // (Fred, 2026-10-21). Without one (no key, a refused key): the button and the line as before.
    if(MM){ out.classList.add('top'); d.appendChild(out); MM.slot.textContent=''; MM.slot.appendChild(b3); d.appendChild(mw); d.appendChild(gst) }
    else { if(mw) d.appendChild(mw); d.appendChild(b3); d.appendChild(out); d.appendChild(gst) }
  } else if(t==='photos'){
    var list=Array.isArray(v)?v:[];
    var pend=PEND[q.key]||0;
    // A per-question limit (the question's max_photos; Fred 2026-09-29: "up to 3 pictures for the Alarm"). intake-submit
    // refuses one more with 429; the page never offers it: the button goes at the limit and a pick is cut to the room left.
    var max=(typeof q.max_photos==='number'&&q.max_photos>0)?Math.floor(q.max_photos):0;
    var room=function(){ return max?max-(Array.isArray(A[q.key])?A[q.key].length:0)-(PEND[q.key]||0):Infinity };
    var pick=function(inp){ return function(){ var fs=[].slice.call(inp.files||[]); inp.value=''; if(SENDING) return; var r=room();
      if(fs.length>r){ var n=fs.length-Math.max(0,r); fs=fs.slice(0,Math.max(0,r)); CUT[q.key]='This question takes at most '+max+' photos, so '+n+(n>1?' photos were':' photo was')+' not added.'; if(!fs.length) render() }
      fs.forEach(function(file){keepPhoto(q.key,file)}) } };
    var mk=function(cam){ var i=el('input'); i.type='file'; i.accept='image/*'; if(cam) i.setAttribute('capture','environment'); else i.multiple=room()>1; i.className='hide'; i.setAttribute('aria-hidden','true'); i.tabIndex=-1; i.onchange=pick(i); return i };
    if(room()>0){
      var ci=mk(true), f=mk(false), row=el('div','opts');
      var cb=el('button','act cam'); cb.type='button'; cb.setAttribute('data-f',q.key+':cam'); cb.setAttribute('aria-describedby',lab.id); cb.innerHTML=IC.cam; cb.appendChild(el('span','',list.length?'Take another photo':'Take a photo')); cb.onclick=function(){ci.click()};
      var fb=el('button','act'); fb.type='button'; fb.setAttribute('data-f',q.key+':ph'); fb.setAttribute('aria-describedby',lab.id); fb.innerHTML=IC.img; fb.appendChild(el('span','',list.length?'Choose more photos':'Choose photos')); fb.onclick=function(){f.click()};
      row.appendChild(cb); row.appendChild(fb); d.appendChild(row); d.appendChild(ci); d.appendChild(f);
    }
    if(list.length||pend){
      var g=el('div','ph');
      for(var k=0;k<pend;k++){ var pw=el('div','pi'); pw.appendChild(el('div','t send',NOLOCAL?'Sending...':'Saving...')); g.appendChild(pw) }
      list.forEach(function(p,i){
        var tl=el('div','t');
        // The preview is a blob: URL that dies when the page reloads; the photo itself is safe on the
        // server. Show a plain "Photo N saved" tile instead of a broken image.
        // #220: a photo still on the phone (lid, no path) draws from IndexedDB, so its picture survives a reload. A small
        // badge ON the picture says where it is ("Saved on this phone" / "Sent"); on the picture so Fred's D1 layout (the
        // comment box right under its photo, 2026-09-29) does not move.
        var local=!!(p&&typeof p==='object'&&p.lid&&!p.path), ps=local?PV[p.lid]:(p&&p.preview);
        var badge=(p&&typeof p==='object'&&(p.lid||p.path))?el('div','st'+(local?'':' ok'),local?'Saved on this phone':'Sent'):null;
        var gone=function(){ tl.innerHTML=''; tl.textContent='Photo '+(i+1)+' saved'; if(badge) tl.appendChild(badge); if(p&&p.preview){ delete p.preview; save() } };
        if(ps){ var im=el('img'); im.alt='Photo '+(i+1); im.onerror=gone; im.src=ps; tl.appendChild(im) }
        else if(local){ tl.textContent=PVL[p.lid]===-1?'This photo is no longer on this phone':'Photo '+(i+1); pvLoad(p.lid) }
        else gone();
        if(badge&&!badge.parentNode) tl.appendChild(badge);
        var it=el('div','pi'); it.appendChild(tl);
        var id=pid(p);
        if(id&&RMB[id]){ tl.classList.add('rmg'); it.appendChild(el('div','note','Removing...')) }
        else if(id&&RMQ[id]){
          // Remove asks first, inside the card (never a browser dialog): Keep, or Remove.
          var cq=el('div','rmq'); cq.setAttribute('role','group'); cq.setAttribute('aria-label','Remove photo '+(i+1)+'?');
          cq.appendChild(el('div','','Remove this photo?'));
          var crow=el('div','row'), keep=el('button','no','Keep'), yes=el('button','go','Remove');
          keep.type='button'; yes.type='button'; keep.setAttribute('data-f',q.key+':rmno:'+i); yes.setAttribute('data-f',q.key+':rmyes:'+i);
          keep.onclick=function(){ delete RMQ[id]; render(); var b0=byAttr('data-f',q.key+':rm:'+i); if(b0) try{ b0.focus({preventScroll:true}) }catch(e){} };
          yes.onclick=function(){ removePhoto(q.key,p) };
          crow.appendChild(keep); crow.appendChild(yes); cq.appendChild(crow); it.appendChild(cq);
        } else {
          // Remove (Fred, 2026-09-30): a photo attached before submit can be taken off the form; its place is freed.
          if(id&&!SENDING){ var rb=el('button','prm'); rb.type='button'; rb.setAttribute('aria-label','Remove photo '+(i+1)); rb.setAttribute('data-f',q.key+':rm:'+i); rb.innerHTML='<span>'+IC.trash+'</span>';
            rb.onclick=function(){ RMQ[id]=1; render(); var k0=byAttr('data-f',q.key+':rmno:'+i); if(k0) try{ k0.focus({preventScroll:true}) }catch(e){} }; it.appendChild(rb) }
          // The collector's comment on this photo (Fred, 2026-09-29: "When uploading a photo we need to also have a comment
          // for the photo"). One line: Enter is blocked; a pasted line break, tab or other control character becomes a space. Kept in the draft on the
          // photo; sent at Submit as notes; intake-submit stores it in photo_links.caption.
          // On a version 3 form the box is the explanation, required ("What does this photo show?"): red after a Submit that
          // found it empty, until it has text.
          if(p&&typeof p==='object'){ var nr=noteReq(), cm=el('textarea','pcm'); cm.rows=2; cm.maxLength=300; cm.placeholder=nr?'What does this photo show?':'Comment (optional)'; cm.setAttribute('aria-label',(nr?'Explanation for photo ':'Comment for photo ')+(i+1)); cm.setAttribute('data-f',q.key+':note:'+i); cm.value=typeof p.note==='string'?p.note:'';
            if(nr){ cm.setAttribute('aria-required','true'); if(NOTE_BAD&&!cm.value.trim()){ cm.classList.add('bad'); cm.setAttribute('aria-invalid','true') } }
            cm.onkeydown=function(e){ if(e.key==='Enter') e.preventDefault() }; cm.oninput=function(){ var t=cm.value; if(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(t)){ t=t.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g,' '); cm.value=t } p.note=t; save(); if(nr){ if(t.trim()){ cm.classList.remove('bad'); cm.removeAttribute('aria-invalid') } counts() } }; it.appendChild(cm) }
        }
        g.appendChild(it);
      });
      d.appendChild(g);
    }
    d.appendChild(el('div','note'+(list.length?' ok':''),list.length?(list.length+' photo'+(list.length>1?'s':'')+' attached'):'No photos yet.'));
    if(NOLOCAL) d.appendChild(el('div','note','This phone cannot keep photos, so each one is sent right away.'));
  }
  return d;
}

// #220: keep a picked photo on the phone. Its bytes go to IndexedDB first; only then does the draft name it, so a photo the
// phone could not store never looks attached. A phone that cannot keep it (no IndexedDB, private mode, full) sends it at
// once, as before, and from then on every photo of this page.
function fileBuf(f){ if(f.arrayBuffer) return f.arrayBuffer(); return new Promise(function(res,rej){ var r=new FileReader(); r.onload=function(){ res(r.result) }; r.onerror=function(){ rej(r.error) }; r.readAsArrayBuffer(f) }) }
function keepPhoto(key,file){
  if(NOLOCAL) return up(key,file);
  busy++; PEND[key]=(PEND[key]||0)+1; render();
  var lid='p'+Date.now().toString(36)+Math.random().toString(36).slice(2,7), t=file.type||'image/jpeg';
  fileBuf(file).then(function(b){ return idbPut(TOKEN+'|'+lid,{b:b,t:t}) }).then(function(){
    var cur=Array.isArray(A[key])?A[key]:[]; cur.push({lid:lid,t:t}); A[key]=cur; delete ERR[key];
    try{ PV[lid]=URL.createObjectURL(file) }catch(e){} save(); return 'kept';
  },function(){ NOLOCAL=true; return 'send' }).then(function(x){
    busy--; PEND[key]=Math.max(0,(PEND[key]||0)-1);
    if(x==='send') up(key,file); else afterPress(render);
  });
}
function pvLoad(lid){
  if(PVL[lid]) return; PVL[lid]=1;
  idbGet(TOKEN+'|'+lid).then(function(rec){ if(rec&&rec.b){ PV[lid]=URL.createObjectURL(new Blob([rec.b],{type:rec.t||'image/jpeg'})) } else PVL[lid]=-1; afterPress(render) },
    function(){ PVL[lid]=-1; afterPress(render) });
}
// #220: send one photo that waits on the phone: a slot (upload), the bytes (PUT), the link (attach). Each step is saved on the
// entry, so a retry starts where the last try stopped. A slot is reused while its signed URL lives (2 h; 90 min to be safe).
function sendOne(key,p){
  var old=p.up&&!p.up.put&&!(p.up.at&&Date.now()-p.up.at<90*60*1000);
  var s=Promise.resolve();
  if(!p.up||old) s=s.then(function(){ return api({op:'upload',content_type:p.t||'image/jpeg'}).then(function(r){
    if(!r.ok) throw plain(r.message||'The photo was not accepted. Try again.');
    p.up={path:r.path,url:r.signed_url,at:Date.now()}; save() }) });
  return s.then(function(){
    if(p.up.put) return;
    return idbGet(TOKEN+'|'+p.lid).then(function(rec){
      if(!rec||!rec.b) throw plain('A photo is no longer on this phone. Remove it or take it again, then submit.');
      var ty=rec.t||p.t||'image/jpeg';
      return fetch(p.up.url,{method:'PUT',headers:{'Content-Type':ty},body:new Blob([rec.b],{type:ty})}).then(function(x){
        if(x.ok){ p.up.put=true; save(); return }
        // stored by an earlier try whose answer was lost: the bucket answers Duplicate
        return x.text().then(function(tx){ if((x.status===400||x.status===409)&&/Duplicate|already exists/i.test(tx)){ p.up.put=true; save(); return } throw new Error('put '+x.status) });
      });
    });
  }).then(function(){
    return api({op:'attach',path:p.up.path,role:key,content_type:p.t||'image/jpeg'}).then(function(a){
      if(!a.ok) throw plain(a.message||'Could not attach the photo. Try again.');
      p.path=p.up.path; delete p.up; save();
    });
  });
}

// Upload is three hops: ask for a signed URL, PUT the bytes, then tell the server to
// link it. Only a path the server issued is ever stored in the answer.
function plain(m){ var e=new Error(m); e.plain=true; return e }
function up(key,file){
  busy++; PEND[key]=(PEND[key]||0)+1;
  var fm=document.getElementById('fmsg'); if(CF&&fm){ fm.innerHTML=''; CF=null }
  render();
  api({op:'upload',content_type:file.type||'image/jpeg'}).then(function(r){
    if(!r.ok) throw plain(r.message||'The photo was not accepted. Try again.');
    return fetch(r.signed_url,{method:'PUT',headers:{'Content-Type':file.type||'image/jpeg'},body:file}).then(function(p){
      if(!p.ok) throw plain('The photo did not upload. Try again.');
      return api({op:'attach',path:r.path,role:key,content_type:file.type||'image/jpeg'}).then(function(a){
        if(!a.ok) throw plain(a.message||'Could not attach the photo. Try again.');
        var cur=Array.isArray(A[key])?A[key]:[];
        cur.push({path:r.path,preview:URL.createObjectURL(file)});
        A[key]=cur; delete ERR[key]; save();
      });
    });
  }).catch(function(e){ ERR[key]=(e&&e.plain&&e.message)?e.message:'The photo did not upload. Check your signal and try again.' })
    .then(function(){ busy--; PEND[key]=Math.max(0,(PEND[key]||0)-1); afterPress(render) });
}
// Remove: intake-submit takes the photo off the form before submit (its link soft-deleted; the file is kept). The photo leaves the answer and
// the draft only once the server says so ("removed", or "already gone"), so a dropped connection never loses a photo that is
// still on the form. Submit waits while a Remove is on its way.
function removePhoto(key,p){
  if(SENDING||DONE||!p||!pid(p)) return;
  // #220: a photo still on the phone was never sent: it leaves the draft and the phone, with no call.
  if(!p.path){
    var rest=(Array.isArray(A[key])?A[key]:[]).filter(function(x){ return !(x&&typeof x==='object'&&x.lid===p.lid) });
    if(rest.length) A[key]=rest; else delete A[key];
    delete RMQ[p.lid]; delete ERR[key];
    try{ if(PV[p.lid]) URL.revokeObjectURL(PV[p.lid]) }catch(e){} delete PV[p.lid]; delete PVL[p.lid];
    idbDel(TOKEN+'|'+p.lid); save(); render(); return;
  }
  delete RMQ[p.path]; RMB[p.path]=1; RMV++; delete ERR[key]; render();
  api({op:'remove',path:p.path}).then(function(r){
    if(!r.ok) throw plain(r.message||'Could not remove the photo. Try again.');
    var cur=(Array.isArray(A[key])?A[key]:[]).filter(function(x){ return !(x&&typeof x==='object'&&x.path===p.path) });
    if(cur.length) A[key]=cur; else delete A[key];
    try{ if(p.preview) URL.revokeObjectURL(p.preview) }catch(e){}
    if(p.lid){ try{ if(PV[p.lid]) URL.revokeObjectURL(PV[p.lid]) }catch(e){} delete PV[p.lid]; idbDel(TOKEN+'|'+p.lid) }
    save();
  }).catch(function(e){ ERR[key]=(e&&e.plain&&e.message)?e.message:'Could not remove the photo. Check your signal and try again.' })
    .then(function(){ delete RMB[p.path]; RMV=Math.max(0,RMV-1); afterPress(render) });
}

function submit(sure){
  var wEl=document.getElementById('who'), who=(wEl.value||'').trim(), we=document.getElementById('whoerr');
  if(!who){
    we.innerHTML=''; we.appendChild(errBox('Put your name so the office knows who collected this.',function(){we.innerHTML=''}));
    glide(wEl); wEl.setAttribute('aria-invalid','true'); wEl.focus({preventScroll:true}); return
  }
  we.innerHTML='';
  var fm=document.getElementById('fmsg'); fm.innerHTML=''; CF=null; NT=null;
  if(busy>0||RMV>0||geoBusy()){ var wb=show(waitText(geoBusy())); WAIT=wb&&wb.querySelector('span'); return }
  // Version 3: every photo sent needs its explanation (intake-submit v22 refuses the same). NOTE_BAD keeps the boxes red
  // through every redraw; counts() keeps the panel's number right and clears both at 0.
  if(noteReq()){ var ux=unexplained(); if(ux.length){ NOTE_BAD=true; render(); showNotes(ux); return } }
  if(LEFT>0&&!sure){
    var box=el('div','cf'); box.setAttribute('role','alert');
    CF=el('div','',cfText()); box.appendChild(CF);
    var row=el('div','row'), keep=el('button','no','Keep answering'), go=el('button','go','Submit anyway');
    keep.type='button'; go.type='button';
    keep.onclick=function(){ fm.innerHTML=''; CF=null; goBlank() };
    go.onclick=function(){ fm.innerHTML=''; CF=null; submit(true) };
    row.appendChild(keep); row.appendChild(go); box.appendChild(row); fm.appendChild(box);
    try{ box.scrollIntoView({block:'nearest'}) }catch(e){}
    return
  }
  // Send only answers to questions the collector can SEE now. A follow-up keeps what was typed into it
  // when its parent changes (a lock-box code typed, then "How do we get in?" switched to Key); that
  // leftover must not reach the immutable record. The office compare and accept refuse it too.
  var req={}, shownQs=[];
  (F.requested||[]).forEach(function(k){req[k]=1});
  ((F.form||{}).sections||[]).forEach(function(s){ (s.questions||[]).forEach(function(q){
    if(!q||typeof q!=='object'||!req[q.key]||!visible(q)||!(q.key in A)) return;
    shownQs.push(q);
  }) });
  // #220: first the photos waiting on the phone, one at a time and in the form's order; then the answers. Each sent photo keeps
  // its path on the entry, so after a failure the next Submit sends only what is still missing.
  var todo=[];
  shownQs.forEach(function(q){ if(q.type==='photos'&&Array.isArray(A[q.key])) A[q.key].forEach(function(p){ if(p&&typeof p==='object'&&p.lid&&!p.path) todo.push([q.key,p]) }) });
  var b=document.getElementById('send'); SENDING=true; b.disabled=true; render();
  var i=0;
  var step=function(){ if(i>=todo.length) return Promise.resolve();
    b.textContent='Sending photo '+(i+1)+' of '+todo.length+'...';
    return sendOne(todo[i][0],todo[i][1]).then(function(){ i++; render(); return step() }) };
  b.textContent=todo.length?'Sending photo 1 of '+todo.length+'...':'Submitting...';
  step().then(function(){
    var out={}, notes={};
    shownQs.forEach(function(q){
      var v=A[q.key];
      out[q.key]=Array.isArray(v)?v.filter(function(p){ return !(p&&typeof p==='object'&&!p.path) }).map(function(p){return (p&&p.path)?p.path:p}):v;
      if(q.type==='photos'&&Array.isArray(v)) v.forEach(function(p){ var c=(p&&typeof p.note==='string')?p.note.trim():''; if(c&&p.path) notes[p.path]=c });
    });
    b.textContent='Submitting...';
    return api({op:'submit',collector:who,answers:out,notes:notes,list:F.form.version});
  }).then(function(r){
    if(!r.ok){ SENDING=false; b.disabled=false; b.textContent='Submit'; render(); show(r.message||'Could not submit.'); return }
    try{localStorage.removeItem(KEY);localStorage.removeItem(KEY+'-who');localStorage.removeItem(KEY+'-form')}catch(e){}
    idbClearForm();
    DONE=true;
    document.getElementById('foot').className='hide';
    document.getElementById('main').innerHTML='<div class="big"><div class="ic">'+IC.big+'</div><h2 tabindex="-1">Thank you</h2><p>'+
      (r.status==='Complete'?'Everything the office asked for is in.':'Sent. The office can see what is still missing.')+
      '</p><p class="note">You can close this page.</p></div>';
    window.scrollTo(0,0); try{document.querySelector('.big h2').focus()}catch(e){}
  }).catch(function(e){ SENDING=false; b.disabled=false; b.textContent='Submit'; render(); show((e&&e.plain&&e.message)?e.message:NOCONN) });
}

load();
// A copy of the questions is kept on the phone (a separate key: the draft key and its shape are
// unchanged), so reloading in a dead zone still shows the form instead of "No connection".
function start(r,offline){
  F=r;
  var p=r.property||{};
  document.getElementById('ttl').textContent=p.address||'Site survey';
  document.getElementById('sub').textContent=[p.name,p.city].filter(Boolean).join(' - ')||'Site survey';
  if(r.already_submitted){ DONE=true; idbClearForm(); document.getElementById('main').innerHTML='<div class="big"><div class="ic">'+IC.big+'</div><h2>Already submitted</h2><p>This form was sent in. Ask the office if something needs changing.</p></div>'; return }
  var wEl=document.getElementById('who');
  var an=(typeof r.assignee_name==='string')?r.assignee_name.trim().slice(0,120):'';
  try{ wEl.value=localStorage.getItem(KEY+'-who')||an }catch(e){ wEl.value=an }
  wEl.oninput=function(){ try{localStorage.setItem(KEY+'-who',wEl.value)}catch(e){} if(wEl.value.trim()){ document.getElementById('whoerr').innerHTML=''; wEl.removeAttribute('aria-invalid') } };
  // Fred, 2026-11-04: say it when the signal drops too, in the bar because the top of the page has scrolled away. Reloading with no signal
  // gives the browser's error page, hence "keep this page open". onLine only knows "no network": a weak signal still shows up as a failed photo or Submit.
  var NET='No signal right now. Keep answering: your answers stay on this device. Keep this page open and submit when you have signal.';
  var net=function(){ var b=document.getElementById('net'); if(navigator.onLine!==false){ b.innerHTML=''; return } if(!b.firstChild){ var n=el('div','off',NET); n.setAttribute('role','status'); b.appendChild(n) } };
  window.addEventListener('online',net); window.addEventListener('offline',net); net();
  if(offline&&navigator.onLine!==false){ var o=el('div','off',NET); o.setAttribute('role','status'); document.getElementById('pre').prepend(o) }
  // Trello #278: a part of a survey split between people says what is in it and who has the rest (Fred's defaults, 2026-12-09).
  if(Array.isArray(r.rest_by)){
    var and=function(l){ return l.length<2?(l[0]||''):l.slice(0,-1).join(', ')+' and '+l[l.length-1] }, asked=r.requested||[];
    var SAY={site_map:'the truck spot',access_entry:'access',access_hours:'hours'};
    var mine=((r.form||{}).sections||[]).filter(function(s){ return (s.questions||[]).some(function(q){ return !q.show_if&&asked.indexOf(q.key)>=0 }) }).map(function(s){ return SAY[s.id]||String(s.title||s.id).toLowerCase() })
      .filter(function(t,i,l){ return l.indexOf(t)===i });
    var pc=el('div','card part'), b1=el('b','','Your part: '+and(mine)+'.'), n=r.rest_by.map(String);
    pc.appendChild(b1); pc.appendChild(el('span','',(n.length?and(n)+(n.length>1?' collect':' collects'):'Someone else collects')+' the rest of this survey.'));
    document.querySelector('#pre .intro').after(pc);
  }
  // Stage 6: a part that asks again for answers that were left blank says so, so nobody thinks the whole survey is asked again.
  if(r.again>0){
    var ac=el('div','card part');
    ac.appendChild(el('b','',r.again===1?'1 answer was left blank.':r.again+' answers were left blank.')); ac.appendChild(el('span','','Only '+(r.again===1?'that one is':'those are')+' asked here. What was already sent in is kept.'));
    document.querySelector('#pre .intro').after(ac);
  }
  document.getElementById('pre').className='';
  document.getElementById('foot').className='';
  var ft=document.getElementById('foot'), fh=function(){ document.documentElement.style.setProperty('--fh',(getComputedStyle(ft).position==='sticky'?ft.offsetHeight:0)+'px') };
  fh(); try{ new ResizeObserver(fh).observe(ft) }catch(e){} window.addEventListener('resize',fh);
  document.addEventListener('focusin',function(e){
    var t=e.target; if(PRESS||!t||ft.contains(t)||getComputedStyle(ft).position!=='sticky') return;   // never mid-tap: moving the page loses the click
    var r=t.getBoundingClientRect(), top=ft.getBoundingClientRect().top-12;
    if(r.bottom>top) window.scrollBy(0,Math.min(r.bottom-top,Math.max(0,r.top-12)));
  });
  document.getElementById('send').onclick=function(){ submit(false) };
  document.getElementById('prog').onclick=function(){ goBlank() };
  adopt(); render();
}
api({op:'load'}).then(function(r){
  if(!r.ok){ try{localStorage.removeItem(KEY+'-form')}catch(e){} document.getElementById('sub').textContent=''; document.getElementById('main').innerHTML='<div class="big"><h2>'+esc(r.message)+'</h2></div>'; return }
  try{ localStorage.setItem(KEY+'-form',JSON.stringify(r)) }catch(e){}
  start(r,false);
}).catch(function(){
  var c=null; try{ c=JSON.parse(localStorage.getItem(KEY+'-form')||'null') }catch(e){}
  if(c&&c.ok&&c.form&&!(c.expires_at&&new Date(c.expires_at)<new Date())){ start(c,true); return }
  document.getElementById('main').innerHTML='<div class="big"><h2>No connection</h2><p>Check your signal and reload.</p></div>';
});
</script></body></html>`
