import { z } from "zod";
import { CapabilityAppIdSchema, CapabilityQualifiedIdSchema, CloudResourceRefSchema } from "./capabilities";

/** Maximum PostgreSQL jsonb-text size of the complete envelope, including separator spaces. */
export const APP_EVENT_MAX_BYTES = 4096;

export const AppEventEnvelopeSchema = z
  .object({
    id: z.uuid().describe("Stable event UUID."),
    type: CapabilityQualifiedIdSchema.describe("Qualified event name."),
    version: z.number().int().positive().describe("Declared event schema version."),
    source: CapabilityAppIdSchema.describe("Publishing application ID."),
    time: z.iso.datetime({ offset: true }).describe("Time the event occurred."),
    subject: CloudResourceRefSchema.describe("What the event is about."),
    place: CloudResourceRefSchema.optional().describe("Place of the event."),
    group: CloudResourceRefSchema.optional().describe("Larger thing it belongs to."),
    cause: z
      .object({ requestId: z.string().min(1).max(256).describe("Originating request identity.") })
      .strict()
      .optional()
      .describe("Originating request."),
    data: z.json().describe("Data of the event."),
  })
  .strict();

export type AppEventEnvelope<Data = unknown> = Omit<z.infer<typeof AppEventEnvelopeSchema>, "data"> & { data: Data };

/**
 * The thing whose events belong together: the group the application gave, otherwise the subject itself.
 * It says nothing about access; whoever acts on it checks the resource like any other.
 */
export const appEventGroup = (envelope: Pick<AppEventEnvelope, "subject" | "group">): AppEventEnvelope["subject"] =>
  envelope.group ?? envelope.subject;

/** Delivery runs as the subscribing service, without a user's request authority. */
export type AppEventDeliveryContext = {
  subscriptionId: string;
  eventId: string;
  attempt: number;
  signal: AbortSignal;
};

export type AppEventDefinition<Schema extends z.ZodType = z.ZodType> = {
  version: number;
  title: string;
  description: string;
  subject: string;
  place?: string;
  /** Local Type of the larger thing the event belongs to. Needs no reader: it grants nothing and filters nothing. */
  group?: string;
  schema: Schema;
  automation?: false;
  /** Permission-aware query ({ id: subject.id } -> envelope) for one immutable occurrence per subject. */
  catchup?: string;
};

export type AppEventSubscriptionDefinition<Schema extends z.ZodType = z.ZodType> = {
  version: number;
  schema: Schema;
  run(envelope: AppEventEnvelope<z.output<Schema>>, context: AppEventDeliveryContext): unknown | Promise<unknown>;
};

export const appEventSubscriptionId = (subscriber: string, type: string, version: number): string =>
  `${CapabilityAppIdSchema.parse(subscriber)}:${CapabilityQualifiedIdSchema.parse(type)}@${z.number().int().positive().parse(version)}`;
