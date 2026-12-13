import { z } from "zod";
import { BoundViewSchema } from "#block-view-schema";
import type { FormFieldError } from "../blocks/forms";
import { CapabilityActionReviewDataSchema } from "./capability-calls";

const error = z.enum([
  "required",
  "type",
  "pattern",
  "too_short",
  "too_long",
  "too_small",
  "too_large",
  "step",
  "option",
  "unknown_field",
] satisfies FormFieldError[]);

export const ViewFormReplySchema = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("invalid"), errors: z.record(z.string(), error) }),
  z.strictObject({
    status: z.literal("review"),
    confirmation: z.uuid(),
    review: CapabilityActionReviewDataSchema,
    appName: z.string(),
    appIcon: z.string(),
    label: z.string(),
  }),
  z.strictObject({
    status: z.literal("done"),
    view: BoundViewSchema.optional(),
    formId: z.uuid().optional(),
    summary: z.string().optional(),
  }),
  z.strictObject({ status: z.enum(["expired", "failed", "unknown"]) }),
]);
export type ViewFormReply = z.infer<typeof ViewFormReplySchema>;
