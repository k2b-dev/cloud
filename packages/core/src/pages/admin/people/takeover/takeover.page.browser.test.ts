import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { User } from "@k2b/cloud/contracts";
import { auth } from "@k2b/cloud/server";
import * as services from "@k2b/cloud/services";
import { withCoreStylesheet } from "@k2b/cloud/ssr/testing";
import { measureV2Layout } from "@k2b/ui/v2/testing";
import tailwind from "bun-plugin-tailwind";
import { Hono } from "hono";
import type { Browser } from "playwright";
import { launchBrowser, settled } from "../../../../../../ui/test/browser";
import { plexPreloads } from "../../../../../../ui/test/plex-preloads";
import { registerSsrTestPlugin } from "../../../../../../ui/test/ssr-test-plugin";

// The takeover confirmation in the Empfang frame: one column under the operator's plate, a phone's width less its 16 px
// edges, the move bound to its form. Only a real engine lays that out. With `CLOUD_VISITOR_SHOTS` set, each state
// lands there as a full-page image.
const root = mkdtempSync(join(tmpdir(), "core-takeover-browser-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { default: handler } = await import("./takeover.page");
const capabilities = await import("@k2b/cloud/capabilities/server");
const { buildFontAssets } = await import("../../../../../scripts/font-assets");
const { buildTablerIconAssets } = await import("../../../../../scripts/tabler-assets");
const origin = "https://cloud.example.test";

const person = (id: string, uid: string, displayName: string, roles: User["roles"]): User => ({
  id,
  uid,
  roles,
  provider: "local",
  profile: "user",
  givenname: displayName.split(" ")[0]!,
  sn: displayName.split(" ").slice(1).join(" "),
  displayName,
  mail: `${uid}@example.test`,
  avatarHash: null,
  ipa: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
});
// a long name and username, as a phone must still fit them
const eva = person("11111111-1111-4111-8111-111111111111", "eva.schulz-wiedemann", "Eva Schulz-Wiedemann", ["user"]);
const rita = person("33333333-3333-4333-8333-333333333333", "root", "Rita Root", ["user", "admin"]);
const admin = person("22222222-2222-4222-8222-222222222222", "admin", "Ada Admin", ["user", "admin"]);

let fresh = true;
const spies: Array<{ mockRestore(): void }> = [];
beforeEach(() => {
  fresh = true;
  spies.push(
    spyOn(services.accounts.users, "get").mockImplementation(
      async (lookup) => ("id" in lookup ? ([eva, rita].find((user) => user.id === lookup.id) ?? null) : null) as never,
    ),
    spyOn(auth, "browserSignIn").mockImplementation(async () => ({ userId: admin.id, sid: "s", authEpoch: 1 })),
    spyOn(auth, "getAuthority").mockReturnValue(null as never),
    spyOn(services.appRoutes, "ownerOf").mockImplementation(async (path) => (path.startsWith("/admin/freeipa/") ? "freeipa" : null)),
    spyOn(services, "requireConfirmedBrowserSignIn").mockImplementation(async (_tx, _signIn, reject) =>
      fresh ? ({} as never) : reject("REAUTHENTICATE"),
    ),
    spyOn(capabilities, "getCapabilityCatalogApp").mockResolvedValue({
      ok: true,
      data: { manifest: { accountSource: { title: "FreeIPA" } } } as never,
    }),
  );
});
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
});

let browser: Browser;
let css: string;
beforeAll(async () => {
  // As the page template links them on a v2 visitor page: Core's own stylesheet, then Core's v2.css.
  const built = await Promise.all([
    Bun.build({ entrypoints: [resolve(import.meta.dir, "../../../../styles/app.css")], plugins: [tailwind] }),
    Bun.build({ entrypoints: [resolve(import.meta.dir, "../../../../../../cloud/src/styles/v2-page.css")] }),
  ]);
  for (const build of built) if (!build.success) throw new AggregateError(build.logs, "Could not compile the stylesheets.");
  css = (await Promise.all(built.map((build) => build.outputs[0]!.text()))).join("\n");
  await buildFontAssets(join(root, "public"));
  await buildTablerIconAssets(join(root, "public"));
  browser = await launchBrowser();
}, 60_000);
afterAll(async () => {
  await browser?.close();
});

const states = {
  ready: { account: eva.id, fresh: true, refused: "" },
  "confirm-identity": { account: eva.id, fresh: false, refused: "" },
  administrator: { account: rita.id, fresh: true, refused: "" },
  unavailable: { account: eva.id, fresh: true, refused: "&refused=unavailable" },
};

const show = async (state: keyof typeof states, width: number, theme: "light" | "dark") => {
  const visit = states[state];
  fresh = visit.fresh;
  const app = new Hono()
    .use((c, next) => {
      c.set("user" as never, admin as never);
      c.set("runtime" as never, { apps: [] } as never);
      return next();
    })
    .get("/admin/people/:id/takeover", ...handler);
  const response = await withCoreStylesheet(() =>
    app.request(`${origin}/admin/people/${visit.account}/takeover?source=freeipa&return=%2Fadmin%2Ffreeipa%2Faccounts${visit.refused}`),
  );
  expect(response.status).toBe(200);
  const [, attributes, content] = /<body([^>]*)>([\s\S]*)<\/body>/.exec(await response.text())!;
  const phone = width < 768;
  const tab = await browser.newPage({
    viewport: { width, height: phone ? 844 : 900 },
    deviceScaleFactor: 2,
    isMobile: phone,
    hasTouch: phone,
  });
  try {
    const plex = plexPreloads(`${origin}/public/fonts/`);
    await tab.route(`${origin}/public/**`, (route) => plex.fulfill(route, join(root, new URL(route.request().url()).pathname)));
    await tab.route(`${origin}/branding/logo`, (route) =>
      route.fulfill({ path: resolve(import.meta.dir, "../../../../../../cloud/public/logo.svg") }),
    );
    await plex.show(
      tab,
      `${origin}/`,
      `<!doctype html><html lang="en" class="${theme}"><head><meta http-equiv="Content-Security-Policy" content="script-src &#39;none&#39;"><base href="${origin}/"><meta name="viewport" content="width=device-width, initial-scale=1">` +
        `${plex.links}<link rel="stylesheet" href="${origin}/public/fonts.css"><link rel="stylesheet" href="${origin}/public/tabler-icons.css"><style>${css}</style><style>solid-client,solid-island{display:contents}</style></head>` +
        `<body${attributes}>${content}</body></html>`,
    );
    await tab.evaluate(() => document.fonts.ready);
    await settled(tab);
    const layout = await measureV2Layout(tab, { root: ".minimal-reception-task" });
    const shots = process.env.CLOUD_VISITOR_SHOTS;
    if (shots) {
      mkdirSync(shots, { recursive: true });
      await tab.screenshot({ path: join(shots, `takeover-${state}-${theme}-${width}.png`), fullPage: true });
    }
    const boxes = await tab.evaluate(() => {
      const column = document.querySelector(".minimal-reception-col")!.getBoundingClientRect();
      return {
        scrollWidth: document.documentElement.scrollWidth,
        column: { left: column.left, right: column.right },
        cut: Array.from(document.querySelectorAll(".minimal-reception-col :is(a, button, b, h1, p)"))
          .filter((element) => {
            const box = element.getBoundingClientRect();
            return box.width > 0 && (box.left < column.left - 0.5 || box.right > column.right + 0.5);
          })
          .map((element) => element.textContent?.trim()),
        move: Array.from(document.querySelectorAll<HTMLButtonElement>("main button[type=submit]")).map((button) => ({
          bound: !!button.form,
          action: button.form?.getAttribute("action") ?? null,
        })),
        identity: document.querySelector<HTMLAnchorElement>(".cv-action a")?.getAttribute("href") ?? null,
        back: document.querySelector<HTMLAnchorElement>(".cv-quiet a")?.getAttribute("href"),
      };
    });
    return { problems: layout.problems, ...boxes };
  } finally {
    await tab.close();
  }
};

describe("the takeover confirmation on v2", () => {
  for (const [width, theme] of [
    [390, "light"],
    [1440, "light"],
    [390, "dark"],
  ] as const)
    for (const state of Object.keys(states) as (keyof typeof states)[])
      test(`${state} ${theme} at ${width}`, async () => {
        const page = await show(state, width, theme);
        expect(page.problems).toEqual([]);
        expect(page.scrollWidth).toBeLessThanOrEqual(width);
        expect(page.cut).toEqual([]);
        // a phone's width less its 16 px edges; a desktop centres a share's width
        if (width === 390) expect([page.column.left, page.column.right]).toEqual([16, 374]);
        expect(page.back).toBe("/admin/freeipa/accounts");
        if (state === "ready" || state === "unavailable")
          expect(page.move).toEqual([
            { bound: true, action: `/admin/people/${eva.id}/takeover?source=freeipa&return=%2Fadmin%2Ffreeipa%2Faccounts` },
          ]);
        else expect(page.move).toEqual([]);
        expect(page.identity?.startsWith("/auth/login?redirectTo=") ?? false).toBe(state === "confirm-identity");
      });
});
