import {
  type CapabilityCaller,
  invokeCapabilityWithDataSchema,
  type MessageDraftProvider,
  messageDraftProviders,
} from "@k2b/cloud/capabilities/server";
import {
  type CloudResourceRef,
  MessageDraftCreateDataSchema,
  type MessageDraftCreateInput,
  MessageDraftCreateInputSchema,
  type MessageDraftSender,
  MessageDraftSendersDataSchema,
} from "@k2b/cloud/contracts";
import { REQUEST_IDLE_TIMEOUT_SECONDS } from "@k2b/cloud/server";
import { logger } from "@k2b/cloud/services";
import type { CalendarAddress, InvitationSenderAccount } from "../integration";

const log = logger("spaces:message-drafts");

/**
 * The person's request, forwarded to Core and the provider: Spaces drafts under their authority, never its own. A
 * `transport` replaces the HTTP call to Core on the server only, as in tests.
 */
export type MessageDraftRequest = Pick<
  CapabilityCaller,
  "cookie" | "authorization" | "requestId" | "traceparent" | "tracestate" | "locale" | "signal" | "transport"
>;

type IntegrationFailure = { ok: false; code: string; message: string; status: number };
type IntegrationResult<T> = { ok: true; data: T } | IntegrationFailure;

// One fifth of the HTTP idle budget, like the server-rendered invitation read.
const DISCOVERY_MS = (REQUEST_IDLE_TIMEOUT_SECONDS * 1000) / 5;
// Each provider's sender list gets the same budget as discovery; discovery and the parallel lists together stay
// within two fifths of the idle budget.
const PROVIDER_MS = DISCOVERY_MS;
// The picker's bounds: at most 200 accounts with at most 100 senders each (InvitationSenderAccountsSchema).
const MAX_ACCOUNTS = 200;
const MAX_IDENTITIES = 100;
const SENDERS_PAGE = 100;

/** Discovery seam; tests replace it to count Core calls or to offer a fake provider. */
export const messageDraftDependencies = { discover: messageDraftProviders };

const failure = (code: string, message: string, status: number): IntegrationFailure => ({ ok: false, code, message, status });

/** The providers this person may draft with, discovered per request without a cache. Fails closed on discovery errors. */
export const discoverMessageDraftProviders = async (request: MessageDraftRequest): Promise<IntegrationResult<MessageDraftProvider[]>> => {
  try {
    return { ok: true, data: await messageDraftDependencies.discover(request, { deadline: Date.now() + DISCOVERY_MS }) };
  } catch (error) {
    return failure("MESSAGE_DRAFT_DISCOVERY", error instanceof Error ? error.message : "Message draft discovery failed", 503);
  }
};

/** What the provider calls an account, from its catalog Type; its own name when the Type has no title. */
const accountLabel = (provider: MessageDraftProvider, account: CloudResourceRef) =>
  provider.app.manifest.types.find((type) => `${provider.app.appId}.${type.localId}` === account.type)?.title ?? provider.app.appName;

/**
 * All senders of one provider. A cursor whose sender is gone answers 409 CONFLICT; the list then starts once more
 * without a cursor, as the role's contract asks. `signal` ends the whole listing, restart included.
 */
const listProviderSenders = async (
  provider: MessageDraftProvider,
  request: MessageDraftRequest,
  signal: AbortSignal,
): Promise<IntegrationResult<MessageDraftSender[]>> => {
  const senders: MessageDraftSender[] = [];
  const seenCursors = new Set<string>();
  let cursor: string | undefined;
  let restarted = false;
  while (senders.length <= MAX_ACCOUNTS * MAX_IDENTITIES) {
    const page = await invokeCapabilityWithDataSchema(
      {
        appId: provider.app.appId,
        capabilityId: provider.senders,
        kind: "query",
        input: { limit: SENDERS_PAGE, ...(cursor ? { cursor } : {}) },
        signal,
      },
      MessageDraftSendersDataSchema,
      request,
    );
    if (!page.ok && page.error.code === "CONFLICT" && cursor && !restarted) {
      restarted = true;
      senders.length = 0;
      seenCursors.clear();
      cursor = undefined;
      continue;
    }
    if (!page.ok) return failure(page.error.code, page.error.message, unavailable(page.error.code) ? 503 : page.error.status);
    senders.push(...page.data.data);
    if (!page.data.page?.hasMore) return { ok: true, data: senders };
    const next = page.data.page.nextCursor;
    if (page.data.data.length === 0 || seenCursors.has(next)) return failure("INVALID_APP_RESPONSE", "Invalid sender continuation", 502);
    seenCursors.add(next);
    cursor = next;
  }
  return failure("RESULT_TOO_LARGE", "Too many senders for the invitation picker", 422);
};

const unavailable = (code: string) => code === "APP_UNAVAILABLE" || code === "CAPABILITY_NOT_FOUND";

/**
 * The accounts of every provider, each with its senders, in the order the providers list them. The providers answer
 * side by side, each within the discovery's own budget, so the picker waits for at most one such budget after
 * discovery. A provider that fails or does not answer in time drops out and the others stay usable; only when every
 * provider fails does the list fail.
 */
export const listInvitationSenderAccounts = async (
  providers: MessageDraftProvider[],
  request: MessageDraftRequest,
): Promise<IntegrationResult<InvitationSenderAccount[]>> => {
  const listed = await Promise.all(providers.map((provider) => listProviderSenders(provider, request, AbortSignal.timeout(PROVIDER_MS))));
  const failures = listed.flatMap((senders, index) => (senders.ok ? [] : [{ provider: providers[index]!, failure: senders }]));
  for (const { provider, failure } of failures)
    log.warn("A message draft provider's senders are unavailable", { app: provider.app.appId, code: failure.code });
  if (failures.length > 0 && failures.length === providers.length) return failures[0]!.failure;
  const accounts = new Map<string, InvitationSenderAccount>();
  for (const [index, provider] of providers.entries()) {
    const senders = listed[index]!;
    if (!senders.ok) continue;
    for (const sender of senders.data) {
      const key = JSON.stringify([provider.app.appId, sender.account.type, sender.account.id]);
      let account = accounts.get(key);
      if (!account) {
        if (accounts.size >= MAX_ACCOUNTS) return failure("RESULT_TOO_LARGE", "Too many accounts for the invitation picker", 422);
        account = {
          provider: provider.app.appId,
          providerName: provider.app.appName,
          accountLabel: accountLabel(provider, sender.account),
          account: sender.account,
          name: sender.accountTitle,
          identities: [],
        };
        accounts.set(key, account);
      }
      if (account.identities.length >= MAX_IDENTITIES)
        return failure("RESULT_TOO_LARGE", "Too many senders for the invitation picker", 422);
      account.identities.push({
        identity: sender.identity,
        label: sender.label,
        from: { name: sender.name, address: sender.address },
        isDefault: sender.isDefault,
      });
    }
  }
  return { ok: true, data: [...accounts.values()] };
};

/** One idempotent editable draft with the calendar file; the provider checks the sender and the person's access again. */
export const createInvitationDraft = async (
  params: {
    provider: MessageDraftProvider;
    account: CloudResourceRef;
    identity: CloudResourceRef;
    to: CalendarAddress[];
    subject: string;
    text: string;
    calendar: string;
    idempotencyKey: string;
  },
  request: MessageDraftRequest,
): Promise<IntegrationResult<CloudResourceRef>> => {
  const input = MessageDraftCreateInputSchema.safeParse({
    account: params.account,
    identity: params.identity,
    to: params.to.map((address) => (address.name ? { name: address.name, address: address.address } : { address: address.address })),
    subject: params.subject,
    text: params.text,
    attachments: [
      {
        filename: "invitation.ics",
        contentType: `text/calendar; method=${params.calendar.includes("METHOD:CANCEL") ? "CANCEL" : "REQUEST"}; charset=utf-8`,
        base64: Buffer.from(params.calendar, "utf8").toString("base64"),
      },
    ],
  } satisfies MessageDraftCreateInput);
  if (!input.success) return failure("BAD_INPUT", "The invitation does not fit a message draft", 400);
  const created = await invokeCapabilityWithDataSchema(
    {
      appId: params.provider.app.appId,
      capabilityId: params.provider.create,
      kind: "action",
      input: input.data,
      idempotencyKey: params.idempotencyKey,
    },
    MessageDraftCreateDataSchema,
    request,
  );
  if (!created.ok) return failure(created.error.code, created.error.message, unavailable(created.error.code) ? 503 : created.error.status);
  return { ok: true, data: created.data.data.draft };
};
