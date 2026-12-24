import type { FibelApp, FibelPage } from "@k2b/fibel";
import { fibelHtml } from "../ssr";
import HomePage from "./HomePage";
import { homeStateFromUrl } from "./home-state";

// Fibel adds " - Cloud" to the title
const title = "Open-source application platform";
const description =
  "Cloud is an open-source platform for TypeScript apps. Deploy each as a separate service with shared sign-in, permissions, UI components and AI.";

/**
 * Fibel 0.8 places every page in a collection and redirects `/en` to the default one, so the landing page
 * stays the host's own route. It renders through Fibel's layout as a page outside every collection: the
 * same header with search, Ask Cloud and footer as every other page, with no sidebar of its own.
 */
export async function renderHome(fibel: FibelApp, request: Request) {
  const locale = fibel.context.config.locales.find(({ code }) => code === "en") ?? { code: "en", label: "English" };
  const state = homeStateFromUrl(new URL(request.url));
  const page: FibelPage = {
    id: "cloud-home:en",
    kind: "custom",
    locale,
    slug: "/",
    href: "/en",
    sourcePath: "custom:/",
    raw: "",
    body: "",
    html: "",
    headings: [],
    meta: { title, description, navTitle: "Home", section: "Start", order: 0, hidden: false, tags: [], authors: [] },
    layout: "full",
    render: ({ renderDocument }) => fibelHtml(() => <HomePage state={state} />, { renderDocument }),
  };
  const rendered = await fibel.context.services.renderPage(page, request, fibel.context);
  return rendered instanceof Response ? rendered : new Response(rendered, { headers: { "Content-Type": "text/html; charset=utf-8" } });
}
