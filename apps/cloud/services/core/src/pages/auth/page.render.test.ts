import { afterAll, afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as cloud from "@k2b/cloud";
import { DEFAULT_ACCOUNT_CATEGORY_POLICY } from "@k2b/cloud/contracts";
import { auth } from "@k2b/cloud/server";
import * as services from "@k2b/cloud/services";
import { Hono } from "hono";
import { fromJSON } from "seroval";
import { registerSsrTestPlugin } from "../../../../../../../packages/ui/test/ssr-test-plugin";
import { FREEIPA_APP_SIGN_IN_COOKIE } from "../app-approval/availability";

const root = mkdtempSync(join(tmpdir(), "core-login-page-tests-"));
registerSsrTestPlugin({ dev: true, rootDir: root });

afterAll(() => rmSync(root, { recursive: true, force: true }));
const { default: handler } = await import("./page");

const spies: Array<{ mockRestore(): void }> = [];
let appSignInConfigured = true;
beforeEach(() => {
  appSignInConfigured = true;
  spies.push(
    spyOn(services.coreSettings, "get").mockImplementation(async (key) => (key === "freeipa.enable" ? true : undefined) as never),
    spyOn(services, "readAccountCategoryPolicy").mockResolvedValue(DEFAULT_ACCOUNT_CATEGORY_POLICY),
    spyOn(cloud, "listLegalLinks").mockResolvedValue([]),
    spyOn(services.appApproval, "config").mockImplementation(async () => {
      if (!appSignInConfigured) throw new services.AppApprovalError("UNAVAILABLE", 503);
      return { issuer: "https://cloud.example.test", appOrigin: "https://auth.example.test", enabled: true, adminPairing: false };
    }),
  );
});
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
});

const usedApp = `login_method=ipa; ${FREEIPA_APP_SIGN_IN_COOKIE}=1`;
/** The server-rendered sign-in page, as a browser without JavaScript receives it. */
const page = async (query = "", cookie = "") => {
  const app = new Hono().get("/auth/login", ...handler);
  const response = await app.request(`https://cloud.example.test/auth/login${query}`, { headers: { Cookie: cookie } });
  expect(response.status).toBe(200);
  const raw = await response.text();
  const decode = (text: string) => text.replaceAll("&quot;", '"').replaceAll("&amp;", "&");
  const html = decode(raw);
  const form = /data-file="(\w*LoginForm)\.island\.tsx"><!--ssr-props:([^>]*)-->/.exec(raw);
  const props: unknown = form ? fromJSON(JSON.parse(form[2]!)) : undefined;
  return {
    html,
    form: form?.[1],
    category: props && typeof props === "object" && "category" in props ? props.category : undefined,
    forget: props && typeof props === "object" && "forget" in props ? props.forget : undefined,
    /** The link to the other credential: the app form's own way back, or the page's link among the other ways in. */
    alternative: (() => {
      if (props && typeof props === "object" && ("fallback" in props || "alternative" in props)) {
        const link = "fallback" in props ? props.fallback : props.alternative;
        if (
          link &&
          typeof link === "object" &&
          "href" in link &&
          "label" in link &&
          typeof link.href === "string" &&
          typeof link.label === "string"
        )
          return [link.href, link.label];
      }
      const match =
        /<a[^>]*href="([^"]*credential=[^"]*)"[^>]*>(?:<i[^>]*><\/i>)?(?:<!--[^>]*-->)*<span class="k2-btn-label">([^<]+)</.exec(html);
      return match ? [match[1]!, match[2]!] : undefined;
    })(),
  };
};

test("the first visit records the browser time zone without reloading the sign-in form", async () => {
  for (const query of ["?credential=legacy", "?credential=app", "?method=ipa", "?method=admin"]) {
    const { html } = await page(query);
    const timezone = /data-file="TimezoneCookie\.island\.tsx"><!--ssr-props:([^>]*)-->/.exec(html);
    expect(timezone).not.toBeNull();
    expect(fromJSON(JSON.parse(timezone![1]!))).toMatchObject({ reload: false });
  }
});

test("FreeIPA opens with the password and the name from the link, one link away from the app", async () => {
  const password = await page("?method=ipa&ipa-uid=mira&redirectTo=%2Fapp%2Ffiles");
  expect(password.form).toBe("LoginForm");
  expect(password.html).toContain('value="mira"');
  expect(password.html).toContain("Enter your FreeIPA password.");
  expect(password.alternative).toEqual(["/auth/login?method=ipa&ipa-uid=mira&redirectTo=%2Fapp%2Ffiles&credential=app", "With the app"]);

  const app = await page(new URL(password.alternative![0]!, "https://cloud.example.test").search);
  expect([app.form, app.category]).toEqual(["AppLoginForm", "freeipa"]);
  expect(app.alternative).toEqual([
    "/auth/login?method=ipa&ipa-uid=mira&redirectTo=%2Fapp%2Ffiles&credential=legacy",
    "Use your FreeIPA password instead",
  ]);
  // The way back opens the password form again, also in a browser that remembers the app.
  const back = new URL(app.alternative![0]!, "https://cloud.example.test").search;
  expect((await page(back)).form).toBe("LoginForm");
  expect((await page(back, usedApp)).form).toBe("LoginForm");
});

test("a browser that last signed in to FreeIPA with the app opens FreeIPA with the app", async () => {
  expect((await page("", "login_method=ipa")).form).toBe("LoginForm");
  const remembered = await page("", usedApp);
  expect([remembered.form, remembered.category]).toEqual(["AppLoginForm", "freeipa"]);
  expect(remembered.alternative).toEqual(["/auth/login?credential=legacy", "Use your FreeIPA password instead"]);
  // The memory belongs to FreeIPA: Login and Guest keep their own defaults.
  for (const cookie of ["", usedApp]) {
    const login = await page("?method=login", cookie);
    expect([login.form, login.category]).toEqual(["AppLoginForm", "login"]);
    expect(login.alternative).toEqual(["/auth/login?method=login&credential=legacy", "Use an email link instead"]);
    const guest = await page("?method=guest", cookie);
    expect(guest.form).toBe("GuestLoginForm");
    expect(guest.alternative).toEqual(["/auth/login?method=guest&credential=app", "With the app"]);
  }
});

test("the name a link carries never changes which form opens", async () => {
  // `ipa-uid` is the only identifier the page receives. No name, a FreeIPA name,
  // a local account's address and an unknown name must all open the same form.
  const names = ["", "ipa-uid=jonas", "ipa-uid=mira%40example.test", "ipa-uid=nobody"];
  for (const cookie of ["", usedApp]) {
    for (const base of ["method=ipa", "method=login", "method=guest", "method=ipa&credential=app"]) {
      const opened = new Set<string>();
      for (const name of names) {
        const { form, category, alternative } = await page(`?${[base, name].filter(Boolean).join("&")}`, cookie);
        opened.add(JSON.stringify([form, category, alternative?.[1]]));
      }
      expect(opened.size).toBe(1);
    }
  }
});

test("without configured app sign-in the page offers no app form or link", async () => {
  appSignInConfigured = false;
  for (const query of ["?method=ipa", "?method=ipa&credential=app", "?method=login&credential=app"]) {
    const { form, alternative } = await page(query, usedApp);
    expect(form).toBe(query.includes("ipa") ? "LoginForm" : "GuestLoginForm");
    expect(alternative).toBeUndefined();
  }
});

test("a shared workstation ignores what the browser remembered and tells the forms to remember nothing", async () => {
  const unmarked = await page("", usedApp);
  expect([unmarked.form, unmarked.forget]).toEqual(["AppLoginForm", false]);
  const plain = await page("");
  spies.push(spyOn(auth.session, "isSharedWorkstation").mockReturnValue(true));
  for (const cookie of ["", usedApp, "login_method=email", "login_email=1; login_method=login"]) {
    const marked = await page("", cookie);
    expect([marked.form, marked.category, marked.forget]).toEqual([plain.form, plain.category, true]);
    expect(marked.html).toContain("This is a shared workstation");
  }
});

test("after an idle sign-out the page says why and finishes the sign-out", async () => {
  spies.push(spyOn(auth.session, "isSharedWorkstation").mockReturnValue(true));
  const signedOut = await page("?signedOut=idle");
  expect(signedOut.html).toContain("You were signed out because nobody worked at this shared workstation for a while.");
  expect(signedOut.html).toContain('data-file="IdleSignOutFinish.island.tsx"');
  const regular = await page("");
  expect(regular.html).not.toContain("IdleSignOutFinish");
  expect((await page("?signedOut=idle", "cloud.locale=de")).html).toContain("Du wurdest abgemeldet");
});

test("both directions are labelled in German", async () => {
  expect((await page("?method=ipa", "cloud.locale=de")).alternative?.[1]).toBe("Mit der App");
  expect((await page("?method=ipa&credential=app", "cloud.locale=de")).alternative?.[1]).toBe("Stattdessen FreeIPA-Passwort nutzen");
});
