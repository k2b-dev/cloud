import type { InferResponseType } from "hono/client";
import type { ObjectServiceAccountRoutes } from "../../api/object-service-accounts";
import { coreClient } from "../../clients/core";
import type { CloudResourceRef } from "../../contracts/capabilities";
import { objectIdInPath } from "../../contracts/object-service-accounts";
import { api } from "../../server/api-client";
import type { ServiceAccountWords } from "./messages";

type Client = ReturnType<typeof api.create<ObjectServiceAccountRoutes>>;
type Offer = { path: string; levels: ("read" | "write" | "admin")[] };
export type AccountPage = InferResponseType<Client[":objectId"]["$get"], 200>;
export type Account = AccountPage["items"][number];
export type Level = Offer["levels"][number];

/** The most accounts that the routes answer at once. */
export const LARGEST_PAGE = "100";

export class ServiceAccountError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | undefined,
    /** The server's own words, for the rare refusal that the section has no words for, such as a picture it cannot read. */
    readonly reason: string | undefined,
  ) {
    super(reason ?? `Service accounts: ${status}`);
  }
}

/** Nobody knows whether the change happened. The message says what may be there now, and what to do about it. */
class LostAnswerError extends Error {}

/**
 * Runs the request for a change. Only a refusal says that nothing happened. Without an answer, with a broken one or with
 * a failure of the server the change may be done, so the person reads `lost` and never just "try again".
 */
export const changed = async <T>(lost: string, change: () => Promise<T>): Promise<T> => {
  try {
    return await change();
  } catch (cause) {
    if (cause instanceof ServiceAccountError && cause.status < 500) throw cause;
    throw new LostAnswerError(lost, { cause });
  }
};

type Answer = { ok: boolean; status: number; json: () => Promise<unknown> };
const text = (body: unknown, field: string): string | undefined => {
  const value = typeof body === "object" && body !== null ? Object.getOwnPropertyDescriptor(body, field)?.value : undefined;
  return typeof value === "string" ? value : undefined;
};
/** Throws what an answer refuses. A gateway without the application answers without JSON. */
export const accepted = async <T extends Answer>(answer: Promise<T>): Promise<Extract<T, { ok: true }>> => {
  const response = await answer;
  if (isAccepted(response)) return response;
  const body = await response.json().catch(() => null);
  throw new ServiceAccountError(response.status, text(body, "code"), text(body, "message"));
};
const isAccepted = <T extends Answer>(response: T): response is Extract<T, { ok: true }> => response.ok;

const offers = new Map<string, Promise<Offer>>();
/** Which routes the type has. It does not change while a page is open, so each type is asked for once. */
const offerOf = (type: string): Promise<Offer> => {
  const known = offers.get(type);
  if (known) return known;
  const asked = accepted(coreClient.resources.types[":type"]["service-accounts"].$get({ param: { type } })).then((response) =>
    response.json(),
  );
  offers.set(type, asked);
  // A failed question is asked again the next time.
  asked.catch(() => offers.delete(type));
  return asked;
};

/** The routes of the application itself: it answers only the person who asks it directly. */
export const serviceAccountsOf = async (object: CloudResourceRef) => {
  const { path, levels } = await offerOf(object.type);
  return {
    levels,
    routes: api.create<ObjectServiceAccountRoutes>({ baseUrl: path })[":objectId"],
    param: { objectId: objectIdInPath(object.id) },
  };
};

export const refusalText = (error: unknown, t: ServiceAccountWords): string => {
  if (error instanceof LostAnswerError) return error.message;
  if (!(error instanceof ServiceAccountError)) return error instanceof TypeError && error.message ? error.message : t.failed;
  if (error.code === "SERVICE_ACCOUNTS_NOT_OFFERED") return t.notOffered;
  if (error.code === "SERVICE_ACCOUNT_MANAGED") return t.managedElsewhere;
  if (error.code === "RESOURCE_TYPE_UNKNOWN") return t.appMissing;
  if (error.code === "API_KEY_END_IN_PAST") return t.endInPast;
  // A person's own accounts: the server says what to do, in the language of the person.
  if (error.code === "BROWSER_SIGN_IN_REQUIRED" || error.code === "SIGN_IN_METHOD_UNAVAILABLE" || error.code === "REAUTHENTICATE")
    return error.reason ?? t.failed;
  switch (error.status) {
    case 401:
      return t.signedOut;
    case 403:
      return t.notManager;
    case 404:
      return t.gone;
    case 409:
      return t.changedMeanwhile;
    case 429:
      return t.tooMany;
    case 502:
    case 503:
    case 504:
      return t.appMissing;
    default:
      return t.failed;
  }
};
