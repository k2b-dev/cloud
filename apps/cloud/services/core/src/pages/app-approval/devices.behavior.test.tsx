import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { createComponent } from "solid-js";
import { isServer, render } from "solid-js/web";
import { createDomTestHarness } from "../../../../../../../packages/ui/test/dom";

const id = "00000000-0000-4000-8000-000000000001";
const deviceId = "00000000-0000-4000-8000-000000000002";
// A fixed past date for when a listed device was paired or removed; nothing compares it with today.
const pairedAt = "2026-10-01T09:00:00.000Z";
// real clock: the dialogs count these expiries down on the real clock and its timers.
const fromNow = (ms: number) => new Date(Date.now() + ms).toISOString();
const login = () => ({
  requestId: id,
  browserSecret: "A".repeat(43),
  comparison: "123456",
  expiresAt: fromNow(300_000),
  pollAfterSeconds: 5,
});
const pairing = () => ({
  protocol: "cloud-app-approval-v1",
  issuer: "http://localhost",
  pairingId: id,
  secret: "c".repeat(43),
  expiresAt: fromNow(300_000),
});
const start = mock(async () => Response.json(login(), { status: 202 }));
const status = mock(async () => Response.json({ state: "pending", pollAfterSeconds: 5 }));
const complete = mock(async () => new Response(null, { status: 204 }));
const pairStart = mock(async () => Response.json(pairing(), { status: 201 }));
const inspection = mock(async () =>
  Response.json({ state: "claimed", name: "Phone", deviceId, comparison: "654321", userId: id, approval: null }),
);
const confirm = mock(async () => Response.json({ deviceId, approval: null }));
const cancel = mock(async () => new Response(null, { status: 204 }));
const changeId = "00000000-0000-4000-8000-000000000003";
const later = () => fromNow(300_000);
const update = mock(async () => Response.json({ state: "pending", changeId, expiresAt: later() }));
const changeStatus = mock(async () => Response.json({ changeId, endSessions: true, state: "pending", expiresAt: later() }));
const changeCancel = mock(async () => new Response(null, { status: 204 }));
const list = mock(async () => Response.json({ items: [], nextCursor: null }));
const logout = mock(async () => new Response(null, { status: 204 }));
const passwordLogin = mock(async () => new Response(null, { status: 204 }));
if (!isServer)
  mock.module("@k2b/cloud/clients/core", () => ({
    apiClient: {
      auth: {
        login: { $post: passwordLogin },
        logout: { $post: logout },
        "app-approval": {
          v1: {
            login: { start: { $post: start }, status: { $post: status }, complete: { $post: complete } },
            manage: {
              pairings: {
                start: { $post: pairStart },
                status: { $post: inspection },
                confirm: { $post: confirm },
                cancel: { $post: cancel },
              },
              devices: { $get: list, update: { $post: update } },
              "device-changes": { status: { $post: changeStatus }, cancel: { $post: changeCancel } },
            },
          },
        },
      },
    },
  }));
// v2 asks whether the window is a phone; the test DOM has no media queries.
if (!isServer && !("matchMedia" in globalThis))
  Object.assign(globalThis, { matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
// The overlays of v2 read a few DOM classes as globals; they come from the test window that is open at the time.
if (!isServer)
  for (const name of ["HTMLInputElement", "NodeFilter"])
    if (!(name in globalThis))
      Object.defineProperty(globalThis, name, {
        configurable: true,
        get: () => Reflect.get(Reflect.get(globalThis, "window") ?? {}, name),
      });
const flush = async () => {
  for (let i = 0; i < 40; i++) await Promise.resolve();
};
/** Waits, with a bounded deadline, for what a dialog shows after its next status read on the real five-second poll. */
const eventually = async (check: () => boolean, timeoutMs = 8_000) => {
  const deadline = performance.now() + timeoutMs;
  while (!check()) {
    if (performance.now() > deadline) throw new Error("The expected state did not appear in time");
    await Bun.sleep(50);
    await flush();
  }
};
/** Whether a v2 dialog stood in the page during this test. */
let dialogShown = false;
/** The open v2 dialog, or null. */
const openDialog = (dom: { document: Document }) => {
  const dialog = dom.document.querySelector<HTMLElement>('[data-k2-part="Dialog"]');
  if (dialog) dialogShown = true;
  return dialog;
};
/** The pairing, a page of its own (`.core-visit`, the Empfang task). */
const pairingPage = (dom: { document: Document }) => dom.document.querySelector<HTMLElement>(".core-visit");
/** Leaves the pairing page by its quiet "Cancel pairing" link, as a person does. */
const leavePairing = (dom: { document: Document }) =>
  Array.from(pairingPage(dom)?.querySelectorAll<HTMLElement>(".cv-way a") ?? [])
    .find((link) => link.textContent?.trim() === "Cancel pairing")
    ?.click();
/**
 * A closed v2 dialog gives the focus back once its exit settles; without transitions in the test DOM that is its one
 * second fallback. The page stays until then, so nothing runs against a DOM that is gone.
 */
const dialogsSettled = async () => {
  await Bun.sleep(dialogShown ? 1_100 : 20);
  dialogShown = false;
};
/** What the open dialog says now. */
const shown = (dialog: Element | null) =>
  (dialog?.classList.contains("core-visit") ? dialog.textContent : dialog?.querySelector(".k2-dialog-body")?.textContent) ?? "";
/** A button by its words, or a deed behind the row's "…" menu (opened first), by its words. */
const button = (root: HTMLElement, label: string) => {
  const direct = Array.from(root.querySelectorAll("button, a")).find(
    (item) => item.textContent?.trim() === label || item.getAttribute("aria-label") === label,
  ) as HTMLElement | undefined;
  if (direct) return direct;
  return Array.from(root.ownerDocument.querySelectorAll<HTMLElement>('[role="menuitem"]')).find(
    (item) => item.textContent?.trim() === label,
  )!;
};
/** The words of the toasts the page shows now. */
const toasts = (dom: { document: Document }) =>
  Array.from(dom.document.querySelectorAll('[data-k2-part="Toast"]'))
    .map((region) => region.textContent ?? "")
    .join("");
/** Closes the open dialog with the × of its head, as a person does. */
const closeDialog = (dom: { document: Document }) => openDialog(dom)?.querySelector<HTMLElement>('[data-slot="head"] button')?.click();
/** Opens the "…" menu of the first device row. */
const openDeeds = async (root: HTMLElement) => {
  root.querySelector<HTMLElement>('[data-k2-part="Row"] button[aria-haspopup]')?.click();
  for (let i = 0; i < 40; i++) await Promise.resolve();
};

describe("Cloud app approval UI", () => {
  if (isServer) {
    test.skip("requires browser conditions and DOM preload", () => {});
    return;
  }
  let cleanup: () => unknown = () => {};
  afterEach(async () => {
    await cleanup();
    mock.restore();
    for (const fn of [
      start,
      status,
      complete,
      pairStart,
      inspection,
      confirm,
      cancel,
      update,
      changeStatus,
      changeCancel,
      list,
      logout,
      passwordLogin,
    ])
      fn.mockClear();
  });
  test("incomplete setup is visible with an admin route, not a broken pairing action", async () => {
    const dom = createDomTestHarness();
    const { default: Devices } = await import("./DevicesSection");
    const dispose = render(
      () =>
        createComponent(Devices, {
          availability: "setup-required",
          admin: true,
          initial: { items: [], nextCursor: null },
        }),
      dom.root,
    );
    cleanup = async () => {
      dispose();
      await dialogsSettled();
      dom.cleanup();
    };
    expect(dom.root.textContent).toContain("Enabled — setup required");
    expect(dom.root.querySelector('a[href="/admin/signin"]')).not.toBeNull();
    expect(dom.root.querySelector('a[href="/me/security/pair"]')).toBeNull();
    expect(pairStart).not.toHaveBeenCalled();
  });
  test("normal users get setup guidance without admin controls", async () => {
    const dom = createDomTestHarness();
    const { default: Devices } = await import("./DevicesSection");
    const dispose = render(
      () =>
        createComponent(Devices, {
          availability: "setup-required",
          initial: { items: [], nextCursor: null },
        }),
      dom.root,
    );
    cleanup = async () => {
      dispose();
      await dialogsSettled();
      dom.cleanup();
    };
    expect(dom.root.textContent).toContain("Your administrator still needs");
    expect(dom.root.querySelector('a[href="/admin/signin"]')).toBeNull();
    expect(dom.root.querySelector('a[href="/me/security/pair"]')).toBeNull();
  });
  test("installation uses the configured origin for desktop QR/copy and mobile new tabs", async () => {
    const dom = createDomTestHarness();
    const { useInstallApp } = await import("./InstallApp");
    const origin = "http://localhost:4178";
    const copied = spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    const opened = spyOn(window, "open").mockReturnValue(null);
    // The section's "Install app" deed and the dialog it opens.
    const InstallApp = () => {
      const install = useInstallApp(() => origin);
      const trigger = document.createElement("button");
      trigger.textContent = "Install app";
      trigger.onclick = install.start;
      return [trigger, install.dialog()];
    };
    const dispose = render(() => createComponent(InstallApp, {}), dom.root);
    cleanup = async () => {
      dispose();
      await dialogsSettled();
      dom.cleanup();
    };
    button(dom.root, "Install app").click();
    await flush();
    expect(opened).not.toHaveBeenCalled();
    expect(dom.document.querySelector('img[alt="Sign-in app installation QR code"]')).not.toBeNull();
    button(dom.document.body, "Copy link").click();
    await flush();
    expect(copied).toHaveBeenCalledWith(origin);
    closeDialog(dom);
    await flush();
    Object.defineProperty(navigator, "userAgent", { configurable: true, value: "Mozilla/5.0 (iPhone)" });
    button(dom.root, "Install app").click();
    expect(opened).toHaveBeenCalledWith(origin, "_blank", "noopener,noreferrer");
    expect(openDialog(dom)).toBeNull();
  });
  test("configured setup leads to the pairing page while disabled setup remains discoverable to admins", async () => {
    const dom = createDomTestHarness();
    const { default: Devices } = await import("./DevicesSection");
    let dispose = render(
      () =>
        createComponent(Devices, {
          availability: "configured",
          pairing: { userId: id, name: "Ada", appOrigin: "https://app.example" },
          initial: { items: [], nextCursor: null },
        }),
      dom.root,
    );
    cleanup = async () => {
      dispose();
      await dialogsSettled();
      dom.cleanup();
    };
    // pairing is a page of its own: the section leads there and starts nothing in place
    expect(button(dom.root, "Pair a device").getAttribute("href")).toBe("/me/security/pair");
    expect(openDialog(dom)).toBeNull();
    expect(pairStart).not.toHaveBeenCalled();
    dispose();
    dom.root.replaceChildren();
    dispose = render(
      () =>
        createComponent(Devices, {
          availability: "disabled",
          admin: true,
          initial: { items: [], nextCursor: null },
        }),
      dom.root,
    );
    expect(dom.root.textContent).toContain("App sign-in disabled");
    expect(dom.root.querySelector('a[href="/admin/signin"]')).not.toBeNull();
    expect(dom.root.querySelector('a[href="/me/security/pair"]')).toBeNull();
  });
  test("returning from identity confirmation to the security page continues only the intended account's pairing, on its page", async () => {
    const dom = createDomTestHarness();
    const { default: Devices } = await import("./DevicesSection");
    dom.window.history.replaceState(null, "", `/me/security?reauthenticate=1&pairDevice=${id}`);
    let dispose = render(
      () =>
        createComponent(Devices, {
          availability: "configured",
          initial: { items: [], nextCursor: null },
          pairing: { userId: deviceId, name: "Different account", appOrigin: "https://app.example" },
        }),
      dom.root,
    );
    cleanup = async () => {
      dispose();
      await dialogsSettled();
      dom.cleanup();
    };
    const replaced = spyOn(dom.window.location, "replace").mockImplementation(() => {});
    await flush();
    expect(pairStart).not.toHaveBeenCalled();
    expect(replaced).not.toHaveBeenCalled();
    dispose();
    dom.window.history.replaceState(null, "", `/me/security?reauthenticate=1&pairDevice=${id}`);
    dispose = render(
      () =>
        createComponent(Devices, {
          availability: "configured",
          initial: { items: [], nextCursor: null },
          pairing: { userId: id, name: "Ada", appOrigin: "https://app.example" },
        }),
      dom.root,
    );
    await flush();
    // the pairing continues on its own page, after the install step; this page starts none
    expect(pairStart).not.toHaveBeenCalled();
    expect(replaced.mock.calls.map(([url]) => String(url))).toEqual([`/me/security/pair?pairDevice=${id}`]);
    expect(dom.window.location.search).toBe("");
    replaced.mockRestore();
  });
  test("device history stays visible and renamable when enrollment is disabled; only a configured Cloud offers revoking", async () => {
    const dom = createDomTestHarness();
    const { default: Devices } = await import("./DevicesSection");
    const dispose = render(
      () =>
        createComponent(Devices, {
          availability: "disabled",
          initial: {
            nextCursor: null,
            items: [
              { id: deviceId, name: "Phone", createdAt: pairedAt, lastUsedAt: null, revokedAt: null, assisted: true },
              {
                id,
                name: "Revoked phone",
                createdAt: pairedAt,
                lastUsedAt: null,
                revokedAt: pairedAt,
                assisted: false,
              },
            ],
          },
        }),
      dom.root,
    );
    cleanup = async () => {
      dispose();
      await dialogsSettled();
      dom.cleanup();
    };
    expect(dom.root.textContent).toContain("administrator assistance");
    expect(dom.root.textContent).not.toContain("Revoked phone");
    expect(dom.root.querySelector('a[href="/me/security/pair"]')).toBeNull();
    await openDeeds(dom.root);
    expect(button(dom.root, "Rename")).toBeDefined();
    // No paired device can approve while app sign-in is off; an administrator revokes instead.
    await openDeeds(dom.root);
    expect(button(dom.root, "Revoke")).toBeUndefined();
  });
  test("revoking asks a paired device, keeps the choice to end its sign-ins, and follows the request to its result", async () => {
    const dom = createDomTestHarness();
    const { default: Devices } = await import("./DevicesSection");
    const dispose = render(
      () =>
        createComponent(Devices, {
          availability: "configured",
          pairing: { userId: id, name: "Ada", appOrigin: "https://app.example" },
          initial: {
            nextCursor: null,
            items: [{ id: deviceId, name: "Phone", createdAt: pairedAt, lastUsedAt: null, revokedAt: null, assisted: false }],
          },
        }),
      dom.root,
    );
    cleanup = async () => {
      dispose();
      await dialogsSettled();
      dom.cleanup();
    };
    await openDeeds(dom.root);
    button(dom.root, "Revoke").click();
    await flush();
    const dialog = openDialog(dom)!;
    expect(dialog).not.toBeNull();
    const choice = dialog.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(choice.checked).toBe(true);
    expect(shown(dialog)).toContain("Also end the sign-ins this device approved");
    const footer = dialog.querySelector<HTMLElement>('[data-slot="foot"]')!;
    button(footer, "Revoke").click();
    await flush();
    expect(update).toHaveBeenCalledTimes(1);
    const sent = (update.mock.calls[0] as unknown as [{ json: unknown }])[0].json;
    expect(sent).toEqual({ operation: "revoke", deviceId, endSessions: true });
    // Every phase stays in the dialog, hidden but sized, so the result never resizes it.
    expect(shown(dialog)).toContain("Approve on a paired device");
    expect(button(footer, "Cancel request")).toBeDefined();
    expect(JSON.parse(dom.window.sessionStorage.getItem(`cloud.app-device-revoke:${id}`)!)).toMatchObject({
      changeId,
      deviceId,
      endSessions: true,
    });
    changeStatus.mockImplementationOnce(async () => Response.json({ changeId, endSessions: true, state: "approved", expiresAt: later() }));
    await eventually(() => shown(dialog).includes("“Phone” was revoked."));
    expect(changeStatus).toHaveBeenCalledTimes(1);
    expect(shown(dialog)).toContain("“Phone” was revoked.");
    expect(shown(dialog)).toContain("The sign-ins it approved have ended.");
    expect(dom.window.sessionStorage.getItem(`cloud.app-device-revoke:${id}`)).toBeNull();
    button(footer, "Close").click();
    await flush();
    expect(changeCancel).not.toHaveBeenCalled();
    expect(list).toHaveBeenCalledTimes(1);
  }, 15000);
  test("a reload continues a waiting revocation; a denial offers to try again; closing withdraws a waiting request", async () => {
    const dom = createDomTestHarness();
    const { default: Devices } = await import("./DevicesSection");
    const saved = { changeId, deviceId, name: "Phone", endSessions: false, expiresAt: later() };
    dom.window.sessionStorage.setItem(`cloud.app-device-revoke:${id}`, JSON.stringify(saved));
    changeStatus.mockImplementationOnce(async () =>
      Response.json({ changeId, endSessions: false, state: "denied", expiresAt: saved.expiresAt }),
    );
    const props = {
      availability: "configured" as const,
      pairing: { userId: id, name: "Ada", appOrigin: "https://app.example" },
      initial: {
        nextCursor: null,
        items: [{ id: deviceId, name: "Phone", createdAt: pairedAt, lastUsedAt: null, revokedAt: null, assisted: false }],
      },
    };
    let dispose = render(() => createComponent(Devices, props), dom.root);
    cleanup = async () => {
      dispose();
      await dialogsSettled();
      dom.cleanup();
    };
    await Bun.sleep(30);
    await flush();
    // The resumed request is read at once, without waiting a poll interval.
    expect(changeStatus).toHaveBeenCalledTimes(1);
    let dialog = openDialog(dom)!;
    expect(shown(dialog)).toContain("The revocation was denied on one of your devices. “Phone” stays paired.");
    let footer = dialog.querySelector<HTMLElement>('[data-slot="foot"]')!;
    button(footer, "Try again").click();
    await flush();
    expect(dialog.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked).toBe(false);
    expect(button(footer, "Revoke")).toBeDefined();
    button(footer, "Revoke").click();
    await flush();
    expect(shown(dialog)).toContain("Approve on a paired device");
    button(footer, "Cancel request").click();
    await flush();
    expect(changeCancel).toHaveBeenCalledTimes(1);
    expect(openDialog(dom)).toBeNull();
    expect(dom.window.sessionStorage.getItem(`cloud.app-device-revoke:${id}`)).toBeNull();
    dispose();
    dom.root.replaceChildren();
    // Offline, the request cannot be sent and the reason takes the place of the explanation.
    dispose = render(() => createComponent(Devices, props), dom.root);
    Object.defineProperty(navigator, "onLine", { configurable: true, value: false });
    try {
      await openDeeds(dom.root);
      button(dom.root, "Revoke").click();
      await flush();
      dialog = openDialog(dom)!;
      footer = dialog.querySelector<HTMLElement>('[data-slot="foot"]')!;
      expect((button(footer, "Revoke") as HTMLButtonElement).disabled).toBe(true);
      expect(shown(dialog)).toContain("You are offline.");
    } finally {
      Object.defineProperty(navigator, "onLine", { configurable: true, value: true });
    }
  }, 15000);
  for (const answer of ["pending", "gone"] as const) {
    test(`a late ${answer} lookup after a reload leaves a newer removal's saved request alone`, async () => {
      const dom = createDomTestHarness();
      const { default: Devices } = await import("./DevicesSection");
      const key = `cloud.app-device-revoke:${id}`;
      // The answer to the last send was lost, so the reload looks the request up.
      dom.window.sessionStorage.setItem(key, JSON.stringify({ deviceId, name: "Phone", endSessions: true, expiresAt: later() }));
      let respond = () => {};
      changeStatus.mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            respond = () =>
              resolve(
                answer === "pending"
                  ? Response.json({ changeId, endSessions: true, state: "pending", expiresAt: later() })
                  : Response.json({ code: "NOT_FOUND" }, { status: 404 }),
              );
          }),
      );
      const dispose = render(
        () =>
          createComponent(Devices, {
            availability: "configured",
            pairing: { userId: id, name: "Ada", appOrigin: "https://app.example" },
            initial: { nextCursor: null, items: [] },
          }),
        dom.root,
      );
      cleanup = async () => {
        dispose();
        await dialogsSettled();
        dom.cleanup();
      };
      await flush();
      expect(changeStatus).toHaveBeenCalledTimes(1);
      // Meanwhile a newer removal saved its own request for a reload.
      const newer = JSON.stringify({ changeId, deviceId, name: "Phone", endSessions: false, expiresAt: later(), owner: id });
      dom.window.sessionStorage.setItem(key, newer);
      respond();
      await Bun.sleep(30);
      await flush();
      expect(dom.window.sessionStorage.getItem(key)).toBe(newer);
      expect(openDialog(dom)).toBeNull();
    });
  }
  for (const state of ["approved", "denied", "expired"] as const) {
    test(`a reload ten seconds after the removal deadline reads Cloud's ${state} result`, async () => {
      const dom = createDomTestHarness();
      const { default: Devices } = await import("./DevicesSection");
      const saved = { changeId, deviceId, name: "Phone", endSessions: true, expiresAt: fromNow(-10_000) };
      const key = `cloud.app-device-revoke:${id}`;
      dom.window.sessionStorage.setItem(key, JSON.stringify(saved));
      changeStatus.mockImplementationOnce(async () => Response.json({ changeId, endSessions: true, state, expiresAt: saved.expiresAt }));
      const dispose = render(
        () =>
          createComponent(Devices, {
            availability: "configured",
            pairing: { userId: id, name: "Ada", appOrigin: "https://app.example" },
            initial: { nextCursor: null, items: [] },
          }),
        dom.root,
      );
      cleanup = async () => {
        dispose();
        await dialogsSettled();
        dom.cleanup();
      };
      await Bun.sleep(30);
      await flush();
      expect(changeStatus).toHaveBeenCalledTimes(1);
      expect(changeStatus).toHaveBeenCalledWith({ json: { changeId } }, expect.anything());
      const dialog = openDialog(dom);
      const messages = {
        approved: "“Phone” was revoked.",
        denied: "The revocation was denied on one of your devices. “Phone” stays paired.",
        expired: "The request expired",
      };
      expect(shown(dialog)).toContain(messages[state]);
      expect(dom.window.sessionStorage.getItem(key)).toBeNull();
      expect(update).not.toHaveBeenCalled();
    });
  }
  for (const known of [false, true]) {
    test(`a saved removal older than the readable minute is forgotten with ${known ? "a known" : "no"} change ID`, async () => {
      const dom = createDomTestHarness();
      const { default: Devices } = await import("./DevicesSection");
      const key = `cloud.app-device-revoke:${id}`;
      dom.window.sessionStorage.setItem(
        key,
        JSON.stringify({
          ...(known ? { changeId } : {}),
          deviceId,
          name: "Phone",
          endSessions: true,
          expiresAt: fromNow(-70_000),
        }),
      );
      const dispose = render(
        () =>
          createComponent(Devices, {
            availability: "configured",
            pairing: { userId: id, name: "Ada", appOrigin: "https://app.example" },
            initial: { nextCursor: null, items: [] },
          }),
        dom.root,
      );
      cleanup = async () => {
        dispose();
        await dialogsSettled();
        dom.cleanup();
      };
      await Bun.sleep(30);
      await flush();
      expect(dom.window.sessionStorage.getItem(key)).toBeNull();
      expect(openDialog(dom)).toBeNull();
      expect(changeStatus).not.toHaveBeenCalled();
      expect(update).not.toHaveBeenCalled();
      expect(list).not.toHaveBeenCalled();
    });
  }
  test("a resumed revocation that Cloud no longer keeps reads as unknown, never as expired, and can be checked again", async () => {
    const dom = createDomTestHarness();
    const { default: Devices } = await import("./DevicesSection");
    const saved = { changeId, deviceId, name: "Phone", endSessions: true, expiresAt: fromNow(-10_000) };
    dom.window.sessionStorage.setItem(`cloud.app-device-revoke:${id}`, JSON.stringify(saved));
    changeStatus.mockImplementationOnce(async () => Response.json({ code: "UNAVAILABLE" }, { status: 404 }));
    // Trying again finds the device already revoked: Cloud says so without a new request.
    update.mockImplementationOnce(async () => Response.json({ state: "revoked" }));
    const props = {
      availability: "configured" as const,
      pairing: { userId: id, name: "Ada", appOrigin: "https://app.example" },
      initial: {
        nextCursor: null,
        items: [{ id: deviceId, name: "Phone", createdAt: pairedAt, lastUsedAt: null, revokedAt: null, assisted: false }],
      },
    };
    const dispose = render(() => createComponent(Devices, props), dom.root);
    cleanup = async () => {
      dispose();
      await dialogsSettled();
      dom.cleanup();
    };
    await Bun.sleep(30);
    await flush();
    const dialog = openDialog(dom)!;
    expect(shown(dialog)).toContain("Cloud no longer has this request, so its result is unknown.");
    expect(shown(dialog)).not.toContain("stays paired");
    expect(dom.window.sessionStorage.getItem(`cloud.app-device-revoke:${id}`)).toBeNull();
    const footer = dialog.querySelector<HTMLElement>('[data-slot="foot"]')!;
    button(footer, "Try again").click();
    await flush();
    button(footer, "Revoke").click();
    await flush();
    expect(shown(dialog)).toContain("“Phone” was revoked.");
    expect(shown(dialog)).not.toContain("The sign-ins it approved have ended.");
  });
  test("recent authentication errors request credentials without signing out", async () => {
    const dom = createDomTestHarness();
    const { default: Feedback } = await import("./FeedbackV2");
    const { ApprovalError } = await import("./client");
    const dispose = render(
      () => createComponent(Feedback, { error: new ApprovalError("REAUTHENTICATE", 403), returnTo: "/me/security" }),
      dom.root,
    );
    cleanup = async () => {
      dispose();
      await dialogsSettled();
      dom.cleanup();
    };
    expect(dom.root.querySelector('[role="alert"]')).not.toBeNull();
    button(dom.root, "Confirm identity").click();
    await flush();
    expect(logout).not.toHaveBeenCalled();
    expect(dom.window.location.href).toContain("reauthenticate%3D1");
    expect(dom.window.location.href).toContain("/auth/login?redirectTo=%2Fme%2Fsecurity");
  });
  test("pairing checks show a stable loader, then a plain hint and primary footer action for the admin's own identity", async () => {
    const dom = createDomTestHarness();
    const { default: Pairing } = await import("./PairingIsland.test-fixture");
    pairStart.mockImplementationOnce(async () => Response.json({ code: "REAUTHENTICATE" }, { status: 403 }));
    const dispose = render(
      () =>
        createComponent(Pairing, {
          actorId: id,
          userId: deviceId,
          name: "Another user",
          appOrigin: "https://app.example",
          returnTo: "/me/security",
          install: false,
        }),
      dom.root,
    );
    cleanup = async () => {
      dispose();
      await dialogsSettled();
      dom.cleanup();
    };
    await flush();
    expect(shown(pairingPage(dom))).toContain("Checking identity");
    expect(dom.document.body.textContent).toContain("Checking identity");
    expect(button(dom.document.body, "Pair a device")).toBeUndefined();
    await Bun.sleep(75);
    expect(shown(pairingPage(dom))).toContain("Checking identity");
    await Bun.sleep(100);
    await flush();
    expect(shown(pairingPage(dom))).not.toContain("Checking identity");
    expect(dom.document.querySelector('[data-k2-part="Notice"][data-tone="warn"]')?.textContent).toContain(
      "your own administrator identity",
    );
    const footer = pairingPage(dom)!;
    expect(button(footer, "Confirm identity")).toBeDefined();
  });
  test("identity confirmation returns to the pairing page with the continue marker, which the page then clears", async () => {
    const dom = createDomTestHarness();
    const { default: Pairing } = await import("./PairingIsland.test-fixture");
    const page = `/me/security/pair?userId=${deviceId}`;
    const returned = `${page}&pairDevice=${deviceId}&reauthenticate=1`;
    dom.window.history.replaceState(null, "", returned);
    pairStart.mockImplementationOnce(async () => Response.json({ code: "REAUTHENTICATE" }, { status: 403 }));
    const dispose = render(
      () =>
        createComponent(Pairing, {
          actorId: id,
          userId: deviceId,
          name: "Another user",
          appOrigin: "https://app.example",
          returnTo: `/app/accounts/users/${deviceId}`,
          install: false,
        }),
      dom.root,
    );
    cleanup = async () => {
      dispose();
      await dialogsSettled();
      dom.cleanup();
    };
    await flush();
    // A later reload or back navigation opens with the install step again.
    expect(dom.window.location.pathname + dom.window.location.search).toBe(page);
    await Bun.sleep(170);
    await flush();
    button(pairingPage(dom)!, "Confirm identity").click();
    await flush();
    // pair.page skips the install step when pairDevice names the target account.
    const login = new URL(dom.window.location.href);
    expect(login.pathname).toBe("/auth/login");
    expect(login.searchParams.get("redirectTo")).toBe(returned);
  });
  test("a resumed pairing without its transfer link offers a danger footer action that cancels and closes", async () => {
    const dom = createDomTestHarness();
    const { default: Pairing } = await import("./Pairing");
    const closed = mock(() => {});
    const key = `cloud.app-pairing:${id}:${id}`;
    dom.window.sessionStorage.setItem(key, JSON.stringify({ pairingId: id, expiresAt: pairing().expiresAt }));
    const dispose = render(
      () =>
        createComponent(Pairing, {
          actorId: id,
          userId: id,
          name: "Ada",
          appOrigin: "https://app.example",
          returnTo: "/me/security",
          leaveTo: "/me/security",
          onClose: closed,
        }),
      dom.root,
    );
    cleanup = async () => {
      dispose();
      await dialogsSettled();
      dom.cleanup();
    };
    await flush();
    const footer = pairingPage(dom)!;
    const abort = button(footer, "Cancel pairing");
    expect(dom.document.querySelector("#core-visit-title")?.textContent).toContain("Pair a device");
    expect(dom.document.querySelector("#core-visit-title")?.textContent).not.toContain("Ada");
    abort.click();
    await flush();
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(closed).toHaveBeenCalledTimes(1);
    expect(dom.window.sessionStorage.getItem(key)).toBeNull();
  });
  test("a cancellation that Cloud does not confirm keeps the saved pairing, so opening the dialog again can cancel it", async () => {
    const dom = createDomTestHarness();
    const { default: Pairing } = await import("./Pairing");
    const key = `cloud.app-pairing:${id}:${id}`;
    const saved = JSON.stringify({ pairingId: id, expiresAt: pairing().expiresAt });
    dom.window.sessionStorage.setItem(key, saved);
    cancel.mockImplementationOnce(async () => new Response(null, { status: 503 }));
    const props = {
      actorId: id,
      userId: id,
      name: "Ada",
      appOrigin: "https://app.example",
      returnTo: "/me/security",
      leaveTo: "/me/security",
      onClose: () => {},
    };
    let dispose = render(() => createComponent(Pairing, props), dom.root);
    cleanup = async () => {
      dispose();
      await dialogsSettled();
      dom.cleanup();
    };
    try {
      await flush();
      button(pairingPage(dom)!, "Cancel pairing").click();
      await flush();
      expect(cancel).toHaveBeenCalledTimes(1);
      expect(toasts(dom)).toContain("The pairing was not cancelled; choose Pair a device again to cancel it.");
      expect(dom.window.sessionStorage.getItem(key)).toBe(saved);
      dispose();
      dispose = render(() => createComponent(Pairing, props), dom.root);
      await flush();
      button(pairingPage(dom)!, "Cancel pairing").click();
      await flush();
      expect(cancel).toHaveBeenCalledTimes(2);
      expect(dom.window.sessionStorage.getItem(key)).toBeNull();
    } finally {
    }
  });
  test("a late cancellation answer keeps the saved reference of a newer pairing", async () => {
    const dom = createDomTestHarness();
    const { default: Pairing } = await import("./Pairing");
    const key = `cloud.app-pairing:${id}:${id}`;
    const newer = JSON.stringify({ pairingId: deviceId, expiresAt: pairing().expiresAt });
    const props = {
      actorId: id,
      userId: id,
      name: "Ada",
      appOrigin: "https://app.example",
      returnTo: "/me/security",
      leaveTo: "/me/security",
      onClose: () => {},
    };
    let dispose = () => {};
    cleanup = async () => {
      dispose();
      await dialogsSettled();
      dom.cleanup();
    };
    try {
      // Cloud confirms the old cancellation, or answers that the old pairing is already gone.
      for (const answer of [204, 404]) {
        dom.window.sessionStorage.setItem(key, JSON.stringify({ pairingId: id, expiresAt: pairing().expiresAt }));
        let respond = () => {};
        cancel.mockImplementationOnce(
          () =>
            new Promise<Response>((resolve) => {
              respond = () =>
                resolve(answer === 204 ? new Response(null, { status: 204 }) : Response.json({ code: "NOT_FOUND" }, { status: 404 }));
            }),
        );
        dispose = render(() => createComponent(Pairing, props), dom.root);
        await flush();
        button(pairingPage(dom)!, "Cancel pairing").click();
        await flush();
        // Meanwhile a newer pairing saved its own reference for a reload.
        dom.window.sessionStorage.setItem(key, newer);
        respond();
        await flush();
        expect(dom.window.sessionStorage.getItem(key)).toBe(newer);
        dispose();
      }
    } finally {
    }
  });
  test("assisted pairing starts with the app installation and creates the pairing only after Next", async () => {
    const dom = createDomTestHarness();
    const copied = spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    const { default: Pairing } = await import("./PairingIsland.test-fixture");
    const dispose = render(
      () =>
        createComponent(Pairing, {
          actorId: id,
          userId: deviceId,
          name: "Another user",
          appOrigin: "https://app.example",
          returnTo: `/app/accounts/users/${deviceId}`,
          install: true,
        }),
      dom.root,
    );
    cleanup = async () => {
      dispose();
      await dialogsSettled();
      dom.cleanup();
    };
    await Bun.sleep(20); // the dialog's initial focus runs on the next frame
    await flush();
    const body = dom.document.body;
    expect(shown(pairingPage(dom))).toContain("Step 1 of 2");
    expect(shown(pairingPage(dom))).toContain("Install the sign-in app");
    expect(body.querySelector('img[alt="Sign-in app installation QR code"]')).not.toBeNull();
    expect(body.querySelector('img[alt="Device pairing QR code"]')).toBeNull();
    expect(body.querySelector('[data-k2-part="Notice"][data-tone="warn"]')).toBeNull();
    expect(pairStart).not.toHaveBeenCalled();
    button(body, "Copy link").click();
    await flush();
    expect(copied).toHaveBeenCalledWith("https://app.example");
    expect(toasts(dom)).toContain("App link copied");
    const footer = pairingPage(dom)!;
    expect(button(footer, "App is already installed")).toBeDefined();
    button(footer, "Next").click();
    await flush();
    expect(pairStart).toHaveBeenCalledTimes(1);
    expect(shown(pairingPage(dom))).toContain("Step 2 of 2");
    expect(shown(pairingPage(dom))).toContain("Connect the app");
    expect(shown(pairingPage(dom))).toContain("Checking identity");
    await Bun.sleep(170);
    await flush();
    expect(body.querySelector('img[alt="Sign-in app installation QR code"]')).toBeNull();
    expect(body.querySelector('img[alt="Device pairing QR code"]')).not.toBeNull();
    expect(body.querySelector('[data-k2-part="Notice"][data-tone="warn"]')?.textContent).toContain("Pair only together with the user");
  });
  test("the install step can be closed or skipped and never delays a pairing that is already running", async () => {
    const dom = createDomTestHarness();
    const { default: Pairing } = await import("./Pairing");
    const closed = mock(() => {});
    const props = {
      actorId: id,
      userId: id,
      name: "Ada",
      appOrigin: "https://app.example",
      returnTo: "/me/security",
      leaveTo: "/me/security",
      install: true,
      onClose: closed,
    };
    let dispose = render(() => createComponent(Pairing, props), dom.root);
    cleanup = async () => {
      dispose();
      await dialogsSettled();
      dom.cleanup();
    };
    await flush();
    dom.document.body.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    dom.document.body.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await flush();
    expect(pairingPage(dom)).not.toBeNull();
    expect(closed).not.toHaveBeenCalled();
    leavePairing(dom);
    await flush();
    expect(closed).toHaveBeenCalledTimes(1);
    expect(pairStart).not.toHaveBeenCalled();
    expect(cancel).not.toHaveBeenCalled();
    dispose();
    dispose = render(() => createComponent(Pairing, props), dom.root);
    await flush();
    button(dom.document.body, "App is already installed").click();
    await flush();
    expect(pairStart).toHaveBeenCalledTimes(1);
    expect(shown(pairingPage(dom))).toContain("Connect the app");
    dispose();
    dom.window.sessionStorage.setItem(`cloud.app-pairing:${id}:${id}`, JSON.stringify({ pairingId: id, expiresAt: pairing().expiresAt }));
    dispose = render(() => createComponent(Pairing, props), dom.root);
    await flush();
    expect(dom.document.body.textContent).toContain("Pairing resumed");
    expect(dom.document.body.textContent).not.toContain("Step 1 of 2");
    expect(dom.document.body.textContent).not.toContain("Step 2 of 2");
    expect(pairStart).toHaveBeenCalledTimes(1);
  });
  test("a failed pairing start stays open and offers an explicit retry", async () => {
    const dom = createDomTestHarness();
    const { default: Pairing } = await import("./Pairing");
    pairStart.mockImplementationOnce(async () => {
      throw new Error("Network interrupted");
    });
    const dispose = render(
      () =>
        createComponent(Pairing, {
          actorId: id,
          userId: id,
          name: "Ada",
          appOrigin: "https://app.example",
          returnTo: "/me/security",
          leaveTo: "/me/security",
          onClose: () => {},
        }),
      dom.root,
    );
    cleanup = async () => {
      dispose();
      await dialogsSettled();
      dom.cleanup();
    };
    await Bun.sleep(170);
    await flush();
    expect(pairingPage(dom)).not.toBeNull();
    expect(button(dom.document.body, "Try again")).toBeDefined();
    // The retry enters loading without closing the dialog or requiring another page visit.
    button(dom.document.body, "Try again").click();
    await flush();
    expect(pairStart).toHaveBeenCalledTimes(2);
    expect(shown(pairingPage(dom))).toContain("Checking identity");
  });
  test("pairing transfers no secrets into storage and never confirms before explicit comparison", async () => {
    const dom = createDomTestHarness();
    const { default: Pairing } = await import("./PairingIsland.test-fixture");
    let dispose = render(
      () =>
        createComponent(Pairing, {
          actorId: id,
          userId: id,
          name: "Ada",
          appOrigin: "https://app.example",
          returnTo: "/me/security",
          install: false,
        }),
      dom.root,
    );
    cleanup = async () => {
      dispose();
      await dialogsSettled();
      dom.cleanup();
    };
    expect(pairingPage(dom)).not.toBeNull();
    await flush();
    expect(shown(pairingPage(dom))).toContain("Checking identity");
    expect(button(dom.document.body, "Pair a device")).toBeUndefined();
    await Bun.sleep(170);
    await flush();
    expect(pairStart).toHaveBeenCalledTimes(1);
    const saved = dom.window.sessionStorage.getItem(`cloud.app-pairing:${id}:${id}`)!;
    expect(saved).toContain(id);
    expect(saved).not.toContain(pairing().secret);
    const copied = spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    button(dom.document.body, "Copy pairing link").click();
    await flush();
    const link = new URL(copied.mock.calls[0]![0]);
    expect(link.search).toBe("");
    expect(link.hash).toContain("pairing=");
    expect(dom.document.body.querySelector('a[target="_blank"]')).toBeNull();
    // while the link waits, the one way out is the page's quiet link, which cancels on leaving; no deed beside the code
    expect(button(dom.document.body, "Cancel pairing")?.tagName).toBe("A");
    expect(pairingPage(dom)!.querySelector('[data-k2-part="Button"][data-variant="primary"]')).toBeNull();
    expect(dom.document.body.querySelector('img[alt="Device pairing QR code"]')).not.toBeNull();
    expect(confirm).not.toHaveBeenCalled();
    dispose();
    dispose = render(
      () =>
        createComponent(Pairing, {
          actorId: id,
          userId: id,
          name: "Ada",
          appOrigin: "https://app.example",
          returnTo: "/me/security",
          install: false,
        }),
      dom.root,
    );
    await flush();
    expect(dom.document.body.textContent).toContain("Pairing resumed");
    expect(dom.document.body.querySelector('a[target="_blank"]')).toBeNull();
    // the next status read on the five-second poll brings the code to compare
    await eventually(() => dom.document.body.textContent?.includes("654321") ?? false);
    expect(dom.document.body.textContent).toContain("654321");
    expect(confirm).not.toHaveBeenCalled();
    expect(dom.document.body.querySelector('a[target="_blank"]')).toBeNull();
    const footer = pairingPage(dom)!;
    expect(footer).not.toBeNull();
    // the code to compare, large, in its groups; its text is the code as one
    expect(footer.querySelector(".cv-code")?.textContent).toBe("654321");
    button(footer, "The codes match — pair device").click();
    await flush();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(dom.document.body.textContent).toContain("The device can now approve Cloud sign-ins");
    expect(dom.window.sessionStorage.getItem(`cloud.app-pairing:${id}:${id}`)).toBeNull();
  }, 15000);
  test("device errors never report success or hide a still-active device", async () => {
    const dom = createDomTestHarness();
    update.mockImplementationOnce(async () => Response.json({ code: "REAUTHENTICATE" }, { status: 403 }));
    const { default: Devices } = await import("./DevicesSection");
    const dispose = render(
      () =>
        createComponent(Devices, {
          availability: "configured",
          pairing: { userId: id, name: "Ada", appOrigin: "https://app.example" },
          initial: {
            nextCursor: null,
            items: [{ id: deviceId, name: "Phone", createdAt: pairedAt, lastUsedAt: null, revokedAt: null, assisted: false }],
          },
        }),
      dom.root,
    );
    cleanup = async () => {
      dispose();
      await dialogsSettled();
      dom.cleanup();
    };
    await openDeeds(dom.root);
    button(dom.root, "Revoke").click();
    await flush();
    const dialog = openDialog(dom)!;
    const footer = dialog.querySelector<HTMLElement>('[data-slot="foot"]')!;
    button(footer, "Revoke").click();
    await flush();
    expect(toasts(dom)).toBe("");
    expect(shown(dialog)).toContain("Confirm your identity");
    expect(button(footer, "Try again")).toBeDefined();
    expect(dom.window.sessionStorage.getItem(`cloud.app-device-revoke:${id}`)).toBeNull();
    await openDeeds(dom.root);
    expect(button(dom.root, "Revoke")).toBeDefined();
    expect(dom.root.textContent).not.toContain("Revoked:");
  });
  test("an uncertain pairing confirmation is reconciled by reading, without a second confirmation write", async () => {
    const dom = createDomTestHarness();
    const { default: Pairing } = await import("./PairingIsland.test-fixture");
    dom.window.sessionStorage.setItem(`cloud.app-pairing:${id}:${id}`, JSON.stringify({ pairingId: id, expiresAt: pairing().expiresAt }));
    const dispose = render(
      () =>
        createComponent(Pairing, {
          actorId: id,
          userId: id,
          name: "Ada",
          appOrigin: "https://app.example",
          returnTo: "/me/security",
          install: false,
        }),
      dom.root,
    );
    cleanup = async () => {
      dispose();
      await dialogsSettled();
      dom.cleanup();
    };
    // the next status read shows the codes to compare and the deed that confirms them
    await eventually(() => button(dom.document.body, "The codes match — pair device") !== undefined);
    confirm.mockImplementationOnce(async () => {
      throw new Error("lost response");
    });
    inspection.mockImplementationOnce(async () =>
      Response.json({ state: "confirmed", name: "Phone", deviceId, comparison: "654321", userId: id, approval: null }),
    );
    button(dom.document.body, "The codes match — pair device").click();
    await flush();
    expect(dom.document.body.querySelector('[role="alert"]')).not.toBeNull();
    // the next status read finds the pairing confirmed after all
    await eventually(() => dom.document.body.textContent?.includes("The device can now approve Cloud sign-ins") ?? false);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(dom.document.body.querySelector('[role="alert"]')).toBeNull();
    expect(dom.document.body.textContent).toContain("The device can now approve Cloud sign-ins");
  }, 15000);
  test("a revocation sent while the dialog closes is withdrawn, and a failed withdrawal keeps the request for a reload", async () => {
    const dom = createDomTestHarness();
    const { default: Devices } = await import("./DevicesSection");
    const props = {
      availability: "configured" as const,
      pairing: { userId: id, name: "Ada", appOrigin: "https://app.example" },
      initial: {
        nextCursor: null,
        items: [{ id: deviceId, name: "Phone", createdAt: pairedAt, lastUsedAt: null, revokedAt: null, assisted: false }],
      },
    };
    const dispose = render(() => createComponent(Devices, props), dom.root);
    cleanup = async () => {
      dispose();
      await dialogsSettled();
      dom.cleanup();
    };
    const sent = Promise.withResolvers<Response>();
    update.mockImplementationOnce(() => sent.promise);
    // The list reloads after the dialog closes; the device is still paired.
    list.mockImplementationOnce(async () => Response.json(props.initial));
    await openDeeds(dom.root);
    button(dom.root, "Revoke").click();
    await flush();
    const footer = () => openDialog(dom)?.querySelector<HTMLElement>('[data-slot="foot"]')!;
    button(footer(), "Revoke").click();
    await flush();
    closeDialog(dom);
    await flush();
    // Until the answer arrives, a reload could still find the request through the saved record.
    expect(JSON.parse(dom.window.sessionStorage.getItem(`cloud.app-device-revoke:${id}`)!).deviceId).toBe(deviceId);
    sent.resolve(Response.json({ state: "pending", changeId, expiresAt: later() }));
    await flush();
    expect(changeCancel).toHaveBeenCalledTimes(1);
    expect(dom.window.sessionStorage.getItem(`cloud.app-device-revoke:${id}`)).toBeNull();
    // Offline or failing, Cancel request leaves the saved request, so the page shows it again after a reload.
    await openDeeds(dom.root);
    button(dom.root, "Revoke").click();
    await flush();
    button(footer(), "Revoke").click();
    await flush();
    changeCancel.mockImplementationOnce(async () => {
      throw new TypeError("offline");
    });
    button(footer(), "Cancel request").click();
    await flush();
    expect(changeCancel).toHaveBeenCalledTimes(2);
    expect(toasts(dom)).toContain("The request was not cancelled; reload the page to cancel it.");
    expect(JSON.parse(dom.window.sessionStorage.getItem(`cloud.app-device-revoke:${id}`)!).changeId).toBe(changeId);
  });
  test("a late revocation of a closed dialog is withdrawn when a newer dialog for the device follows another request", async () => {
    const dom = createDomTestHarness();
    const { default: Devices } = await import("./DevicesSection");
    const props = {
      availability: "configured" as const,
      pairing: { userId: id, name: "Ada", appOrigin: "https://app.example" },
      initial: {
        nextCursor: null,
        items: [{ id: deviceId, name: "Phone", createdAt: pairedAt, lastUsedAt: null, revokedAt: null, assisted: false }],
      },
    };
    const dispose = render(() => createComponent(Devices, props), dom.root);
    cleanup = async () => {
      dispose();
      await dialogsSettled();
      dom.cleanup();
    };
    const late = "00000000-0000-4000-8000-000000000013",
      newer = "00000000-0000-4000-8000-000000000014";
    const sent = Promise.withResolvers<Response>();
    update.mockImplementationOnce(() => sent.promise);
    update.mockImplementationOnce(async () => Response.json({ state: "pending", changeId: newer, expiresAt: later() }));
    list.mockImplementation(async () => Response.json(props.initial));
    const dialog = () => openDialog(dom)!;
    const footer = () => dialog().querySelector<HTMLElement>('[data-slot="foot"]')!;
    await openDeeds(dom.root);
    button(dom.root, "Revoke").click();
    await flush();
    button(footer(), "Revoke").click();
    await flush();
    closeDialog(dom);
    await flush();
    // A newer dialog asks with the other choice, and Cloud answers it before the first send.
    await openDeeds(dom.root);
    button(dom.root, "Revoke").click();
    await flush();
    dialog().querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
    await flush();
    button(footer(), "Revoke").click();
    await flush();
    expect(JSON.parse(dom.window.sessionStorage.getItem(`cloud.app-device-revoke:${id}`)!)).toMatchObject({
      changeId: newer,
      endSessions: false,
    });
    // The first send commits last; Cloud replaced the newer request with it, which nobody follows.
    sent.resolve(Response.json({ state: "pending", changeId: late, expiresAt: later() }));
    await flush();
    expect(changeCancel).toHaveBeenCalledTimes(1);
    expect((changeCancel.mock.calls[0] as unknown[] | undefined)?.[0]).toEqual({ json: { changeId: late } });
    expect(JSON.parse(dom.window.sessionStorage.getItem(`cloud.app-device-revoke:${id}`)!).changeId).toBe(newer);
  });
  test("closing after a lost revocation answer finds the request Cloud may have created and withdraws it", async () => {
    const dom = createDomTestHarness();
    const { default: Devices } = await import("./DevicesSection");
    const dispose = render(
      () =>
        createComponent(Devices, {
          availability: "configured",
          pairing: { userId: id, name: "Ada", appOrigin: "https://app.example" },
          initial: {
            nextCursor: null,
            items: [{ id: deviceId, name: "Phone", createdAt: pairedAt, lastUsedAt: null, revokedAt: null, assisted: false }],
          },
        }),
      dom.root,
    );
    cleanup = async () => {
      dispose();
      await dialogsSettled();
      dom.cleanup();
    };
    update.mockImplementationOnce(async () => {
      throw new TypeError("connection lost");
    });
    await openDeeds(dom.root);
    button(dom.root, "Revoke").click();
    await flush();
    const footer = openDialog(dom)?.querySelector<HTMLElement>('[data-slot="foot"]')!;
    button(footer, "Revoke").click();
    await flush();
    expect(button(footer, "Try again")).toBeDefined();
    button(footer, "Close").click();
    await flush();
    await flush();
    // Nothing is sent again: the browser reads which request Cloud kept for this session and withdraws it.
    expect(update).toHaveBeenCalledTimes(1);
    expect((changeStatus.mock.calls.at(-1) as unknown as [{ json: unknown }])[0].json).toEqual({ deviceId });
    expect(changeCancel).toHaveBeenCalledTimes(1);
    expect(dom.window.sessionStorage.getItem(`cloud.app-device-revoke:${id}`)).toBeNull();
  });
  test("a status read that first learns of the approval request keeps the pairing for a reload until that request ends", async () => {
    const dom = createDomTestHarness();
    const { default: Pairing } = await import("./PairingIsland.test-fixture");
    dom.window.sessionStorage.setItem(`cloud.app-pairing:${id}:${id}`, JSON.stringify({ pairingId: id, expiresAt: pairing().expiresAt }));
    const until = fromNow(600_000);
    inspection.mockImplementationOnce(async () =>
      Response.json({
        state: "claimed",
        name: "Phone",
        deviceId,
        comparison: "654321",
        userId: id,
        approval: { state: "pending", expiresAt: until },
      }),
    );
    const dispose = render(
      () =>
        createComponent(Pairing, {
          actorId: id,
          userId: id,
          name: "Ada",
          appOrigin: "https://app.example",
          returnTo: "/me/security",
          install: false,
        }),
      dom.root,
    );
    cleanup = async () => {
      dispose();
      await dialogsSettled();
      dom.cleanup();
    };
    await eventually(() => JSON.parse(dom.window.sessionStorage.getItem(`cloud.app-pairing:${id}:${id}`)!).expiresAt === until);
    expect(dom.document.body.textContent).toContain("Approve on a paired device");
  }, 15000);
  test("a reload after a lost revocation answer reopens the request once Cloud holds one for this session, also after an empty lookup", async () => {
    const dom = createDomTestHarness();
    const { default: Devices } = await import("./DevicesSection");
    const key = `cloud.app-device-revoke:${id}`;
    const props = {
      availability: "configured" as const,
      pairing: { userId: id, name: "Ada", appOrigin: "https://app.example" },
      initial: {
        nextCursor: null,
        items: [{ id: deviceId, name: "Phone", createdAt: pairedAt, lastUsedAt: null, revokedAt: null, assisted: false }],
      },
    };
    dom.window.sessionStorage.setItem(key, JSON.stringify({ deviceId, name: "Phone", endSessions: true, expiresAt: fromNow(-10_000) }));
    let dispose = render(() => createComponent(Devices, props), dom.root);
    cleanup = async () => {
      dispose();
      await dialogsSettled();
      dom.cleanup();
    };
    await flush();
    await Bun.sleep(20);
    await flush();
    expect((changeStatus.mock.calls[0] as unknown as [{ json: unknown }])[0].json).toEqual({ deviceId });
    expect(shown(openDialog(dom))).toContain("Approve on a paired device");
    expect(JSON.parse(dom.window.sessionStorage.getItem(key)!).changeId).toBe(changeId);
    closeDialog(dom);
    await flush();
    dispose();
    dom.root.replaceChildren();
    const saved = JSON.stringify({ deviceId, name: "Phone", endSessions: true, expiresAt: later() });
    dom.window.sessionStorage.setItem(key, saved);
    changeStatus.mockImplementationOnce(async () => Response.json({ code: "UNAVAILABLE" }, { status: 404 }));
    dispose = render(() => createComponent(Devices, props), dom.root);
    await flush();
    await Bun.sleep(20);
    await flush();
    expect(openDialog(dom)).toBeNull();
    expect(dom.window.sessionStorage.getItem(key)).toBe(saved);
    // The held-up send commits after the empty lookup; the next reload finds it.
    dispose();
    dom.root.replaceChildren();
    changeStatus.mockImplementationOnce(async () => Response.json({ changeId, endSessions: true, state: "pending", expiresAt: later() }));
    dispose = render(() => createComponent(Devices, props), dom.root);
    await flush();
    await Bun.sleep(20);
    await flush();
    expect(shown(openDialog(dom))).toContain("Approve on a paired device");
    expect(JSON.parse(dom.window.sessionStorage.getItem(key)!).changeId).toBe(changeId);
  });
  test("a saved pairing past its deadline asks Cloud first and starts over only when Cloud no longer has it", async () => {
    const dom = createDomTestHarness();
    const { default: Pairing } = await import("./PairingIsland.test-fixture");
    dom.window.sessionStorage.setItem(`cloud.app-pairing:${id}:${id}`, JSON.stringify({ pairingId: id, expiresAt: fromNow(-1_000) }));
    inspection.mockImplementationOnce(async () => Response.json({ code: "UNAVAILABLE" }, { status: 404 }));
    const dispose = render(
      () =>
        createComponent(Pairing, {
          actorId: id,
          userId: id,
          name: "Ada",
          appOrigin: "https://app.example",
          returnTo: "/me/security",
          install: false,
        }),
      dom.root,
    );
    cleanup = async () => {
      dispose();
      await dialogsSettled();
      dom.cleanup();
    };
    await Bun.sleep(30);
    await flush();
    // Read at once, without waiting a poll interval; then a new pairing starts.
    expect(inspection).toHaveBeenCalledTimes(1);
    await Bun.sleep(200);
    await flush();
    expect(pairStart).toHaveBeenCalledTimes(1);
  });
  test("a device that was revoked meanwhile reads as revoked without claiming that its sign-ins ended", async () => {
    const dom = createDomTestHarness();
    const { default: Devices } = await import("./DevicesSection");
    const dispose = render(
      () =>
        createComponent(Devices, {
          availability: "configured",
          pairing: { userId: id, name: "Ada", appOrigin: "https://app.example" },
          initial: {
            nextCursor: null,
            items: [{ id: deviceId, name: "Phone", createdAt: pairedAt, lastUsedAt: null, revokedAt: null, assisted: false }],
          },
        }),
      dom.root,
    );
    cleanup = async () => {
      dispose();
      await dialogsSettled();
      dom.cleanup();
    };
    update.mockImplementationOnce(async () => Response.json({ state: "revoked" }));
    await openDeeds(dom.root);
    button(dom.root, "Revoke").click();
    await flush();
    const dialog = openDialog(dom)!;
    button(dialog.querySelector<HTMLElement>('[data-slot="foot"]')!, "Revoke").click();
    await flush();
    expect(shown(dialog)).toContain("“Phone” was revoked.");
    expect(shown(dialog)).not.toContain("The sign-ins it approved have ended.");
    expect(dom.window.sessionStorage.getItem(`cloud.app-device-revoke:${id}`)).toBeNull();
  });
  test("a pairing on an account with a paired device waits for its approval in the place of the code and shows a denial", async () => {
    const dom = createDomTestHarness();
    const { default: Pairing } = await import("./PairingIsland.test-fixture");
    dom.window.sessionStorage.setItem(`cloud.app-pairing:${id}:${id}`, JSON.stringify({ pairingId: id, expiresAt: pairing().expiresAt }));
    const dispose = render(
      () =>
        createComponent(Pairing, {
          actorId: id,
          userId: id,
          name: "Ada",
          appOrigin: "https://app.example",
          returnTo: "/me/security",
          install: false,
        }),
      dom.root,
    );
    cleanup = async () => {
      dispose();
      await dialogsSettled();
      dom.cleanup();
    };
    const footer = pairingPage(dom)!;
    await eventually(() => !!button(footer, "The codes match — pair device"));
    const expiresAt = fromNow(600_000);
    confirm.mockImplementationOnce(async () => Response.json({ deviceId, approval: { state: "pending", expiresAt } }));
    button(footer, "The codes match — pair device").click();
    await flush();
    expect(toasts(dom)).toBe("");
    expect(dom.document.body.textContent).toContain("Approve on a paired device");
    expect(dom.document.body.textContent).toContain("approve “Phone”. Nothing is paired until then.");
    // The code keeps its place, hidden, so the wait has the same size.
    // while a paired device decides, the code no longer stands
    expect(dom.document.querySelector("[data-k2-canvas]")).toBeNull();
    expect(button(footer, "The codes match — pair device")).toBeUndefined();
    expect(button(footer, "Cancel pairing")).toBeDefined();
    // A reload continues until the request on the paired device ends.
    expect(JSON.parse(dom.window.sessionStorage.getItem(`cloud.app-pairing:${id}:${id}`)!).expiresAt).toBe(expiresAt);
    inspection.mockImplementationOnce(async () =>
      Response.json({
        state: "cancelled",
        name: "Phone",
        deviceId,
        comparison: "654321",
        userId: id,
        approval: { state: "denied", expiresAt },
      }),
    );
    await eventually(
      () => !!dom.document.body.textContent?.includes("The pairing was denied on one of your paired devices. Nothing was paired."),
    );
    expect(pairingPage(dom)).not.toBeNull();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(dom.window.sessionStorage.getItem(`cloud.app-pairing:${id}:${id}`)).toBeNull();
  }, 20000);
});
