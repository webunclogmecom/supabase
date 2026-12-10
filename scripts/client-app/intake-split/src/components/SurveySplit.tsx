// Trello #278, Fred's pick S3: a split survey's rows (who, which day, how many questions) and one list with a column per part.
// A tap on a circle gives the question to that part; a tap on the face leaves it out. Rules: lib/survey-split.ts.
import type { ReactNode } from "react";
import { Plus, User, X } from "lucide-react";

import { cn } from "@/lib/utils";
import { AccessControl } from "@/components/AccessControl";
import { Button } from "@/components/ui/button";
import { DayButton, Faces, PeoplePopover, type Assignee } from "@/components/SurveyPeople";
import { StaffAvatar } from "@/components/StaffAvatar";
import { keysOf, MAX_PARTS, type Owners, type SurveyPart } from "@/lib/survey-split";

/** `names`: the short names of its people ("Diego", "Ana P."). */
export type DrawnPart = SurveyPart & { staff: Assignee[]; names: string[] };

const partName = (part: DrawnPart, index: number) =>
  part.names.length === 0 ? `Part ${index + 1}` : part.names[0] + (part.names.length > 1 ? ` +${part.names.length - 1}` : "");

export function PartRows({ parts, owners, staff, disabled, container, onPeople, onDay, onRemove, onAdd, onBack }: {
  parts: DrawnPart[];
  owners: Owners;
  staff: Assignee[];
  disabled: boolean;
  container: HTMLDivElement | null;
  onPeople: (partId: number, personId: string) => void;
  onDay: (partId: number, day: string) => void;
  onRemove: (partId: number) => void;
  onAdd: () => void;
  onBack: () => void;
}) {
  return (
    <div className="mt-4 border-b border-zinc-200 pb-4">
      <div className="flex items-end justify-between gap-3">
        <div>
          <p className="text-[15px] font-bold">Who collects what</p>
          <p className="text-xs text-zinc-500">Each row gets its own link and its own task, in Jobber and in the Calendar.</p>
        </div>
        <span className="shrink-0 text-xs font-semibold text-zinc-500">{parts.length} parts</span>
      </div>
      {parts.map((part, index) => {
        const count = keysOf(owners, part.id).length;
        return (
          <div
            key={part.id}
            data-survey-part
            className="mt-2 grid min-h-[52px] grid-cols-[auto_1fr_44px] items-center gap-x-2.5 gap-y-2 rounded-[10px] border border-zinc-200 bg-white px-2.5 py-2 sm:grid-cols-[minmax(0,1fr)_140px_92px_32px]"
          >
            <div className="col-span-2 min-w-0 sm:col-span-1">
              <PeoplePopover staff={staff} ids={part.people} disabled={disabled} container={container} onToggle={(id) => onPeople(part.id, id)}>
                <button
                  type="button"
                  disabled={disabled}
                  aria-haspopup="listbox"
                  aria-label={`Who collects part ${index + 1}: ${part.staff.map((person) => person.full_name).join(", ") || "nobody yet"}`}
                  className="flex min-h-11 w-full flex-wrap items-center gap-1.5 rounded-md text-left disabled:opacity-50 sm:min-h-8"
                >
                  {part.staff.length === 0 ? (
                    <span className="flex items-center gap-2 px-1 text-[13px] font-semibold text-[#c93a0f]">
                      <User className="h-4 w-4" /> Pick who
                    </span>
                  ) : (
                    part.staff.map((person) => (
                      <span key={person.id} className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-zinc-200 bg-white py-0.5 pl-0.5 pr-2.5 text-[13px] font-semibold">
                        <StaffAvatar name={person.full_name} color_hex={person.color_hex} photo_path={person.photo_path} size={20} />
                        <span className="truncate">{person.full_name}</span>
                      </span>
                    ))
                  )}
                </button>
              </PeoplePopover>
            </div>
            <DayButton day={part.day} disabled={disabled} onPick={(day) => onDay(part.id, day)} className="col-start-1 row-start-2 justify-self-start max-sm:h-11 sm:col-start-2 sm:row-start-1" />
            <span className={cn("col-span-2 row-start-2 text-right text-[13px] font-semibold sm:col-span-1 sm:col-start-3 sm:row-start-1 sm:text-left", count ? "text-zinc-500" : "text-[#92400e]")}>
              {count === 1 ? "1 question" : `${count || "No"} questions`}
            </span>
            <button
              type="button"
              disabled={disabled}
              aria-label={`Remove part ${index + 1}`}
              onClick={() => onRemove(part.id)}
              className="col-start-3 row-start-1 grid h-11 w-11 place-items-center rounded-md text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 disabled:opacity-50 sm:col-start-4 sm:h-8 sm:w-8"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        );
      })}
      <div className="mt-2.5 flex items-center gap-3.5">
        <Button type="button" size="sm" variant="outline" className="max-sm:h-11" disabled={disabled || parts.length >= MAX_PARTS} onClick={onAdd}>
          <Plus className="h-4 w-4" /> Add a part
        </Button>
        <button type="button" disabled={disabled} onClick={onBack} className="min-h-11 rounded-md px-1 text-[13px] font-semibold text-[#c93a0f] hover:underline disabled:opacity-50 sm:min-h-8">
          Back to one form
        </button>
      </div>
    </div>
  );
}

/** `about`: what the question's row says beside its label (on file, follow-ups). */
export function SplitGrid({ parts, owners, sections, disabled, icon, about, onGive }: {
  parts: DrawnPart[];
  owners: Owners;
  sections: { id: string; title: string; questions: { question_key: string; label: string }[] }[];
  disabled: boolean;
  icon: (sectionId: string) => ReactNode;
  about: (questionKey: string) => ReactNode;
  /** null: leave them out. */
  onGive: (keys: string[], partId: number | null) => void;
}) {
  // 2 parts have room for a name; from 4 on only the faces stay readable, and a phone scrolls the list sideways.
  const width = parts.length === 2 ? "minmax(66px,92px)" : parts.length === 3 ? "minmax(60px,80px)" : "60px";
  const columns = { gridTemplateColumns: `minmax(140px,1fr) repeat(${parts.length},${width})` };
  const cell = "grid h-full place-items-center border-l border-zinc-200";
  return (
    <div className="mt-3 overflow-x-auto rounded-[10px] border border-zinc-200" data-survey-grid>
      <div className="min-w-fit">
        <div style={columns} className="grid min-h-[58px] items-center text-xs font-bold">
          <div className="px-3 py-1.5">Question</div>
          {parts.map((part, index) => (
            <div key={part.id} className={cn(cell, "content-center gap-1 px-1 text-center font-semibold")}>
              {part.staff.length > 0 && <Faces people={part.staff} size={22} />}
              <span className="max-w-full [overflow-wrap:anywhere]">{partName(part, index)}</span>
            </div>
          ))}
        </div>
        {sections.map((section) => {
          const keys = section.questions.map((question) => question.question_key);
          return (
            <div key={section.id} role="group" aria-label={section.title}>
              <div style={columns} className="grid min-h-11 items-center border-t border-zinc-200 bg-zinc-100 text-[13px] font-bold sm:min-h-9">
                <div className="flex items-center gap-2 px-3 py-1.5">{icon(section.id)}{section.title}</div>
                {parts.map((part, index) => (
                  <div key={part.id} className={cn(cell, "text-xs")}>
                    {keys.length < 2 ? null : keys.every((key) => owners[key] === part.id) ? (
                      <span className="font-medium text-zinc-500">All</span>
                    ) : (
                      <AccessControl><button
                        type="button"
                        disabled={disabled}
                        aria-label={`Give all of ${section.title} to ${partName(part, index)}`}
                        onClick={() => onGive(keys, part.id)}
                        className="h-full w-full px-1 font-semibold text-[#c93a0f] hover:underline disabled:opacity-50"
                      >
                        Give all
                      </button></AccessControl>
                    )}
                  </div>
                ))}
              </div>
              {section.questions.map((question) => (
                <div key={question.question_key} style={columns} className="grid min-h-12 items-center border-t border-zinc-200 text-[13.5px] sm:min-h-[42px]">
                  <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 px-3 py-1.5">
                    <span>{question.label}</span>
                    {about(question.question_key)}
                  </div>
                  {parts.map((part, index) => {
                    const on = owners[question.question_key] === part.id;
                    return (
                      <div key={part.id} className={cell}>
                        <AccessControl><button
                          type="button"
                          disabled={disabled}
                          aria-pressed={on}
                          aria-label={`${question.label} ${partName(part, index)}`}
                          onClick={() => onGive([question.question_key], on ? null : part.id)}
                          className="group grid h-full min-h-11 w-full place-items-center disabled:opacity-50 sm:min-h-[41px]"
                        >
                          {on ? (
                            <span className="inline-flex rounded-full bg-[#f14714] ring-[1.5px] ring-[#f14714] ring-offset-2 ring-offset-white">
                              {part.staff.length > 0 ? <Faces people={part.staff} size={22} /> : <span className="h-[22px] w-[22px]" />}
                            </span>
                          ) : (
                            <span className="h-[22px] w-[22px] rounded-full border-[1.5px] border-zinc-200 bg-white group-hover:border-zinc-400" />
                          )}
                        </button></AccessControl>
                      </div>
                    );
                  })}
                </div>
              ))}
            </div>
          );
        })}
      </div>
    </div>
  );
}
