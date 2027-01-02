import { expect, mock, spyOn, test } from "bun:test";
import { createComponent } from "solid-js";
import { delegateEvents, isServer, render } from "solid-js/web";
import { createDomTestHarness } from "../../../../../ui/test/dom";
import type { AccessEntry } from "../../../contracts/shared";
import { type CodePageFixtureState, codePageFixture } from "../code-page.fixture";
import type { CodePageData, CodePageReady } from "../data";
import { codePageMessages } from "../messages";
import type { CodeProjectAccessRequest } from "./CodeProjectRights";

const load = async () => {
  const dom = createDomTestHarness();
  try {
    const [{ default: CodeProject }, { LocaleProvider }, live, nav, access] = await Promise.all([
      import("./CodeProject"),
      import("@k2b/ui"),
      import("../code-live"),
      import("@k2b/ssr/nav"),
      import("../../../access/v2"),
    ]);
    return { CodeProject, LocaleProvider, live, nav, access };
  } finally {
    dom.cleanup();
  }
};
const modules = isServer ? undefined : await load();
const waitFor = async (condition: () => boolean, label: string) => {
  for (let attempt = 0; attempt < 300; attempt++) {
    if (condition()) return;
    await Bun.sleep(10);
  }
  throw new Error(`Timed out waiting for ${label}`);
};

const account: NonNullable<CodePageReady["account"]> = {
  principal: { type: "service_account", serviceAccountId: "30000000-0000-4000-8000-000000000001" },
  status: "active",
  display: {
    displayName: "Code of info@",
    serviceAccountOwner: "code",
    serviceAccountDescription: "Service account of a mailbox",
    serviceAccountHref: "/admin/code?id=c_3mfa",
    serviceAccountHandle: "code-7k2q9m4xwt",
  },
};
const manager: AccessEntry = {
  id: "10000000-0000-4000-8000-000000000001",
  principal: { type: "user", userId: "20000000-0000-4000-8000-000000000001" },
  permission: "admin",
  displayName: "Manager",
  createdAt: "2026-12-05T00:00:00.000Z",
};

const onRights = (state: CodePageFixtureState, patch: Partial<CodePageReady> = {}): CodePageData => {
  const base = codePageFixture(state, "en");
  if (base.state.kind !== "ready") throw new Error("Expected a ready fixture");
  return {
    ...base,
    tab: "rights",
    state: {
      ...base.state,
      operationLabels: { "spaces.task.create": { title: "Create task", app: "Spaces", kind: "action" } },
      ...patch,
    },
  };
};

/** The refused Space without a page of its type, so neither the app's dialog nor its managers' page is a way on. */
const withoutPage = (data: CodePageData): CodePageData => {
  if (data.state.kind !== "ready") return data;
  const bare = <T extends { href: string | null }>(target: T): T => ({ ...target, href: null });
  const refusal = data.state.refusal;
  return {
    ...data,
    state: {
      ...data.state,
      targets: data.state.targets?.map((row) => ({ ...row, target: bare(row.target) })) ?? null,
      refusal: refusal?.call?.target ? { ...refusal, call: { ...refusal.call, target: bare(refusal.call.target) } } : refusal,
    },
  };
};

/** The newest run was refused a Query at the Space instead: a second right there, declared as a Query. */
const refusedQuery = (data: CodePageData): CodePageData => {
  if (data.state.kind !== "ready") return data;
  const all = data.state.words;
  const words = all?.current;
  const refusal = data.state.refusal;
  const rights = words?.mayDo.rights;
  const create = rights?.items.find((right) => right.operation === "spaces.task.create");
  if (!all || !words || !rights || !create || !refusal?.call) throw new Error("Expected the refused fixture");
  const list = { ...create, operation: "spaces.task.list", title: "List tasks", kind: "query" as const };
  return {
    ...data,
    state: {
      ...data.state,
      operationLabels: { ...data.state.operationLabels, "spaces.task.list": { title: "List tasks", app: "Spaces", kind: "query" } },
      words: { ...all, current: { ...words, mayDo: { ...words.mayDo, rights: { ...rights, items: [...rights.items, list] } } } },
      refusal: { ...refusal, call: { ...refusal.call, capability: "spaces.task.list", title: "List tasks" } },
    },
  };
};

const mount = (data: CodePageData, props: Partial<Parameters<NonNullable<typeof modules>["CodeProject"]>[0]> = {}) => {
  const { CodeProject, LocaleProvider, live } = modules!;
  const dom = createDomTestHarness();
  dom.document.documentElement.lang = "en";
  delegateEvents(["click", "input", "keydown"], dom.document);
  const follow = spyOn(live, "followCodeRuns").mockImplementation(() => () => {});
  const dispose = render(
    () =>
      createComponent(LocaleProvider, {
        locale: "en",
        get children() {
          return createComponent(CodeProject, { data, ...props });
        },
      }),
    dom.root,
  );
  const buttons = () => [...dom.document.querySelectorAll<HTMLButtonElement>("button")];
  const button = (label: string) => buttons().find((node) => node.textContent?.trim() === label);
  return {
    dom,
    button,
    async cleanup() {
      dispose();
      follow.mockRestore();
      await dom.settlePopupTimers();
      await dom.cleanup();
    },
  };
};

test.skipIf(isServer)("Give access opens the app's access dialog with the Code account proposed; only Save writes", async () => {
  const { access, nav } = modules!;
  const refresh = spyOn(nav, "refreshCurrentPath").mockResolvedValue("refreshed");
  const grant = mock(
    async (principal: AccessEntry["principal"], permission: "read" | "write"): Promise<AccessEntry> => ({
      id: "10000000-0000-4000-8000-000000000002",
      principal,
      permission,
      displayName: "Code of info@",
      createdAt: "2026-12-05T00:00:00.000Z",
    }),
  );
  const requests: CodeProjectAccessRequest[] = [];
  // The app's side: its own access dialog of the target, with the account at the level the operation needs.
  const open = async (request: CodeProjectAccessRequest) => {
    requests.push(request);
    return access.openAccessDialog({
      resourceName: "Logistics",
      target: request.target,
      initialEntries: [manager],
      pendingEntries: [{ ...request.account, permission: "write" }],
      grantAccess: (principal, permission) => grant(principal, permission as "read" | "write"),
      updateAccess: async () => {},
      revokeAccess: async () => {},
    });
  };
  const view = mount(onRights("refused", { account }), { access: { types: ["spaces.space"], open } });
  try {
    expect(view.button("Copy handle")).toBeUndefined();
    view.button("Give access")!.click();
    await waitFor(() => !!view.dom.document.querySelector('a[href="/admin/code?id=c_3mfa"]'), "the proposed row");
    expect(requests).toEqual([
      {
        target: { type: "spaces.space", id: "Lg8x2q" },
        operation: "spaces.task.create",
        // The kind comes from the declaration, so the app picks the level without a list of its own.
        kind: "action",
        // The handle stays on the page; the dialog gets the account's display only.
        account: {
          principal: account.principal,
          display: {
            displayName: "Code of info@",
            serviceAccountOwner: "code",
            serviceAccountAccess: "own",
            serviceAccountDescription: "Service account of a mailbox",
            serviceAccountHref: "/admin/code?id=c_3mfa",
          },
        },
      },
    ]);
    const row = view.dom.document.querySelector('a[href="/admin/code?id=c_3mfa"]')!.closest('li, [role="listitem"]')!;
    expect(row.textContent).toContain("New");
    expect(view.dom.document.body.textContent).toContain("Code of info@ gets Edit");
    // Opening proposes; nothing is written before Save.
    expect(grant).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
    await waitFor(() => !!view.button("Save"), "the Save button");
    view.button("Save")!.click();
    await waitFor(() => refresh.mock.calls.length > 0, "the page to load again");
    expect(grant).toHaveBeenCalledTimes(1);
    expect(grant.mock.calls[0]).toEqual([account.principal, "write"]);
  } finally {
    refresh.mockRestore();
    await view.cleanup();
  }
});

test.skipIf(isServer)("Give access hands the kind of the refused right, a Query as declared", async () => {
  const requests: CodeProjectAccessRequest[] = [];
  const open = async (request: CodeProjectAccessRequest) => {
    requests.push(request);
    return false;
  };
  const view = mount(refusedQuery(onRights("refused", { account })), { access: { types: ["spaces.space"], open } });
  try {
    view.button("Give access")!.click();
    await waitFor(() => requests.length > 0, "the request");
    expect(requests.map(({ operation, kind }) => ({ operation, kind }))).toEqual([{ operation: "spaces.task.list", kind: "query" }]);
  } finally {
    await view.cleanup();
  }
});

test.skipIf(isServer)("without the app's dialog or a page of the target, the refused right copies the account's handle", async () => {
  const write = mock(async (_text: string) => {});
  const view = mount(withoutPage(onRights("refused", { account })));
  const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: write } });
  try {
    expect(view.button("Give access")).toBeUndefined();
    view.button("Copy handle")!.click();
    await waitFor(() => write.mock.calls.length > 0, "the copy");
    expect(write.mock.calls[0]).toEqual(["code-7k2q9m4xwt"]);
  } finally {
    if (clipboard) Object.defineProperty(navigator, "clipboard", clipboard);
    await view.cleanup();
  }
});

test.skipIf(isServer)("the approval in Rights stands flat: sentence, difference, then switch on and see changes in one row", async () => {
  const ready = mount(onRights("waiting"));
  try {
    const section = ready.dom.document.querySelector('.cp-rx section[aria-labelledby="cp-rx-approval"]')!;
    const diff = [...section.querySelectorAll(".cp-diff li")].map((row) => row.textContent?.trim());
    // The sign is read out as a word before the line.
    expect(diff).toContain("+New: Also runs Mon–Fri at 08:00");
    expect(diff).toContain("+New: May now file documents · folder Delivery notes 2026");
    // No card of the v1 page in the section: the deeds stand in one row under the difference.
    expect(section.querySelector(".cloud-code__approval, .cloud-approval-slot")).toBeNull();
    const deeds = [...section.querySelectorAll(".cp-deeds > *")].map((node) => node.textContent?.trim());
    expect(deeds).toEqual(["Switch on version 5", "See changes"]);
    expect(section.querySelector(".cp-deeds a")!.getAttribute("href")).toContain("tab=versions");
    expect(section.textContent).toContain("It runs only once someone who manages");
  } finally {
    await ready.cleanup();
  }
  const pending = mount(onRights("approval"));
  try {
    const section = pending.dom.document.querySelector('.cp-rx section[aria-labelledby="cp-rx-approval"]')!;
    expect(section.textContent).toContain("Version 5 is waiting for an administrator’s approval.");
    expect(section.querySelectorAll(".cp-diff li").length).toBeGreaterThan(0);
    // An administrator decides it; this person cannot switch it on, and the same flat row keeps "See changes".
    expect(pending.button("Switch on version 5")).toBeUndefined();
    expect([...section.querySelectorAll(".cp-deeds > *")].map((node) => node.textContent?.trim())).toEqual(["See changes"]);
  } finally {
    await pending.cleanup();
  }
});

test.skipIf(isServer)("while an activation waits, the dialog says that it takes longer and blames nothing", async () => {
  const data = onRights("waiting");
  if (data.state.kind !== "ready") throw new Error("Expected a ready fixture");
  const activation = {
    id: "40000000-0000-4000-8000-000000000001",
    versionId: data.state.waiting!.id,
    state: "waiting",
    failure: { target: null, code: "activation_retry", reason: "Stored for the journal" },
  };
  const request = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(async () => Response.json({ data: activation }), { preconnect: () => {} }),
  );
  const view = mount(data);
  try {
    view.button("Switch on version 5")!.click();
    const inDialog = <T extends Element>(selector: string) => [...view.dom.document.querySelectorAll<T>(`.cloud-code__dialog ${selector}`)];
    await waitFor(() => inDialog("button").length > 0, "the dialog");
    inDialog<HTMLButtonElement>("button")
      .find((node) => node.textContent?.trim() === "Switch on version 5")!
      .click();
    const progress = () => inDialog('[role="status"]')[0]?.textContent?.trim();
    await waitFor(() => progress()?.includes("longer") ?? false, "the waiting activation");
    expect(progress()).toBe(
      `Switching on takes longer than usual. Cloud keeps trying by itself; version ${data.state.active!.number} keeps running meanwhile.`,
    );
  } finally {
    await view.cleanup();
    request.mockRestore();
  }
  const de = codePageMessages.resolve(["de"]).t;
  expect(de.takesLonger({ running: null })).toBe("Das Einschalten dauert länger als sonst. Cloud versucht es von selbst weiter.");
  expect(de.takesLonger({ running: 4 })).toBe(
    "Das Einschalten dauert länger als sonst. Cloud versucht es von selbst weiter; so lange läuft Version 4 weiter.",
  );
});
