import { z } from "zod";
import { SeenSeriesSchema } from "./contracts";

// Apart from `contracts.ts`, which the mobile app loads.
export const RemoveRecurrenceSchema = z.object({
  recurrenceId: z.string().datetime().describe("Original timestamp of the event in the series, also when it was moved since"),
  scope: z.enum(["this", "following"]).describe("Only this event, or this and all following events of the series"),
  expectedRecurrence: SeenSeriesSchema.optional(),
});
export type RemoveRecurrence = z.infer<typeof RemoveRecurrenceSchema>;

export const RecurrenceRemovalSchema = z.object({
  removed: z.boolean().describe("False when the event was already removed, so nothing changed"),
  seriesDeleted: z.boolean().describe("True when no event was left and the series itself is gone"),
});
export type RecurrenceRemoval = z.infer<typeof RecurrenceRemovalSchema>;
