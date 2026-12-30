/**
 * `cld admin service-accounts` — the accounts with which programs sign in. `create` provisions an account of the
 * organization and its OAuth client under the administrator's authority and writes the client credentials into a local
 * `cld` profile through the host; the secret is never printed.
 */
import { z } from "zod";
import {
  type AdminApiKey,
  AdminApiKeySchema,
  type AdminServiceAccount,
  type AdminServiceAccountOwner,
  AdminServiceAccountOwnerKindSchema,
  AdminServiceAccountSchema,
} from "../../contracts/admin-service-accounts";
import { type RobotAvatar, randomRobotAvatar } from "../../contracts/avatar";
import { PaginationResponseSchema } from "../../contracts/shared";
import { resolveAccessPrincipal } from "../access";
import { applyAvatarParts, avatarRows, type CliAvatarState, readAvatarPhoto } from "../avatar";
import { arg, type CloudCliContext, cliText, command, confirmFlag, flag, printStructured } from "../index";
import { apiGet, apiJson, pageQuery, queryString } from "./shared";

const accountsRoot = "/api/admin/identity/service-accounts";
const clientsRoot = "/api/oauth/admin/clients";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Credential caps for newly created clients; account grants still decide access. */
export const SERVICE_ACCOUNT_CLIENT_SCOPES = ["openid", "profile", "email", "offline_access", "read", "write", "admin"] as const;

const accountPage = z.object({
  items: z.array(AdminServiceAccountSchema),
  page: z.number(),
  perPage: z.number(),
  total: z.number(),
  hasNext: z.boolean(),
});
const client = z.object({ id: z.string(), clientId: z.string(), name: z.string(), scopes: z.array(z.string()) });
const clientPage = z.object({ clients: z.array(client) });
const createdClient = client.extend({ clientSecret: z.string().min(1) });
const rotatedSecret = z.object({ clientSecret: z.string().min(1) });
const keyPage = z.object({ credentials: z.array(AdminApiKeySchema), pagination: PaginationResponseSchema });
/** Lenient about `state`: the answer holds the only copy of the key, so a Cloud that sends none must not lose it. */
const createdKey = z.object({
  credential: AdminApiKeySchema.omit({ serviceAccount: true, owner: true }).partial({ state: true }),
  token: z.string().min(1),
});

const requireProfiles = (ctx: CloudCliContext) => {
  if (!ctx.profiles) {
    throw new Error(
      cliText(ctx, {
        en: "This cld cannot store profiles for service accounts. Update cld and retry.",
        de: "Dieses cld kann keine Profile für Dienstkonten speichern. Aktualisiere cld und versuche es erneut.",
      }),
    );
  }
  return ctx.profiles;
};

const requireYes = (ctx: CloudCliContext, yes: boolean | undefined, en: string, de: string) => {
  if (!yes) throw new Error(cliText(ctx, { en, de }));
};

const accountPath = (id: string) => `${accountsRoot}/${encodeURIComponent(id)}`;
const keysPath = (id: string) => `${accountPath(id)}/api-keys`;
const avatarPath = (id: string) => `${accountPath(id)}/avatar`;

/**
 * Finds any account by its ID, and one of the organization also by its exact name. Several matches are an error, nothing
 * is guessed.
 */
const resolveAccount = async (ctx: CloudCliContext, reference: string): Promise<AdminServiceAccount> => {
  if (UUID_PATTERN.test(reference)) return AdminServiceAccountSchema.parse(await apiGet(ctx, accountPath(reference)));
  const matches: AdminServiceAccount[] = [];
  for (let page = 1; ; page++) {
    const found = accountPage.parse(await apiGet(ctx, `${accountsRoot}${queryString({ search: reference, page, perPage: 500 })}`));
    matches.push(...found.items.filter((item) => item.name.toLowerCase() === reference.toLowerCase()));
    if (!found.hasNext) break;
  }
  if (matches.length === 1) return matches[0]!;
  if (matches.length === 0)
    throw new Error(
      `No service account of the organization is named "${reference}". Run \`cld admin service-accounts list\`, or pass the ID of the account.`,
    );
  throw new Error(`Several service accounts match "${reference}": ${matches.map((item) => `${item.name} (${item.id})`).join(", ")}.`);
};

const statusWord = (ctx: CloudCliContext, { status, waitsForApp }: Pick<AdminServiceAccount, "status" | "waitsForApp">) =>
  cliText(
    ctx,
    status === "waiting"
      ? { en: "waiting for its app", de: "wartet auf die App" }
      : status === "active"
        ? { en: "active", de: "aktiv" }
        : waitsForApp
          ? { en: "disabled, and waits for its app", de: "deaktiviert, und wartet auf die App" }
          : { en: "disabled", de: "deaktiviert" },
  );

const ownerWord = (ctx: CloudCliContext, owner: AdminServiceAccountOwner) =>
  owner.kind === "person"
    ? `${cliText(ctx, { en: "person", de: "Person" })} ${owner.uid}`
    : owner.kind === "resource"
      ? `${owner.ref.type} ${owner.ref.id}`
      : cliText(ctx, { en: "organization", de: "Organisation" });

/** The app that looks after the account, and for what, such as an agent of the person. */
const managerWord = (ctx: CloudCliContext, { appId, for: thing }: NonNullable<AdminServiceAccount["managedBy"]>) =>
  thing ? `${appId}, ${cliText(ctx, { en: "for", de: "für" })} ${thing.type} ${thing.id}` : appId;

const printAccount = (ctx: CloudCliContext, shown: AdminServiceAccount) => {
  if (printStructured(ctx, shown)) return;
  ctx.table(
    [
      { key: "Name", value: shown.name },
      { key: "ID", value: shown.id },
      { key: cliText(ctx, { en: "Belongs to", de: "Gehört zu" }), value: ownerWord(ctx, shown.owner) },
      ...(shown.managedBy
        ? [{ key: cliText(ctx, { en: "Managed by", de: "Verwaltet von" }), value: managerWord(ctx, shown.managedBy) }]
        : []),
      { key: "Status", value: statusWord(ctx, shown) },
    ],
    [{ key: "key" }, { key: "value" }],
  );
};

/** Whether a key works, or what stops it. A disabled account may wait for its app as well. */
const keyStatusWord = (ctx: CloudCliContext, { state, serviceAccount }: AdminApiKey) =>
  state === "account_disabled" || state === "account_waiting"
    ? `${cliText(ctx, { en: "account", de: "Konto" })} ${statusWord(ctx, serviceAccount)}`
    : cliText(
        ctx,
        {
          active: { en: "active", de: "aktiv" },
          revoked: { en: "revoked", de: "widerrufen" },
          expired: { en: "expired", de: "abgelaufen" },
          owner_locked: { en: "person locked", de: "Person gesperrt" },
          owner_expired: { en: "person expired", de: "Person abgelaufen" },
        }[state],
      );

const printAvatar = (ctx: CloudCliContext, state: CliAvatarState) => {
  if (!printStructured(ctx, state)) ctx.table(avatarRows(state), [{ key: "key" }, { key: "value" }]);
};

const setStatus = async (ctx: CloudCliContext, id: string, status: "active" | "disabled") =>
  AdminServiceAccountSchema.parse(await apiJson(ctx, "PATCH", accountPath(id), { status }));

const requireProfileName = (flags: { profile?: string }): string => {
  if (!flags.profile) throw new Error("Missing required flag --profile.");
  return flags.profile;
};

const fd0Target = (flags: { fd0?: boolean; fd0Name?: string; fd0Scope?: string }, profile: string) =>
  flags.fd0 || flags.fd0Name
    ? { name: flags.fd0Name ?? `cloud-${profile}-oauth-client-secret`, ...(flags.fd0Scope ? { scope: flags.fd0Scope } : {}) }
    : undefined;

const profileFlags = {
  profile: flag.string({ required: true, description: "Local cld profile that receives the client credentials" }),
  server: flag.string({ description: "Cloud origin for that profile (default: the current server)" }),
  fd0: flag.boolean({ description: "Keep the client secret in fd0 instead of the config file" }),
  fd0Name: flag.string({ name: "fd0-name", description: "fd0 secret name (default: cloud-<profile>-oauth-client-secret)" }),
  fd0Scope: flag.string({ name: "fd0-scope", description: "fd0 scope for the secret" }),
};

const accountArg = arg.required({ valueLabel: "account-id-or-name" });

export const serviceAccountCommands = [
  command("service-accounts list", {
    summary: "List the service accounts of the organization",
    flags: {
      status: flag.enum(["active", "disabled"] as const),
      search: flag.string({ aliases: ["q"] }),
      page: flag.int({ min: 1, default: 1 }),
      perPage: flag.int({ min: 1, max: 500, default: 100 }),
    },
    async run({ ctx, flags }) {
      const page = accountPage.parse(
        await apiGet(
          ctx,
          `${accountsRoot}${queryString({ status: flags.status, search: flags.search, page: flags.page, perPage: flags.perPage })}`,
        ),
      );
      if (!printStructured(ctx, page))
        ctx.table(page.items, [
          { key: "status", label: "Status", value: (row) => statusWord(ctx, row) },
          { key: "name", label: "Name" },
          { key: "id", label: "ID" },
          { key: "createdAt", label: cliText(ctx, { en: "Created", de: "Erstellt" }) },
        ]);
    },
  }),
  command("service-accounts show", {
    summary: "Show the owner and status of a service account",
    args: { account: accountArg },
    async run({ ctx, args }) {
      printAccount(ctx, await resolveAccount(ctx, args.account));
    },
  }),
  command("service-accounts create", {
    summary: "Create a service account of the organization with an OAuth client and write its credentials into a local cld profile",
    args: { name: arg.required({ valueLabel: "name" }) },
    flags: { ...profileFlags, yes: confirmFlag("Create this service account and its OAuth client") },
    async run({ ctx, args, flags }) {
      requireYes(ctx, flags.yes, "Creating a service account requires --yes.", "Ein Dienstkonto zu erstellen erfordert --yes.");
      const profileName = requireProfileName(flags);
      const profiles = requireProfiles(ctx);
      const server = flags.server ?? ctx.options.server;
      const created = AdminServiceAccountSchema.parse(await apiJson(ctx, "POST", accountsRoot, { name: args.name }));

      let oauthClient: z.infer<typeof createdClient>;
      try {
        oauthClient = createdClient.parse(
          await apiJson(ctx, "POST", clientsRoot, {
            name: `Service account: ${args.name}`,
            description: `Client credentials of the service account "${args.name}" (cld admin service-accounts).`,
            redirectUris: [],
            scopes: [...SERVICE_ACCOUNT_CLIENT_SCOPES],
            audiences: ["cloud"],
            serviceAccountId: created.id,
            allowedProfiles: [],
            accessMode: "profiles",
            allowedUserIds: [],
            allowedGroupIds: [],
            isPublic: false,
          }),
        );
      } catch (error) {
        await setStatus(ctx, created.id, "disabled").catch(() => undefined);
        throw new Error(
          `Created the service account ${created.id} but not its OAuth client; the account was disabled. ${(error as Error).message}`,
        );
      }

      try {
        await profiles.saveClientCredentials({
          name: profileName,
          server,
          clientId: oauthClient.clientId,
          clientSecret: oauthClient.clientSecret,
          scope: oauthClient.scopes.join(" "),
          fd0: fd0Target(flags, profileName),
        });
      } catch (error) {
        await setStatus(ctx, created.id, "disabled").catch(() => undefined);
        throw new Error(
          `Could not save profile "${profileName}"; the service account ${created.id} was disabled. ${(error as Error).message}`,
        );
      }

      const summary = {
        account: created,
        client: { id: oauthClient.id, clientId: oauthClient.clientId, scopes: oauthClient.scopes },
        profile: { name: profileName, server, secretStorage: fd0Target(flags, profileName) ? "fd0" : "config" },
      };
      if (!printStructured(ctx, summary)) {
        ctx.print(`Created the service account "${created.name}" (${created.id}) with OAuth client ${oauthClient.clientId}.`);
        ctx.print(`Profile "${profileName}" holds its client credentials. The account has no access yet; grant it like a person.`);
        ctx.print(`Install its commands: cld --profile ${profileName} plugins install --all`);
      }
    },
  }),
  command("service-accounts enable", {
    summary: "Enable a disabled service account; one that waits for its app cannot be enabled by hand",
    args: { account: accountArg },
    flags: { yes: confirmFlag("Enable this service account") },
    async run({ ctx, args, flags }) {
      requireYes(ctx, flags.yes, "Enabling a service account requires --yes.", "Ein Dienstkonto zu aktivieren erfordert --yes.");
      const account = await resolveAccount(ctx, args.account);
      printAccount(ctx, await setStatus(ctx, account.id, "active"));
    },
  }),
  command("service-accounts disable", {
    summary: "Disable a service account; every key, secret and token of it stops working at once",
    args: { account: accountArg },
    flags: { yes: confirmFlag("Disable this service account") },
    async run({ ctx, args, flags }) {
      requireYes(ctx, flags.yes, "Disabling a service account requires --yes.", "Ein Dienstkonto zu deaktivieren erfordert --yes.");
      const account = await resolveAccount(ctx, args.account);
      printAccount(ctx, await setStatus(ctx, account.id, "disabled"));
    },
  }),
  command("service-accounts rotate-secret", {
    summary: "Regenerate the OAuth client secret of a service account and update the local cld profile",
    args: { account: accountArg },
    flags: { ...profileFlags, yes: confirmFlag("Rotate the client secret of this service account") },
    async run({ ctx, args, flags }) {
      requireYes(ctx, flags.yes, "Rotating a secret requires --yes.", "Secret rotieren erfordert --yes.");
      const profileName = requireProfileName(flags);
      const profiles = requireProfiles(ctx);
      const account = await resolveAccount(ctx, args.account);
      const { clients } = clientPage.parse(
        await apiGet(ctx, `${clientsRoot}${queryString({ serviceAccountId: account.id, per_page: 50 })}`),
      );
      if (clients.length !== 1) {
        throw new Error(
          clients.length === 0
            ? `The service account "${account.name}" has no OAuth client.`
            : `The service account "${account.name}" has several OAuth clients: ${clients.map((item) => item.clientId).join(", ")}. Rotate one with cld oauth clients regenerate-secret.`,
        );
      }
      const oauthClient = clients[0]!;
      const rotated = rotatedSecret.parse(
        await apiJson(ctx, "POST", `${clientsRoot}/${encodeURIComponent(oauthClient.id)}/regenerate-secret`),
      );
      await profiles.saveClientCredentials({
        name: profileName,
        server: flags.server ?? ctx.options.server,
        clientId: oauthClient.clientId,
        clientSecret: rotated.clientSecret,
        scope: oauthClient.scopes.join(" "),
        fd0: fd0Target(flags, profileName),
      });
      const summary = { account, client: { id: oauthClient.id, clientId: oauthClient.clientId }, profile: profileName };
      if (!printStructured(ctx, summary)) {
        ctx.print(`Rotated the client secret of the service account "${account.name}"; profile "${profileName}" holds the new secret.`);
      }
    },
  }),
  command("service-accounts keys list", {
    summary: "List the API keys of all accounts, or of one, with the account and its owner",
    args: { account: arg.optional({ valueLabel: "account-id-or-name" }) },
    flags: {
      search: flag.string({ aliases: ["q"] }),
      owner: flag.enum(AdminServiceAccountOwnerKindSchema.options),
      status: flag.enum(["active", "revoked"] as const),
      user: flag.string({ description: "Only keys of this person: id, uid, email, or exact display name" }),
      page: flag.int({ min: 1, default: 1 }),
      perPage: flag.int({ min: 1, max: 100, default: 100 }),
    },
    async run({ ctx, args, flags }) {
      const account = args.account ? await resolveAccount(ctx, args.account) : undefined;
      const person = flags.user ? await resolveAccessPrincipal(ctx, { user: flags.user }) : undefined;
      const result = keyPage.parse(
        await apiGet(
          ctx,
          `/api/accounts/service-accounts${queryString({
            ...pageQuery(flags),
            serviceAccountId: account?.id,
            search: flags.search,
            owner: flags.owner,
            status: flags.status,
            userId: person?.type === "user" ? person.userId : undefined,
          })}`,
        ),
      );
      if (!printStructured(ctx, result))
        ctx.table(result.credentials, [
          { key: "status", label: "Status", value: (row) => keyStatusWord(ctx, row) },
          { key: "name", label: "Name" },
          { key: "id", label: "ID" },
          { key: "tokenPrefix", label: cliText(ctx, { en: "Prefix", de: "Anfang" }) },
          { key: "account", label: cliText(ctx, { en: "Account", de: "Konto" }), value: (row) => row.serviceAccount.name },
          { key: "serviceAccountId", label: cliText(ctx, { en: "Account ID", de: "Konto-ID" }) },
          { key: "owner", label: cliText(ctx, { en: "Belongs to", de: "Gehört zu" }), value: (row) => ownerWord(ctx, row.owner) },
          { key: "expiresAt", label: cliText(ctx, { en: "Expires", de: "Läuft ab" }) },
          { key: "lastUsedAt", label: cliText(ctx, { en: "Last used", de: "Zuletzt verwendet" }) },
        ]);
    },
  }),
  command("service-accounts keys create", {
    summary: "Create an API key for a service account of the organization; returns its token once (store stdout securely)",
    args: { account: accountArg },
    flags: {
      name: flag.string({ required: true }),
      expires: flag.string({ description: "Optional future ISO 8601 expiry" }),
    },
    async run({ ctx, args, flags }) {
      const account = await resolveAccount(ctx, args.account);
      const result = createdKey.parse(
        await apiJson(ctx, "POST", keysPath(account.id), { name: flags.name, ...(flags.expires ? { expiresAt: flags.expires } : {}) }),
      );
      if (!printStructured(ctx, result)) ctx.print(result.token);
    },
  }),
  command("service-accounts keys revoke", {
    summary: "Revoke one API key of a service account",
    args: { account: accountArg, keyId: arg.required({ valueLabel: "key-id" }) },
    flags: { yes: confirmFlag("Revoke this API key") },
    async run({ ctx, args, flags }) {
      requireYes(ctx, flags.yes, "Revoking an API key requires --yes.", "Einen API Key zu widerrufen erfordert --yes.");
      const keyId = z.uuid().parse(args.keyId);
      const account = await resolveAccount(ctx, args.account);
      // The route revokes only a key of this account; another account's key answers 404.
      const result = await apiJson(ctx, "DELETE", `${keysPath(account.id)}/${encodeURIComponent(keyId)}`);
      if (!printStructured(ctx, result)) ctx.print(cliText(ctx, { en: "API key revoked.", de: "API Key widerrufen." }));
    },
  }),
  command("service-accounts avatar show", {
    summary: "Show the picture of a service account: its robot parts, and whether a photo is stored and showing",
    args: { account: accountArg },
    async run({ ctx, args }) {
      const account = await resolveAccount(ctx, args.account);
      printAvatar(ctx, await apiGet<CliAvatarState>(ctx, avatarPath(account.id)));
    },
  }),
  command("service-accounts avatar random", {
    summary: "Give a service account a new random robot and show it",
    args: { account: accountArg },
    async run({ ctx, args }) {
      const account = await resolveAccount(ctx, args.account);
      printAvatar(ctx, await apiJson<CliAvatarState>(ctx, "PUT", avatarPath(account.id), { built: randomRobotAvatar() }));
    },
  }),
  command("service-accounts avatar set", {
    summary: "Change parts of the robot of a service account, for example head=round color=teal, and show it",
    args: {
      account: accountArg,
      parts: arg.rest({ valueLabel: "part=value", description: "Parts to change; an unknown value lists the choices" }),
    },
    async run({ ctx, args }) {
      const account = await resolveAccount(ctx, args.account);
      const current = await apiGet<CliAvatarState>(ctx, avatarPath(account.id));
      if (current.built?.kind !== "robot") throw new Error(`The service account "${account.name}" has no robot to change.`);
      const built = applyAvatarParts<RobotAvatar>(current.built, args.parts);
      printAvatar(ctx, await apiJson<CliAvatarState>(ctx, "PUT", avatarPath(account.id), { built }));
    },
  }),
  command("service-accounts avatar photo", {
    summary: "Store a small square PNG, JPEG, or WebP (at most 48 KiB) as the picture of a service account and show it",
    args: { account: accountArg, file: arg.required({ valueLabel: "file" }) },
    async run({ ctx, args }) {
      const account = await resolveAccount(ctx, args.account);
      printAvatar(ctx, await apiJson<CliAvatarState>(ctx, "PUT", avatarPath(account.id), { dataUrl: await readAvatarPhoto(args.file) }));
    },
  }),
  command("service-accounts avatar use", {
    summary: "Show the stored photo of a service account or its robot",
    args: { account: accountArg, kind: arg.required({ valueLabel: "photo|robot" }) },
    async run({ ctx, args }) {
      const use = { photo: "photo", robot: "built" }[args.kind];
      if (!use) throw new Error(`Choose photo or robot, not "${args.kind}".`);
      const account = await resolveAccount(ctx, args.account);
      printAvatar(ctx, await apiJson<CliAvatarState>(ctx, "PUT", avatarPath(account.id), { use }));
    },
  }),
  command("service-accounts avatar delete-photo", {
    summary: "Delete the stored photo of a service account; its robot shows again",
    args: { account: accountArg },
    flags: { yes: confirmFlag("Delete the photo of this service account") },
    async run({ ctx, args, flags }) {
      requireYes(ctx, flags.yes, "Deleting a photo requires --yes.", "Foto löschen erfordert --yes.");
      const account = await resolveAccount(ctx, args.account);
      printAvatar(ctx, await apiJson<CliAvatarState>(ctx, "DELETE", avatarPath(account.id)));
    },
  }),
];
