import { afterAll, afterEach, describe, expect, mock, test } from "bun:test";
import type { PickedPrincipal } from "@k2b/cloud/access/v2";
import { createComponent, createSignal } from "solid-js";
import { delegateEvents, isServer, render } from "solid-js/web";
import { createDomTestHarness } from "../../../../../packages/ui/test/dom";
import type { AdminLocation } from "../src/frontend/admin-location";
import type { MachineGrant } from "../src/frontend/admin-v2/Machines";
import type { MachineStorage } from "../src/machine-contracts";

const moduleDom = isServer ? undefined : createDomTestHarness();
afterAll(() => moduleDom?.cleanup());
const calls: { kind: string; input: unknown; resolve: (response: Response) => void }[] = [];
let refreshes = 0;
const pickers: {
  onChange: (value: PickedPrincipal[]) => void;
  target?: { id: string };
  serviceAccountOwner?: string;
  allowSharedAgents?: boolean;
}[] = [];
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
  mock.module("@k2b/ssr/nav", () => ({
    ...nav,
    refreshCurrentPath: () => {
      refreshes++;
    },
  }));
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
  owner: { id: `owner-${id}`, name: id },
  area: "cloud",
  state: "active",
});
const picked = (id: string): PickedPrincipal => ({
  principal: { type: "service_account", serviceAccountId: id },
  display: { displayName: id, serviceAccountOwner: "organization" },
});

describe("machine forms retry the current draft; revocations keep their confirmed intent", () => {
  if (isServer) {
    test.skip("requires the package DOM runner", () => {});
    return;
  }
  let cleanup = async () => {};
  afterEach(async () => {
    await cleanup();
    calls.length = 0;
    pickers.length = 0;
    refreshes = 0;
  });
  const mount = async () => {
    const { Workspace } = await import("@k2b/ui/v2");
    await import(new URL("./v2/attach-live.js", import.meta.resolve("@k2b/ui")).href);
    const { createMachines } = await import("../src/frontend/admin-v2/Machines");
    const { AdminLocationSchema } = await import("../src/frontend/admin-location");
    const [location, setLocation] = createSignal<AdminLocation>(AdminLocationSchema.parse({ view: "machines", open: "A" }));
    const [creating, setCreating] = createSignal(false);
    const [storages, setStorages] = createSignal({ items: [storage("A"), storage("B")], next: null });
    const dom = createDomTestHarness();
    delegateEvents(["click"]);
    let machines: ReturnType<typeof createMachines> | undefined;
    const dispose = render(() => {
      machines = createMachines({
        location,
        storages,
        creating,
        onCreating: setCreating,
      });
      const Dialogs = machines.Dialogs;
      return createComponent(Workspace, {
        get children() {
          return createComponent(Dialogs, {});
        },
      });
    }, dom.root);
    cleanup = async () => {
      dispose();
      await dom.settlePopupTimers();
      await dom.cleanup();
    };
    await settle();
    expect(dom.document.querySelector("[data-k2-toaster]")).not.toBeNull();
    return {
      dom,
      machines: machines!,
      select: (id?: string) => setLocation(AdminLocationSchema.parse({ view: "machines", open: id })),
      setStorages,
      setCreating,
    };
  };

  test.each(["grant", "create"])("a failed %s retries the current fields and closes its own form", async (kind) => {
    const { dom, machines, setCreating } = await mount();
    if (kind === "grant") machines.startGrant();
    else setCreating(true);
    await settle();
    const picker = kind === "grant" ? pickers.find((entry) => entry.target?.id === "A")! : pickers.find((entry) => !entry.target)!;
    // An account of a person never gets a storage, so nobody is offered one.
    expect(picker.serviceAccountOwner).toBe("organization");
    // Somebody who manages a shared agent can give it access to a storage, but a shared agent never has one of its own.
    expect(picker.allowSharedAgents).toBe(kind === "grant" ? true : undefined);
    picker.onChange([picked("principal-a")]);
    await settle();
    const dialog = [...dom.document.querySelectorAll<HTMLElement>('[role="dialog"]')].at(-1)!;
    const submit = button(dialog, kind === "grant" ? "Grant access" : "Create storage");
    submit.click();
    await settle();
    calls[0]!.resolve(Response.json({ code: "unavailable", message: "Offline" }, { status: 503 }));
    await settle();
    picker.onChange([picked("principal-b")]);
    if (kind === "grant") {
      const input = dialog.querySelector<HTMLInputElement>('input[placeholder="/"]')!;
      input.value = "corrected/path";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await import(new URL("./v2/select-live.js", import.meta.resolve("@k2b/ui")).href);
      dialog.querySelector<HTMLButtonElement>('[role="combobox"]')!.click();
      await settle();
      [...dom.document.querySelectorAll<HTMLElement>('[role="option"]')]
        .find((option) => option.textContent?.trim() === "Read and write")!
        .click();
    }
    await settle();
    button(dom.document, "Try again").click();
    await settle();
    expect(calls).toHaveLength(2);
    expect(calls[1]!.input).toEqual(
      kind === "grant"
        ? {
            param: { id: "A" },
            json: { principal: picked("principal-b").principal, path: "corrected/path", permission: "write" },
          }
        : { json: { ownerId: "principal-b", area: "cloud" } },
    );
    calls[1]!.resolve(Response.json({}));
    await settle();
    expect(submit.isConnected).toBe(false);
    expect(dom.document.querySelector('[role="dialog"]')).toBeNull();
  });

  test.each(["back", "another storage", "removed storage"])("a grant closes and is forgotten after %s", async (reason) => {
    const { dom, machines, select, setStorages } = await mount();
    machines.startGrant();
    await settle();
    const picker = pickers.at(-1)!;
    picker.onChange([picked("principal-a")]);
    await settle();
    const submit = button(dom.document, "Grant access");
    if (reason === "removed storage") setStorages({ items: [storage("B")], next: null });
    else select(reason === "back" ? undefined : "B");
    await settle();
    expect(submit.isConnected).toBe(false);
    expect(calls).toHaveLength(0);
    setStorages({ items: [storage("A"), storage("B")], next: null });
    select("A");
    await settle();
    expect(button(dom.document, "Grant access")).toBeUndefined();
    machines.startGrant();
    await settle();
    expect(pickers.at(-1)).not.toBe(picker);
    expect(button(dom.document, "Grant access").disabled).toBe(true);
  });

  test.each([
    ["grant", "first save"],
    ["grant", "retry"],
    ["create", "first save"],
    ["create", "retry"],
  ])("a successful %s %s keeps edits made while saving for the next press", async (kind, attempt) => {
    const { dom, machines, setCreating } = await mount();
    if (kind === "grant") machines.startGrant();
    else setCreating(true);
    await settle();
    const picker = kind === "grant" ? pickers.find((entry) => entry.target?.id === "A")! : pickers.find((entry) => !entry.target)!;
    picker.onChange([picked("principal-a")]);
    await settle();
    const dialog = [...dom.document.querySelectorAll<HTMLElement>('[role="dialog"]')].at(-1)!;
    const submit = button(dialog, kind === "grant" ? "Grant access" : "Create storage");
    submit.click();
    await settle();
    if (attempt === "retry") {
      calls[0]!.resolve(Response.json({ code: "unavailable", message: "Offline" }, { status: 503 }));
      await settle();
      button(dom.document, "Try again").click();
      await settle();
    }
    const active = calls.length - 1;
    expect(calls[active]!.input).toEqual(
      kind === "grant"
        ? { param: { id: "A" }, json: { principal: picked("principal-a").principal, path: "", permission: "read" } }
        : { json: { ownerId: "principal-a", area: "cloud" } },
    );
    picker.onChange([picked("principal-b")]);
    if (kind === "grant") {
      const input = dialog.querySelector<HTMLInputElement>('input[placeholder="/"]')!;
      input.value = "newer/path";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await import(new URL("./v2/select-live.js", import.meta.resolve("@k2b/ui")).href);
      dialog.querySelector<HTMLButtonElement>('[role="combobox"]')!.click();
      await settle();
      [...dom.document.querySelectorAll<HTMLElement>('[role="option"]')]
        .find((option) => option.textContent?.trim() === "Read and write")!
        .click();
    }
    calls[active]!.resolve(Response.json({}));
    await settle();
    expect(submit.isConnected).toBe(true);
    expect(submit.getAttribute("aria-busy")).not.toBe("true");
    expect(refreshes).toBe(0);
    if (kind === "grant") {
      expect(dialog.querySelector<HTMLInputElement>('input[placeholder="/"]')!.value).toBe("newer/path");
      expect(dialog.querySelector('[role="combobox"]')!.textContent).toContain("Read and write");
    }
    submit.click();
    await settle();
    expect(calls).toHaveLength(active + 2);
    expect(calls[active + 1]!.input).toEqual(
      kind === "grant"
        ? { param: { id: "A" }, json: { principal: picked("principal-b").principal, path: "newer/path", permission: "write" } }
        : { json: { ownerId: "principal-b", area: "cloud" } },
    );
    calls[active + 1]!.resolve(Response.json({}));
    await settle();
    expect(submit.isConnected).toBe(false);
    expect(refreshes).toBe(1);
  });

  test.each(["grant", "create"])("cancelling a failed %s unmounts its bound button", async (kind) => {
    const { dom, machines, setCreating } = await mount();
    if (kind === "grant") machines.startGrant();
    else setCreating(true);
    await settle();
    const picker = kind === "grant" ? pickers.find((entry) => entry.target?.id === "A")! : pickers.find((entry) => !entry.target)!;
    picker.onChange([picked("principal-a")]);
    await settle();
    const dialog = [...dom.document.querySelectorAll<HTMLElement>('[role="dialog"]')].at(-1)!;
    const submit = button(dialog, kind === "grant" ? "Grant access" : "Create storage");
    submit.click();
    await settle();
    calls[0]!.resolve(Response.json({ code: "unavailable", message: "Offline" }, { status: 503 }));
    await settle();
    button(dialog, "Cancel").click();
    await settle();
    expect(submit.isConnected).toBe(false);
    expect(calls).toHaveLength(1);
  });

  test.each(["grant", "create"])("cancelling a failed %s unmounts its button and refuses Retry", async (kind) => {
    const { dom, machines, setCreating } = await mount();
    if (kind === "grant") machines.startGrant();
    else setCreating(true);
    await settle();
    const picker = kind === "grant" ? pickers.find((entry) => entry.target?.id === "A")! : pickers.find((entry) => !entry.target)!;
    picker.onChange([picked("principal-a")]);
    await settle();
    const dialog = [...dom.document.querySelectorAll<HTMLElement>('[role="dialog"]')].at(-1)!;
    const submit = button(dialog, kind === "grant" ? "Grant access" : "Create storage");
    submit.click();
    await settle();
    calls[0]!.resolve(Response.json({ code: "unavailable", message: "Offline" }, { status: 503 }));
    await settle();
    button(dialog, "Cancel").click();
    await settle();
    expect(submit.isConnected).toBe(false);
    const retry = button(dom.document, "Try again");
    expect(retry).toBeDefined();
    retry.click();
    await settle();
    expect(calls).toHaveLength(1);
    expect(dom.document.body.textContent).toContain("This cannot be tried again here now.");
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

  test("create and grant forms run independently and close only their own form", async () => {
    const { dom, machines, setCreating } = await mount();
    machines.startGrant();
    await settle();
    pickers.find((entry) => entry.target?.id === "A")!.onChange([picked("grant-principal")]);
    await settle();
    const grantButton = button(dom.document, "Grant access");
    grantButton.click();
    await settle();
    setCreating(true);
    await settle();
    pickers.find((entry) => !entry.target)!.onChange([picked("create-owner")]);
    await settle();
    const createButton = button(dom.document, "Create storage");
    createButton.click();
    await settle();
    expect(calls.map((call) => call.kind)).toEqual(["grant", "create"]);
    expect(grantButton.getAttribute("aria-busy")).toBe("true");
    expect(createButton.getAttribute("aria-busy")).toBe("true");
    calls[0]!.resolve(Response.json({}));
    await settle();
    expect(grantButton.isConnected).toBe(false);
    expect(createButton.isConnected).toBe(true);
    expect(createButton.getAttribute("aria-busy")).toBe("true");
    calls[1]!.resolve(Response.json({}));
    await settle();
    expect(createButton.isConnected).toBe(false);
  });
});
