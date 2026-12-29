/**
 * `cld service-accounts` — the service accounts of any object, by its type and ID or its Cloud link. Core knows where the
 * application of a type answers; every request goes straight to that application, and the server decides who may do what.
 */
import { open, unlink } from "node:fs/promises";
import { resolve } from "node:path";
import { z } from "zod";
import type { ObjectServiceAccountRoutes } from "../api/object-service-accounts";
import type { createServiceAccountOfferRoutes } from "../api/service-account-offer";
import { OBJECT_SERVICE_ACCOUNT_LEVELS } from "../contracts/object-service-accounts";
import { CapabilityQualifiedIdSchema, type CloudResourceRef, CloudResourceRefSchema } from "../contracts/resource-reference";
import { arg, command, confirmFlag, defineCliCommands, flag, paginationFlags } from "./commands";
import type { CloudCliContext, CloudCliModule } from "./index";
import { cliText, localizeCloudCliText } from "./locale";
import { printRows, printStructured } from "./output";

type Answer = { ok: boolean; status: number; statusText: string; json: () => Promise<unknown>; text: () => Promise<string> };

const objectClient = (ctx: CloudCliContext, path: string) => ctx.createApiClient<ObjectServiceAccountRoutes>(path);
const offerClient = (ctx: CloudCliContext) => ctx.createApiClient<ReturnType<typeof createServiceAccountOfferRoutes>>("/api/resources");

const RefusalSchema = z.object({ code: z.string().optional(), message: z.string().optional() });
const DAY_MS = 24 * 60 * 60 * 1000;
const PAGE_SIZE = 100;

/** The answer, or what it refuses in words that say what to do. A gateway without the application answers without JSON. */
const accepted = async <T extends Answer>(ctx: CloudCliContext, type: string, answer: Promise<T>): Promise<Extract<T, { ok: true }>> => {
  const response = await answer;
  if (isAccepted(response)) return response;
  const refusal = RefusalSchema.safeParse(await response.json().catch(() => null)).data;
  const silent = {
    en: `The application of "${type}" does not answer at the moment. Try again shortly.`,
    de: `Die Anwendung von „${type}“ antwortet gerade nicht. Versuche es gleich noch einmal.`,
  };
  if (!refusal || response.status === 502 || response.status === 503 || response.status === 504) throw new Error(cliText(ctx, silent));
  switch (refusal.code) {
    case "RESOURCE_TYPE_UNKNOWN":
      throw new Error(
        cliText(ctx, {
          en: `No running application has the type "${type}", or you may not use it.`,
          de: `Keine laufende Anwendung hat den Typ „${type}“, oder du darfst sie nicht benutzen.`,
        }),
      );
    case "SERVICE_ACCOUNTS_NOT_OFFERED":
      throw new Error(
        cliText(ctx, {
          en: `Objects of the type "${type}" cannot have service accounts.`,
          de: `Objekte vom Typ „${type}“ können keine Dienstkonten haben.`,
        }),
      );
    case "SERVICE_ACCOUNT_MANAGED":
      throw new Error(
        cliText(ctx, {
          en: "Cloud or the application takes care of this service account, so it cannot be changed here.",
          de: "Um dieses Dienstkonto kümmert sich Cloud oder die Anwendung. Hier lässt es sich nicht ändern.",
        }),
      );
    case "API_KEY_CANNOT_CHANGE_KEYS":
      throw new Error(
        cliText(ctx, {
          en: "An API key cannot create or delete service accounts and keys. Sign in with: cld login",
          de: "Ein API-Schlüssel kann keine Dienstkonten und Schlüssel erstellen oder löschen. Melde dich an mit: cld login",
        }),
      );
  }
  if (response.status === 403)
    throw new Error(
      cliText(ctx, {
        en: "Only people who manage this object can see and change its service accounts.",
        de: "Nur wer dieses Objekt verwaltet, sieht und ändert seine Dienstkonten.",
      }),
    );
  if (response.status === 404)
    throw new Error(
      cliText(ctx, {
        en: "This object, service account or key does not exist, or you have no access to it.",
        de: "Dieses Objekt, Dienstkonto oder diesen Schlüssel gibt es nicht, oder du hast keinen Zugriff darauf.",
      }),
    );
  throw new Error(refusal.message ?? `${response.status} ${response.statusText}`.trim());
};
const isAccepted = <T extends Answer>(response: T): response is Extract<T, { ok: true }> => response.ok;

/** The object at the start of the arguments, as a Cloud link or as a type and an ID, and what follows it. */
const objectAt = async (ctx: CloudCliContext, words: readonly string[]): Promise<{ object: CloudResourceRef; rest: readonly string[] }> => {
  const [first = "", second, ...others] = words;
  if (/^https?:\/\//i.test(first)) {
    const response = await ctx.fetch("/api/resources/resolve", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: first }),
    });
    if (!response.ok)
      throw new Error(
        cliText(ctx, {
          en: "Cloud does not know what this link leads to. Use the type and the ID of the object.",
          de: "Cloud weiß nicht, wohin dieser Link führt. Verwende den Typ und die ID des Objekts.",
        }),
      );
    const { ref } = z.object({ ref: CloudResourceRefSchema }).parse(await response.json());
    return { object: ref, rest: words.slice(1) };
  }
  const type = CapabilityQualifiedIdSchema.safeParse(first);
  if (!type.success || !second)
    throw new Error(
      cliText(ctx, {
        en: "Name the object with its type and its ID, such as inventory.item 42, or with its Cloud link.",
        de: "Nenne das Objekt mit Typ und ID, zum Beispiel inventory.item 42, oder mit seinem Cloud-Link.",
      }),
    );
  return { object: { type: type.data, id: second }, rest: others };
};

const findObject = async (ctx: CloudCliContext, words: readonly string[], counted: 0 | 1) => {
  const { object, rest } = await objectAt(ctx, words);
  if (rest.length !== counted)
    throw new Error(
      counted === 1
        ? cliText(ctx, {
            en: "Name one service account by its ID after the object. `cld service-accounts ls` shows the IDs.",
            de: "Nenne nach dem Objekt genau ein Dienstkonto mit seiner ID. `cld service-accounts ls` zeigt die IDs.",
          })
        : cliText(ctx, { en: `Unexpected argument: ${rest[0]}`, de: `Unerwartetes Argument: ${rest[0]}` }),
    );
  const { path, levels } = await (
    await accepted(ctx, object.type, offerClient(ctx).types[":type"]["service-accounts"].$get({ param: { type: object.type } }))
  ).json();
  return { type: object.type, levels, objectId: object.id, accountId: rest[0] ?? "", client: objectClient(ctx, path) };
};
type Target = Awaited<ReturnType<typeof findObject>>;

const readPage = async (ctx: CloudCliContext, { type, client, objectId }: Target, page: number, perPage: number) =>
  (
    await accepted(ctx, type, client[":objectId"].$get({ param: { objectId }, query: { page: String(page), per_page: String(perPage) } }))
  ).json();
type Account = Awaited<ReturnType<typeof readPage>>["items"][number];

const readAccount = async (ctx: CloudCliContext, target: Target): Promise<Account> => {
  for (let page = 1; ; page++) {
    const { items, pagination } = await readPage(ctx, target, page, PAGE_SIZE);
    const account = items.find(({ id }) => id === target.accountId);
    if (account) return account;
    if (!pagination.has_next)
      throw new Error(
        cliText(ctx, {
          en: `This object has no service account with the ID "${target.accountId}".`,
          de: `Dieses Objekt hat kein Dienstkonto mit der ID „${target.accountId}“.`,
        }),
      );
  }
};

/** The time that `--expires` names: a number of days such as `90d`, a date, or `never`. */
const endOf = (ctx: CloudCliContext, value: string): string | null => {
  if (value === "never") return null;
  const days = /^(\d{1,5})d$/i.exec(value)?.[1];
  const end = days ? Date.now() + Number(days) * DAY_MS : Date.parse(value);
  if (Number.isNaN(end))
    throw new Error(
      cliText(ctx, {
        en: '--expires takes a number of days such as "90d", a date such as "2027-06-30", or "never".',
        de: '--expires nimmt eine Zahl von Tagen wie "90d", ein Datum wie "2027-06-30" oder "never".',
      }),
    );
  return new Date(end).toISOString();
};

/**
 * Runs what makes a key. With `--out` the file exists, empty and readable by this person alone, before the key does: a
 * place that cannot be written costs no key.
 */
const withKeyFile = async <T extends { key: { token: string } | null }>(
  ctx: CloudCliContext,
  out: string | undefined,
  make: () => Promise<T>,
): Promise<{ made: T; file: string | null }> => {
  if (out === undefined) return { made: await make(), file: null };
  const file = resolve(out);
  const handle = await open(file, "wx", 0o600).catch((cause: unknown) => {
    if (cause instanceof Error && "code" in cause && cause.code === "EEXIST")
      throw new Error(cliText(ctx, { en: `The file already exists: ${file}`, de: `Die Datei gibt es schon: ${file}` }), { cause });
    throw cause;
  });
  let written = false;
  try {
    const made = await make();
    if (made.key) {
      await handle.writeFile(`${made.key.token}\n`, "utf8");
      await handle.sync();
      written = true;
    }
    return { made, file: written ? file : null };
  } finally {
    await handle.close();
    if (!written) await unlink(file);
  }
};

const printKey = (
  ctx: CloudCliContext,
  { account, key }: { account: Account; key: { id: string; expiresAt: string | null; token: string } | null },
  file: string | null,
) => {
  const shownKey = key && (file ? { id: key.id, expiresAt: key.expiresAt, file } : key);
  if (!printStructured(ctx, { account, key: shownKey })) {
    ctx.print(`Name: ${account.name}\nID: ${account.id}`);
    if (key) {
      ctx.print(
        `${cliText(ctx, { en: "Key ends", de: "Schlüssel endet" })}: ${key.expiresAt ?? cliText(ctx, { en: "never", de: "nie" })}\n${
          file
            ? `${cliText(ctx, { en: "Key file", de: "Schlüsseldatei" })}: ${file}`
            : `${cliText(ctx, { en: "API key", de: "API-Schlüssel" })}: ${key.token}`
        }`,
      );
    }
  }
  if (key && !file)
    ctx.error(
      cliText(ctx, {
        en: "Store this key now. It cannot be shown again.",
        de: "Speichere diesen Schlüssel jetzt. Er lässt sich nicht noch einmal anzeigen.",
      }),
    );
};

const build = (locale?: string): CloudCliModule => {
  const t = (en: string, de: string) => localizeCloudCliText(locale, { en, de });
  const object = arg.rest({
    required: true,
    valueLabel: "type> <id> | <link",
    description: t("The object: its type and ID, or its Cloud link", "Das Objekt: Typ und ID oder sein Cloud-Link"),
  });
  const account = arg.rest({
    required: true,
    valueLabel: "type> <id> <account-id> | <link> <account-id",
    description: t(
      "The object by its type and ID or its Cloud link, then the ID of the service account",
      "Das Objekt mit Typ und ID oder Cloud-Link, dann die ID des Dienstkontos",
    ),
  });
  const out = flag.string({
    description: t(
      "Write the key to this new file, readable only by you, instead of showing it",
      "Den Schlüssel in diese neue Datei schreiben, die nur du lesen kannst, statt ihn zu zeigen",
    ),
  });
  const levelWord = (level: Account["level"]) =>
    level === null
      ? t("no access", "kein Zugriff")
      : { read: t("view", "ansehen"), write: t("edit", "bearbeiten"), admin: t("manage", "verwalten") }[level];
  const statusWord = (status: Account["status"]) =>
    ({ active: t("active", "aktiv"), disabled: t("blocked", "gesperrt"), waiting: t("waiting for its app", "wartet auf die App") })[status];
  const printAccount = (ctx: CloudCliContext, shown: Account) => {
    if (printStructured(ctx, shown)) return;
    ctx.print(`Name: ${shown.name}\nID: ${shown.id}\n${t("Access", "Zugriff")}: ${levelWord(shown.level)}`);
  };

  return defineCliCommands({
    name: "service-accounts",
    summary: t(
      "Manage the service accounts of an object and their API keys.",
      "Dienstkonten eines Objekts und ihre API-Schlüssel verwalten.",
    ),
    commands: [
      command("ls", {
        summary: t("List the service accounts of an object", "Dienstkonten eines Objekts auflisten"),
        args: { object },
        flags: paginationFlags({ maxPerPage: PAGE_SIZE }),
        examples: ["cld service-accounts ls inventory.item 42"],
        async run({ ctx, args, flags }) {
          const target = await findObject(ctx, args.object, 0);
          const result = await readPage(ctx, target, flags.page ?? 1, flags.perPage ?? PAGE_SIZE);
          printRows(ctx, result, result.items, [
            { key: "name", label: "NAME" },
            { key: "level", label: t("ACCESS", "ZUGRIFF"), value: ({ level }) => levelWord(level) },
            {
              key: "expiresAt",
              label: t("KEY ENDS", "SCHLÜSSEL ENDET"),
              value: ({ key }) => (key ? (key.expiresAt ?? t("never", "nie")) : t("no key", "kein Schlüssel")),
            },
            { key: "lastUsedAt", label: t("LAST USED", "ZULETZT BENUTZT"), value: ({ key }) => key?.lastUsedAt ?? "—" },
            { key: "status", label: "STATUS", value: ({ status }) => statusWord(status) },
            {
              key: "managedBy",
              label: t("KEPT BY", "VERWALTET VON"),
              value: ({ managedBy }) => (managedBy ? (managedBy.for?.type ?? managedBy.appId) : t("people", "Personen")),
            },
            { key: "id", label: "ID" },
          ]);
          const { page, total_pages, has_next } = result.pagination;
          if (has_next && ctx.options.output === "text")
            ctx.error(
              t(`Page ${page} of ${total_pages}. Use --page for the next one.`, `Seite ${page} von ${total_pages}. Mehr mit --page.`),
            );
        },
      }),
      command("add", {
        summary: t("Create a service account, with an API key", "Dienstkonto erstellen, mit API-Schlüssel"),
        args: { object },
        flags: {
          name: flag.string({ required: true, description: t("Name of the service account", "Name des Dienstkontos") }),
          level: flag.enum(OBJECT_SERVICE_ACCOUNT_LEVELS, {
            description: t(
              "What it may do; may be left out if the type has only one level",
              "Was es darf; entfällt, wenn der Typ nur eine Stufe hat",
            ),
          }),
          expires: flag.string({
            default: "90d",
            description: t("End of the key: 90d, a date, or never", "Ende des Schlüssels: 90d, ein Datum oder never"),
          }),
          noKey: flag.boolean({ name: "no-key", description: t("Create no API key", "Keinen API-Schlüssel erzeugen") }),
          out,
        },
        examples: [
          'cld service-accounts add inventory.item 42 --name "Website form" --level write --out ./form.key',
          "cld service-accounts add inventory.item 42 --name Backup --level read --expires never --json",
        ],
        async run({ ctx, args, flags }) {
          if (flags.noKey && flags.out !== undefined)
            throw new Error(t("Use either --no-key or --out.", "Verwende entweder --no-key oder --out."));
          const key = flags.noKey ? null : { expiresAt: endOf(ctx, flags.expires ?? "90d") };
          const { type, client, objectId, levels } = await findObject(ctx, args.object, 0);
          const level = flags.level ?? (levels.length === 1 ? levels[0] : undefined);
          if (!level || !levels.includes(level))
            throw new Error(t(`Choose a level with --level: ${levels.join(", ")}`, `Wähle eine Stufe mit --level: ${levels.join(", ")}`));
          const { made, file } = await withKeyFile(ctx, flags.out, async () =>
            (
              await accepted(ctx, type, client[":objectId"].$post({ param: { objectId }, json: { name: flags.name ?? "", level, key } }))
            ).json(),
          );
          printKey(ctx, made, file);
        },
      }),
      command("set", {
        summary: t("Change the level or the name of a service account", "Stufe oder Name eines Dienstkontos ändern"),
        args: { account },
        flags: {
          level: flag.enum(OBJECT_SERVICE_ACCOUNT_LEVELS, { description: t("What it may do", "Was es darf") }),
          name: flag.string({ description: t("New name", "Neuer Name") }),
        },
        examples: ["cld service-accounts set inventory.item 42 5f0e8a7c-3a52-4b7e-9f0d-2f4f6a1c9b10 --level read"],
        async run({ ctx, args, flags }) {
          const { level, name } = flags;
          if (level === undefined && name === undefined)
            throw new Error(t("Say what to change with --level or --name.", "Sag mit --level oder --name, was sich ändern soll."));
          const { type, client, objectId, accountId } = await findObject(ctx, args.account, 1);
          const json = { ...(level === undefined ? {} : { level }), ...(name === undefined ? {} : { name }) };
          printAccount(
            ctx,
            await (await accepted(ctx, type, client[":objectId"][":accountId"].$patch({ param: { objectId, accountId }, json }))).json(),
          );
        },
      }),
      command("replace-key", {
        summary: t(
          "Replace the API key of a service account, or create its first",
          "API-Schlüssel eines Dienstkontos ersetzen oder den ersten erzeugen",
        ),
        description: t(
          "The old key stops working at once. Without --expires the new key ends when the old one would have; a first key and one after an ended key work for 90 days.",
          "Der alte Schlüssel gilt sofort nicht mehr. Ohne --expires endet der neue, wann der alte geendet hätte; ein erster Schlüssel und einer nach einem abgelaufenen gelten 90 Tage.",
        ),
        args: { account },
        flags: {
          expires: flag.string({
            description: t("End of the key: 90d, a date, or never", "Ende des Schlüssels: 90d, ein Datum oder never"),
          }),
          out,
          yes: confirmFlag(t("Stop the old key", "Den alten Schlüssel beenden")),
        },
        examples: ["cld service-accounts replace-key inventory.item 42 5f0e8a7c-3a52-4b7e-9f0d-2f4f6a1c9b10 --out ./form.key --yes"],
        async run({ ctx, args, flags }) {
          const chosen = flags.expires === undefined ? undefined : endOf(ctx, flags.expires);
          const target = await findObject(ctx, args.account, 1);
          const { type, objectId, accountId } = target;
          const { key: old } = await readAccount(ctx, target);
          if (old && !flags.yes)
            throw new Error(
              t(
                "The old key stops working at once. Confirm with --yes.",
                "Der alte Schlüssel gilt sofort nicht mehr. Bestätige mit --yes.",
              ),
            );
          const ended = old?.expiresAt != null && Date.parse(old.expiresAt) <= Date.now();
          const expiresAt = chosen === undefined && (!old || ended) ? endOf(ctx, "90d") : chosen;
          const route = target.client[":objectId"][":accountId"].key;
          const { made, file } = await withKeyFile(ctx, flags.out, async () => {
            const param = { objectId, accountId };
            const answer = old
              ? accepted(
                  ctx,
                  type,
                  route[":keyId"].replace.$post({ param: { ...param, keyId: old.id }, json: expiresAt === undefined ? {} : { expiresAt } }),
                )
              : accepted(ctx, type, route.$post({ param, json: { expiresAt: expiresAt ?? null } }));
            return (await answer).json();
          });
          printKey(ctx, made, file);
        },
      }),
      command("rm", {
        summary: t("Delete a service account with its key and its access", "Dienstkonto mit Schlüssel und Zugriff löschen"),
        args: { account },
        flags: { yes: confirmFlag(t("Delete the service account", "Das Dienstkonto löschen")) },
        examples: ["cld service-accounts rm inventory.item 42 5f0e8a7c-3a52-4b7e-9f0d-2f4f6a1c9b10 --yes"],
        async run({ ctx, args, flags }) {
          if (!flags.yes)
            throw new Error(
              t(
                "The program loses all access at once. Confirm with --yes.",
                "Das Programm verliert sofort jeden Zugriff. Bestätige mit --yes.",
              ),
            );
          const { type, client, objectId, accountId } = await findObject(ctx, args.account, 1);
          await accepted(ctx, type, client[":objectId"][":accountId"].$delete({ param: { objectId, accountId } }));
          if (!printStructured(ctx, { id: accountId, deleted: true })) ctx.print(t("Service account deleted.", "Dienstkonto gelöscht."));
        },
      }),
    ],
  });
};

const module = build();
export default {
  ...module,
  help: (locale) => build(locale).help?.() ?? "",
  run: (ctx) => build(ctx.options.locale).run(ctx),
} satisfies CloudCliModule;
