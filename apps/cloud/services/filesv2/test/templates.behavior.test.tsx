import { afterEach, beforeEach, expect, mock, setSystemTime, test } from "bun:test";
import type { Principal } from "@k2b/cloud/contracts";
import type { JSX } from "solid-js";
import { delegateEvents, render } from "solid-js/web";
import { createDomTestHarness } from "../../../../../packages/ui/test/dom";
import type { FileTemplate } from "../src/template-contracts";

const item = {
  id: "11111111-1111-4111-8111-111111111111",
  name: "Minutes",
  description: "For the weekly meeting",
  filename: "minutes.md",
  size: 3,
  updatedAt: "2026-09-20T00:00:00Z",
};

let patch: { json: unknown; resolve: (response: Response) => void } | undefined;
let granted: { param: { id: string }; json: { principal: Principal } } | undefined;
const queries: { q: string; after?: string; signal: AbortSignal; resolve: (response: Response) => void }[] = [];
mock.module("../src/api/client", () => ({
  apiClient: {
    templates: {
      admin: {
        $get: async () => Response.json({ items: [item], next: null }),
        ":id": {
          grants: {
            $get: async () => Response.json([]),
            $post: async (input: NonNullable<typeof granted>) => {
              granted = input;
              return Response.json({
                id: "22222222-2222-4222-8222-222222222222",
                principal: input.json.principal,
                permission: "read",
                createdAt: "2026-09-20T00:00:00Z",
              });
            },
          },
          $patch: (input: { json: unknown }) =>
            new Promise<Response>((resolve) => {
              patch = { json: input.json, resolve };
            }),
        },
      },
      $get: ({ query }: { query: { q: string; after?: string } }, options: { init: { signal: AbortSignal } }) =>
        new Promise<Response>((resolve) => queries.push({ ...query, signal: options.init.signal, resolve })),
    },
  },
}));
/**
 * The shared access dialog (`@k2b/cloud/access/v2`) is tested where it lives, in its own browser tests, including its
 * search for people and machine accounts. Here it stands in as its props and the seams it calls on Save, so these
 * tests check what the templates give it and send through their grant transport.
 */
type DialogProps = {
  allowPublic?: boolean;
  allowAuthenticated?: boolean;
  allowAgents?: boolean;
  allowedLevels?: unknown;
  extraSections?: JSX.Element;
  grantAccess: (principal: Principal, permission: "read") => Promise<unknown>;
};
const dialogs: { props: DialogProps; close: (saved: boolean) => void }[] = [];
mock.module("@k2b/cloud/access/v2", () => ({
  openAccessDialog: (props: DialogProps) => new Promise<boolean>((close) => dialogs.push({ props, close })),
}));

let refreshes = 0;
const nav = await import("@k2b/ssr/nav");
mock.module("@k2b/ssr/nav", () => ({
  ...nav,
  refreshCurrentPath: () => {
    refreshes++;
  },
}));
mock.module("@k2b/cloud/browser/files", () => ({
  chooseFiles: async () => [new File(["new content"], "updated.md")],
}));

// Load the two screens after installing the transports. Each interaction gets a fresh document and its full timeout.
const loadScreens = async () => {
  const dom = createDomTestHarness();
  try {
    return {
      TemplatePicker: (await import("../src/frontend/Templates")).TemplatePicker,
      Templates: (await import("../src/frontend/admin-v2/Templates")).default,
      AdminLocationSchema: (await import("../src/frontend/admin-location")).AdminLocationSchema,
    };
  } finally {
    await dom.cleanup();
  }
};
const { TemplatePicker, Templates, AdminLocationSchema } = await loadScreens();

let cleanup = async () => {};
beforeEach(() => setSystemTime(new Date("2026-09-21T00:00:00Z")));
afterEach(async () => {
  await cleanup();
  queries.length = 0;
  patch = undefined;
  granted = undefined;
  dialogs.length = 0;
  refreshes = 0;
  setSystemTime();
});
const next = async () => {
  await Bun.sleep(0);
};
const mount = async () => {
  const dom = createDomTestHarness();
  delegateEvents(["click", "input", "submit", "keydown"], dom.document);
  const picked: (FileTemplate | null)[] = [];
  const dispose = render(() => <TemplatePicker close={(value) => picked.push(value)} />, dom.root);
  cleanup = async () => {
    dispose();
    await dom.settlePopupTimers();
    await dom.cleanup();
  };
  await next();
  const button = (name: string) =>
    Array.from(dom.document.querySelectorAll<HTMLButtonElement>("button")).find((el) => el.textContent?.trim() === name);
  const submit = (q: string) => {
    const input = dom.document.querySelector<HTMLInputElement>("input[type=search]")!;
    input.value = q;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.form!.requestSubmit();
  };
  return { dom, body: dom.document.body, button, submit, picked };
};

test("a new search hides the old templates and cursor, and clearing no matches returns to the catalog", async () => {
  const { dom, body, button, submit } = await mount();
  expect(body.querySelector('[data-k2-part="Dialog"]')).not.toBeNull();
  expect(queries[0]!.q).toBe("");
  queries[0]!.resolve(Response.json({ items: [item], next: item.id }));
  await next();
  expect(body.textContent).toContain(item.description);
  expect(button("More")).toBeDefined();
  submit("  absent  ");
  await next();
  expect(queries[1]!.q).toBe("absent");
  expect(body.textContent).not.toContain(item.name);
  expect(button("More")).toBeUndefined();
  queries[1]!.resolve(Response.json({ items: [], next: null }));
  await next();
  expect(body.textContent).toContain("No matching templates");
  expect(body.textContent).not.toContain("No templates available");
  button("clear the search")!.click();
  await next();
  expect(queries[2]!.q).toBe("");
  expect(queries[2]!.after).toBeUndefined();
  expect(dom.document.querySelector<HTMLInputElement>("input")!.value).toBe("");
  queries[2]!.resolve(Response.json({ items: [], next: null }));
  await next();
  expect(body.textContent).toContain("No templates available");
  expect(body.textContent).toContain("An administrator");
});

test("paging keeps the search, retries exactly that page and selects its file with the keyboard", async () => {
  const { body, button, submit, picked } = await mount();
  submit("Minutes");
  await next();
  expect(queries[0]!.signal.aborted).toBe(true);
  queries[1]!.resolve(Response.json({ items: [item], next: item.id }));
  await next();
  button("More")!.click();
  await next();
  expect(queries[2]!.q).toBe("Minutes");
  expect(queries[2]!.after).toBe(item.id);
  queries[2]!.resolve(Response.json({ code: "unavailable", message: "offline" }, { status: 503 }));
  await next();
  expect(button("More")).toBeUndefined();
  expect(body.textContent).not.toContain(item.filename);
  body.querySelector<HTMLButtonElement>('[data-k2-part="Failed"] button')!.click();
  await next();
  expect(queries[3]!.after).toBe(item.id);
  const later = { ...item, id: "22222222-2222-4222-8222-222222222222", name: "Minutes II", filename: "minutes2.md" };
  queries[3]!.resolve(Response.json({ items: [later], next: null }));
  await next();
  queries[0]!.resolve(Response.json({ items: [item], next: item.id }));
  await next();
  expect(body.textContent).not.toContain(item.filename);
  expect(button("First page")).toBeDefined();
  const option = body.querySelector<HTMLElement>('[role="option"]')!;
  option.focus();
  option.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  expect(picked).toEqual([later]);
});

test("leaving the picker aborts a pending request", async () => {
  const { button, picked } = await mount();
  button("Close")!.click();
  expect(picked).toEqual([null]);
  await cleanup();
  cleanup = async () => {};
  expect(queries[0]!.signal.aborted).toBe(true);
});

const mountAdmin = async () => {
  const dom = createDomTestHarness();
  const location = AdminLocationSchema.parse({ view: "templates" });
  delegateEvents(["click", "input", "keydown"], dom.document);
  const dispose = render(
    () => (
      <Templates
        nav={{ title: "Administration", icon: "settings", groups: [] }}
        clock={{ now: "2026-09-21T00:00:00Z", dateConfig: { timeZone: "UTC", locale: "en" } }}
        templates={{ items: [item], next: null }}
        location={location}
      />
    ),
    dom.root,
  );
  cleanup = async () => {
    dispose();
    await dom.settlePopupTimers();
    await dom.cleanup();
  };
  await next();
  const dialog = () => dom.document.querySelector<HTMLElement>('[data-k2-part="Dialog"]');
  return { dom, dialog };
};
for (const kind of ["standalone", "agent"] as const) {
  test(`template access saves the selected ${kind} through the grant transport`, async () => {
    const { dom } = await mountAdmin();
    const machineId = kind === "agent" ? "33333333-3333-4333-8333-333333333333" : "44444444-4444-4444-8444-444444444444";
    dom.root.querySelector<HTMLButtonElement>('button[aria-label="Edit access"]')!.click();
    await next();
    const { props, close } = dialogs[0]!;
    // Templates offer no public access and one level, Use; all signed-in people and machine accounts stay available.
    expect(props.allowPublic).toBeFalsy();
    expect(props.allowAuthenticated).not.toBe(false);
    expect(props.allowAgents).not.toBe(false);
    expect(props.allowedLevels).toEqual([{ level: "read", label: "Use" }]);
    // The dialog keeps the template's own hint: without an entry it stays in administration.
    const extras = dom.document.createElement("div");
    dom.root.append(extras);
    const disposeExtras = render(() => props.extraSections, extras);
    try {
      expect(extras.textContent).toContain("Without an access entry, this template is only visible in administration.");
    } finally {
      disposeExtras();
    }
    // Save sends the picked account through the template's grant transport
    expect(granted).toBeUndefined();
    await props.grantAccess({ type: "service_account", serviceAccountId: machineId }, "read");
    expect(granted).toEqual({
      param: { id: item.id },
      json: {
        principal: { type: "service_account", serviceAccountId: machineId },
      },
    });
    close(true);
    await next();
    expect(refreshes).toBe(1);
  });
}

test("editing a template sends metadata and replacement bytes together and keeps a pending save open", async () => {
  const { dom, dialog } = await mountAdmin();
  dom.root.querySelector<HTMLButtonElement>("tbody tr .k2-row-open")!.click();
  await next();
  const opened = dialog()!;
  expect(opened.textContent).toContain("Edit template");
  const button = (name: string) =>
    Array.from(opened.querySelectorAll<HTMLButtonElement>("button")).find((el) => el.textContent?.trim() === name)!;
  const name = opened.querySelector<HTMLInputElement>('input[maxlength="160"]')!;
  name.value = "Updated minutes";
  name.dispatchEvent(new Event("input", { bubbles: true }));
  button("Replace").click();
  await next();
  button("Save").click();
  await next();
  expect(patch?.json).toEqual({
    name: "Updated minutes",
    description: item.description,
    file: { filename: "updated.md", content: btoa("new content") },
  });
  opened.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  await next();
  expect(dialog()).toBe(opened);
  expect(button("Cancel").disabled).toBe(true);
  expect(refreshes).toBe(0);
  patch!.resolve(Response.json({ ...item, name: "Updated minutes" }));
  await next();
  expect(dialog()).toBeNull();
  expect(refreshes).toBe(1);
});
