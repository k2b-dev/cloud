import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import {
  arg,
  type CloudCliContext,
  type CloudCliText,
  cliAmbiguityText,
  cloudResourceUrl,
  command,
  confirmFlag,
  createAccessCommands,
  defineCliCommands,
  flag,
  localizeCloudCliText,
  parseCliAddress,
  printRows,
  printStructured,
  withCloudResourcePermalink,
} from "@k2b/cloud/cli";
import type { PermissionLevel, Principal } from "@k2b/cloud/contracts";
import { principalLabel } from "@k2b/cloud/shared";
import { dates, type Paginated } from "@k2b/stdlib";
import type {
  AccessEntry,
  CalendarItem,
  ItemListResult,
  ItemTemplateDraft,
  OverlapItem,
  Space,
  SpaceAssignableUser,
  SpaceComment,
  SpaceDetail,
  SpaceItem,
  SpaceItemAttachment,
  SpaceItemLink,
  SpaceItemReaction,
  SpaceItemResourceReference,
  SpaceItemTemplate,
  SpaceTaskChecklistEntry,
  SpaceTaskDependency,
  SpaceTaskDependent,
} from "./contracts";
import { CreateItemTemplateSchema, DeadlineInputSchema, TemplateWeekdaySchema } from "./contracts";
import type { EventInvitationContext, EventInvitationDraft } from "./integration";
import { hasEscapedLineBreak } from "./lib/escaped-line-break";
import { describeTemplateDateRule, formatTemplateDate, localNow, proposeTemplateDates } from "./presentation/item-templates";
import { repetitionOf, seenSeries } from "./presentation/recurrence";
import type { RecurrenceRemoval } from "./recurrence-contracts";
import type { TaskWork } from "./work-contracts";

const SHORT_ID = /^[0-9A-Za-z]{6}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const JSON_HEADERS = { "Content-Type": "application/json" };

const withDepsPermalinks = (ctx: CloudCliContext, deps: ItemDeps) => ({
  ...deps,
  item: withCloudResourcePermalink(ctx, "spaces.item", deps.item),
  blockers: deps.blockers.map((entry) => ({ ...entry, blocker: withCloudResourcePermalink(ctx, "spaces.item", entry.blocker) })),
  blocks: {
    ...deps.blocks,
    items: deps.blocks.items.map((entry) => ({ ...entry, dependent: withCloudResourcePermalink(ctx, "spaces.item", entry.dependent) })),
  },
});

const api = (path = "") => `/api/spaces${path}`;
const itemApi = (item: Pick<SpaceItem, "id" | "spaceId">, suffix = "") =>
  api(`/${encodeURIComponent(item.spaceId)}/items/${encodeURIComponent(item.id)}${suffix}`);

const expandHome = (path: string): string => (path === "~" || path.startsWith("~/") ? join(homedir(), path.slice(1)) : path);

const isTask = (item: SpaceItem): boolean => !item.startsAt && !item.endsAt;

const withQuery = (path: string, query: Record<string, string | number | undefined>) => {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) if (value !== undefined && value !== "") params.set(key, String(value));
  const rendered = params.toString();
  return rendered ? `${path}?${rendered}` : path;
};

type ItemDeps = { item: { id: string; title: string }; blockers: SpaceTaskDependency[]; blocks: Paginated<SpaceTaskDependent> };

function spacesCommands(locale?: string) {
  const t = (text: CloudCliText) => localizeCloudCliText(locale, text);

  // ==========================
  // Requests and input
  // ==========================

  const readApi = async <T>(ctx: CloudCliContext, path: string, init?: RequestInit): Promise<T> =>
    ctx.readJson<T>(await ctx.fetch(path, init));
  const send = <T>(ctx: CloudCliContext, method: string, path: string, body?: unknown): Promise<T> =>
    readApi<T>(ctx, path, { method, headers: JSON_HEADERS, body: body === undefined ? undefined : JSON.stringify(body) });

  /** `--<field> <text>` or `--from <file|->`; undefined when neither is given. */
  const readText = async (literal: string | undefined, from: string | undefined, field: string): Promise<string | undefined> => {
    if (literal !== undefined && from !== undefined)
      throw new Error(t({ en: `Pass only one of --${field} or --from.`, de: `Übergib nur --${field} oder --from.` }));
    if (literal !== undefined) {
      if (hasEscapedLineBreak(literal))
        throw new Error(
          t({
            en: `--${field} contains "\\n" as two characters, not a line break. Pass multi-line text with --from <file|-> (for example a heredoc).`,
            de: `--${field} enthält „\\n“ als zwei Zeichen statt eines Zeilenumbruchs. Übergib mehrzeiligen Text mit --from <datei|-> (zum Beispiel per Heredoc).`,
          }),
        );
      return literal;
    }
    if (from === "-") return Bun.stdin.text();
    if (from !== undefined) return readFile(expandHome(from), "utf8");
    return undefined;
  };

  const requireText = async (literal: string | undefined, from: string | undefined, field: string): Promise<string> => {
    const value = await readText(literal, from, field);
    if (value === undefined)
      throw new Error(
        t({
          en: `Missing ${field}. Pass --${field} <text> or --from <file|->.`,
          de: `${field} fehlt. Übergib --${field} <text> oder --from <datei|->.`,
        }),
      );
    return value;
  };

  const requireYes = (yes: boolean) => {
    if (!yes) throw new Error(t({ en: "Refusing without confirmation. Pass --yes.", de: "Abgebrochen ohne Bestätigung. Übergib --yes." }));
  };

  /**
   * A YYYY-MM-DD deadline stays a calendar date. Event bounds use local midnight;
   * the end date includes its whole day. Date-times retain their existing interpretation.
   */
  const dateTime = (value: string | undefined, label: string, dateOnly: "start" | "end" | "deadline" = "start"): string | undefined => {
    if (!value) return undefined;
    const invalid = () =>
      new Error(
        t({
          en: `${label} must be an ISO datetime or a YYYY-MM-DD date.`,
          de: `${label} muss ein ISO-Zeitpunkt oder ein Datum YYYY-MM-DD sein.`,
        }),
      );
    if (DATE_ONLY.test(value)) {
      if (!DeadlineInputSchema.safeParse(value).success) throw invalid();
      if (dateOnly === "deadline") return value;
      const day = new Date(`${value}T00:00:00Z`);
      // Rejects impossible dates such as 2026-02-30, and years before 100, which stdlib's wall-clock conversion reads as 19xx.
      if (Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== value || day.getUTCFullYear() < 100) throw invalid();
      if (dateOnly === "end") day.setUTCDate(day.getUTCDate() + 1);
      const wallClock = `${day.toISOString().slice(0, 10)}T00:00`;
      const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      return dates.zonedDateTimeToInstant(wallClock, timeZone, { disambiguation: "compatible" });
    }
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) throw invalid();
    return date.toISOString();
  };

  /** Two dates make an all-day event, as in the web form; other bounds leave the flag alone. */
  const allDayRange = (startsAt?: string, endsAt?: string) => (DATE_ONLY.test(startsAt ?? "") && DATE_ONLY.test(endsAt ?? "")) || undefined;

  // ==========================
  // Addressing
  // ==========================

  const notAnItem = (raw: string) =>
    new Error(
      t({
        en: `"${raw}" is not an item address. Use an item ID or <space>:<title>.`,
        de: `„${raw}“ ist keine Eintragsadresse. Verwende eine Eintrags-ID oder <space>:<titel>.`,
      }),
    );

  /** A space: its ID or exact name, optionally followed by an empty `:`. */
  const resolveSpace = async (ctx: CloudCliContext, raw: string): Promise<Space> => {
    const address = parseCliAddress(raw);
    if (address.kind === "local" || (address.kind === "path" && address.path !== ""))
      throw new Error(
        t({
          en: `"${raw}" is not a space. Use a space ID or exact name.`,
          de: `„${raw}“ ist kein Space. Verwende eine Space-ID oder den exakten Namen.`,
        }),
      );
    const ref = address.kind === "path" ? address.container : address.ref;
    return (await readApi<{ space: Space }>(ctx, withQuery(api("/resolve"), { space: ref }))).space;
  };

  const loadSpace = (ctx: CloudCliContext, spaceId: string) => readApi<SpaceDetail>(ctx, api(`/${encodeURIComponent(spaceId)}`));

  /** An item: its ID, or `<space>:<title>` with the space by ID or exact name. */
  const resolveItem = async (ctx: CloudCliContext, raw: string): Promise<SpaceItem> => {
    const address = parseCliAddress(raw);
    if (address.kind === "ref") {
      if (!SHORT_ID.test(address.ref)) throw notAnItem(raw);
      return readApi<SpaceItem>(ctx, api(`/items/${encodeURIComponent(address.ref)}`));
    }
    if (address.kind === "local" || address.path === "") throw notAnItem(raw);
    const { item } = await readApi<{ item: SpaceItem }>(ctx, withQuery(api("/resolve"), { space: address.container, title: address.path }));
    return item;
  };

  const resolveColumnId = (space: SpaceDetail, ref: string): string => {
    const matches = space.columns.filter((column) => column.id === ref || column.name === ref);
    if (matches.length === 1) return matches[0]!.id;
    const list = space.columns.map((column) => `${column.name} (${column.id})`).join(", ");
    throw new Error(
      matches.length > 1
        ? t({
            en: `Column "${ref}" is ambiguous in ${space.name}. Use one of: ${list}`,
            de: `Die Spalte „${ref}“ ist in ${space.name} mehrdeutig. Verwende eine von: ${list}`,
          })
        : t({
            en: `Column "${ref}" was not found in ${space.name}. Columns: ${list}`,
            de: `Die Spalte „${ref}“ gibt es in ${space.name} nicht. Spalten: ${list}`,
          }),
    );
  };

  const resolveTagIds = (space: SpaceDetail, refs: string[]): string[] =>
    refs.map((ref) => {
      const matches = space.tags.filter((tag) => tag.id === ref || tag.name === ref);
      if (matches.length === 1) return matches[0]!.id;
      const list = space.tags.map((tag) => `${tag.name} (${tag.id})`).join(", ") || "-";
      throw new Error(
        t({
          en: `Tag "${ref}" does not match exactly one tag in ${space.name}. Tags: ${list}`,
          de: `Das Schlagwort „${ref}“ passt nicht zu genau einem Schlagwort in ${space.name}. Schlagwörter: ${list}`,
        }),
      );
    });

  /** A template of the space by ID or case-insensitive name; a name both kinds use needs `--kind`. */
  const resolveTemplate = (space: SpaceDetail, ref: string, kind?: "task" | "event"): SpaceItemTemplate => {
    const matches = space.templates.filter(
      (template) => (template.id === ref || template.name.toLowerCase() === ref.trim().toLowerCase()) && (!kind || template.kind === kind),
    );
    if (matches.length === 1) return matches[0]!;
    const list = space.templates.map((template) => `${template.name} (${template.kind}, ${template.id})`).join(", ") || "-";
    throw new Error(
      matches.length > 1
        ? t({
            en: `Template "${ref}" exists for tasks and events in ${space.name}. Pass --kind task or --kind event.`,
            de: `Die Vorlage „${ref}“ gibt es in ${space.name} für Aufgaben und Termine. Übergib --kind task oder --kind event.`,
          })
        : t({
            en: `Template "${ref}" was not found in ${space.name}. Templates: ${list}`,
            de: `Die Vorlage „${ref}“ gibt es in ${space.name} nicht. Vorlagen: ${list}`,
          }),
    );
  };

  const localTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
  const proposalText = (dates: string[]) => dates.map((date) => `${formatTemplateDate(date, locale)} (${date})`).join(", ") || "-";

  /** An assignee: `me`, a principal ID, a username, or a service account name with access. */
  const resolveUserId = async (ctx: CloudCliContext, spaceId: string, ref: string): Promise<string> => {
    if (ref === "me") return (await readApi<{ id: string }>(ctx, "/api/me")).id;
    if (UUID.test(ref)) return ref;
    // People and service accounts are looked up apart, so many matching people never hide an account with that name.
    const list = (kind: SpaceAssignableUser["kind"]) =>
      readApi<SpaceAssignableUser[]>(ctx, withQuery(api(`/${encodeURIComponent(spaceId)}/assignable-users`), { search: ref, kind }));
    const [people, services] = await Promise.all([list("user"), list("service_account")]);
    const person = people.find((candidate) => candidate.uid === ref);
    if (person) return person.id;
    // Only standalone and agent names are unique, so a Space API key can share a name with an agent.
    // The Space lists exact name matches first, so a shared name shows up here even when many accounts contain it.
    const accounts = services.filter((candidate) => candidate.uid.toLowerCase() === ref.toLowerCase());
    if (accounts.length > 1)
      throw new Error(
        t({
          en: `Several accounts are named "${ref}" in this space. Use the ID of the one you mean: ${accounts.map((account) => account.id).join(", ")}.`,
          de: `Mehrere Konten in diesem Space heißen „${ref}“. Verwende die ID des gemeinten Kontos: ${accounts.map((account) => account.id).join(", ")}.`,
        }),
      );
    if (accounts[0]) return accounts[0].id;
    throw new Error(
      t({
        en: `No person, agent, or service account named "${ref}" can be assigned in this space. Use me, an ID, a username, or the name of an agent or service account with access.`,
        de: `Keine Person, kein Agent und kein Dienstkonto mit dem Namen „${ref}“ kann in diesem Space zugewiesen werden. Verwende me, eine ID, einen Benutzernamen oder den Namen eines Agenten oder Dienstkontos mit Zugriff.`,
      }),
    );
  };

  const resolveUserIds = (ctx: CloudCliContext, spaceId: string, refs: string[]) =>
    Promise.all(refs.map((ref) => resolveUserId(ctx, spaceId, ref)));

  // ==========================
  // Rendering
  // ==========================

  const itemRows = (items: SpaceItem[], space?: SpaceDetail) =>
    items.map((item) => ({
      id: item.id,
      title: item.title,
      column: space?.columns.find((column) => column.id === item.columnId)?.name ?? item.columnId,
      status: item.completedAt ? "completed" : "active",
      priority: item.priority ?? "",
      deadline: item.deadline ?? "",
      assignees: item.assignees?.map((assignee) => assignee.displayName).join(", ") ?? "",
      blockers: item.activeBlockerCount || "",
    }));

  const itemColumns = [
    { key: "id", label: "ID" },
    { key: "title", label: t({ en: "TITLE", de: "TITEL" }) },
    { key: "column", label: t({ en: "COLUMN", de: "SPALTE" }) },
    { key: "status", label: "STATUS" },
    { key: "priority", label: t({ en: "PRIORITY", de: "PRIORITÄT" }) },
    { key: "deadline", label: t({ en: "DUE", de: "FÄLLIG" }) },
    { key: "assignees", label: t({ en: "ASSIGNEES", de: "ZUGEWIESEN" }) },
    { key: "blockers", label: t({ en: "BLOCKERS", de: "BLOCKER" }) },
  ];

  const printItem = (ctx: CloudCliContext, verb: CloudCliText, item: SpaceItem, created = false) => {
    if (!printStructured(ctx, withCloudResourcePermalink(ctx, "spaces.item", item)))
      ctx.print(`${t(verb)} ${item.title} (${item.id})${created ? ` ${cloudResourceUrl(ctx, { type: "spaces.item", id: item.id })}` : ""}`);
  };

  const loadDeps = async (ctx: CloudCliContext, item: SpaceItem, page = 1, perPage = 50): Promise<ItemDeps> => {
    const [blockers, blocks] = await Promise.all([
      readApi<SpaceTaskDependency[]>(ctx, itemApi(item, "/blockers")),
      readApi<Paginated<SpaceTaskDependent>>(ctx, withQuery(itemApi(item, "/blocks/page"), { page, per_page: perPage })),
    ]);
    return { item: { id: item.id, title: item.title }, blockers, blocks };
  };

  // ==========================
  // Shared flags and arguments
  // ==========================

  const itemArg = {
    item: arg.required({
      valueLabel: "item",
      description: t({ en: "Item ID or <space>:<title>", de: "Eintrags-ID oder <space>:<titel>" }),
    }),
  };
  const spaceArgDescription = t({ en: "Space ID or exact name", de: "Space-ID oder exakter Name" });
  const fromFlag = flag.string({
    valueLabel: "file|-",
    description: t({ en: "Read the text from a file, or - for stdin", de: "Text aus einer Datei lesen, - für stdin" }),
  });
  const pageFlags = {
    page: flag.int({ min: 1, description: t({ en: "Page number", de: "Seitennummer" }) }),
    perPage: flag.int({ name: "per-page", min: 1, max: 100, description: t({ en: "Entries per page", de: "Einträge pro Seite" }) }),
  };
  const yesFlag = (text: CloudCliText) => ({ yes: confirmFlag(t(text)) });
  const itemFieldFlags = {
    description: flag.string({ description: t({ en: "Description (Markdown)", de: "Beschreibung (Markdown)" }) }),
    from: fromFlag,
    deadline: flag.string({
      description: t({
        en: "Deadline: YYYY-MM-DD (all day), or ISO datetime with a time",
        de: "Frist: YYYY-MM-DD (ganztägig) oder ISO-Zeitpunkt mit Uhrzeit",
      }),
    }),
    estimateMinutes: flag.int({
      name: "estimate-minutes",
      min: 1,
      description: t({ en: "Estimated task duration in minutes", de: "Geschätzte Dauer der Aufgabe in Minuten" }),
    }),
    startsAt: flag.string({
      name: "starts-at",
      description: t({ en: "Event start (ISO or YYYY-MM-DD)", de: "Terminbeginn (ISO oder YYYY-MM-DD)" }),
    }),
    endsAt: flag.string({
      name: "ends-at",
      description: t({ en: "Event end (ISO or YYYY-MM-DD)", de: "Terminende (ISO oder YYYY-MM-DD)" }),
    }),
    priority: flag.enum(["low", "medium", "high", "urgent"], { description: t({ en: "Priority", de: "Priorität" }) }),
    tag: flag.stringList({
      description: t({ en: "Tag ID or exact name; repeatable", de: "Schlagwort-ID oder exakter Name; wiederholbar" }),
    }),
    assignee: flag.stringList({
      description: t({
        en: "Assignee: me, ID of a user, agent, or service account, username, or name of an agent or service account; repeatable",
        de: "Zuständige: me, ID einer Person, eines Agenten oder Dienstkontos, Benutzername oder Name eines Agenten oder Dienstkontos; wiederholbar",
      }),
    }),
  };

  const spaceAccessCommands = createAccessCommands({
    resourceLabel: "space",
    resourceArgLabel: "space",
    resourceArgDescription: spaceArgDescription,
    resolveResource: async (ctx, args) => {
      if (!args[0]) throw new Error(t({ en: "Missing space.", de: "Space fehlt." }));
      if (args.length > 1) throw new Error(`Unexpected arguments: ${args.slice(1).join(" ")}`);
      const space = await resolveSpace(ctx, args[0]);
      return { id: space.id, label: `${space.name} (${space.id})`, target: { type: "spaces.space", id: space.id } };
    },
    list: (ctx, space) => readApi<AccessEntry[]>(ctx, api(`/${space.id}/access`)),
    grant: (ctx, space, principal: Principal, permission: PermissionLevel) =>
      send<AccessEntry>(ctx, "POST", api(`/${space.id}/access`), { principal, permission }),
    update: async (ctx, space, accessId, permission) => {
      await send<unknown>(ctx, "PATCH", api(`/${space.id}/access/${encodeURIComponent(accessId)}`), { permission });
    },
    revoke: async (ctx, space, accessId) => {
      await readApi<unknown>(ctx, api(`/${space.id}/access/${encodeURIComponent(accessId)}`), { method: "DELETE" });
    },
    examples: {
      list: ['cld spaces access list "Roadmap"'],
      grant: [
        'cld spaces access grant "Roadmap" --user ada.lovelace --permission read',
        'cld spaces access grant "Roadmap" --group "Editors" --permission write',
        'cld spaces access grant "Roadmap" --service-account "Release agent" --permission write',
      ],
      set: ['cld spaces access set "Roadmap" --user ada.lovelace --permission admin'],
      revoke: ['cld spaces access revoke "Roadmap" --user ada.lovelace --yes'],
      searchPrincipals: [
        'cld spaces access search-principals "Editors" --kind group',
        'cld spaces access search-principals "Release agent" --kind service_account',
      ],
    },
    allowServiceAccounts: true,
  });

  const calendarRange = (start: string, end: string) => {
    const from = dateTime(start, "<start>");
    const to = dateTime(end, "<end>", "end");
    return { from: from!, to: to! };
  };

  return defineCliCommands({
    name: "spaces",
    summary: t({
      en: "List, add, and change tasks and events by ID or <space>:<title>.",
      de: "Aufgaben und Termine per ID oder <space>:<titel> auflisten, anlegen und ändern.",
    }),
    groupSummaries: {
      access: t({ en: "Manage direct access to spaces", de: "Direkten Zugriff auf Spaces verwalten" }),
      reactions: t({ en: "React to an item", de: "Auf einen Eintrag reagieren" }),
      comments: t({ en: "Discuss an item", de: "Einen Eintrag diskutieren" }),
      attachments: t({
        en: "List, upload, download, and delete task images",
        de: "Aufgabenbilder auflisten, hochladen, laden und löschen",
      }),
      checklist: t({ en: "Manage a task checklist", de: "Die Checkliste einer Aufgabe pflegen" }),
      references: t({ en: "Link Cloud resources to an item", de: "Cloud-Ressourcen mit einem Eintrag verknüpfen" }),
      links: t({ en: "External links on an item, with GitHub previews", de: "Externe Links an einem Eintrag, mit GitHub-Vorschau" }),
      invitation: t({ en: "Prepare Mail invitations for an event", de: "Mail-Einladungen für einen Termin vorbereiten" }),
      templates: t({ en: "Task and event templates of a space", de: "Aufgaben- und Terminvorlagen eines Space" }),
    },
    commands: [
      // ---------- Browse ----------
      command("ls", {
        summary: t({ en: "List spaces, or the items of one space", de: "Spaces oder die Einträge eines Space auflisten" }),
        args: { space: arg.optional({ valueLabel: "space", description: spaceArgDescription }) },
        flags: {
          q: flag.string({ description: t({ en: "Search text", de: "Suchtext" }) }),
          status: flag.enum(["active", "completed", "all"], {
            description: t({ en: "Completion state (default active)", de: "Erledigungsstand (Standard active)" }),
          }),
          type: flag.enum(["all", "task", "event"], { description: t({ en: "Item type", de: "Eintragstyp" }) }),
          mine: flag.boolean({ description: t({ en: "Only items assigned to me", de: "Nur mir zugewiesene Einträge" }) }),
          unassigned: flag.boolean({ description: t({ en: "Only unassigned items", de: "Nur Einträge ohne Zuweisung" }) }),
          assignee: flag.stringList({
            description: t({
              en: "Assignee ID of a user, agent, or service account; repeatable",
              de: "ID der zugewiesenen Person, des Agenten oder Dienstkontos; wiederholbar",
            }),
          }),
          ready: flag.boolean({ description: t({ en: "Open tasks without active blockers", de: "Offene Aufgaben ohne aktive Blocker" }) }),
          blocked: flag.boolean({ description: t({ en: "Open tasks with active blockers", de: "Offene Aufgaben mit aktiven Blockern" }) }),
          due: flag.enum(["overdue", "today", "week", "none"], { description: t({ en: "Deadline window", de: "Fristfenster" }) }),
          dueBefore: flag.string({
            name: "due-before",
            description: t({ en: "Deadline before this ISO time or date", de: "Frist vor diesem ISO-Zeitpunkt oder Datum" }),
          }),
          inactive: flag.boolean({
            description: t({ en: "Open tasks without activity for 30 days", de: "Offene Aufgaben ohne Aktivität seit 30 Tagen" }),
          }),
          priority: flag.stringList({ description: t({ en: "Priority; repeatable", de: "Priorität; wiederholbar" }) }),
          column: flag.stringList({ description: t({ en: "Column ID or name; repeatable", de: "Spalten-ID oder -Name; wiederholbar" }) }),
          tag: flag.stringList({ description: t({ en: "Tag ID or name; repeatable", de: "Schlagwort-ID oder -Name; wiederholbar" }) }),
          sort: flag.enum(["column", "priority", "deadline", "created", "updated", "title"], {
            description: t({ en: "Sort field (default updated)", de: "Sortierfeld (Standard updated)" }),
          }),
          ascending: flag.boolean({ description: t({ en: "Sort ascending", de: "Aufsteigend sortieren" }) }),
          ...pageFlags,
        },
        examples: ["cld spaces ls", 'cld spaces ls "Roadmap" --mine --due-before 2026-10-01', "cld spaces ls Space1 --ready --json"],
        async run({ ctx, args, flags }) {
          if (!args.space) {
            const query = flags.q?.toLowerCase();
            const spaces = (await readApi<Space[]>(ctx, api())).filter(
              (space) => !query || space.name.toLowerCase().includes(query) || space.description?.toLowerCase().includes(query),
            );
            printRows(
              ctx,
              spaces.map((space) => withCloudResourcePermalink(ctx, "spaces.space", space)),
              spaces,
              [
                { key: "id", label: "ID" },
                { key: "name", label: "NAME" },
                { key: "updatedAt", label: t({ en: "UPDATED", de: "GEÄNDERT" }) },
              ],
            );
            return;
          }
          if ([flags.ready, flags.blocked].filter(Boolean).length > 1 || [flags.mine, flags.unassigned].filter(Boolean).length > 1)
            throw new Error(
              t({
                en: "Pass only one of --ready or --blocked, and only one of --mine or --unassigned.",
                de: "Übergib nur eines von --ready oder --blocked und nur eines von --mine oder --unassigned.",
              }),
            );
          const openTasks = flags.ready || flags.blocked;
          if (openTasks && (flags.type === "event" || (flags.status && flags.status !== "active")))
            throw new Error(t({ en: "--ready and --blocked select open tasks.", de: "--ready und --blocked wählen offene Aufgaben." }));
          const space = await loadSpace(ctx, (await resolveSpace(ctx, args.space)).id);
          const result = await send<ItemListResult>(ctx, "POST", api(`/${space.id}/items/filter`), {
            type: openTasks ? "task" : (flags.type ?? "all"),
            status: openTasks ? "active" : (flags.status ?? "active"),
            blocked: flags.ready ? false : flags.blocked ? true : undefined,
            assignedTo: flags.mine ? "me" : flags.unassigned ? "unassigned" : "all",
            assigneeIds: flags.assignee,
            priority: flags.priority,
            columnIds: flags.column.map((ref) => resolveColumnId(space, ref)),
            tagIds: resolveTagIds(space, flags.tag),
            deadlineFilter: flags.due ?? "all",
            deadlineBefore: dateTime(flags.dueBefore, "--due-before"),
            activity: flags.inactive ? "inactive" : "all",
            search: flags.q,
            sort: flags.sort ?? "updated",
            sortDesc: !flags.ascending,
            groupBy: "none",
            page: flags.page ?? 1,
            pageSize: flags.perPage ?? 50,
          });
          printRows(
            ctx,
            { ...result, items: result.items.map((item) => withCloudResourcePermalink(ctx, "spaces.item", item)) },
            itemRows(result.items, space),
            itemColumns,
          );
          if (ctx.options.output === "text" && result.page < result.totalPages)
            ctx.error(`${t({ en: "More items", de: "Weitere Einträge" })}: --page ${result.page + 1}`);
        },
      }),
      command("show", {
        summary: t({ en: "Show an item, or a space with <space>:", de: "Einen Eintrag zeigen, oder einen Space mit <space>:" }),
        args: {
          target: arg.required({
            valueLabel: "item|space:",
            description: t({
              en: "Item ID, <space>:<title>, or <space>: for the space itself",
              de: "Eintrags-ID, <space>:<titel> oder <space>: für den Space selbst",
            }),
          }),
        },
        flags: {
          context: flag.boolean({
            description: t({
              en: "Include work state, checklist, dependencies, references, links, and a comments page",
              de: "Arbeitsstand, Checkliste, Abhängigkeiten, Verweise, Links und eine Kommentarseite einbeziehen",
            }),
          }),
          ...pageFlags,
        },
        examples: [
          'cld spaces show "Roadmap":',
          'cld spaces show "Roadmap":"Publish release notes"',
          "cld spaces show Item01 --context --json",
        ],
        async run({ ctx, args, flags }) {
          const address = parseCliAddress(args.target);
          if (address.kind === "path" && address.path === "") {
            const space = await loadSpace(ctx, (await resolveSpace(ctx, args.target)).id);
            if (!printStructured(ctx, withCloudResourcePermalink(ctx, "spaces.space", space))) {
              ctx.print(`${space.name} (${space.id})`);
              if (space.description) ctx.print(space.description);
              ctx.print(`${t({ en: "columns", de: "Spalten" })}: ${space.columns.map((c) => `${c.name} (${c.id})`).join(", ") || "-"}`);
              if (space.virtualColumns.length > 0) {
                ctx.print(
                  `${t({ en: "automatic columns", de: "automatische Spalten" })}: ${space.virtualColumns.map((virtual) => virtual.kind).join(", ")}`,
                );
              }
              ctx.print(
                `${t({ en: "tags", de: "Schlagwörter" })}: ${space.tags.map((tag) => `${tag.name} (${tag.id})`).join(", ") || "-"}`,
              );
            }
            return;
          }
          const item = await resolveItem(ctx, args.target);
          const attachments = isTask(item) ? await readApi<SpaceItemAttachment[]>(ctx, itemApi(item, "/attachments")) : undefined;
          if (flags.context) {
            const page = flags.page ?? 1;
            const perPage = flags.perPage ?? 50;
            const [comments, references, links, work, checklist, deps] = await Promise.all([
              readApi<Paginated<SpaceComment>>(ctx, withQuery(itemApi(item, "/comments/page"), { page, per_page: perPage })),
              readApi<SpaceItemResourceReference[]>(ctx, itemApi(item, "/references")),
              readApi<SpaceItemLink[]>(ctx, itemApi(item, "/links")),
              attachments ? readApi<TaskWork>(ctx, itemApi(item, "/work")) : Promise.resolve(null),
              attachments ? readApi<SpaceTaskChecklistEntry[]>(ctx, itemApi(item, "/checklist")) : Promise.resolve([]),
              attachments ? loadDeps(ctx, item, page, perPage) : Promise.resolve(null),
            ]);
            const context = {
              ...item,
              attachments,
              work,
              checklist,
              blockers: deps?.blockers ?? [],
              blocks: deps?.blocks ?? null,
              references,
              links,
              comments,
            };
            const linkedDeps = deps ? withDepsPermalinks(ctx, deps) : null;
            if (
              !printStructured(ctx, {
                ...withCloudResourcePermalink(ctx, "spaces.item", context),
                blockers: linkedDeps?.blockers ?? [],
                blocks: linkedDeps?.blocks ?? null,
                comments: {
                  ...comments,
                  items: comments.items.map((comment) => withCloudResourcePermalink(ctx, "spaces.comment", comment)),
                },
              })
            )
              ctx.print(JSON.stringify(context, null, 2));
            return;
          }
          const detail = attachments ? { ...item, attachments } : item;
          if (printStructured(ctx, withCloudResourcePermalink(ctx, "spaces.item", detail))) return;
          ctx.print(`${item.title} (${item.id})`);
          if (item.description) ctx.print(item.description);
          ctx.print(`space: ${item.spaceId}`);
          ctx.print(`status: ${item.completedAt ? "completed" : "active"}`);
          if (item.deadline) ctx.print(`${t({ en: "due", de: "fällig" })}: ${item.deadline}`);
          if (item.startsAt) ctx.print(`${t({ en: "time", de: "Zeit" })}: ${item.startsAt} – ${item.endsAt ?? ""}`);
          if (item.assignees?.length)
            ctx.print(`${t({ en: "assignees", de: "zugewiesen" })}: ${item.assignees.map((a) => a.displayName).join(", ")}`);
          if (item.reactions?.length)
            ctx.print(
              `${t({ en: "reactions", de: "Reaktionen" })}: ${item.reactions.map((r) => `${r.emoji} ${r.count}${r.own ? " *" : ""}`).join("  ")}`,
            );
          if (item.activeBlockerCount > 0) ctx.print(`${t({ en: "blocked by", de: "blockiert von" })}: ${item.activeBlockerCount}`);
          if (attachments?.length)
            ctx.print(`${t({ en: "attachments", de: "Anhänge" })}: ${attachments.map((a) => a.filename).join(", ")}`);
        },
      }),

      // ---------- Spaces ----------
      command("create", {
        summary: t({ en: "Create a space", de: "Einen Space anlegen" }),
        args: { name: arg.required({ description: t({ en: "Space name", de: "Name des Space" }) }) },
        flags: {
          description: flag.string({ description: t({ en: "Description", de: "Beschreibung" }) }),
          color: flag.string({ description: t({ en: "Color as #rrggbb", de: "Farbe als #rrggbb" }) }),
        },
        async run({ ctx, args, flags }) {
          const space = await send<Space>(ctx, "POST", api(), {
            name: args.name,
            description: flags.description,
            color: flags.color ?? "#3b82f6",
          });
          if (!printStructured(ctx, withCloudResourcePermalink(ctx, "spaces.space", space)))
            ctx.print(
              `${t({ en: "Created", de: "Angelegt" })} ${space.name} (${space.id}) ${cloudResourceUrl(ctx, { type: "spaces.space", id: space.id })}`,
            );
        },
      }),

      // ---------- Items ----------
      command("add", {
        summary: t({ en: "Add a task or event to a space", de: "Eine Aufgabe oder einen Termin zu einem Space hinzufügen" }),
        args: {
          target: arg.required({
            valueLabel: "space:title",
            description: t({ en: "<space>:<title> of the new item", de: "<space>:<titel> des neuen Eintrags" }),
          }),
        },
        flags: {
          requestKey: flag.string({
            name: "request-key",
            description: t({
              en: "Stable key for an identical retry within 24 hours",
              de: "Stabiler Schlüssel für denselben Versuch innerhalb von 24 Stunden",
            }),
          }),
          column: flag.string({
            description: t({
              en: "Column ID or exact name (default: first open column)",
              de: "Spalten-ID oder exakter Name (Standard: erste offene Spalte)",
            }),
          }),
          ...itemFieldFlags,
          template: flag.string({
            description: t({
              en: "Template name or ID; it fills every field you leave out, and the title becomes optional",
              de: "Name oder ID einer Vorlage; sie füllt jedes weggelassene Feld, der Titel wird optional",
            }),
          }),
          kind: flag.enum(["task", "event"], {
            description: t({ en: "Template kind when a name is used for both", de: "Art der Vorlage, wenn ein Name für beide gilt" }),
          }),
          date: flag.string({
            description: t({
              en: "With --template: local YYYY-MM-DD date (default: first proposal)",
              de: "Mit --template: lokales Datum YYYY-MM-DD (Standard: erster Vorschlag)",
            }),
          }),
          noDate: flag.boolean({
            name: "no-date",
            description: t({ en: "With --template: a task without due date", de: "Mit --template: eine Aufgabe ohne Fälligkeit" }),
          }),
        },
        examples: [
          'cld spaces add "Roadmap":"Publish release notes" --deadline 2026-10-20 --assignee me',
          'cld spaces add "Roadmap":"Launch review" --starts-at 2026-10-20T10:00:00Z --ends-at 2026-10-20T11:00:00Z',
          'cld spaces add "Roadmap":"Migrate the archive" --priority high --from task.md',
          'cld spaces add "Roadmap" --template "Weekly report" --date 2026-10-14',
        ],
        async run({ ctx, args, flags }) {
          const address = parseCliAddress(args.target);
          const title = address.kind === "path" ? address.path.trim() : "";
          if (!flags.template && (flags.kind || flags.date || flags.noDate))
            throw new Error(
              t({ en: "--kind, --date, and --no-date need --template.", de: "--kind, --date und --no-date brauchen --template." }),
            );
          if (address.kind === "local" || (!title && !flags.template))
            throw new Error(
              t({
                en: `"${args.target}" names no new item. Use <space>:<title>.`,
                de: `„${args.target}“ benennt keinen neuen Eintrag. Verwende <space>:<titel>.`,
              }),
            );
          const description = await readText(flags.description, flags.from, "description");
          const container = address.kind === "path" ? address.container : address.ref;
          const space = await loadSpace(ctx, (await resolveSpace(ctx, `${container}:`)).id);
          // A task without --column goes to the first open column, like spaces.task.create; an event to the first column.
          // The server returns columns in board order, and this module ships with that server.
          const columnFor = (task: boolean): string => {
            if (flags.column) return resolveColumnId(space, flags.column);
            const columnId = (task ? space.columns.find((column) => !column.isDone) : space.columns[0])?.id;
            if (columnId) return columnId;
            throw new Error(
              task
                ? t({ en: `${space.name} has no open column.`, de: `${space.name} hat keine offene Spalte.` })
                : t({ en: `${space.name} has no column.`, de: `${space.name} hat keine Spalte.` }),
            );
          };
          const requestKey = flags.requestKey ?? crypto.randomUUID();
          const explicit = {
            title: title || undefined,
            description,
            startsAt: dateTime(flags.startsAt, "--starts-at"),
            endsAt: dateTime(flags.endsAt, "--ends-at", "end"),
            allDay: allDayRange(flags.startsAt, flags.endsAt),
            deadline: dateTime(flags.deadline, "--deadline", "deadline"),
            estimatedDurationMinutes: flags.estimateMinutes,
            priority: flags.priority,
            assigneeIds: flags.assignee.length ? await resolveUserIds(ctx, space.id, flags.assignee) : undefined,
            tagIds: flags.tag.length ? resolveTagIds(space, flags.tag) : undefined,
          };
          if (!flags.template) {
            const item = await send<SpaceItem>(ctx, "POST", api(`/${space.id}/items`), {
              requestKey,
              columnId: columnFor(!explicit.startsAt),
              ...explicit,
              assigneeIds: explicit.assigneeIds ?? [],
              tagIds: explicit.tagIds ?? [],
            });
            printItem(ctx, { en: "Added", de: "Hinzugefügt" }, item, true);
            return;
          }
          if ([flags.date, flags.noDate || undefined, explicit.deadline, explicit.startsAt].filter(Boolean).length > 1)
            throw new Error(
              t({
                en: "Pass only one of --date, --no-date, --deadline, or --starts-at.",
                de: "Übergib nur eines von --date, --no-date, --deadline oder --starts-at.",
              }),
            );
          // Given times replace the template's as a whole, so half a range never mixes with the template's other end.
          if (Boolean(explicit.startsAt) !== Boolean(explicit.endsAt))
            throw new Error(
              t({
                en: "With --template, pass --starts-at and --ends-at together.",
                de: "Mit --template übergib --starts-at und --ends-at zusammen.",
              }),
            );
          const template = resolveTemplate(space, flags.template, flags.kind);
          // A given deadline or start picks the day, so the template's placeholders name the day the item gets.
          const at = explicit.deadline ?? explicit.startsAt;
          const draft = await readApi<ItemTemplateDraft>(
            ctx,
            withQuery(api(`/${space.id}/templates/${encodeURIComponent(template.id)}/draft`), {
              date: flags.date ?? (at ? (DATE_ONLY.test(at) ? at : localNow(new Date(at), localTimeZone()).date) : undefined),
              noDate: flags.noDate ? "true" : undefined,
              timeZone: localTimeZone(),
            }),
          );
          const given = Object.fromEntries(Object.entries(explicit).filter(([, value]) => value !== undefined));
          const { checklist, ...defaults } = draft.item;
          const body = {
            ...defaults,
            ...(template.kind === "task" ? { checklist } : {}),
            ...given,
            // A given range never keeps the template's all-day flag.
            ...(explicit.startsAt ? { allDay: explicit.allDay ?? false } : {}),
            columnId: columnFor(template.kind === "task"),
            requestKey,
          };
          if (!body.title)
            throw new Error(
              t({
                en: `Template "${template.name}" has no title. Use <space>:<title>.`,
                de: `Die Vorlage „${template.name}“ hat keinen Titel. Verwende <space>:<titel>.`,
              }),
            );
          const item = await send<SpaceItem>(ctx, "POST", api(`/${space.id}/items`), body);
          printItem(ctx, { en: "Added", de: "Hinzugefügt" }, item, true);
          const others = draft.proposals.filter((date) => date !== draft.date);
          if (ctx.options.output === "text" && others.length && !flags.date && !explicit.deadline && !explicit.startsAt)
            ctx.error(`${t({ en: "Other proposed dates", de: "Weitere vorgeschlagene Daten" })}: ${proposalText(others)}`);
        },
      }),
      command("templates add", {
        summary: t({
          en: "Create a task or event template (write access required)",
          de: "Eine Aufgaben- oder Terminvorlage anlegen (Schreibzugriff erforderlich)",
        }),
        args: { space: arg.required({ valueLabel: "space", description: spaceArgDescription }) },
        flags: {
          kind: flag.enum(["task", "event"], { required: true, description: t({ en: "Template kind", de: "Art der Vorlage" }) }),
          name: flag.string({
            required: true,
            description: t({ en: "Template name, unique per Space and kind", de: "Vorlagenname, eindeutig je Space und Art" }),
          }),
          title: flag.string({
            description: t({
              en: "Default title; supports {{date}}, {{weekday}}, {{week}}",
              de: "Titelvorgabe; unterstützt {{date}}, {{weekday}}, {{week}}",
            }),
          }),
          description: itemFieldFlags.description,
          icon: flag.string({
            description: t({ en: "Tabler icon class, for example ti ti-report", de: "Tabler-Icon-Klasse, zum Beispiel ti ti-report" }),
          }),
          priority: itemFieldFlags.priority,
          tag: itemFieldFlags.tag,
          checklist: flag.stringList({
            description: t({ en: "Task checklist entry; repeatable", de: "Checklistenpunkt für Aufgaben; wiederholbar" }),
          }),
          time: flag.string({
            description: t({ en: "Local due time or event start as HH:MM", de: "Lokale Fälligkeits- oder Startzeit als HH:MM" }),
          }),
          weekdays: flag.string({
            description: t({
              en: "Proposed weekdays, comma-separated: mo,tu,we,th,fr,sa,su",
              de: "Vorgeschlagene Wochentage, kommagetrennt: mo,tu,we,th,fr,sa,su",
            }),
          }),
          offsetDays: flag.int({
            name: "offset-days",
            min: 0,
            description: t({
              en: "Propose today plus this many days; excludes --weekdays",
              de: "Heute plus diese Anzahl Tage vorschlagen; schließt --weekdays aus",
            }),
          }),
          duration: flag.int({ min: 1, description: t({ en: "Event duration in minutes", de: "Termindauer in Minuten" }) }),
          allDay: flag.boolean({ name: "all-day", description: t({ en: "All-day event", de: "Ganztägiger Termin" }) }),
          location: flag.string({ description: t({ en: "Event location", de: "Terminort" }) }),
          url: flag.string({ description: t({ en: "Event URL", de: "Termin-URL" }) }),
          estimate: flag.int({ min: 1, description: t({ en: "Task estimate in minutes", de: "Aufgabenschätzung in Minuten" }) }),
        },
        examples: [
          'cld spaces templates add "Roadmap" --kind task --name "Weekly report" --title "Report {{week}}" --icon "ti ti-report" --weekdays we,th --time 16:00 --checklist "Collect numbers" --tag Backend',
          'cld spaces templates add "Roadmap" --kind event --name "Review" --offset-days 2 --time 10:00 --duration 45 --location "Room 2"',
        ],
        async run({ ctx, args, flags }) {
          if (flags.weekdays !== undefined && flags.offsetDays !== undefined)
            throw new Error(t({ en: "Pass only one of --weekdays or --offset-days.", de: "Übergib nur --weekdays oder --offset-days." }));
          const weekdays = flags.weekdays?.split(",").map((day) => TemplateWeekdaySchema.safeParse(day.trim().toUpperCase()));
          if (weekdays?.some((day) => !day.success))
            throw new Error(t({ en: "--weekdays accepts mo,tu,we,th,fr,sa,su.", de: "--weekdays akzeptiert mo,tu,we,th,fr,sa,su." }));
          const data = CreateItemTemplateSchema.safeParse({
            kind: flags.kind,
            name: flags.name,
            title: flags.title,
            description: await readText(flags.description, undefined, "description"),
            icon: flags.icon,
            priority: flags.priority,
            checklist: flags.checklist.length ? flags.checklist : undefined,
            timeOfDay: flags.time,
            dateRule: weekdays
              ? { type: "weekdays", weekdays: weekdays.flatMap((day) => (day.success ? [day.data] : [])) }
              : flags.offsetDays !== undefined
                ? { type: "offset", days: flags.offsetDays }
                : { type: "none" },
            durationMinutes: flags.duration,
            allDay: flags.allDay,
            location: flags.location,
            url: flags.url,
            estimatedDurationMinutes: flags.estimate,
          });
          if (!data.success)
            throw new Error(
              `${t({ en: "Invalid template", de: "Ungültige Vorlage" })}: ${data.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ")}`,
            );
          const space = await loadSpace(ctx, (await resolveSpace(ctx, args.space)).id);
          const template = await send<SpaceItemTemplate>(ctx, "POST", api(`/${space.id}/templates`), {
            ...data.data,
            tagIds: flags.tag.length ? resolveTagIds(space, flags.tag) : undefined,
          });
          if (!printStructured(ctx, template)) ctx.print(`${t({ en: "Created", de: "Angelegt" })} ${template.name} (${template.id})`);
        },
      }),
      command("templates ls", {
        summary: t({ en: "List the templates of a space", de: "Die Vorlagen eines Space auflisten" }),
        args: { space: arg.required({ valueLabel: "space", description: spaceArgDescription }) },
        flags: {
          kind: flag.enum(["task", "event"], {
            description: t({ en: "Only task or event templates", de: "Nur Aufgaben- oder Terminvorlagen" }),
          }),
        },
        examples: ['cld spaces templates ls "Roadmap"', 'cld spaces templates ls "Roadmap" --kind event --json'],
        async run({ ctx, args, flags }) {
          const space = await resolveSpace(ctx, args.space);
          const templates = await readApi<SpaceItemTemplate[]>(ctx, withQuery(api(`/${space.id}/templates`), { kind: flags.kind }));
          const now = new Date();
          printRows(
            ctx,
            templates,
            templates.map((template) => ({
              id: template.id,
              name: template.name,
              kind: template.kind,
              rule: describeTemplateDateRule(template, locale),
              next: proposalText(proposeTemplateDates(template, { now, timeZone: localTimeZone() })),
            })),
            [
              { key: "id", label: "ID" },
              { key: "name", label: "NAME" },
              { key: "kind", label: t({ en: "KIND", de: "ART" }) },
              { key: "rule", label: t({ en: "DATES", de: "DATEN" }) },
              { key: "next", label: t({ en: "NEXT", de: "NÄCHSTE" }) },
            ],
          );
        },
      }),
      command("templates show", {
        summary: t({ en: "Show a template and its next proposed dates", de: "Eine Vorlage mit ihren nächsten Vorschlägen zeigen" }),
        args: {
          template: arg.required({
            valueLabel: "space:template",
            description: t({ en: "<space>:<template name or ID>", de: "<space>:<Vorlagenname oder ID>" }),
          }),
        },
        flags: {
          kind: flag.enum(["task", "event"], {
            description: t({ en: "Template kind when a name is used for both", de: "Art der Vorlage, wenn ein Name für beide gilt" }),
          }),
        },
        examples: ['cld spaces templates show "Roadmap":"Weekly report"', 'cld spaces templates show "Roadmap":"Weekly report" --json'],
        async run({ ctx, args, flags }) {
          const address = parseCliAddress(args.template);
          if (address.kind !== "path" || !address.path.trim())
            throw new Error(
              t({
                en: `"${args.template}" names no template. Use <space>:<template>.`,
                de: `„${args.template}“ benennt keine Vorlage. Verwende <space>:<vorlage>.`,
              }),
            );
          const space = await loadSpace(ctx, (await resolveSpace(ctx, `${address.container}:`)).id);
          const template = resolveTemplate(space, address.path, flags.kind);
          const proposals = proposeTemplateDates(template, { now: new Date(), timeZone: localTimeZone() });
          if (printStructured(ctx, { ...template, proposals, timeZone: localTimeZone() })) return;
          ctx.print(`${template.name} (${template.id}, ${template.kind})`);
          if (template.title) ctx.print(`${t({ en: "title", de: "Titel" })}: ${template.title}`);
          if (template.description) ctx.print(template.description);
          ctx.print(`${t({ en: "dates", de: "Daten" })}: ${describeTemplateDateRule(template, locale)}`);
          ctx.print(`${t({ en: "next", de: "nächste" })}: ${proposalText(proposals)}`);
          if (template.priority) ctx.print(`${t({ en: "priority", de: "Priorität" })}: ${template.priority}`);
          if (template.tags.length)
            ctx.print(`${t({ en: "tags", de: "Schlagwörter" })}: ${template.tags.map((tag) => tag.name).join(", ")}`);
          const people = [
            ...template.assignees.map((assignee) => assignee.displayName),
            ...(template.assignCreator ? [t({ en: "the creator", de: "wer anlegt" })] : []),
          ];
          if (people.length) ctx.print(`${t({ en: "assignees", de: "zugewiesen" })}: ${people.join(", ")}`);
          if (template.checklist.length) ctx.print(`${t({ en: "checklist", de: "Checkliste" })}: ${template.checklist.join(" · ")}`);
          if (template.location) ctx.print(`${t({ en: "location", de: "Ort" })}: ${template.location}`);
        },
      }),
      command("set", {
        summary: t({
          en: "Change item fields; release an active claim before removing its holder from assignees (409)",
          de: "Eintragsfelder ändern; vor dem Entfernen der arbeitenden Person ihre aktive Übernahme freigeben (409)",
        }),
        args: itemArg,
        flags: {
          expectedTitle: flag.string({
            name: "expected-title",
            description: t({
              en: "Previously read title; defaults to the title resolved before the write",
              de: "Zuvor gelesener Titel; Vorgabe ist der vor dem Schreiben gelesene Titel",
            }),
          }),
          expectedRecurrence: flag.string({
            name: "expected-recurrence",
            valueLabel: "rule",
            description: t({
              en: "With new times: previously read recurrence.rrule, or none; defaults to the one read before the write",
              de: "Mit neuen Zeiten: zuvor gelesene recurrence.rrule oder none; Vorgabe ist die vor dem Schreiben gelesene",
            }),
          }),
          addAssignee: flag.stringList({
            name: "add-assignee",
            description: t({
              en: "Add a person, agent, or service account without replacing others",
              de: "Person, Agent oder Dienstkonto hinzufügen, andere bleiben zugewiesen",
            }),
          }),
          removeAssignee: flag.stringList({
            name: "remove-assignee",
            description: t({
              en: "Remove only this person, agent, or service account",
              de: "Nur diese Person, diesen Agenten oder dieses Dienstkonto entfernen",
            }),
          }),
          title: flag.string({ description: t({ en: "Title", de: "Titel" }) }),
          ...itemFieldFlags,
          clearEstimate: flag.boolean({ name: "clear-estimate", description: t({ en: "Remove the estimate", de: "Schätzung entfernen" }) }),
          clearAssignees: flag.boolean({
            name: "clear-assignees",
            description: t({
              en: "Remove all assignees; release an active claim first (409)",
              de: "Alle Zuweisungen entfernen; eine aktive Übernahme zuerst freigeben (409)",
            }),
          }),
          clearTags: flag.boolean({ name: "clear-tags", description: t({ en: "Remove all tags", de: "Alle Schlagwörter entfernen" }) }),
        },
        examples: [
          'cld spaces set "Roadmap":"Publish release notes" --priority high --from notes.md',
          "cld spaces set Item01 --clear-tags",
        ],
        async run({ ctx, args, flags }) {
          if ((flags.assignee.length && flags.clearAssignees) || (flags.tag.length && flags.clearTags))
            throw new Error(
              t({
                en: "Pass either new values or the matching --clear flag, not both.",
                de: "Übergib entweder neue Werte oder das passende --clear-Flag, nicht beides.",
              }),
            );
          const description = await readText(flags.description, flags.from, "description");
          const item = await resolveItem(ctx, args.item);
          const space = flags.tag.length ? await loadSpace(ctx, item.spaceId) : null;
          const body: Record<string, unknown> = {
            title: flags.title,
            expectedTitle: flags.title !== undefined ? (flags.expectedTitle ?? item.title) : undefined,
            description,
            startsAt: dateTime(flags.startsAt, "--starts-at"),
            endsAt: dateTime(flags.endsAt, "--ends-at", "end"),
            allDay: allDayRange(flags.startsAt, flags.endsAt),
            // New times move a whole series.
            expectedRecurrence:
              flags.startsAt === undefined && flags.endsAt === undefined
                ? undefined
                : flags.expectedRecurrence === undefined
                  ? item.recurrence
                  : flags.expectedRecurrence === "none"
                    ? null
                    : { rrule: flags.expectedRecurrence },
            deadline: dateTime(flags.deadline, "--deadline", "deadline"),
            estimatedDurationMinutes: flags.clearEstimate ? null : flags.estimateMinutes,
            priority: flags.priority,
          };
          if (flags.addAssignee.length || flags.removeAssignee.length) {
            if (flags.assignee.length || flags.clearAssignees)
              throw new Error(
                t({ en: "Do not mix assignee replacement and deltas.", de: "Zuweisungen entweder ersetzen oder einzeln ändern." }),
              );
            body.addAssigneeIds = await resolveUserIds(ctx, item.spaceId, flags.addAssignee);
            body.removeAssigneeIds = await resolveUserIds(ctx, item.spaceId, flags.removeAssignee);
          }
          if (flags.assignee.length || flags.clearAssignees) body.assigneeIds = await resolveUserIds(ctx, item.spaceId, flags.assignee);
          if (flags.tag.length || flags.clearTags) body.tagIds = space ? resolveTagIds(space, flags.tag) : [];
          const changes = Object.fromEntries(Object.entries(body).filter(([, value]) => value !== undefined));
          if (Object.keys(changes).length === 0) throw new Error(t({ en: "Nothing to change.", de: "Nichts zu ändern." }));
          printItem(ctx, { en: "Updated", de: "Aktualisiert" }, await send<SpaceItem>(ctx, "PATCH", itemApi(item), changes));
        },
      }),
      command("mv", {
        summary: t({
          en: "Move an item to another column of its space",
          de: "Einen Eintrag in eine andere Spalte seines Space verschieben",
        }),
        args: {
          ...itemArg,
          column: arg.required({ description: t({ en: "Column ID or exact name", de: "Spalten-ID oder exakter Name" }) }),
        },
        examples: ['cld spaces mv "Roadmap":"Publish release notes" "In progress"'],
        async run({ ctx, args }) {
          const item = await resolveItem(ctx, args.item);
          const columnId = resolveColumnId(await loadSpace(ctx, item.spaceId), args.column);
          printItem(ctx, { en: "Moved", de: "Verschoben" }, await send<SpaceItem>(ctx, "PATCH", itemApi(item), { columnId }));
        },
      }),
      command("rm", {
        summary: t({ en: "Delete an item", de: "Einen Eintrag löschen" }),
        args: itemArg,
        flags: {
          ...yesFlag({ en: "Confirm the deletion", de: "Löschen bestätigen" }),
          occurrence: flag.string({
            valueLabel: "time",
            description: t({
              en: "Delete only this event of a series: its time in the series (ISO)",
              de: "Nur diesen Termin einer Serie löschen: seine Zeit in der Serie (ISO)",
            }),
          }),
          following: flag.boolean({
            description: t({
              en: "With --occurrence, also delete all following events",
              de: "Mit --occurrence auch alle folgenden Termine löschen",
            }),
          }),
          expectedRecurrence: flag.string({
            name: "expected-recurrence",
            valueLabel: "rule",
            description: t({
              en: "With --occurrence: previously read recurrence.rrule of the series; defaults to the one read before the write",
              de: "Mit --occurrence: zuvor gelesene recurrence.rrule der Serie; Vorgabe ist die vor dem Schreiben gelesene",
            }),
          }),
          expectedStart: flag.string({
            name: "expected-start",
            valueLabel: "time",
            description: t({
              en: "With --occurrence: previously read recurrence.dtstart of the series (ISO); defaults to the one read before the write",
              de: "Mit --occurrence: zuvor gelesenes recurrence.dtstart der Serie (ISO); Vorgabe ist das vor dem Schreiben gelesene",
            }),
          }),
        },
        async run({ ctx, args, flags }) {
          const { occurrence, following, yes } = flags;
          if (following && !occurrence)
            throw new Error(t({ en: "--following needs --occurrence.", de: "--following braucht --occurrence." }));
          if ((flags.expectedRecurrence !== undefined || flags.expectedStart !== undefined) && !occurrence)
            throw new Error(
              t({
                en: "--expected-recurrence and --expected-start need --occurrence.",
                de: "--expected-recurrence und --expected-start brauchen --occurrence.",
              }),
            );
          if (flags.expectedStart !== undefined && Number.isNaN(Date.parse(flags.expectedStart)))
            throw new Error(t({ en: "--expected-start needs a date and time.", de: "--expected-start braucht Datum und Uhrzeit." }));
          if (occurrence && Number.isNaN(Date.parse(occurrence)))
            throw new Error(t({ en: "--occurrence needs a date and time.", de: "--occurrence braucht Datum und Uhrzeit." }));
          const item = await resolveItem(ctx, args.item);
          // What goes away, for the question and the answer alike.
          // A changed event has a title of its own, which is not the name of its series.
          const what = occurrence
            ? following
              ? t({ en: "all events of the series from this one on:", de: "alle Termine der Serie ab diesem:" })
              : t({ en: "one event of the series", de: "einen Termin der Serie" })
            : item.recurrence
              ? t({
                  en: "the series with all its events, also changed ones,",
                  de: "die Serie mit allen Terminen, auch geänderten,",
                })
              : item.recurringEventId
                ? t({ en: "only one event of a series:", de: "nur einen Termin einer Serie:" })
                : null;
          if (!yes)
            throw new Error(
              what
                ? t({
                    en: `Refusing without confirmation. This deletes ${what} "${item.title}". Pass --yes.`,
                    de: `Abgebrochen ohne Bestätigung. Das löscht ${what} „${item.title}“. Übergib --yes.`,
                  })
                : t({ en: "Refusing without confirmation. Pass --yes.", de: "Abgebrochen ohne Bestätigung. Übergib --yes." }),
            );
          if (occurrence) {
            // A changed event of the series names the series and its own original time.
            const seriesId = item.recurringEventId ?? item.id;
            if (item.recurringEventId && Date.parse(item.recurrenceId ?? "") !== Date.parse(occurrence))
              throw new Error(
                t({
                  en: `This changed event has the time ${item.recurrenceId} in its series.`,
                  de: `Dieser geänderte Termin hat in seiner Serie die Zeit ${item.recurrenceId}.`,
                }),
              );
            const series = item.recurringEventId ? await readApi<SpaceItem>(ctx, api(`/items/${encodeURIComponent(seriesId)}`)) : item;
            const rrule = flags.expectedRecurrence ?? series.recurrence?.rrule;
            const start = flags.expectedStart === undefined ? undefined : new Date(flags.expectedStart).toISOString();
            const removal = await send<RecurrenceRemoval>(ctx, "POST", itemApi({ ...item, id: seriesId }, "/recurrence/remove"), {
              recurrenceId: new Date(occurrence).toISOString(),
              scope: following ? "following" : "this",
              // The deleted dates only say something about the series they were read with.
              expectedRecurrence:
                rrule === undefined
                  ? undefined
                  : flags.expectedRecurrence === undefined && start === undefined
                    ? seenSeries(repetitionOf(series))
                    : { rrule, dtstart: start },
            });
            if (printStructured(ctx, { ...removal, series: { id: seriesId, spaceId: item.spaceId, title: item.title } })) return;
            ctx.print(
              !removal.removed
                ? t({ en: "Nothing changed: already deleted.", de: "Nichts geändert: schon gelöscht." })
                : removal.seriesDeleted
                  ? `${t({ en: "Deleted the series with all its events:", de: "Serie mit allen Terminen gelöscht:" })} ${item.title}`
                  : `${t({ en: "Deleted", de: "Gelöscht:" })} ${what} "${item.title}"`,
            );
            return;
          }
          await readApi<unknown>(ctx, itemApi(item), { method: "DELETE" });
          if (!printStructured(ctx, { deleted: { id: item.id, spaceId: item.spaceId, title: item.title } }))
            ctx.print(
              what
                ? `${t({ en: "Deleted", de: "Gelöscht:" })} ${what} "${item.title}" (${item.id})`
                : `${t({ en: "Deleted", de: "Gelöscht" })} ${item.title} (${item.id})`,
            );
        },
      }),

      // ---------- Quick actions ----------
      ...(["done", "reopen"] as const).map((action) =>
        command(action, {
          summary:
            action === "done"
              ? t({ en: "Complete an item, optionally with a result", de: "Einen Eintrag erledigen, optional mit Ergebnis" })
              : t({ en: "Reopen a completed item", de: "Einen erledigten Eintrag wieder öffnen" }),
          args: itemArg,
          flags:
            action === "done"
              ? {
                  result: flag.string({ description: t({ en: "Result with verification", de: "Ergebnis mit Nachweis" }) }),
                  from: fromFlag,
                  commit: flag.string({ description: t({ en: "Commit SHA; needs a result", de: "Commit-SHA; braucht ein Ergebnis" }) }),
                  claimId: flag.string({ name: "claim-id", description: t({ en: "Current claim ID", de: "Aktuelle Übernahme-ID" }) }),
                  force: flag.boolean({
                    description: t({
                      en: "Take over the claim given with --claim-id from another worker",
                      de: "Die mit --claim-id angegebene Übernahme einer anderen Person übernehmen",
                    }),
                  }),
                }
              : {},
          async run({ ctx, args, flags }) {
            const done = flags as { result?: string; from?: string; commit?: string; claimId?: string; force?: boolean };
            const result = await readText(done.result, done.from, "result");
            const item = await resolveItem(ctx, args.item);
            const updated = await send<SpaceItem>(ctx, "POST", itemApi(item, "/completed"), {
              completed: action === "done",
              result,
              commit: done.commit,
              claimId: done.claimId,
              ...(done.force ? { force: true } : {}),
            });
            printItem(ctx, action === "done" ? { en: "Completed", de: "Erledigt" } : { en: "Reopened", de: "Wieder geöffnet" }, updated);
          },
        }),
      ),
      command("assign", {
        summary: t({
          en: "Assign to one person, agent, service account, or nobody; release an active claim before removing its holder (409)",
          de: "Einer Person, einem Agenten, einem Dienstkonto oder niemandem zuweisen; vor dem Entfernen die aktive Übernahme freigeben (409)",
        }),
        args: {
          ...itemArg,
          user: arg.required({
            valueLabel: "user|me|none",
            description: t({
              en: "me, none, the ID of a user, agent, or service account, a username, or the name of an agent or service account",
              de: "me, none, die ID einer Person, eines Agenten oder Dienstkontos, ein Benutzername oder der Name eines Agenten oder Dienstkontos",
            }),
          }),
        },
        examples: ['cld spaces assign "Roadmap":"Publish release notes" me', "cld spaces assign Item01 none"],
        async run({ ctx, args }) {
          const item = await resolveItem(ctx, args.item);
          const assigneeIds = args.user === "none" ? [] : [await resolveUserId(ctx, item.spaceId, args.user)];
          printItem(ctx, { en: "Assigned", de: "Zugewiesen" }, await send<SpaceItem>(ctx, "PATCH", itemApi(item), { assigneeIds }));
        },
      }),
      command("due", {
        summary: t({ en: "Set or clear an item deadline", de: "Die Frist eines Eintrags setzen oder entfernen" }),
        args: {
          ...itemArg,
          date: arg.required({
            valueLabel: "date|none",
            description: t({
              en: "YYYY-MM-DD (all day), ISO datetime with a time, or none",
              de: "YYYY-MM-DD (ganztägig), ISO-Zeitpunkt mit Uhrzeit oder none",
            }),
          }),
        },
        examples: ['cld spaces due "Roadmap":"Publish release notes" 2026-10-20', "cld spaces due Item01 none"],
        async run({ ctx, args }) {
          const item = await resolveItem(ctx, args.item);
          const deadline = args.date === "none" ? null : dateTime(args.date, "<date>", "deadline");
          printItem(ctx, { en: "Updated", de: "Aktualisiert" }, await send<SpaceItem>(ctx, "PATCH", itemApi(item), { deadline }));
        },
      }),
      command("deps", {
        summary: t({
          en: "Show what blocks a task and what it blocks; --add or --rm a blocker",
          de: "Zeigen, was eine Aufgabe blockiert und was sie blockiert; Blocker mit --add oder --rm ändern",
        }),
        args: itemArg,
        flags: {
          add: flag.string({
            valueLabel: "item",
            description: t({ en: "Task that must be done first", de: "Aufgabe, die zuerst erledigt sein muss" }),
          }),
          rm: flag.string({ valueLabel: "item", description: t({ en: "Blocker to remove", de: "Zu entfernender Blocker" }) }),
          ...pageFlags,
        },
        examples: ['cld spaces deps "Roadmap":"Publish release notes" --add "Roadmap":"Approve release"', "cld spaces deps Item01 --json"],
        async run({ ctx, args, flags }) {
          const item = await resolveItem(ctx, args.item);
          if (flags.add) {
            const blocker = await resolveItem(ctx, flags.add);
            await send<SpaceTaskDependency>(ctx, "POST", itemApi(item, "/blockers"), { blockerItemId: blocker.id });
          }
          if (flags.rm) {
            const blocker = await resolveItem(ctx, flags.rm);
            await send<unknown>(ctx, "DELETE", itemApi(item, "/blockers"), { blockerItemId: blocker.id });
          }
          const deps = await loadDeps(ctx, item, flags.page, flags.perPage);
          if (printStructured(ctx, withDepsPermalinks(ctx, deps))) return;
          const status = (entry: { completedAt: string | null }) => (entry.completedAt ? "completed" : "active");
          ctx.table(
            [
              ...deps.blockers.map((entry) => ({
                relation: "blocked by",
                title: entry.blocker.title,
                status: status(entry.blocker),
                id: entry.blocker.id,
              })),
              ...deps.blocks.items.map((entry) => ({
                relation: "blocks",
                title: entry.dependent.title,
                status: status(entry.dependent),
                id: entry.dependent.id,
              })),
            ],
            [
              { key: "relation", label: t({ en: "RELATION", de: "BEZIEHUNG" }) },
              { key: "title", label: t({ en: "TITLE", de: "TITEL" }) },
              { key: "status", label: "STATUS" },
              { key: "id", label: "ID" },
            ],
          );
          if (deps.blocks.hasNext)
            ctx.error(`${t({ en: "More blocked tasks", de: "Weitere blockierte Aufgaben" })}: --page ${deps.blocks.page + 1}`);
        },
      }),

      // ---------- Comments ----------
      command("comments list", {
        summary: t({ en: "List item comments", de: "Kommentare eines Eintrags auflisten" }),
        args: itemArg,
        flags: pageFlags,
        async run({ ctx, args, flags }) {
          const item = await resolveItem(ctx, args.item);
          const page = await readApi<Paginated<SpaceComment>>(
            ctx,
            withQuery(itemApi(item, "/comments/page"), { page: flags.page, per_page: flags.perPage }),
          );
          printRows(
            ctx,
            { ...page, items: page.items.map((comment) => withCloudResourcePermalink(ctx, "spaces.comment", comment)) },
            page.items.map((comment) => ({
              id: comment.id,
              author: principalLabel({ principal: { type: "user", userId: comment.userId ?? "" }, displayName: comment.userName }, locale),
              content: comment.content.replace(/\s+/g, " ").slice(0, 80),
              createdAt: comment.createdAt,
            })),
            [
              { key: "id", label: "ID" },
              { key: "author", label: t({ en: "AUTHOR", de: "AUTOR" }) },
              { key: "content", label: t({ en: "CONTENT", de: "INHALT" }) },
              { key: "createdAt", label: t({ en: "CREATED", de: "ERSTELLT" }) },
            ],
          );
          if (ctx.options.output === "text" && page.hasNext)
            ctx.error(`${t({ en: "More comments", de: "Weitere Kommentare" })}: --page ${page.page + 1}`);
        },
      }),
      command("reactions add", {
        summary: t({ en: "Add your reaction to an item", de: "Deine Reaktion zu einem Eintrag hinzufügen" }),
        args: { ...itemArg, emoji: arg.required({ description: t({ en: "One emoji", de: "Ein Emoji" }) }) },
        async run({ ctx, args }) {
          const item = await resolveItem(ctx, args.item);
          const result = await readApi<{ reactions: SpaceItemReaction[] }>(
            ctx,
            itemApi(item, `/reactions/${encodeURIComponent(args.emoji)}`),
            { method: "PUT" },
          );
          if (!printStructured(ctx, result))
            ctx.print(result.reactions.map((r) => `${r.emoji} ${r.count}${r.own ? " *" : ""}`).join("  ") || "-");
        },
      }),
      command("reactions remove", {
        summary: t({ en: "Remove your reaction from an item", de: "Deine Reaktion von einem Eintrag entfernen" }),
        args: { ...itemArg, emoji: arg.required({ description: t({ en: "One emoji", de: "Ein Emoji" }) }) },
        async run({ ctx, args }) {
          const item = await resolveItem(ctx, args.item);
          const result = await readApi<{ reactions: SpaceItemReaction[] }>(
            ctx,
            itemApi(item, `/reactions/${encodeURIComponent(args.emoji)}`),
            { method: "DELETE" },
          );
          if (!printStructured(ctx, result))
            ctx.print(result.reactions.map((r) => `${r.emoji} ${r.count}${r.own ? " *" : ""}`).join("  ") || "-");
        },
      }),
      command("comments add", {
        summary: t({ en: "Comment on an item", de: "Einen Eintrag kommentieren" }),
        args: itemArg,
        flags: { content: flag.string({ description: t({ en: "Comment text", de: "Kommentartext" }) }), from: fromFlag },
        async run({ ctx, args, flags }) {
          const content = await requireText(flags.content, flags.from, "content");
          const item = await resolveItem(ctx, args.item);
          const comment = await send<SpaceComment>(ctx, "POST", itemApi(item, "/comments"), { content });
          if (!printStructured(ctx, withCloudResourcePermalink(ctx, "spaces.comment", comment)))
            ctx.print(
              `${t({ en: "Added comment", de: "Kommentar hinzugefügt" })} ${comment.id} ${cloudResourceUrl(ctx, { type: "spaces.comment", id: comment.id })}`,
            );
        },
      }),
      command("comments update", {
        summary: t({ en: "Change your comment", de: "Eigenen Kommentar ändern" }),
        args: { ...itemArg, comment: arg.required({ description: t({ en: "Comment ID", de: "Kommentar-ID" }) }) },
        flags: { content: flag.string({ description: t({ en: "Comment text", de: "Kommentartext" }) }), from: fromFlag },
        async run({ ctx, args, flags }) {
          const content = await requireText(flags.content, flags.from, "content");
          const item = await resolveItem(ctx, args.item);
          const comment = await send<SpaceComment>(ctx, "PATCH", itemApi(item, `/comments/${encodeURIComponent(args.comment)}`), {
            content,
          });
          if (!printStructured(ctx, withCloudResourcePermalink(ctx, "spaces.comment", comment)))
            ctx.print(`${t({ en: "Updated comment", de: "Kommentar aktualisiert" })} ${comment.id}`);
        },
      }),
      command("comments delete", {
        summary: t({ en: "Delete a comment", de: "Einen Kommentar löschen" }),
        args: { ...itemArg, comment: arg.required({ description: t({ en: "Comment ID", de: "Kommentar-ID" }) }) },
        flags: yesFlag({ en: "Confirm the deletion", de: "Löschen bestätigen" }),
        async run({ ctx, args, flags }) {
          requireYes(flags.yes);
          const item = await resolveItem(ctx, args.item);
          await readApi<unknown>(ctx, itemApi(item, `/comments/${encodeURIComponent(args.comment)}`), { method: "DELETE" });
          if (!printStructured(ctx, { deleted: { id: args.comment, itemId: item.id } }))
            ctx.print(`${t({ en: "Deleted comment", de: "Kommentar gelöscht" })} ${args.comment}`);
        },
      }),

      // ---------- Attachments ----------
      command("attachments list", {
        summary: t({ en: "List task attachments", de: "Anhänge einer Aufgabe auflisten" }),
        args: itemArg,
        async run({ ctx, args }) {
          const item = await resolveItem(ctx, args.item);
          const attachments = await readApi<SpaceItemAttachment[]>(ctx, itemApi(item, "/attachments"));
          printRows(ctx, attachments, attachments, [
            { key: "id", label: "ID" },
            { key: "filename", label: t({ en: "FILE", de: "DATEI" }) },
            { key: "mimeType", label: t({ en: "TYPE", de: "TYP" }) },
            { key: "sizeBytes", label: "BYTES" },
            { key: "createdAt", label: t({ en: "CREATED", de: "ERSTELLT" }) },
          ]);
        },
      }),
      command("attachments add", {
        summary: t({ en: "Upload an image to a task", de: "Ein Bild zu einer Aufgabe hochladen" }),
        args: { ...itemArg, file: arg.required({ description: t({ en: "Local image file", de: "Lokale Bilddatei" }) }) },
        async run({ ctx, args }) {
          const path = expandHome(args.file);
          const file = Bun.file(path);
          if (!(await file.exists()))
            throw new Error(t({ en: `File "${args.file}" was not found.`, de: `Datei „${args.file}“ nicht gefunden.` }));
          const item = await resolveItem(ctx, args.item);
          const form = new FormData();
          form.set("file", file, basename(path));
          const attachment = await readApi<SpaceItemAttachment>(ctx, itemApi(item, "/attachments"), { method: "POST", body: form });
          if (!printStructured(ctx, attachment))
            ctx.print(`${t({ en: "Added", de: "Hinzugefügt" })} ${attachment.filename} (${attachment.id}) → ${item.title}`);
        },
      }),
      command("attachments download", {
        summary: t({ en: "Download a task attachment", de: "Einen Aufgabenanhang herunterladen" }),
        args: {
          ...itemArg,
          attachment: arg.required({ description: t({ en: "Attachment ID or file name", de: "Anhang-ID oder Dateiname" }) }),
        },
        flags: {
          out: flag.string({
            description: t({ en: "Destination file (default: its file name)", de: "Zieldatei (Standard: ihr Dateiname)" }),
          }),
        },
        async run({ ctx, args, flags }) {
          const item = await resolveItem(ctx, args.item);
          const attachment = await resolveAttachment(ctx, item, args.attachment);
          const response = await ctx.fetch(itemApi(item, `/attachments/${encodeURIComponent(attachment.id)}/content?download=true`));
          if (!response.ok) throw new Error(`${response.status} ${await response.text()}`);
          const out = expandHome(flags.out ?? attachment.filename);
          await Bun.write(out, response);
          if (!printStructured(ctx, { attachment, out }))
            ctx.print(`${t({ en: "Saved", de: "Gespeichert" })} ${attachment.filename} → ${out}`);
        },
      }),
      command("attachments delete", {
        summary: t({ en: "Delete a task attachment", de: "Einen Aufgabenanhang löschen" }),
        args: {
          ...itemArg,
          attachment: arg.required({ description: t({ en: "Attachment ID or file name", de: "Anhang-ID oder Dateiname" }) }),
        },
        flags: yesFlag({ en: "Confirm the deletion", de: "Löschen bestätigen" }),
        async run({ ctx, args, flags }) {
          requireYes(flags.yes);
          const item = await resolveItem(ctx, args.item);
          const attachment = await resolveAttachment(ctx, item, args.attachment);
          await readApi<unknown>(ctx, itemApi(item, `/attachments/${encodeURIComponent(attachment.id)}`), { method: "DELETE" });
          if (!printStructured(ctx, { deleted: attachment })) ctx.print(`${t({ en: "Deleted", de: "Gelöscht" })} ${attachment.filename}`);
        },
      }),

      // ---------- Agent work ----------
      command("work", {
        summary: t({ en: "Read the current claim, progress, and result", de: "Aktuelle Übernahme, Fortschritt und Ergebnis lesen" }),
        args: itemArg,
        async run({ ctx, args }) {
          const work = await readApi<TaskWork>(ctx, itemApi(await resolveItem(ctx, args.item), "/work"));
          if (!printStructured(ctx, work)) ctx.print(JSON.stringify(work, null, 2));
        },
      }),
      command("claim", {
        summary: t({
          en: "Claim an open, unblocked task; also assigns you as a person, agent, or service account, except with a personal API key",
          de: "Eine offene, unblockierte Aufgabe übernehmen; weist dich als Person, Agent oder Dienstkonto zu, außer mit einem persönlichen API Key",
        }),
        args: itemArg,
        flags: {
          claimId: flag.string({
            name: "claim-id",
            required: true,
            description: t({ en: "Worker-generated UUID", de: "Vom Worker erzeugte UUID" }),
          }),
        },
        async run({ ctx, args, flags }) {
          const work = await send<TaskWork>(ctx, "POST", itemApi(await resolveItem(ctx, args.item), "/claim"), { claimId: flags.claimId });
          if (!printStructured(ctx, work)) ctx.print(JSON.stringify(work, null, 2));
        },
      }),
      command("release", {
        summary: t({
          en: "Release your task claim; you stay assigned",
          de: "Deine Aufgabenübernahme freigeben; du bleibst zugewiesen",
        }),
        args: itemArg,
        flags: {
          claimId: flag.string({ name: "claim-id", required: true, description: t({ en: "Claim ID", de: "Übernahme-ID" }) }),
          force: flag.boolean({
            description: t({
              en: "Release another worker's exact claim; also remove their assignment if they are a person",
              de: "Die genaue Übernahme eines anderen Kontos freigeben; bei einer Person auch ihre Zuweisung entfernen",
            }),
          }),
        },
        async run({ ctx, args, flags }) {
          const work = await send<TaskWork>(ctx, "POST", itemApi(await resolveItem(ctx, args.item), "/release"), {
            claimId: flags.claimId,
            force: flags.force,
          });
          if (!printStructured(ctx, work)) ctx.print(JSON.stringify(work, null, 2));
        },
      }),
      command("progress", {
        summary: t({ en: "Save a progress and handoff note", de: "Eine Fortschritts- und Übergabenotiz speichern" }),
        args: itemArg,
        flags: {
          content: flag.string({ description: t({ en: "Note text", de: "Notiztext" }) }),
          from: fromFlag,
          claimId: flag.string({
            name: "claim-id",
            description: t({ en: "Claim ID, when claimed", de: "Übernahme-ID, falls übernommen" }),
          }),
        },
        async run({ ctx, args, flags }) {
          const content = await requireText(flags.content, flags.from, "content");
          const work = await send<TaskWork>(ctx, "POST", itemApi(await resolveItem(ctx, args.item), "/progress"), {
            claimId: flags.claimId,
            content,
          });
          if (!printStructured(ctx, work)) ctx.print(JSON.stringify(work, null, 2));
        },
      }),
      command("activity", {
        summary: t({ en: "Read a page of item activity", de: "Eine Seite der Eintragsaktivität lesen" }),
        args: itemArg,
        flags: {
          cursor: flag.string({ description: t({ en: "nextCursor of the previous page", de: "nextCursor der vorigen Seite" }) }),
          limit: flag.int({
            min: 1,
            max: 100,
            description: t({ en: "Entries per page (default 30)", de: "Einträge pro Seite (Standard 30)" }),
          }),
        },
        async run({ ctx, args, flags }) {
          const item = await resolveItem(ctx, args.item);
          const result = await readApi<unknown>(
            ctx,
            withQuery(itemApi(item, "/activity"), { limit: flags.limit ?? 30, cursor: flags.cursor }),
          );
          if (!printStructured(ctx, result)) ctx.print(JSON.stringify(result, null, 2));
        },
      }),

      // ---------- Checklist ----------
      command("checklist list", {
        summary: t({ en: "List checklist entries", de: "Checklisteneinträge auflisten" }),
        args: itemArg,
        async run({ ctx, args }) {
          const entries = await readApi<SpaceTaskChecklistEntry[]>(ctx, itemApi(await resolveItem(ctx, args.item), "/checklist"));
          printRows(ctx, entries, entries, [
            { key: "id", label: "ID" },
            { key: "completed", label: t({ en: "DONE", de: "ERLEDIGT" }) },
            { key: "label", label: t({ en: "LABEL", de: "TEXT" }) },
          ]);
        },
      }),
      command("checklist add", {
        summary: t({ en: "Add a checklist entry", de: "Einen Checklisteneintrag hinzufügen" }),
        args: { ...itemArg, label: arg.required({ description: t({ en: "Entry text", de: "Text des Eintrags" }) }) },
        flags: { completed: flag.boolean({ description: t({ en: "Add it as completed", de: "Als erledigt hinzufügen" }) }) },
        async run({ ctx, args, flags }) {
          const entry = await send<SpaceTaskChecklistEntry>(ctx, "POST", itemApi(await resolveItem(ctx, args.item), "/checklist"), {
            label: args.label,
            ...(flags.completed ? { completed: true } : {}),
          });
          if (!printStructured(ctx, entry)) ctx.print(`${t({ en: "Added", de: "Hinzugefügt" })} ${entry.label} (${entry.id})`);
        },
      }),
      command("checklist update", {
        summary: t({ en: "Change a checklist entry", de: "Einen Checklisteneintrag ändern" }),
        args: { ...itemArg, entry: arg.required({ description: t({ en: "Entry ID", de: "Eintrags-ID" }) }) },
        flags: {
          label: flag.string({ description: t({ en: "New text", de: "Neuer Text" }) }),
          completed: flag.boolean({ description: t({ en: "Mark completed", de: "Als erledigt markieren" }) }),
          reopen: flag.boolean({ description: t({ en: "Mark open", de: "Als offen markieren" }) }),
        },
        async run({ ctx, args, flags }) {
          if (flags.completed && flags.reopen)
            throw new Error(t({ en: "Pass only one of --completed or --reopen.", de: "Übergib nur --completed oder --reopen." }));
          const body = {
            ...(flags.label !== undefined ? { label: flags.label } : {}),
            ...(flags.completed || flags.reopen ? { completed: flags.completed } : {}),
          };
          if (Object.keys(body).length === 0) throw new Error(t({ en: "Nothing to change.", de: "Nichts zu ändern." }));
          const item = await resolveItem(ctx, args.item);
          const entry = await send<SpaceTaskChecklistEntry>(
            ctx,
            "PATCH",
            itemApi(item, `/checklist/${encodeURIComponent(args.entry)}`),
            body,
          );
          if (!printStructured(ctx, entry)) ctx.print(`${t({ en: "Updated", de: "Aktualisiert" })} ${entry.label} (${entry.id})`);
        },
      }),
      command("checklist delete", {
        summary: t({ en: "Delete a checklist entry", de: "Einen Checklisteneintrag löschen" }),
        args: { ...itemArg, entry: arg.required({ description: t({ en: "Entry ID", de: "Eintrags-ID" }) }) },
        flags: yesFlag({ en: "Confirm the deletion", de: "Löschen bestätigen" }),
        async run({ ctx, args, flags }) {
          requireYes(flags.yes);
          const item = await resolveItem(ctx, args.item);
          const result = await readApi<{ deleted: boolean }>(ctx, itemApi(item, `/checklist/${encodeURIComponent(args.entry)}`), {
            method: "DELETE",
          });
          if (!printStructured(ctx, result)) ctx.print(`${t({ en: "Deleted", de: "Gelöscht" })} ${args.entry}`);
        },
      }),

      // ---------- References ----------
      command("references list", {
        summary: t({ en: "List linked Cloud resources", de: "Verknüpfte Cloud-Ressourcen auflisten" }),
        args: itemArg,
        async run({ ctx, args }) {
          const references = await readApi<SpaceItemResourceReference[]>(ctx, itemApi(await resolveItem(ctx, args.item), "/references"));
          if (!printStructured(ctx, references)) ctx.print(JSON.stringify(references, null, 2));
        },
      }),
      ...(["add", "delete"] as const).map((operation) =>
        command(`references ${operation}`, {
          summary:
            operation === "add"
              ? t({ en: "Link a Cloud resource", de: "Eine Cloud-Ressource verknüpfen" })
              : t({ en: "Remove a resource link", de: "Eine Ressourcenverknüpfung entfernen" }),
          args: itemArg,
          flags: {
            type: flag.string({
              required: true,
              description: t({ en: "Resource type, e.g. notebooks.note", de: "Ressourcentyp, z. B. notebooks.note" }),
            }),
            id: flag.string({ required: true, description: t({ en: "Resource ID", de: "Ressourcen-ID" }) }),
            ...(operation === "add"
              ? { label: flag.string({ required: true, description: t({ en: "Display label", de: "Anzeigename" }) }) }
              : yesFlag({ en: "Confirm the removal", de: "Entfernen bestätigen" })),
          },
          async run({ ctx, args, flags }) {
            const input = flags as { type?: string; id?: string; label?: string; yes?: boolean };
            if (operation === "delete") requireYes(input.yes === true);
            const item = await resolveItem(ctx, args.item);
            const ref = { type: input.type, id: input.id };
            const result = await send<unknown>(
              ctx,
              operation === "add" ? "POST" : "DELETE",
              itemApi(item, "/references"),
              operation === "add" ? { ref, label: input.label } : { ref },
            );
            if (!printStructured(ctx, result)) ctx.print(JSON.stringify(result, null, 2));
          },
        }),
      ),

      // ---------- Links ----------
      command("links ls", {
        summary: t({ en: "List Cloud references and external links", de: "Cloud-Verweise und externe Links auflisten" }),
        args: itemArg,
        examples: ["cld spaces links ls Item01 --json"],
        async run({ ctx, args }) {
          const item = await resolveItem(ctx, args.item);
          const [references, links] = await Promise.all([
            readApi<SpaceItemResourceReference[]>(ctx, itemApi(item, "/references")),
            readApi<SpaceItemLink[]>(ctx, itemApi(item, "/links")),
          ]);
          const result = { references, links };
          if (printStructured(ctx, result)) return;
          for (const reference of references) ctx.print(`${reference.ref.type}:${reference.ref.id}\t${reference.label}`);
          for (const link of links) {
            const preview = link.preview
              ? `${link.preview.repo}#${link.preview.number} [${link.preview.state}] ${link.preview.title}`
              : (link.label ?? "");
            ctx.print(`${link.url}\t${preview}`);
          }
        },
      }),
      command("links add", {
        summary: t({ en: "Add an external link", de: "Einen externen Link hinzufügen" }),
        args: {
          ...itemArg,
          url: arg.required({ valueLabel: "url", description: t({ en: "Absolute http(s) URL", de: "Absolute http(s)-URL" }) }),
        },
        flags: { label: flag.string({ description: t({ en: "Display label", de: "Anzeigename" }) }) },
        examples: [
          "cld spaces links add Item01 https://github.com/k2b-dev/cloud/issues/263",
          'cld spaces links add Item01 https://example.org/spec --label "Spec"',
        ],
        async run({ ctx, args, flags }) {
          const item = await resolveItem(ctx, args.item);
          const link = await send<SpaceItemLink>(ctx, "POST", itemApi(item, "/links"), { url: args.url, label: flags.label ?? null });
          if (!printStructured(ctx, link)) ctx.print(`${t({ en: "Added", de: "Hinzugefügt" })} ${link.url}`);
        },
      }),
      command("links rm", {
        summary: t({ en: "Remove an external link", de: "Einen externen Link entfernen" }),
        args: {
          ...itemArg,
          url: arg.required({ valueLabel: "url", description: t({ en: "The link's URL", de: "Die URL des Links" }) }),
        },
        flags: yesFlag({ en: "Confirm the removal", de: "Entfernen bestätigen" }),
        examples: ["cld spaces links rm Item01 https://example.org/spec --yes"],
        async run({ ctx, args, flags }) {
          requireYes(flags.yes === true);
          const item = await resolveItem(ctx, args.item);
          const result = await send<{ deleted: boolean }>(ctx, "DELETE", itemApi(item, "/links"), { url: args.url });
          if (!printStructured(ctx, result))
            ctx.print(
              `${t({ en: result.deleted ? "Removed" : "Not found", de: result.deleted ? "Entfernt" : "Nicht gefunden" })} ${args.url}`,
            );
        },
      }),

      // ---------- Calendar ----------
      command("calendar", {
        summary: t({ en: "List events and deadlines in a time range", de: "Termine und Fristen in einem Zeitraum auflisten" }),
        args: {
          start: arg.required({ description: t({ en: "Start (ISO or YYYY-MM-DD)", de: "Beginn (ISO oder YYYY-MM-DD)" }) }),
          end: arg.required({
            description: t({ en: "End (ISO or YYYY-MM-DD, inclusive)", de: "Ende (ISO oder YYYY-MM-DD, einschließlich)" }),
          }),
        },
        flags: { space: flag.string({ description: t({ en: "Only this space", de: "Nur dieser Space" }) }) },
        examples: ["cld spaces calendar 2026-10-01 2026-10-31", 'cld spaces calendar 2026-10-01 2026-10-31 --space "Roadmap" --json'],
        async run({ ctx, args, flags }) {
          const range = calendarRange(args.start, args.end);
          const space = flags.space ? await resolveSpace(ctx, flags.space) : null;
          const items = (await readApi<CalendarItem[]>(ctx, withQuery(api("/calendar"), range))).filter(
            (item) => !space || item.spaceId === space.id,
          );
          printRows(
            ctx,
            items.map((item) => ({
              ...item,
              permalink: cloudResourceUrl(ctx, { type: "spaces.item", id: item.id.split(":", 1)[0] ?? item.id }),
            })),
            items,
            [
              { key: "id", label: "ID" },
              { key: "spaceName", label: "SPACE" },
              { key: "title", label: t({ en: "TITLE", de: "TITEL" }) },
              { key: "startsAt", label: t({ en: "START", de: "BEGINN" }) },
              { key: "endsAt", label: t({ en: "END", de: "ENDE" }) },
              { key: "deadline", label: t({ en: "DUE", de: "FÄLLIG" }) },
            ],
          );
        },
      }),
      command("overlap", {
        summary: t({
          en: "Find events overlapping a proposed time",
          de: "Termine finden, die sich mit einer geplanten Zeit überschneiden",
        }),
        args: {
          start: arg.required({ description: t({ en: "Start (ISO or YYYY-MM-DD)", de: "Beginn (ISO oder YYYY-MM-DD)" }) }),
          end: arg.required({
            description: t({ en: "End (ISO or YYYY-MM-DD, inclusive)", de: "Ende (ISO oder YYYY-MM-DD, einschließlich)" }),
          }),
        },
        flags: {
          space: flag.string({ description: t({ en: "Only this space", de: "Nur dieser Space" }) }),
          exclude: flag.string({
            valueLabel: "item",
            description: t({ en: "Item to ignore, e.g. the one being moved", de: "Zu ignorierender Eintrag, z. B. der verschobene" }),
          }),
        },
        examples: ["cld spaces overlap 2026-10-20T10:00:00Z 2026-10-20T11:00:00Z --exclude Item01"],
        async run({ ctx, args, flags }) {
          const range = calendarRange(args.start, args.end);
          const space = flags.space ? await resolveSpace(ctx, flags.space) : null;
          const excludeItemId = flags.exclude ? (await resolveItem(ctx, flags.exclude)).id : undefined;
          const items = (await readApi<OverlapItem[]>(ctx, withQuery(api("/calendar/overlap"), { ...range, excludeItemId }))).filter(
            (item) => !space || item.spaceId === space.id,
          );
          printRows(
            ctx,
            items.map((item) => ({ ...item, permalink: cloudResourceUrl(ctx, { type: "spaces.item", id: item.itemId }) })),
            items,
            [
              { key: "itemId", label: "ID" },
              { key: "spaceName", label: "SPACE" },
              { key: "title", label: t({ en: "TITLE", de: "TITEL" }) },
              { key: "startsAt", label: t({ en: "START", de: "BEGINN" }) },
              { key: "endsAt", label: t({ en: "END", de: "ENDE" }) },
            ],
          );
        },
      }),
      command("invitation context", {
        summary: t({ en: "Show Mail senders and attendees for an event", de: "Mail-Absender und Teilnehmende eines Termins zeigen" }),
        args: itemArg,
        async run({ ctx, args }) {
          const value = await readApi<EventInvitationContext>(ctx, itemApi(await resolveItem(ctx, args.item), "/invitation-context"));
          if (
            printStructured(ctx, {
              ...value,
              mailboxes: value.mailboxes.map((mailbox) => withCloudResourcePermalink(ctx, "mail.mailbox", mailbox)),
            })
          )
            return;
          ctx.table(
            value.mailboxes.flatMap((mailbox) =>
              mailbox.identities.map((identity) => ({
                mailbox: mailbox.name,
                from: identity.from.address,
                identity: identity.id,
                id: mailbox.id,
              })),
            ),
            [
              { key: "mailbox", label: t({ en: "MAILBOX", de: "POSTFACH" }) },
              { key: "from", label: t({ en: "FROM", de: "VON" }) },
              { key: "identity", label: t({ en: "IDENTITY", de: "IDENTITÄT" }) },
              { key: "id", label: "ID" },
            ],
          );
          if (value.attendees.length > 0)
            ctx.print(`${t({ en: "Attendees", de: "Teilnehmende" })}: ${value.attendees.map((attendee) => attendee.address).join(", ")}`);
          if (value.lastDelivery)
            ctx.print(
              `${t({ en: "Latest delivery", de: "Letzte Zustellung" })}: ${value.lastDelivery.state} ${value.lastDelivery.method} #${value.lastDelivery.sequence}${
                value.lastDelivery.errorMessage ? ` · ${value.lastDelivery.errorMessage}` : ""
              }`,
            );
        },
      }),
      command("invitation draft", {
        summary: t({
          en: "Create an editable Mail invitation or cancellation draft",
          de: "Einen bearbeitbaren Mail-Entwurf für Einladung oder Absage anlegen",
        }),
        args: itemArg,
        flags: {
          mailbox: flag.string({
            required: true,
            description: t({ en: "Writable Mail mailbox ID", de: "Beschreibbare Mail-Postfach-ID" }),
          }),
          identity: flag.string({
            required: true,
            description: t({ en: "Verified sender identity ID", de: "Verifizierte Absenderidentitäts-ID" }),
          }),
          to: flag.stringList({ description: t({ en: "Attendee address; repeatable", de: "Teilnehmeradresse; wiederholbar" }) }),
          cancel: flag.boolean({ description: t({ en: "Create a cancellation", de: "Eine Absage anlegen" }) }),
          idempotencyKey: flag.string({
            name: "idempotency-key",
            description: t({ en: "Stable retry key", de: "Stabiler Wiederholungsschlüssel" }),
          }),
        },
        async run({ ctx, args, flags }) {
          if (flags.to.length === 0)
            throw new Error(t({ en: "Pass at least one --to attendee.", de: "Übergib mindestens eine --to-Adresse." }));
          const item = await resolveItem(ctx, args.item);
          const value = await send<EventInvitationDraft>(ctx, "POST", itemApi(item, "/invitation-draft"), {
            idempotencyKey: flags.idempotencyKey ?? crypto.randomUUID(),
            mailboxId: flags.mailbox,
            senderIdentityId: flags.identity,
            attendees: flags.to.map((address) => ({ name: null, address })),
            method: flags.cancel ? "cancel" : "request",
          });
          if (!printStructured(ctx, { ...value, permalink: cloudResourceUrl(ctx, { type: "mail.draft", id: value.draftId }) }))
            ctx.print(
              `${t({ en: "Created Mail draft", de: "Mail-Entwurf angelegt" })} ${value.draftId}: ${cloudResourceUrl(ctx, { type: "mail.draft", id: value.draftId })}`,
            );
        },
      }),
      ...spaceAccessCommands,
    ],
  });

  async function resolveAttachment(ctx: CloudCliContext, item: SpaceItem, ref: string): Promise<SpaceItemAttachment> {
    const attachments = await readApi<SpaceItemAttachment[]>(ctx, itemApi(item, "/attachments"));
    const matches = attachments.filter((attachment) => attachment.id === ref || attachment.filename === ref);
    if (matches.length === 1) return matches[0]!;
    throw new Error(
      matches.length > 1
        ? t(
            cliAmbiguityText({
              value: ref,
              resources: { en: "attachments", de: "Anhängen" },
              candidates: matches.map((attachment) => ({ path: attachment.filename, id: attachment.id })),
            }),
          )
        : t({ en: `Attachment "${ref}" was not found on ${item.title}.`, de: `Anhang „${ref}“ gibt es bei ${item.title} nicht.` }),
    );
  }
}

const module = spacesCommands();
export default {
  ...module,
  help: (locale?: string) => spacesCommands(locale).help!(),
  run: (ctx: CloudCliContext) => spacesCommands(ctx.options.locale).run(ctx),
};
