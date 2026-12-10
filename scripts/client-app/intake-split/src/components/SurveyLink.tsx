// A site survey link that was made: its task, and the link to copy. Trello #278.
import { AlertTriangle, Check } from "lucide-react";

import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { Assignee } from "@/components/SurveyPeople";
import { intakeDayLabel } from "@/lib/intake-day";
import type { SurveyTaskResult } from "@/lib/survey-task";

/** A link that was made, with the task it got. */
export type MadeLink = { url: string; expiresAt: string | null; people: Assignee[]; day: string; count: number; task: SurveyTaskResult };

export function TaskNote({ item, names, title, alone }: { item: MadeLink; names: string; title: string; alone: boolean }) {
  const day = intakeDayLabel(item.day);
  if (item.task.kind === "ok")
    return (
      <div className="mb-3 flex items-start gap-2.5 rounded-[10px] bg-[#ecfdf3] p-3 text-[13px] leading-relaxed text-[#166534]">
        <Check className="mt-0.5 h-4 w-4 shrink-0" />
        <div>
          <p>
            <span className="font-semibold">{alone ? `Task for ${names} on ${day}` : `Task on ${day}`}</span>
            {", all day: "}
            <span className="font-semibold">{title}</span>.
          </p>
          <p>
            It is in Jobber and in the Calendar, with this link in its notes.
            {item.people.length === 1
              ? ` ${names}'s name is already on the form.`
              : " With more than one person, whoever fills it in types their name on the form."}
          </p>
        </div>
      </div>
    );
  return (
    <div className="mb-3 flex items-start gap-2.5 rounded-[10px] bg-[#fffbeb] p-3 text-[13px] leading-relaxed text-[#92400e]">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
      <p>
        {item.task.kind === "refused"
          ? `No task was made for ${names}. ${item.task.message} Their questions are still waiting: send them this link, or give this part to someone else in the Picture Planner, under Forms.`
          : "Could not confirm the task. Check the Calendar before sending the link."}
      </p>
    </div>
  );
}

export function CopyLink({ url, wide }: { url: string; wide: boolean }) {
  return (
    <div className={wide ? "space-y-3" : "flex items-center gap-2"}>
      <Input readOnly value={url} onFocus={(event) => event.currentTarget.select()} />
      <Button
        edit={false}
        type="button"
        size="sm"
        variant={wide ? undefined : "outline"}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(url);
            toast.success("Link copied");
          } catch {
            toast.error("Couldn't copy. Select the link and copy it manually.");
          }
        }}
      >
        Copy link
      </Button>
    </div>
  );
}
