/**
 * `cld service-accounts` — the service accounts of any object, by its type and ID or its Cloud link. Core knows where the
 * application of a type answers; every request goes straight to that application, and the server decides who may do what.
 */
import { open, unlink } from "node:fs/promises";
import { resolve } from "node:path";
import { z } from "zod";
import type { ObjectServiceAccountRoutes } from "../api/object-service-accounts";
import type { createServiceAccountOfferRoutes } from "../api/service-account-offer";
import { OBJECT_SERVICE_ACCOUNT_LEVELS, objectIdInPath } from "../contracts/object-service-accounts";
import { type CloudResourceRef, CloudResourceRefSchema } from "../contracts/resource-reference";
import { apiKeyStateMark } from "../shared/api-key-state";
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
const NAME_MAX = 120;

/** What `cld login` asks for by default, and `admin`. It names the profile in use, so no other one gets the wider sign-in. */
const signInCommand = ({ options: { profile } }: CloudCliContext): string => {
  const name = /^[\w.@-]+$/.test(profile) ? profile : `'${profile.replaceAll("'", "'\\''")}'`;
  return `cld login ${name} --scope 'openid profile email offline_access read write admin'`;
};

/** The application or the gateway answered no, so nothing changed. */
class Refused extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** The answer, or what it refuses in words that say what to do. */
const accepted = async <T extends Answer>(ctx: CloudCliContext, type: string, answer: Promise<T>): Promise<Extract<T, { ok: true }>> => {
  const response = await answer;
  if (isAccepted(response)) return response;
  throw await refusalOf(ctx, type, response);
};
const refusalOf = async (ctx: CloudCliContext, type: string, response: Answer): Promise<Error> => {
  const words = refusalWords(ctx, type, response, RefusalSchema.safeParse(await response.json().catch(() => null)).data);
  return response.status < 500 ? new Refused(words, response.status) : new Error(words);
};
/** A gateway without the application answers without JSON. */
const refusalWords = (
  ctx: CloudCliContext,
  type: string,
  { status, statusText }: Answer,
  refusal: z.infer<typeof RefusalSchema> | undefined,
): string => {
  if (!refusal || status >= 500)
    return cliText(ctx, {
      en: `The application of "${type}" does not answer at the moment. Try again shortly.`,
      de: `Die Anwendung von „${type}“ antwortet gerade nicht. Versuche es gleich noch einmal.`,
    });
  switch (refusal.code) {
    case "RESOURCE_TYPE_UNKNOWN":
      return cliText(ctx, {
        en: `No running application has the type "${type}", or you may not use it.`,
        de: `Keine laufende Anwendung hat den Typ „${type}“, oder du darfst sie nicht benutzen.`,
      });
    case "SERVICE_ACCOUNTS_NOT_OFFERED":
      return cliText(ctx, {
        en: `Objects of the type "${type}" cannot have service accounts.`,
        de: `Objekte vom Typ „${type}“ können keine Dienstkonten haben.`,
      });
    case "SERVICE_ACCOUNT_MANAGED":
      return cliText(ctx, {
        en: "Cloud or the application takes care of this service account, so it cannot be changed here.",
        de: "Um dieses Dienstkonto kümmert sich Cloud oder die Anwendung. Hier lässt es sich nicht ändern.",
      });
    case "ADMIN_SCOPE_REQUIRED":
      return cliText(ctx, {
        en: `This sign-in cannot manage service accounts, because it does not have the scope "admin". If you manage the object, sign in with: ${signInCommand(ctx)}`,
        de: `Mit dieser Anmeldung lassen sich keine Dienstkonten verwalten, weil ihr der Scope „admin“ fehlt. Wenn du das Objekt verwaltest, melde dich an mit: ${signInCommand(ctx)}`,
      });
    case "API_KEY_CANNOT_CHANGE_KEYS":
      return cliText(ctx, {
        en: `An API key cannot create, replace or delete a key, and it cannot delete a service account. It can create an account without a key: add --no-key. For everything else sign in with: ${signInCommand(ctx)}`,
        de: `Ein API-Schlüssel kann keinen Schlüssel erzeugen, ersetzen oder löschen und kein Dienstkonto löschen. Ein Konto ohne Schlüssel kann er erstellen: add --no-key. Für alles andere melde dich an mit: ${signInCommand(ctx)}`,
      });
    case "API_KEY_END_IN_PAST":
      return cliText(ctx, {
        en: 'The key would have ended already. Give --expires a later end: a number of days such as "90d", a date such as "2027-06-30", or "never".',
        de: 'Der Schlüssel wäre schon abgelaufen. Gib mit --expires ein späteres Ende an: eine Zahl von Tagen wie "90d", ein Datum wie "2027-06-30" oder "never".',
      });
    case "SERVICE_ACCOUNT_NOT_ACTIVE":
      return cliText(ctx, {
        en: "This service account is not active, so it gets no key. `cld service-accounts ls` shows its status.",
        de: "Dieses Dienstkonto ist nicht aktiv, deshalb bekommt es keinen Schlüssel. `cld service-accounts ls` zeigt seinen Status.",
      });
  }
  if (status === 401)
    return cliText(ctx, {
      en: `You are not signed in, or your sign-in has ended. Sign in with: ${signInCommand(ctx)}`,
      de: `Du bist nicht angemeldet, oder deine Anmeldung ist abgelaufen. Melde dich an mit: ${signInCommand(ctx)}`,
    });
  if (status === 409)
    return cliText(ctx, {
      en: "Something changed at the same time, so this was not done. Look with `cld service-accounts ls`, then run it again.",
      de: "Gleichzeitig hat sich etwas geändert, deshalb ist das nicht passiert. Sieh mit `cld service-accounts ls` nach und führe es dann noch einmal aus.",
    });
  if (status === 429)
    return cliText(ctx, {
      en: "Too many requests. Wait a moment, then run this again.",
      de: "Zu viele Anfragen. Warte einen Moment und führe es dann noch einmal aus.",
    });
  if (status === 403)
    return cliText(ctx, {
      en: "Only people who manage this object can see and change its service accounts.",
      de: "Nur wer dieses Objekt verwaltet, sieht und ändert seine Dienstkonten.",
    });
  if (status === 404)
    return cliText(ctx, {
      en: "This object, service account or key does not exist, or you have no access to it.",
      de: "Dieses Objekt, Dienstkonto oder diesen Schlüssel gibt es nicht, oder du hast keinen Zugriff darauf.",
    });
  return refusal.message ?? `${status} ${statusText}`.trim();
};
/**
 * Runs the request for a change. Only a refusal says that nothing happened. Without an answer, with a broken one or with
 * a failure of the server the change may be done, so the person reads `lost`. Nothing is sent a second time.
 */
const changed = async <T>(ctx: CloudCliContext, lost: { en: string; de: string }, change: () => Promise<T>): Promise<T> => {
  try {
    return await change();
  } catch (cause) {
    if (cause instanceof Refused) throw cause;
    throw new Error(cliText(ctx, lost), { cause });
  }
};
const LOST_CHANGE = {
  en: "No answer arrived. The change may have been made already. Check it with `cld service-accounts ls` before you run this again.",
  de: "Es kam keine Antwort. Die Änderung ist vielleicht schon gemacht. Sieh mit `cld service-accounts ls` nach, bevor du es noch einmal ausführst.",
};
const isAccepted = <T extends Answer>(response: T): response is Extract<T, { ok: true }> => response.ok;

const OBJECT_MISSING = {
  en: "Name the object with its type and its ID, such as inventory.item 42, or with its Cloud link.",
  de: "Nenne das Objekt mit Typ und ID, zum Beispiel inventory.item 42, oder mit seinem Cloud-Link.",
};

/** The object at the start of the arguments, as a Cloud link or as a type and an ID, and what follows it. */
const splitWords = (ctx: CloudCliContext, words: readonly string[]) => {
  const [first = "", second, ...others] = words;
  if (/^https?:\/\//i.test(first)) return { find: () => objectOfLink(ctx, first), rest: words.slice(1) };
  const object = CloudResourceRefSchema.safeParse({ type: first, id: second });
  if (!object.success) throw new Error(cliText(ctx, OBJECT_MISSING));
  return { find: async (): Promise<CloudResourceRef> => object.data, rest: others };
};

const objectOfLink = async (ctx: CloudCliContext, link: string): Promise<CloudResourceRef> => {
  const response = await ctx.fetch("/api/resources/resolve", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ url: link }),
  });
  // Only these answers say something about the link.
  if (!response.ok && response.status !== 400 && response.status !== 404) throw await refusalOf(ctx, link, response);
  if (!response.ok)
    throw new Error(
      cliText(ctx, {
        en: "Cloud does not know what this link leads to. Use the type and the ID of the object.",
        de: "Cloud weiß nicht, wohin dieser Link führt. Verwende den Typ und die ID des Objekts.",
      }),
    );
  return z.object({ ref: CloudResourceRefSchema }).parse(await response.json()).ref;
};

const idInPath = (ctx: CloudCliContext, id: string): string => {
  try {
    return objectIdInPath(id);
  } catch (cause) {
    throw new Error(
      cliText(ctx, {
        en: `An object with the ID "${id}" cannot have service accounts. Check the ID of the object.`,
        de: `Ein Objekt mit der ID „${id}“ kann keine Dienstkonten haben. Prüfe die ID des Objekts.`,
      }),
      { cause },
    );
  }
};

/** Every argument is checked before the first request: a name in place of an ID is no part of an address. */
const findObject = async (ctx: CloudCliContext, words: readonly string[], counted: 0 | 1) => {
  const { find, rest } = splitWords(ctx, words);
  if (rest.length > counted)
    throw new Error(cliText(ctx, { en: `Unexpected argument: ${rest[counted]}`, de: `Unerwartetes Argument: ${rest[counted]}` }));
  if (rest.length < counted)
    throw new Error(
      cliText(ctx, {
        en: "Name one service account by its ID after the object. `cld service-accounts ls` shows the IDs.",
        de: "Nenne nach dem Objekt genau ein Dienstkonto mit seiner ID. `cld service-accounts ls` zeigt die IDs.",
      }),
    );
  const accountId = rest[0] ?? "";
  if (counted === 1 && !z.uuid().safeParse(accountId).success)
    throw new Error(
      cliText(ctx, {
        en: `"${accountId}" is not the ID of a service account. \`cld service-accounts ls\` shows the IDs.`,
        de: `„${accountId}“ ist keine ID eines Dienstkontos. \`cld service-accounts ls\` zeigt die IDs.`,
      }),
    );
  const object = await find();
  const { path, levels } = await (
    await accepted(ctx, object.type, offerClient(ctx).types[":type"]["service-accounts"].$get({ param: { type: object.type } }))
  ).json();
  return {
    type: object.type,
    levels,
    objectId: idInPath(ctx, object.id),
    // As the server stores it. The same ID in capitals is the same account.
    accountId: accountId.toLowerCase(),
    client: objectClient(ctx, path),
  };
};
type Target = Awaited<ReturnType<typeof findObject>>;

const readPage = async (ctx: CloudCliContext, { type, client, objectId }: Target, page: number, perPage: number) =>
  (
    await accepted(ctx, type, client[":objectId"].$get({ param: { objectId }, query: { page: String(page), per_page: String(perPage) } }))
  ).json();
type Account = Awaited<ReturnType<typeof readPage>>["items"][number];

const findAccount = async (ctx: CloudCliContext, target: Target): Promise<Account | null> => {
  for (let page = 1; ; page++) {
    const { items, pagination } = await readPage(ctx, target, page, PAGE_SIZE);
    const account = items.find(({ id }) => id === target.accountId);
    if (account) return account;
    if (!pagination.has_next) return null;
  }
};
const readAccount = async (ctx: CloudCliContext, target: Target): Promise<Account> => {
  const account = await findAccount(ctx, target);
  if (account) return account;
  throw new Error(
    cliText(ctx, {
      en: `This object has no service account with the ID "${target.accountId}".`,
      de: `Dieses Objekt hat kein Dienstkonto mit der ID „${target.accountId}“.`,
    }),
  );
};

/** The name as the server takes it, so nobody reads the words of a validator. */
const nameOf = (ctx: CloudCliContext, value: string): string => {
  const name = value.trim();
  if (name && name.length <= NAME_MAX) return name;
  throw new Error(cliText(ctx, { en: `--name takes 1 to ${NAME_MAX} characters.`, de: `--name nimmt 1 bis ${NAME_MAX} Zeichen.` }));
};

/** The level as the type offers it, also before a change, so nobody reads the words of a validator. */
const levelOf = (ctx: CloudCliContext, levels: Target["levels"], wanted: Target["levels"][number] | undefined) => {
  if (wanted && levels.includes(wanted)) return wanted;
  const offered = levels.join(", ");
  throw new Error(cliText(ctx, { en: `Choose a level with --level: ${offered}`, de: `Wähle eine Stufe mit --level: ${offered}` }));
};

/** The time that `--expires` names: a number of days such as `90d`, a date, or `never`. */
const endOf = (ctx: CloudCliContext, value: string): string | null => {
  if (value === "never") return null;
  const days = /^(\d{1,5})d$/i.exec(value)?.[1];
  if (days) return new Date(Date.now() + Number(days) * DAY_MS).toISOString();
  // `Date` alone also takes "45", "6.7.2027" and "2027-02-31", and makes an end of each that nobody meant.
  if (z.iso.date().safeParse(value).success) return new Date(value).toISOString();
  throw new Error(
    cliText(ctx, {
      en: '--expires takes a number of days such as "90d", a date such as "2027-06-30", or "never".',
      de: '--expires nimmt eine Zahl von Tagen wie "90d", ein Datum wie "2027-06-30" oder "never".',
    }),
  );
};

/**
 * Runs what makes a key. With `--out` the file exists, empty and readable by this person alone, before the key does: a
 * place that cannot be written costs no key. If writing fails all the same, the key is lost, and the account stays.
 */
const withKeyFile = async <T extends { account: { id: string }; key: { token: string } | null }>(
  ctx: CloudCliContext,
  out: string | undefined,
  make: () => Promise<T>,
): Promise<{ made: T; file: string | null }> => {
  if (out === undefined) return { made: await make(), file: null };
  const file = resolve(out);
  const handle = await open(file, "wx", 0o600).catch((cause: unknown) => {
    if (cause instanceof Error && "code" in cause && cause.code === "EEXIST")
      throw new Error(cliText(ctx, { en: `The file already exists: ${file}`, de: `Die Datei gibt es schon: ${file}` }), { cause });
    throw new Error(
      cliText(ctx, {
        en: `The key file cannot be created, so nothing was changed: ${file}. Check that its directory exists and that you may write there.`,
        de: `Die Schlüsseldatei lässt sich nicht anlegen, deshalb hat sich nichts geändert: ${file}. Prüfe, ob es den Ordner gibt und ob du dort schreiben darfst.`,
      }),
      { cause },
    );
  });
  let written = false;
  try {
    const made = await make();
    if (made.key) {
      try {
        await handle.writeFile(`${made.key.token}\n`, "utf8");
        await handle.sync();
      } catch (cause) {
        const { id } = made.account;
        throw new Error(
          cliText(ctx, {
            en: `The new key could not be written to ${file}, and it cannot be shown again. The service account ${id} has it already. Replace it with \`cld service-accounts replace-key\`.`,
            de: `Der neue Schlüssel ließ sich nicht in ${file} schreiben und nicht noch einmal anzeigen. Das Dienstkonto ${id} hat ihn schon. Ersetze ihn mit \`cld service-accounts replace-key\`.`,
          }),
          { cause },
        );
      }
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
    missing: t(OBJECT_MISSING.en, OBJECT_MISSING.de),
    description: t("The object: its type and ID, or its Cloud link", "Das Objekt: Typ und ID oder sein Cloud-Link"),
  });
  const account = arg.rest({
    required: true,
    valueLabel: "type> <id> <account-id> | <link> <account-id",
    missing: t(OBJECT_MISSING.en, OBJECT_MISSING.de),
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
    ({ active: t("active", "aktiv"), disabled: t("disabled", "deaktiviert"), waiting: t("waiting for its app", "wartet auf die App") })[
      status
    ];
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
            {
              key: "keyState",
              label: t("KEY STATE", "SCHLÜSSELSTATUS"),
              value: ({ key }) => (key ? apiKeyStateMark(key.state, locale).label : "—"),
            },
            {
              key: "lastUsedAt",
              label: t("LAST USED", "ZULETZT BENUTZT"),
              value: ({ key, managedBy }) => key?.lastUsedAt ?? managedBy?.lastRunAt ?? "—",
            },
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
          const name = nameOf(ctx, flags.name ?? "");
          const key = flags.noKey ? null : { expiresAt: endOf(ctx, flags.expires ?? "90d") };
          const { type, client, objectId, levels } = await findObject(ctx, args.object, 0);
          const level = levelOf(ctx, levels, flags.level ?? (levels.length === 1 ? levels[0] : undefined));
          const lost = key
            ? {
                en: "No answer arrived. The service account may exist already. Look with `cld service-accounts ls` before you run this again. If it is there, get a key that you can see with `cld service-accounts replace-key`.",
                de: "Es kam keine Antwort. Das Dienstkonto gibt es vielleicht schon. Sieh mit `cld service-accounts ls` nach, bevor du es noch einmal ausführst. Wenn es da ist, bekommst du mit `cld service-accounts replace-key` einen Schlüssel, den du siehst.",
              }
            : LOST_CHANGE;
          const { made, file } = await withKeyFile(ctx, flags.out, () =>
            changed(ctx, lost, async () =>
              (await accepted(ctx, type, client[":objectId"].$post({ param: { objectId }, json: { name, level, key } }))).json(),
            ),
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
          const { type, client, objectId, accountId, levels } = await findObject(ctx, args.account, 1);
          const { level, name } = flags;
          if (level === undefined && name === undefined)
            throw new Error(t("Say what to change with --level or --name.", "Sag mit --level oder --name, was sich ändern soll."));
          const json = {
            ...(level === undefined ? {} : { level: levelOf(ctx, levels, level) }),
            ...(name === undefined ? {} : { name: nameOf(ctx, name) }),
          };
          printAccount(
            ctx,
            await changed(ctx, LOST_CHANGE, async () =>
              (await accepted(ctx, type, client[":objectId"][":accountId"].$patch({ param: { objectId, accountId }, json }))).json(),
            ),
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
          const { key: old, status, managedBy } = await readAccount(ctx, target);
          if (!managedBy && status !== "active")
            throw new Error(
              status === "disabled"
                ? t(
                    "An administrator has disabled this service account, so it gets no key. Only an administrator can enable it.",
                    "Die Administration hat dieses Dienstkonto deaktiviert, deshalb bekommt es keinen Schlüssel. Nur sie kann es wieder aktivieren.",
                  )
                : t(
                    "The application has not taken this service account over yet. Until then it gets no key.",
                    "Die Anwendung hat dieses Dienstkonto noch nicht übernommen. Bis dahin bekommt es keinen Schlüssel.",
                  ),
            );
          if (old && !flags.yes)
            throw new Error(
              t(
                "The old key stops working at once. Confirm with --yes.",
                "Der alte Schlüssel gilt sofort nicht mehr. Bestätige mit --yes.",
              ),
            );
          const expiresAt = chosen === undefined && (!old || old.state === "expired") ? endOf(ctx, "90d") : chosen;
          const route = target.client[":objectId"][":accountId"].key;
          const lost = old
            ? {
                en: "No answer arrived. The old key may have stopped working already. Run this once more to get a key that you can see.",
                de: "Es kam keine Antwort. Der alte Schlüssel gilt vielleicht schon nicht mehr. Führe es noch einmal aus, dann bekommst du einen Schlüssel, den du siehst.",
              }
            : {
                en: "No answer arrived. There may be a new key already that nobody has seen. Run this once more with --yes to get one that you can see.",
                de: "Es kam keine Antwort. Vielleicht gibt es schon einen neuen Schlüssel, den niemand gesehen hat. Führe es noch einmal mit --yes aus, dann bekommst du einen, den du siehst.",
              };
          const { made, file } = await withKeyFile(ctx, flags.out, () =>
            changed(ctx, lost, async () => {
              const param = { objectId, accountId };
              const answer = old
                ? accepted(
                    ctx,
                    type,
                    route[":keyId"].replace.$post({
                      param: { ...param, keyId: old.id },
                      json: expiresAt === undefined ? {} : { expiresAt },
                    }),
                  )
                : accepted(ctx, type, route.$post({ param, json: { expiresAt: expiresAt ?? null } }));
              return (await answer).json();
            }),
          );
          printKey(ctx, made, file);
        },
      }),
      command("rm", {
        summary: t("Delete a service account with its key and its access", "Dienstkonto mit Schlüssel und Zugriff löschen"),
        args: { account },
        flags: { yes: confirmFlag(t("Delete the service account", "Das Dienstkonto löschen")) },
        examples: ["cld service-accounts rm inventory.item 42 5f0e8a7c-3a52-4b7e-9f0d-2f4f6a1c9b10 --yes"],
        async run({ ctx, args, flags }) {
          const target = await findObject(ctx, args.account, 1);
          const { type, client, objectId, accountId } = target;
          if (!flags.yes)
            throw new Error(
              t(
                "The program loses all access at once. Confirm with --yes.",
                "Das Programm verliert sofort jeden Zugriff. Bestätige mit --yes.",
              ),
            );
          await readAccount(ctx, target);
          const deleted = await changed(ctx, LOST_CHANGE, async () => {
            try {
              await accepted(ctx, type, client[":objectId"][":accountId"].$delete({ param: { objectId, accountId } }));
              return true;
            } catch (cause) {
              // It was there a moment ago. When a connection breaks, Bun sends the request a second time by itself, and that
              // one finds nothing. Only the list of an object that the person still sees proves that the account is gone.
              if (cause instanceof Refused && cause.status === 404 && !(await findAccount(ctx, target))) return false;
              throw cause;
            }
          });
          const words = deleted
            ? t("Service account deleted.", "Dienstkonto gelöscht.")
            : t(
                "The service account is gone already. This command deleted it and the answer got lost, or somebody else deleted it at the same time.",
                "Das Dienstkonto ist schon gelöscht. Entweder hat es dieser Befehl gelöscht und die Antwort ging verloren, oder jemand anderes hat es gleichzeitig gelöscht.",
              );
          if (!printStructured(ctx, { id: accountId, deleted: true })) ctx.print(words);
          else if (!deleted) ctx.error(words);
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
