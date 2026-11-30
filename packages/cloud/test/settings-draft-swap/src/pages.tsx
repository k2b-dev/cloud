import { Hono } from "hono";
import type { PageSwapEnvironment } from "../../../../../scripts/fixtures/page-swap-app";
import { defineApp } from "../../../src/_internal/define-app";
import Layout from "../../../src/ssr/Layout";
import DraftForm from "./DraftForm.island";

export const draftApp = defineApp({
  id: "draft",
  name: "Draft",
  icon: "ti ti-forms",
  description: "A settings form",
  baseUrl: "http://draft:3000",
  routes: ["/app/draft"],
  // Links inside the app swap the page, as in Accounts and Tools.
  pageSwap: true,
});

/** Two pages of one app: the settings form, and another page a link swaps to. */
export const draftRoutes = new Hono<PageSwapEnvironment>()
  .get(
    "/app/draft",
    ...draftApp.ssr((c) => () => (
      <Layout c={c} title={[{ title: "Draft", href: "/app/draft" }, { title: "Settings" }]}>
        <main data-draft-page="settings">
          <DraftForm />
          <a href="/app/draft/other">Other page</a>
        </main>
      </Layout>
    )),
  )
  .get(
    "/app/draft/other",
    ...draftApp.ssr((c) => () => (
      <Layout c={c} title={[{ title: "Draft", href: "/app/draft" }, { title: "Other" }]}>
        <main data-draft-page="other">
          <a href="/app/draft">Settings</a>
        </main>
      </Layout>
    )),
  );
