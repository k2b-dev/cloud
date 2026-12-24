import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { createComponent } from "solid-js";
import { isServer, render } from "solid-js/web";
import { createDomTestHarness } from "../../../../../packages/ui/test/dom";
import type { ConsentDocument } from "../src/pages/auth/ConsentForm.island";

const accept = mock(async (_input: unknown) => new Response(null, { status: 204 }));
// Signing out (the logout call and clearing this person's data on the device) has its own tests in
// packages/cloud/src/browser/session.test.ts; here the form only has to sign out its person, then move on.
const signOut = mock(async (_userId: string | undefined, _errorMessage: string) => {});
if (!isServer) {
  mock.module("@k2b/cloud/clients/core", () => ({ apiClient: { auth: { "legal-consent": { $post: accept } } } }));
  mock.module("@k2b/cloud/browser/session", () => ({ signOutBrowserSession: signOut }));
}
const flush = async () => {
  for (let i = 0; i < 40; i++) await Promise.resolve();
};

describe("explicit first-login acceptance", () => {
  if (isServer) {
    test.skip("requires browser conditions and DOM preload", () => {});
    return;
  }
  let cleanup = () => {};
  afterEach(() => {
    cleanup();
    accept.mockClear();
    signOut.mockClear();
  });
  const mount = async (changed?: { changedSince: string }) => {
    const dom = createDomTestHarness();
    const { default: Consent } = await import("../src/pages/auth/ConsentForm.island");
    const dispose = render(
      () =>
        createComponent(Consent, {
          userId: "user-1",
          version: "a".repeat(64),
          redirectTo: "/app/contacts",
          documents: (
            [
              { kind: "terms", href: "/legal/terms", meta: "About 6 minutes", unchanged: "Unchanged" },
              { kind: "privacy", href: "/legal/privacy", meta: "About 9 minutes", unchanged: "Unchanged" },
            ] satisfies ConsentDocument[]
          ).map(
            (document): ConsentDocument =>
              changed && document.kind === "terms"
                ? { ...document, change: { when: "Changed on November 28, 2026", meta: "about 6 minutes", points: ["Groups get 50 GB."] } }
                : document,
          ),
          changedSince: changed?.changedSince,
        }),
      dom.root,
    );
    cleanup = () => {
      dispose();
      dom.cleanup();
    };
    return dom;
  };
  test("does not preselect or submit acceptance and sends the displayed version only on explicit confirmation", async () => {
    const dom = await mount();
    const checkbox = dom.root.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    const submit = dom.root.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(checkbox.checked).toBe(false);
    expect(submit.disabled).toBe(true);
    expect(accept).not.toHaveBeenCalled();
    checkbox.click();
    expect(submit.disabled).toBe(false);
    submit.click();
    await flush();
    expect(accept).toHaveBeenCalledTimes(1);
    expect(accept.mock.calls[0]?.[0]).toEqual({ json: { accepted: true, version: "a".repeat(64) } });
    expect(dom.window.location.pathname).toBe("/app/contacts");
  });
  test("changed documents require a reload; cancellation remains possible", async () => {
    accept.mockImplementationOnce(async () => new Response(null, { status: 409 }));
    const dom = await mount();
    dom.root.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
    dom.root.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
    await flush();
    expect(dom.root.textContent).toContain("documents have changed");
    expect(dom.root.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(true);
    // the page moves on once signing out has finished
    const navigated = new Promise<string>((done) => {
      spyOn(dom.window.location, "assign").mockImplementation((url) => done(String(url)));
    });
    Array.from(dom.root.querySelectorAll("a"))
      .find((link) => link.textContent?.includes("Cancel and sign out"))!
      .click();
    // the sign-in says it signed out
    expect(await navigated).toBe("/auth/login?signedOut=1");
    expect(signOut.mock.calls.map(([userId]) => userId)).toEqual(["user-1"]);
  });
  test("after a change it asks only for the changed document, shows what is new, and sends the displayed version", async () => {
    const dom = await mount({ changedSince: "March 12, 2026" });
    expect(dom.root.querySelector("h1")?.textContent).toBe("Changed terms of service");
    expect(dom.root.textContent).toContain("Since you agreed on March 12, 2026, the terms of service have changed.");
    expect(dom.root.querySelector(".cv-changed li")?.textContent).toBe("Groups get 50 GB.");
    // the unchanged privacy policy stays a row to open
    expect(dom.root.querySelector<HTMLAnchorElement>("a.cv-row")?.getAttribute("href")).toBe("/legal/privacy");
    expect(dom.root.textContent).toContain("I accept the changed terms of service.");
    const submit = dom.root.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(submit.disabled).toBe(true);
    dom.root.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
    submit.click();
    await flush();
    expect(accept.mock.calls[0]?.[0]).toEqual({ json: { accepted: true, version: "a".repeat(64) } });
  });
  test("network failure retains the choice and permits a retry without showing success", async () => {
    accept.mockImplementationOnce(async () => {
      throw new Error("offline");
    });
    const dom = await mount();
    dom.root.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
    dom.root.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
    await flush();
    expect(dom.root.textContent).toContain("offline");
    expect(dom.root.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked).toBe(true);
    expect(dom.root.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(false);
  });
});
