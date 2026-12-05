import { expect, mock, spyOn, test } from "bun:test";
import { createComponent } from "solid-js";
import { delegateEvents, isServer, render } from "solid-js/web";
import { createDomTestHarness } from "../../../../../ui/test/dom";
import type { AccessEntry } from "../../../contracts/shared";
import { type CodePageFixtureState, codePageFixture } from "../code-page.fixture";
import type { CodePageData, CodePageReady } from "../data";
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
    serviceAccountKind: "code",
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
        // The handle stays on the page; the dialog gets the account's display only.
        account: {
          principal: account.principal,
          display: {
            displayName: "Code of info@",
            serviceAccountKind: "code",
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

test.skipIf(isServer)("without the app's dialog for the target, the refused right copies the account's handle", async () => {
  const write = mock(async (_text: string) => {});
  const view = mount(onRights("refused", { account }));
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

test.skipIf(isServer)("the approval in Rights: a version ready to switch on shows its difference, one for an admin waits", async () => {
  const ready = mount(onRights("waiting"));
  try {
    // What changes against the running version, beside the shared approval frame that switches it on.
    const diff = [...ready.dom.document.querySelectorAll(".cp-rx .cp-diff li")].map((row) => row.textContent?.trim());
    expect(diff).toContain("+Also runs Mon–Fri at 08:00");
    expect(diff).toContain("+May now file documents · folder Delivery notes 2026");
    expect(ready.dom.document.querySelector(".cp-rx .cloud-code__approval")).not.toBeNull();
    expect(ready.button("Switch on version 5")).toBeDefined();
  } finally {
    await ready.cleanup();
  }
  const pending = mount(onRights("approval"));
  try {
    const card = pending.dom.document.querySelector(".cp-rx .cloud-code__approval");
    expect(card).not.toBeNull();
    expect(card!.textContent).toContain("Version 5 is waiting for an administrator’s approval.");
    expect(pending.dom.document.querySelectorAll(".cp-rx .cp-diff li").length).toBeGreaterThan(0);
    // An administrator decides it; this person cannot switch it on.
    expect(pending.button("Switch on version 5")).toBeUndefined();
  } finally {
    await pending.cleanup();
  }
});
