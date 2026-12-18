import { AccessControl } from "@/components/AccessControl";
import { StaffAvatar } from "@/components/StaffAvatar";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  ArrowUpToLine,
  Check,
  CheckCircle2,
  Circle,
  Clock,
  Clock4,
  CornerDownRight,
  DoorOpen,
  Droplet,
  Filter,
  Info,
  Link as LinkIcon,
  Map as MapIcon,
  Moon,
  Store,
  User,
  X,
  AlertTriangle,
  ChevronDown,
  Split,
} from "lucide-react";
import { prodDb } from "@/lib/prod-db";
import { callRpc } from "@/lib/writes";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { DayButton, Faces, PeoplePopover, useSurveyStaff } from "@/components/SurveyPeople";
import { CopyLink, TaskNote, type MadeLink } from "@/components/SurveyLink";
import { PartRows, SplitGrid, type DrawnPart } from "@/components/SurveySplit";
import { etDayISO, intakeDayLabel, namesList } from "@/lib/intake-day";
import { intakeShowIf, keysOf, removePart, shortNames, splitBlocker, withFollowUps, type Owners, type SurveyPart } from "@/lib/survey-split";
import { makeSurveyTask } from "@/lib/survey-task";

const GALLONS_KEY = "grease_trap.capacity_gallons";

interface IntakeQuestion {
  section_order: number;
  section_id: string;
  section_title: string;
  question_order: number;
  question_key: string;
  label: string;
  type: string | null;
  show_if: string | null;
  optional: boolean | null;
}

interface StoredValues {
  access_schedule: Record<string, { open?: string; close?: string }> | null;
  lock_box_key: string | null;
  grease_trap_manhole_count: number | null;
  sample_port_count: number | null;
  grease_capacity_gallons: number | null;
  address: string | null;
  city: string | null;
  client_id: number | null;
}

interface IntakeClient {
  client_code: string | null;
  name: string | null;
}

interface WaitingLink {
  intake_id: number;
  requested_at: string;
  expires_at: string;
}

type StoredKey = keyof Pick<
  StoredValues,
  | "access_schedule"
  | "lock_box_key"
  | "grease_trap_manhole_count"
  | "sample_port_count"
  | "grease_capacity_gallons"
>;

/** question_key -> stored column it duplicates. */
const MAPPED: Record<string, StoredKey> = {
  "grease_trap.capacity_gallons": "grease_capacity_gallons",
  "grease_trap.manhole_count": "grease_trap_manhole_count",
  "grease_trap.sample_ports": "sample_port_count",
  "access_entry.lock_box_code": "lock_box_key",
  "access_hours.schedule": "access_schedule",
};

// Trello #258: the survey task's title, the same in Jobber and in the Calendar: "Intake form: " and the client's name.
// The address is only the fallback when the client has no name, never an empty "Intake form: ".
function surveyTaskTitle(clientName: string | null | undefined, address: string): string {
  const name = (clientName ?? "").trim();
  if (name) return `Intake form: ${name}`;
  return address ? `Intake form: ${address}` : "Intake form";
}

const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
const DAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;
const DAY_BADGES = ["M", "T", "W", "T", "F", "S", "S"] as const;

function hasHours(value: StoredValues["access_schedule"]): boolean {
  if (!value) return false;
  return DAYS.some((day) => Boolean(value[day]?.open && value[day]?.close));
}

function hasStoredValue(key: string, value: StoredValues | null): boolean {
  if (!value) return false;
  const column = MAPPED[key];
  if (!column) return false;
  const raw = value[column];
  if (column === "access_schedule") return hasHours(value.access_schedule);
  // 0 and unknown look the same here, so only a count above 0 counts as on file.
  if (key === "grease_trap.manhole_count") return raw != null && Number(raw) > 0;
  return raw != null && raw !== "";
}

function storedValue(key: string, value: StoredValues | null): string | null {
  if (!value) return null;
  switch (key) {
    case "grease_trap.capacity_gallons":
      return value.grease_capacity_gallons == null ? null : `${value.grease_capacity_gallons} gal`;
    case "grease_trap.manhole_count": {
      const count = value.grease_trap_manhole_count;
      return count == null ? null : `${count} ${count === 1 ? "manhole" : "manholes"}`;
    }
    case "grease_trap.sample_ports": {
      const count = value.sample_port_count;
      return count == null ? null : `${count} ${count === 1 ? "sample port" : "sample ports"}`;
    }
    case "access_entry.lock_box_code":
      return value.lock_box_key?.trim() || null;
    case "access_hours.schedule":
      return hasHours(value.access_schedule) ? "hours" : null;
    default:
      return null;
  }
}

function formatEasternTimestamp(value: string): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(value));
}

function formatEasternDate(value: string): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    month: "short",
    day: "numeric",
  }).format(new Date(value));
}

function clockParts(value: string): { label: string; minutes: number } | null {
  const [hourValue, minuteValue] = value.split(":").map(Number);
  if (!Number.isFinite(hourValue) || !Number.isFinite(minuteValue)) return null;
  const label = `${hourValue % 12 || 12}:${String(minuteValue).padStart(2, "0")} ${hourValue < 12 ? "AM" : "PM"}`;
  return { label, minutes: hourValue * 60 + minuteValue };
}

interface HoursWindow {
  dayIndex: number;
  open: string;
  close: string;
  openLabel: string;
  closeLabel: string;
  openMinutes: number;
  closeMinutes: number;
  overnight: boolean;
  allDay: boolean;
}

interface HoursGroup extends Omit<HoursWindow, "dayIndex"> {
  dayIndexes: number[];
}

function accessHourGroups(schedule: StoredValues["access_schedule"]): HoursGroup[] {
  if (!schedule) return [];
  const windows: HoursWindow[] = [];
  DAYS.forEach((day, dayIndex) => {
    const window = schedule[day];
    if (!window?.open || !window.close) return;
    const open = clockParts(window.open);
    const close = clockParts(window.close);
    if (!open || !close) return;
    const end = close.minutes === 0 ? 1440 : close.minutes;
    windows.push({
      dayIndex,
      open: window.open,
      close: window.close,
      openLabel: open.label,
      closeLabel: close.label,
      openMinutes: open.minutes,
      closeMinutes: close.minutes,
      allDay: open.minutes === close.minutes,
      overnight: open.minutes !== close.minutes && end < open.minutes,
    });
  });
  const groups: HoursGroup[] = [];
  for (const window of windows) {
    const existing = groups.find(
      (group) => group.open === window.open && group.close === window.close,
    );
    if (existing) existing.dayIndexes.push(window.dayIndex);
    else {
      const { dayIndex, ...rest } = window;
      groups.push({ ...rest, dayIndexes: [dayIndex] });
    }
  }
  return groups.sort((a, b) => a.dayIndexes[0] - b.dayIndexes[0]);
}

function formatGroupDays(indexes: number[]): string {
  if (indexes.length === 7) return "Every day";
  const runs: number[][] = [];
  for (const index of indexes) {
    const last = runs[runs.length - 1];
    if (last && index === last[last.length - 1] + 1) last.push(index);
    else runs.push([index]);
  }
  return runs
    .map((run) =>
      run.length >= 3
        ? `${DAY_NAMES[run[0]]} to ${DAY_NAMES[run[run.length - 1]]}`
        : run.map((index) => DAY_NAMES[index]).join(", "),
    )
    .join(", ");
}

function SectionIcon({ sectionId }: { sectionId: string }) {
  const icons: Record<string, typeof Circle> = {
    site_map: MapIcon,
    access_entry: DoorOpen,
    access_hours: Clock4,
    grease_trap: Filter,
    lift_station: ArrowUpToLine,
    water_tank: Droplet,
  };
  const Icon = icons[sectionId] ?? Circle;
  return <Icon className="h-4 w-4" />;
}

function OnFile({ children }: { children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-[#ecfdf3] px-2 py-0.5 text-[11.5px] font-semibold text-[#166534]">
      <CheckCircle2 className="h-3.5 w-3.5" /> {children}
    </span>
  );
}

function StatusPill({ questionKey, values }: { questionKey: string; values: StoredValues }) {
  if (!MAPPED[questionKey]) return null;
  if (questionKey === "grease_trap.manhole_count") {
    const count = values.grease_trap_manhole_count;
    if (count == null || count === 0) {
      return (
        <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-zinc-100 px-2 py-0.5 text-[11.5px] font-semibold text-zinc-600">
          <Info className="h-3.5 w-3.5" /> 0 on file, may be unknown
        </span>
      );
    }
  }
  const value = storedValue(questionKey, values);
  if (hasStoredValue(questionKey, values) && value) {
    return <OnFile>On file: {value}</OnFile>;
  }
  return (
    <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-[#fffbeb] px-2 py-0.5 text-[11.5px] font-semibold text-[#92400e]">
      <AlertCircle className="h-3.5 w-3.5" /> Missing
    </span>
  );
}

function AccessHoursPanel({ schedule }: { schedule: StoredValues["access_schedule"] }) {
  const groups = accessHourGroups(schedule);
  if (groups.length === 0) return null;
  const activeDays = new Set(groups.flatMap((group) => group.dayIndexes));
  return (
    <div className="flex flex-col gap-2 rounded-[10px] bg-[#ecfdf3] p-3 text-[#166534]">
      <div aria-hidden="true" className="flex gap-1">
        {DAY_BADGES.map((label, index) => (
          <span
            key={`${label}-${index}`}
            className={cn(
              "grid h-[22px] w-[26px] place-items-center rounded-md text-[11px] font-bold",
              activeDays.has(index)
                ? "bg-[#166534] text-white"
                : "bg-[#d1fadf] text-[#166534]/60",
            )}
          >
            {label}
          </span>
        ))}
      </div>
      {groups.map((group, groupIndex) => {
        const segments = group.allDay
          ? [{ start: 0, end: 1440 }]
          : group.overnight
            ? [
                { start: group.openMinutes, end: 1440 },
                { start: 0, end: group.closeMinutes },
              ]
            : [
                {
                  start: group.openMinutes,
                  end: group.closeMinutes === 0 ? 1440 : group.closeMinutes,
                },
              ];
        const WindowIcon = group.overnight ? Moon : Clock;
        const windowLabel = group.allDay
          ? "All day"
          : `${group.openLabel} to ${group.closeLabel}${group.overnight ? " (overnight)" : ""}`;
        return (
          <div key={`${group.open}-${group.close}-${group.dayIndexes.join("-")}`}>
            <div className="mb-1.5 flex items-center gap-1.5 text-[13px]">
              <WindowIcon className="h-3.5 w-3.5" />
              <span>
                <b>{formatGroupDays(group.dayIndexes)}</b>: {windowLabel}
              </span>
            </div>
            <div aria-hidden="true" className="relative h-2 overflow-hidden rounded bg-[#d1fadf]">
              {segments
                .filter((segment) => segment.end > segment.start)
                .map((segment) => (
                  <span
                    key={`${segment.start}-${segment.end}`}
                    className="absolute inset-y-0 bg-[#166534]"
                    style={{
                      left: `${(segment.start / 1440) * 100}%`,
                      width: `${((segment.end - segment.start) / 1440) * 100}%`,
                    }}
                  />
                ))}
            </div>
            {groupIndex === groups.length - 1 ? (
              <div aria-hidden="true" className="mt-1 flex justify-between text-[11px]">
                <span>12 AM</span><span>6 AM</span><span>12 PM</span><span>6 PM</span><span>12 AM</span>
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

interface FollowUpItem {
  question: IntakeQuestion;
  depth: number;
}

function conditionText(question: IntakeQuestion, parent: IntakeQuestion | undefined): string {
  if (/\bif\b/i.test(question.label) || !question.show_if) return "";
  const expression = question.show_if;
  const operator = expression.includes("=") ? "=" : expression.includes(">") ? ">" : "";
  if (!operator) return "";
  const value = expression.slice(expression.indexOf(operator) + 1).trim();
  if (operator === "=") {
    if (value === "yes" || value === "no") return `(if ${value})`;
    if (value === "") return `(if ${parent?.label ?? "answer"} is left blank)`;
    return `(if ${value})`;
  }
  if (value === "0") return "";
  return `(if more than ${value})`;
}

function askedWhen(question: IntakeQuestion): string {
  const expression = question.show_if ?? "";
  if (expression.includes("=")) {
    return `if the answer is ${expression.slice(expression.indexOf("=") + 1).trim()}`;
  }
  const value = expression.slice(expression.indexOf(">") + 1).trim();
  return value === "0" ? "when the answer is 1 or more" : `when the answer is more than ${value}`;
}

/** "+2 follow-ups", and the list behind it. `onFile`: what we hold for one of them (the split list has no room for the tiles' notes). */
function FollowUps({ items, questionByKey, quiet = false, onFile }: {
  items: FollowUpItem[];
  questionByKey: Map<string, IntakeQuestion>;
  quiet?: boolean;
  onFile?: (questionKey: string) => string | null;
}) {
  if (items.length === 0) return null;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={cn(
            "pointer-events-auto relative inline-flex items-center gap-1 whitespace-nowrap text-zinc-500",
            quiet ? "rounded text-xs hover:text-zinc-900 hover:underline" : "rounded-full border border-zinc-200 bg-white px-2 py-0.5 text-[11.5px] font-semibold",
          )}
        >
          {!quiet && <CornerDownRight className="h-3.5 w-3.5" />}
          +{items.length} {items.length === 1 ? "follow-up" : "follow-ups"}
        </button>
      </PopoverTrigger>
      <PopoverContent className="max-h-80 w-72 overflow-y-auto text-xs" onClick={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}>
        <div className="space-y-2">
          {items.map((item) => {
            const parentKey = intakeShowIf.intakeParentKey(item.question.show_if);
            const parent = parentKey ? questionByKey.get(parentKey) : undefined;
            const held = onFile?.(item.question.question_key);
            return (
              <div key={item.question.question_key} className="flex items-start gap-1.5" style={{ paddingLeft: `${Math.max(0, item.depth - 1)}rem` }}>
                <CornerDownRight className="mt-px h-3.5 w-3.5 shrink-0 text-zinc-500" />
                <span>
                  {item.question.label} <span className="text-zinc-500">{conditionText(item.question, parent)}</span>
                  {held ? <span className="text-[#166534]"> On file: {held}, asked again.</span> : null}
                </span>
              </div>
            );
          })}
        </div>
      </PopoverContent>
    </Popover>
  );
}

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  propertyId: number;
}

export function IntakeScheduleDialog({ open, onOpenChange, propertyId }: Props) {
  const queryClient = useQueryClient();
  // One part: today's window. From two on, each question belongs to one of them (Trello #278).
  const [parts, setParts] = useState<SurveyPart[]>(() => [{ id: 1, people: [], day: etDayISO(0) }]);
  const [owners, setOwners] = useState<Owners>({});
  const [seeded, setSeeded] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [made, setMade] = useState<{ links: MadeLink[]; title: string } | null>(null);
  // The people list is drawn inside the dialog, or the dialog's scroll lock eats the mouse wheel.
  const [dialogEl, setDialogEl] = useState<HTMLDivElement | null>(null);
  const people = useSurveyStaff(open);
  const split = parts.length > 1;
  // Trello #273 (Serena: "pick a date in the calendar"; Fred: also more than one person): the people in pick order, and the day.
  const { day: taskDay } = parts[0];
  const pickedPeople = people.pick(parts[0].people);
  const changePart = (id: number, change: (part: SurveyPart) => Partial<SurveyPart>) =>
    setParts((list) => list.map((part) => (part.id === id ? { ...part, ...change(part) } : part)));
  const togglePerson = (personId: string, partId = parts[0].id) =>
    changePart(partId, (part) => ({ people: part.people.includes(personId) ? part.people.filter((x) => x !== personId) : [...part.people, personId] }));
  const setTaskDay = (day: string) => changePart(parts[0].id, () => ({ day }));
  const everyone = parts.flatMap((part) => people.pick(part.people)).map((person) => person.full_name);
  const drawnParts: DrawnPart[] = parts.map((part) => {
    const staff = people.pick(part.people);
    return { ...part, staff, names: shortNames(staff.map((person) => person.full_name), everyone) };
  });
  // The day: today ET at each open (Building Apps rule 5b), never before today, never past the link's 30 days.
  const firstDay = etDayISO(0);

  const questionsQ = useQuery({
    queryKey: ["intake-questions"],
    enabled: open,
    queryFn: async (): Promise<IntakeQuestion[]> => {
      const { data, error: queryError } = await prodDb
        .from("v_intake_questions")
        .select(
          "section_order,section_id,section_title,question_order,question_key,label,type,show_if,optional",
        )
        .order("section_order", { ascending: true })
        .order("question_order", { ascending: true });
      if (queryError) throw queryError;
      return (data ?? []) as unknown as IntakeQuestion[];
    },
  });

  const valuesQ = useQuery({
    queryKey: ["intake-property-values", propertyId],
    enabled: open,
    queryFn: async (): Promise<StoredValues | null> => {
      const { data, error: queryError } = await prodDb
        .from("properties")
        .select(
          "access_schedule,lock_box_key,grease_trap_manhole_count,sample_port_count,grease_capacity_gallons,address,city,client_id",
        )
        .eq("id", propertyId)
        .maybeSingle();
      if (queryError) throw queryError;
      return (data ?? null) as unknown as StoredValues | null;
    },
  });

  const values = valuesQ.data ?? null;
  const clientId = values?.client_id ?? null;
  const clientQ = useQuery({
    queryKey: ["intake-client", clientId],
    enabled: open && !!clientId,
    queryFn: async (): Promise<IntakeClient | null> => {
      const { data, error: queryError } = await prodDb
        .from("clients")
        .select("client_code,name")
        .eq("id", clientId)
        .maybeSingle();
      if (queryError) throw queryError;
      return (data ?? null) as unknown as IntakeClient | null;
    },
  });

  const waitingQ = useQuery({
    queryKey: ["intake-waiting", propertyId],
    enabled: open,
    queryFn: async (): Promise<WaitingLink[]> => {
      const { data, error: queryError } = await prodDb
        .from("v_intake_submissions")
        .select("intake_id,requested_at,expires_at")
        .eq("property_id", propertyId)
        .eq("state", "awaiting")
        .order("requested_at", { ascending: false });
      if (queryError) throw queryError;
      return (data ?? []) as unknown as WaitingLink[];
    },
  });

  const questions = questionsQ.data ?? [];
  const topLevel = useMemo(() => questions.filter((question) => question.show_if == null), [questions]);
  const questionByKey = useMemo(
    () => new Map(questions.map((question) => [question.question_key, question])),
    [questions],
  );

  useEffect(() => {
    if (open) return;
    setSeeded(false);
    setOwners({});
    setError(null);
    setMade(null);
    setCreating(false);
  }, [open]);
  useEffect(() => {
    if (open) setParts([{ id: 1, people: [], day: etDayISO(0) }]);
  }, [open]);

  // Seed once the questions are in: tick every top-level question, on file or not, so everything is checked again.
  useEffect(() => {
    if (!open || seeded) return;
    if (questions.length === 0) return;
    give(topLevel.map((question) => question.question_key), 1);
    setSeeded(true);
  }, [open, seeded, questions, topLevel]);

  const sections = useMemo(() => {
    const output: { id: string; title: string; questions: IntakeQuestion[] }[] = [];
    for (const question of topLevel) {
      const last = output[output.length - 1];
      if (last && last.id === question.section_id) last.questions.push(question);
      else output.push({ id: question.section_id, title: question.section_title, questions: [question] });
    }
    return output;
  }, [topLevel]);

  function followUpsFor(tile: IntakeQuestion): FollowUpItem[] {
    const items: FollowUpItem[] = [];
    for (const question of questions) {
      if (!question.show_if) continue;
      const chain: IntakeQuestion[] = [];
      let current: IntakeQuestion | undefined = question;
      const seen = new Set<string>();
      while (current?.show_if && !seen.has(current.question_key)) {
        seen.add(current.question_key);
        chain.push(current);
        const parentKey = intakeShowIf.intakeParentKey(current.show_if);
        if (parentKey === tile.question_key) {
          // Every follow-up is asked again, even when its value is on file.
          items.push({ question, depth: chain.length });
          break;
        }
        current = parentKey ? questionByKey.get(parentKey) : undefined;
      }
    }
    return items;
  }

  /** Gives the questions to a part; null leaves them out. */
  function give(keys: string[], partId: number | null) {
    setOwners((previous) => {
      const next = { ...previous };
      for (const key of keys) {
        if (partId === null) delete next[key];
        else next[key] = partId;
      }
      return next;
    });
  }
  function dropPart(partId: number) {
    const next = removePart(parts, owners, partId);
    setParts(next.parts);
    setOwners(next.owners);
  }
  const addPart = () => setParts((list) => [...list, { id: Math.max(...list.map((part) => part.id)) + 1, people: [], day: list[0].day }]);
  const backToOne = () => {
    setOwners((previous) => Object.fromEntries(Object.keys(previous).map((key) => [key, parts[0].id])));
    setParts((list) => list.slice(0, 1));
  };

  const selectedCount = Object.keys(owners).length;
  const blocker = split ? splitBlocker(drawnParts, owners, questions) : null;

  async function createLinks() {
    if (selectedCount === 0 || creating || blocker || drawnParts.some((part) => part.staff.length === 0)) return;
    setCreating(true);
    setError(null);
    const keys = drawnParts.map((part) => withFollowUps(questions, new Set(keysOf(owners, part.id))));
    type Reply = { url?: string; expires_at?: string; intake_id?: number };
    const response = split
      ? await callRpc<{ parts?: Reply[] } | null>("schedule_property_survey", { p_property_id: propertyId, p_parts: keys })
      : await callRpc<Reply | null>("schedule_property_intake", { p_property_id: propertyId, p_requested: keys[0] });
    if (!response.ok) {
      setCreating(false);
      setError(response.message);
      return;
    }
    const replies = split ? ((response.data as { parts?: Reply[] } | null)?.parts ?? []) : [response.data as Reply | null];
    if (replies.length !== drawnParts.length || replies.some((reply) => !reply?.url)) {
      setCreating(false);
      setError(split ? "Some links did not come back. Look in the Picture Planner, under Forms." : "No link came back. Try again in a minute.");
      void queryClient.invalidateQueries({ queryKey: ["intake-waiting", propertyId] });
      return;
    }
    const title = surveyTaskTitle(clientQ.data?.name, propertyAddressLabel);
    const links: MadeLink[] = [];
    for (const [index, part] of drawnParts.entries()) {
      const reply = replies[index] as Reply;
      const day = part.day < firstDay ? firstDay : part.day;
      const task = await makeSurveyTask({
        intakeId: reply.intake_id,
        url: reply.url as string,
        title,
        clientId: values?.client_id ?? null,
        propertyId,
        people: part.staff.map((person) => Number(person.id)),
        day,
      });
      links.push({ url: reply.url as string, expiresAt: reply.expires_at ?? null, people: part.staff, day, count: keysOf(owners, part.id).length, task });
    }
    const refused = links.find((item) => item.task.kind === "refused")?.task as { message: string } | undefined;
    // No task at all: nothing was scheduled, so the links go too. With one task made the survey stands: a part without a task
    // keeps its link and stays waiting, because a cancelled part would let the survey read Complete without its questions.
    if (refused && links.every((item) => item.task.kind === "refused")) {
      const cancelled = await Promise.all(replies.map((reply) => callRpc("cancel_intake", { p_intake_id: reply?.intake_id })));
      const what = split ? "links were" : "link was", could = split ? "links" : "link";
      if (cancelled.every((item) => item.ok)) setError(`No task was made, so the ${what} cancelled. ${refused.message}`);
      else setError(`No task was made, and the ${could} could not be cancelled. Cancel ${split ? "them" : "it"} in the Picture Planner, under Forms.`);
    } else {
      setMade({ links, title });
    }
    setCreating(false);
    void queryClient.invalidateQueries({ queryKey: ["intake-waiting", propertyId] });
  }

  const first = made?.links[0];
  const propertyAddressLabel = (() => {
    const address = values?.address?.trim() ?? "";
    const city = values?.city?.trim() ?? "";
    if (!address) return city;
    const addressHasCity = city !== "" && address.toLowerCase().includes(city.toLowerCase());
    return addressHasCity ? address : [address, city].filter(Boolean).join(", ");
  })();
  const displayReady =
    !valuesQ.isLoading &&
    !valuesQ.isError &&
    !clientQ.isLoading &&
    !clientQ.isError &&
    !waitingQ.isLoading &&
    !waitingQ.isError;
  const clientLabel = displayReady
    ? [clientQ.data?.client_code, clientQ.data?.name]
        .map((part) => part?.trim())
        .filter(Boolean)
        .join(" ")
    : "";
  const propertyLabel = displayReady ? propertyAddressLabel : "";
  const showHeaderLine = Boolean(clientLabel || propertyLabel);
  const waiting = !waitingQ.isLoading && !waitingQ.isError ? (waitingQ.data ?? []) : [];

  return (
    <Dialog open={open} onOpenChange={(nextOpen) => !creating && onOpenChange(nextOpen)}>
      <DialogContent ref={setDialogEl} editScope hideClose className="grid max-h-[85vh] max-w-2xl grid-rows-[minmax(0,1fr)_auto] gap-0">
        {made && first ? (
          <div className="min-h-0 overflow-y-auto pr-1">
            <DialogHeader className="relative mb-4 pr-8">
              <DialogTitle className="text-lg font-bold">{made.links.some((item) => item.task.kind !== "ok") ? "Check the Calendar" : made.links.length > 1 ? `${made.links.length} links ready` : "Link ready"}</DialogTitle>
              {showHeaderLine ? (
                <div className="flex flex-wrap items-center gap-1.5 text-[13px] text-zinc-600">
                  <Store className="h-[15px] w-[15px]" />
                  {clientLabel ? <span className="font-semibold text-zinc-900">{clientLabel}</span> : null}
                  {propertyLabel ? <span>{propertyLabel}</span> : null}
                </div>
              ) : null}
              <DialogDescription className="text-[13px] leading-relaxed text-zinc-600">
                {made.links.length > 1 ? (
                  <>
                    {made.links.every((item) => item.task.kind === "ok")
                      ? "Each link is already in its own task, so you don't need to send them."
                      : "A link with no task has to be sent to whoever is going on site."}{" "}
                    They open with no login, and each stops working once it has been submitted.
                  </>
                ) : (
                  <>
                    {first.task.kind === "ok"
                      ? "It's already in their task, so you don't need to send it."
                      : "If the task is not in the Calendar, send this to whoever is going on site."}{" "}
                    It opens with no login, and it stops working once it has been submitted.
                  </>
                )}
                {first.expiresAt ? ` ${made.links.length > 1 ? "They expire" : "It expires"} on ${formatEasternDate(first.expiresAt)}.` : ""}
              </DialogDescription>
              <DialogClose className="absolute right-0 top-0 rounded-sm opacity-70 ring-offset-background transition-opacity hover:opacity-100 focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2">
                <X className="h-4 w-4" />
                <span className="sr-only">Close</span>
              </DialogClose>
            </DialogHeader>
            {made.links.map((item) => {
              const names = namesList(item.people.map((person) => person.full_name));
              const body = (
                <>
                  <TaskNote item={item} names={names} title={made.title} alone={made.links.length === 1} />
                  <CopyLink url={item.url} wide={made.links.length === 1} />
                </>
              );
              if (made.links.length === 1) return <div key={item.url}>{body}</div>;
              return (
                <div key={item.url} data-survey-link className="mt-2.5 rounded-[10px] border border-zinc-200 p-3 first-of-type:mt-0">
                  <div className="mb-2.5 flex items-center gap-2.5">
                    <Faces people={item.people} size={26} />
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-bold">{names}</div>
                      <div className="text-[12.5px] text-zinc-500">
                        {intakeDayLabel(item.day)} · {item.count} {item.count === 1 ? "question" : "questions"}
                      </div>
                    </div>
                  </div>
                  {body}
                </div>
              );
            })}
          </div>
        ) : (
          <div className="min-h-0 overflow-y-auto pr-1">
            <DialogHeader className="relative mb-4 pr-8">
              <DialogTitle className="text-lg font-bold">Schedule intake</DialogTitle>
              {showHeaderLine ? (
                <div className="flex flex-wrap items-center gap-1.5 text-[13px] text-zinc-600">
                  <Store className="h-[15px] w-[15px]" />
                  {clientLabel ? <span className="font-semibold text-zinc-900">{clientLabel}</span> : null}
                  {propertyLabel ? <span>{propertyLabel}</span> : null}
                </div>
              ) : null}
              <DialogDescription className="text-[13px] leading-relaxed text-zinc-600">
                Pick what the person on site should collect. Follow-up questions, like the gate code when there is a gate, are asked automatically when they apply.
              </DialogDescription>
              <DialogClose className="absolute right-0 top-0 rounded-sm opacity-70 ring-offset-background transition-opacity hover:opacity-100 focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2">
                <X className="h-4 w-4" />
                <span className="sr-only">Close</span>
              </DialogClose>
            </DialogHeader>
            {waiting.length > 0 ? (
              <div className="flex items-center gap-2 rounded-[10px] border border-zinc-200 bg-zinc-50 px-3 py-2 text-[12.5px] text-zinc-600">
                <LinkIcon className="h-4 w-4 shrink-0 text-zinc-500" />
                <span>
                  A link from <b className="font-semibold text-zinc-900">{formatEasternTimestamp(waiting[0].requested_at)}</b> is still waiting, expires {formatEasternDate(waiting[0].expires_at)}.
                  {waiting.length > 1
                    ? ` ${waiting.length - 1} older ${waiting.length - 1 === 1 ? "link is" : "links are"} also still waiting.`
                    : ""}
                   {" You can cancel it in the Picture Planner, under Forms."}
                </span>
              </div>
            ) : null}

            {split ? (
              <PartRows
                parts={drawnParts}
                owners={owners}
                staff={people.staff}
                disabled={creating}
                container={dialogEl}
                onPeople={(partId, personId) => togglePerson(personId, partId)}
                onDay={(partId, day) => changePart(partId, () => ({ day }))}
                onRemove={dropPart}
                onAdd={addPart}
                onBack={backToOne}
              />
            ) : (
            <div className="mt-4 border-b border-zinc-200 pb-4">
              <div className="flex items-end justify-between gap-3">
                <div>
                  <p className="text-[15px] font-bold">Assign to</p>
                  <p className="text-xs text-zinc-500">
                    We make a task for this person in Jobber and in the Calendar, and put
                    their name on the form.
                  </p>
                </div>
                <span className={cn("shrink-0 text-xs font-semibold", pickedPeople.length ? "text-zinc-500" : "text-[#c93a0f]")}>
                  {pickedPeople.length ? (pickedPeople.length === 1 ? "1 person" : `${pickedPeople.length} people`) : "Required"}
                </span>
              </div>
              <PeoplePopover staff={people.staff} ids={parts[0].people} disabled={creating} container={dialogEl} onToggle={togglePerson}>
                  <button
                    type="button"
                    aria-haspopup="listbox"
                    disabled={creating}
                    className="mt-2 flex min-h-11 w-full items-center justify-between gap-2 rounded-md border border-input bg-white px-3 py-1.5 text-left text-[15px] disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {pickedPeople.length ? (
                      <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                        {pickedPeople.map((person) => (
                          <span
                            key={person.id}
                            className="flex items-center gap-1.5 rounded-full bg-zinc-100 py-0.5 pl-0.5 pr-2 text-[13px] font-semibold text-zinc-900"
                          >
                            <StaffAvatar
                              name={person.full_name}
                              color_hex={person.color_hex}
                              photo_path={person.photo_path}
                              size={20}
                            />
                            {person.full_name}
                          </span>
                        ))}
                      </span>
                    ) : (
                      <span className="flex items-center gap-2 text-muted-foreground">
                        <User className="h-4 w-4" />
                        Nobody yet
                      </span>
                    )}
                    <ChevronDown className="h-4 w-4 shrink-0 opacity-50" />
                  </button>
              </PeoplePopover>
              {people.isError ? (
                <p className="mt-2 text-xs text-destructive">We couldn't load the staff list. Close this and try again.</p>
              ) : null}
              <div className="mt-2.5 flex flex-wrap items-center gap-x-2.5 gap-y-1">
                <Button type="button" size="sm" variant="outline" className="max-sm:h-11" disabled={creating || topLevel.length === 0} onClick={addPart}>
                  <Split className="h-4 w-4" /> Split the questions
                </Button>
                <span className="text-xs text-zinc-500">When someone else collects some of them, with their own link and day.</span>
              </div>
              <div className="mt-4">
                <p className="text-[15px] font-bold">Day</p>
                <p className="text-xs text-zinc-500">The task goes on this day in the Calendar and in Jobber.</p>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  {[
                    { label: "Today", value: firstDay },
                    { label: "Tomorrow", value: etDayISO(1) },
                  ].map((chip) => (
                    <button
                      key={chip.label}
                      type="button"
                      disabled={creating}
                      onClick={() => setTaskDay(chip.value)}
                      className={cn(
                        "h-9 rounded-full border px-3 text-sm font-semibold",
                        taskDay === chip.value
                          ? "border-primary bg-primary/10 text-primary"
                          : "border-input bg-white text-zinc-700",
                      )}
                    >
                      {chip.label}
                    </button>
                  ))}
                  <DayButton day={taskDay} disabled={creating} onPick={setTaskDay} />
                </div>
                <p className="mt-1.5 text-xs text-zinc-500">Up to 30 days ahead, while the link is valid.</p>
              </div>
            </div>
            )}

            <div className="mt-4 flex items-end justify-between gap-3 border-b border-zinc-200 pb-3">
              <div>
                <p aria-live="polite" className="text-[15px] font-bold">
                  {selectedCount} of {topLevel.length} questions selected
                </p>
                <p className="text-xs text-zinc-500">
                  {split
                    ? "One face per question. Tap the face again to leave the question out."
                    : "Tap a tile to add or remove it. Everything starts ticked, so what we have on file is checked again."}
                </p>
              </div>
              <div className="flex shrink-0 items-center">
                <AccessControl><button
                  type="button"
                  disabled={selectedCount === topLevel.length}
                  className="rounded-md px-2 py-1.5 text-[13px] font-semibold text-[#c93a0f] hover:bg-[#fff4ef] disabled:text-zinc-400 disabled:hover:bg-transparent"
                  // the ones left out go to the first row; the others stay with whoever has them
                  onClick={() => give(topLevel.map((question) => question.question_key).filter((key) => owners[key] === undefined), parts[0].id)}
                >
                  Select all
                </button></AccessControl>
                <AccessControl><button
                  type="button"
                  disabled={selectedCount === 0}
                  className="rounded-md px-2 py-1.5 text-[13px] font-semibold text-[#c93a0f] hover:bg-[#fff4ef] disabled:text-zinc-400 disabled:hover:bg-transparent"
                  onClick={() => setOwners({})}
                >
                  Clear all
                </button></AccessControl>
              </div>
            </div>

            {valuesQ.isError ? (
              <p className="mt-3 text-xs text-zinc-500">
                We couldn&apos;t load what is on file, so the tiles don&apos;t show it.
              </p>
            ) : null}

            {questionsQ.isLoading ? (
              <p className="mt-4 text-xs text-zinc-500">Loading questions…</p>
            ) : questionsQ.isError ? (
              <p className="mt-4 text-xs text-destructive">We couldn&apos;t load the intake questions.</p>
            ) : split ? (
              <SplitGrid
                parts={drawnParts}
                owners={owners}
                sections={sections}
                disabled={creating}
                icon={(sectionId) => <SectionIcon sectionId={sectionId} />}
                onGive={give}
                about={(key) => {
                  const question = questionByKey.get(key);
                  if (!question) return null;
                  const hours = key === "access_hours.schedule" && values ? accessHourGroups(values.access_schedule) : [];
                  return (
                    <>
                      {!values || valuesQ.isError ? null : hours.length > 0 ? (
                        <OnFile>{hours.length === 1 && !hours[0].allDay ? `On file: ${hours[0].openLabel} to ${hours[0].closeLabel}` : "We have hours on file"}</OnFile>
                      ) : (
                        <StatusPill questionKey={key} values={values} />
                      )}
                      {question.optional ? <span className="text-xs text-zinc-500">Optional</span> : null}
                      <FollowUps quiet items={followUpsFor(question)} questionByKey={questionByKey} onFile={(k) => (hasStoredValue(k, values) ? storedValue(k, values) : null)} />
                    </>
                  );
                }}
              />
            ) : (
              <div>
                {sections.map((section) => {
                  const sectionSelected = section.questions.filter((question) => owners[question.question_key] !== undefined).length;
                  return (
                    <section key={section.id} className="mt-4">
                      <div className="mb-2.5 flex items-center gap-2">
                        <span className="grid h-7 w-7 place-items-center rounded-lg bg-[#fff4ef] text-[#f14714]">
                          <SectionIcon sectionId={section.id} />
                        </span>
                        <h3 className="flex-1 text-sm font-bold">{section.title}</h3>
                        <span className="text-xs font-semibold text-zinc-500">
                          {sectionSelected} of {section.questions.length}
                        </span>
                      </div>
                      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                        {section.questions.map((question, questionIndex) => {
                          const isChecked = owners[question.question_key] !== undefined;
                          const id = `iq-${question.question_key.replace(/[^a-z0-9_-]/gi, "-")}`;
                          const followUps = followUpsFor(question);
                          const mappedFollowUps = followUps.filter((item) => Boolean(MAPPED[item.question.question_key]));
                          const spansColumns = section.questions.length % 2 === 1 && questionIndex === section.questions.length - 1;
                          const hoursOnFile = question.question_key === "access_hours.schedule" && values && hasHours(values.access_schedule);
                          return (
                            <div
                              key={question.question_key}
                              className={cn(
                                "relative flex min-h-[92px] flex-col gap-2.5 rounded-xl border-[1.5px] p-3.5 transition-colors",
                                spansColumns && "sm:col-span-2",
                                isChecked
                                  ? "border-[#f14714] bg-[#fff4ef] hover:border-[#c93a0f]"
                                  : "border-zinc-200 bg-white hover:border-zinc-400",
                              )}
                            >
                              <AccessControl><button
                                type="button"
                                role="checkbox"
                                aria-checked={isChecked}
                                aria-labelledby={`${id}-t`}
                                aria-describedby={`${id}-s`}
                                onClick={() => give([question.question_key], isChecked ? null : parts[0].id)}
                                className="absolute inset-0 cursor-pointer rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f14714] focus-visible:ring-offset-2"
                              /></AccessControl>
                              <span
                                className={cn(
                                  "pointer-events-none absolute right-3 top-3 grid h-[22px] w-[22px] place-items-center rounded-full border-[1.5px]",
                                  isChecked
                                    ? "border-[#f14714] bg-[#f14714] text-white"
                                    : "border-zinc-300 bg-white",
                                )}
                              >
                                {isChecked ? <Check className="h-3.5 w-3.5" /> : null}
                              </span>
                              <span id={`${id}-t`} className="pointer-events-none pr-8 text-sm font-semibold leading-snug">
                                {question.label}
                              </span>
                              <div id={`${id}-s`} className="pointer-events-none flex flex-1 flex-col gap-2.5">
                                {!valuesQ.isLoading && !valuesQ.isError ? (
                                  <>
                                    {question.question_key === "grease_trap.manhole_count" &&
                                    (values?.grease_trap_manhole_count == null || values.grease_trap_manhole_count === 0) ? (
                                      <div className="flex items-start gap-1.5 text-xs text-zinc-600">
                                        <Info className="mt-px h-3.5 w-3.5 shrink-0" />
                                        <span>We store 0 by default, so 0 and unknown look the same.</span>
                                      </div>
                                    ) : null}
                                    {mappedFollowUps.map((item) => {
                                      const itemValue = storedValue(item.question.question_key, values);
                                      const held = hasStoredValue(item.question.question_key, values);
                                      return (
                                        <div key={item.question.question_key} className="flex items-start gap-1.5 text-xs text-zinc-600">
                                          {held ? (
                                            <CheckCircle2 className="mt-px h-3.5 w-3.5 shrink-0 text-[#166534]" />
                                          ) : (
                                            <Info className="mt-px h-3.5 w-3.5 shrink-0" />
                                          )}
                                          <span>
                                            {held && item.question.question_key === GALLONS_KEY
                                              ? `${item.question.label}: ${itemValue} on file, asked again with the grease trap's size.`
                                              : held
                                              ? `${item.question.label}: ${itemValue} on file, asked again.`
                                              : `No ${item.question.label.toLowerCase()} on file, so it is asked ${item.question.question_key === GALLONS_KEY ? "with the grease trap's size" : askedWhen(item.question)}.`}
                                          </span>
                                        </div>
                                      );
                                    })}
                                    {hoursOnFile ? <AccessHoursPanel schedule={values.access_schedule} /> : null}
                                  </>
                                ) : null}
                                <div className="mt-auto flex flex-wrap items-center gap-1.5">
                                  {!valuesQ.isLoading && !valuesQ.isError && values ? (
                                    hoursOnFile ? (
                                      <OnFile>We have hours on file</OnFile>
                                    ) : (
                                      <StatusPill questionKey={question.question_key} values={values} />
                                    )
                                  ) : null}
                                  {question.optional ? (
                                    <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-zinc-100 px-2 py-0.5 text-[11.5px] font-semibold text-zinc-500">
                                      Optional
                                    </span>
                                  ) : null}
                                  <FollowUps items={followUps} questionByKey={questionByKey} />
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </section>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {made ? (
          <DialogFooter className="mt-0 flex-row items-center justify-between gap-2 border-t border-zinc-200 pt-4 sm:justify-between">
            <Button edit={false} type="button" variant="ghost" className="ml-auto" onClick={() => onOpenChange(false)}>
              Close
            </Button>
          </DialogFooter>
        ) : (
          <DialogFooter className="mt-0 flex-row items-center justify-between gap-2 border-t border-zinc-200 pt-4 sm:justify-between">
            <div className="flex w-full flex-col gap-2">
              {error ? (
                <p role="alert" className="text-xs text-destructive">
                  {error}
                </p>
              ) : blocker && !creating ? (
                <p aria-live="polite" className="flex items-center gap-1.5 text-[12.5px] font-semibold text-[#92400e]">
                  <AlertTriangle className="h-4 w-4 shrink-0" /> {blocker}
                </p>
              ) : null}
              <div className="flex items-center justify-between gap-2">
                <Button edit={false}
                  type="button"
                  variant="ghost"
                  className="h-10 px-3.5 text-sm font-semibold text-zinc-600 hover:bg-zinc-100"
                   disabled={creating}
                  onClick={() => onOpenChange(false)}
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  disabled={selectedCount === 0 || creating || pickedPeople.length === 0 || blocker !== null}
                  className="h-10 gap-2 bg-[#f14714] px-4 text-sm font-bold text-white hover:bg-[#c93a0f] disabled:opacity-45"
                  onClick={() => void createLinks()}
                >
                  <LinkIcon className="h-4 w-4" />
                  {creating ? "Creating..." : split ? `Create ${parts.length} links` : "Create link"}
                  <span className="rounded-full bg-white px-2 text-xs text-[#c93a0f]">{selectedCount}</span>
                </Button>
              </div>
            </div>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}