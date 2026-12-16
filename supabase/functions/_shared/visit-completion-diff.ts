// Keep only the completion fields Jobber sent that differ from what the visit already holds.
// Server audit 2026-12-15, Fred's pick "Skip empty Jobber rewrites": the upcoming-visits replay (every 15 minutes) re-sent the SAME
// completed_at / completed_by / visit_status for each Calendar- and generator-made visit, and each write woke every open Calendar
// (about 2,400 empty broadcasts a day). Timestamps compare as instants: Jobber sends "...Z", Postgres answers "...+00:00".
export function changedCompletion(
  incoming: Record<string, unknown>,
  existing: { completed_at?: unknown; completed_by?: unknown; visit_status?: unknown } | null | undefined,
): Record<string, unknown> {
  if (!existing) return { ...incoming }
  const sameInstant = (a: unknown, b: unknown) =>
    (a == null && b == null) || (a != null && b != null && Date.parse(String(a)) === Date.parse(String(b)))
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(incoming)) {
    const old = (existing as Record<string, unknown>)[k]
    const same = k === 'completed_at' ? sameInstant(v, old) : (v ?? null) === (old ?? null)
    if (!same) out[k] = v
  }
  return out
}
