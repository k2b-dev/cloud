import { z } from "zod";
import { CapabilityAppIdSchema, CapabilityQualifiedIdSchema, CloudResourceRefSchema } from "./capabilities";

/**
 * Maximum PostgreSQL jsonb-text size of what the application publishes, including separator spaces. The account that
 * Cloud adds to the cause does not count.
 */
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
      .object({
        requestId: z.string().min(1).max(256).describe("Originating request identity."),
        serviceAccountId: z.uuid().optional().describe("Service account that acted in this request. Absent for a person."),
      })
      .strict()
      .optional()
      .describe("Originating request."),
    data: z.json().describe("Data of the event."),
  })
  .strict();

export type AppEventEnvelope<Data = unknown> = Omit<z.infer<typeof AppEventEnvelopeSchema>, "data"> & { data: Data };

/**
 * The service account that caused the event, apart from what the application published. Cloud stores and sends it beside
 * the event, so everything that only knows events without it keeps working.
 */
export const splitAppEventAccount = <Event extends Pick<AppEventEnvelope, "cause">>(
  event: Event,
): { event: Event; serviceAccountId: string | null } => {
  if (event.cause?.serviceAccountId === undefined) return { event, serviceAccountId: null };
  const { serviceAccountId, ...cause } = event.cause;
  return { event: { ...event, cause }, serviceAccountId };
};

/** The event as a subscriber gets it. Without a named request there is no account either. */
export const withAppEventAccount = <Event extends Pick<AppEventEnvelope, "cause">>(event: Event, serviceAccountId: string | null): Event =>
  event.cause && serviceAccountId !== null ? { ...event, cause: { ...event.cause, serviceAccountId } } : event;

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
