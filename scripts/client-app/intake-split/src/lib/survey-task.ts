// The Calendar and Jobber task of a site survey link (moved out of IntakeScheduleDialog: a split survey makes one per part, #278).
import { toast } from "sonner";
import { prodDb } from "@/lib/prod-db";
import { plainError } from "@/lib/plain-error";

const TASK_REFUSAL_CODES = [
  "unauthorized",
  "forbidden",
  "bad_request",
  "invalid_input",
  "property_not_of_client",
  "property_without_client",
  "client_unlinked",
  "property_unlinked",
  "assignee_unlinked",
  "intake_not_found",
  "intake_not_of_property",
  "intake_closed",
  "jobber_rejected",
];

/** refused: no task exists, for sure. unknown: nobody can say, so the link must stay. */
export type SurveyTaskResult = { kind: "ok" } | { kind: "refused"; message: string } | { kind: "unknown" };

export async function makeSurveyTask(task: {
  intakeId: number | undefined;
  url: string;
  title: string;
  clientId: number | null;
  propertyId: number;
  people: number[];
  day: string;
}): Promise<SurveyTaskResult> {
  const body = {
    op: "create",
    app: "client-app",
    intake_id: task.intakeId,
    title: task.title,
    instructions: "Open this link on site to fill in the site survey form:\n" + task.url,
    client_id: task.clientId,
    property_id: task.propertyId,
    assignee_ids: task.people,
    task_date: task.day,
    all_day: true,
  };
  let reply: Record<string, unknown> | null = null;
  try {
    const { data, error: fnError } = await prodDb.functions.invoke("save-calendar-task", { body });
    if (fnError == null) {
      reply = (data as Record<string, unknown> | null) ?? null;
    } else {
      const context = (fnError as { context?: unknown }).context;
      if (context && typeof (context as Response).json === "function") {
        try {
          reply = (await (context as Response).json()) as Record<string, unknown>;
        } catch {
          reply = null;
        }
      }
    }
  } catch {
    reply = null;
  }
  if ((reply?.code === "no_access" || reply?.code === "42501") && typeof reply.message === "string") {
    toast.error(reply.message);
  }
  if (reply == null || typeof reply !== "object" || Array.isArray(reply)) return { kind: "unknown" };
  if (reply.ok === true) return { kind: "ok" };
  const jobberTask = reply.jobber_task;
  const jobberTaskEmpty =
    jobberTask == null ||
    jobberTask === "" ||
    (Array.isArray(jobberTask) && jobberTask.length === 0) ||
    (typeof jobberTask === "object" && !Array.isArray(jobberTask) && Object.keys(jobberTask as object).length === 0);
  if (
    reply.ok === false &&
    (reply.rolled_back === true || (typeof reply.code === "string" && TASK_REFUSAL_CODES.includes(reply.code) && jobberTaskEmpty))
  )
    return { kind: "refused", message: plainError(reply, "") };
  return { kind: "unknown" };
}
