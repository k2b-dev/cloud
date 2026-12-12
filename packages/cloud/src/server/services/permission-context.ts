import { isPromise, isProxy } from "node:util/types";
import { err, fail, ok, type Result, type ServiceError } from "@k2b/stdlib";
import type { SQLQuery } from "bun";
import { CapabilityAppIdSchema } from "../../contracts/capability-calls";
import { sql } from "../../runtime/clients";
import type { RequestAuthority } from "../middleware/auth";
import { type AccessDb, getEffectivePermissions, hasPermission, type PermissionLevel } from "./access";

type Minimum = Exclude<PermissionLevel, "none">;
type Fact = string | number | boolean | bigint | null | (object & { then?: never });
type DeepReadonly<T> = { readonly [K in keyof T]: DeepReadonly<T[K]> };
declare const proof: unique symbol;
const issued = new WeakMap<object, { rule: RuleIdentity; id: string; minimum: Minimum }>();
const definition: unique symbol = Symbol("PermissionRule");
const ruleName: unique symbol = Symbol("PermissionRuleName");
const entryType: unique symbol = Symbol("PermissionEntry");

/** A loader belongs to the application. Its object identity, not its name, owns the fact cache. */
export type FactLoader<Id extends string, F extends Fact, E = void> = Readonly<{
  [entryType]?: (entry: E) => E;
  name: string;
  canonicalize: (id: string) => Id | null;
  load: (scope: RequestAuthority, ids: readonly Id[], db: AccessDb, entry: E, signal?: AbortSignal) => Promise<ReadonlyMap<Id, F>>;
}>;

export function defineFactLoader<Id extends string, F extends Fact, E = void>(
  input: {
    name: string;
    load: FactLoader<Id, F, E>["load"];
  } & (string extends Id ? { canonicalize?: (id: string) => Id | null } : { canonicalize: (id: string) => Id | null }),
): FactLoader<Id, F, E> {
  // Only unrestricted string IDs can omit canonicalize.
  return Object.freeze({ ...input, canonicalize: input.canonicalize ?? ((id: string) => (id.length ? (id as Id) : null)) });
}

/** Keep a distinct literal name for each operation rule. Names are diagnostic; caches use objects. */
export type PermissionRule<Name extends string = string, Id extends string = string, E = void> = Readonly<{
  name: Name;
  [definition]: {
    canonicalize: (id: string) => Id | null;
    resolve: (context: ContextState<E>, ids: readonly string[]) => Promise<ReadonlyMap<string, PermissionLevel>>;
    entry?: (entry: E) => E;
  };
}>;
type RuleIdentity = { readonly name: string; readonly [definition]: { readonly canonicalize: (id: string) => string | null } };
type RuleId<R extends RuleIdentity> = NonNullable<ReturnType<R[typeof definition]["canonicalize"]>>;

/** Only a successful require creates this immutable, resource- and operation-specific proof. */
export type Authorized<R extends RuleIdentity, L extends Minimum> = [L] extends ["admin"]
  ? Covered<R, Minimum>
  : [L] extends ["write" | "admin"]
    ? Covered<R, "read" | "write">
    : Covered<R, "read">;

type Covered<R extends RuleIdentity, Levels extends Minimum> = {
  // Keep the literal identity invariant even when the caller stores a widened rule.
  readonly [ruleName]?: (name: R["name"]) => R["name"];
  readonly [proof]: Readonly<{ rule: R; id: RuleId<R>; levels: Readonly<Record<Levels, true>> }>;
};

/** Only the original proof is valid, for the exact rule and at most the minimum it established. */
export function authorizedId<R extends RuleIdentity, L extends Minimum>(
  value: Authorized<R, NoInfer<L>>,
  expectedRule: NoInfer<R>,
  minimum: L,
): RuleId<R> {
  const grant = issued.get(value);
  if (!grant) throw new TypeError("Expected an original authorization proof");
  if (grant.rule !== expectedRule) throw new TypeError("Authorization proof belongs to another rule");
  if (!["read", "write", "admin"].includes(minimum) || !hasPermission(grant.minimum, minimum))
    throw new TypeError("Insufficient authorization proof");
  // The issuer registered the canonical ID of this exact rule.
  return grant.id as RuleId<R>;
}

export function defineRule<const Name extends string, Id extends string, F extends Fact, E = void>(input: {
  name: string extends Name ? never : Name;
  loader: FactLoader<Id, F, E>;
  decide: (facts: DeepReadonly<F>, scope: RequestAuthority) => PermissionLevel;
}): PermissionRule<Name, Id, E> {
  const { loader, decide } = input;
  return Object.freeze({
    name: input.name,
    [definition]: Object.freeze({
      canonicalize: loader.canonicalize,
      resolve: async (context: ContextState<E>, ids: readonly string[]) => {
        // The private resolver receives only IDs returned by this loader's canonicalizer.
        const canonical = ids as readonly Id[];
        const facts = await context.facts(loader, canonical);
        return new Map(
          canonical.map((id) => {
            const value = facts.get(id);
            return [id, value === undefined ? "none" : decide(value, context.authority)];
          }),
        );
      },
    }),
  });
}

/** Grants for UUID resources, composed into at most one canonical grant statement per uncached batch. */
export function grantRule<const Name extends string>(input: {
  name: string extends Name ? never : Name;
  accessIds: (id: string) => readonly string[] | SQLQuery;
  canonicalize?: (id: string) => string | null;
  binding?: (scope: RequestAuthority, id: string) => boolean;
  pre?: (scope: RequestAuthority, id: string) => { deny: true } | { floor: PermissionLevel } | undefined;
}): PermissionRule<Name> {
  const loader = defineFactLoader({
    name: input.name,
    canonicalize:
      input.canonicalize ??
      ((id) => (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id) ? id.toLowerCase() : null)),
    load: async (scope, ids, db) => {
      const bound = scope.actor.kind === "service_account" && scope.actor.serviceAccount.kind === "resource_bound";
      const entries = ids.filter((id) => !bound || input.binding?.(scope, id) === true).map((id) => ({ id, pre: input.pre?.(scope, id) }));
      const open = entries.filter((entry) => !entry.pre || !("deny" in entry.pre));
      const levels = await getEffectivePermissions(
        {
          resources: open.map(({ id, pre }) => ({
            subject: scope.accessSubject,
            accessIds: input.accessIds(id),
            ...(pre && "floor" in pre ? { atLeast: pre.floor } : {}),
          })),
        },
        db,
      );
      const result = new Map<string, PermissionLevel>(ids.map((id) => [id, "none"]));
      open.forEach(({ id }, index) => result.set(id, levels[index] ?? "none"));
      return result;
    },
  });
  return defineRule({ name: input.name, loader, decide: (level) => level });
}

/** Closed operation family: the first access loads every member, including concurrent accesses. */
export function defineFamily<const Name extends string, const Members extends readonly [string, ...string[]]>(input: {
  name: string extends Name ? never : Name;
  members: Members;
  load: (scope: RequestAuthority, db: AccessDb) => Promise<Readonly<Record<Members[number], PermissionLevel>>>;
}): PermissionRule<Name, Members[number]> {
  const members = [...new Set<Members[number]>(input.members)];
  const loader = defineFactLoader<Members[number], PermissionLevel>({
    name: input.name,
    canonicalize: (id) => members.find((member) => member === id) ?? null,
    load: async (scope, _ids, db) => {
      const values = await input.load(scope, db);
      if (members.some((id) => !Object.hasOwn(values, id))) throw new TypeError(`Incomplete permission family: ${input.name}`);
      return new Map(members.map((id) => [id, values[id]]));
    },
  });
  return Object.freeze({
    name: input.name,
    [definition]: Object.freeze({
      canonicalize: loader.canonicalize,
      resolve: async (context: ContextState<void>) => context.facts(loader, members),
    }),
  });
}

type CompatibleRule<E> = PermissionRule<string, string, E> | PermissionRule;
type CompatibleLoader<Id extends string, F extends Fact, E> = FactLoader<Id, F, E> | FactLoader<Id, F>;
type ContextState<E> = {
  authority: RequestAuthority;
  facts: <Id extends string, F extends Fact>(loader: CompatibleLoader<Id, F, E>, ids: readonly Id[]) => Promise<ReadonlyMap<Id, F>>;
};

export type PermissionContext<E = void> = Readonly<{
  require: <R extends CompatibleRule<E>, L extends Minimum>(
    rule: R,
    id: RuleId<R>,
    minimum: L,
    denied?: ServiceError,
  ) => Promise<Result<Authorized<R, L>>>;
  requireMany: <R extends CompatibleRule<E>, const Ids extends readonly RuleId<R>[], L extends Minimum>(
    rule: R,
    ids: Ids,
    minimum: L,
    denied?: ServiceError,
  ) => Promise<Result<{ readonly [K in keyof Ids]: Authorized<R, L> }>>;
  /** Facts are app-owned decision inputs, never an authorization proof. */
  facts: <Id extends string, F extends Fact>(loader: CompatibleLoader<Id, F, E>, id: Id) => Promise<DeepReadonly<F> | undefined>;
  factsMany: <Id extends string, F extends Fact>(
    loader: CompatibleLoader<Id, F, E>,
    ids: readonly Id[],
  ) => Promise<ReadonlyMap<Id, DeepReadonly<F>>>;
  /** Presentation only. Domain operations require an Authorized proof. */
  level: <R extends CompatibleRule<E>>(rule: R, id: RuleId<R>) => Promise<PermissionLevel>;
}>;

/** The context applies the credential's permission ceiling. */
function contextCeiling(authority: RequestAuthority, app?: string): PermissionLevel {
  if (app !== undefined) CapabilityAppIdSchema.parse(app);
  const actor = authority.actor;
  if (actor.kind !== "service_account" || actor.serviceAccount.kind === "user_delegated") return "admin";
  const scopes = actor.scopes;
  if (app && scopes.includes(`${app}:*`)) return "admin";
  return (
    (["admin", "write", "read"] as const).find((level) => scopes.includes(level) || (app && scopes.includes(`${app}:${level}`))) ?? "none"
  );
}

function freezeSnapshot<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) freezeSnapshot(child);
  }
  return value;
}

function freezeFacts(values: Iterable<unknown>): void {
  const objects = new Set<object>();
  let invalid = false;
  function visit(value: unknown) {
    // Observe the entire batch before rejecting a malformed sibling.
    if (isProxy(value) || typeof value === "function" || typeof value === "symbol") {
      invalid = true;
      return;
    }
    if (isPromise(value)) {
      try {
        void Promise.prototype.then.call(value, undefined, () => {});
      } catch {
        // A throwing species must not prevent observation of the remaining promises.
        invalid = true;
      }
    }
    if (value !== null && typeof value === "object") objects.add(value);
  }
  for (const value of values) visit(value);
  for (const item of objects) {
    if (isPromise(item)) throw new TypeError("Permission facts must not be thenables");
    const prototype = Object.getPrototypeOf(item);
    const array = Array.isArray(item);
    if (array ? prototype !== Array.prototype : prototype !== null && prototype !== Object.prototype)
      throw new TypeError("Expected plain permission facts");
    for (const key of Reflect.ownKeys(item)) {
      if (array && key === "length") continue;
      const field = Object.getOwnPropertyDescriptor(item, key)!;
      if (typeof key !== "string" || !field.enumerable || !("value" in field)) throw new TypeError("Expected plain permission facts");
      visit(field.value);
    }
  }
  if (invalid) throw new TypeError("Expected plain permission facts");
  for (const item of objects) Object.freeze(item);
}

type ContextOptions = { db?: AccessDb; signal?: AbortSignal; app?: string };

/** One authority snapshot and executor for one request, attempt or bounded batch. */
export function createPermissionContext<E>(authority: RequestAuthority, options: ContextOptions & { entry: E }): PermissionContext<E>;
export function createPermissionContext(authority: RequestAuthority, options?: ContextOptions): PermissionContext;
export function createPermissionContext<E = void>(
  authority: RequestAuthority,
  options: ContextOptions | (ContextOptions & { entry: E }) = {},
): PermissionContext<E> | PermissionContext<void> {
  const { db = sql, signal, app } = options;
  return "entry" in options
    ? createContext(authority, db, signal, options.entry, app)
    : createContext<void>(authority, db, signal, undefined, app);
}

function createContext<E>(
  authority: RequestAuthority,
  db: AccessDb,
  signal: AbortSignal | undefined,
  entry: E,
  app?: string,
): PermissionContext<E> {
  if (!authority || !["user", "service_account"].includes(authority.accessSubject?.type)) throw new TypeError("Expected request authority");
  const scope = freezeSnapshot(structuredClone(authority));
  const ceiling = contextCeiling(scope, app);
  const facts = new Map<object, Map<string, Promise<unknown>>>();
  const levels = new Map<object, Map<string, Promise<PermissionLevel | undefined>>>();

  const checkAbort = () => signal?.throwIfAborted();
  const wait = async <T>(pending: Promise<T>): Promise<T> => {
    checkAbort();
    if (!signal) return pending;
    const stopped = Promise.withResolvers<never>();
    const stop = () => stopped.reject(signal.reason);
    signal.addEventListener("abort", stop, { once: true });
    try {
      const value = await Promise.race([pending, stopped.promise]);
      checkAbort();
      return value;
    } finally {
      signal.removeEventListener("abort", stop);
    }
  };

  const cached = async <Id extends string, T>(
    cache: Map<Id, Promise<T | undefined>>,
    ids: readonly Id[],
    load: (missing: readonly Id[]) => Promise<ReadonlyMap<Id, T>>,
  ): Promise<ReadonlyMap<Id, T | undefined>> => {
    checkAbort();
    const missing = [...new Set(ids)].filter((id) => !cache.has(id));
    let requested: Promise<T | undefined>[];
    if (missing.length) {
      const pending = new Map(missing.map((id) => [id, Promise.withResolvers<T | undefined>()]));
      // Install every pending entry before invoking any application loader or decision.
      for (const [id, entry] of pending) cache.set(id, entry.promise);
      requested = ids.map((id) => cache.get(id)!);
      void (async () => {
        try {
          const result = await load(missing);
          for (const [id, entry] of pending) entry.resolve(result.get(id));
        } catch (error) {
          for (const [id, entry] of pending) {
            if (cache.get(id) === entry.promise) cache.delete(id);
            entry.reject(error);
          }
        }
      })();
    } else requested = ids.map((id) => cache.get(id)!);
    return new Map(await Promise.all(ids.map(async (id, index) => [id, await requested[index]!] as const)));
  };

  const state: ContextState<E> = {
    authority: scope,
    facts: async <Id extends string, F extends Fact>(loader: CompatibleLoader<Id, F, E>, ids: readonly Id[]) => {
      let cache = facts.get(loader);
      if (!cache) {
        cache = new Map();
        facts.set(loader, cache);
      }
      // Each cache is created and consumed only through its loader's object identity.
      const typed = cache as Map<Id, Promise<F | undefined>>;
      const loaded = await cached(typed, ids, async (missing) => {
        // A void-entry loader ignores metadata. All other loaders require this context's exact entry type.
        const batch = new Map(await (loader as FactLoader<Id, F, E>).load(scope, missing, db, entry, signal));
        freezeFacts(batch.values());
        return batch;
      });
      const result = new Map<Id, F>();
      for (const id of ids) {
        const value = loaded.get(id);
        if (value !== undefined) result.set(id, value);
      }
      return result;
    },
  };
  const resolve = async (rule: CompatibleRule<E>, ids: readonly string[]) => {
    checkAbort();
    let cache = levels.get(rule);
    if (!cache) {
      cache = new Map();
      levels.set(rule, cache);
    }
    const canonical = Array.from({ length: ids.length }, (_, i) => rule[definition].canonicalize(ids[i]!));
    const valid = canonical.filter((id): id is string => id !== null);
    const found = await wait(
      cached(cache, valid, async (missing) => {
        const result = await rule[definition].resolve(state, missing);
        return new Map(
          missing.map((id) => {
            const level = result.get(id) ?? "none";
            return [id, hasPermission(level, ceiling) ? ceiling : level];
          }),
        );
      }),
    );
    checkAbort();
    return canonical.map((id) => ({ id, level: id === null ? ("none" as const) : (found.get(id) ?? "none") }));
  };
  const requireMany = async <R extends CompatibleRule<E>, const Ids extends readonly RuleId<R>[], L extends Minimum>(
    rule: R,
    ids: Ids,
    minimum: L,
    denied: ServiceError = err.forbidden(),
  ): Promise<Result<{ readonly [K in keyof Ids]: Authorized<R, L> }>> => {
    const found = await resolve(rule, ids);
    checkAbort();
    if (!["read", "write", "admin"].includes(minimum) || found.some(({ id, level }) => id === null || !hasPermission(level, minimum)))
      return fail(denied);
    const values = found.map(({ id }) => {
      const value = Object.freeze({});
      issued.set(value, { rule, id: id!, minimum });
      return value;
    });
    checkAbort();
    // map preserves tuple positions and the check above guarantees every canonical ID and covered level.
    return ok(values) as Result<{ readonly [K in keyof Ids]: Authorized<R, L> }>;
  };
  return Object.freeze({
    requireMany,
    factsMany: async <Id extends string, F extends Fact>(loader: CompatibleLoader<Id, F, E>, ids: readonly Id[]) => {
      checkAbort();
      const canonical = [
        ...new Set(Array.from({ length: ids.length }, (_, i) => loader.canonicalize(ids[i]!)).filter((id): id is Id => id !== null)),
      ];
      const result = await wait(state.facts(loader, canonical));
      checkAbort();
      return result;
    },
    facts: async (loader, id) => {
      checkAbort();
      const canonical = loader.canonicalize(id);
      const value = canonical === null ? undefined : (await wait(state.facts(loader, [canonical]))).get(canonical);
      checkAbort();
      return value;
    },
    require: async (rule, id, minimum, denied) => {
      const result = await requireMany(rule, [id], minimum, denied);
      checkAbort();
      return result.ok ? ok(result.data[0]!) : result;
    },
    level: async (rule, id) => {
      const result = await resolve(rule, [id]);
      checkAbort();
      return result[0]!.level;
    },
  });
}
