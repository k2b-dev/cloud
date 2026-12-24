import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { createComponent, createSignal } from "solid-js";
import { render } from "solid-js/web";
import { createDomTestHarness, type DomTestHarness } from "../../../../../packages/ui/test/dom";
import type { ActionView, Authenticator } from "./authenticator";
import type { Installation } from "./install";
import type { Preferences } from "./preferences";
import type { Binding } from "./storage";
import type { Vault } from "./vault";

let dom: DomTestHarness;
let clouds = 0;
let vaultStatus: ReturnType<Vault["status"]> = "open";
let setups = 0;
let failSetup = false;
let waitingAction = false;
const actionReads: string[] = [];
const actionView: ActionView = {
  actionId: "action-id",
  app: { id: "files", name: "Files" },
  requester: { app: { id: "assistant", name: "Assistant" }, title: null },
  sentence: "Remove file",
  assurance: "standard",
  createdAt: new Date().toISOString(),
  expiresAt: new Date(Date.now() + 60_000).toISOString(),
  message: null,
  details: [],
  truncated: false,
  argsDigest: "input",
  digest: "unused",
};
const keys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);

beforeEach(() => {
  dom = createDomTestHarness();
  failSetup = false;
  waitingAction = false;
  actionReads.length = 0;
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: dom.window.localStorage });
});
afterEach(() => dom.cleanup());

// The shell is under test, not key storage or the network: an open vault with `clouds` paired Clouds.
mock.module("./vault", () => ({
  createVault: (): Vault => {
    const [status, setStatus] = createSignal(vaultStatus);
    return {
      header: () => undefined,
      status,
      unlock: async () => {},
      setup: async () => {
        setups++;
        if (failSetup) throw new Error("storage");
        setStatus("open");
      },
      reset: async () => {},
      cancelPending: () => {},
      retryAfter: () => 0,
      session: () => {
        throw new Error("not used");
      },
    };
  },
}));
mock.module("./authenticator", () => ({
  consumePairingLocation: () => undefined,
  failure: () => "unavailable",
  createAuthenticator: (): Authenticator => {
    const bindings = Array.from(
      { length: clouds },
      (_, i): Binding => ({
        id: `cloud-${i}`,
        label: `Cloud ${i}`,
        name: `Cloud ${i}`,
        issuer: `http://cloud-${i}.localhost`,
        deviceId: `device-${i}`,
        key: { privateKey: keys.privateKey, publicKey: { kty: "EC", crv: "P-256", x: "unused", y: "unused" } },
      }),
    );
    const noop = async () => {};
    return {
      bindings: () => bindings,
      states: () =>
        Object.fromEntries(
          bindings.map((binding) => [
            binding.id,
            { requests: [], changes: [], actions: waitingAction ? [actionView] : [], moreChanges: 0, moreActions: 0 },
          ]),
        ),
      now: Date.now,
      online: () => true,
      storageError: () => false,
      changed: noop,
      client: async () => {
        throw new Error("No network in this test");
      },
      stored: async () => undefined,
      account: async () => {
        throw new Error("No network in this test");
      },
      action: async (_binding, actionId) => {
        actionReads.push(actionId);
        return actionView;
      },
      act: noop,
      decideChange: noop,
      decide: noop,
      recheck: noop,
      revoke: noop,
      syncPush: noop,
      forget: noop,
      rename: noop,
    };
  },
}));
mock.module("./install", () => ({
  installationPlatform: () => "generic",
  onApplePhone: () => false,
  embedded: () => false,
  createInstallation: (): Installation => ({
    installed: () => true,
    busy: () => false,
    requested: () => false,
    failed: () => false,
    install: async () => {},
    platform: "generic",
    canPrompt: () => false,
    shouldIntroduce: () => false,
    markIntroduced: () => {},
  }),
}));

const preferences: Preferences = {
  locale: () => "en",
  language: () => "en",
  theme: () => "light",
  setLanguage: () => {},
  setTheme: () => {},
};

async function renderApp(count: number) {
  clouds = count;
  const { App } = await import("./App");
  const dispose = render(() => createComponent(App, { preferences }), dom.root);
  await Bun.sleep(20);
  return dispose;
}

const regions = () => [...(dom.root.querySelector(".auth-app")?.children ?? [])].map((element) => element.tagName.toLowerCase());

test("only the Cloud list scrolls; header and recovery note stay outside it", async () => {
  const dispose = await renderApp(6);
  expect(regions()).toEqual(["header", "main", "footer"]);
  const main = dom.root.querySelector(".auth-app > main")!;
  // One shared scrollport owns every card; the header and the footer note are its siblings.
  expect(main.children.length).toBe(1);
  const scroll = main.firstElementChild!;
  expect(scroll.classList.contains("k2b-scroll-area")).toBe(true);
  expect(scroll.querySelectorAll(".auth-cloud").length).toBe(6);
  expect(scroll.querySelector(".auth-recovery")).toBeNull();
  expect(dom.root.querySelector(".auth-app > footer .auth-recovery")?.textContent).toContain("Your connections are saved on this device.");
  dispose();
});

test("the welcome screen has no recovery footer", async () => {
  const dispose = await renderApp(0);
  expect(regions()).toEqual(["header", "main"]);
  expect(dom.root.querySelector(".auth-recovery")).toBeNull();
  dispose();
});

// happy-dom cascades the built @k2b/ui stylesheet, which owns the MobileShell rules, and the app's own stylesheet,
// media queries included, inside the same `k2b-ui` body as the real page.
async function style(viewport: { width: number; height: number }) {
  dom.window.happyDOM.setViewport(viewport);
  dom.document.body.classList.add("k2b-ui");
  for (const url of [new URL("../../../../../packages/ui/dist/styles.css", import.meta.url), new URL("./styles.css", import.meta.url)]) {
    const sheet = dom.document.createElement("style");
    sheet.textContent = await Bun.file(url).text();
    dom.document.head.append(sheet);
  }
  return (selector: string) => getComputedStyle(dom.document.querySelector(selector)!);
}

test("the document itself can never scroll or rubber-band", async () => {
  const computed = await style({ width: 390, height: 844 });
  const dispose = await renderApp(6);
  for (const root of ["html", "body"]) {
    expect(computed(root).overflow).toBe("hidden");
    expect(computed(root).overscrollBehavior).toBe("none");
  }
  // Sized to the initial containing block, so the shell adds no document height whatever the dynamic toolbars do.
  // Not fixed: Safari would keep a dialog backdrop's dim in the status bar (status-bar.behavior.test.ts).
  expect(computed(".auth-app").position).toBe("absolute");
  expect(computed(".auth-app").getPropertyValue("inset")).toBe("0");
  dispose();
});

// Portrait phones keep the note pinned; a phone in landscape gives its height to the list.
test.each([
  { width: 390, height: 844, pinned: true },
  { width: 320, height: 568, pinned: true },
  { width: 844, height: 390, pinned: false },
  { width: 750, height: 342, pinned: false },
])("at $width x $height the recovery note is pinned: $pinned", async ({ width, height, pinned }) => {
  const computed = await style({ width, height });
  const dispose = await renderApp(2);
  expect(computed(".auth-footer").display).toBe(pinned ? "block" : "none");
  dispose();
});

test("pairing from an empty vault opens Add Cloud directly without PIN setup", async () => {
  vaultStatus = "empty";
  setups = 0;
  const dispose = await renderApp(0);
  try {
    [...dom.root.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Add Cloud")!.click();
    await Bun.sleep(30);
    expect(setups).toBe(1);
    expect(document.querySelector("dialog")?.textContent).toContain("Pairing link");
    expect(document.querySelector("dialog")?.textContent).not.toContain("PIN");
    expect(document.querySelector(".k2b-pin-input")).toBeNull();
  } finally {
    const { closeDialogs } = await import("./dialog");
    closeDialogs();
    await Bun.sleep(20);
    dispose();
    vaultStatus = "open";
  }
});

test("failed local vault setup reports storage failure without opening pairing", async () => {
  vaultStatus = "empty";
  failSetup = true;
  const dispose = await renderApp(0);
  try {
    [...dom.root.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Add Cloud")!.click();
    await Bun.sleep(30);
    expect(dom.root.querySelector('[role="alert"]')?.textContent).toContain("Device keys could not be saved or read.");
    expect(document.querySelector("dialog[open]")).toBeNull();
  } finally {
    dispose();
    vaultStatus = "open";
  }
});

for (const source of ["url", "worker"] as const) {
  test(`an Action notification from ${source} focuses its Action once`, async () => {
    waitingAction = true;
    const worker = new dom.window.EventTarget();
    Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: worker });
    if (source === "url") history.replaceState(null, "", "/?action=action-id&cloud=http%3A%2F%2Fcloud-0.localhost");
    const dispose = await renderApp(1);
    try {
      if (source === "worker") {
        expect(document.querySelector("dialog[open]")).toBeNull();
        const { OPEN_REQUEST_MESSAGE } = await import("./push-worker");
        worker.dispatchEvent(
          new dom.window.MessageEvent("message", {
            data: { type: OPEN_REQUEST_MESSAGE, ref: "action-id", kind: "action", cloud: "http://cloud-0.localhost" },
          }),
        );
      }
      await Bun.sleep(30);
      expect(actionReads).toEqual(["action-id"]);
      expect(document.querySelector("dialog[open] .auth-action-ask")?.textContent).toBe("Remove file");
      expect(location.search).toBe("");
      const { closeDialogs } = await import("./dialog");
      closeDialogs();
      await Bun.sleep(30);
      expect(document.querySelector("dialog[open]")).toBeNull();
      expect(actionReads).toEqual(["action-id"]);
    } finally {
      const { closeDialogs } = await import("./dialog");
      closeDialogs();
      await Bun.sleep(20);
      dispose();
    }
  });
}
