import type { Principal } from "@k2b/cloud/contracts";
import { hc } from "hono/client";
import type v2BasesApi from "../../../api/v2-bases";
import type { BaseColor, V2Base } from "../../../v2/bases";
import type { HoldInput } from "../../../v2/retention-contracts";
import type { AVAILABLE_TEMPLATE_IDS } from "../../../v2/templates/summaries";

/** A base as its pages show it: what `GET /api/grids/bases/:id` answers. */
export type BaseView = V2Base;

/** A base in the switcher: its id, its name and, once listed, its sign (icon and colour name). */
export type BaseLink = { id: string; name: string; icon?: string; color?: string };

/** The level a grant gives on a base. */
export type BaseLevel = V2Base["permission"];

/** The words a failed call says: a missing Manage apart, any other failure alike. */
export type FailureWords = { failed: string; needsManage: string };

const client = hc<typeof v2BasesApi>("/api/grids/bases");

const failure = (response: { status: number }, words: FailureWords) =>
  new Error(response.status === 403 ? words.needsManage : words.failed);

/**
 * What a refused share says: the server's reason in the reader's language when it names one, such as an account that
 * nobody can add, or that somebody has to keep Manage. A 403 without a reason only means that Manage is missing.
 */
const accessFailure = async (response: { status: number; json: () => Promise<unknown> }, words: FailureWords) => {
  if (response.status !== 403 && response.status !== 404 && response.status !== 409) return failure(response, words);
  const refusal = (await response.json().catch(() => undefined)) as { code?: string; message?: string } | undefined;
  if (response.status === 409 && refusal?.code !== "LAST_MANAGER") return failure(response, words);
  return refusal?.code && refusal.code !== "FORBIDDEN" && refusal.message ? new Error(refusal.message) : failure(response, words);
};

/** The calls the pages of a base make in the browser; the server pages read the services directly. */
export const basesApi = {
  installTemplateCode: async (id: string) => {
    const response = await client[":id"]["template-code"].$post({ param: { id } });
    if (!response.ok) throw new Error("Template Code installation failed");
  },
  read: async (id: string, words: FailureWords, opts: { since?: string; signal?: AbortSignal } = {}) => {
    const response = await client[":id"].$get({ param: { id }, query: { since: opts.since } }, { init: { signal: opts.signal } });
    if (!response.ok) throw failure(response, words);
    return response.json();
  },
  /** Makes a base, empty or from a template with or without its examples; the caller manages it. */
  create: async (
    name: string,
    words: FailureWords,
    from?: { template: (typeof AVAILABLE_TEMPLATE_IDS)[number]; examples: boolean },
    opts: { signal?: AbortSignal } = {},
  ) => {
    const response = await client.index.$post({ json: { name, ...from } }, { init: { signal: opts.signal } });
    if (!response.ok) throw failure(response, words);
    return response.json();
  },
  /** One page of the bases the caller may read, oldest first, at most 1000 (the API's own bound); `after` the last id. */
  list: async (words: FailureWords, after?: string) => {
    const response = await client.index.$get({ query: { limit: "1000", after } });
    if (!response.ok) throw failure(response, words);
    return response.json();
  },
  /** Changes the base's name and sign (icon, colour of the card palette); Manage. */
  change: async (id: string, change: { name: string; icon: string; color: BaseColor }, words: FailureWords) => {
    const response = await client[":id"].$patch({ param: { id }, json: change });
    if (!response.ok) throw failure(response, words);
    return response.json();
  },
  /** Changes only the base's name; Manage. */
  rename: async (id: string, name: string, words: FailureWords) => {
    const response = await client[":id"].$patch({ param: { id }, json: { name } });
    if (!response.ok) throw failure(response, words);
    return response.json();
  },
  remove: async (id: string, words: FailureWords) => {
    const response = await client[":id"].$delete({ param: { id } });
    if (!response.ok) throw failure(response, words);
  },
  /** Adds an empty table at the base's schema `version`; 409 means another change stopped it (`busy`) or the base changed since (`stale`). */
  addTable: async (id: string, version: number, name: string, words: FailureWords & { stale: string; busy: string }) => {
    const response = await client[":id"].tables.$post({ param: { id }, json: { version, name } });
    if (response.status === 409) {
      const refusal = (await response.json().catch(() => undefined)) as { retryable?: boolean } | undefined;
      throw new Error(refusal?.retryable ? words.busy : words.stale);
    }
    if (!response.ok) throw failure(response, words);
    return response.json();
  },
  access: async (id: string, words: FailureWords) => {
    const response = await client[":id"].access.$get({ param: { id } });
    if (!response.ok) throw await accessFailure(response, words);
    return response.json();
  },
  grant: async (id: string, principal: Principal, permission: BaseLevel, words: FailureWords) => {
    const response = await client[":id"].access.$post({ param: { id }, json: { principal, permission } });
    if (!response.ok) throw await accessFailure(response, words);
    return response.json();
  },
  update: async (id: string, accessId: string, permission: BaseLevel, words: FailureWords) => {
    const response = await client[":id"].access[":accessId"].$patch({ param: { id, accessId }, json: { permission } });
    if (!response.ok) throw await accessFailure(response, words);
  },
  setHold: async (id: string, hold: HoldInput, words: FailureWords) => {
    const response = await client[":id"].retention.holds.$post({ param: { id }, json: hold });
    if (!response.ok) throw failure(response, words);
    return response.json();
  },
  releaseHold: async (id: string, holdId: string, reason: string, words: FailureWords) => {
    const response = await client[":id"].retention.holds[":holdId"].$delete({ param: { id, holdId }, json: { reason } });
    if (!response.ok) throw failure(response, words);
    return response.json();
  },
  /** What the settings show of the base's retention, read again after a hold changes. */
  retention: async (id: string, words: FailureWords) => {
    const response = await client[":id"].retention.summary.$get({ param: { id } });
    if (!response.ok) throw failure(response, words);
    return response.json();
  },
  revoke: async (id: string, accessId: string, words: FailureWords) => {
    const response = await client[":id"].access[":accessId"].$delete({ param: { id, accessId } });
    if (!response.ok) throw await accessFailure(response, words);
  },
};
