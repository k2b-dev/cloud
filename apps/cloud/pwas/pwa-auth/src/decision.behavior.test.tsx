import { expect, test } from "bun:test";
import { createComponent, createSignal } from "solid-js";
import { render } from "solid-js/web";
import { createDomTestHarness } from "../../../../../packages/ui/test/dom";
import type { Authenticator, Login } from "./authenticator";
import type { Preferences } from "./preferences";
import type { Binding } from "./storage";

for (const terminal of [false, true]) {
  test(`a rejected ${terminal ? "terminal" : "browser"} sign-in keeps its grouped code and ends in place with focused Done`, async () => {
    const dom = createDomTestHarness();
    const { Clouds } = await import("./Clouds");
    const { closeDialogs } = await import("./dialog");
    const keys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
    const binding: Binding = {
      id: "fixture",
      label: "Test Cloud",
      name: "Test",
      issuer: "http://localhost",
      deviceId: "device",
      key: { privateKey: keys.privateKey, publicKey: { kty: "EC", crv: "P-256", x: "unused", y: "unused" } },
    };
    const request: Login = {
      requestId: "login",
      comparison: "123456",
      challenge: "unused",
      ...(terminal ? { terminal: { client: { id: "cloud-cli", name: "Cloud CLI" }, scopes: ["read"], lifetimeSeconds: 28800 } } : {}),
      createdAt: "2026-10-16T12:00:00.000Z",
      expiresAt: "2026-10-16T12:01:00.000Z",
    };
    const decisions: string[] = [];
    const noop = async () => {};
    const auth: Authenticator = {
      bindings: () => [binding],
      states: () => ({ fixture: { requests: [request], changes: [], actions: [], moreChanges: 0, moreActions: 0 } }),
      now: () => Date.parse("2026-10-16T12:00:30.000Z"),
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
      action: async () => {
        throw new Error("No action in this test");
      },
      act: noop,
      decideChange: noop,
      decide: async (_binding, _request, decision) => {
        decisions.push(decision);
        throw new Error("The response was lost");
      },
      recheck: noop,
      revoke: noop,
      syncPush: noop,
      forget: noop,
      rename: noop,
    };
    const preferences: Preferences = {
      locale: () => "en",
      language: () => "en",
      theme: () => "light",
      setLanguage: () => {},
      setTheme: () => {},
    };
    const dispose = render(() => createComponent(Clouds, { auth, preferences }), dom.root);
    try {
      await Bun.sleep(30);
      const dialog = document.querySelector<HTMLDialogElement>("dialog[open].k2b-bottom-sheet-frame.is-adaptive")!;
      expect(dialog).not.toBeNull();
      const code = dialog.querySelector("output")!;
      expect([...code.querySelectorAll("span")].map((span) => span.textContent)).toEqual(["123", "456"]);
      expect(code.getAttribute("aria-label")).toBe("123 456");
      expect(code.textContent).toBe("123456");
      const choices = dialog.querySelector<HTMLElement>(".auth-decision-actions__choices")!;
      const approve = [...choices.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.includes("Approve"))!;
      approve.click();
      await Bun.sleep(30);
      expect(decisions).toEqual(["approve"]);
      expect(document.querySelector("dialog[open]")).toBe(dialog);
      expect(choices.hasAttribute("inert")).toBe(true);
      expect([...choices.querySelectorAll<HTMLButtonElement>("button")].every((button) => button.disabled)).toBe(true);
      const alert = dialog.querySelector('[role="alert"]')!;
      expect(alert.querySelector("h3")?.textContent).toBe("Not confirmed");
      const { authMessages } = await import("./i18n");
      const t = authMessages.resolve(["en"]).t;
      expect(alert.textContent).toContain(terminal ? t.terminalUncertain : t.loginUncertain);
      expect(alert.textContent).not.toContain(terminal ? t.loginUncertain : t.terminalUncertain);
      const done = dialog.querySelector<HTMLButtonElement>(".auth-decision-actions__done button")!;
      expect(done.textContent).toBe("Done");
      expect(document.activeElement).toBe(done);
      // Even a stale reference to an old choice cannot submit a second decision.
      approve.click();
      done.click();
      await Bun.sleep(30);
      expect(document.querySelector("dialog[open]")).toBeNull();
      expect(decisions).toEqual(["approve"]);
    } finally {
      closeDialogs();
      await Bun.sleep(20);
      dispose();
      dom.cleanup();
    }
  });

  test(`an expired ${terminal ? "terminal" : "browser"} sign-in stays open with its ending and focused Done`, async () => {
    const dom = createDomTestHarness();
    const { Clouds } = await import("./Clouds");
    const { closeDialogs } = await import("./dialog");
    const keys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
    const binding: Binding = {
      id: "fixture",
      label: "Test Cloud",
      name: "Test",
      issuer: "http://localhost",
      deviceId: "device",
      key: { privateKey: keys.privateKey, publicKey: { kty: "EC", crv: "P-256", x: "unused", y: "unused" } },
    };
    const request: Login = {
      requestId: "login",
      comparison: "123456",
      challenge: "unused",
      ...(terminal ? { terminal: { client: { id: "cloud-cli", name: "Cloud CLI" }, scopes: ["read"], lifetimeSeconds: 28800 } } : {}),
      createdAt: "2026-10-16T12:00:00.000Z",
      expiresAt: "2026-10-16T12:01:00.000Z",
    };
    const decisions: string[] = [];
    const [now, setNow] = createSignal(Date.parse("2026-10-16T12:00:30.000Z"));
    const noop = async () => {};
    const auth: Authenticator = {
      bindings: () => [binding],
      states: () => ({ fixture: { requests: [request], changes: [], actions: [], moreChanges: 0, moreActions: 0 } }),
      now,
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
      action: async () => {
        throw new Error("No action in this test");
      },
      act: noop,
      decideChange: noop,
      decide: async (_binding, _request, decision) => {
        decisions.push(decision);
        throw new Error("The response was lost");
      },
      recheck: noop,
      revoke: noop,
      syncPush: noop,
      forget: noop,
      rename: noop,
    };
    const preferences: Preferences = {
      locale: () => "en",
      language: () => "en",
      theme: () => "light",
      setLanguage: () => {},
      setTheme: () => {},
    };
    const dispose = render(() => createComponent(Clouds, { auth, preferences }), dom.root);
    try {
      await Bun.sleep(30);
      const dialog = document.querySelector<HTMLDialogElement>("dialog[open].k2b-bottom-sheet-frame.is-adaptive")!;
      expect(dialog).not.toBeNull();
      setNow(Date.parse("2026-10-16T12:01:00.000Z"));
      await Bun.sleep(30);
      expect(document.querySelector("dialog[open]")).toBe(dialog);
      const choices = dialog.querySelector<HTMLElement>(".auth-decision-actions__choices")!;
      expect(choices.hasAttribute("inert")).toBe(true);
      const status = dialog.querySelector('[role="status"].auth-action-result')!;
      expect(status.querySelector("h3")?.textContent).toBe("Expired");
      const { authMessages } = await import("./i18n");
      const t = authMessages.resolve(["en"]).t;
      expect(status.textContent).toContain(terminal ? t.terminalExpired : t.requestExpired);
      expect(status.textContent).not.toContain(terminal ? t.requestExpired : t.terminalExpired);
      const done = dialog.querySelector<HTMLButtonElement>(".auth-decision-actions__done button")!;
      expect(document.activeElement).toBe(done);
      // Later clock ticks leave focus where the person moved it.
      const handle = dialog.querySelector<HTMLButtonElement>(".k2b-bottom-sheet__handle")!;
      handle.focus();
      setNow(Date.parse("2026-10-16T12:01:05.000Z"));
      await Bun.sleep(30);
      expect(document.activeElement).toBe(handle);
      done.click();
      await Bun.sleep(30);
      expect(document.querySelector("dialog[open]")).toBeNull();
      expect(decisions).toEqual([]);
    } finally {
      closeDialogs();
      await Bun.sleep(20);
      dispose();
      dom.cleanup();
    }
  });
}

test("the sheet says when the sign-in started, on the device's clock in its language", async () => {
  // The fixture pins the device zone; the two instants sit on either side of Vienna's switch from summer time.
  const zone = process.env.TZ;
  process.env.TZ = "Europe/Vienna";
  const { Clouds } = await import("./Clouds");
  const { closeDialogs } = await import("./dialog");
  const keys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  const binding: Binding = {
    id: "fixture",
    label: "Test Cloud",
    name: "Test",
    issuer: "http://localhost",
    deviceId: "device",
    key: { privateKey: keys.privateKey, publicKey: { kty: "EC", crv: "P-256", x: "unused", y: "unused" } },
  };
  const noop = async () => {};
  try {
    for (const [locale, createdAt, line] of [
      ["en", "2026-10-24T07:14:00.000Z", "Started at 09:14"],
      ["de", "2026-10-24T07:14:00.000Z", "Gestartet um 09:14"],
      ["en", "2026-10-25T08:14:00.000Z", "Started at 09:14"],
      ["de", "2026-10-25T08:14:00.000Z", "Gestartet um 09:14"],
    ] as const) {
      const dom = createDomTestHarness();
      const request: Login = {
        requestId: "login",
        comparison: "623775",
        challenge: "unused",
        createdAt,
        expiresAt: new Date(Date.parse(createdAt) + 60_000).toISOString(),
      };
      const auth: Authenticator = {
        bindings: () => [binding],
        states: () => ({ fixture: { requests: [request], changes: [], actions: [], moreChanges: 0, moreActions: 0 } }),
        now: () => Date.parse(createdAt) + 30_000,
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
        action: async () => {
          throw new Error("No action in this test");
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
      const preferences: Preferences = {
        locale: () => locale,
        language: () => locale,
        theme: () => "light",
        setLanguage: () => {},
        setTheme: () => {},
      };
      const dispose = render(() => createComponent(Clouds, { auth, preferences }), dom.root);
      try {
        await Bun.sleep(30);
        const dialog = document.querySelector<HTMLDialogElement>("dialog[open]")!;
        const time = dialog.querySelector<HTMLTimeElement>(".auth-decision__request time")!;
        expect(time?.textContent, `${locale} ${createdAt}`).toBe(line);
        expect(time.dateTime).toBe(createdAt);
        // Read with the request: it comes before the explanation and the code, and nothing hides it.
        expect(time.closest("[aria-hidden]")).toBeNull();
        const request = dialog.querySelector(".auth-decision__request")!;
        expect(request.textContent?.indexOf(line)).toBe(0);
      } finally {
        closeDialogs();
        await Bun.sleep(20);
        dispose();
        dom.cleanup();
      }
    }
  } finally {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  }
});
