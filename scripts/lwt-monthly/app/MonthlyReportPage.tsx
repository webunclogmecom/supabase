// The Monthly Report page (Trello EOnFKqSK, #173). Fred: "adding the monthly report to the apps ... instead of using the
// dashboard made by Jon"; "i don't want the simple fields to fill the data ... i want to have maybe a prefilled data, where
// you can select the visits/clients".
// Downloaded byte-identical into the DERM Tracker with monthly-rules.ts and monthly-report.css: change it here, never there.
// The bot stays the engine. Every rule that decides what is sent lives in monthly-rules.ts; this file only draws and asks.
// Holds no client data, no secret and no key. The route gives it the functions URL and the session token.
// Plan: Building Apps/DERM Tracker/docs/specs/2026-11-05-monthly-report-in-the-app.md
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import type { CSSProperties, DragEvent, ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  ARCHIVE_REASONS, DECAL_GALLONS, MonthlyRules, explainError, serviceSilent, isHeld, isOutOfCounty, monthLabel, offloadMonth, parseTickets,
  recordOutcome, resolvedGallons, ruleInfo,
} from './monthly-rules';
import type { Decision, FetchResponse, Finding, InvoiceParse, Load, SavedFile } from './monthly-rules';
import { fitted, reportHtml } from './xlsx-view';
import type { ReportPage } from './xlsx-view';
import { DEFAULT_VIEW, filterCount, firstDir, historyRows, showsRow, yearOf } from './history-rows';
import type { HistoryView, Show, SortKey } from './history-rows';
import { addCopies, isOurs, outsideOf, settingCopies, warningWords } from './copy-list';

export interface MonthlyReportPageProps {
  functionsUrl: string;                     // https://<project>.supabase.co/functions/v1
  getToken: () => Promise<string | null>;   // the signed-in session's access token
  manifestsUrl?: string;                    // where "Open in Manifests" goes: this app's own address for that page
}

interface Truck { id: number; name: string; color: string | null; decal: string | null }
interface Stop {
  ticket: string; visit_id: number; pickup_date: string | null; offload_date: string | null; client_code: string | null;
  client_name: string; address: string | null; city: string | null; county: string | null; vehicle_id: number | null;
  truck: string | null; gallons: number | null; gallons_source: string | null; property_id: number | null;
}
interface Gps { vehicle_id: number; day: string; at: string; site: string | null }
interface BoardData { stops: Stop[]; trucks: Truck[]; gps: Gps[] }
interface Visit {
  visit_id: number; visit_date: string; client_code: string | null; client_name: string; form_name: string; form_address: string;
  address: string | null; city: string | null; county: string | null; vehicle_id: number | null; truck: string | null;
  truck_color: string | null; on_ticket: string | null; group: string;
}
interface FilingRow {
  period: string; invoice_id: string | null; ticket_count: number; gallons: string; fee: string; status_text: string; tone: string;
  who: string | null; when: string | null; id: number; ym: string; filed: boolean; tickets: string[]; discarded: unknown; report: boolean;
  // Trello #238: the newest real email to the county for this filing (lwt-monthly's overview, from public.v_email_delivery).
  email?: CountyEmail | null;
}
interface Overview {
  current: { period: string; due: string; days_left: number; badge: string; tone: string; note: string; cta: string };
  rows: FilingRow[];
  me: { name: string; email: string; can_edit: boolean };
  // Trello #238: the county's address (public.app_config lwt_county_email). Empty until Fred has it, and Send Email is off.
  county_email?: string | null;
  // Trello #238 A4: the copy setting (public.app_config lwt_county_cc), the CC the send window opens with.
  county_cc?: string | null;
}
// trucks: a truck changed by hand in a ticket's box (Trello #235, Fred's pick O2: the portal's T2 here too): who, when,
// and what it was. Saved with the month's work, so either host shows it.
interface Ui { acks: Record<string, boolean>; ticks: Record<string, boolean>; parsed: InvoiceParse | null; invoiceName?: string; ym?: string; trucks?: Record<string, { by: string; at: string; was: string }> }
interface WorkFile extends SavedFile { ui?: Ui }
interface Item {
  t: string; l: Load | null; date: string; lane: number | null; need: Decision | null; on: boolean; held: boolean; ooc: boolean;
  placed: boolean; billed: boolean;
}
type Stage = 'loading' | 'home' | 'start' | 'reading' | 'board' | 'check' | 'wait';
type DialogState = { kind: 'record'; id: number; tickets: string[]; label: string; invoice: string | null; period: string }
  | { kind: 'discard'; id: number; label: string } | { kind: 'startover'; period: string; label: string }
  | { kind: 'send'; label: string; ym: string; tickets: number } | null;

// ---- Small helpers ---------------------------------------------------------------------------------------------------
const MONTH_KEY = '__month';
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const md = (d?: string | null) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(d || '')); return m ? `${+m[2]}/${+m[3]}` : String(d || ''); };
const mdy = (d?: string | null) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(d || '')); return m ? `${+m[2]}/${+m[3]}/${m[1]}` : String(d || ''); };
const dayNo = (d: string) => Math.round(Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) / 864e5);
const dayStr = (n: number) => new Date(n * 864e5).toISOString().slice(0, 10);
const int = (n: number) => n.toLocaleString('en-US');
const count = (n: number, w: string) => `${int(n)} ${w}${n === 1 ? '' : 's'}`;
// The rules file speaks the bot page's words (proven word for word); the reader is Claude first, so never "OCR" on screen.
const plain = (s: unknown) => String(s ?? '').replace(/\s*(--|—)\s*/g, ', ')
  .replace(/read by OCR from a scan/g, 'read from a picture of the paper (a photo or a scan)');
const ymOfLabel = (label: string) => {
  const m = /^([A-Za-z]+)\s+(\d{4})$/.exec(label.trim());
  const i = m ? MONTHS.indexOf(m[1]) : -1;
  return m && i >= 0 ? `${m[2]}-${String(i + 1).padStart(2, '0')}` : '';
};
const shiftYm = (ym: string, n: number) => {
  const d = new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5, 7) - 1 + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
};
const lastDay = (ym: string) => dayStr(dayNo(`${shiftYm(ym, 1)}-01`) - 1);
const clock = (iso?: string | null) => (iso ? new Date(iso).toLocaleTimeString('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' }) : '');
// The browser's own words for a dropped connection ("Failed to fetch", "Load failed", "NetworkError ...") never reach a person.
const dropped = (e: unknown) => e instanceof TypeError && /fetch|network|load failed/i.test(e.message);
const msg = (e: unknown, ifDropped = 'The connection dropped before the answer came. Check your connection, then try again.') =>
  dropped(e) ? ifDropped : e instanceof Error ? e.message : String(e);
// Days to the 20th of the next month counted on the Miami date: the server's count runs a day ahead in the evening.
const daysLeft = (ym: string) =>
  dayNo(`${shiftYm(ym, 1)}-20`) - dayNo(new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' }));
// Record pressed again is safe: the same report cannot be recorded twice (the bot, 2026-11-20), so a lost answer says so.
// Generate with no answer (a gateway page, a stopped function): the file may exist; a second press rewrites the same draft.
const MAYBE_DONE = 'The report service did not answer, so it may or may not have gone through. Press it again: ' +
  'a second press rewrites the same draft, never a second one.';
const RECORD_AGAIN = 'The answer was lost before it reached this page, so this may or may not be recorded. Press Record again: ' +
  'pressing it again on this same report cannot record it twice, and the answer will say what is on file.';
const reduced = () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion:reduce)').matches;

// ---- Upload progress (Trello #239, Fred's picks U1 S1 O1, 2026-11-19: "a progress status on the monthly report (old apps and
// ops portal) when uploading the files ... same if there was an error to know something happened"). The invoice goes up with the
// browser's own upload, which counts its bytes; same URL, headers and body as before. The Ops Portal's page has the same three
// steps from its kit (components/ui/upload.tsx); this page draws them with its own lw- classes.
const STEPS = ['Sending the file', 'Reading the invoice', 'Matching our tickets'];
type UpAction = { label: string; onClick: () => void; primary?: boolean };
type Up = {
  file: File; at: number; sent: number; bytes: number; stepAt: number; times: number[];
  state: 'going' | 'ok' | 'bad'; title?: string; text?: string; note?: ReactNode; actions?: UpAction[]; abort: AbortController;
};
class Lost extends Error {
  constructor(readonly stage: 'send' | 'answer', readonly kind: 'dropped' | 'cancelled', readonly share: number) {
    super(kind === 'cancelled' ? 'Cancelled.' : 'The connection dropped.');
  }
}
function sendCounted(url: string, headers: Record<string, string>, body: Blob,
  o: { onProgress: (share: number, bytes: number) => void; onSent: () => void; signal: AbortSignal }): Promise<Response> {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    let sent = false, share = 0;
    const done = () => { if (!sent) { sent = true; share = 1; o.onSent(); } };
    x.open('POST', url);
    x.responseType = 'arraybuffer';
    Object.entries(headers).forEach(([k, v]) => x.setRequestHeader(k, v));
    x.upload.onprogress = e => {
      if (!e.lengthComputable || !e.total) return;
      share = e.loaded / e.total; o.onProgress(share, e.loaded);
      if (e.loaded >= e.total) done();
    };
    x.upload.onload = done;
    const stop = (kind: 'dropped' | 'cancelled') => () => reject(new Lost(sent ? 'answer' : 'send', kind, share));
    x.onerror = stop('dropped'); x.ontimeout = stop('dropped'); x.onabort = stop('cancelled');
    x.onload = () => {
      done();
      const h = new Headers();
      x.getAllResponseHeaders().trim().split(/[\r\n]+/).forEach(l => { const i = l.indexOf(':'); if (i > 0) h.append(l.slice(0, i).trim(), l.slice(i + 1).trim()); });
      resolve(new Response([101, 204, 205, 304].includes(x.status) ? null : x.response, { status: x.status, statusText: x.statusText, headers: h }));
    };
    if (o.signal.aborted) { reject(new Lost('send', 'cancelled', 0)); return; }
    o.signal.addEventListener('abort', () => x.abort(), { once: true });
    x.send(body);
  });
}
const mb = (b: number) => (b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
const kindOf = (f: File) => (/\.([a-z0-9]{2,5})$/i.exec(f.name)?.[1] || f.type.split('/')[1] || 'file').toUpperCase().replace('JPEG', 'JPG');
const secs = (ms: number) => `${Math.max(1, Math.round(ms / 1000))} s`;

async function problem(r: Response, write = false): Promise<string> {
  const raw = await r.text();
  // A write that got no answer may still have gone through: never "Nothing changed" for it.
  if (write && serviceSilent(r.status, raw)) return MAYBE_DONE;
  try {
    const j = JSON.parse(raw);
    if (typeof j.message === 'string') return j.message;
    if (typeof j.detail === 'string') return explainError(r.status, j.detail);
    if (j.detail) return explainError(r.status, JSON.stringify(j.detail));
  } catch { /* not JSON */ }
  return explainError(r.status, raw);
}
async function okJson<T>(r: Response): Promise<T> {
  if (!r.ok) throw new Error(await problem(r));
  return r.json() as Promise<T>;
}
async function saveBlob(r: Response, fallback: string) {
  const blob = await r.blob();
  const m = (r.headers.get('content-disposition') || '').match(/filename="?([^";]+)"?/i);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = m ? m[1] : fallback;
  a.click();
  URL.revokeObjectURL(a.href);
}

// Trello #238 (Fred, 2026-12-08: "go with P1 and O1, all defaults"): the county email's chip, Building Apps rule 1e with
// "the county" in place of "the city". The Ops Portal holds the same words in its lib/email-delivery.ts: change both. The
// state is public.v_email_delivery's (lwt-monthly's overview); this page never works one out. A CC or BCC in the same email
// makes the open unknown, so a real send (Diego in CC) never reads Opened (pick O1).
type CountyEmail = { delivery_status?: string | null; delivery_at?: string | null; delivery_detail?: Record<string, unknown> | null };
type EmailFace = { label: string; tone: 'green' | 'teal' | 'slate' | 'red' | 'amber' | 'grey'; icon: 'eye' | 'check' | 'alert' | 'clock'; sentence: string };
const etWhen = (v: unknown, mode: 'dateTime' | 'time' = 'dateTime') => {
  if (typeof v !== 'string' || !v) return '';
  const t = new Date(v);
  return Number.isNaN(t.getTime()) ? '' : new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', ...(mode === 'dateTime' ? { month: 'short', day: 'numeric' } as const : {}), hour: 'numeric', minute: '2-digit' }).format(t);
};
function countyEmailFace(e?: CountyEmail | null): EmailFace | null {
  if (!e?.delivery_status || e.delivery_status === 'no_record') return null;
  const d = e.delivery_detail ?? {}, at = etWhen(e.delivery_at);
  const reason = typeof d.bounce_reason === 'string' && d.bounce_reason ? `: ${d.bounce_reason.replace(/[^\s<>()[\],;:"']+@[^\s<>()[\],;:"']+/g, '[email address hidden]')}` : '';
  const todo = 'Download the report from this row and email it to the county from contact@unclogme.com. It is also in the daily health email.';
  switch (e.delivery_status) {
    case 'opened': return { label: 'Opened', tone: 'green', icon: 'eye', sentence: typeof d.open_gap_seconds === 'number' && d.open_gap_seconds < 60
      ? `Opened ${d.open_gap_seconds} seconds after it arrived, most likely automatically by their email app, so we can't tell if a person read it.`
      : `Delivered ${etWhen(d.delivered_at)}, opened ${etWhen(d.opened_at, 'time')}. A hint, not proof: phones and mail filters can open emails by themselves.` };
    case 'delivered': return { label: 'Delivered', tone: 'teal', icon: 'check', sentence: `Delivered ${etWhen(d.delivered_at)}. No open recorded yet. Many email apps block the image we use, so this does not mean unread.` };
    case 'delivered_open_unknown': return { label: 'Delivered', tone: 'slate', icon: 'check', sentence: d.open_unknown_reason === 'other_recipients'
      ? `Delivered to the county ${at}. We can't tell if they opened it: a copy went out in the same email (CC or BCC), and its opens would count as theirs.`
      : `Delivered to the county ${at}. We can't tell if they opened it.` };
    case 'partly_delivered': return { label: `Delivered ${d.delivered_count} of ${d.to_count}`, tone: 'teal', icon: 'check', sentence: `Delivered to ${d.delivered_count} of ${d.to_count} county inboxes so far. Waiting for the rest.` };
    case 'partly_bounced': return { label: `Bounced ${d.refused_count} of ${d.to_count}`, tone: 'red', icon: 'alert', sentence: `Delivered to ${d.delivered_count} of ${d.to_count} county inboxes. The rest refused it${reason}. ${todo}` };
    case 'not_delivered': return { label: 'Not delivered', tone: 'red', icon: 'alert', sentence: d.summary_only === true
      ? `Not delivered. Our email service reported that the county's email system refused it. ${todo}`
      : `Not delivered. The county's email system refused it on ${at}${reason}. ${todo}` };
    case 'spam': return { label: 'Marked as spam', tone: 'amber', icon: 'alert', sentence: 'Delivered, then reported as spam by their email system.' };
    case 'delayed': return { label: 'Delayed', tone: 'amber', icon: 'clock', sentence: 'Not delivered yet. Their email system is holding it and we keep retrying.' };
    case 'sending': return { label: 'Sending', tone: 'grey', icon: 'clock', sentence: 'Handed to our email service. Waiting for their email system to answer.' };
    case 'no_status': return { label: 'No report', tone: 'grey', icon: 'alert', sentence: 'No delivery report came back. It is listed in the daily health email.' };
    default: return null;
  }
}
const EMAIL_ICON: Record<EmailFace['icon'], ReactNode> = {
  check: <path d="M20 6 9 17l-5-5" />,
  eye: <><path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0" /><circle cx="12" cy="12" r="3" /></>,
  alert: <><circle cx="12" cy="12" r="10" /><line x1="12" x2="12" y1="8" y2="12" /><line x1="12" x2="12.01" y1="16" y2="16" /></>,
  clock: <><circle cx="12" cy="12" r="10" /><polyline points="12 6 12 12 16 14" /></>,
};
// The hover is drawn on document.body, because the history table clips what overflows it. It opens on hover, on keyboard
// focus and on a tap (a tap focuses it too, so the click only shows; leaving it or tapping elsewhere hides it), like the
// white tooltip of the other apps (never a native title).
function EmailChip({ email }: { email?: CountyEmail | null }) {
  const face = countyEmailFace(email);
  const [tip, setTip] = useState<{ x: number; y: number } | null>(null);
  if (!face) return null;
  const show = (el: HTMLElement) => { const r = el.getBoundingClientRect(); setTip({ x: Math.min(Math.max(r.left + r.width / 2, 168), window.innerWidth - 168), y: r.top }); };
  return (
    <>
      <span className={`lw-dc ${face.tone}`} tabIndex={0} aria-label={`${face.label}. ${face.sentence}`}
        onMouseEnter={e => show(e.currentTarget)} onMouseLeave={() => setTip(null)} onFocus={e => show(e.currentTarget)} onBlur={() => setTip(null)}
        onClick={e => show(e.currentTarget)}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{EMAIL_ICON[face.icon]}</svg>
        {face.label}
      </span>
      {tip && createPortal(<div className="lw-etip" role="tooltip" style={{ left: tip.x, top: tip.y }}>{face.sentence}</div>, document.body)}
    </>
  );
}

const Ic = ({ d, style }: { d: string; style?: CSSProperties }) => (
  <svg className="lw-i" viewBox="0 0 24 24" aria-hidden="true" style={style}><path d={d} /></svg>
);
const I = {
  check: 'M20 6 9 17l-5-5', down: 'M12 4v12m0 0 5-5m-5 5-5-5M4 20h16', plus: 'M12 5v14M5 12h14', x: 'M18 6 6 18M6 6l12 12',
  bang: 'M12 5v9m0 4h.01', dash: 'M6 12h12', pin: 'M12 21s7-6 7-11a7 7 0 1 0-14 0c0 5 7 11 7 11zM12 12.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z',
  file: 'M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9zM14 3v6h6M12 18v-6m0 0-2.5 2.5M12 12l2.5 2.5', back: 'M15 18l-6-6 6-6',
  redo: 'M21 12a9 9 0 1 1-3-6.7L21 8m0-5v5h-5', eye: 'M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  up: 'm6 15 6-6 6 6', dn: 'm6 9 6 6 6-6', filter: 'M4 6h16M7 12h10M10 18h4', mail: 'M4 6h16v12H4zM4 7l8 6 8-6',
  // The send window (Trello #238 A4): the county, an address outside the company, and the warning (Google's person-off shape).
  bank: 'M3 22h18M6 18v-7M10 18v-7M14 18v-7M18 18v-7M12 2 20 7H4z',
  warn: 'M12 9v4M12 17h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z',
  userx: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM17 8l5 5M22 8l-5 5',
};

// ---- What needs a person ----------------------------------------------------------------------------------------------
// decisions() lists everything the old page shows. Only these need a person to choose; the rest are notes on the ticket.
const QUEUE_ORDER = ['number_no_ticket', 'archived_on_invoice', 'date_differs', 'truck_differs', 'unresolved_gallons', 'dumped_not_billed',
  'waiting_on_size', 'not_manifest_number', 'pickup_after_offload', 'reader_candidate', 'report_shape'];
const WHY: Record<string, string> = {
  number_no_ticket: 'No manifest found', archived_on_invoice: 'Billed, but archived on our side', date_differs: 'Invoice and ticket disagree on the date',
  truck_differs: 'Invoice and ticket name different trucks', unresolved_gallons: 'No gallons yet', dumped_not_billed: 'Dumped in the dates, not on the invoice',
  waiting_on_size: 'A client has no trap size', not_manifest_number: 'Not a manifest number', pickup_after_offload: 'Picked up after it was dumped',
  reader_candidate: 'The invoice reader was not sure of this number', report_shape: 'Check the report month',
};
const keyOf = (d: Decision) => (d.ticket === null ? MONTH_KEY : String(d.ticket));
const ackKey = (d: Decision) => (d.kind === 'date_differs' || d.kind === 'truck_differs' ? `${d.kind}|${d.ticket}` : `${d.kind}|${d.ticket}|${d.detail}`);
const tOf = (l: Load) => String(l.ticket_number || '');

function laneOf(t: string, l: Load | null, decal: string | null | undefined, board: BoardData | null): number | null {
  if (!board) return null;
  const d = String((l && l.decal) || decal || '').trim().toUpperCase();
  const byDecal = d ? board.trucks.find(x => (x.decal || '').toUpperCase() === d) : null;
  if (byDecal) return byDecal.id;
  const seen = new Map<number, number>();
  board.stops.forEach(s => { if (s.ticket === t && s.vehicle_id != null) seen.set(s.vehicle_id, (seen.get(s.vehicle_id) || 0) + 1); });
  const best = [...seen.entries()].sort((a, b) => b[1] - a[1])[0];
  if (best) return best[0];
  const named = l && (l.trucks || [])[0];
  const byName = named ? board.trucks.find(x => x.name === named) : null;
  return byName ? byName.id : null;
}

function buildVM(r: MonthlyRules, ui: Ui, board: BoardData | null) {
  const decisions = r.decisions();
  const invoice = parseTickets(r.invoiceText);
  const seen = new Set<string>();
  const queue = decisions.filter(d => {
    if (!QUEUE_ORDER.includes(d.kind) || ui.acks[ackKey(d)]) return false;
    const once = `${d.kind}|${d.ticket}`;
    if (seen.has(once)) return false;
    if (d.kind === 'waiting_on_size') {
      // A load out of county belongs to its dump month (Yan, 2026-09-17): another month's size waits for that month.
      const l = r.LOADS[r.indexOfTicket(d.ticket)];
      if (!l || offloadMonth(l.offload_date) !== r.ym) return false;
    }
    if (d.kind === 'reader_candidate' && (invoice || []).includes(String(d.ticket))) return false;
    seen.add(once);
    return true;
  }).sort((a, b) => QUEUE_ORDER.indexOf(a.kind) - QUEUE_ORDER.indexOf(b.kind));
  const needOf = (t: string) => queue.find(q => q.ticket === t) || null;

  // The board's days: the invoice's own dates and the month. A stray old date never stretches it.
  const billed = new Set((invoice || []).map(String));
  const start = `${r.ym}-01`, end = lastDay(r.ym);
  const dates = [start, end];
  r.LOADS.forEach(l => { if (billed.has(tOf(l)) && l.offload_date) dates.push(String(l.offload_date)); });
  Object.values(r.INV_DATES).forEach(d => dates.push(String(d)));
  const nums = dates.filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d)).map(dayNo);
  const lo = Math.max(dayNo(start) - 40, Math.min(...nums));
  const hi = Math.min(dayNo(end) + 40, Math.max(...nums));

  const items: Item[] = r.LOADS.map(l => {
    const t = tOf(l), date = String(l.offload_date || ''), ooc = isOutOfCounty(l), held = isHeld(l);
    const otherMonth = ooc && offloadMonth(date) !== r.ym;
    const inDays = !!date && /^\d{4}-\d{2}-\d{2}$/.test(date) && dayNo(date) >= lo && dayNo(date) <= hi;
    return {
      t, l, date, lane: laneOf(t, l, null, board), need: needOf(t), held, ooc, billed: billed.has(t),
      on: !l._excluded && !held && !otherMonth,
      placed: inDays && !otherMonth,
    };
  });
  queue.filter(q => q.kind === 'number_no_ticket' || q.kind === 'archived_on_invoice').forEach(q => {
    const t = String(q.ticket), date = String(q.offload || q.invoiceDate || r.INV_DATES[t] || '');
    const decal = (q.invoiceDecal as string | null) || (q.typedDecal as string | null) || r.INV_DECALS[t] || null;
    const inDays = !!date && dayNo(date) >= lo && dayNo(date) <= hi;
    items.push({ t, l: null, date, lane: laneOf(t, null, decal, board), need: q, on: false, held: false, ooc: false, placed: inDays, billed: true });
  });
  const onReport = items.filter(i => i.on);
  const gallons = onReport.reduce((s, i) => s + (i.l ? resolvedGallons(i.l) || 0 : 0), 0);
  const notes = decisions.filter(d => d.kind === 'month_note');
  return { decisions, queue, items, lo, hi, days: hi - lo + 1, onReport, gallons, notes, invoice, placed: items.filter(i => i.placed), older: items.filter(i => !i.placed) };
}

// ---- The page ---------------------------------------------------------------------------------------------------------
export default function MonthlyReportPage({ functionsUrl, getToken, manifestsUrl = '/manifests' }: MonthlyReportPageProps) {
  const api = useMemo(() => {
    const url = functionsUrl.replace(/\/+$/, '') + '/lwt-monthly';
    const head = async (type: string) => {
      const t = await getToken();
      if (!t) throw new Error('Sign in first.');
      return { Authorization: `Bearer ${t}`, 'Content-Type': type };
    };
    return {
      post: async (action: string, body: Record<string, unknown> = {}) =>
        fetch(url, { method: 'POST', headers: await head('application/json'), body: JSON.stringify({ action, ...body }) }),
      upload: async (file: File, o: Parameters<typeof sendCounted>[3]) =>
        sendCounted(`${url}?action=read_invoice`, await head('application/octet-stream'), file, o),
    };
  }, [functionsUrl, getToken]);

  const [ov, setOv] = useState<Overview | null>(null);
  const [homeWork, setHomeWork] = useState<{ by?: string; at?: string } | null>(null);
  const [stage, setStage] = useState<Stage>('loading');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState('');
  const [hist, setHist] = useState<HistoryView>(DEFAULT_VIEW);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filtersBox = useRef<HTMLDivElement | null>(null);
  const [dialog, setDialog] = useState<DialogState>(null);
  // The send window's CC and BCC (Trello #238 A4): chips, plus what is typed and not yet a chip.
  const [copies, setCopies] = useState<{ cc: string[]; bcc: string[]; ccText: string; bccText: string; err: string }>(
    { cc: [], bcc: [], ccText: '', bccText: '', err: '' });
  const [picked, setPicked] = useState<Set<number>>(() => new Set());
  const [viewing, setViewing] = useState<{ row: FilingRow; page: ReportPage | null; err: string } | null>(null);
  const [viewW, setViewW] = useState(0);
  const viewBody = useRef<HTMLDivElement | null>(null);
  const [dlgReason, setDlgReason] = useState('');
  const [dlgText, setDlgText] = useState('');
  const [dlgErr, setDlgErr] = useState('');
  // Record's "maybe": the answer was lost, so it may or may not be on file (amber, never a refusal).
  const [dlgWait, setDlgWait] = useState('');
  const [homeNote, setHomeNote] = useState('');
  const [homeWarn, setHomeWarn] = useState('');
  const sendOn = !!ov?.county_email;   // Trello #238: Send Email works once the county's address is set
  // The waiting step's one Download menu (Fred, 2026-11-21: "make a menu button from "Download" and it shows "PDF" and "Excel"").
  // Where the open menu sits, from its button: fixed, because the waiting step's card clips what overflows it.
  const [dlAt, setDlAt] = useState<{ top: number; left: number } | null>(null);
  const dlOpen = !!dlAt;
  const dlBox = useRef<HTMLDivElement | null>(null);

  const rulesRef = useRef<MonthlyRules | null>(null);
  const uiRef = useRef<Ui>({ acks: {}, ticks: {}, parsed: null });
  const openYm = useRef('');   // the month this work was opened from: its saved file stays there, whatever the chips say
  const boardRef = useRef<BoardData | null>(null);
  const [, bump] = useReducer((x: number) => x + 1, 0);
  const [boardErr, setBoardErr] = useState('');
  const [sel, setSel] = useState<string | null>(null);
  const [animRoute, setAnimRoute] = useState(0);
  const [view, setView] = useState<'board' | 'list' | null>(null);
  const [readN, setReadN] = useState(0);
  // The file for the county (Trello #238; Fred, 2026-11-20: "a radial choice between PDF or Excel, and PDF is the default one").
  const [fmt, setFmt] = useState<'pdf' | 'xlsx'>('pdf');
  const [upl, setUpl] = useState<Up | null>(null);
  const patchUp = useCallback((p: Partial<Up> | ((u: Up) => Partial<Up>)) => setUpl(u => (u ? { ...u, ...(typeof p === 'function' ? p(u) : p) } : u)), []);
  const pickRef = useRef<HTMLInputElement>(null);
  const readRef = useRef<(f: File) => void>(() => undefined);
  const [, tickUp] = useReducer((n: number) => n + 1, 0);
  const upServer = !!upl && upl.state === 'going' && (upl.at > 0 || upl.sent >= 1);
  useEffect(() => { if (!upServer) return; const t = setInterval(tickUp, 1000); return () => clearInterval(t); }, [upServer]);
  // Closing or reloading the tab while the invoice is on its way asks first.
  const upGoing = upl?.state === 'going';
  useEffect(() => {
    if (!upGoing) return;
    const ask = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', ask);
    return () => window.removeEventListener('beforeunload', ask);
  }, [upGoing]);
  const [byHand, setByHand] = useState(false);
  const [typedNum, setTypedNum] = useState('');
  const [typedDecal, setTypedDecal] = useState('');
  const [typedNote, setTypedNote] = useState('');
  const [pull, setPull] = useState(0);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [savedBy, setSavedBy] = useState<string | null>(null);
  const [saveErr, setSaveErr] = useState('');
  const [preview, setPreview] = useState<{ html: string; findings: Finding[] } | null>(null);
  const [draftId, setDraftId] = useState<number | null>(null);
  const [overDrop, setOverDrop] = useState(false);
  const [overRoute, setOverRoute] = useState(false);

  // One ticket's answers, reset when the panel moves on.
  const [ans, setAns] = useState<Record<string, string>>({});
  const [query, setQuery] = useState('');
  const [typing, setTyping] = useState<{ name: string; address: string } | null>(null);
  const [customSize, setCustomSize] = useState('');
  const [pickSize, setPickSize] = useState<Record<number, number>>({});
  const [arch, setArch] = useState<{ open: boolean; reason: string; text: string; dup: string }>({ open: false, reason: '', text: '', dup: '' });
  const [sugg, setSugg] = useState<Record<string, Visit[] | 'loading' | { error: string }>>({});
  const prefilled = useRef<Record<string, boolean>>({});

  const [compact, setCompact] = useState(false);
  useEffect(() => {
    const m = window.matchMedia('(max-width: 699px)');
    const on = () => setCompact(m.matches);
    on();
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  const gridRef = useRef<HTMLDivElement | null>(null);
  const [gridW, setGridW] = useState(0);
  useEffect(() => {
    const el = gridRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setGridW(Math.max(0, el.clientWidth - 104)));
    ro.observe(el);
    return () => ro.disconnect();
  }, [stage, view, boardRef.current]);

  const r = rulesRef.current;
  const ui = uiRef.current;
  const board = boardRef.current;
  const vm = r && stage !== 'home' && stage !== 'loading' ? buildVM(r, ui, board) : null;
  const canEdit = !!ov?.me.can_edit;

  // ---- Keep the work ---------------------------------------------------------------------------------------------------
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveNow = useCallback(async () => {
    const rr = rulesRef.current;
    if (!rr || !ov?.me.can_edit) return;
    try {
      const work = { ...JSON.parse(JSON.stringify(rr.savedFileBody())), ui: { ...uiRef.current, ym: rr.ym } };
      const reply = await okJson<{ saved_at: string }>(await api.post('save_work', { period: openYm.current || rr.ym, work }));
      setSavedAt(reply.saved_at); setSavedBy(null); setSaveErr('');
    } catch (e) { setSaveErr(msg(e, 'Not saved: the connection dropped. Your work is still on this page.')); }
  }, [api, ov]);
  const scheduleSave = useCallback(() => {
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(saveNow, 800);
  }, [saveNow]);
  useEffect(() => () => { if (saveTimer.current) clearTimeout(saveTimer.current); }, []);

  const pick = useCallback((key: string | null) => {
    setSel(key); setAns({}); setQuery(''); setTyping(null); setCustomSize(''); setPickSize({}); setArch({ open: false, reason: '', text: '', dup: '' });
    setAnimRoute(n => n + 1);
  }, []);
  const advance = useCallback(() => {
    const rr = rulesRef.current;
    if (!rr) return;
    const q = buildVM(rr, uiRef.current, boardRef.current).queue;
    pick(q[0] ? keyOf(q[0]) : null);
  }, [pick]);
  // Every act on the rules comes through here: re-draw, then keep the work.
  const act = useCallback((fn: () => void, then?: 'advance') => {
    fn();
    bump();
    scheduleSave();
    if (then === 'advance') advance();
  }, [advance, scheduleSave]);
  const ack = (d: Decision) => { uiRef.current.acks[ackKey(d)] = true; };

  // ---- Loading -----------------------------------------------------------------------------------------------------------
  const loadHome = useCallback(async () => {
    setBusy('home'); setErr('');
    try {
      const o = await okJson<Overview>(await api.post('overview'));
      setOv(o);
      const ym = ymOfLabel(o.current.period);
      if (ym) {
        const w = await okJson<{ work: unknown; saved_by?: string; saved_at?: string }>(await api.post('load_work', { period: ym }));
        setHomeWork(w.work ? { by: w.saved_by, at: w.saved_at } : null);
      }
      setStage('home');
    } catch (e) { setErr(msg(e)); setStage('home'); } finally { setBusy(''); }
  }, [api]);
  useEffect(() => { void loadHome(); }, [loadHome]);

  const loadBoard = useCallback(async (rr: MonthlyRules) => {
    setBoardErr('');
    try {
      const tickets = rr.LOADS.map(tOf).filter(Boolean);
      const v = buildVM(rr, uiRef.current, null);
      boardRef.current = await okJson<BoardData>(await api.post('board', { tickets, from: dayStr(v.lo - 3), to: dayStr(v.hi + 1) }));
    } catch (e) { setBoardErr(msg(e)); }
    bump();
  }, [api]);

  const reapplyTicks = (rr: MonthlyRules, u: Ui) => {
    Object.entries(u.ticks).forEach(([t, on]) => {
      const i = rr.indexOfTicket(t);
      if (i >= 0 && !isHeld(rr.LOADS[i])) rr.setIncluded(i, on);
    });
  };

  const openFiling = useCallback(async (ym: string) => {
    setBusy('open'); setErr(''); setHomeNote(''); setHomeWarn('');
    try {
      const [f, w] = await Promise.all([api.post('tickets'), api.post('load_work', { period: ym })]);
      const feed = await okJson<FetchResponse>(f);
      const saved = await okJson<{ work: WorkFile | null; saved_by?: string; saved_at?: string }>(w);
      const rr = new MonthlyRules(ym);
      const u: Ui = { acks: {}, ticks: {}, parsed: null };
      let fresh = 0;
      if (saved.work && Array.isArray(saved.work.loads)) {
        const res = rr.adoptSavedFile(saved.work);
        Object.assign(u, saved.work.ui || {});
        if (res.reread && u.parsed) rr.applySavedReread(res.reread, u.parsed);
        if (u.ym && u.ym !== ym) rr.applyMonth(u.ym);
        rr.meetArchive(feed);
        const have = new Set(rr.LOADS.map(tOf));
        fresh = (feed.loads || []).filter(l => !have.has(tOf(l))).length;
        setSavedAt(saved.saved_at || null); setSavedBy(saved.saved_by || null);
      } else {
        rr.adoptFetch(feed);
        setSavedAt(null); setSavedBy(null);
      }
      rulesRef.current = rr; uiRef.current = u; boardRef.current = null; prefilled.current = {}; openYm.current = ym;
      setPull(fresh); setPreview(null); setDraftId(null); setView(null); setByHand(false); setSaveErr('');
      await loadBoard(rr);
      const hasInvoice = parseTickets(rr.invoiceText) !== null;
      setStage(hasInvoice ? 'board' : 'start');
      const q = buildVM(rr, u, boardRef.current).queue;
      pick(hasInvoice && q[0] ? keyOf(q[0]) : null);
    } catch (e) { setErr(msg(e)); } finally { setBusy(''); }
  }, [api, loadBoard, pick]);

  const pullFresh = useCallback(async (then?: () => void) => {
    const rr = rulesRef.current;
    if (!rr) return;
    const feed = await okJson<FetchResponse>(await api.post('tickets'));
    rr.reload(feed);
    reapplyTicks(rr, uiRef.current);
    setPull(0);
    await loadBoard(rr);
    if (then) then();
    bump(); scheduleSave();
  }, [api, loadBoard, scheduleSave]);

  // ---- The invoice ----------------------------------------------------------------------------------------------------
  // Three steps where the file was dropped (Trello #239, Fred's picks U1 S1): sending shows the real share of the file, reading
  // and matching show their seconds. A failure stays in place, red, says at which step and that nothing was saved.
  const readFile = useCallback(async (file: File) => {
    const rr = rulesRef.current;
    if (!rr) return;
    const kept = rr.invoiceId ? ` Your invoice ${rr.invoiceId} is kept.` : '';
    const again: UpAction[] = [
      { label: 'Type the numbers by hand', onClick: () => { setUpl(null); setByHand(true); } },
      { label: 'Choose another file', onClick: () => pickRef.current?.click() },
    ];
    const fresh = (): Up => ({ file, at: 0, sent: 0, bytes: 0, stepAt: Date.now(), times: [], state: 'going', abort: new AbortController() });
    setErr('');
    // The input asks for a PDF or a photo, but a drop can be anything; the reader takes 10 MB at most (lwt-monthly).
    if (file.type !== 'application/pdf' && !file.type.startsWith('image/') && !/\.pdf$/i.test(file.name)) {
      setUpl({ ...fresh(), state: 'bad', title: 'This file is not read', text: `${file.name} is a ${kindOf(file)} file. The reader takes the county\u2019s PDF or a photo of the paper. Nothing was sent.${kept}`, actions: again });
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      setUpl({ ...fresh(), state: 'bad', title: 'The file is too big', text: `${file.name} is ${mb(file.size)}, over the 10 MB the reader takes. Use the PDF from the county. Nothing was sent.${kept}`, actions: again });
      return;
    }
    const u = fresh();
    setUpl(u);
    const next = (note?: ReactNode) => patchUp(p => ({ times: [...p.times, Date.now() - p.stepAt], stepAt: Date.now(), at: p.at + 1, sent: 1, bytes: p.file.size, note }));
    const fail = (title: string, text: string, actions: UpAction[]) => patchUp(p => ({ state: 'bad', times: [...p.times, Date.now() - p.stepAt], title, text, actions }));
    setBusy('reading');
    try {
      const parsed = await okJson<InvoiceParse>(await api.upload(file, {
        onProgress: (sent, bytes) => patchUp({ sent, bytes }),
        onSent: () => next(<>Reading the paper: the invoice number, every ticket, its date and its truck. This usually takes <b>6 to 12 seconds</b>.</>),
        signal: u.abort.signal,
      }));
      // The bytes are not kept. The parse is, so a reopened month needs no second read.
      if (!rr.adoptDroppedInvoice(parsed, file.name, '')) {
        next();
        fail('No ticket numbers found', `${plain(rr.invoiceStatus?.text || `No ticket numbers found in ${file.name}.`)} Nothing was saved.${kept}`, again);
        bump();
        return;
      }
      const n = (parseTickets(rr.invoiceText) || []).length;
      next(<>Putting the <b>{count(n, 'ticket')}</b> beside our own records.</>);
      uiRef.current.parsed = parsed; uiRef.current.invoiceName = file.name; uiRef.current.acks = {};
      reapplyTicks(rr, uiRef.current);
      await loadBoard(rr);
      scheduleSave();
      const done = () => patchUp(p => ({
        state: 'ok', at: STEPS.length, times: [...p.times, Date.now() - p.stepAt],
        title: `${rr.invoiceId.trim() ? `Invoice ${rr.invoiceId.trim()}` : 'The invoice'} read: ${count(n, 'ticket')}`,
        text: 'Every ticket is on the board below, with its date and its truck.',
      }));
      if (reduced()) { setUpl(null); setStage('board'); advance(); return; }
      setReadN(0); setStage('reading');
      let k = 0;
      const tm = setInterval(() => {
        k += 1; setReadN(k);
        if (k >= n) { clearInterval(tm); done(); setTimeout(() => { setUpl(null); setStage('board'); advance(); }, 1400); }
      }, Math.min(110, Math.floor(1800 / Math.max(1, n))));
    } catch (e) {
      if (e instanceof Lost && e.kind === 'cancelled') return;
      const lost = e instanceof Lost;
      fail(lost && e.stage === 'send' ? 'The invoice was not sent' : 'The invoice could not be read',
        lost
          ? e.stage === 'send'
            ? `The connection dropped at ${Math.round(e.share * 100)}%. Nothing was saved, and your month is as it was.${kept}`
            : `The file arrived, but the connection dropped before the answer. Nothing was saved.${kept}`
          : `${msg(e).replace(/\.?$/, '.')}${/Nothing (changed|was saved)/.test(msg(e)) ? '' : ' Nothing was saved.'}${kept}`,
        [again[0], { label: 'Try again', primary: true, onClick: () => readRef.current(file) }]);
    } finally { setBusy(''); }
  }, [advance, api, loadBoard, patchUp, scheduleSave]);
  readRef.current = (f: File) => void readFile(f);

  // ---- Check, generate, record -------------------------------------------------------------------------------------------
  const runCheck = useCallback(async () => {
    const rr = rulesRef.current;
    if (!rr) return;
    setBusy('check'); setErr('');
    try {
      const p = rr.payload();
      if (p.err || !p.body) throw new Error(p.err || 'Nothing to check.');
      const reply = await api.post('check', { payload: p.body });
      if (!reply.ok) throw new Error(await problem(reply));
      const j = await reply.json() as { html: string; findings: Finding[] };
      rr.setPreviewResult(p.body, j.findings, reply.headers.get('x-preview-token'));
      setPreview({ html: j.html, findings: j.findings || [] });
      setStage('check');
      bump();
    } catch (e) { setErr(msg(e)); } finally { setBusy(''); }
  }, [api]);

  const generate = useCallback(async () => {
    const rr = rulesRef.current;
    if (!rr) return;
    setBusy('generate'); setErr('');
    try {
      const g = rr.generateBody();
      if (g.err || !g.body) throw new Error(g.err || 'Nothing to generate.');
      const reply = await api.post('generate', { payload: g.body });
      if (!reply.ok) throw new Error(await problem(reply, true));
      if (fmt === 'xlsx') await saveBlob(reply.clone(), `LWT_report_${rr.ym}.xlsx`);
      rr.setGenerated(g.body, { id: reply.headers.get('X-Filing-Id'), tickets: reply.headers.get('X-Filing-Tickets'), list: reply.headers.get('X-Filing-List') });
      const id = rr.GENERATED?.id ? +rr.GENERATED.id : null;
      setDraftId(id);
      // The PDF is the saved report printed by the pdf-service, so it can only follow a draft the service recorded.
      let pdfErr = '';
      if (fmt === 'pdf') {
        if (id == null) pdfErr = 'the service did not save a record of the report.';
        else {
          const pdf = await api.post('download_pdf', { id }).catch((e: unknown) => e);
          if (!(pdf instanceof Response)) pdfErr = msg(pdf);
          else if (!pdf.ok) pdfErr = await problem(pdf);
          else await saveBlob(pdf, `LWT_report_${rr.ym}.pdf`);
        }
      }
      // Once the county email is on (Trello #238), Download only downloads: the step stays, and Send Email is beside it.
      // Fred, 2026-11-21: "once we have that we don't need the button "Record as filed"".
      if (!sendOn) setStage('wait');
      if (pdfErr) setErr(sendOn
        ? `The PDF was not made: ${pdfErr.replace(/^./, c => c.toLowerCase())} Press Download again, or pick Excel.`
        : `The report is drafted, but the PDF was not made: ${pdfErr.replace(/^./, c => c.toLowerCase())} Download it again below, as a PDF or as the Excel file.`);
      bump(); scheduleSave();
    } catch (e) { setErr(msg(e)); } finally { setBusy(''); }
  }, [api, fmt, scheduleSave, sendOn]);

  const download = useCallback(async (id: number, name: string) => {
    setBusy(`dl${id}${name.endsWith('.pdf') ? 'pdf' : ''}`); setErr('');
    try {
      const reply = await api.post(name.endsWith('.pdf') ? 'download_pdf' : 'download', { id });
      if (!reply.ok) throw new Error(await problem(reply));
      await saveBlob(reply, name);
    } catch (e) { setErr(msg(e)); } finally { setBusy(''); }
  }, [api]);

  // Fred, 2026-11-05: "a "View" button instead of Download, and on the table header have the download, where the rows of the table are selectable".
  const downloadPicked = useCallback(async (rows: FilingRow[]) => {
    setBusy('dlmany'); setErr('');
    try {
      for (const x of rows) {
        const reply = await api.post('download', { id: x.id });
        if (!reply.ok) throw new Error(`${x.period}: ${await problem(reply)}`);
        await saveBlob(reply, `LWT_report_${x.ym}.xlsx`);
      }
    } catch (e) { setErr(msg(e)); } finally { setBusy(''); }
  }, [api]);
  const openReport = useCallback(async (row: FilingRow) => {
    setViewing({ row, page: null, err: '' });
    try {
      const reply = await api.post('download', { id: row.id });
      if (!reply.ok) throw new Error(await problem(reply));
      const page = await reportHtml(await reply.arrayBuffer());
      setViewing(v => (v?.row.id === row.id ? { row, page, err: '' } : v));
    } catch (e) { setViewing(v => (v?.row.id === row.id ? { row, page: null, err: msg(e) } : v)); }
  }, [api]);
  const viewOpen = !!viewing;
  useEffect(() => {
    const el = viewBody.current;
    if (!viewOpen || !el) return;
    // Measured now as well as on a resize, so the report opens at its fitted size and is not drawn twice.
    setViewW(el.clientWidth);
    const watch = new ResizeObserver(([e]) => setViewW(e.contentRect.width));
    watch.observe(el);
    return () => watch.disconnect();
  }, [viewOpen]);
  useEffect(() => {
    if (!filtersOpen) return;
    const away = (e: PointerEvent) => { if (!filtersBox.current?.contains(e.target as Node)) setFiltersOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setFiltersOpen(false); };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', esc); };
  }, [filtersOpen]);

  const closeDialog = () => { setDialog(null); setDlgReason(''); setDlgText(''); setDlgErr(''); setDlgWait(''); };
  const startOver = useCallback(async () => {
    if (!dialog || dialog.kind !== 'startover') return;
    setBusy('startover'); setDlgErr('');
    try {
      await okJson(await api.post('save_work', { period: dialog.period, work: null }));
      closeDialog();
      await loadHome();
    } catch (e) { setDlgErr(msg(e)); } finally { setBusy(''); }
  }, [api, dialog, loadHome]);
  const record = useCallback(async () => {
    if (!dialog || dialog.kind !== 'record') return;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    setBusy('record'); setDlgErr(''); setDlgWait('');
    try {
      const reply = await api.post('record', { id: dialog.id, expect_tickets: dialog.tickets });
      const raw = await reply.text();
      // A gateway page or no body: it may have been recorded, and pressing again cannot record it twice.
      if (!reply.ok && serviceSilent(reply.status, raw)) { setDlgWait(RECORD_AGAIN); return; }
      let said = raw;
      try { const j = JSON.parse(raw); if (typeof j.message === 'string' && !j.detail && !j.no_answer) said = JSON.stringify({ detail: j.message }); } catch { /* the raw text is the reason */ }
      const out = recordOutcome(reply.ok, said);
      if (out.state === 'filed') {
        await api.post('save_work', { period: rulesRef.current ? openYm.current : dialog.period, work: null }).catch(() => null);
        closeDialog();
        setHomeNote(`${dialog.label} is recorded as filed.`);
        rulesRef.current = null;
        await loadHome();
        return;
      }
      if (out.state === 'refused') setDlgErr(`${out.who}: ${plain(out.why)}`);
      else if (out.state === 'no_answer') setDlgWait(out.why || RECORD_AGAIN);
      else if (out.state === 'already') setDlgErr('Nothing new was recorded: a different filing is already saved under this report\u2019s key. Tell Fred before pressing again.');
      else setDlgErr('We did not get a clear answer, so we don\u2019t know if it was recorded. Check the filing history before pressing again.');
    } catch { setDlgWait(RECORD_AGAIN); } finally { setBusy(''); }
  }, [api, dialog, loadHome]);

  const discard = useCallback(async () => {
    if (!dialog || dialog.kind !== 'discard') return;
    setBusy('discard'); setDlgErr('');
    try {
      await okJson(await api.post('discard', { id: dialog.id, reason: dlgReason, reason_text: dlgText.trim() || undefined }));
      closeDialog();
      await loadHome();
    } catch (e) { setDlgErr(msg(e)); } finally { setBusy(''); }
  }, [api, dialog, dlgReason, dlgText, loadHome]);

  // Send Email (Trello #238): a fresh draft, then lwt-monthly send_email, which emails it to the county as the file picked
  // and records it as filed. The answer says whether the record followed; the email is never sent twice from here.
  const sendNow = useCallback(async () => {
    const rr = rulesRef.current;
    if (!rr || !dialog || dialog.kind !== 'send') return;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    setBusy('send'); setDlgErr(''); setDlgWait('');
    try {
      // What is still typed in a field goes too, as if Enter had been pressed; anything unreadable stops here, before
      // a draft is made (Trello #238 A4).
      const cc = addCopies(copies.cc, copies.ccText, copies.bcc, ov?.county_email);
      const bcc = addCopies(copies.bcc, copies.bccText, cc.list, ov?.county_email);
      const unread = [...cc.bad, ...bcc.bad];
      if (unread.length) throw new Error(`${unread.join(', ')} ${unread.length === 1 ? 'is' : 'are'} not an email address, so nothing was sent.`);
      setCopies(c => ({ ...c, cc: cc.list, bcc: bcc.list, ccText: '', bccText: '' }));
      const g = rr.generateBody();
      if (g.err || !g.body) throw new Error(g.err || 'Nothing to send.');
      const made = await api.post('generate', { payload: g.body });
      if (!made.ok) throw new Error(await problem(made, true));
      rr.setGenerated(g.body, { id: made.headers.get('X-Filing-Id'), tickets: made.headers.get('X-Filing-Tickets'), list: made.headers.get('X-Filing-List') });
      const id = rr.GENERATED?.id ? +rr.GENERATED.id : null;
      setDraftId(id);
      if (id == null) throw new Error('The report service did not save a record of the report, so nothing was sent.');
      const list = rr.GENERATED?.list || [];
      if (!list.length) throw new Error('The report service did not give the list of tickets on the report, so nothing was sent. Try again.');
      const sent = await api.post('send_email', { id, format: fmt, expect_tickets: list, cc: cc.list, bcc: bcc.list });
      const j = await sent.json().catch(() => null) as { sent?: boolean; to?: string; recorded?: boolean; message?: string; record?: { status: number; body: string } } | null;
      if (!sent.ok || !j?.sent) { setDlgErr(j?.message || 'The email was not sent. Try again.'); bump(); scheduleSave(); return; }
      const label = dialog.label;
      closeDialog();
      if (j.recorded) {
        await api.post('save_work', { period: openYm.current || rr.ym, work: null }).catch(() => null);
        setHomeNote(`${label} was emailed to the county (${j.to}) and recorded as filed.`);
      } else {
        const st = j.record?.status ?? 0;
        const out = recordOutcome(st ? st >= 200 && st < 300 : null, j.record?.body || '');
        const why = out.state === 'refused' ? `${out.who}: ${plain(out.why)}` : out.state === 'no_answer' ? 'the report service did not answer.' : 'the report service did not confirm it.';
        setHomeWarn(`${label} was emailed to the county (${j.to}), but it was not recorded as filed: ${why.replace(/\.?$/, '.')} Record it as filed from the history below.`);
      }
      rulesRef.current = null;
      await loadHome();
    } catch (e) { setDlgErr(msg(e)); } finally { setBusy(''); }
  }, [api, dialog, fmt, loadHome, scheduleSave, copies, ov]);

  // The Download menu closes on a click or tap outside it, on a scroll or resize (it is fixed to where its button was), and on
  // Escape (which hands the focus back to its button).
  useEffect(() => {
    if (!dlOpen) return;
    const box = dlBox.current;
    box?.querySelector<HTMLElement>('[role=menuitem]')?.focus();
    const away = (e: PointerEvent) => { if (!box?.contains(e.target as Node)) setDlAt(null); };
    const shut = () => setDlAt(null);
    document.addEventListener('pointerdown', away);
    window.addEventListener('scroll', shut, true);
    window.addEventListener('resize', shut);
    return () => { document.removeEventListener('pointerdown', away); window.removeEventListener('scroll', shut, true); window.removeEventListener('resize', shut); };
  }, [dlOpen]);

  const restoreRow = useCallback(async (id: number) => {
    setBusy(`re${id}`); setErr('');
    try { await okJson(await api.post('restore', { id })); await loadHome(); } catch (e) { setErr(msg(e)); } finally { setBusy(''); }
  }, [api, loadHome]);

  // ---- The picker's suggestions ------------------------------------------------------------------------------------------
  const pendingD = r && vm && sel ? vm.queue.find(q => keyOf(q) === sel) || null : null;
  const editing = !!(r && r.PAPER_EDIT && sel === r.PAPER_EDIT.t);
  const pickerT = pendingD?.kind === 'number_no_ticket' || editing ? sel : null;
  const pickerDate = pickerT && r ? r.formOffload(pickerT, r.formFor(pickerT)) : '';
  const pickerDecal = pickerT && r ? String(r.PAPER_DECALS[pickerT] || r.INV_DECALS[pickerT] || (r.LOADS[r.indexOfTicket(pickerT)]?.decal) || '') : '';
  const pickerVehicle = pickerT && pickerDecal && board ? board.trucks.find(t => (t.decal || '').toUpperCase() === pickerDecal.toUpperCase())?.id ?? null : null;
  const suggKey = pickerT && pickerDate ? `${pickerDate}|${pickerVehicle ?? ''}` : '';
  useEffect(() => {
    if (!suggKey || sugg[suggKey]) return;
    const [date, veh] = suggKey.split('|');
    setSugg(s => ({ ...s, [suggKey]: 'loading' }));
    api.post('suggest', { dump_date: date, vehicle_id: veh ? +veh : null })
      .then(reply => okJson<{ visits: Visit[] }>(reply))
      .then(j => setSugg(s => ({ ...s, [suggKey]: j.visits || [] })))
      .catch(e => setSugg(s => ({ ...s, [suggKey]: { error: msg(e) } })));
  }, [api, suggKey, sugg]);
  const visits = suggKey && Array.isArray(sugg[suggKey]) ? (sugg[suggKey] as Visit[]) : [];
  const toPick = (v: Visit) => ({ name: v.form_name, address: v.form_address, county: v.county, in_dade: v.county === 'Dade', visit_id: v.visit_id, visit_date: v.visit_date });
  // The likely stops are already on the ticket when it opens. A person only corrects them.
  useEffect(() => {
    const rr = rulesRef.current;
    if (!rr || !pickerT || !visits.length || editing || prefilled.current[pickerT]) return;
    prefilled.current[pickerT] = true;
    if (rr.formFor(pickerT).clients.length) return;
    visits.filter(v => v.group === 'likely').forEach(v => rr.pfPickVisit(pickerT, toPick(v)));
    bump();
  }, [pickerT, visits, editing]);

  // ---- Small pieces of markup --------------------------------------------------------------------------------------------
  const errLine = err ? <div className="lw-err" role="alert"><span>{err}</span><button type="button" className="lw-b" onClick={() => setErr('')}>Dismiss</button></div> : null;
  const truckById = (id: number | null) => (id != null && board ? board.trucks.find(t => t.id === id) || null : null);
  const badge = (tr: { name: string; color: string | null } | null, small?: boolean) => (
    <span className={`lw-tr ${small ? 's' : ''}`} style={tr?.color ? { background: tr.color } : undefined} title={tr?.name || 'No truck'}>{tr ? tr.name[0] : '?'}</span>
  );
  const tile = (on: boolean, title: ReactNode, sub: ReactNode, onClick: () => void, key?: string) => (
    <button key={key} type="button" className={`lw-tile ${on ? 'on' : ''}`} aria-pressed={on} onClick={onClick}>
      <span className="dot">{on && <Ic d={I.check} style={{ width: 12, height: 12 }} />}</span>
      <span><b>{title}</b><small>{sub}</small></span>
    </button>
  );
  const decalLine = (decal: unknown) => {
    const d = String(decal || '').toUpperCase();
    const tr = board?.trucks.find(t => (t.decal || '').toUpperCase() === d) || null;
    const g = DECAL_GALLONS[d];
    return `${tr ? `${tr.name}, ` : ''}${d || 'No decal'}${g ? `, ${int(g)} gal` : ''}`;
  };

  function renderFacts(it: Item | null, t: string) {
    const l = it?.l || null;
    const tr = truckById(it?.lane ?? null);
    const decal = (l && l.decal) || (r && (r.PAPER_DECALS[t] || r.INV_DECALS[t])) || '';
    const g = l ? resolvedGallons(l) : (decal ? DECAL_GALLONS[String(decal).toUpperCase()] : null);
    const date = it?.date || '';
    const gps = tr && date ? board?.gps.find(x => x.vehicle_id === tr.id && x.day === date) : null;
    return (
      <>
        <div className="lw-read">
          <span>Truck</span><b>{badge(tr, true)} {tr ? tr.name : 'Not known'}{decal ? `, ${decal}` : ''}</b>
          <span>Offload</span><b>{mdy(date) || 'Not known'}</b>
          <span>Plant</span><b>{plain((l && l.disposal_facility) || 'South District WWTP')}</b>
          <span>Gallons</span><b>{g != null ? `${int(g)} gal` : 'Not known yet'}</b>
        </div>
        {gps && <div className="lw-gps"><Ic d={I.pin} /><span>GPS saw {tr?.name} at {gps.site || 'a dump site'} on {md(date)} at {gps.at}.</span></div>}
      </>
    );
  }
  function renderStops(t: string, l: Load | null) {
    const stops = board ? board.stops.filter(s => s.ticket === t) : [];
    const rows: { k: string; name: string; sub: string }[] = stops.length
      ? stops.map(s => ({ k: String(s.visit_id), name: s.client_name, sub: [s.client_code, s.address, md(s.pickup_date), s.gallons ? `${int(s.gallons)} gal` : ''].filter(Boolean).join(', ') }))
      : (l?.facilities || []).map((f, i) => ({ k: String(i), name: String(f.name || ''), sub: String(f.address || '') }));
    if (!rows.length) return <div className="lw-route ro"><div className="lw-empty">No stops on this ticket.</div></div>;
    return (
      <div className="lw-route ro">
        {rows.map(s => <div className="lw-rs" key={s.k}><div className="bd"><b>{s.name}</b><small>{s.sub}</small></div></div>)}
        <div className="lw-rs end"><div className="bd"><b>{plain(l?.disposal_facility || 'South District WWTP')}</b><small>Dumped {md(l?.offload_date)}</small></div></div>
      </div>
    );
  }
  // The truck, in a ticket's box (#235: "once it reads something correctly (even if it's not correct) you can't change the
  // truck"). The two county trucks are always open, the current one ticked; a tap changes it through the same rule as the
  // "Trucks differ" answer, so the filing rules decide the gallons as before. The same as the Ops Portal's page.
  function renderTruck(t: string, l: Load | null) {
    if (!r || !canEdit || (l && isOutOfCounty(l))) return null;
    const cur = String((l && l.decal) || r.PAPER_DECALS[t] || r.INV_DECALS[t] || '').toUpperCase();
    const read = String(r.INV_DECALS[t] || '').toUpperCase();
    const mark = ui.trucks?.[t];
    const named = (d: string) => `${board?.trucks.find(x => (x.decal || '').toUpperCase() === d)?.name || 'No truck'}, ${d}`;
    const choose = (d: string) => act(() => {
      if (d === cur) return;
      if (l) r.setLoadDecal(r.LOADS.indexOf(l), d); else r.setNumberDecal(t, d);
      const trucks = { ...ui.trucks };
      if (d === read) { delete trucks[t]; delete ui.acks[`truck_differs|${t}`]; }
      else { trucks[t] = { by: ov?.me.name || 'Someone', at: new Date().toISOString(), was: read || cur }; ui.acks[`truck_differs|${t}`] = true; }
      ui.trucks = trucks;
    });
    return (
      <div>
        <div className="lw-sect">Truck <small>{read ? 'From the invoice reading. Tap the other one if the paper says so.' : 'The invoice does not say. From the Decal column on the paper.'}</small></div>
        {Object.keys(DECAL_GALLONS).map(d => tile(cur === d, <>{badge(board?.trucks.find(x => (x.decal || '').toUpperCase() === d) || null, true)} {named(d)}</>,
          `${int(DECAL_GALLONS[d])} gal${read === d ? ', what the invoice reading gave' : ''}`, () => choose(d), d))}
        {mark && cur !== read && (
          <div className="lw-gps">
            <span>Changed by hand to {named(cur)}, by {mark.by} at {clock(mark.at)}.{mark.was ? ` The invoice reading gave ${named(mark.was)}.` : ''}
              {read && <> <button type="button" className="lw-b q" style={{ height: 'auto', padding: 0 }} onClick={() => choose(read)}>Use the invoice&rsquo;s truck</button></>}</span>
          </div>
        )}
      </div>
    );
  }
  const panelHead = (t: string, chip: ReactNode, lead: ReactNode) => (
    <div className="lw-ph">
      <div className="lw-pt"><b>{t === MONTH_KEY ? monthLabel(r?.ym) : `#${t}`}</b>{chip}
        {compact &&<button type="button" className="lw-rm x" aria-label="Close" onClick={() => pick(null)}><Ic d={I.x} /></button>}
      </div>
      <p>{lead}</p>
      {errLine}
    </div>
  );
  const warnChip = (s: string) => <span className="lw-chip warn">{s}</span>;
  const panelClass = `lw-panel ${compact ? 'sheet' : ''}`;

  // ---- The picker: a ticket nobody logged ------------------------------------------------------------------------------------
  function renderPicker(t: string, it: Item | null) {
    if (!r) return null;
    const st = r.formFor(t);
    const mode: 'add' | 'edit' = editing ? 'edit' : 'add';
    const off = r.formOffload(t, st);
    const picked = new Set(st.clients.map(c => String(c._visit_id ?? '')));
    const left = visits.filter(v => !picked.has(String(v.visit_id)));
    const q = query.trim().toLowerCase();
    const found = q ? left.filter(v => `${v.client_code || ''} ${v.client_name} ${v.address || ''} ${v.city || ''}`.toLowerCase().includes(q)).slice(0, 8) : [];
    const grp = (g: string) => left.filter(v => v.group === g);
    const truckName = truckById(pickerVehicle)?.name;
    const add = (v: Visit) => act(() => r.pfPickVisit(t, toPick(v)));
    const onDrop = (e: DragEvent) => {
      e.preventDefault(); setOverRoute(false);
      const v = visits.find(x => String(x.visit_id) === e.dataTransfer.getData('text/plain'));
      if (v && !picked.has(String(v.visit_id))) add(v);
    };
    const tileFor = (v: Visit, key: string) => (
      <button key={key} type="button" className={`lw-pick ${v.on_ticket ? 'taken' : ''}`} draggable onDragStart={e => e.dataTransfer.setData('text/plain', String(v.visit_id))} onClick={() => add(v)}>
        <span className="plus"><Ic d={I.plus} /></span>
        <span className="bd"><b>{v.form_name}</b><small>{v.client_code ? `${v.client_code}, ` : ''}{v.on_ticket ? `already on #${v.on_ticket}` : v.form_address}{v.county && v.county !== 'Dade' ? `, ${v.county}: this form leaves it off` : ''}</small></span>
        <span className="when">{badge(v.truck ? { name: v.truck, color: v.truck_color } : null, true)} {md(v.visit_date)}</span>
      </button>
    );
    const sect = (title: string, sub: string, list: Visit[]) => (list.length ? <div><div className="lw-sect">{title} <small>{sub}</small></div>{list.map(v => tileFor(v, `${title}${v.visit_id}`))}</div> : null);
    const loadingS = suggKey && sugg[suggKey] === 'loading';
    const failedS = suggKey && sugg[suggKey] && typeof sugg[suggKey] === 'object' && !Array.isArray(sugg[suggKey]) ? (sugg[suggKey] as { error: string }).error : '';
    const onTaken = grp('same_truck_on_ticket'), otherTaken = grp('other_truck_on_ticket');
    const latest = st.clients.length ? r.formPickup(st) : '';
    // #235: the trucks stay open after a reading too (they hid once the invoice gave one).
    const at = r.indexOfTicket(t);
    const inputs = renderTruck(t, at >= 0 ? r.LOADS[at] : null);
    return (
      <aside className={panelClass}>
        {mode === 'add'
          ? panelHead(t, warnChip('Needs stops'), 'The county billed this ticket, and we have no manifest for it. Pick its stops from the truck’s real visits.')
          : panelHead(t, <span className="lw-chip ok">On this report</span>, 'Change the stops on this hand row.')}
        <div className="lw-pb">
          {it ? renderFacts(it, t) : null}
          {r.INV_DATES[t] ? null : (
            <label className="lw-fld">When was it dumped? <small>The Service Date on the ticket&rsquo;s row</small>
              <input className="lw-inp" type="date" value={off} onChange={e => act(() => r.pfOffload(t, e.target.value))} />
            </label>
          )}
          {inputs}
          <div>
            <div className="lw-sect">On this ticket <small>{count(st.clients.length, 'stop')}</small></div>
            <div className={`lw-route ${overRoute ? 'over' : ''}`} onDragOver={e => { e.preventDefault(); setOverRoute(true); }} onDragLeave={() => setOverRoute(false)} onDrop={onDrop}>
              {st.clients.length ? st.clients.map((c, j) => (
                <div className="lw-rs" key={`${c.name}${j}`}>
                  <div className="bd"><b>{c.name}</b><small>{c.address}{c._visit_date ? `, ${md(String(c._visit_date))}` : c._src === 'typed' ? ', typed by hand' : ''}{c.in_dade === false ? `, ${c.county || 'out of county'}: this form leaves it off` : ''}</small></div>
                  <button type="button" className="lw-rm" aria-label={`Remove ${c.name}`} onClick={() => act(() => r.pfRemove(t, j))}><Ic d={I.x} /></button>
                </div>
              )) : <div className="lw-empty">{compact ? 'Tap a stop below.' : 'Drag a stop here, or tap one below.'}</div>}
              {st.clients.length > 0 && <div className="lw-rs end"><div className="bd"><b>South District WWTP</b><small>Dumped {md(off)}</small></div></div>}
            </div>
          </div>
          {loadingS && <div className="lw-empty">Reading the truck&rsquo;s visits</div>}
          {failedS && <div className="lw-warnbox">{failedS}</div>}
          {sect(`${truckName || 'This truck'}’s stops`, 'since its last dump, no ticket yet', grp('likely'))}
          {sect(`${truckName || 'This truck'}, earlier`, 'no ticket yet', grp('same_truck_older'))}
          {sect('Other trucks', 'no ticket yet', grp('other_truck'))}
          <div>
            <label className="lw-sect" htmlFor="lw-find">Find any visit <small>last 14 days</small></label>
            <input id="lw-find" className="lw-inp" placeholder="Client or street" value={query} onChange={e => setQuery(e.target.value)} />
            {q && <div style={{ marginTop: 6 }}>{found.length ? found.map(v => tileFor(v, `f${v.visit_id}`)) : <div className="lw-empty">No visit in those 14 days matches.</div>}</div>}
          </div>
          {onTaken.length + otherTaken.length > 0 && (
            <details className="lw-fold"><summary>Already on another ticket <small>{onTaken.length + otherTaken.length}</small></summary>
              <div className="in">{[...onTaken, ...otherTaken].map(v => tileFor(v, `t${v.visit_id}`))}</div>
            </details>
          )}
          {typing ? (
            <div className="lw-card" style={{ padding: 12, display: 'grid', gap: 8 }}>
              <label className="lw-fld">Client<input className="lw-inp" value={typing.name} onChange={e => setTyping({ ...typing, name: e.target.value })} /></label>
              <label className="lw-fld">Address <small>The form prints it</small><input className="lw-inp" value={typing.address} onChange={e => setTyping({ ...typing, address: e.target.value })} /></label>
              {st.msg && <div className="lw-warnbox">{st.msg}</div>}
              <div className="lw-acts">
                <button type="button" className="lw-b" onClick={() => setTyping(null)}>Cancel</button>
                <button type="button" className="lw-b" onClick={() => act(() => { if (r.pfTyped(t, typing.name, typing.address)) setTyping(null); })}>Add this client</button>
              </div>
            </div>
          ) : (
            <div><button type="button" className="lw-b q" onClick={() => setTyping({ name: query, address: '' })}>Client not listed? Type it</button></div>
          )}
        </div>
        <div className="lw-pf">
          <div className="note">{st.clients.length ? (latest ? `The form prints pickup ${md(latest)}, the last stop. This row goes on the report only, not in the Tracker.` : plain(r.formLine(t, st, mode).text)) : 'Pick at least one stop.'}</div>
          {r.lastError && <div className="lw-warnbox">{plain(r.lastError)}</div>}
          <div className="lw-acts">
            {mode === 'add'
              ? <button type="button" className="lw-b" onClick={() => act(() => r.removeInvTicket(t), 'advance')}>Take it off the invoice</button>
              : <button type="button" className="lw-b" onClick={() => act(() => r.cancelPaperEdit())}>Cancel</button>}
            {mode === 'add'
              ? <button type="button" className="lw-b p" disabled={!st.clients.length || !off} onClick={() => act(() => { r.addPaperFromForm(t); }, 'advance')}>Add ticket with {count(st.clients.length, 'stop')}</button>
              : <button type="button" className="lw-b p" onClick={() => act(() => { r.savePaperEdit(); })}>Save</button>}
          </div>
        </div>
      </aside>
    );
  }

  // ---- A trap size ---------------------------------------------------------------------------------------------------------
  async function saveSize(propertyId: number, gallons: number) {
    setBusy('size'); setErr('');
    try {
      await okJson(await api.post('save_size', { property_id: propertyId, gallons }));
      setPickSize({}); setCustomSize('');
      await pullFresh(advance);
    } catch (e) { setErr(msg(e)); } finally { setBusy(''); }
  }
  function renderSizes(t: string) {
    const missing = board ? board.stops.filter(s => s.ticket === t && s.gallons == null) : [];
    const seen = new Set<string>();
    const props = missing.filter(s => { const k = `${s.property_id}`; if (seen.has(k)) return false; seen.add(k); return true; });
    if (!props.length) return <div className="lw-warnbox">Its property could not be read here. Add the size in the Client App, then press Reload.</div>;
    return props.map(s => {
      const pid = s.property_id;
      const v = pid == null ? 0 : (pickSize[pid] || 0);
      const custom = customSize.replace(/\D/g, '');
      const value = v || (custom ? +custom : 0);
      return (
        <div key={String(pid ?? s.visit_id)}>
          <div className="lw-sect" style={{ display: 'grid', gap: 1 }}>{s.client_name} <small>{[s.client_code, s.address].filter(Boolean).join(', ')}</small></div>
          {pid == null ? <div className="lw-warnbox">This visit has no property. Fix it in the Client App.</div> : (
            <>
              <div className="lw-sizes" role="group" aria-label="Trap size in gallons">
                {[250, 500, 750, 1000, 1500].map(g => (
                  <button type="button" key={g} className={v === g ? 'on' : ''} aria-pressed={v === g} onClick={() => { setCustomSize(''); setPickSize({ [pid]: g }); }}>{int(g)}</button>
                ))}
              </div>
              <label className="lw-fld" style={{ marginTop: 8 }}>Another size <small>From 1 to 20,000 gallons</small>
                <input className="lw-inp" inputMode="numeric" value={customSize} onChange={e => { setPickSize({}); setCustomSize(e.target.value); }} />
              </label>
              <div className="lw-acts" style={{ marginTop: 8, justifyContent: 'flex-end' }}>
                <button type="button" className="lw-b p" disabled={!value || value > 20000 || busy === 'size'} onClick={() => saveSize(pid, value)}>{busy === 'size' ? 'Saving' : value ? `Save ${int(value)} gal` : 'Save the size'}</button>
              </div>
            </>
          )}
        </div>
      );
    });
  }

  // ---- The panel ------------------------------------------------------------------------------------------------------------
  function renderNotes(t: string) {
    if (!vm) return null;
    const notes = vm.decisions.filter(d => d.ticket === t && !QUEUE_ORDER.includes(d.kind) && !['off_form', 'fetch_note'].includes(d.kind));
    const seen = new Set<string>();
    const list = notes.filter(d => { const k = `${d.rule}|${d.detail}`; if (seen.has(k)) return false; seen.add(k); return true; });
    if (!list.length) return null;
    return (
      <div><div className="lw-sect">Worth a look <small>{list.length}</small></div>
        {list.map(d => <div className="lw-find" key={`${d.rule}${d.detail}`}><b>{plain(d.title)}</b><small>{plain(d.detail)}</small></div>)}
      </div>
    );
  }
  function renderAllSet() {
    if (!vm || !r) return null;
    const done = Object.keys(ui.acks).length;
    return (
      <aside className="lw-panel">
        <div className="lw-ph">
          <div className="lw-pt"><b>All set</b><span className="lw-chip ok"><Ic d={I.check} /> Nothing left to decide</span></div>
          <p>{count(vm.onReport.length, 'ticket')} on this report. Tap any pin to look at it, or run the check.</p>
        </div>
        {done > 0 && <div className="lw-pb"><p style={{ margin: 0, fontSize: 12.5, color: 'var(--lw-ink2)' }}>You answered {count(done, 'question')}. Open a ticket to change an answer.</p></div>}
      </aside>
    );
  }
  function renderPanel() {
    if (!vm || !r) return null;
    if (!sel) return compact ? null : renderAllSet();
    const it = vm.items.find(i => i.t === sel) || null;
    const d = pendingD;
    if (d?.kind === 'number_no_ticket' || editing) return renderPicker(sel, it);
    const i = d && d.index != null ? d.index : (it?.l ? r.LOADS.indexOf(it.l) : -1);
    const facts = it ? renderFacts(it, sel) : null;
    const foot = (children: ReactNode, note?: ReactNode) => <div className="lw-pf">{note && <div className="note">{note}</div>}<div className="lw-acts">{children}</div></div>;
    const body = (children: ReactNode) => <div className="lw-pb">{children}</div>;
    const done = (fn: () => void) => act(fn, 'advance');
    const route = it?.l ? <div><div className="lw-sect">Stops</div>{renderStops(sel, it.l)}</div> : null;

    if (d) switch (d.kind) {
      case 'date_differs': {
        const inv = String(d.invoiceDate || ''), row = String(d.rowDate || '');
        const v = ans.date || inv;
        return (
          <aside className={panelClass}>
            {panelHead(sel, warnChip('Dates differ'), 'The invoice and our ticket disagree on the offload date.')}
            {body(<>{facts}<div>
              {tile(v === inv, `${md(inv)}, the invoice’s`, 'The county’s paper. Its Service Date is the offload date.', () => setAns({ date: inv }), 'a')}
              {tile(v === row, `${md(row)}, our ticket’s`, 'What the driver logged.', () => setAns({ date: row }), 'b')}
              {d.pickupAfterInvoiceDate ? <div className="lw-warnbox">The pickup on this ticket is after {md(inv)}. Check the paper before using that date.</div> : null}
            </div>{route}</>)}
            {foot(<button type="button" className="lw-b p" onClick={() => done(() => { if (v === inv && d.canUseInvoice) r.useInvoiceDate(sel); ack(d); })}>Use {md(v)}</button>)}
          </aside>
        );
      }
      case 'truck_differs': {
        const inv = String(d.invoiceDecal || d.rowDecal || ''), other = String((d.rowDecal && d.rowDecal !== d.invoiceDecal ? d.rowDecal : d.systemDecal) || '');
        const v = ans.truck || inv;
        return (
          <aside className={panelClass}>
            {panelHead(sel, warnChip('Trucks differ'), 'The truck decides the gallons, so two trucks are two quantities.')}
            {body(<>{facts}<div>
              {tile(v === inv, decalLine(inv), 'The invoice’s. It is the paper the county is paid against.', () => setAns({ truck: inv }), 'a')}
              {other && other !== inv ? tile(v === other, decalLine(other), 'Ours.', () => setAns({ truck: other }), 'b') : null}
            </div>{route}</>)}
            {foot(<button type="button" className="lw-b p" onClick={() => done(() => {
              if (v === inv) { if (d.canUseInvoice) r.useInvoiceDecal(i); } else r.setLoadDecal(i, v);
              ack(d);
            })}>Use {v}</button>)}
          </aside>
        );
      }
      case 'dumped_not_billed': {
        const v = ans.nb || 'leave';
        return (
          <aside className={panelClass}>
            {panelHead(sel, warnChip('Not on the invoice'), 'Dumped inside this invoice’s dates, but the county did not bill it.')}
            {body(<>{facts}<div>
              {tile(v === 'leave', 'Leave it off', 'It stays pending for its own invoice. The invoice decides the month.', () => setAns({ nb: 'leave' }), 'a')}
              {tile(v === 'file', 'File it on this report', 'The form will not match the county’s invoice.', () => setAns({ nb: 'file' }), 'b')}
            </div>{route}</>)}
            {foot(<button type="button" className="lw-b p" onClick={() => done(() => {
              if (v === 'file') { ui.ticks[sel] = true; r.setIncluded(i, true); }
              ack(d);
            })}>{v === 'file' ? 'File it' : 'Leave it off'}</button>)}
          </aside>
        );
      }
      case 'waiting_on_size':
        return (
          <aside className={panelClass}>
            {panelHead(sel, warnChip('Needs a size'), 'Dumped out of county, so its gallons come from each client’s trap size, and one has none on file.')}
            {body(<>{facts}{renderSizes(sel)}{route}</>)}
            {foot(<button type="button" className="lw-b" onClick={() => done(() => ack(d))}>Leave it waiting</button>, 'Saved on the property, so next month it is already known. It only fills a size that is missing.')}
          </aside>
        );
      case 'not_manifest_number':
        return (
          <aside className={panelClass}>
            {panelHead(sel, warnChip('Not a manifest number'), plain(ruleInfo('manifest_number_shape').explain))}
            {body(<>{facts}{route}</>)}
            {foot(<>
              <a className="lw-b" href={`${manifestsUrl}?q=${encodeURIComponent(sel)}`}>Open in Manifests</a>
              <button type="button" className="lw-b p" onClick={() => done(() => { if (i >= 0 && !it?.l?._excluded) { ui.ticks[sel] = false; r.setIncluded(i, false); } ack(d); })}>Leave it off</button>
            </>)}
          </aside>
        );
      case 'unresolved_gallons':
        return (
          <aside className={panelClass}>
            {panelHead(sel, warnChip('No gallons'), 'The form cannot print a quantity nobody knows. Name the truck from the Decal column, or leave it off.')}
            {body(<>{facts}<div>{Object.keys(DECAL_GALLONS).map(k => tile(ans.truck === k, decalLine(k), 'From the Decal column on the paper', () => setAns({ truck: k }), k))}</div>{route}</>)}
            {foot(<>
              <button type="button" className="lw-b" onClick={() => done(() => r.blockerLeaveOff(i))}>Leave it off</button>
              <button type="button" className="lw-b p" disabled={!ans.truck} onClick={() => done(() => r.blockerSetDecal(i, ans.truck))}>Use {ans.truck || 'this truck'}</button>
            </>)}
          </aside>
        );
      case 'pickup_after_offload':
        return (
          <aside className={panelClass}>
            {panelHead(sel, warnChip('Dates cross'), `This ticket says the pickup on ${md(String(d.pickup || ''))} came after the dump on ${md(String(d.offload || ''))}. One of the dates is wrong.`)}
            {body(<>{facts}{route}</>)}
            {foot(<>
              <button type="button" className="lw-b" onClick={() => done(() => { ui.ticks[sel] = false; r.setIncluded(i, false); })}>Leave it off</button>
              <button type="button" className="lw-b p" onClick={() => done(() => ack(d))}>I checked the paper, keep it</button>
            </>)}
          </aside>
        );
      case 'archived_on_invoice':
        return (
          <aside className={panelClass}>
            {panelHead(sel, warnChip('Archived'), plain(d.detail))}
            {body(<>{facts}</>)}
            {foot(<>
              <button type="button" className="lw-b" onClick={() => done(() => r.removeInvTicket(sel))}>Take it off the invoice</button>
              <button type="button" className="lw-b p" disabled={busy === 'unarchive'} onClick={async () => {
                setBusy('unarchive'); setErr('');
                try { const j = await okJson<FetchResponse>(await api.post('unarchive', { ticket: sel })); done(() => r.applyRestored(sel, j)); } catch (e) { setErr(msg(e)); } finally { setBusy(''); }
              }}>Restore it</button>
            </>)}
          </aside>
        );
      case 'reader_candidate':
        return (
          <aside className={panelClass}>
            {panelHead(sel, warnChip('Not sure'), plain(d.detail))}
            {foot(<>
              <button type="button" className="lw-b" onClick={() => done(() => ack(d))}>Not a ticket</button>
              <button type="button" className="lw-b p" onClick={() => done(() => r.acceptCandidate(sel))}>Add it to the invoice</button>
            </>)}
          </aside>
        );
      case 'report_shape': {
        const s = String(d.suggest || '');
        return (
          <aside className={panelClass}>
            {panelHead(MONTH_KEY, warnChip('Check the month'), plain(d.detail))}
            {foot(<>
              <button type="button" className="lw-b" onClick={() => done(() => ack(d))}>Keep {monthLabel(r.ym)}</button>
              {s && <button type="button" className="lw-b p" onClick={() => done(() => r.applyMonth(s))}>Change to {monthLabel(s)}</button>}
            </>)}
          </aside>
        );
      }
      default:
    }

    // Nothing to decide on this ticket: look at it, leave it off, put it back.
    if (!it || !it.l) return compact ? null : renderAllSet();
    const l = it.l;
    const paper = !!l._paper;
    const held = it.held;
    const otherMonth = it.ooc && offloadMonth(it.date) !== r.ym;
    const guard = r.archiveGuard(l);
    const acked = Object.keys(ui.acks).filter(k => k.split('|')[1] === sel);
    const chip = it.on ? <span className={`lw-chip ${it.ooc ? 'brow' : 'ok'}`}>{it.ooc ? 'Out of county' : paper ? 'Added by hand' : 'Ready'}</span>
      : held ? <span className="lw-chip warn">Waiting on a size</span>
        : otherMonth ? <span className="lw-chip idle">Its own month</span> : <span className="lw-chip idle">Left off</span>;
    const lead = it.on ? (it.ooc ? 'Not on the county’s invoice. Its gallons come from the trap sizes on file.' : paper ? 'On this report, built from real visits. It stays out of the Tracker.' : 'On the invoice and in our system. Nothing to do.')
      : otherMonth ? `Dumped in ${monthLabel(offloadMonth(it.date) || '')}. A load out of county belongs to its dump month, so this report leaves it off.`
        : held ? 'It prints nothing until the size is on file.' : 'Not on this report. It stays pending.';
    return (
      <aside className={panelClass}>
        {panelHead(sel, chip, lead)}
        {body(<>
          {facts}
          {renderTruck(sel, l)}
          {held && renderSizes(sel)}
          {renderNotes(sel)}
          <div><div className="lw-sect">Stops</div>{renderStops(sel, l)}</div>
          {arch.open && !guard && (
            <div className="lw-card" style={{ padding: 12, display: 'grid', gap: 8 }}>
              <div className="lw-sect" style={{ margin: 0 }}>Why archive it? <small>Nothing is deleted. It can be restored.</small></div>
              {ARCHIVE_REASONS.map(a => tile(arch.reason === a[0], a[1], a[2], () => setArch({ ...arch, reason: a[0] }), a[0]))}
              {arch.reason === 'duplicate' && <label className="lw-fld">The real ticket&rsquo;s number<input className="lw-inp" inputMode="numeric" value={arch.dup} onChange={e => setArch({ ...arch, dup: e.target.value })} /></label>}
              {arch.reason === 'other' && <label className="lw-fld">Say why<input className="lw-inp" value={arch.text} onChange={e => setArch({ ...arch, text: e.target.value })} /></label>}
              <div className="lw-acts" style={{ justifyContent: 'flex-end' }}>
                <button type="button" className="lw-b" onClick={() => setArch({ open: false, reason: '', text: '', dup: '' })}>Cancel</button>
                <button type="button" className="lw-b p" disabled={busy === 'archive'} onClick={async () => {
                  const b = r.archiveBody(sel, arch.reason, arch.text, arch.dup);
                  if (b.err || !b.body) { setErr(b.err || 'Nothing to archive.'); return; }
                  setBusy('archive'); setErr('');
                  try { const j = await okJson<FetchResponse & { record?: unknown }>(await api.post('archive', b.body)); done(() => r.applyArchived(sel, j)); } catch (e) { setErr(msg(e)); } finally { setBusy(''); }
                }}>Archive it</button>
              </div>
            </div>
          )}
        </>)}
        {canEdit && foot(<>
          {acked.length > 0 && <button type="button" className="lw-b" onClick={() => act(() => { acked.forEach(k => { delete ui.acks[k]; }); })}><Ic d={I.redo} /> Change my answer</button>}
          {paper && <button type="button" className="lw-b" onClick={() => act(() => { r.openPaperEdit(sel); })}>Change the stops</button>}
          {!guard && !arch.open && <button type="button" className="lw-b" onClick={() => setArch({ ...arch, open: true })}>Archive</button>}
          {!held && !otherMonth && (it.on
            ? <button type="button" className="lw-b" onClick={() => act(() => { ui.ticks[sel] = false; r.setIncluded(r.LOADS.indexOf(l), false); })}>Leave it off this report</button>
            : <button type="button" className="lw-b" onClick={() => act(() => { ui.ticks[sel] = true; r.setIncluded(r.LOADS.indexOf(l), true); })}>Put it back</button>)}
        </>)}
      </aside>
    );
  }

  // ---- The board --------------------------------------------------------------------------------------------------------------
  function pinClass(it: Item) {
    if (stage === 'start' || stage === 'reading') {
      if (it.on && it.ooc) return 'ooc';
      if (stage === 'reading') {
        const inv = vm?.invoice || [];
        const k = inv.indexOf(it.t);
        if (k >= 0 && k < readN) return `${it.need ? 'need' : 'ok'}${k === readN - 1 ? ' lit' : ''}`;
      }
      return 'idle';
    }
    if (it.need) return 'need';
    if (!it.on) return 'off';
    return it.ooc ? 'ooc' : 'ok';
  }
  const pinIcon = (c: string) => (c.startsWith('need') ? I.bang : c === 'off' ? I.dash : c === 'idle' ? '' : I.check);
  function renderBoard() {
    if (!vm || !board) return null;
    const { lo, days } = vm;
    const x = (n: number) => ((Math.min(days - 1, Math.max(0, n - lo)) + 0.5) / days) * 100;
    const weekends: number[] = [];
    const labels: { n: number; text: string }[] = [];
    for (let n = lo; n < lo + days; n++) {
      const dow = new Date(n * 864e5).getUTCDay();
      if (dow === 0 || dow === 6) weekends.push(n);
      if (dow === 1) labels.push({ n, text: `${MONTHS[new Date(n * 864e5).getUTCMonth()].slice(0, 3)} ${new Date(n * 864e5).getUTCDate()}` });
    }
    const trucks = [...board.trucks].sort((a, b) => (a.decal ? 0 : 1) - (b.decal ? 0 : 1) || (b.decal || '').localeCompare(a.decal || ''));
    const stack: Record<string, number> = {};
    const laneY = (id: number) => trucks.findIndex(t => t.id === id) * 92 + 46;
    const selected = sel && stage === 'board' ? vm.items.find(i => i.t === sel) : null;
    let overlay: ReactNode = null;
    if (selected && selected.lane != null && selected.date && gridW > 0) {
      const px = (d: string) => ((Math.min(days - 1, Math.max(0, dayNo(d) - lo)) + 0.5) / days) * gridW;
      const end: [number, number] = [px(selected.date), laneY(selected.lane)];
      const form = pickerT === selected.t && r ? r.formFor(selected.t).clients : [];
      const fromForm = form.map(c => {
        const v = visits.find(y => String(y.visit_id) === String(c._visit_id ?? ''));
        return { date: String(c._visit_date || ''), vehicle: v?.vehicle_id ?? selected.lane };
      }).filter(s => s.date);
      const stops = fromForm.length ? fromForm : board.stops.filter(s => s.ticket === selected.t && s.pickup_date).map(s => ({ date: String(s.pickup_date), vehicle: s.vehicle_id }));
      const seen: Record<string, number> = {};
      const dots = stops.map(s => {
        const veh = s.vehicle != null && trucks.some(t => t.id === s.vehicle) ? s.vehicle : (selected.lane as number);
        const key = `${veh}|${s.date}`;
        seen[key] = (seen[key] || 0) + 1;
        return [px(s.date), laneY(veh) + 18 + (seen[key] - 1) * 7] as [number, number];
      });
      overlay = (
        <svg key={animRoute} className="lw-ov" aria-hidden="true" viewBox={`0 0 ${gridW} ${trucks.length * 92}`}>
          {dots.map(([a, b], k) => <path key={`p${k}`} pathLength={1} className="draw" d={`M${a} ${b} C ${a + (end[0] - a) * 0.5} ${b}, ${a + (end[0] - a) * 0.5} ${end[1]}, ${end[0]} ${end[1]}`} />)}
          {dots.map(([a, b], k) => <circle key={`c${k}`} cx={a} cy={b} r={3.5} />)}
        </svg>
      );
    }
    return (
      <>
        <div className="lw-grid" ref={gridRef}>
          <div className="lw-days">{labels.map(l => <span key={l.n} style={{ left: `${x(l.n)}%` }}>{l.text}</span>)}</div>
          {trucks.map(tr => {
            const pins = vm.placed.filter(i => i.lane === tr.id && i.date);
            return [
              <div className="lw-laneh" key={`h${tr.id}`}>{badge(tr)}<div>{tr.name}<small>{tr.decal || 'No decal'}</small></div></div>,
              <div className="lw-lane" key={`l${tr.id}`} style={{ '--lc': tr.color || '#64748b' } as CSSProperties}>
                {weekends.map(n => <i className="lw-we" key={n} style={{ left: `${((n - lo) / days) * 100}%`, width: `${100 / days}%` }} />)}
                {pins.map(it => {
                  const c = pinClass(it);
                  const on = sel === it.t;
                  const k = `${tr.id}|${it.date}`;
                  stack[k] = (stack[k] || 0) + 1;
                  const shift = [0, -29, 29, -14, 14][(stack[k] - 1) % 5];
                  const icon = pinIcon(c);
                  return (
                    <button type="button" key={it.t} className={`lw-pin ${c} ${on ? 'sel' : ''}`} style={{ left: `${x(dayNo(it.date))}%`, top: `calc(50% + ${shift}px)`, background: c.startsWith('ok') ? (tr.color || undefined) : undefined }}
                      aria-label={`Ticket ${it.t}, dumped ${md(it.date)}`} title={`#${it.t}, dumped ${md(it.date)}`} disabled={stage !== 'board'} onClick={() => pick(it.t)}>
                      {icon && <Ic d={icon} />}
                      {(on || c.startsWith('need')) && <span className="lw-tag">{it.t}</span>}
                    </button>
                  );
                })}
              </div>,
            ];
          })}
          {overlay}
        </div>
        <div className="lw-legend">
          <span><i style={{ background: 'var(--lw-ink2)' }} />Ready, in the truck&rsquo;s color</span>
          <span><i style={{ background: 'var(--lw-brand)' }} />Needs you</span>
          <span><i style={{ background: 'var(--lw-pur)' }} />Out of county</span>
          <span><i style={{ boxShadow: 'inset 0 0 0 2px var(--lw-line2)' }} />Left off</span>
        </div>
      </>
    );
  }
  function rowFor(it: Item) {
    const c = pinClass(it);
    const chip = it.need ? <span className="lw-chip warn">Needs you</span>
      : it.on ? (it.ooc ? <span className="lw-chip brow">Out of county</span> : <span className="lw-chip ok">Ready</span>)
        : it.held ? <span className="lw-chip warn">Size</span> : <span className="lw-chip idle">Left off</span>;
    const names = (it.l?.facilities || []).map(f => String(f.name || ''));
    const label = it.need ? WHY[it.need.kind] : names.length ? `${names[0]}${names.length > 1 ? ` and ${names.length - 1} more` : ''}` : 'No stops yet';
    return (
      <button type="button" key={it.t} className={`lw-row ${sel === it.t ? 'sel' : ''}`} data-pin={c} onClick={() => pick(it.t)}>
        {badge(truckById(it.lane))}
        <span className="bd"><b>#{it.t}</b><small>{label}</small></span>
        {chip}
      </button>
    );
  }
  function renderList() {
    if (!vm) return null;
    const rank = (i: Item) => vm.queue.findIndex(q => q === i.need);
    const need = vm.items.filter(i => i.need).sort((a, b) => rank(a) - rank(b));
    const rest = vm.placed.filter(i => !i.need);
    const byDay = new Map<string, Item[]>();
    rest.forEach(i => { byDay.set(i.date, [...(byDay.get(i.date) || []), i]); });
    return (
      <div className="lw-lst">
        {need.length > 0 && <><div className="lw-dh need">Needs you</div>{need.map(rowFor)}</>}
        {[...byDay.keys()].sort().reverse().map(d => <div key={d} className="lw-q"><div className="lw-dh">Dumped {md(d)}</div>{(byDay.get(d) || []).map(rowFor)}</div>)}
      </div>
    );
  }
  function renderQueueStrip() {
    if (!vm || !vm.queue.length) return null;
    return (
      <div className="lw-q">
        <div className="lw-sect">Needs you <small>{int(vm.queue.length)} left</small></div>
        {vm.queue.map(q => {
          const k = keyOf(q);
          const it = vm.items.find(i => i.t === k);
          return (
            <button type="button" key={`${q.kind}${k}`} className={`lw-row ${sel === k ? 'sel' : ''}`} onClick={() => pick(k)}>
              {badge(truckById(it?.lane ?? null))}
              <span className="bd"><b>{k === MONTH_KEY ? monthLabel(r?.ym) : `#${k}`}</b><small>{WHY[q.kind]}</small></span>
              {it?.date && <span className="when">{md(it.date)}</span>}
            </button>
          );
        })}
      </div>
    );
  }

  // ---- The steps and the header --------------------------------------------------------------------------------------------------
  // back: the check step's "< Back to edit" (Fred, 2026-11-21, Trello #238), in the place of "< Monthly Report".
  function renderHead(n: number, back?: { label: string; go: () => void }) {
    if (!r) return null;
    const months = [shiftYm(r.ym, -1), r.ym, shiftYm(r.ym, 1)];
    const labels = ['Invoice', 'Tickets', 'Check and download', 'Record'];
    return (
      <>
        <div className="lw-fhead">
          {back
            ? <button type="button" className="lw-b q lw-back" onClick={back.go}><Ic d={I.back} /> {back.label}</button>
            : <button type="button" className="lw-b q lw-back" onClick={() => { if (saveTimer.current) { clearTimeout(saveTimer.current); void saveNow(); } rulesRef.current = null; void loadHome(); }}><Ic d={I.back} /> Monthly Report</button>}
          <h1>{monthLabel(r.ym)}</h1>
          {stage !== 'wait' && (
            <div className="lw-months" role="group" aria-label="Report month">
              {months.map(m => <button type="button" key={m} className={m === r.ym ? 'on' : ''} aria-pressed={m === r.ym} onClick={() => { r.applyMonth(m); bump(); if (savedAt) scheduleSave(); }}>{MONTHS[+m.slice(5, 7) - 1].slice(0, 3)}</button>)}
            </div>
          )}
          {savedAt && !saveErr && <span className="lw-saved"><Ic d={I.check} /> Saved {clock(savedAt)}{savedBy && savedBy !== ov?.me.name ? ` by ${savedBy}` : ''}</span>}
        </div>
        {saveErr && <div className="lw-err" role="alert"><span>{saveErr}</span><button type="button" className="lw-b" onClick={() => void saveNow()}>Save again</button></div>}
        <div className="lw-steps" aria-label="Steps">
          {labels.map((t, i) => (
            <span key={t} style={{ display: 'contents' }}>
              {i > 0 && <span className={`lw-rt ${i < n - 1 ? 'done' : ''}`} />}
              <span className={`lw-st ${i + 1 < n ? 'done' : i + 1 === n ? 'now' : ''}`}><i>{i + 1 < n ? <Ic d={I.check} style={{ width: 11, height: 11 }} /> : i + 1}</i><span>{t}</span></span>
            </span>
          ))}
        </div>
      </>
    );
  }
  // ---- The invoice box, before and after ----------------------------------------------------------------------------------------------
  function renderUpload() {
    const u = upl;
    if (!u) return null;
    const small = `${mb(u.file.size)}, the county\u2019s invoice`;
    const steps = (
      <ol className="lw-up-steps">
        {STEPS.map((w, k) => {
          const done = k < u.at || u.state === 'ok', now = k === u.at && u.state !== 'ok', bad = now && u.state === 'bad';
          const server = now && (k > 0 || u.sent >= 1);
          const em = done ? secs(u.times[k] ?? 0) : bad ? (k === 0 ? `${Math.round(u.sent * 100)}%` : secs(u.times[k] ?? 0))
            : now ? (k === 0 && u.sent < 1 ? `${Math.round(u.sent * 100)}%` : secs(Date.now() - u.stepAt)) : '';
          return (
            <li key={w} className={done ? 'done' : bad ? 'bad' : now ? 'now' : ''}>
              <i className={server && !bad ? 'spin' : ''}>{done ? <Ic d={I.check} /> : bad ? '!' : server ? '' : k + 1}</i>
              <span>{w}</span>{em && <em>{em}</em>}
            </li>
          );
        })}
      </ol>
    );
    const bar = (
      <div className="lw-up-bar" aria-hidden="true">
        {STEPS.map((w, k) => {
          const done = k < u.at || u.state === 'ok', now = k === u.at && u.state !== 'ok';
          const width = done ? 100 : now && k === 0 ? u.sent * 100 : now && u.state === 'bad' ? 100 : 0;
          const cls = u.state === 'ok' ? 'okk' : now && u.state === 'bad' ? 'bad' : now && u.state === 'going' && (k > 0 || u.sent >= 1) ? 'wait' : '';
          return <span key={w} className={cls}><b style={{ width: `${width}%` }} /></span>;
        })}
      </div>
    );
    if (u.state !== 'going') {
      const ok = u.state === 'ok';
      return (
        <div className={`lw-up ${ok ? 'ok' : 'bad'}`} role={ok ? 'status' : 'alert'}>
          <div className="lw-up-head">
            <span className="ic" aria-hidden="true">{ok ? <Ic d={I.check} /> : '!'}</span>
            <span className="t"><b>{u.title}</b>{u.text && <span>{u.text}</span>}<small>{ok ? `${u.file.name}, ${mb(u.file.size)}, in ${secs(u.times.reduce((a, t) => a + t, 0))}` : `${u.file.name}, ${small}`}</small></span>
            {!ok && <button type="button" className="lw-up-x" aria-label="Close" onClick={() => setUpl(null)}><Ic d={I.x} /></button>}
          </div>
          {!ok && <>{steps}{bar}</>}
          {!ok && !!u.actions?.length && (
            <div className="lw-up-act">{u.actions.map(a => <button key={a.label} type="button" className={`lw-b ${a.primary ? 'p' : ''}`} onClick={a.onClick}>{a.label}</button>)}</div>
          )}
        </div>
      );
    }
    return (
      <div className="lw-up">
        <p className="lw-sr" role="status">{`${STEPS[Math.min(u.at, 2)]}, ${u.file.name}`}</p>
        <div className="lw-up-file">
          <span className="lw-up-thumb" aria-hidden="true">{kindOf(u.file).slice(0, 4)}</span>
          <span className="lw-up-name"><b>{u.file.name}</b><small>{small}</small></span>
          {u.at === 0 && u.sent < 1 && <button type="button" className="lw-b" onClick={() => { u.abort.abort(); setUpl(null); }}>Cancel</button>}
        </div>
        {steps}{bar}
        <p className="lw-up-note">{u.at === 0 && u.sent < 1 ? <><b>{mb(u.bytes)} of {mb(u.file.size)}</b> sent.</> : u.note}</p>
      </div>
    );
  }
  function renderDrop() {
    if (!r) return null;
    if (upl) return renderUpload();
    const list = parseTickets(r.invoiceText) || [];
    const onFile = (f?: File | null) => { if (f) void readFile(f); };
    return (
      <>
        <label className={`lw-drop ${overDrop ? 'over' : ''}`} onDragOver={e => { e.preventDefault(); setOverDrop(true); }} onDragLeave={() => setOverDrop(false)}
          onDrop={e => { e.preventDefault(); setOverDrop(false); onFile(e.dataTransfer.files[0]); }}>
          <span className="lw-ic"><Ic d={I.file} /></span>
          <b>{busy === 'reading' ? 'Reading the invoice' : 'Drop the county’s invoice here'}</b>
          <small>PDF is best, a photo works too. It reads the number, tickets, dates and trucks.</small>
          <input type="file" hidden accept=".pdf,image/*" disabled={busy === 'reading' || !canEdit} onChange={e => { onFile(e.target.files?.[0]); e.target.value = ''; }} />
          <span className="lw-b p" style={{ marginTop: 6 }}>Choose a file</span>
        </label>
        <div><button type="button" className="lw-b q" onClick={() => setByHand(!byHand)}>No file? Type the ticket numbers by hand</button></div>
        {byHand && (
          <div className="lw-card" style={{ padding: '12px 14px', display: 'grid', gap: 8 }}>
            {renderAddNumber()}
            {list.length > 0 && <div className="lw-nums">{list.map(n => renderNum(n))}</div>}
            <label className="lw-fld" style={{ maxWidth: 260 }}>Invoice number <small>From the top of the paper</small>
              <input className="lw-inp" value={r.invoiceId} onChange={e => act(() => r.setInvoiceId(e.target.value))} />
            </label>
            <div><button type="button" className="lw-b p" disabled={!list.length} onClick={() => { setStage('board'); advance(); }}>Continue with {count(list.length, 'ticket')}</button></div>
          </div>
        )}
      </>
    );
  }
  function renderAddNumber() {
    if (!r) return null;
    return (
      <>
        <div className="lw-addrow">
          <input className="lw-inp" inputMode="numeric" placeholder="Ticket number" aria-label="Ticket number from the paper" value={typedNum} onChange={e => setTypedNum(e.target.value)} />
          <select className="lw-inp" aria-label="Truck" value={typedDecal} onChange={e => setTypedDecal(e.target.value)}>
            <option value="">Truck from the paper</option>
            {Object.keys(DECAL_GALLONS).map(d => <option key={d} value={d}>{decalLine(d)}</option>)}
          </select>
          <button type="button" className="lw-b" onClick={() => act(() => {
            const res = r.addInvTicket(typedNum, typedDecal);
            setTypedNote(res.ok ? '' : res.text);
            if (res.ok) { setTypedNum(''); setTypedDecal(''); }
          })}>Add</button>
        </div>
        {typedNote && <div className="lw-warnbox">{typedNote}</div>}
      </>
    );
  }
  function renderNum(n: string) {
    if (!r) return null;
    const missing = r.indexOfTicket(n) < 0;
    return (
      <span key={n} className={`lw-n ${missing ? 'miss' : ''}`}>
        <small>{(r.INV_DECALS[n] || r.PAPER_DECALS[n] || '').slice(-2)}</small>{n}
        <button type="button" className="lw-rm" aria-label={`Take ${n} off the invoice`} onClick={() => act(() => r.removeInvTicket(n))}><Ic d={I.x} /></button>
      </span>
    );
  }
  function renderInvoiceFold() {
    if (!r || !vm) return null;
    const list = vm.invoice || [];
    const status = r.invoiceStatus;
    const ocr = ui.parsed?.source === 'ocr';
    return (
      <details className="lw-fold">
        <summary>{r.invoiceId.trim() ? `Invoice ${r.invoiceId.trim()}` : 'The invoice'} <small>{count(list.length, 'ticket')}{ui.invoiceName ? `, read from ${ui.invoiceName}` : ''}</small><span className="sp lw-chip idle">Change</span></summary>
        <div className="in">
          {status && <div className={ocr || status.tone === 'bad' ? 'lw-warnbox' : 'lw-gps'}>{plain(status.text)}</div>}
          <div className="lw-inv2">
            <div style={{ display: 'grid', gap: 8 }}>
              <div className="lw-nums">{list.map(n => renderNum(n))}</div>
              {renderAddNumber()}
            </div>
            <div style={{ display: 'grid', gap: 8 }}>
              <label className="lw-fld">Invoice number<input className="lw-inp" value={r.invoiceId} onChange={e => act(() => r.setInvoiceId(e.target.value))} /></label>
              <label className="lw-b" style={{ cursor: 'pointer' }}>Drop a different invoice
                <input type="file" hidden accept=".pdf,image/*" onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void readFile(f); }} />
              </label>
            </div>
          </div>
        </div>
      </details>
    );
  }

  // ---- Stages -----------------------------------------------------------------------------------------------------------------------------
  function renderWork() {
    if (!vm || !r) return null;
    const pre = stage === 'start' || stage === 'reading';
    const v = view || (compact || !board ? 'list' : 'board');
    const needN = vm.queue.length;
    const total = vm.placed.length;
    if (compact && !pre && sel && !(pendingD === null && !vm.items.some(i => i.t === sel))) return <div className="lwt" data-stage={stage}>{renderPanel()}</div>;
    const oocOn = vm.onReport.filter(i => i.ooc).length;
    return (
      <div className="lwt" data-stage={stage}>
        {renderHead(pre ? 1 : 2)}
        {(!sel || pre) && errLine}
        {boardErr && <div className="lw-err" role="alert"><span>The board could not load: {boardErr}</span><button type="button" className="lw-b" onClick={() => void loadBoard(r)}>Try again</button></div>}
        {pull > 0 && (
          <div className="lw-warnbox" style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
            <span>{count(pull, 'new ticket')} came in since this work was saved.</span>
            <button type="button" className="lw-b" style={{ marginLeft: 'auto' }} onClick={() => { pullFresh().catch(e => setErr(msg(e))); }}>Pull them in</button>
          </div>
        )}
        {vm.notes.filter(n => ['block', 'warn'].includes(n.tone)).map(n => <div className="lw-warnbox" key={`${n.rule}${n.detail}`}><b>{plain(n.title)}.</b> {plain(n.detail)}</div>)}
        <input ref={pickRef} type="file" hidden accept=".pdf,image/*" onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void readFile(f); }} />
        {stage === 'start' && renderDrop()}
        {stage === 'reading' && renderUpload()}
        {stage === 'reading' && (
          <div className="lw-card" style={{ padding: '12px 14px' }}>
            <div className="lw-sect">Reading {ui.invoiceName || 'the invoice'} <small>{Math.min(readN, (vm.invoice || []).length)} of {(vm.invoice || []).length} rows</small></div>
            {(vm.invoice || []).slice(0, readN).slice(-3).map(n => (
              <div className="lw-invr" key={n}><b>{n}</b><span>{r.INV_DECALS[n] || ''}</span><span className="sp">{md(r.INV_DATES[n])}</span></div>
            ))}
          </div>
        )}
        {stage === 'board' && ui.parsed?.source === 'ocr' && (
          <div className="lw-warnbox"><b>This invoice was a photo or a scan, so it was read from the picture.</b> Count the ticket rows on the paper against the {count((vm.invoice || []).length, 'ticket')} read here, and check every digit.</div>
        )}
        {stage === 'board' && renderInvoiceFold()}
        {stage === 'board' && renderUpload()}
        <div className="lw-work">
          <div className="lw-col">
            <div className="lw-board">
              <div className="lw-btop">
                <b>{pre ? 'Tickets waiting to be matched' : `${count(total, 'ticket')} this month`}</b>
                {!compact && !pre && board && (
                  <div className="lw-seg" role="group" aria-label="View">
                    <button type="button" className={v === 'board' ? 'on' : ''} aria-pressed={v === 'board'} onClick={() => setView('board')}>Board</button>
                    <button type="button" className={v === 'list' ? 'on' : ''} aria-pressed={v === 'list'} onClick={() => setView('list')}>List</button>
                  </div>
                )}
                {!pre && canEdit && <button type="button" className={`lw-b q`} style={compact ? { marginLeft: 'auto' } : undefined} disabled={busy === 'reload'} onClick={() => { setBusy('reload'); pullFresh().catch(e => setErr(msg(e))).finally(() => setBusy('')); }}><Ic d={I.redo} /> Reload</button>}
              </div>
              {compact && pre ? <div className="lw-lst"><div className="lw-dh">Loaded and waiting: {count(vm.items.length, 'ticket')}</div></div> : v === 'board' ? renderBoard() : renderList()}
              {vm.older.length > 0 && (
                <details className="lw-older">
                  <summary style={{ cursor: 'pointer' }}>{count(vm.older.length, 'other ticket')} {vm.older.length === 1 ? 'is' : 'are'} waiting for {vm.older.length === 1 ? 'its' : 'their'} own month, not on this report.</summary>
                  <div className="lw-lst" style={{ padding: '8px 0 0' }}>{vm.older.map(rowFor)}</div>
                </details>
              )}
            </div>
            {!pre && !compact && renderQueueStrip()}
            {!pre && compact && vm.queue.length === 0 && renderAllSet()}
            {!pre && Object.keys(r.ARCHIVED).length > 0 && (
              <details className="lw-fold"><summary>Archived <small>{Object.keys(r.ARCHIVED).length}</small></summary>
                <div className="in">{Object.keys(r.ARCHIVED).map(t => (
                  <div className="lw-find" key={t} style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    <span style={{ flex: 1 }}><b>#{t}</b><small>{plain(r.ARCHIVED[t].reason)}{r.ARCHIVED[t].by ? `, by ${r.ARCHIVED[t].by}` : ''}</small></span>
                    {canEdit && <button type="button" className="lw-b" onClick={async () => {
                      setErr('');
                      try { const j = await okJson<FetchResponse>(await api.post('unarchive', { ticket: t })); act(() => r.applyRestored(t, j)); } catch (e) { setErr(msg(e)); }
                    }}>Restore</button>}
                  </div>
                ))}</div>
              </details>
            )}
          </div>
          {compact ? null : pre ? (
            <aside className="lw-panel">
              <div className="lw-ph"><div className="lw-pt"><b>What happens next</b></div>
                <p>The invoice decides which tickets go on the report. Each row it reads lights up its dump on the board. What can&rsquo;t be matched comes to you here, one at a time, already filled in.</p>
              </div>
            </aside>
          ) : renderPanel()}
        </div>
        {pre ? (
          <div className="lw-bar"><span className="tx">{stage === 'reading' ? 'Matching the invoice to our tickets' : <><b>{oocOn}</b> on this report so far, the out-of-county loads</>}</span></div>
        ) : (
          <div className="lw-bar">
            <span className="tx">{needN ? <><b>{needN} need{needN === 1 ? 's' : ''} you</b>, </> : <><b>All decided</b>, </>}<b>{int(vm.onReport.length)}</b> on this report, <b>{int(vm.gallons)}</b> gal</span>
            <span className="lw-prog" role="img" aria-label={`${total - needN} of ${total} decided`}><i style={{ width: `${total ? (Math.max(0, total - needN) / total) * 100 : 0}%` }} /></span>
            <span className="sp" style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 3 }}>
              <button type="button" className="lw-b p" disabled={!!needN || busy === 'check' || !canEdit} aria-describedby={needN && canEdit ? 'lw-check-why' : undefined} onClick={() => void runCheck()}>{busy === 'check' ? 'Checking' : 'Run the check'}</button>
              {needN && canEdit ? <small id="lw-check-why" style={{ fontSize: 12, opacity: 0.75 }}>Answer the {count(needN, 'question')} above first.</small> : null}
            </span>
          </div>
        )}
      </div>
    );
  }

  function renderCheck() {
    if (!vm || !r || !preview) return null;
    const review = (preview.findings || []).filter(f => !f.expected);
    const byRule = new Map<string, Finding[]>();
    review.forEach(f => byRule.set(f.rule, [...(byRule.get(f.rule) || []), f]));
    const strong = [...byRule.keys()].filter(k => ruleInfo(k).tone === 'block');
    const stale = r.flagsAreStale();
    return (
      <div className="lwt" data-stage="check">
        {renderHead(3, { label: 'Back to edit', go: () => setStage('board') })}
        {errLine}
        <div className="lw-chk">
          <div><iframe className="lw-form" title="The county's form, as it will be filed" sandbox="" srcDoc={preview.html} /></div>
          <div className="lw-side">
            <div className="lw-big">
              <div><b>{int(vm.onReport.length)}</b><span>tickets</span></div>
              <div><b>{int(vm.gallons)}</b><span>gallons</span></div>
            </div>
            {strong.length === 0
              ? <div className="lw-okbox"><Ic d={I.check} /><div>The bot&rsquo;s checks found nothing that stops this<small>Read what is left below, then compare the form to the paper.</small></div></div>
              : <div className="lw-warnbox"><b>{count(strong.length, 'thing')} to look at before approving.</b> They are at the top of the list below.</div>}
            {stale
              ? <div className="lw-warnbox">Something changed since this check, so it no longer matches. Run it again.</div>
              : tile(r.approved, 'This matches the paper', 'Changing anything locks this again.', () => act(() => r.setApproved(!r.approved)))}
            {!stale && (
              <div className="lw-fmt" role="group" aria-label="The file for the county">
                {tile(fmt === 'pdf', 'PDF', 'The county\u2019s form as one file. The one to email.', () => setFmt('pdf'), 'pdf')}
                {tile(fmt === 'xlsx', 'Excel', 'The same report as the bot\u2019s spreadsheet.', () => setFmt('xlsx'), 'xlsx')}
              </div>
            )}
            {/* Fred, 2026-11-21: "2 button which are "Download" and "Send Email"", "to the right". Send Email stays off until
                the county's address is set; until then the file is emailed by hand and recorded on the next step. */}
            <div className="lw-acts lw-chkacts">
              {stale
                ? <button type="button" className="lw-b p" disabled={busy === 'check'} onClick={() => void runCheck()}>Run the check again</button>
                : <>
                  <button type="button" className="lw-b" disabled={!r.canGenerate() || busy === 'generate'} onClick={() => void generate()}><Ic d={I.down} /> {busy === 'generate' ? (fmt === 'pdf' ? 'Making the PDF' : 'Building the file') : 'Download'}</button>
                  <button type="button" className="lw-b a" disabled={!sendOn || !canEdit || !r.canGenerate() || !!busy} title={sendOn ? undefined : "Works once we have the county's email address"}
                    onClick={() => { setCopies({ cc: settingCopies(ov?.county_cc), bcc: [], ccText: '', bccText: '', err: '' }); setDialog({ kind: 'send', label: monthLabel(r.ym), ym: r.ym, tickets: vm.onReport.length }); }}><Ic d={I.mail} /> Send Email</button>
                </>}
            </div>
            {!stale && <div style={{ fontSize: 12, color: 'var(--lw-ink2)' }}>{sendOn
              ? <>Send Email sends the file picked to {ov?.county_email} from contact@unclogme.com, and records the report as filed.</>
              : <>Send Email works once we have the county&rsquo;s email address. Until then, download the file and email it yourself.</>}</div>}
            {byRule.size > 0 && (
              <details className="lw-fold" open={strong.length > 0}>
                <summary>What the check says <small>{review.length}</small></summary>
                <div className="in">
                  {[...byRule.entries()].sort((a, b) => (ruleInfo(a[0]).tone === 'block' ? 0 : 1) - (ruleInfo(b[0]).tone === 'block' ? 0 : 1)).map(([rule, list]) => (
                    <div className="lw-find" key={rule}><b>{plain(ruleInfo(rule).title)}{list.length > 1 ? `, ${list.length}` : ''}</b><small>{plain(ruleInfo(rule).explain)}</small>
                      {list.slice(0, 6).map((f, i) => <small key={i}>{f.row_key ? `#${f.row_key}: ` : ''}{plain(f.detail)}</small>)}
                      {list.length > 6 && <small>and {list.length - 6} more.</small>}
                    </div>
                  ))}
                </div>
              </details>
            )}
          </div>
        </div>
      </div>
    );
  }
  function renderWait() {
    if (!r) return null;
    const g = r.GENERATED;
    return (
      <div className="lwt" data-stage="wait">
        {renderHead(4)}
        {errLine}
        <div className="lw-hero">
          <div><span className="lw-chip warn">Drafted, not filed</span><div className="lw-mo" style={{ fontSize: 30 }}>Waiting for the county</div><div className="lw-due">Email the file to the county. Come back here when they approve it.</div></div>
          <div className="lw-go"><div className="lw-acts">
            {/* Fred, 2026-11-21: "make a menu button from "Download" and it shows "PDF" and "Excel"". This page imports nothing
                from the app, so the menu is its own: the filters' lw-pop, with the roles of a menu. */}
            {draftId != null && (
              <div className="lw-popw" ref={dlBox} onKeyDown={e => {
                if (e.key === 'Escape' && dlOpen) { e.stopPropagation(); setDlAt(null); dlBox.current?.querySelector<HTMLElement>('[aria-haspopup]')?.focus(); return; }
                if (e.key === 'Tab') { setDlAt(null); return; }
                if (!dlOpen || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
                e.preventDefault();
                const items = [...(dlBox.current?.querySelectorAll<HTMLElement>('[role=menuitem]') || [])];
                const at = items.indexOf(document.activeElement as HTMLElement);
                items[(at + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus();
              }}>
                <button type="button" className="lw-b" aria-haspopup="menu" aria-expanded={dlOpen} disabled={busy.startsWith(`dl${draftId}`)} onClick={e => {
                  if (dlAt) { setDlAt(null); return; }
                  const b = e.currentTarget.getBoundingClientRect();
                  setDlAt({ top: b.bottom + 6, left: Math.max(8, Math.min(b.right - 160, window.innerWidth - 168)) });
                }}>
                  <Ic d={I.down} /> {busy === `dl${draftId}pdf` ? 'Making the PDF' : busy === `dl${draftId}` ? 'Downloading' : 'Download'} <Ic d={I.dn} />
                </button>
                {dlAt && (
                  <div className="lw-pop" role="menu" aria-label="Download as" data-lw-download style={{ position: 'fixed', top: dlAt.top, left: dlAt.left, right: 'auto', width: 160 }}>
                    <button type="button" role="menuitem" tabIndex={-1} onClick={() => { setDlAt(null); void download(draftId, `LWT_report_${r.ym}.pdf`); }}>PDF</button>
                    <button type="button" role="menuitem" tabIndex={-1} onClick={() => { setDlAt(null); void download(draftId, `LWT_report_${r.ym}.xlsx`); }}>Excel</button>
                  </div>
                )}
              </div>
            )}
            {g?.id && canEdit && <button type="button" className="lw-b p" onClick={() => setDialog({ kind: 'record', id: +(g.id as string), tickets: g.list || [], label: monthLabel(g.ym), invoice: g.invoice, period: g.ym })}>Record as filed</button>}
          </div></div>
        </div>
        {!g?.id && <div className="lw-err"><span>The file downloaded, but the service did not save a record of it. Generate it again before recording it.</span></div>}
        <div><button type="button" className="lw-b q" onClick={() => setStage('check')}><Ic d={I.back} /> Back to the check</button></div>
      </div>
    );
  }
  function renderHome() {
    if (!ov) {
      return (
        <div className="lwt">
          <div className="lw-head"><h1>Monthly Report</h1></div>
          {err ? <div className="lw-err" role="alert"><span>{err}</span><button type="button" className="lw-b" onClick={() => void loadHome()}>Try again</button></div> : <div className="lw-wait">Loading</div>}
        </div>
      );
    }
    const c = ov.current;
    const ym = ymOfLabel(c.period);
    const left = ym ? daysLeft(ym) : c.days_left;
    const mine = ov.rows.filter(x => x.ym === ym && !x.discarded);
    const filed = mine.find(x => x.filed);
    const draft = mine.find(x => !x.filed);
    const visible = historyRows(ov.rows, hist);
    const people = [...new Set(ov.rows.map(x => x.who).filter((w): w is string => !!w))].sort((a, b) => a.localeCompare(b));
    const years = [...new Set(ov.rows.map(yearOf))].sort().reverse();
    const SHOWS: [Show, string][] = [['live', 'Filed and drafts'], ['filed', 'Filed'], ['draft', 'Drafts'], ['discarded', 'Discarded']];
    const SORTS: [string, string][] = [['period:desc', 'Newest month'], ['period:asc', 'Oldest month'], ['fee:desc', 'Highest fee'], ['gallons:desc', 'Most gallons'], ['tickets:desc', 'Most tickets'], ['handled:desc', 'Recently handled']];
    const setView = (patch: Partial<HistoryView>) => setHist(h => ({ ...h, ...patch }));
    const clearFilters = () => setHist(h => ({ ...DEFAULT_VIEW, sort: h.sort, dir: h.dir }));
    const filtered = filterCount(hist);
    const sortNow = `${hist.sort}:${hist.dir}`;
    const sortAria = (key: SortKey) => (hist.sort !== key ? 'none' : hist.dir === 'asc' ? 'ascending' : 'descending');
    const sortBtn = (key: SortKey, label: string) => (
      <button type="button" className={`lw-hs ${hist.sort === key ? 'on' : ''}`} onClick={() => setHist(h => ({ ...h, sort: key, dir: h.sort === key ? (h.dir === 'asc' ? 'desc' : 'asc') : firstDir(key) }))}>
        {label}<Ic d={hist.sort === key && hist.dir === 'asc' ? I.up : I.dn} />
      </button>
    );
    const choice = (on: boolean, label: string, pick: () => void, key: string) => <button type="button" key={key} className={on ? 'on' : ''} aria-pressed={on} onClick={pick}>{label}</button>;
    const choosable = visible.filter(x => x.report);
    const chosen = choosable.filter(x => picked.has(x.id));
    const allPicked = choosable.length > 0 && chosen.length === choosable.length;
    const togglePicked = (id: number) => setPicked(p => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });
    const tone = (t: string) => (t === 'ok' ? 'ok' : t === 'warn' ? 'warn' : 'idle');
    const recordDlg = (x: FilingRow): DialogState => ({ kind: 'record', id: x.id, tickets: x.tickets || [], label: x.period, invoice: x.invoice_id, period: x.ym });
    const actions = (x: FilingRow) => (
      <span className="lw-acts" style={{ justifyContent: 'flex-end' }}>
        {x.report && <button type="button" className="lw-b" aria-label={`View ${x.period}`} onClick={() => void openReport(x)}><Ic d={I.eye} /> View</button>}
        {!x.filed && !x.discarded && canEdit && <button type="button" className="lw-b" onClick={() => setDialog(recordDlg(x))}>Record as filed</button>}
        {!x.filed && !x.discarded && canEdit && <button type="button" className="lw-b q" onClick={() => setDialog({ kind: 'discard', id: x.id, label: x.period })}>Discard</button>}
        {!!x.discarded && canEdit && <button type="button" className="lw-b" disabled={busy === `re${x.id}`} onClick={() => void restoreRow(x.id)}>Restore</button>}
      </span>
    );
    return (
      <div className="lwt" data-stage="home">
        <div className="lw-head"><h1>Monthly Report</h1><p>The county&rsquo;s form ST. One per month, emailed to the county by the 20th.</p></div>
        {errLine}
        {homeNote && <div className="lw-okbox"><Ic d={I.check} /><div>{homeNote}</div></div>}
        {homeWarn && <div className="lw-warnbox" role="alert">{homeWarn}</div>}
        <div className="lw-hero">
          <div>
            <span className={`lw-chip ${tone(c.tone)}`}>{filed && <Ic d={I.check} />}{homeWork && !draft && !filed ? 'In progress' : c.badge}</span>
            <div className="lw-mo">{c.period}</div>
            <div className="lw-due">{filed ? `Recorded${filed.who ? ` by ${filed.who}` : ''}.` : (left >= 0 ? `Due ${c.due}, ${count(left, 'day')} left` : `Due ${c.due}, ${count(-left, 'day')} late`)}</div>
          </div>
          <div className="lw-go">
            <div className="lw-acts">
              {filed && filed.report && <button type="button" className="lw-b" onClick={() => void download(filed.id, `LWT_report_${filed.ym}.xlsx`)}><Ic d={I.down} /> Download</button>}
              {draft && canEdit && <button type="button" className="lw-b" onClick={() => setDialog(recordDlg(draft))}>Record as filed</button>}
              {homeWork && !filed && !draft && canEdit && <button type="button" className="lw-b q" onClick={() => setDialog({ kind: 'startover', period: ym, label: c.period })}>Start over</button>}
              {!filed && canEdit && <button type="button" className={`lw-b ${draft ? '' : 'p'}`} disabled={!ym || busy === 'open' || busy === 'home'} onClick={() => void openFiling(ym)}>{busy === 'open' ? 'Opening' : homeWork ? 'Continue filing' : draft ? 'Open the tickets' : 'Start filing'}</button>}
            </div>
            {!canEdit && <span className="lw-hint">You can see the history here. Filing needs Edit in the DERM Tracker.</span>}
            {canEdit && !filed && !draft && <span className="lw-hint">{homeWork ? `Saved ${clock(homeWork.at)}${homeWork.by ? ` by ${homeWork.by}` : ''}.` : 'Everything unreported is already loaded. Have the county’s invoice ready.'}</span>}
          </div>
        </div>
        <div className="lw-hist">
          <div className="lw-hbar">
            <h3 className="lw-histt">Filing history</h3>
            <div className="lw-htools">
              <input type="search" className="lw-fq" aria-label="Search the filing history" placeholder="Search invoice, month or name" value={hist.q} onChange={e => setView({ q: e.target.value })} />
              <div className="lw-popw" ref={filtersBox}>
                <button type="button" className={`lw-b ${filtered ? 'p' : ''}`} aria-expanded={filtersOpen} aria-haspopup="true" onClick={() => setFiltersOpen(!filtersOpen)}><Ic d={I.filter} /> Filters{filtered ? ` (${filtered})` : ''}</button>
                {filtersOpen && (
                  <div className="lw-pop" role="group" aria-label="Filters">
                    <h4>Show</h4>
                    {SHOWS.map(([k, label]) => choice(hist.show === k, `${label} (${ov.rows.filter(x => showsRow(x, k)).length})`, () => setView({ show: k }), k))}
                    <hr /><h4>Handled by</h4>
                    {choice(!hist.who, 'Anyone', () => setView({ who: '' }), 'anyone')}
                    {people.map(w => choice(hist.who === w, w, () => setView({ who: w }), w))}
                    <hr /><h4>Year</h4>
                    {choice(!hist.year, 'Any year', () => setView({ year: '' }), 'any')}
                    {years.map(y => choice(hist.year === y, y, () => setView({ year: y }), y))}
                  </div>
                )}
              </div>
              <select className="lw-fsel" aria-label="Sort" value={sortNow} onChange={e => { const [sort, dir] = e.target.value.split(':'); setView({ sort: sort as SortKey, dir: dir as HistoryView['dir'] }); }}>
                {!SORTS.some(([v]) => v === sortNow) && <option value={sortNow}>Sort: by column</option>}
                {SORTS.map(([v, label]) => <option key={v} value={v}>Sort: {label}</option>)}
              </select>
            </div>
          </div>
          {filtered > 0 && (
            <div className="lw-pills">
              {hist.show !== 'live' && <button type="button" className="lw-pill" aria-label={`Remove the filter ${SHOWS.find(([k]) => k === hist.show)?.[1]}`} onClick={() => setView({ show: 'live' })}>{SHOWS.find(([k]) => k === hist.show)?.[1]}<Ic d={I.x} /></button>}
              {hist.who && <button type="button" className="lw-pill" aria-label={`Remove the filter ${hist.who}`} onClick={() => setView({ who: '' })}>{hist.who}<Ic d={I.x} /></button>}
              {hist.year && <button type="button" className="lw-pill" aria-label={`Remove the filter ${hist.year}`} onClick={() => setView({ year: '' })}>{hist.year}<Ic d={I.x} /></button>}
              <button type="button" className="lw-b q" onClick={clearFilters}>Clear filters</button>
            </div>
          )}
          <div className="lw-htbl" role="table" aria-label="Filing history">
            <div className="lw-hrow lw-hhead" role="row">
              <span className="lw-hck" role="columnheader">{choosable.length > 0 && <label className="lw-cku"><input type="checkbox" className="lw-ck" aria-label="Select all" checked={allPicked} ref={el => { if (el) el.indeterminate = chosen.length > 0 && !allPicked; }} onChange={() => setPicked(new Set(allPicked ? [] : choosable.map(x => x.id)))} /></label>}</span>
              <span className="lw-hper" role="columnheader" aria-sort={sortAria('period')}>{sortBtn('period', 'Period')}</span>
              <span className="lw-hcount" aria-live="polite">{chosen.length ? `${chosen.length} selected` : 'Select all'}</span>
              <span className="lw-hinv" role="columnheader" aria-sort={sortAria('invoice')}>{sortBtn('invoice', 'Invoice')}</span>
              <span className="lw-hn" role="columnheader" aria-sort={sortAria('tickets')}>{sortBtn('tickets', 'Tickets')}</span>
              <span className="lw-hn" role="columnheader" aria-sort={sortAria('gallons')}>{sortBtn('gallons', 'Gallons')}</span>
              <span className="lw-hn" role="columnheader" aria-sort={sortAria('fee')}>{sortBtn('fee', 'Fee')}</span>
              <span className="lw-hst" role="columnheader" aria-sort={sortAria('status')}>{sortBtn('status', 'Status')}</span>
              <span className="lw-hem" role="columnheader">Email</span>
              <span className="lw-hwho" role="columnheader" aria-sort={sortAria('who')}>{sortBtn('who', 'Handled by')}</span>
              <span className="lw-hact" role="columnheader"><button type="button" className={`lw-b ${chosen.length ? 'p' : ''}`} disabled={!chosen.length || busy === 'dlmany'} onClick={() => void downloadPicked(chosen)}><Ic d={I.down} /> {busy === 'dlmany' ? 'Downloading' : `Download${chosen.length ? ` ${chosen.length}` : ''}`}</button></span>
            </div>
            {visible.map(x => (
              <div key={x.id} role="row" className={`lw-hrow ${picked.has(x.id) && x.report ? 'on' : ''} ${x.discarded ? 'off' : ''} ${!x.filed && !x.discarded ? 'draft' : ''} ${countyEmailFace(x.email) ? 'em' : ''}`} style={{ '--rail': x.tone === 'ok' ? 'var(--lw-ok)' : x.tone === 'warn' ? 'var(--lw-warn)' : 'var(--lw-line2)' } as CSSProperties}>
                <span className="lw-hck" role="cell">{x.report && <label className="lw-cku"><input type="checkbox" className="lw-ck" aria-label={`Select ${x.period}`} checked={picked.has(x.id)} onChange={() => togglePicked(x.id)} /></label>}</span>
                <span className="lw-hper" role="cell"><b>{x.period}</b><small>{x.invoice_id || 'No invoice'}</small></span>
                <span className="lw-hinv" role="cell">{x.invoice_id || 'None'}</span>
                <span className="lw-hn t" role="cell" data-l="Tickets">{x.ticket_count}</span>
                <span className="lw-hn g" role="cell" data-l="Gallons">{x.gallons}</span>
                <span className="lw-hn f" role="cell" data-l="Fee">{x.fee}</span>
                <span className="lw-hst" role="cell"><span className={`lw-chip ${tone(x.tone)}`}>{x.filed && <Ic d={I.check} />}{x.status_text}</span>{countyEmailFace(x.email) && <span className="lw-hst-em"><EmailChip email={x.email} /></span>}</span>
                {/* Trello #238: its own Email column from a 1150 px page (empty for a month filed without Send Email); narrower,
                    the chip sits under Filed (monthly-report.css). */}
                <span className="lw-hem" role="cell"><EmailChip email={x.email} /></span>
                <span className="lw-hwho" role="cell">{x.who && <><span className="lw-hav" aria-hidden="true">{x.who[0].toUpperCase()}</span><span><b>{x.who}</b><small>{mdy(x.when)}</small></span></>}</span>
                <span className="lw-hact" role="cell">{actions(x)}</span>
              </div>
            ))}
            {!visible.length && <div className="lw-wait">{ov.rows.length ? <>No filings match these filters. <button type="button" className="lw-b q" onClick={clearFilters}>Clear filters</button></> : 'No filings yet.'}</div>}
          </div>
        </div>
      </div>
    );
  }
  function renderDialog() {
    if (!dialog) return null;
    // Trello #238. Fred, 2026-11-21, on From and Sent by: "just leave it like "contact@unclogme.com" and "Fred" no need the
    // extras", then "you can keep the avatar at "Sent by"".
    if (dialog.kind === 'send') {
      const file = `LWT_report_${dialog.ym}.${fmt}`;
      // Trello #238 A4 (Fred, 2026-11-29): the rows of an email (Sender, Recipient, CC, BCC, Subject, File, Tickets); CC and
      // BCC take any typed address, and one outside @unclogme.com or @ayache.com gets Google's kind of warning, which asks
      // and never blocks. Sender, Recipient, Subject, File and Tickets stay fixed.
      const sending = busy === 'send';
      const warn = warningWords(outsideOf(copies.cc, copies.bcc));
      const commit = (key: 'cc' | 'bcc', raw: string) => setCopies(c => {
        const r = addCopies(c[key], raw, key === 'cc' ? c.bcc : c.cc, ov?.county_email);
        const err = r.bad.length ? `${r.bad.join(', ')} ${r.bad.length === 1 ? 'is' : 'are'} not an email address.` : r.full ? 'At most 10 addresses in each.' : '';
        return key === 'cc' ? { ...c, cc: r.list, ccText: r.bad.join(' '), err } : { ...c, bcc: r.list, bccText: r.bad.join(' '), err };
      });
      const field = (key: 'cc' | 'bcc', label: string) => {
        const list = copies[key], text = key === 'cc' ? copies.ccText : copies.bccText;
        const setText = (v: string) => setCopies(c => key === 'cc' ? { ...c, ccText: v, err: '' } : { ...c, bccText: v, err: '' });
        return (
          <div className="lw-mr top"><span className="lw-ml" id={`lw-${key}-l`}>{label}</span>
            <label className="lw-cf">
              {list.map(a => (
                <span key={a} className={`lw-mc ed${isOurs(a) ? '' : ' out'}`}>
                  <span className={`lw-ma${isOurs(a) ? '' : ' w'}`}>{isOurs(a) ? a[0].toUpperCase() : <Ic d={I.warn} />}</span>{a}
                  <button type="button" className="lw-mx" aria-label={`Remove ${a}`} disabled={sending}
                    onClick={e => { e.preventDefault(); setCopies(c => key === 'cc' ? { ...c, cc: c.cc.filter(x => x !== a) } : { ...c, bcc: c.bcc.filter(x => x !== a) }); }}><Ic d={I.x} /></button>
                </span>
              ))}
              <input type="text" inputMode="email" autoComplete="off" spellCheck={false} aria-labelledby={`lw-${key}-l`} placeholder="Add an email"
                value={text} disabled={sending}
                onChange={e => { const v = e.target.value; if (/[,;\s]$/.test(v)) commit(key, v); else setText(v); }}
                onKeyDown={e => {
                  if (e.key === 'Enter' && text.trim()) { e.preventDefault(); commit(key, text); }
                  else if (e.key === 'Backspace' && !text && list.length) setCopies(c => key === 'cc' ? { ...c, cc: c.cc.slice(0, -1) } : { ...c, bcc: c.bcc.slice(0, -1) });
                }}
                onBlur={() => { if (text.trim()) commit(key, text); }} />
            </label>
          </div>
        );
      };
      return (
        <div className="lwt lw-scrim" role="dialog" aria-modal="true" aria-label="Email the report to the county" onKeyDown={e => { if (e.key === 'Escape' && !sending) closeDialog(); }}>
          <div className="lw-dlg send">
            <h3>Email the {dialog.label} report to the county?</h3>
            <p>It goes now with the file attached, and the report is then recorded as filed. An email cannot be taken back. The county&rsquo;s reply comes back to contact@unclogme.com.</p>
            <div className="lw-mh">
              <div className="lw-mr"><span className="lw-ml">Sender</span><span className="lw-mv"><span className="lw-mc"><span className="lw-ma">{(ov?.me.name || '?')[0]}</span>{ov?.me.name}<span className="lw-mm">contact@unclogme.com</span></span></span></div>
              <div className="lw-mr"><span className="lw-ml">Recipient</span><span className="lw-mv"><span className="lw-mc"><span className="lw-ma g"><Ic d={I.bank} /></span>{ov?.county_email}</span></span></div>
              {field('cc', 'CC')}
              {field('bcc', 'BCC')}
              <div className="lw-mr"><span className="lw-ml">Subject</span><span className="lw-mv"><span className="lw-ms">UnclogMe, Liquid Waste Transporter report, {dialog.label}</span></span></div>
              <div className="lw-mr"><span className="lw-ml">File</span><span className="lw-mv"><span className="lw-mf"><span className={`lw-mp ${fmt}`}>{fmt === 'pdf' ? 'PDF' : 'XLS'}</span>{file}</span></span></div>
              <div className="lw-mr"><span className="lw-ml">Tickets</span><span className="lw-mv"><span className="lw-mn">{int(dialog.tickets)}</span></span></div>
            </div>
            {copies.err && <div className="lw-err" role="alert"><span>{copies.err}</span></div>}
            {warn && <div className="lw-trust" role="status"><Ic d={I.userx} /><span><b>{warn.lead}</b> {warn.rest}</span></div>}
            {dlgWait && <div className="lw-warnbox" role="status"><b>Not confirmed.</b> {dlgWait}</div>}
            {dlgErr && <div className="lw-err" role="alert"><span>{dlgErr}</span></div>}
            <div className="lw-acts">
              {/* A press here must not take the focus from a CC / BCC field first: its blur would add the typed address,
                  grow the field and move this button from under the pointer, so the press would miss. Send adds what is
                  typed itself (sendNow). Found by check-send-a4.mjs on the live page, 2026-11-29. */}
              <button type="button" className="lw-b" autoFocus disabled={sending} onMouseDown={e => e.preventDefault()} onClick={closeDialog}>Cancel</button>
              <button type="button" className="lw-b a" disabled={sending} onMouseDown={e => e.preventDefault()} onClick={() => void sendNow()}><Ic d={I.mail} /> {sending ? 'Sending' : 'Send Email'}</button>
            </div>
          </div>
        </div>
      );
    }
    if (dialog.kind === 'record') {
      return (
        <div className="lwt lw-scrim" role="dialog" aria-modal="true" aria-label="Record as filed" onKeyDown={e => { if (e.key === 'Escape') closeDialog(); }}>
          <div className="lw-dlg">
            <h3>Record {dialog.label} as filed?</h3>
            <p>Do this once the county has approved it. These tickets then count as reported, and a filing cannot be taken back.</p>
            <div className="lw-read">
              <span>Invoice</span><b>{dialog.invoice || 'None'}</b>
              <span>Tickets</span><b>{int(dialog.tickets.length)}</b>
              <span>Filed by</span><b><span className="lw-av">{(ov?.me.name || '?')[0]}</span> {ov?.me.name}, from your sign-in</b>
            </div>
            {dlgWait && <div className="lw-warnbox" role="status"><b>Not confirmed.</b> {dlgWait}</div>}
            {dlgErr && <div className="lw-err" role="alert"><span>{dlgErr}</span></div>}
            <div className="lw-acts">
              <button type="button" className="lw-b" autoFocus onClick={closeDialog}>Cancel</button>
              <button type="button" className="lw-b p" disabled={busy === 'record'} onClick={() => void record()}>{busy === 'record' ? 'Recording' : 'Record as filed'}</button>
            </div>
          </div>
        </div>
      );
    }
    if (dialog.kind === 'startover') {
      return (
        <div className="lwt lw-scrim" role="dialog" aria-modal="true" aria-label={`Start ${dialog.label} over`} onKeyDown={e => { if (e.key === 'Escape') closeDialog(); }}>
          <div className="lw-dlg">
            <h3>Start {dialog.label} over?</h3>
            <p>This clears the invoice and the answers saved for this month, and it opens fresh from the live tickets. A trap size saved on a property stays, and so do tickets left off the report.</p>
            {dlgErr && <div className="lw-warnbox">{dlgErr}</div>}
            <div className="lw-acts">
              <button type="button" className="lw-b" autoFocus onClick={closeDialog}>Keep my work</button>
              <button type="button" className="lw-b p" disabled={busy === 'startover'} onClick={() => void startOver()}>{busy === 'startover' ? 'Clearing' : 'Start over'}</button>
            </div>
          </div>
        </div>
      );
    }
    const reasons = [['superseded', 'Replaced by a newer draft'], ['duplicate', 'A duplicate'], ['test', 'Test data'], ['other', 'Other']];
    return (
      <div className="lwt lw-scrim" role="dialog" aria-modal="true" aria-label="Discard this draft" onKeyDown={e => { if (e.key === 'Escape') closeDialog(); }}>
        <div className="lw-dlg">
          <h3>Discard the {dialog.label} draft?</h3>
          <p>It leaves the list. Nothing is deleted, and Restore brings it back.</p>
          <div>{reasons.map(([k, v]) => tile(dlgReason === k, v, '', () => setDlgReason(k), k))}</div>
          {dlgReason === 'other' && <label className="lw-fld">Say why<input className="lw-inp" value={dlgText} onChange={e => setDlgText(e.target.value)} /></label>}
          {dlgErr && <div className="lw-warnbox">{dlgErr}</div>}
          <div className="lw-acts">
            <button type="button" className="lw-b" autoFocus onClick={closeDialog}>Cancel</button>
            <button type="button" className="lw-b p" disabled={busy === 'discard' || !dlgReason || (dlgReason === 'other' && !dlgText.trim())} onClick={() => void discard()}>Discard</button>
          </div>
        </div>
      </div>
    );
  }

  function renderViewer() {
    if (!viewing) return null;
    const { row, page, err: viewErr } = viewing;
    const said = [row.invoice_id ? `Invoice ${row.invoice_id}` : 'No invoice', count(row.ticket_count, 'ticket'), [row.status_text.toLowerCase(), row.who && `by ${row.who}`, row.when && `on ${mdy(row.when)}`].filter(Boolean).join(' ')].join(', ');
    return (
      <div className="lwt lw-scrim lw-vw" role="dialog" aria-modal="true" aria-label={`${row.period} report`} onKeyDown={e => { if (e.key === 'Escape') setViewing(null); }} onClick={e => { if (e.target === e.currentTarget) setViewing(null); }}>
        <div className="lw-vwbox">
          <div className="lw-vwhead">
            <div><b>{row.period}</b><small>{said}</small></div>
            <button type="button" className="lw-b" autoFocus onClick={() => setViewing(null)}><Ic d={I.x} /> Close</button>
          </div>
          <div className="lw-vwbody" ref={viewBody}>
            {viewErr ? <div className="lw-err" style={{ margin: 16, alignSelf: 'start' }}><span>{viewErr}</span><button type="button" className="lw-b" onClick={() => void openReport(row)}>Try again</button></div>
              : !page ? <div className="lw-wait">Opening the report</div>
                : <iframe title={`${row.period} report`} sandbox="" srcDoc={fitted(page, viewW)} />}
          </div>
        </div>
      </div>
    );
  }

  return (
    <>
      {stage === 'loading' ? <div className="lwt"><div className="lw-head"><h1>Monthly Report</h1></div><div className="lw-wait">Loading</div></div>
        : stage === 'home' || !r ? renderHome()
          : stage === 'check' ? renderCheck()
            : stage === 'wait' ? renderWait()
              : renderWork()}
      {renderDialog()}
      {renderViewer()}
    </>
  );
}
