import { LocaleProvider } from "@k2b/ui";
import { Bar, Pane, Section, Text, Workspace } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import type { AccessEntry } from "../contracts/shared";
import { PermissionEditor, type PickedPrincipal, PrincipalPicker } from "./v2";

/**
 * The v2 permission editor in a v2 settings pane, with invented people, a group and an agent. Changes are recorded
 * on `window.calls`; `?fail` lets the first level change fail, `?failrevoke` the first removal, `?guard` the first
 * check before a change (`beforeChange` throws before the row saves), `?readonly` shows it without the right to change,
 * `?worst` lists the worst case (long, unbreakable and non-Latin names, many rows), `?members=N` gives the group N members, 20 a page. Below it, a picker of several
 * principals (`PrincipalPicker` of v2), as a new chat asks for its people: what it holds is on `window.picked`;
 * `?late` gives it a value after it mounted (a draft restored), `?failgrant` lets the first grant fail. `?line` makes it
 * one line (`oneLine`) over the `directory` below, opened with its "Filled" ones; `?line=group` offers groups alone.
 */
const params = new URLSearchParams(location.search);
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const person = (n: number, displayName: string, permission: AccessEntry["permission"]): AccessEntry => ({
  id: id(n),
  principal: { type: "user", userId: `10000000-0000-4000-8000-${String(n).padStart(12, "0")}` },
  displayName,
  permission,
  createdAt: "2026-11-03T00:00:00.000Z",
});
const entries: AccessEntry[] = params.has("worst")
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
  : [
      person(1, "Mia Hoffmann", "admin"),
      person(2, "Jonas Weber", "write"),
      {
        id: id(3),
        principal: { type: "group", groupId: "30000000-0000-4000-8000-000000000003" },
        displayName: "Logistik",
        permission: "read",
        createdAt: "2026-11-03T00:00:00.000Z",
      },
      {
        id: id(4),
        principal: { type: "service_account", serviceAccountId: "20000000-0000-4000-8000-000000000004" },
        displayName: "Lagerbot",
        permission: "write",
        serviceAccountKind: "agent",
        createdAt: "2026-11-03T00:00:00.000Z",
      },
      { id: id(5), principal: { type: "authenticated" }, permission: "read", createdAt: "2026-11-03T00:00:00.000Z" },
    ];

const page = window as unknown as {
  calls: unknown[];
  picked: string[];
  principals: PickedPrincipal["principal"][];
  memberPages: number[];
  membersFail: boolean;
};
page.calls = [];
page.picked = [];
page.principals = [];
page.memberPages = [];
page.membersFail = false;
const memberTotal = Number(params.get("members") ?? 0);

const line = params.get("line");
/** What the picker of one line can find: only the "First" ones are in the answer without a text. */
const directory = ["First", "Found", "Filled"].flatMap((origin, at) => [
  { origin, kind: "user" as const, id: id(9_100 + at), name: `${origin} Person` },
  { origin, kind: "group" as const, id: id(9_200 + at), name: `${origin} Group` },
  { origin, kind: "service_account" as const, id: id(9_300 + at), name: `${origin} Robot` },
]);
const offered = directory.filter((entry) => line !== "group" || entry.kind === "group");
const entityOf = (entry: (typeof directory)[number]) =>
  entry.kind === "user"
    ? { kind: entry.kind, user: { id: entry.id, displayName: entry.name, uid: entry.name, mail: null } }
    : entry.kind === "group"
      ? { kind: entry.kind, group: { id: entry.id, name: entry.name, description: null } }
      : {
          kind: entry.kind,
          serviceAccount: {
            id: entry.id,
            name: entry.name,
            kind: "agent",
            appId: null,
            resourceType: null,
            resourceId: null,
            status: "active",
          },
        };
const pickedOf = (entry: (typeof directory)[number]): PickedPrincipal => ({
  principal:
    entry.kind === "user"
      ? { type: "user", userId: entry.id }
      : entry.kind === "group"
        ? { type: "group", groupId: entry.id }
        : { type: "service_account", serviceAccountId: entry.id },
  display: { displayName: entry.name, ...(entry.kind === "service_account" ? { serviceAccountKind: "agent" as const } : {}) },
});

const originalFetch = globalThis.fetch;
globalThis.fetch = Object.assign(
  async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), location.href);
    if (url.pathname !== "/api/accounts/entities") return originalFetch(input, init);
    if (line !== null) {
      const text = url.searchParams.get("search") ?? "";
      const items = offered.filter((entry) => (text ? entry.name.includes(text) : entry.origin === "First")).map(entityOf);
      return Response.json({ items, pagination: { total: items.length, has_next: false } });
    }
    if (url.searchParams.get("kinds") === "group")
      return Response.json({
        items: [{ kind: "group", group: { id: "g", name: "Logistik", provider: "local" } }],
        pagination: { total: 1, has_next: false },
      });
    if (memberTotal > 0) {
      // a group of `?members=N`, 20 a page; `memberPages` lists the pages asked for, `membersFail` fails the next one
      const at = Number(url.searchParams.get("page") ?? 1);
      page.memberPages.push(at);
      if (page.membersFail) {
        page.membersFail = false;
        return Response.json({ message: "Unavailable" }, { status: 503 });
      }
      const per = Number(url.searchParams.get("per_page") ?? 20);
      const start = (at - 1) * per;
      return Response.json({
        items: Array.from({ length: Math.max(0, Math.min(per, memberTotal - start)) }, (_, index) => ({
          kind: "user",
          user: { id: id(1000 + start + index), displayName: `Mitglied ${start + index + 1}`, uid: `m${start + index + 1}` },
        })),
        pagination: { page: at, per_page: per, total: memberTotal, has_next: start + per < memberTotal },
      });
    }
    return Response.json({
      items: [
        {
          kind: "user",
          user: { id: "10000000-0000-4000-8000-000000000021", displayName: "Noah Becker", uid: "nbecker", mail: "noah@beispiel.de" },
        },
        {
          kind: "user",
          user: { id: "10000000-0000-4000-8000-000000000022", displayName: "Lea Schmitt", uid: "lschmitt", mail: "lea@beispiel.de" },
        },
        ...(url.searchParams.get("kinds")?.includes("service_account")
          ? [
              {
                kind: "service_account",
                serviceAccount: {
                  id: "20000000-0000-4000-8000-000000000023",
                  name: "Inventurbot",
                  kind: "agent",
                  appId: null,
                  resourceType: null,
                  resourceId: null,
                  status: "active",
                },
              },
            ]
          : []),
      ],
      pagination: { page: 1, per_page: 20, total: 2, total_pages: 1, has_next: false },
    });
  },
  { preconnect: originalFetch.preconnect },
);

const [picked, setPicked] = createSignal<PickedPrincipal[]>(
  line === null ? [] : offered.filter((entry) => entry.origin === "Filled").map(pickedOf),
);
const pick = (next: PickedPrincipal[]) => {
  setPicked(next);
  page.picked = next.map((entry) => entry.display.displayName);
  page.principals = next.map((entry) => entry.principal);
};
// a draft restored after the page is live: a principal no search of this page has found
if (params.has("late"))
  setTimeout(() => {
    setPicked([{ principal: { type: "user", userId: "10000000-0000-4000-8000-000000000031" }, display: { displayName: "Ada Draft" } }]);
    page.picked = ["Ada Draft"];
  }, 50);
let grantFailures = params.has("failgrant") ? 1 : 0;
let failures = params.has("fail") ? 1 : 0;
let revokeFailures = params.has("failrevoke") ? 1 : 0;
let guardFailures = params.has("guard") ? 1 : 0;
const host = document.getElementById("root");
if (!host) throw new Error("Missing harness root");
render(
  () => (
    <LocaleProvider locale="en">
      <Workspace head={<Bar start={<Text>Lager Nord</Text>} />}>
        <Pane label="Settings">
          <Section icon="lock" title="Who has access">
            <PermissionEditor
              initialEntries={entries}
              canEdit={!params.has("readonly")}
              grantAccess={async (principal, permission) => {
                if (grantFailures > 0) {
                  grantFailures -= 1;
                  throw new Error("The access could not be granted.");
                }
                page.calls.push({ grant: principal, permission });
                return { id: id(99), principal, permission, createdAt: "2026-11-26T00:00:00.000Z" };
              }}
              updateAccess={async (accessId, permission) => {
                if (failures > 0) {
                  failures -= 1;
                  throw new Error("The change could not be saved.");
                }
                page.calls.push({ update: accessId, permission });
              }}
              revokeAccess={async (accessId) => {
                if (revokeFailures > 0) {
                  revokeFailures -= 1;
                  throw new Error("The access could not be removed.");
                }
                page.calls.push({ revoke: accessId });
              }}
              beforeChange={
                params.has("guard")
                  ? async () => {
                      if (guardFailures > 0) {
                        guardFailures -= 1;
                        throw new Error("The policy could not be checked.");
                      }
                      return true;
                    }
                  : undefined
              }
            />
          </Section>
          <Section icon="messages" title="New chat">
            {line === null ? (
              <PrincipalPicker label="People" value={picked()} onChange={pick} allowAuthenticated={false} />
            ) : (
              <PrincipalPicker
                label="People"
                oneLine
                placeholder="Choose people"
                value={picked()}
                onChange={pick}
                allowAuthenticated={false}
                {...(line === "group" ? { kinds: ["group"] as const, allowServiceAccounts: false } : {})}
              />
            )}
          </Section>
        </Pane>
      </Workspace>
    </LocaleProvider>
  ),
  host,
);
