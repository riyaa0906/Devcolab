import { z } from "zod";
export const joinInput = z.object({ sessionId: z.uuid() }).strict();
const position = z
  .object({
    line: z.number().int().min(1).max(1048577),
    column: z.number().int().min(1).max(1048577),
  })
  .strict();
export const activityInput = z
  .object({
    fileId: z.uuid(),
    revision: z.number().int().min(1).max(2147483647),
    editing: z.boolean(),
    cursor: position,
    selection: z.object({ start: position, end: position }).strict().optional(),
  })
  .strict()
  .nullable();

export function activityFits(
  source: string,
  activity: NonNullable<z.infer<typeof activityInput>>,
) {
  const lines = source.split("\n");
  const fits = ({ line, column }: { line: number; column: number }) =>
    line <= lines.length && column <= (lines[line - 1]?.length ?? 0) + 1;
  const { selection } = activity;
  if (!selection) return fits(activity.cursor);
  const { start, end } = selection;
  return (
    fits(activity.cursor) &&
    fits(start) &&
    fits(end) &&
    (start.line < end.line ||
      (start.line === end.line && start.column <= end.column))
  );
}
