import { type AuthContext, auth, getLocale } from "@k2b/cloud/server";
import { i18n } from "@k2b/stdlib";
import { type Context, Hono } from "hono";
import { ssr } from "../../config";
import { GRIDS_V2_BASE } from "./paths";

/**
 * Addresses of the old Grids, which the new Grids did not take over (no data migration): its bases, shared forms and
 * documents, published apps and admin pages. One page answers them all; the old API answers one stable error code.
 */
const oldGridsMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      title: "This is no longer available",
      description: "This address belongs to the old Grids. Its bases, forms, documents and apps were not carried over to the new Grids.",
      open: "Open Grids",
    },
    de: {
      title: "Das gibt es nicht mehr",
      description:
        "Diese Adresse gehört zum alten Grids. Seine Basen, Formulare, Dokumente und Apps wurden nicht ins neue Grids übernommen.",
      open: "Grids öffnen",
    },
  },
});

/** The stable code of every request to the old Grids API. */
export const OLD_GRIDS_CODE = "grids_v1_removed";

/** A base of the old Grids had a six-character short ID; a base of the new Grids has a UUID. */
const OLD_BASE_ID = "[A-Za-z0-9]{6}";

/** The page for an address of the old Grids; `minimal` for addresses people open without signing in. */
export const oldGridsPage = (c: Context<AuthContext>, layout: "cloud" | "minimal" = "cloud") => {
  const { t } = oldGridsMessages.resolve([getLocale(c)]);
  return ssr.error(c, 404, {
    title: t.title,
    description: t.description,
    ...(layout === "cloud" ? { action: { label: t.open, href: "/app/grids", icon: "table" } } : { layout }),
  });
};

/** The answer of the old Grids API: 404 in Cloud's error body, with the stable code. */
export const oldGridsApi = (c: Context) =>
  c.json({ message: oldGridsMessages.resolve([getLocale(c)]).t.description, code: OLD_GRIDS_CODE }, 404);

/**
 * The addresses Grids answers besides its pages and API, mounted at the root before the pages: the preview's addresses
 * `/app/grids/v2/...` redirect to `/app/grids/...`; old bases, admin pages, shared forms and documents and published
 * apps get the page above.
 */
export const oldGridsRoutes = new Hono<AuthContext>()
  .get("/app/grids/v2", (c) => c.redirect(`${GRIDS_V2_BASE}${new URL(c.req.url).search}`, 301))
  .get("/app/grids/v2/*", (c) => {
    const url = new URL(c.req.url);
    return c.redirect(`${GRIDS_V2_BASE}${url.pathname.slice("/app/grids/v2".length)}${url.search}`, 301);
  })
  .get(`/app/grids/:base{${OLD_BASE_ID}}`, auth.requireRole("*"), (c) => oldGridsPage(c))
  .get(`/app/grids/:base{${OLD_BASE_ID}}/*`, auth.requireRole("*"), (c) => oldGridsPage(c))
  .get("/admin/grids", auth.requireRole("*"), (c) => oldGridsPage(c))
  .get("/admin/grids/*", auth.requireRole("*"), (c) => oldGridsPage(c))
  .get("/share/grids/*", auth.requireRole("*"), (c) => oldGridsPage(c, "minimal"))
  .get("/apps/*", auth.requireRole("*"), (c) => oldGridsPage(c, "minimal"));
