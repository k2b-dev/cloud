/**
 * `cld account service-accounts` — the service accounts that the signed-in person created. The server decides everything.
 * Creating an account or a key needs a sign-in that was just confirmed in the browser, so that happens on the page.
 */
import { z } from "zod";
import {
  ListPersonServiceAccountsResponseSchema,
  PERSON_SERVICE_ACCOUNTS_PAGE,
  type PersonServiceAccount,
  PersonServiceAccountSchema,
} from "../contracts/person-service-accounts";
import { apiKeyStateMark } from "../shared/api-key-state";
import { arg, command, confirmFlag, paginationFlags } from "./commands";
import type { CloudCliContext } from "./index";
import { cliText, localizeCloudCliText } from "./locale";
import { printRows, printStructured } from "./output";

const PATH = "/api/me/service-accounts";
const PAGE_SIZE = 100;
const DeletedSchema = z.object({ deleted: z.literal(true) });

const address = (ctx: CloudCliContext, page: string) => new URL(page, ctx.options.server).href;
const pageAddress = (ctx: CloudCliContext) => address(ctx, PERSON_SERVICE_ACCOUNTS_PAGE);

/** The server said no, so nothing changed. */
class Refused extends Error {}

const refusalWords = (ctx: CloudCliContext, status: number): string => {
  if (status === 401)
    return cliText(ctx, {
      en: "You are not signed in, or your sign-in has ended. Sign in with: cld login",
      de: "Du bist nicht angemeldet, oder deine Anmeldung ist abgelaufen. Melde dich an mit: cld login",
    });
  if (status === 403)
    return cliText(ctx, {
      en: "Only you can see and change your service accounts. An API key cannot, and neither can a sign-in that may only read. Sign in as yourself with: cld login",
      de: "Deine Dienstkonten siehst und änderst nur du selbst. Ein API-Schlüssel kann es nicht, und eine Anmeldung, die nur lesen darf, auch nicht. Melde dich selbst an mit: cld login",
    });
  if (status === 404)
    return cliText(ctx, {
      en: "This service account or its API key no longer exists. Look with `cld account service-accounts list`.",
      de: "Dieses Dienstkonto oder seinen API-Schlüssel gibt es nicht mehr. Sieh nach mit `cld account service-accounts list`.",
    });
  if (status === 409)
    return cliText(ctx, {
      en: "Something changed at the same time, so this was not done. Run it again.",
      de: "Gleichzeitig hat sich etwas geändert, deshalb ist das nicht passiert. Führe es noch einmal aus.",
    });
  if (status === 429)
    return cliText(ctx, {
      en: "Too many requests. Wait a moment, then run this again.",
      de: "Zu viele Anfragen. Warte einen Moment und führe es dann noch einmal aus.",
    });
  return cliText(ctx, {
    en: `Cloud does not answer this request (${status}). Try again shortly.`,
    de: `Cloud beantwortet diese Anfrage nicht (${status}). Versuche es gleich noch einmal.`,
  });
};

const ask = async <T>(ctx: CloudCliContext, schema: z.ZodType<T>, path: string, method?: "DELETE"): Promise<T> => {
  const response = await ctx.fetch(`${PATH}${path}`, method && { method });
  if (response.ok) return schema.parse(await response.json());
  const words = refusalWords(ctx, response.status);
  throw response.status < 500 ? new Refused(words) : new Error(words);
};

const readPage = async (ctx: CloudCliContext, page: number, perPage: number) => {
  const response = await ctx.fetch(`${PATH}?page=${page}&per_page=${perPage}`);
  if (response.ok) return ListPersonServiceAccountsResponseSchema.parse(await response.json());
  if (response.status !== 404) throw new Error(refusalWords(ctx, response.status));
  // The page of the older Cloud itself.
  const keys = address(ctx, "/me/security?view=keys");
  throw new Error(
    cliText(ctx, {
      en: `This Cloud is older than your cld and has no such command. Manage your API keys on this page: ${keys}`,
      de: `Diese Cloud ist älter als dein cld und kennt diesen Befehl nicht. Verwalte deine API-Schlüssel auf dieser Seite: ${keys}`,
    }),
  );
};

/** Only a refusal says that nothing happened. Without an answer, or with a broken one, the change may be done. */
const changed = async <T>(ctx: CloudCliContext, change: () => Promise<T>): Promise<T> => {
  try {
    return await change();
  } catch (cause) {
    if (cause instanceof Refused) throw cause;
    throw new Error(
      cliText(ctx, {
        en: "No clear answer arrived. The change may have been made already. Check it with `cld account service-accounts list` before you run this again.",
        de: "Es kam keine klare Antwort. Die Änderung ist vielleicht schon gemacht. Sieh mit `cld account service-accounts list` nach, bevor du es noch einmal ausführst.",
      }),
      { cause },
    );
  }
};

const readAccount = async (ctx: CloudCliContext, id: string): Promise<PersonServiceAccount> => {
  if (!z.uuid().safeParse(id).success)
    throw new Error(
      cliText(ctx, {
        en: `"${id}" is not the ID of a service account. \`cld account service-accounts list\` shows the IDs.`,
        de: `„${id}“ ist keine ID eines Dienstkontos. \`cld account service-accounts list\` zeigt die IDs.`,
      }),
    );
  for (let page = 1; ; page++) {
    const { items, pagination } = await readPage(ctx, page, PAGE_SIZE);
    const account = items.find((item) => item.id === id.toLowerCase());
    if (account) return account;
    if (!pagination.has_next)
      throw new Error(
        cliText(ctx, {
          en: `You have no service account with the ID "${id}". \`cld account service-accounts list\` shows the IDs.`,
          de: `Du hast kein Dienstkonto mit der ID „${id}“. \`cld account service-accounts list\` zeigt die IDs.`,
        }),
      );
  }
};

export const accountServiceAccountCommands = (locale?: string) => {
  const t = (en: string, de: string) => localizeCloudCliText(locale, { en, de });
  const id = arg.required({
    valueLabel: "account-id",
    description: t("The ID of the service account, from the list", "Die ID des Dienstkontos aus der Liste"),
  });
  const hint = (ctx: CloudCliContext) =>
    t(
      `Create a service account with an API key on this page: ${pageAddress(ctx)}`,
      `Ein Dienstkonto mit einem API-Schlüssel erstellst du auf dieser Seite: ${pageAddress(ctx)}`,
    );

  return [
    command("service-accounts list", {
      summary: t("List your service accounts", "Deine Dienstkonten auflisten"),
      description: t(
        "Create an account with an API key in the browser under My account, Service accounts. Accounts that Cloud or an application looks after are not listed.",
        "Ein Konto mit einem API-Schlüssel erstellst du im Browser unter Mein Konto, Dienstkonten. Konten, um die sich Cloud oder eine Anwendung kümmert, stehen nicht in der Liste.",
      ),
      flags: paginationFlags({ maxPerPage: PAGE_SIZE }),
      async run({ ctx, flags }) {
        const result = await readPage(ctx, flags.page ?? 1, flags.perPage ?? PAGE_SIZE);
        printRows(ctx, result, result.items, [
          { key: "name", label: "NAME" },
          {
            key: "access",
            label: t("ACCESS", "ZUGRIFF"),
            value: ({ access }) =>
              access === "owner"
                ? t("everything you may do", "alles, was du darfst")
                : t("only where you add it", "nur wo du es hinzufügst"),
          },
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
          { key: "lastUsedAt", label: t("LAST USED", "ZULETZT BENUTZT"), value: ({ key }) => key?.lastUsedAt ?? "—" },
          {
            key: "status",
            label: "STATUS",
            value: ({ status }) => (status === "disabled" ? t("Disabled", "Deaktiviert") : t("Active", "Aktiv")),
          },
          { key: "id", label: "ID" },
        ]);
        if (ctx.options.output !== "text") return;
        if (result.items.some(({ status }) => status === "disabled"))
          ctx.error(
            t(
              "Disabled: an administrator disabled this account. Only an administrator can enable it again. You can delete it.",
              "Deaktiviert: Ein Administrator hat dieses Konto deaktiviert. Nur ein Administrator kann es wieder aktivieren. Löschen kannst du es.",
            ),
          );
        const { page, total_pages, has_next } = result.pagination;
        if (has_next)
          ctx.error(
            t(`Page ${page} of ${total_pages}. Use --page for the next one.`, `Seite ${page} von ${total_pages}. Mehr mit --page.`),
          );
        ctx.error(hint(ctx));
      },
    }),
    command("service-accounts remove-key", {
      summary: t(
        "Remove the API key of a service account and keep the account",
        "API-Schlüssel eines Dienstkontos entfernen, das Konto bleibt",
      ),
      description: t(
        "Nobody can sign in with this account until it gets a new key. The account keeps its access. Its mandates go on, because they do not use the key. An email that was scheduled with this key is not sent. When it is due, it goes back to the drafts, and nobody gets a message. Create the new key in the browser, on the page /me/service-accounts of this Cloud.",
        "Mit diesem Konto kann sich niemand anmelden, bis es einen neuen Schlüssel bekommt. Das Konto behält seinen Zugriff. Seine Mandate laufen weiter, weil sie den Schlüssel nicht benutzen. Eine E-Mail, die mit diesem Schlüssel geplant wurde, wird nicht gesendet. Zum geplanten Zeitpunkt kommt sie zurück in die Entwürfe, und niemand bekommt eine Nachricht. Den neuen Schlüssel erstellst du im Browser, auf der Seite /me/service-accounts dieser Cloud.",
      ),
      args: { id },
      flags: { yes: confirmFlag(t("Remove the API key", "Den API-Schlüssel entfernen")) },
      examples: ["cld account service-accounts remove-key 5f0e8a7c-3a52-4b7e-9f0d-2f4f6a1c9b10 --yes"],
      async run({ ctx, args, flags }) {
        const { id, name, key } = await readAccount(ctx, args.id);
        if (!key)
          throw new Error(
            t(`"${name}" has no API key. There is nothing to remove.`, `„${name}“ hat keinen API-Schlüssel. Es gibt nichts zu entfernen.`),
          );
        if (!flags.yes)
          throw new Error(
            t(
              `Programs that use the key of "${name}" can no longer sign in, and emails scheduled with it are not sent. Confirm with --yes.`,
              `Programme mit dem Schlüssel von „${name}“ können sich dann nicht mehr anmelden, und damit geplante E-Mails werden nicht gesendet. Bestätige mit --yes.`,
            ),
          );
        const account = await changed(ctx, () => ask(ctx, PersonServiceAccountSchema, `/${id}/keys/${key.id}`, "DELETE"));
        if (printStructured(ctx, account)) return;
        ctx.print(
          t(
            `API key of "${name}" removed. The service account keeps its access.`,
            `API-Schlüssel von „${name}“ entfernt. Das Dienstkonto behält seinen Zugriff.`,
          ),
        );
        if (account.status === "active")
          ctx.error(
            t(
              `Nobody can sign in with this account until it gets a new key. Create one on this page: ${pageAddress(ctx)}`,
              `Mit diesem Konto kann sich niemand anmelden, bis es einen neuen Schlüssel bekommt. Erstelle ihn auf dieser Seite: ${pageAddress(ctx)}`,
            ),
          );
      },
    }),
    command("service-accounts delete", {
      summary: t("Delete a service account with its API key and all its access", "Dienstkonto mit API-Schlüssel und jedem Zugriff löschen"),
      description: t(
        "This cannot be undone. The mandates of this account are deleted. An email that was scheduled with it is not sent. When it is due, it goes back to the drafts, and nobody gets a message. Histories still show the name of the account.",
        "Das lässt sich nicht rückgängig machen. Die Mandate dieses Kontos werden gelöscht. Eine E-Mail, die damit geplant wurde, wird nicht gesendet. Zum geplanten Zeitpunkt kommt sie zurück in die Entwürfe, und niemand bekommt eine Nachricht. Verläufe zeigen weiter den Namen des Kontos.",
      ),
      args: { id },
      flags: { yes: confirmFlag(t("Delete the service account", "Das Dienstkonto löschen")) },
      examples: ["cld account service-accounts delete 5f0e8a7c-3a52-4b7e-9f0d-2f4f6a1c9b10 --yes"],
      async run({ ctx, args, flags }) {
        const { id, name } = await readAccount(ctx, args.id);
        if (!flags.yes)
          throw new Error(
            t(
              `"${name}" loses its API key and all its access at once, emails scheduled with it are not sent, and this cannot be undone. Confirm with --yes.`,
              `„${name}“ verliert sofort den API-Schlüssel und jeden Zugriff, damit geplante E-Mails werden nicht gesendet, und das lässt sich nicht rückgängig machen. Bestätige mit --yes.`,
            ),
          );
        await changed(ctx, () => ask(ctx, DeletedSchema, `/${id}`, "DELETE"));
        if (!printStructured(ctx, { id, deleted: true }))
          ctx.print(t(`Service account "${name}" deleted.`, `Dienstkonto „${name}“ gelöscht.`));
      },
    }),
  ];
};
