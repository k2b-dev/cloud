import { afterAll, beforeAll, setDefaultTimeout, spyOn } from "bun:test";
import { resolve } from "node:path";
import { Hono } from "hono";
import {
  installSsrTransform,
  type PageSwapApp,
  type PageSwapEnvironment,
  pageSwapContract,
  startPageSwapApp,
} from "../../../../scripts/fixtures/page-swap-app";
import { launchHookMs } from "../../../ui/test/browser";
import { SPACE_NOW, spaceScreenProps } from "./[id]/_components/workspace/space-screen.fixture";
import { overviewWork } from "./overview.fixture";

setDefaultTimeout(60_000);
const appRoot = resolve(import.meta.dir, "../..");
installSsrTransform(appRoot);
const { default: myWork } = await import("./page");
const { default: space } = await import("./[id]/page");
const { spacesService } = await import("../service");
const { spacesPublicResources } = await import("../service/public-resources");
const grants = await import("../service/space-grants");
const mail = await import("../service/mail-integration");
const overview = await import("../service/overview");
const reach = await import("../service/reach");
const workspace = await import("./[id]/_components/workspace/workspace-state");
const first = "/app/spaces";
const second = first + "/Space1?item=Item01";
const failurePath = first + "/failed";
const fixture = spaceScreenProps(second);
const spies = [
  spyOn(reach, "readReachableSpaceIds").mockResolvedValue([]),
  spyOn(overview, "loadSpacesSidebar").mockResolvedValue(fixture.sidebar),
  spyOn(overview, "loadOverviewWork").mockResolvedValue(overviewWork),
  spyOn(spacesService.activity, "list").mockResolvedValue({ items: [], nextCursor: null }),
  spyOn(mail, "isMailInvitationIntegrationAvailable").mockResolvedValue(false),
  spyOn(spacesPublicResources, "resolvePublicId").mockResolvedValue("22222222-2222-4222-8222-222222222222"),
  spyOn(grants, "loadSpaceGrants").mockImplementation(async () => ["read", "read"]),
  spyOn(workspace, "loadSpacesWorkspaceState").mockImplementation(async ({ href }) => ({
    ...spaceScreenProps(href).state,
    canWrite: false,
    snapshotAt: SPACE_NOW,
  })),
];
let app: PageSwapApp;
beforeAll(async () => {
  app = await startPageSwapApp({
    appRoot,
    componentRoots: [resolve(appRoot, "src")],
    stylesheet: resolve(appRoot, "src/styles/app.css"),
    app: {
      id: "spaces",
      name: "Spaces",
      icon: "ti ti-layout-kanban",
      description: "Spaces",
      routes: ["/app/spaces", "/api/spaces", "/public/spaces"],
      nav: { href: first, section: "primary" },
    },
    routes: new Hono<PageSwapEnvironment>()
      .use("*", async (c, next) => {
        const user = c.get("user");
        if (!user) throw new Error("Missing test user");
        c.set("actor", { kind: "user", user });
        c.set("credentialKind", "session");
        c.set("accessSubject", { type: "user", userId: user.id });
        await next();
      })
      .get("/api/spaces/Space1/items/Item01/detail", (c) => c.json(fixture.state.selectedItemDetail))
      .get("/api/spaces/Space1/wormholes", (c) => c.json([]))
      .get("/api/spaces/workspace/view", (c) => c.json({ kind: "list", currentView: "list", itemsResult: fixture.state.itemsResult }))
      .get(first, ...myWork)
      .get(first + "/:id", ...space),
    failurePath,
  });
}, launchHookMs + 30_000);
afterAll(async () => {
  for (const spy of spies) spy.mockRestore();
  await app?.close();
});
const toSecond = `[data-nav-root] a.xp-t[href="${second}"]`;
pageSwapContract(
  "Spaces",
  () => app,
  {
    first,
    second,
    toSecond,
    toFirst: `[data-nav-root] a[href="${first}"]`,
    ready: async (page, path) => {
      await page
        .locator(path === second ? '[data-nav-root] [data-k2-part="Pane"][data-detail]' : toSecond)
        .first()
        .waitFor();
    },
    regions: ['[data-k2-part="Nav"]', '[data-k2-part="Pane"][data-detail]'],
  },
  failurePath,
);
