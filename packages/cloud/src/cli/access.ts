import { accessMessages } from "../access/messages";
import { principalLabel } from "../access/principal-label";
import type { AccessEntry, EntityListItem, PermissionLevel, Principal } from "../contracts";
import type { CloudResourceRef } from "../contracts/capabilities";
import { arg, command, confirmFlag, flag, paginationFlags } from "./commands";
import type { CloudCliContext, CloudCliTableColumn } from "./index";
import { type CloudCliText, cliText } from "./locale";

type GrantablePermission = Exclude<PermissionLevel, "none">;
type AccessPermission = GrantablePermission;

type PaginationResponse = {
  has_next?: boolean;
  hasNext?: boolean;
};

type EntitiesResponse = {
  items: EntityListItem[];
  pagination?: PaginationResponse;
};

export type AccessResource = {
  id: string;
  label: string;
  /** Exact resource reference for principal search; the server verifies Manage at this target. */
  target?: CloudResourceRef;
};

export type AccessCommandResourceResolver<TResource extends AccessResource> = (ctx: CloudCliContext, args: string[]) => Promise<TResource>;

export type AccessCommandAdapter<TResource extends AccessResource> = {
  resourceLabel: string;
  resourceArgLabel?: string;
  resourceArgDescription?: string;
  resolveResource: AccessCommandResourceResolver<TResource>;
  list: (ctx: CloudCliContext, resource: TResource) => Promise<AccessEntry[]>;
  /** `scope` is one of `scopes`, or undefined when the command line names none. */
  grant: (
    ctx: CloudCliContext,
    resource: TResource,
    principal: Principal,
    permission: AccessPermission,
    scope?: string,
  ) => Promise<AccessEntry>;
  /** `scope` is one of `scopes`, or undefined to keep the grant's scope. */
  update: (ctx: CloudCliContext, resource: TResource, accessId: string, permission: AccessPermission, scope?: string) => Promise<void>;
  revoke: (ctx: CloudCliContext, resource: TResource, accessId: string) => Promise<void>;
  allowedPermissions?: readonly AccessPermission[];
  /**
   * Parts of the resource a grant can cover, as the resource's access API names them in `scope`:
   * the whole resource first (shown for entries without a scope), then narrower parts. Adds
   * `--scope` to `grant` and `set` and a SCOPE column to `list`.
   */
  scopes?: readonly [string, ...string[]];
  allowPublic?: boolean;
  allowAuthenticated?: boolean;
  /** Defaults to true; false preserves an explicitly restricted resource contract. */
  allowServiceAccounts?: boolean;
  examples?: {
    list?: readonly string[];
    grant?: readonly string[];
    set?: readonly string[];
    revoke?: readonly string[];
    searchPrincipals?: readonly string[];
  };
};

type PrincipalFlags = {
  user?: string;
  group?: string;
  serviceAccount?: string;
  authenticated?: boolean;
  public?: boolean;
};

const DEFAULT_ALLOWED_PERMISSIONS = ["read", "write", "admin"] as const satisfies readonly GrantablePermission[];
const PRINCIPAL_KINDS = ["user", "group", "service_account"] as const;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
type PrincipalKind = (typeof PRINCIPAL_KINDS)[number];

const isUuid = (value: string): boolean => UUID_RE.test(value);

const queryString = (values: Record<string, string | number | boolean | undefined>): string => {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined) params.set(key, String(value));
  }
  const rendered = params.toString();
  return rendered ? `?${rendered}` : "";
};

const normalizeAllowedPermissions = (allowed: readonly AccessPermission[] | undefined): readonly AccessPermission[] =>
  allowed && allowed.length > 0 ? allowed : DEFAULT_ALLOWED_PERMISSIONS;

const permissionRank = (permission: PermissionLevel): number => {
  switch (permission) {
    case "none":
      return 0;
    case "read":
      return 1;
    case "write":
      return 2;
    case "admin":
      return 3;
  }
};

const assertAllowedPermission = (permission: AccessPermission, allowed: readonly AccessPermission[]) => {
  if (!allowed.includes(permission)) throw new Error(`Permission must be one of: ${allowed.join(", ")}.`);
};

const principalFlagCount = (flags: PrincipalFlags): number =>
  [flags.user, flags.group, flags.serviceAccount, flags.authenticated, flags.public].filter(Boolean).length;

const principalKey = (principal: Principal): string => {
  switch (principal.type) {
    case "user":
      return `user:${principal.userId}`;
    case "group":
      return `group:${principal.groupId}`;
    case "service_account":
      return `service_account:${principal.serviceAccountId}`;
    case "authenticated":
      return "authenticated";
    case "public":
      return "public";
  }
};

const restMessages = (locale?: string) => accessMessages.resolve(locale ? [locale] : []).t;

const entryDisplayName = (entry: AccessEntry, locale?: string): string => principalLabel(entry, locale);

const formatEntityCandidate = (item: EntityListItem): string => {
  if (item.kind === "user") return `${item.user.displayName} (${item.user.uid}${item.user.mail ? `, ${item.user.mail}` : ""})`;
  if (item.kind === "group") return `${item.group.label ?? item.group.name} (${item.group.id})`;
  return `${item.serviceAccount.name} (${item.serviceAccount.id})`;
};

const exactEntityMatches = (items: EntityListItem[], kind: (typeof PRINCIPAL_KINDS)[number], ref: string): EntityListItem[] =>
  items.filter((item) => {
    if (item.kind !== kind) return false;
    if (kind === "user" && item.kind === "user") {
      return item.user.id === ref || item.user.uid === ref || item.user.mail === ref || item.user.displayName === ref;
    }
    if (kind === "group" && item.kind === "group") return item.group.id === ref || item.group.name === ref || item.group.label === ref;
    if (kind === "service_account" && item.kind === "service_account") {
      return item.serviceAccount.id === ref || item.serviceAccount.handle === ref || item.serviceAccount.name === ref;
    }
    return false;
  });

/** The access API answered no, for a reason that says what to do. Nothing was changed. */
class AccessRefusedError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const REFUSALS: Record<string, CloudCliText> = {
  // One sentence for every reason, because the server does not say whether the account of another person exists.
  ACCOUNT_NOT_AVAILABLE: {
    en: "This service account cannot be added here. Check its name or ID, and whether it is disabled. Only the person who owns an account can add it, and not every app supports accounts of people yet. `cld account service-accounts list` shows yours.",
    de: "Dieses Dienstkonto lässt sich hier nicht hinzufügen. Prüfe Name oder ID und ob es deaktiviert ist. Das Konto einer Person kann nur diese Person hinzufügen, und noch nicht jede App unterstützt Konten von Personen. `cld account service-accounts list` zeigt deine.",
  },
  ACCOUNT_USES_RIGHTS_OF_ITS_PERSON: {
    en: "This service account already reaches everything that you reach, so it gets no access of its own. To let a program do less, add an account that has only the access you give it.",
    de: "Dieses Dienstkonto erreicht schon alles, was du erreichst, und bekommt deshalb keinen eigenen Zugriff. Soll ein Programm weniger dürfen, füge ein Konto hinzu, das nur den Zugriff hat, den du ihm gibst.",
  },
  ACCOUNT_OWNER_DOES_NOT_MANAGE: {
    en: "You can add your service account only where access was shared with you so that you can manage it. Ask someone who manages access here to give you that first. Administering Cloud does not count.",
    de: "Dein Dienstkonto kannst du nur dort hinzufügen, wo du den Zugriff durch eine Freigabe verwaltest. Bitte jemanden, der den Zugriff hier verwaltet, dir das zuerst zu erlauben. Cloud zu verwalten zählt nicht.",
  },
  ACCOUNT_MANAGES_ONLY_ITS_OBJECT: {
    en: "This service account belongs to another object, so it cannot manage access here. Choose a lower permission.",
    de: "Dieses Dienstkonto gehört zu einem anderen Objekt und kann den Zugriff hier nicht verwalten. Wähle eine niedrigere Berechtigung.",
  },
  ACCOUNT_ONLY_SIGNS_APP_IN: {
    en: "An app only signs in with this service account, so nothing can be shared with it. Remove an entry that exists with `access revoke`.",
    de: "Mit diesem Dienstkonto meldet sich nur eine App an, deshalb lässt sich nichts mit ihm teilen. Einen vorhandenen Eintrag entfernst du mit `access revoke`.",
  },
};
const CANNOT_MANAGE: CloudCliText = {
  en: "This service account cannot manage access. Choose a lower permission.",
  de: "Dieses Dienstkonto kann den Zugriff nicht verwalten. Wähle eine niedrigere Berechtigung.",
};

/** With these answers the entry of the account stays paused. */
const STAYS_PAUSED = new Set(["ACCOUNT_NOT_AVAILABLE", "ACCOUNT_OWNER_DOES_NOT_MANAGE"]);

const refusalCode = (body: string): string | null => {
  try {
    const value: unknown = JSON.parse(body);
    return value && typeof value === "object" && "code" in value && typeof value.code === "string" ? value.code : null;
  } catch {
    return null;
  }
};

/** The context for one change. A refusal that concerns a service account reads as a sentence in the language of the caller. */
const changeContext = (ctx: CloudCliContext, change: { principal?: Principal; permission: AccessPermission }): CloudCliContext => ({
  ...ctx,
  readJson: async <T>(response: Parameters<CloudCliContext["readJson"]>[0]): Promise<T> => {
    if (response.ok) return ctx.readJson<T>(response);
    const body = await response.text();
    const code = refusalCode(body);
    const cannotManage = code === "BAD_INPUT" && change.permission === "admin" && change.principal?.type === "service_account";
    const words = cannotManage ? CANNOT_MANAGE : code ? REFUSALS[code] : undefined;
    if (code && words) throw new AccessRefusedError(code, cliText(ctx, words));
    const { ok, status, statusText } = response;
    return ctx.readJson<T>({ ok, status, statusText, text: async () => body, json: async () => JSON.parse(body) });
  },
});

export const listAccessPrincipalEntities = async (
  ctx: CloudCliContext,
  options: {
    search?: string;
    kinds?: readonly (typeof PRINCIPAL_KINDS)[number][];
    page?: number;
    perPage?: number;
    target?: CloudResourceRef;
  },
): Promise<EntitiesResponse> =>
  ctx.readJson<EntitiesResponse>(
    await ctx.fetch(
      `/api/accounts/entities${queryString({
        page: options.page ?? 1,
        per_page: options.perPage ?? 20,
        search: options.search,
        target_type: options.target?.type,
        target_id: options.target?.id,
        kinds: (options.kinds ?? PRINCIPAL_KINDS).join(","),
      })}`,
    ),
  );

const resolveEntityPrincipal = async (
  ctx: CloudCliContext,
  kind: PrincipalKind,
  ref: string,
  target?: CloudResourceRef,
): Promise<Principal> => {
  if (isUuid(ref)) {
    // Reads the ID as the access API does, so that it is found in the list of entries in capital letters too.
    const { AuthenticatedPrincipalSchema } = await import("../contracts/shared");
    if (kind === "user") return AuthenticatedPrincipalSchema.parse({ type: "user", userId: ref });
    if (kind === "group") return AuthenticatedPrincipalSchema.parse({ type: "group", groupId: ref });
    return AuthenticatedPrincipalSchema.parse({ type: "service_account", serviceAccountId: ref });
  }

  const codeHandle = kind === "service_account" && (await import("../contracts/shared")).CODE_ACCOUNT_HANDLE_PATTERN.test(ref);
  const unavailable = async () => {
    const { accessDialogMessages } = await import("../access/access-dialog-messages");
    return new Error(accessDialogMessages.resolve(ctx.options?.locale ? [ctx.options.locale] : []).t.serviceAccountNotFound);
  };
  if (codeHandle && !target) throw await unavailable();
  const exact: EntityListItem[] = [];
  const seen: EntityListItem[] = [];
  let page = 1;

  for (;;) {
    const payload = await listAccessPrincipalEntities(ctx, {
      search: ref,
      target,
      kinds: [kind],
      page,
      perPage: 100,
    });
    const items = payload.items.filter((item) => item.kind === kind);
    seen.push(...items);
    exact.push(...exactEntityMatches(items, kind, ref));
    if (!(payload.pagination?.has_next ?? payload.pagination?.hasNext)) break;
    page += 1;
  }

  if (exact.length === 1) {
    const item = exact[0]!;
    if (item.kind === "user") return { type: "user", userId: item.user.id };
    if (item.kind === "group") return { type: "group", groupId: item.group.id };
    return { type: "service_account", serviceAccountId: item.serviceAccount.id };
  }

  if (codeHandle) throw await unavailable();

  const candidates = seen.slice(0, 5).map(formatEntityCandidate).join(", ");
  if (kind === "service_account") {
    const found = exact.map(formatEntityCandidate).join(", ");
    throw new Error(
      cliText(
        ctx,
        exact.length > 1
          ? {
              en: `Several service accounts are called "${ref}". Pass the ID of one of them: ${found}`,
              de: `Mehrere Dienstkonten heißen „${ref}“. Gib die ID von einem davon an: ${found}`,
            }
          : {
              en: `You find no service account called "${ref}". Pass its exact name or its ID; \`cld account service-accounts list\` shows your own. For an entry that exists, pass --access-id from \`access list\` to \`access set\` or \`access revoke\`.${candidates ? ` Similar names: ${candidates}` : ""}`,
              de: `Du findest kein Dienstkonto mit dem Namen „${ref}“. Gib den genauen Namen oder die ID an; \`cld account service-accounts list\` zeigt deine eigenen. Für einen vorhandenen Eintrag gib bei \`access set\` oder \`access revoke\` --access-id aus \`access list\` an.${candidates ? ` Ähnliche Namen: ${candidates}` : ""}`,
            },
      ),
    );
  }

  if (exact.length > 1)
    throw new Error(`${kind.replace("_", " ")} "${ref}" is ambiguous. Use one of: ${exact.map(formatEntityCandidate).join(", ")}`);

  throw new Error(
    candidates
      ? `${kind.replace("_", " ")} "${ref}" was not found by exact id/name. Similar matches: ${candidates}`
      : `${kind.replace("_", " ")} "${ref}" was not found.`,
  );
};

export const resolveAccessPrincipal = async (
  ctx: CloudCliContext,
  flags: PrincipalFlags,
  options: { allowPublic?: boolean; allowAuthenticated?: boolean; allowServiceAccounts?: boolean; target?: CloudResourceRef } = {},
): Promise<Principal> => {
  const count = principalFlagCount(flags);
  if (count !== 1) {
    const allowedFlags = [
      "--user",
      "--group",
      ...(options.allowAuthenticated === false ? [] : ["--authenticated"]),
      ...(options.allowPublic === true ? ["--public"] : []),
      ...(options.allowServiceAccounts !== false ? ["--service-account"] : []),
    ];
    throw new Error(`Pass exactly one principal flag: ${allowedFlags.join(", ")}.`);
  }
  if (flags.public && options.allowPublic !== true) throw new Error("This resource does not allow public access grants.");
  if (flags.authenticated && options.allowAuthenticated === false) {
    throw new Error("This resource does not allow authenticated-audience grants.");
  }
  if (flags.serviceAccount && options.allowServiceAccounts === false) {
    throw new Error("This resource does not allow service-account access grants.");
  }
  if (flags.authenticated) return { type: "authenticated" };
  if (flags.public) return { type: "public" };
  if (flags.user) return resolveEntityPrincipal(ctx, "user", flags.user);
  if (flags.group) return resolveEntityPrincipal(ctx, "group", flags.group);
  return resolveEntityPrincipal(ctx, "service_account", flags.serviceAccount!, options.target);
};

const entryTypeLabel = (entry: AccessEntry): string => {
  if (entry.principal.type !== "service_account") return entry.principal.type;
  // The word of the server, such as "Agent". For Code it is a whole sentence.
  if (entry.serviceAccountDescription && entry.serviceAccountOwner !== "code") return entry.serviceAccountDescription;
  if (entry.serviceAccountOwner === "object") return "resource-bound";
  // An account with all rights of its person, unlike one with rights of its own.
  if (entry.serviceAccountOwner === "person" && entry.serviceAccountAccess === "owner") return "user-bound";
  return "service account";
};

/** At rest until the person who owns the account manages access again. No entry of an app's own account wakes up. */
const waitsForOwner = (entry: AccessEntry): boolean => entry.atRest === true && entry.serviceAccountOwner !== "object";

const accessRows = (entries: AccessEntry[], options: { owners?: boolean; scopes?: readonly string[]; locale?: string } = {}) =>
  entries
    .toSorted((a, b) => {
      const rank = permissionRank(b.permission) - permissionRank(a.permission);
      if (rank !== 0) return rank;
      return entryDisplayName(a, options.locale).localeCompare(entryDisplayName(b, options.locale));
    })
    .map((entry) => ({
      accessId: entry.id,
      principal: entryDisplayName(entry, options.locale),
      type: entryTypeLabel(entry),
      ...(options.owners ? { owner: entry.serviceAccountOwnerName ?? "" } : {}),
      permission: entry.atRest ? `${entry.permission} (paused)` : entry.permission,
      ...(options.scopes ? { scope: entry.scope ?? options.scopes[0] } : {}),
      createdAt: entry.createdAt,
    }));

const printStructured = (ctx: CloudCliContext, value: unknown): boolean => {
  if (ctx.options.output === "json") ctx.json(value);
  else if (ctx.options.output === "jsonl") ctx.jsonLine(value);
  else return false;
  return true;
};

const leftOutText = (ctx: CloudCliContext, count: number): string =>
  cliText(
    ctx,
    count === 1
      ? {
          en: "1 entry of a service account that belongs to an object or an app is not shown. It can give access too. `--include-service-accounts` shows it.",
          de: "1 Eintrag eines Dienstkontos, das zu einem Objekt oder einer App gehört, ist nicht aufgeführt. Auch er kann Zugriff geben. `--include-service-accounts` zeigt ihn.",
        }
      : {
          en: `${count} entries of service accounts that belong to an object or an app are not shown. They can give access too. \`--include-service-accounts\` shows them.`,
          de: `${count} Einträge von Dienstkonten, die zu einem Objekt oder einer App gehören, sind nicht aufgeführt. Auch sie können Zugriff geben. \`--include-service-accounts\` zeigt sie.`,
        },
  );

export const printAccessEntries = (
  ctx: CloudCliContext,
  entries: AccessEntry[],
  options: { includeServiceAccounts?: boolean; jsonValue?: unknown; scopes?: readonly string[] } = {},
) => {
  if (printStructured(ctx, options.jsonValue ?? entries)) return;
  // Most resource-bound service accounts back resource API keys, which are managed with those keys. An entry does not say
  // whether its account belongs to this resource or to another one, so the list says how many it leaves out.
  const shown = entries.filter((entry) => options.includeServiceAccounts || entry.serviceAccountOwner !== "object");
  const owners = shown.some((entry) => entry.serviceAccountOwnerName);
  const rows = accessRows(shown, { owners, scopes: options.scopes, locale: ctx.options.locale });
  const leftOut = entries.length - shown.length;
  if (leftOut > 0 && rows.length === 0) {
    ctx.print(leftOutText(ctx, leftOut));
    return;
  }
  if (rows.length === 0) {
    ctx.print("No direct grants.");
    return;
  }
  ctx.table(rows, [
    { key: "principal", label: "PRINCIPAL" },
    { key: "type", label: "TYPE" },
    ...(owners ? [{ key: "owner" as const, label: "OWNER" }] : []),
    { key: "permission", label: "PERMISSION" },
    ...(options.scopes ? [{ key: "scope" as const, label: "SCOPE" }] : []),
    { key: "accessId", label: "ACCESS ID" },
  ]);
  if (shown.some((entry) => entry.atRest)) ctx.print(restMessages(ctx.options.locale).atRest);
  if (leftOut > 0) ctx.print(leftOutText(ctx, leftOut));
};

const printPrincipalEntities = (ctx: CloudCliContext, payload: EntitiesResponse) => {
  if (printStructured(ctx, payload)) return;
  const rows = payload.items.map((item) => {
    if (item.kind === "user") {
      return {
        kind: "user",
        id: item.user.id,
        name: item.user.displayName,
        handle: item.user.uid,
        detail: item.user.mail ?? "",
      };
    }
    if (item.kind === "group") {
      return {
        kind: "group",
        id: item.group.id,
        name: item.group.label ?? item.group.name,
        handle: item.group.provider,
        detail: item.group.description ?? "",
      };
    }
    return {
      kind: "service_account",
      id: item.serviceAccount.id,
      name: item.serviceAccount.name,
      handle: item.serviceAccount.handle ?? "",
      detail: item.serviceAccount.appId ?? "",
    };
  });
  ctx.table(rows, [
    { key: "kind", label: "KIND" },
    { key: "name", label: "NAME" },
    { key: "handle", label: "HANDLE" },
    { key: "id", label: "ID" },
  ] as CloudCliTableColumn<(typeof rows)[number]>[]);
};

const principalFlags = (options: {
  includePublicFlag: boolean;
  includeAuthenticatedFlag: boolean;
  includeServiceAccountFlag: boolean;
}) => ({
  user: flag.string({ description: "User id, uid, email, or exact display name" }),
  group: flag.string({ description: "Group id, exact identifier or display label" }),
  ...(options.includeServiceAccountFlag
    ? {
        serviceAccount: flag.string({
          name: "service-account",
          description: "Service account ID, exact name (your own accounts too), or Code handle in this target",
        }),
      }
    : {}),
  ...(options.includeAuthenticatedFlag ? { authenticated: flag.boolean({ description: "Signed-in users, including guests" }) } : {}),
  ...(options.includePublicFlag ? { public: flag.boolean({ description: "Anyone with the link, including anonymous users" }) } : {}),
});

const accessIdFlag = {
  accessId: flag.string({ name: "access-id", description: "Access entry id from `access list`" }),
};

export const createAccessCommands = <TResource extends AccessResource>(adapter: AccessCommandAdapter<TResource>) => {
  const allowed = normalizeAllowedPermissions(adapter.allowedPermissions);
  const searchableKinds = adapter.allowServiceAccounts !== false ? PRINCIPAL_KINDS : (["user", "group"] as const);
  const principalFlagOptions = {
    includePublicFlag: adapter.allowPublic === true,
    includeAuthenticatedFlag: adapter.allowAuthenticated !== false,
    includeServiceAccountFlag: adapter.allowServiceAccounts !== false,
  };
  const resolve = (ctx: CloudCliContext, args: string[]) => adapter.resolveResource(ctx, args);
  const scopeFlag: { scope?: ReturnType<typeof flag.string> } = adapter.scopes
    ? {
        scope: flag.string({
          description: `Part of the ${adapter.resourceLabel} the grant covers. Allowed: ${adapter.scopes.join(", ")}`,
        }),
      }
    : {};
  const scopeSuffix = (scope: string | undefined): string => (scope && scope !== adapter.scopes?.[0] ? ` (${scope})` : "");
  const scopeOf = (flags: { scope?: string }): string | undefined => {
    if (flags.scope === undefined) return undefined;
    if (!adapter.scopes?.includes(flags.scope)) throw new Error(`Scope must be one of: ${adapter.scopes?.join(", ") ?? "none"}.`);
    return flags.scope;
  };
  const resourceArgs = {
    args: arg.rest({
      valueLabel: adapter.resourceArgLabel ?? adapter.resourceLabel,
      description: adapter.resourceArgDescription ?? `Optional ${adapter.resourceLabel} reference consumed by the app.`,
    }),
  };

  const list = command("access list", {
    summary: `List direct ${adapter.resourceLabel} grants`,
    description:
      "Shows the same direct access entries as the Cloud PermissionEditor. Inherited/effective access is intentionally not expanded here.",
    args: resourceArgs,
    flags: {
      includeServiceAccounts: flag.boolean({
        name: "include-service-accounts",
        description: "Also show grants of service accounts that belong to an object or an app, such as API keys.",
      }),
    },
    examples: adapter.examples?.list,
    async run({ ctx, args, flags }) {
      const resource = await resolve(ctx, args.args);
      const entries = await adapter.list(ctx, resource);
      printAccessEntries(ctx, entries, {
        includeServiceAccounts: flags.includeServiceAccounts,
        jsonValue: { resource, entries },
        scopes: adapter.scopes,
      });
    },
  });

  const grant = command("access grant", {
    summary: `Grant direct ${adapter.resourceLabel} access`,
    description:
      "Creates a new direct grant. Only you can add your own service account, where you manage access yourself, and it never gets `admin`; if its grant is paused, it counts again. If the principal already has a direct grant that counts, use `access set` to update it idempotently: an app can refuse a second one with 409.",
    args: resourceArgs,
    flags: {
      ...principalFlags(principalFlagOptions),
      permission: flag.enum(allowed, { required: true, description: `Permission to grant. Allowed: ${allowed.join(", ")}` }),
      ...scopeFlag,
    },
    examples: adapter.examples?.grant,
    async run({ ctx, args, flags }) {
      const resource = await resolve(ctx, args.args);
      const permission = flags.permission as AccessPermission;
      assertAllowedPermission(permission, allowed);
      const scope = scopeOf(flags);
      const principal = await resolveAccessPrincipal(ctx, flags as PrincipalFlags, { ...adapter, target: resource.target });
      const entry = await adapter.grant(changeContext(ctx, { principal, permission }), resource, principal, permission, scope);
      if (!printStructured(ctx, { resource, entry }))
        ctx.print(`Granted ${permission}${scopeSuffix(scope)} on ${resource.label} to ${entryDisplayName(entry, ctx.options.locale)}.`);
    },
  });

  const set = command("access set", {
    summary: `Create or update direct ${adapter.resourceLabel} access`,
    description:
      "Idempotent agent-friendly command: with --access-id it patches that entry; otherwise it resolves the principal, updates an existing direct grant, or creates one. A paused grant of your own service account is granted again, as with `access grant`. With --access-id, everybody else only changes its level, and it stays paused.",
    args: resourceArgs,
    flags: {
      ...principalFlags(principalFlagOptions),
      ...accessIdFlag,
      permission: flag.enum(allowed, { required: true, description: `Permission to set. Allowed: ${allowed.join(", ")}` }),
      ...scopeFlag,
    },
    examples: adapter.examples?.set,
    async run({ ctx, args, flags }) {
      const resource = await resolve(ctx, args.args);
      const permission = flags.permission as AccessPermission;
      assertAllowedPermission(permission, allowed);
      const scope = scopeOf(flags);

      /** Adds the account of a paused entry again, which makes the entry count. It keeps the part it covers. */
      const renew = async (principal: Principal, paused: AccessEntry) => {
        const grantScope = scope ?? paused.scope;
        const entry = await adapter.grant(changeContext(ctx, { principal, permission }), resource, principal, permission, grantScope);
        if (!printStructured(ctx, { resource, entry, action: "renewed" }))
          ctx.print(
            `Granted ${permission}${scopeSuffix(grantScope)} on ${resource.label} to ${entryDisplayName(entry, ctx.options.locale)}.`,
          );
      };

      if (flags.accessId) {
        const entry = (await adapter.list(ctx, resource)).find((candidate) => candidate.id === flags.accessId);
        const paused = entry?.atRest === true;
        if (entry && waitsForOwner(entry)) {
          try {
            return await renew(entry.principal, entry);
          } catch (error) {
            // Somebody else who manages access can still change the level, and so can the owner who does not manage it now.
            if (!(error instanceof AccessRefusedError && STAYS_PAUSED.has(error.code))) throw error;
          }
        }
        const change = changeContext(ctx, { principal: entry?.principal, permission });
        await adapter.update(change, resource, flags.accessId, permission, scope);
        const updated = { resource, accessId: flags.accessId, permission, scope, action: "updated", ...(paused ? { atRest: true } : {}) };
        if (!printStructured(ctx, updated)) {
          ctx.print(`Updated ${flags.accessId} to ${permission}${scopeSuffix(scope)} on ${resource.label}.`);
          if (paused) ctx.print(restMessages(ctx.options.locale).stillAtRest);
        }
        return;
      }

      const principal = await resolveAccessPrincipal(ctx, flags as PrincipalFlags, { ...adapter, target: resource.target });
      const entries = await adapter.list(ctx, resource);
      const same = entries.filter((entry) => principalKey(entry.principal) === principalKey(principal));
      const existing = same.find((entry) => !entry.atRest);
      if (existing) {
        await adapter.update(changeContext(ctx, { principal, permission }), resource, existing.id, permission, scope);
        if (!printStructured(ctx, { resource, accessId: existing.id, permission, scope, action: "updated" })) {
          ctx.print(
            `Updated ${entryDisplayName(existing, ctx.options.locale)} to ${permission}${scopeSuffix(scope)} on ${resource.label}.`,
          );
        }
        return;
      }
      if (same[0]) return renew(principal, same[0]);
      const entry = await adapter.grant(changeContext(ctx, { principal, permission }), resource, principal, permission, scope);
      if (!printStructured(ctx, { resource, entry, action: "created" })) {
        ctx.print(`Granted ${permission}${scopeSuffix(scope)} on ${resource.label} to ${entryDisplayName(entry, ctx.options.locale)}.`);
      }
    },
  });

  const revoke = command("access revoke", {
    summary: `Revoke direct ${adapter.resourceLabel} access`,
    description:
      "Deletes one direct grant. Pass --access-id from `access list`, or pass exactly one principal flag to resolve the matching direct grant.",
    args: resourceArgs,
    flags: {
      ...principalFlags(principalFlagOptions),
      ...accessIdFlag,
      yes: confirmFlag("Confirm access revocation"),
    },
    examples: adapter.examples?.revoke,
    async run({ ctx, args, flags }) {
      if (!flags.yes) throw new Error("Refusing to revoke access without --yes.");
      const resource = await resolve(ctx, args.args);
      let accessId = flags.accessId;
      let label = accessId;

      if (!accessId) {
        const principal = await resolveAccessPrincipal(ctx, flags as PrincipalFlags, { ...adapter, target: resource.target });
        const entries = await adapter.list(ctx, resource);
        const entry = entries.find((candidate) => principalKey(candidate.principal) === principalKey(principal));
        if (!entry) throw new Error("No direct grant for that principal.");
        accessId = entry.id;
        label = entryDisplayName(entry, ctx.options.locale);
      } else if (principalFlagCount(flags as PrincipalFlags) > 0) {
        throw new Error("Pass either --access-id or one principal flag, not both.");
      }

      await adapter.revoke(ctx, resource, accessId);
      if (!printStructured(ctx, { resource, accessId, action: "revoked" })) {
        ctx.print(`Revoked access for ${label} on ${resource.label}.`);
      }
    },
  });

  const searchPrincipals = command("access search-principals", {
    summary: "Search principals for access grants",
    description: "Uses the same `/api/accounts/entities` principal search endpoint as the Cloud PermissionEditor.",
    args: {
      query: arg.required({ description: "Search text; exact names are safest for grant/set commands." }),
    },
    flags: {
      kind: flag.stringList({
        separator: ",",
        default: searchableKinds,
        description: `Comma-separated principal kinds. Allowed: ${searchableKinds.join(", ")}`,
      }),
      ...paginationFlags({ defaultPerPage: 20, maxPerPage: 100 }),
    },
    examples: adapter.examples?.searchPrincipals ?? [`cld <app> access search-principals val --kind user,group`],
    async run({ ctx, args, flags }) {
      const kinds = flags.kind.filter((kind): kind is (typeof PRINCIPAL_KINDS)[number] =>
        (searchableKinds as readonly string[]).includes(kind),
      );
      if (kinds.length !== flags.kind.length) throw new Error(`--kind must contain only: ${searchableKinds.join(", ")}.`);
      const payload = await listAccessPrincipalEntities(ctx, {
        search: args.query,
        kinds,
        page: flags.page,
        perPage: flags.perPage,
      });
      printPrincipalEntities(ctx, payload);
    },
  });

  return [list, grant, set, revoke, searchPrincipals];
};
