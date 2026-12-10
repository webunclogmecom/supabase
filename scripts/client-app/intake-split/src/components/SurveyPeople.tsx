// Who goes and on which day, for a site survey link (moved out of IntakeScheduleDialog, #278: each part of a split survey has both).
import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { CalendarDays, Check } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { etDayISO, intakeDayLabel } from "@/lib/intake-day";
import { prodDb } from "@/lib/prod-db";
import { StaffAvatar } from "@/components/StaffAvatar";

export interface Assignee {
  id: number;
  full_name: string;
  role: string | null;
  status: string;
  color_hex: string | null;
  photo_path: string | null;
}

export function useSurveyStaff(enabled: boolean) {
  const query = useQuery({
    queryKey: ["intake-assignees"],
    enabled,
    queryFn: async (): Promise<Assignee[]> => {
      const { data, error } = await prodDb
        .schema("public" as never)
        .from("employees" as never)
        .select("id, full_name, role, status, color_hex, photo_path")
        .eq("status", "ACTIVE");
      if (error) throw error;
      return (data ?? []) as unknown as Assignee[];
    },
  });
  const staff = query.data ?? [];
  return {
    staff,
    isError: query.isError,
    /** The people of these ids, in the order they were picked. */
    pick: (ids: string[]) => ids.map((id) => staff.find((person) => String(person.id) === id)).filter((person): person is Assignee => person != null),
  };
}

/** The list of people behind `children` (a button). Technicians first. */
export function PeoplePopover({ staff, ids, onToggle, disabled, container, children }: {
  staff: Assignee[];
  ids: string[];
  onToggle: (id: string) => void;
  disabled: boolean;
  /** The dialog's own element: the list is drawn inside it, or the dialog's scroll lock eats the mouse wheel. */
  container: HTMLDivElement | null;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const byName = (a: Assignee, b: Assignee) => (a.full_name ?? "").localeCompare(b.full_name ?? "");
  const groups = [
    { label: "Technicians", people: staff.filter((a) => a.role === "Technician").sort(byName) },
    { label: "Office", people: staff.filter((a) => a.role !== "Technician").sort(byName) },
  ];
  return (
    <Popover open={open} onOpenChange={(next) => setOpen(next && !disabled)}>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent container={container} align="start" className="max-h-72 w-[max(var(--radix-popper-anchor-width),16rem)] overflow-y-auto p-1">
        <div role="listbox" aria-multiselectable="true">
          {groups.map((group) =>
            group.people.length > 0 ? (
              <div key={group.label} role="group" aria-label={group.label}>
                <p className="px-2 py-1.5 text-xs font-semibold text-zinc-500">{group.label}</p>
                {group.people.map((person) => {
                  const on = ids.includes(String(person.id));
                  return (
                    <button
                      key={person.id}
                      type="button"
                      role="option"
                      aria-selected={on}
                      onClick={() => onToggle(String(person.id))}
                      className="flex w-full items-center justify-between gap-2 rounded-sm px-2 py-1.5 text-left text-sm hover:bg-accent max-sm:min-h-11"
                    >
                      <span className="flex items-center gap-2">
                        <StaffAvatar name={person.full_name} color_hex={person.color_hex} photo_path={person.photo_path} size={20} />
                        {person.full_name}
                      </span>
                      {on ? <Check className="h-4 w-4 shrink-0" /> : null}
                    </button>
                  );
                })}
              </div>
            ) : null,
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** The day, with its calendar: today ET to 29 days on, while the link is valid. */
export function DayButton({ day, onPick, disabled, className }: { day: string; onPick: (day: string) => void; disabled: boolean; className?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={(next) => setOpen(next && !disabled)}>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" disabled={disabled} className={cn("h-9 justify-start bg-white px-3 font-normal", className)}>
          <CalendarDays className="h-4 w-4" />
          {intakeDayLabel(day)}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-auto p-0" align="start">
        <Calendar
          mode="single"
          selected={new Date(`${day}T12:00:00`)}
          defaultMonth={new Date(`${day}T12:00:00`)}
          disabled={[{ before: new Date(`${etDayISO(0)}T00:00:00`) }, { after: new Date(`${etDayISO(29)}T23:59:59`) }]}
          onSelect={(date) => {
            if (!date) return;
            const y = date.getFullYear();
            const m = String(date.getMonth() + 1).padStart(2, "0");
            const d = String(date.getDate()).padStart(2, "0");
            onPick(`${y}-${m}-${d}`);
            setOpen(false);
          }}
          initialFocus
          className="p-3 pointer-events-auto"
        />
      </PopoverContent>
    </Popover>
  );
}

/** Two faces at most, overlapped; the name beside them says how many more. */
export function Faces({ people, size }: { people: Assignee[]; size: number }) {
  return (
    <span aria-hidden="true" className="inline-flex shrink-0 items-center -space-x-1.5">
      {people.slice(0, 2).map((person) => (
        <span key={person.id} className="inline-flex rounded-full ring-[1.5px] ring-white">
          <StaffAvatar name={person.full_name} color_hex={person.color_hex} photo_path={person.photo_path} size={size} />
        </span>
      ))}
    </span>
  );
}
