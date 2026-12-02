import { afterAll, afterEach, describe, expect, mock, test } from "bun:test";
import type { PickedPrincipal } from "@k2b/cloud/access/v2";
import { createComponent, createSignal } from "solid-js";
import { delegateEvents, isServer, render } from "solid-js/web";
import { createDomTestHarness } from "../../ui/test/dom";
import type { AdminLocation } from "../src/frontend/admin-location";
import type { MachineGrant } from "../src/frontend/admin-v2/Machines";
import type { MachineStorage } from "../src/machine-contracts";

const moduleDom = isServer ? undefined : createDomTestHarness();
afterAll(() => moduleDom?.cleanup());
const calls: { kind: string; input: unknown; resolve: (response: Response) => void }[] = [];
const pickers: { onChange: (value: PickedPrincipal[]) => void; target?: { id: string } }[] = [];
if (!isServer) {
  const request = (kind: string) => (input: unknown) =>
    new Promise<Response>((resolve) => calls.push({ kind, input: structuredClone(input), resolve }));
  mock.module("../src/api/client", () => ({
    apiClient: {
      admin: {
        "machine-storage": {
          $post: request("create"),
          ":id": { grants: { $post: request("grant"), ":accessId": { $delete: request("revoke") } } },
        },
      },
    },
  }));
  mock.module("@k2b/cloud/access/v2", () => ({
    PrincipalPicker: (props: (typeof pickers)[number]) => {
      pickers.push(props);
      return null;
    },
  }));
  const nav = await import("@k2b/ssr/nav");
  mock.module("@k2b/ssr/nav", () => ({ ...nav, refreshCurrentPath: () => {} }));
}
const settle = async () => {
  for (let index = 0; index < 30; index++) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
};
const button = (root: ParentNode, name: string) =>
  [...root.querySelectorAll<HTMLButtonElement>("button")].find((node) => node.textContent?.trim() === name)!;
const storage = (id: string): MachineStorage => ({
  id,
  baseId: id,
  owner: { id: `owner-${id}`, name: id, kind: "agent" },
  area: "cloud",
  state: "active",
});
const picked = (id: string): PickedPrincipal => ({
  principal: { type: "service_account", serviceAccountId: id },
  display: { displayName: id, serviceAccountKind: "agent" },
});

describe("machine mutation retries keep their original intent", () => {
  if (isServer) {
    test.skip("requires the package DOM runner", () => {});
    return;
  }
  let cleanup = async () => {};
  afterEach(async () => {
    await cleanup();
    calls.length = 0;
    pickers.length = 0;
  });
  const mount = async () => {
    const { createMachines } = await import("../src/frontend/admin-v2/Machines");
    const { AdminLocationSchema } = await import("../src/frontend/admin-location");
    const [location, setLocation] = createSignal<AdminLocation>(AdminLocationSchema.parse({ view: "machines", open: "A" }));
    const [creating, setCreating] = createSignal(false);
    const dom = createDomTestHarness();
    delegateEvents(["click"]);
    let machines: ReturnType<typeof createMachines> | undefined;
    const dispose = render(() => {
      machines = createMachines({
        location,
        storages: () => ({ items: [storage("A"), storage("B")], next: null }),
        creating,
        onCreating: setCreating,
      });
      return createComponent(machines.Dialogs, {});
    }, dom.root);
    cleanup = async () => {
      dispose();
      await dom.settlePopupTimers();
      await dom.cleanup();
    };
    await settle();
    return {
      dom,
      machines: machines!,
      select: (id: string) => setLocation(AdminLocationSchema.parse({ view: "machines", open: id })),
      setCreating,
    };
  };

  test.each(["grant", "create"])("a failed %s never retries the next storage or principal", async (kind) => {
    const { dom, machines, select, setCreating } = await mount();
    if (kind === "grant") machines.startGrant();
    else setCreating(true);
    await settle();
    const picker = kind === "grant" ? pickers.find((entry) => entry.target?.id === "A")! : pickers.find((entry) => !entry.target)!;
    picker.onChange([picked("principal-a")]);
    await settle();
    const dialog = () => [...dom.document.querySelectorAll<HTMLElement>('[role="dialog"]')].at(-1)!;
    button(dialog(), kind === "grant" ? "Grant access" : "Create storage").click();
    await settle();
    const agreed = calls[0]!.input;
    calls[0]!.resolve(Response.json({ code: "unavailable", message: "Offline" }, { status: 503 }));
    await settle();
    select("B");
    await settle();
    (kind === "grant" ? pickers.find((entry) => entry.target?.id === "B")! : picker).onChange([picked("principal-b")]);
    button(dom.document, "Try again").click();
    await settle();
    expect(calls).toHaveLength(2);
    expect(calls[1]!.input).toEqual(agreed);
    calls[1]!.resolve(Response.json({}));
    await settle();
  });

  test("independent grant revocations both run and keep the first busy across another completion", async () => {
    const { dom, machines } = await mount();
    const grant = (id: string): MachineGrant => ({
      id,
      principal: { type: "user", userId: id },
      permission: "read",
      path: id,
      displayName: id,
    });
    const running: Promise<void>[] = [];
    for (const id of ["grant-a", "grant-b"]) {
      running.push(machines.revoke(storage("A"), grant(id)));
      await settle();
      const question = dom.document.querySelector('[role="alertdialog"]')!;
      button(question, "Revoke").click();
      await settle();
    }
    expect(calls.map((call) => call.input)).toEqual([
      { param: { id: "A", accessId: "grant-a" } },
      { param: { id: "A", accessId: "grant-b" } },
    ]);
    expect(machines.revoking("A", "grant-a")).toBe(true);
    calls[1]!.resolve(Response.json({}));
    await settle();
    expect(machines.revoking("A", "grant-a")).toBe(true);
    expect(machines.revoking("A", "grant-b")).toBe(false);
    await machines.revoke(storage("A"), grant("grant-a"));
    expect(calls).toHaveLength(2);
    calls[0]!.resolve(Response.json({}));
    await Promise.all(running);
    await settle();
  });

  test.each(["grant", "create"])("a failed %s stays retryable when another change is running", async (kind) => {
    const { dom, machines, setCreating } = await mount();
    if (kind === "grant") machines.startGrant();
    else setCreating(true);
    await settle();
    const picker = kind === "grant" ? pickers.find((entry) => entry.target?.id === "A")! : pickers.find((entry) => !entry.target)!;
    const dialog = () => [...dom.document.querySelectorAll<HTMLElement>('[role="dialog"]')].at(-1)!;
    const submit = () => button(dialog(), kind === "grant" ? "Grant access" : "Create storage");
    picker.onChange([picked("principal-a")]);
    await settle();
    submit().click();
    await settle();
    const agreed = calls[0]!.input;
    calls[0]!.resolve(Response.json({ code: "unavailable", message: "Offline" }, { status: 503 }));
    await settle();
    picker.onChange([picked("principal-b")]);
    await settle();
    submit().click();
    await settle();
    button(dom.document, "Try again").click();
    await settle();
    expect(calls).toHaveLength(2);
    expect(button(dom.document, "Try again")).toBeDefined();
    calls[1]!.resolve(Response.json({}));
    await settle();
    button(dom.document, "Try again").click();
    await settle();
    expect(calls).toHaveLength(3);
    expect(calls[2]!.input).toEqual(agreed);
    calls[2]!.resolve(Response.json({}));
    await settle();
  });
});
