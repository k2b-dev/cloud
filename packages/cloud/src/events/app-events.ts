import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { SQL } from "bun";
import { z } from "zod";
import { assertAppEventSize } from "../_internal/app-event-size";
import { type CompiledCapabilities, compileCapabilities } from "../_internal/capabilities";
import { capabilityHash } from "../_internal/capability-schemas";
import {
  type AppEventDeliveryContext,
  type AppEventEnvelope,
  AppEventEnvelopeSchema,
  appEventSubscriptionId,
  withAppEventAccount,
} from "../contracts/app-events";
import { CapabilityAppIdSchema, type CapabilityDefinitions, CloudResourceRefSchema } from "../contracts/capabilities";
import { runningServiceAccount } from "../runtime/request-sql";
import { logger } from "../services/logging";
import { registerAppEventPublisher, wakeAppEventDelivery } from "./app-event-delivery";

type EventBinding = { appId: string; compiled: CompiledCapabilities };
const bindings = new WeakMap<CapabilityDefinitions, EventBinding>();
const bindingsByApp = new Map<string, EventBinding>();

/** Framework hook: bind the exact declaration object when defineApp assigns its app ID. */
export const bindAppEvents = (appId: string, definitions: CapabilityDefinitions, compiledInput?: CompiledCapabilities): void => {
  CapabilityAppIdSchema.parse(appId);
  const prior = bindings.get(definitions);
  if (prior && prior.appId !== appId) throw new Error(`Capabilities are already bound to ${prior.appId}`);
  const compiled = compiledInput ?? prior?.compiled ?? compileCapabilities(appId, definitions);
  const binding = { appId, compiled };
  bindings.set(definitions, binding);
  bindingsByApp.set(appId, binding);
  if (compiled.events.size > 0) registerAppEventPublisher(appId);
};

export const appEventBinding = (definitions: CapabilityDefinitions | string) => {
  const binding = typeof definitions === "string" ? bindingsByApp.get(definitions) : bindings.get(definitions);
  if (!binding)
    throw new Error("Bind event capabilities with defineApp before publishing or testing; a test harness accepts an explicit appId");
  return binding;
};

type EventDeclarations<T extends CapabilityDefinitions> = NonNullable<T["events"]>;
export type AppEventPublishInput<T extends CapabilityDefinitions, Key extends keyof EventDeclarations<T>> = {
  subject: string;
  data: z.input<EventDeclarations<T>[Key]["schema"]>;
  /** The ID of the request this change happens in, as Cloud gave it to the application. Leave it out for other work. */
  requestId?: string;
  /** Cloud alone names the account that acts in the request. */
  cause?: never;
  serviceAccountId?: never;
} & (EventDeclarations<T>[Key] extends { place: string } ? { place: string } : { place?: never }) &
  (EventDeclarations<T>[Key] extends { group: string } ? { group: string } : { group?: never });

/** The same declaration, JSON and byte validation for publishers and producer fixtures. */
export const buildAppEventEnvelope = <const T extends CapabilityDefinitions, Key extends Extract<keyof EventDeclarations<T>, string>>(
  definitions: T | string,
  localId: Key,
  input: AppEventPublishInput<T, Key>,
  identity: { id: string; time: string },
): AppEventEnvelope => {
  const binding = appEventBinding(definitions);
  const event = binding.compiled.events.get(localId);
  if (!event) throw new Error(`Unknown app event ${localId}`);
  if ((event.manifest.place !== undefined) !== (input.place !== undefined)) {
    throw new Error(`Event ${localId} place does not match its declaration`);
  }
  if (Object.hasOwn(input, "cause") || Object.hasOwn(input, "serviceAccountId"))
    throw new Error(`Event ${localId} cannot name its account: give requestId, and Cloud adds the account that acts in this request`);
  const groupType = event.definition.group;
  if (groupType === undefined && input.group !== undefined) throw new Error(`Event ${localId} was given a group, but declares none`);
  if (groupType !== undefined && input.group === undefined) throw new Error(`Event ${localId} needs the ID of its group ${groupType}`);
  if (groupType !== undefined && !CloudResourceRefSchema.shape.id.safeParse(input.group).success)
    throw new Error(`Event ${localId} was given a group that is not an ID of ${groupType}`);
  const data = z.json().parse(input.data);
  if (!isDeepStrictEqual(input.data, JSON.parse(JSON.stringify(data)))) {
    throw new Error("Event data must round-trip through JSON without normalization");
  }
  const parsed = event.definition.schema.parse(data);
  if (capabilityHash(parsed) !== capabilityHash(data)) throw new Error("Event schema must preserve the original JSON data");
  const envelope = AppEventEnvelopeSchema.parse({
    ...identity,
    type: `${binding.appId}.${localId}`,
    version: event.manifest.version,
    source: binding.appId,
    subject: { type: `${binding.appId}.${event.manifest.subject}`, id: input.subject },
    ...(event.manifest.place !== undefined ? { place: { type: `${binding.appId}.${event.manifest.place}`, id: input.place } } : {}),
    ...(groupType !== undefined ? { group: { type: `${binding.appId}.${groupType}`, id: input.group } } : {}),
    ...(input.requestId !== undefined ? { cause: { requestId: input.requestId } } : {}),
    data,
  });
  assertAppEventSize(envelope);
  return envelope;
};

/**
 * The event ID for an ID an app supplies: a UUID (version 8, by SHA-256) of the app and its ID, so a supplied ID is
 * unique per app and two apps that happen to pick the same one never share an event.
 */
export const scopedAppEventId = (appId: string, id: string) => {
  const bytes = createHash("sha256").update(`cloud.app-event\0${appId}\0${id}`).digest();
  bytes[6] = (bytes[6]! & 0x0f) | 0x80;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.subarray(0, 16).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};

let accountColumn: "unknown" | "missing" | "ready" = "unknown";
/** Core adds the column when it is updated. Until then an event goes without its account, which is only a hint. */
const canStoreAccount = async (tx: SQL, appId: string): Promise<boolean> => {
  if (accountColumn === "ready") return true;
  const [column] = await tx<{ ready: boolean }[]>`SELECT EXISTS(SELECT FROM pg_attribute
    WHERE attrelid = to_regclass('events.outbox') AND attname = 'service_account_id' AND NOT attisdropped) AS ready`;
  const known = accountColumn;
  accountColumn = column?.ready ? "ready" : "missing";
  if (accountColumn === "missing" && known === "unknown")
    logger("events:app").warn("App events name no service account until Cloud Core is updated", { appId });
  return accountColumn === "ready";
};

/**
 * Writes in the domain transaction; wake only after commit. Delivery is at least once. `options.id` names the event,
 * unique per app: publishing the same fact again with the same ID (a retry after a crash) adds no second event.
 *
 * With the ID of the running request, Cloud adds the service account that acts in it. It names nobody for a person, for
 * another ID, and outside a request.
 */
export const appEvents = <const T extends CapabilityDefinitions>(definitions: T | string) => ({
  publish: async <Key extends Extract<keyof EventDeclarations<T>, string>>(
    tx: SQL,
    localId: Key,
    input: AppEventPublishInput<T, Key>,
    options: { id?: string } = {},
  ): Promise<AppEventEnvelope> => {
    // Before anything is awaited: a change that is reported later belongs to no request any more.
    const actingAccount = runningServiceAccount(input.requestId);
    const original = buildAppEventEnvelope<T, Key>(definitions, localId, input, {
      id: options.id === undefined ? crypto.randomUUID() : scopedAppEventId(appEventBinding(definitions).appId, options.id),
      time: new Date().toISOString(),
    });
    // Registration cutoffs use the same PostgreSQL clock. Process clock skew must not drop fresh resource events.
    const [publication] = await tx<{ time: string }[]>`
      SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS time`;
    if (!publication) throw new Error("Event publication timestamp unavailable");
    const envelope = AppEventEnvelopeSchema.parse({ ...original, time: publication.time });
    assertAppEventSize(envelope);
    // A full valid resource ref can exceed the existing outbox's 600-character key bound.
    const orderingKey = capabilityHash(envelope.subject);
    if (actingAccount !== null && (await canStoreAccount(tx, envelope.source))) {
      await tx`INSERT INTO events.outbox (id, app_id, kind, ordering_key, payload, service_account_id)
        VALUES (${envelope.id}::uuid, ${envelope.source}, 'event', ${orderingKey}, ${JSON.stringify(envelope)}::text::jsonb,
          ${actingAccount}::uuid)
        ON CONFLICT (id) DO NOTHING`;
      return withAppEventAccount(envelope, actingAccount);
    }
    if (options.id === undefined)
      await tx`SELECT events.enqueue(${envelope.id}::uuid, ${envelope.source}, 'event', ${orderingKey}, ${JSON.stringify(envelope)}::text::jsonb)`;
    // A named event still waiting in the outbox stays as it is; one already sent is dropped again at acceptance.
    else
      await tx`INSERT INTO events.outbox (id, app_id, kind, ordering_key, payload)
        VALUES (${envelope.id}::uuid, ${envelope.source}, 'event', ${orderingKey}, ${JSON.stringify(envelope)}::text::jsonb)
        ON CONFLICT (id) DO NOTHING`;
    return envelope;
  },
  wake: (): void => {
    const binding = typeof definitions === "string" ? bindingsByApp.get(definitions) : bindings.get(definitions);
    if (binding) wakeAppEventDelivery(binding.appId);
  },
});

/** Shared by the framework route and subscription tests; validates before executing application code. */
export const deliverAppEvent = async (params: {
  compiled: CompiledCapabilities;
  subscriptionId: string;
  envelope: unknown;
  context: AppEventDeliveryContext;
}): Promise<void> => {
  const envelope = AppEventEnvelopeSchema.parse(params.envelope);
  assertAppEventSize(envelope);
  if (
    !envelope.type.startsWith(`${envelope.source}.`) ||
    !envelope.subject.type.startsWith(`${envelope.source}.`) ||
    (envelope.place && !envelope.place.type.startsWith(`${envelope.source}.`)) ||
    (envelope.group && !envelope.group.type.startsWith(`${envelope.source}.`))
  )
    throw new Error("App event source does not match its namespaced types");
  if (envelope.place) throw new Error("resource_events_unsupported");
  const subscription = params.compiled.subscribes.get(envelope.type);
  if (!subscription || subscription.manifest.version !== envelope.version) {
    throw new Error("App event subscription not found for type and version");
  }
  if (params.subscriptionId !== appEventSubscriptionId(params.compiled.manifest.appId, envelope.type, envelope.version)) {
    throw new Error("App event subscription ID mismatch");
  }
  if (
    params.context.subscriptionId !== params.subscriptionId ||
    params.context.eventId !== envelope.id ||
    !Number.isSafeInteger(params.context.attempt) ||
    params.context.attempt < 1
  )
    throw new Error("App event delivery context mismatch");
  params.context.signal.throwIfAborted();
  const data = subscription.definition.schema.parse(envelope.data);
  await subscription.definition.run({ ...envelope, data }, params.context);
};
