import type { LookupItem, LookupLoadResult } from "@k2b/ui/v2/list-query";
import { z } from "zod";

const EntitiesSchema = z.object({
  items: z.array(
    z.object({
      kind: z.string(),
      user: z.object({ id: z.string(), uid: z.string(), displayName: z.string(), mail: z.string().nullable().optional() }).optional(),
      group: z.object({ id: z.string(), name: z.string(), provider: z.string().optional() }).optional(),
    }),
  ),
});
const AccountsSchema = z.object({ items: z.array(z.object({ id: z.string(), name: z.string() })) });

const read = async (path: string, params: Record<string, string>, signal: AbortSignal): Promise<unknown> => {
  const response = await fetch(`${path}?${new URLSearchParams(params)}`, { signal });
  if (!response.ok) throw new Error(`${path} ${response.status}`);
  return response.json();
};

/** Searches or names people and groups through the directory API the v1 identity search used (`/api/accounts/entities`). */
const entities = async (params: Record<string, string>, signal: AbortSignal): Promise<LookupItem[]> =>
  EntitiesSchema.parse(await read("/api/accounts/entities", params, signal)).items.flatMap((item) =>
    item.user
      ? [{ value: item.user.id, label: item.user.displayName || item.user.uid, meta: item.user.mail || item.user.uid }]
      : item.group
        ? [{ value: item.group.id, label: item.group.name, meta: item.group.provider === "ipa" ? "FreeIPA" : undefined }]
        : [],
  );

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Names chosen IDs; a chosen value that is no ID (an old link's user name) names itself. */
const named = async (values: readonly string[], find: (ids: string) => Promise<LookupItem[]>): Promise<readonly LookupItem[]> => {
  const ids = values.filter((value) => UUID.test(value)).join(",");
  const items = ids ? await find(ids) : [];
  return values.map((value) => items.find((item) => item.value === value) ?? { value, label: value });
};

export type EntityKind = "user" | "group";
const idParams: Record<EntityKind, string> = { user: "user_ids", group: "group_ids" };

/** A lookup over people and groups: `load` searches them (from two characters, as the v1 search), `resolve` names them. */
export const entityLookup = (kinds: readonly EntityKind[]) => ({
  load: async (text: string, context: { signal: AbortSignal; limit: number }): Promise<LookupLoadResult> => ({
    items: await entities({ search: text.trim(), kinds: kinds.join(","), per_page: String(context.limit) }, context.signal),
  }),
  resolve: (values: readonly string[], context: { signal: AbortSignal }): Promise<readonly LookupItem[]> =>
    named(values, (ids) =>
      entities(
        {
          kinds: kinds.join(","),
          per_page: String(values.length * kinds.length),
          ...Object.fromEntries(kinds.map((kind) => [idParams[kind], ids])),
        },
        context.signal,
      ),
    ),
});

/**
 * The lookup over the service accounts of the log. It does not use the directory, where people search for somebody to share
 * with: that one shows a shared agent only to whoever manages it, and the log shows its name to every administrator.
 */
export const serviceAccountLookup = () => {
  const accounts = async (params: Record<string, string>, signal: AbortSignal): Promise<LookupItem[]> =>
    AccountsSchema.parse(await read("/api/accounts/audit/service-accounts", params, signal)).items.map(({ id, name }) => ({
      value: id,
      label: name,
    }));
  return {
    load: async (text: string, context: { signal: AbortSignal; limit: number }): Promise<LookupLoadResult> => ({
      items: await accounts({ search: text.trim(), per_page: String(context.limit) }, context.signal),
    }),
    resolve: (values: readonly string[], context: { signal: AbortSignal }): Promise<readonly LookupItem[]> =>
      named(values, (ids) => accounts({ ids, per_page: String(values.length) }, context.signal)),
  };
};

/**
 * One lookup over users and groups, such as the audience of a notification: a value is `user:<id>` or `group:<id>`,
 * so one list can hold both kinds and the chosen ones split back into user and group IDs.
 */
export const audienceLookup = () => {
  const users = entityLookup(["user"]);
  const groups = entityLookup(["group"]);
  // people and groups stand in one list: the face tells them apart
  const tag = (kind: "user" | "group", items: readonly LookupItem[]) =>
    items.map((item) => ({
      ...item,
      value: `${kind}:${item.value}`,
      face: kind === "user" ? { avatar: { name: item.label } } : { mark: { icon: "users" } },
    }));
  const ids = (kind: "user" | "group", values: readonly string[]) =>
    values.filter((value) => value.startsWith(`${kind}:`)).map((value) => value.slice(kind.length + 1));
  return {
    load: async (text: string, context: { signal: AbortSignal; limit: number }): Promise<LookupLoadResult> => {
      const [people, teams] = await Promise.all([users.load(text, context), groups.load(text, context)]);
      // half the room for each kind; what one leaves free the other takes, so the list says when there are more
      const half = Math.ceil(context.limit / 2);
      const persons = people.items.slice(0, Math.max(half, context.limit - teams.items.length));
      return { items: [...tag("user", persons), ...tag("group", teams.items.slice(0, context.limit - persons.length))] };
    },
    resolve: async (values: readonly string[], context: { signal: AbortSignal }): Promise<readonly LookupItem[]> => {
      const [people, teams] = await Promise.all([
        users.resolve(ids("user", values), context),
        groups.resolve(ids("group", values), context),
      ]);
      return [...tag("user", people), ...tag("group", teams)];
    },
    ids,
  };
};
