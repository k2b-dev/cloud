import { LocaleProvider } from "@k2b/ui";
import {
  createDraft,
  createSettings,
  describeChanges,
  Facts,
  Field,
  Input,
  openDialog,
  Section,
  type Settings,
  SettingsDialog,
} from "@k2b/ui/v2";
import { render } from "solid-js/web";
import type { AccessEntry, Principal } from "../contracts/shared";
import { type AccessDialogProps, AccessEditor, AccessSummary, openAccessDialog, ResourceApiKeys } from "./v2";

/**
 * The v2 access dialog for a browser test: invented people, groups and agents; the directory answers searches and
 * e-mails; grants, changes and removals are recorded on `window.calls`. `?worst` lists the worst case (long,
 * unbreakable and non-Latin names, many rows), `?readonly` opens it without the right to change access, `?public`
 * offers public access with a link, `?keys` adds the resource's API keys below. `?notebook` is a notebook's dialog
 * with only its owner listed, whose host passes a lookup of service accounts by handle. `?revokeFails` lets revoking a
 * key fail. `?paused` lists two service accounts whose entries are paused. `?objects` lists ten accounts of objects.
 * `?own=<n>` offers Mia her own `n` service accounts: with `&resting` the first has a paused entry here, beside one of
 * Jonas; with `&refused` the server refuses the second once; with `&ownFails` the directory fails once; with
 * `&ownWaits` it answers after `window.answer()`. She can create one, unless Cloud wants her to sign in again first
 * (`&signIn`, until `window.signedIn()`). `&ownOnly` is an editor for nothing but her own accounts at one level. With
 * `&lastUsed` the app says of each account when it was last used. The
 * signed-in person is Mia Hoffmann, as the shell names her on every Cloud page.
 */
const params = new URLSearchParams(location.search);
const userId = (id: number) => `10000000-0000-4000-8000-${String(id).padStart(12, "0")}`;
/** One address per person, the same in the directory's search and in its lookup by id. */
const MAILS: Record<string, string> = {
  [userId(1)]: "mia.hoffmann@example.org",
  [userId(2)]: "jonas.weber@example.org",
  [userId(5)]: "lea.schmitt@example.org",
  [userId(6)]: "noah.becker@example.org",
};
const mailOf = (id: string) => MAILS[id] ?? `kollegium.${id.slice(-2)}@example.org`;
document.body.insertAdjacentHTML(
  "afterbegin",
  `<script id="cloud-shell-data" type="application/json">${JSON.stringify({ profile: { userId: userId(1), name: "Mia Hoffmann" } })}</script>`,
);
const person = (id: number, displayName: string, permission: AccessEntry["permission"]): AccessEntry => ({
  id: `00000000-0000-4000-8000-${String(id).padStart(12, "0")}`,
  principal: { type: "user", userId: userId(id) },
  displayName,
  permission,
  createdAt: "2026-11-03T00:00:00.000Z",
});
const group = (id: number, displayName: string, permission: AccessEntry["permission"]): AccessEntry => ({
  id: `00000000-0000-4000-8000-0000000003${String(id).padStart(2, "0")}`,
  principal: { type: "group", groupId: `30000000-0000-4000-8000-0000000003${String(id).padStart(2, "0")}` },
  displayName,
  permission,
  createdAt: "2026-11-03T00:00:00.000Z",
});
const agent = (id: number, displayName: string, permission: AccessEntry["permission"]): AccessEntry => ({
  id: `00000000-0000-4000-8000-0000000004${String(id).padStart(2, "0")}`,
  principal: { type: "service_account", serviceAccountId: `20000000-0000-4000-8000-0000000004${String(id).padStart(2, "0")}` },
  displayName,
  permission,
  serviceAccountKind: "agent",
  createdAt: "2026-11-03T00:00:00.000Z",
});
const code: AccessEntry = {
  id: "00000000-0000-4000-8000-000000000501",
  principal: { type: "service_account", serviceAccountId: "20000000-0000-4000-8000-000000000501" },
  displayName: "Code von Einkauf 2027",
  permission: "write",
  serviceAccountKind: "code",
  serviceAccountDescription: "Dienstkonto eines Space",
  createdAt: "2026-11-03T00:00:00.000Z",
};
/** One of the organization and one of an app, which the dialog lists in two sections. */
const paused: AccessEntry[] = [
  { ...agent(6, "Nachtlauf", "read"), atRest: true },
  { ...agent(7, "Gewächshaus", "write"), serviceAccountKind: "resource_bound", atRest: true },
];
/** What an app lists of the accounts of its objects: one that manages this object, and others that edit it. */
const ofObjects: AccessEntry[] = Array.from({ length: 10 }, (_, index) => ({
  ...agent(index + 20, `Formular ${index + 1}`, index === 0 ? "admin" : "write"),
  serviceAccountKind: "resource_bound",
}));
/** Mia's own service accounts. An account of a person has no kind. */
const own = ["Gießplan", "Mähroboter", "Wetterdienst", ...Array.from({ length: 9 }, (_, index) => `Automat ${index + 1}`)]
  .slice(0, Number(params.get("own") ?? 0))
  .map((name, index) => ({ id: `20000000-0000-4000-8000-0000000006${String(index).padStart(2, "0")}`, name }));
const ownEntry = (id: string, displayName: string, serviceAccountOwnerName: string): AccessEntry => ({
  id: `00000000-0000-4000-8000-${id.slice(-12)}`,
  principal: { type: "service_account", serviceAccountId: id },
  displayName,
  permission: "write",
  serviceAccountOwner: "person",
  serviceAccountOwnerName,
  atRest: true,
  createdAt: "2026-11-03T00:00:00.000Z",
});
const resting = [
  ...own.slice(0, 1).map((account) => ownEntry(account.id, account.name, "Mia Hoffmann")),
  ownEntry("20000000-0000-4000-8000-000000000699", "Nachtwache", "Jonas Weber"),
];
/** The longest refusal of the server, which the bar has to show in full. */
const REFUSED =
  "An app only signs in with this account, so nothing can be shared with it. The app gives the work that needs access an account of its own, with ensureManagedServiceAccount().";
/** Invented colleagues for the long list: first and last names that read like a real team. */
const FIRST = ["Anna", "Ben", "Clara", "David", "Elif", "Felix", "Greta", "Hannes", "Ida", "Jakob", "Kira", "Luca", "Mara"];
const LAST = ["Albrecht", "Braun", "Celik", "Dietrich", "Engel", "Fischer", "Graf", "Hartmann", "Iwanowa", "Jung"];
const entries: AccessEntry[] = params.has("notebook")
  ? [person(1, "Mia Hoffmann", "admin")]
  : params.has("empty")
    ? []
    : params.has("worst")
      ? [
          person(1, "Mia Hoffmann", "admin"),
          ...Array.from({ length: 40 }, (_, index) =>
            person(
              index + 10,
              index % 3 === 0
                ? `Maximiliane Donaudampfschifffahrtsgesellschaftskapitänin ${index}`
                : index % 3 === 1
                  ? `${"x".repeat(60)}${index}`
                  : `山田 花子 ${index}`,
              (["read", "write", "admin"] as const)[index % 3] ?? "read",
            ),
          ),
        ]
      : params.has("long")
        ? [
            person(1, "Mia Hoffmann", "admin"),
            person(2, "Jonas Weber", "admin"),
            ...Array.from({ length: 50 }, (_, index) =>
              person(index + 10, `${FIRST[index % FIRST.length]} ${LAST[(index * 7) % LAST.length]}`, index % 5 === 0 ? "write" : "read"),
            ),
            group(3, "Logistik", "read"),
            group(4, "Einkauf", "write"),
            group(5, "Buchhaltung", "read"),
            group(6, "Lager Süd", "read"),
            agent(4, "Lagerbot", "write"),
            agent(5, "Belegprüfer", "read"),
          ]
        : [
            person(1, "Mia Hoffmann", "admin"),
            person(2, "Jonas Weber", "write"),
            person(5, "Lea Schmitt", "read"),
            group(3, "Logistik", "read"),
            agent(4, "Lagerbot", "write"),
            ...(params.has("code") ? [code] : []),
            ...(params.has("paused") ? paused : []),
            ...(params.has("objects") ? ofObjects : []),
            ...(params.has("resting") ? resting : []),
          ];
/** What a Grids app inherits from its base: shown read-only with a link there. */
const inherited = params.has("inherited")
  ? [
      {
        from: "Base Einkauf",
        href: "/app/grids/bases/einkauf/settings#access",
        entries: [person(2, "Jonas Weber", "admin"), person(6, "Noah Becker", "write"), group(7, "Einkauf", "read")],
      },
    ]
  : undefined;
const groupSizes: Record<string, string> = {
  Logistik: "14 Personen",
  Einkauf: "12 Personen",
  Buchhaltung: "5 Personen",
  "Lager Süd": "9 Personen",
};

const directory = [
  {
    kind: "user",
    user: { id: userId(6), displayName: "Noah Becker", uid: "nbecker", mail: mailOf(userId(6)) },
  },
  {
    kind: "user",
    user: { id: userId(2), displayName: "Jonas Weber", uid: "jweber", mail: mailOf(userId(2)) },
  },
  { kind: "group", group: { id: "30000000-0000-4000-8000-000000000007", name: "Einkauf", description: "12 Mitglieder" } },
];
/** An account of the organization without a stored kind, as Cloud creates them now. */
const organizationAccount = {
  kind: "service_account",
  serviceAccount: { id: "20000000-0000-4000-8000-000000000701", name: "Nordtor", kind: null, serviceAccountOwner: "organization" },
};
let ownFails = params.has("ownFails");
const waiting = params.has("ownWaits") ? Promise.withResolvers<void>() : undefined;
/** The directory about Mia's own accounts: by search, without some, or exactly these. */
const ownAccounts = async (query: URLSearchParams) => {
  await waiting?.promise;
  if (ownFails) {
    ownFails = false;
    return Response.json({ message: "offline" }, { status: 503 });
  }
  const ids = query.get("service_account_ids")?.split(",");
  const without = query.get("exclude_service_account_ids")?.split(",") ?? [];
  const found = own.filter(
    ({ id, name }) =>
      (!ids || ids.includes(id)) && !without.includes(id) && name.toLowerCase().includes(query.get("search")?.toLowerCase() ?? ""),
  );
  return Response.json({
    items: found
      .slice(0, Number(query.get("per_page")))
      .map((account) => ({ kind: "service_account", serviceAccount: { ...account, status: "active" } })),
    pagination: { total: found.length },
  });
};
/** Cloud creates and lists Mia's accounts. */
let signedIn = !params.has("signIn");
const made: { id: string; key: { id: string } | null }[] = [];
const serviceAccounts = async (init?: RequestInit) => {
  if (init?.method !== "POST")
    return Response.json({ items: made, pagination: { page: 1, per_page: 100, total: made.length, total_pages: 1, has_next: false } });
  if (!signedIn) return Response.json({ code: "REAUTHENTICATE", message: "Sign in again to confirm it is you." }, { status: 403 });
  const { name, access, key: wanted, picture } = JSON.parse(String(init.body));
  const id = `20000000-0000-4000-8000-0000000008${String(made.length).padStart(2, "0")}`;
  const createdAt = "2027-01-01T08:00:00.000Z";
  const key = wanted
    ? { id: `50000000-0000-4000-8000-0000000008${String(made.length).padStart(2, "0")}`, expiresAt: wanted.expiresAt }
    : null;
  const account = {
    id,
    name,
    access,
    avatarHash: null,
    status: "active",
    key: key && { ...key, createdAt, lastUsedAt: null, state: "active" },
    createdAt,
  };
  made.push(account);
  own.push({ id, name });
  page.calls.push({ create: name, access, withKey: wanted !== null, picture: picture?.built?.kind });
  return Response.json({ account, key: key && { ...key, token: "cld_invented-key-for-the-test" } }, { status: 201 });
};
const originalFetch = globalThis.fetch;
globalThis.fetch = Object.assign(
  async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), location.href);
    if (url.pathname === "/api/me/service-accounts") return serviceAccounts(init);
    if (url.pathname !== "/api/accounts/entities") return originalFetch(input, init);
    if (url.searchParams.get("service_account_owner") === "me") return ownAccounts(url.searchParams);
    if (url.searchParams.has("member_of_group_id"))
      return Response.json({
        items: [directory[0]],
        pagination: { page: 1, per_page: 20, total: 1, total_pages: 1, has_next: false },
      });
    const search = url.searchParams.get("search")?.toLowerCase();
    if (search !== undefined)
      return Response.json({
        items: [
          ...directory.filter((item) => (item.kind === "user" ? item.user!.displayName : item.group!.name).toLowerCase().includes(search)),
          // asked for a kind, the directory leaves out an account that has none
          ...(!url.searchParams.has("service_account_kinds") && organizationAccount.serviceAccount.name.toLowerCase().includes(search)
            ? [organizationAccount]
            : []),
        ],
      });
    const ids = url.searchParams.get("user_ids")?.split(",") ?? [];
    const items = ids.map((id) => ({ kind: "user", user: { id, mail: mailOf(id) } }));
    return Response.json({ items, pagination: { page: 1, per_page: 1, total: 214, total_pages: 214, has_next: true } });
  },
  { preconnect: originalFetch.preconnect },
);

const page = window as unknown as {
  calls: unknown[];
  result?: boolean;
  openShare: () => void;
  answer: () => void;
  signedIn: () => void;
};
page.answer = () => waiting?.resolve();
page.signedIn = () => {
  signedIn = true;
};
page.calls = [];
let next = 100;
page.openShare = () => {
  page.result = undefined;
  let host: Settings | undefined;
  let rejectUpdate = params.has("retry");
  let refuses = params.has("refused");
  let loads = 0;
  const props: AccessDialogProps = {
    resourceName: params.has("notebook") ? "Protokolle Vorstand" : params.has("inherited") ? "Bestellungen" : "Lager Nord",
    // a subtitle only where it adds something: the app is named by the page behind
    subtitle: params.has("notebook") ? undefined : params.has("inherited") ? "App in der Base Einkauf" : "Gemeinsamer Bereich der Logistik",
    findServiceAccount: params.has("nohandle")
      ? undefined
      : async (handle: string) =>
          handle === "code-7k2q9m4xwt"
            ? {
                principal: { type: "service_account", serviceAccountId: "20000000-0000-4000-8000-000000000009" },
                display: { displayName: "Code von Protokolle Vorstand", serviceAccountKind: "code" },
                description: "Dienstkonto eines Notizbuchs",
              }
            : null,
    ...(params.has("loadFails")
      ? { loadEntries: () => Promise.reject(new Error("offline")) }
      : params.has("loadFailsOnce")
        ? { loadEntries: () => (loads++ ? Promise.resolve(params.has("ownOnly") ? [] : entries) : Promise.reject(new Error("offline"))) }
        : params.has("loading")
          ? { loadEntries: () => new Promise<AccessEntry[]>(() => {}) }
          : { initialEntries: params.has("ownOnly") ? [] : entries }),
    ...(params.has("conflict")
      ? {
          loadEntries: async () =>
            entries.map((entry) => (entry.displayName === "Jonas Weber" ? { ...entry, permission: "admin" as const } : entry)),
        }
      : {}),
    inherited,
    entryDetail: (entry) =>
      entry.principal.type === "group" ? groupSizes[entry.displayName ?? ""] : params.has("lastUsed") ? "Never used" : undefined,
    canEdit: !params.has("readonly"),
    allowPublic: params.has("public"),
    ownAccounts: params.has("ownOnly") ? "only" : params.has("own"),
    allowedLevels: params.has("ownOnly") ? ["read"] : undefined,
    publicLink: params.has("public") ? "https://cloud.example.org/s/lager-nord" : undefined,
    grantAccess: async (principal: Principal, permission) => {
      if (params.has("saveFails")) throw new Error(REFUSED);
      if (refuses && principal.type === "service_account" && principal.serviceAccountId === own[1]?.id) {
        refuses = false;
        throw new Error("This service account is no longer available.");
      }
      page.calls.push({ grant: principal, permission });
      next += 1;
      return { id: `00000000-0000-4000-8000-000000000${next}`, principal, permission, createdAt: "2026-11-26T00:00:00.000Z" };
    },
    updateAccess: async (accessId, permission) => {
      page.calls.push({ update: accessId, permission });
      if (rejectUpdate) {
        rejectUpdate = false;
        throw new Error("offline");
      }
    },
    revokeAccess: async (accessId) => void page.calls.push({ revoke: accessId }),
    // The dialog reads this getter inside its render owner.
    get extraSections() {
      return params.has("keys") ? (
        <ResourceApiKeys
          settings={host}
          initialKeys={[
            {
              id: "50000000-0000-4000-8000-000000000001",
              name: "Lagerimport",
              tokenPrefix: "k2b_7Hq",
              permission: "write",
              createdAt: "2026-11-01T08:00:00.000Z",
              expiresAt: "2027-02-01T08:00:00.000Z",
              lastUsedAt: null,
            } as never,
          ]}
          createKey={async (input) => {
            page.calls.push({ createKey: input.name, permission: input.permission, expires: input.expiresAt !== null });
            return {
              credential: {
                id: "50000000-0000-4000-8000-000000000002",
                name: input.name,
                tokenPrefix: "k2b_Zx9",
                permission: input.permission,
                createdAt: "2026-11-26T08:00:00.000Z",
                expiresAt: input.expiresAt,
                lastUsedAt: null,
              } as never,
              token: "k2b_Zx9-invented-token-for-the-test",
            };
          }}
          revokeKey={async (id) => {
            if (params.has("revokeFails")) throw new Error("revoke failed");
            page.calls.push({ revokeKey: id });
          }}
        />
      ) : undefined;
    },
  };
  if (params.has("embedded")) {
    void openDialog<void>((close) => {
      const settings = createSettings();
      host = settings;
      const draft = createDraft({ name: props.resourceName });
      settings.add({
        changes: () => describeChanges(draft, { name: "Name" }),
        discard: draft.discard,
        save: async () => {
          page.calls.push({ name: draft.value().name });
          draft.saved(draft.value());
        },
      });
      return (
        <SettingsDialog
          settings={settings}
          title="Notebook settings"
          meta={draft.stored().name}
          onClose={close}
          tabs={[
            {
              id: "general",
              group: "Notebook",
              label: "General",
              icon: "id",
              content: () => (
                <Field name="name" label="Name">
                  <Input value={draft.value().name} onInput={(name) => draft.set("name", name)} />
                </Field>
              ),
            },
            {
              id: "access",
              group: "Sharing",
              label: "Access",
              icon: "shield",
              content: () => <AccessEditor {...props} extraSections={undefined} settings={settings} />,
            },
            ...(params.has("keys")
              ? [{ id: "keys", group: "Sharing", label: "Keys", icon: "key", content: () => props.extraSections }]
              : []),
          ]}
        />
      );
    });
    return;
  }
  void openAccessDialog(props).then((saved) => {
    page.result = saved;
  });
};
/**
 * `?page`: the space settings the dialog opens from, a v2 page in the shell's content area (the shots load the real
 * Cloud shell around it), so the pictures show the editor where a person meets it.
 */
const content = params.has("page") ? document.querySelector(".layout-content-main") : null;
if (content) {
  content.replaceChildren();
  content.classList.add("k2-ui");
  render(
    () => (
      <LocaleProvider locale="de">
        <Section title="Lager Nord" summary="Gemeinsamer Bereich der Logistik">
          <Facts
            items={[
              { label: "Art", value: "Space" },
              { label: "Angelegt", value: "3. November 2026 von Mia Hoffmann" },
            ]}
          />
        </Section>
        <Section title="Zugriff" actions={[{ label: "Zugriff bearbeiten", onClick: () => page.openShare() }]}>
          <AccessSummary entries={entries} />
        </Section>
      </LocaleProvider>
    ),
    content,
  );
}
/**
 * `?modal`: the dialog opens from an app's modal settings, a native `<dialog>` shown with `showModal()`, as v1 settings
 * dialogs are. Everything outside a modal dialog is inert, so the access dialog has to take input there too.
 */
if (params.has("modal")) {
  const settings = document.createElement("dialog");
  settings.setAttribute("aria-label", "Space settings");
  settings.textContent = "Space settings";
  document.body.append(settings);
  settings.showModal();
}
page.openShare();
