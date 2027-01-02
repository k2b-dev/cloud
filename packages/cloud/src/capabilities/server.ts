import { appUpdateRequiredBody, hasOtherProtocolVersion } from "../_internal/app-protocol-version";
import {
  isPersonVisibleCapabilityAction,
  isPersonVisibleCapabilityQuery,
  resolveCapabilityActionWording,
  resolveCapabilityManifestPresentation,
} from "../_internal/capabilities";
import type { CapabilityActionWording } from "../_internal/capability-sentences";
import { getApp, getCapability } from "../_internal/registry";
import { dispatchCapability } from "../api/capabilities";
import { CAPABILITY_MAX_REVIEW_RESPONSE_BYTES, CapabilityActionReviewDataSchema } from "../contracts/capabilities";
import type { RequestAuthority } from "../server";
import { canUseApp } from "../services/app-access";
import { resolveAppPresentation } from "../shared/app-presentation";
import { capabilityMessages } from "../shared/capability-messages";
import { DEFAULT_LOCALE } from "../shared/locale";
import { readCapabilityResponse } from "./response";
import { type CapabilityCaller, callerRequest, unavailable } from "./server-invoke";
import { combineCapabilitySignals } from "./signals";
import type { CapabilityCatalogAppClientResult, CapabilityInvocation, CapabilityReviewClientResult } from "./types";

export { hasOtherProtocolVersion } from "../_internal/app-protocol-version";
export type { CapabilityActionWording } from "../_internal/capability-sentences";
export { listResourceManagers } from "./resource-readers";
export {
  appCaller,
  type CapabilityCaller,
  invokeCapability,
  invokeCapabilityWithDataSchema,
  listCapabilityCatalog,
} from "./server-invoke";
export type {
  CapabilityCatalogApp,
  CapabilityCatalogAppClientResult,
  CapabilityCatalogClientResult,
  CapabilityClientResult,
  CapabilityInvocation,
  CapabilityReviewClientResult,
} from "./types";

export const getCapabilityCatalogApp = async (
  appId: string,
  locale?: string,
  authority: RequestAuthority | null = null,
): Promise<CapabilityCatalogAppClientResult> => {
  try {
    const [capability, registeredApp] = await Promise.all([getCapability(appId), getApp(appId)]);
    // An app that waits for its update is not gone: what belongs to it stays and works again after the update.
    if (registeredApp && hasOtherProtocolVersion(registeredApp))
      return { ok: false, error: { ...appUpdateRequiredBody(appId, locale), status: 503 } };
    if (!capability || !registeredApp) return { ok: true, data: null, absent: true };
    const presentedApp = locale ? resolveAppPresentation(registeredApp, locale) : registeredApp;
    const manifest = locale
      ? resolveCapabilityManifestPresentation(capability.manifest, capability.presentation, locale)
      : capability.manifest;
    return {
      ok: true,
      data: (await canUseApp(authority, registeredApp))
        ? {
            appId: capability.appId,
            appName: presentedApp.name ?? capability.appName,
            appIcon: capability.appIcon,
            appDescription: presentedApp.description ?? capability.appDescription,
            manifest: {
              ...manifest,
              queries: manifest.queries.filter(isPersonVisibleCapabilityQuery),
              actions: manifest.actions.filter(isPersonVisibleCapabilityAction),
            },
          }
        : null,
    };
  } catch {
    return { ok: false, error: { code: "APP_UNAVAILABLE", message: capabilityMessages(locale).cloudUnavailable, status: 503 } };
  }
};

/**
 * Live registry facts for the read check of Code route hosting (G1): which input fields of each app-wide Query name a
 * resource it reads (a type's reader with `id`, and declared `inputRefs`), each type's reader, and whether the app keeps
 * its data off public Code routes. No presentation, no authority; `null` for an unknown app.
 */
export const getCapabilityCodeReadFacts = async (
  appId: string,
): Promise<{
  /** Qualified Query ID → input field → qualified resource type. */
  inputRefs: Readonly<Record<string, Readonly<Record<string, string>>>>;
  typeReaders: Readonly<Record<string, string>>;
  publicRoutes: boolean;
} | null> => {
  const capability = await getCapability(appId);
  if (!capability) return null;
  const queries = new Set(capability.manifest.queries.map((query) => query.localId));
  const inputRefs: Record<string, Record<string, string>> = {};
  const typeReaders: Record<string, string> = {};
  for (const type of capability.manifest.types) {
    if (!type.reader || !queries.has(type.reader)) continue;
    const reader = `${appId}.${type.reader}`;
    inputRefs[reader] = { id: `${appId}.${type.localId}`, ...inputRefs[reader] };
    typeReaders[`${appId}.${type.localId}`] = type.reader;
  }
  for (const query of capability.manifest.queries) {
    const capabilityId = `${appId}.${query.localId}`;
    for (const [field, type] of Object.entries(query.inputRefs ?? {}))
      inputRefs[capabilityId] = { ...inputRefs[capabilityId], [field]: `${appId}.${type}` };
  }
  return { inputRefs, typeReaders, publicRoutes: capability.manifest.code?.publicRoutes !== false };
};

/**
 * How people read calls of one Action in a locale, from the live registry like the Assistant's own calls: its title,
 * the app's sentences, and the labelled fields of the generic sentence. Pass `sentences` and `fields` to the chat's
 * approval card, so an approval a script or app asks for reads like the same call in a chat. `null` for an unknown
 * app or Action.
 */
export const getCapabilityActionWording = async (
  appId: string,
  localId: string,
  locale?: string,
  authority: RequestAuthority | null = null,
): Promise<CapabilityActionWording | null> => {
  const registeredApp = await getApp(appId);
  if (!registeredApp || !(await canUseApp(authority, registeredApp))) return null;
  const capability = await getCapability(appId);
  const action = capability?.manifest.actions.find((candidate) => candidate.localId === localId);
  return capability && action ? resolveCapabilityActionWording(action, capability.presentation, locale ?? DEFAULT_LOCALE) : null;
};

export const reviewCapabilityAction = async <TInput = unknown>(
  invocation: Omit<CapabilityInvocation<TInput>, "kind" | "idempotencyKey">,
  caller: CapabilityCaller,
): Promise<CapabilityReviewClientResult> => {
  try {
    if (caller.app || caller.workload) throw new Error("App query authority cannot review Actions");
    if (caller.authority) {
      if (caller.authorization || caller.cookie || caller.mandate || caller.transport)
        throw new Error("Use exactly one capability authority source");
      const request = await callerRequest(caller, "/api/capabilities/review", undefined, invocation.signal);
      const outcome = await dispatchCapability({
        request,
        kind: "actions",
        review: true,
        appId: invocation.appId,
        capabilityId: invocation.capabilityId,
        input: invocation.input,
        ...(invocation.target ? { target: invocation.target } : {}),
        ...(invocation.refs ? { refs: invocation.refs } : {}),
        authority: caller.authority,
        locale: caller.locale ?? undefined,
        origin: caller.origin ?? "app",
      });
      return await readCapabilityResponse(
        outcome,
        CapabilityActionReviewDataSchema,
        CAPABILITY_MAX_REVIEW_RESPONSE_BYTES,
        combineCapabilitySignals(caller.signal, invocation.signal),
      );
    }
    const response = await (caller.transport ?? fetch)(
      new Request(
        await callerRequest(
          caller,
          `/api/capabilities/v1/actions/${encodeURIComponent(invocation.appId)}/${encodeURIComponent(invocation.capabilityId)}/review`,
          undefined,
          invocation.signal,
        ),
        {
          body: JSON.stringify({
            input: invocation.input,
            ...(invocation.target ? { target: invocation.target } : {}),
            ...(invocation.refs ? { refs: invocation.refs } : {}),
          }),
        },
      ),
    );
    return await readCapabilityResponse(
      response,
      CapabilityActionReviewDataSchema,
      CAPABILITY_MAX_REVIEW_RESPONSE_BYTES,
      combineCapabilitySignals(caller.signal, invocation.signal),
    );
  } catch (cause) {
    return unavailable(cause, undefined, caller.locale ?? undefined);
  }
};

/** Authenticated continuation of a capability stream, with no app-specific URL handling. */
export async function transferCapabilityStream(
  stream: import("../contracts/capabilities").CapabilityStream,
  verb: import("./streams").CapabilityStreamVerb,
  caller: CapabilityCaller,
  body?: BodyInit,
): Promise<Response> {
  if (caller.mandate || caller.workload) throw new Error("Capability streams require request authority");
  const path = `/api/capabilities/v1/streams/${verb}`;
  const source = await callerRequest(caller, path);
  const headers = new Headers(source.headers);
  headers.set("x-cloud-stream-id", stream.id);
  headers.set("content-type", "application/octet-stream");
  const request = new Request(source, {
    method: "POST",
    headers,
    body,
    signal: caller.signal,
    // @ts-expect-error Streaming server request bodies require duplex.
    duplex: body instanceof ReadableStream ? "half" : undefined,
  });
  if (caller.authority) {
    if (caller.cookie || caller.authorization || caller.transport) throw new Error("Use one authority source");
    const { dispatchCapabilityStream } = await import("../api/capability-streams");
    return dispatchCapabilityStream(request, caller.authority, verb);
  }
  return caller.transport ? caller.transport(request) : fetch(request, { redirect: "error" });
}

export { signCodeOwnerRead, verifyCodeOwnerRead } from "../code/owner-proof";
export type { CapabilityInvocationBody, NormalizedCapabilityCall } from "../contracts/capabilities";
export { type AppStatusProvider, appStatusProviders } from "./app-status-providers";
export {
  CALENDAR_VIEW_MAX_RANGE_MS,
  type CalendarReadResult,
  CalendarReadResultSchema,
  type CalendarSelection,
  CalendarSourceErrorSchema,
  type CalendarSourceListEntry,
  CalendarSourceListEntrySchema,
  type CalendarSourceState,
  CalendarSourceStateSchema,
  type CalendarSourceSummary,
  CalendarSourceSummarySchema,
  CalendarViewRangeSchema,
  listCalendarSources,
  readCalendarEvents,
} from "./calendar-sources";
export {
  capabilityCallDigest,
  capabilityCallFromTool,
  capabilityInvocationBody,
  capabilityToolInputSchema,
  normalizeCapabilityCall,
} from "./calls";
export { type DiscussionProvider, discussionProviders } from "./discussion-providers";
export { type MessageDraftProvider, messageDraftProviders } from "./message-draft-providers";
export { ResourceReaderRateLimited, type ResourceReadersResult, readResourcePrincipals } from "./resource-readers";
export {
  actionReview,
  type CapabilityReviewForms,
  capabilityReviewRememberScope,
  capabilityReviewView,
} from "./reviews";
