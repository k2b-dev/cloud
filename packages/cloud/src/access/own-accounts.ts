import { createSignal, onCleanup } from "solid-js";
import type { ServiceAccountStatus } from "../contracts/shared";

/** A service account of the signed-in person that reaches only what this person shares with it. */
export type OwnAccount = { id: string; name: string };
/** `active`: the account works, so it can get access. */
export type FoundOwnAccount = OwnAccount & { active: boolean };
export type OwnAccounts = { accounts: FoundOwnAccount[]; total: number };

/** The most IDs the directory takes at once. */
const MAX_IDS = 100;

const ask = async (params: Record<string, string>, signal: AbortSignal): Promise<OwnAccounts> => {
  const query = new URLSearchParams({ kinds: "service_account", service_account_owner: "me", ...params });
  const response = await fetch(`/api/accounts/entities?${query}`, { signal, credentials: "same-origin" });
  if (!response.ok) throw new Error(response.statusText);
  const body: {
    items: { kind: string; serviceAccount?: OwnAccount & { status: ServiceAccountStatus } }[];
    pagination?: { total: number };
  } = await response.json();
  const accounts = body.items.flatMap(({ serviceAccount }) =>
    serviceAccount ? [{ id: serviceAccount.id, name: serviceAccount.name, active: serviceAccount.status === "active" }] : [],
  );
  return { accounts, total: body.pagination?.total ?? accounts.length };
};

/** The person's own active service accounts, all of them or those a search finds. Nobody else gets them. */
export const findOwnAccounts = (
  options: { search?: string; limit: number; without?: readonly string[] },
  signal: AbortSignal,
): Promise<OwnAccounts> =>
  ask(
    {
      service_account_status: "active",
      per_page: String(options.limit),
      ...(options.search ? { search: options.search } : {}),
      ...(options.without?.length ? { exclude_service_account_ids: options.without.slice(0, MAX_IDS).join(",") } : {}),
    },
    signal,
  );

/** Which of these service accounts belong to the signed-in person, disabled ones included. */
export const ownAccountsAmong = async (ids: readonly string[], signal: AbortSignal): Promise<FoundOwnAccount[]> => {
  const own: FoundOwnAccount[] = [];
  for (let start = 0; start < ids.length; start += MAX_IDS) {
    const page = ids.slice(start, start + MAX_IDS);
    const { accounts } = await ask({ service_account_ids: page.join(","), per_page: String(page.length) }, signal);
    own.push(...accounts);
  }
  return own;
};

/** The own accounts a person can choose from, read again each time the choice opens. The last answer stays meanwhile. */
export const createOwnAccountChoice = (options: { limit: number; without: () => readonly string[] }) => {
  const [found, setFound] = createSignal<OwnAccounts>();
  const [failed, setFailed] = createSignal(false);
  let reading: AbortController | undefined;
  onCleanup(() => reading?.abort());
  const read = async () => {
    reading?.abort();
    const controller = new AbortController();
    reading = controller;
    setFailed(false);
    try {
      const answer = await findOwnAccounts({ limit: options.limit, without: options.without() }, controller.signal);
      if (!controller.signal.aborted) setFound(answer);
    } catch {
      if (controller.signal.aborted) return;
      setFound(undefined);
      setFailed(true);
    }
  };
  return { found, failed, read };
};
