import { afterEach, expect, mock, test } from "bun:test";
import type { Principal } from "@k2b/cloud/contracts";
import { createComponent, type JSX } from "solid-js";
import { delegateEvents, render } from "solid-js/web";
import { createDomTestHarness } from "../../ui/test/dom";

const item = {
  id: "11111111-1111-4111-8111-111111111111",
  name: "Minutes",
  description: "",
  filename: "minutes.md",
  size: 3,
  updatedAt: "2026-09-20T00:00:00Z",
};
let patch: { json: unknown; resolve: (response: Response) => void } | undefined;
let searchResponse: Promise<Response> | undefined;
let granted: { param: { id: string }; json: { principal: Principal } } | undefined;
mock.module("../src/api/client", () => ({
  apiClient: {
    templates: {
      $get: async () => searchResponse ?? Response.json({ items: [], next: null }),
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
/** Waits for the condition; the test's own timeout bounds it. */
const until = async (condition: () => boolean) => {
  while (!condition()) await Bun.sleep(10);
};
const flush = async () => {
  for (let i = 0; i < 60; i++) await Promise.resolve();
};
let cleanup = () => {};
afterEach(() => {
  cleanup();
  searchResponse = undefined;
  patch = undefined;
  granted = undefined;
});

test("the template picker hides stale choices and distinguishes no matches", async () => {
  const dom = createDomTestHarness();
  const { TemplateList } = await import("../src/frontend/Templates");
  delegateEvents(["input", "submit", "click"]);
  searchResponse = Promise.resolve(Response.json({ items: [item], next: null }));
  const dispose = render(() => createComponent(TemplateList, {}), dom.root);
  cleanup = () => {
    dispose();
    dom.cleanup();
  };
  await flush();
  expect(dom.root.textContent).toContain(item.name);
  const next = Promise.withResolvers<Response>();
  searchResponse = next.promise;
  const input = dom.root.querySelector("input")!;
  input.value = "missing";
  input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  dom.root.querySelector("form")!.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }));
  await flush();
  expect(dom.root.textContent).not.toContain(item.name);
  next.resolve(Response.json({ items: [], next: null }));
  await flush();
  expect(dom.root.textContent).toContain("No matching templates");
  expect(dom.root.textContent).toContain("Clear search");
});
for (const kind of ["standalone", "agent"] as const) {
  test(`template access saves the selected ${kind} through the grant transport`, async () => {
    const dom = createDomTestHarness();
    const machine = { id: "33333333-3333-4333-8333-333333333333", name: `Atlas ${kind}` };
    const { TemplateList } = await import("../src/frontend/Templates");
    delegateEvents(["input", "click"]);
    const dispose = render(() => createComponent(TemplateList, { admin: true }), dom.root);
    cleanup = () => {
      dispose();
      dialogs.length = 0;
      dom.cleanup();
    };
    await flush();
    [...dom.root.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent?.includes("Who can use this template?"))!
      .click();
    await until(() => dialogs.length === 1);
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
    await props.grantAccess({ type: "service_account", serviceAccountId: machine.id }, "read");
    expect(granted).toEqual({
      param: { id: item.id },
      json: {
        principal: { type: "service_account", serviceAccountId: machine.id },
      },
    });
    close(true);
    await flush();
  });
}
test("template editing publishes metadata and replacement bytes in one request and cannot dismiss a pending save", async () => {
  const dom = createDomTestHarness();
  const { TemplateList } = await import("../src/frontend/Templates");
  const dispose = render(() => createComponent(TemplateList, { admin: true }), dom.root);
  cleanup = () => {
    dispose();
    dom.cleanup();
  };
  await flush();
  [...dom.root.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.includes("Edit"))!.click();
  await flush();
  const dialog = dom.document.querySelector("dialog")!;
  const name = dialog.querySelector<HTMLInputElement>('input[maxlength="160"]')!;
  name.value = "Updated minutes";
  name.dispatchEvent(new Event("input", { bubbles: true }));
  const file = dialog.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(file, "files", { configurable: true, value: [new File(["new content"], "updated.md")] });
  file.dispatchEvent(new Event("change", { bubbles: true }));
  await flush();
  dialog.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  await flush();
  expect(patch?.json).toEqual({ name: "Updated minutes", description: "", file: { filename: "updated.md", content: btoa("new content") } });
  dialog.dispatchEvent(new Event("cancel", { cancelable: true }));
  await flush();
  expect(dom.document.querySelector("dialog")).toBe(dialog);
  patch!.resolve(Response.json({ ...item, name: "Updated minutes" }));
  await flush();
  expect(dom.document.querySelector("dialog")).toBeNull();
  dispose();
  const { openTemplatePicker } = await import("../src/frontend/Templates");
  const result = openTemplatePicker();
  await flush();
  expect(dom.document.body.textContent).toContain("No templates available");
  expect(dom.document.querySelector(".filesv2-template-list")).not.toBeNull();
  dom.document.querySelector<HTMLButtonElement>('button[aria-label="close dialog"]')!.click();
  expect(await result).toBeNull();
});
