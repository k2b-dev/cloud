import { type AuthContext, getLocale } from "@k2b/cloud/server";
import { Layout, MinimalLayout } from "@k2b/cloud/ssr";
import { AppWorkspace } from "@k2b/ui";
import type { Context } from "hono";
import { ssr } from "../config";
import CodePageHost from "./PageHost";
import type { CodePageProvenanceSeed } from "./page-provenance-contracts";

/** Fetch metadata chooses only the surrounding layout. Admission and route execution stay identical. */
export const embeddedCodePage = (c: Context) => c.req.header("Sec-Fetch-Dest") === "iframe";

export type HostedCodePage = {
  /** The frame's whole document, with Cloud's policy in front of the page's HTML. */
  document: string;
  /** The page's own `<title>`, or the Cloud's name when it has none. */
  title: string;
  /** The page runs its own scripts (an approved `page_scripts` grant); the label says so outside the frame. */
  scripts: boolean;
  codeId: string;
  csrf: string | null;
  /** The label beside the frame, already reduced to this viewer. */
  provenance: CodePageProvenanceSeed;
  /**
   * Where the page stands: `workspace`, the Cloud workspace of a members' route; `reception`, the Empfang frame of the
   * Cloud's visitor pages for a public route, for every viewer; `plain`, the page alone (`layout: "plain"`).
   */
  frame: "workspace" | "reception" | "plain";
};
export type CodePageHostingContext = AuthContext & {
  /** `settings` is the installation snapshot the settings middleware sets, as the layout reads it. */
  Variables: { hostedCodePage: HostedCodePage; settings?: { app?: { name?: string } } };
};
/**
 * Hosting builds the frame's document before this final SSR handler. A members' route renders inside the Cloud
 * workspace; a public route stands in the Empfang frame of the visitor pages for everyone, members included, so its
 * builder sees what visitors see; a route declared with `layout: "plain"` renders the page alone. Every variant carries
 * the feat/code label outside the frame, from `provenance`.
 */
export const codePageHandlers = ssr<CodePageHostingContext>((context) => {
  const { frame, ...page } = context.get("hostedCodePage");
  context.get("page").title = page.title;
  const view = () => <CodePageHost {...page} frame={frame} locale={getLocale(context)} />;
  // An owner app already supplies the workspace. Keep the canonical URL, frame kind, label and bridge
  // (including relative form actions). Fetch metadata only chooses chrome after normal admission.
  const embedded = frame === "workspace" && embeddedCodePage(context);
  return () =>
    frame === "plain" || embedded ? (
      <MinimalLayout c={context} preferences={false}>
        <main>{view()}</main>
      </MinimalLayout>
    ) : frame === "reception" ? (
      // The operator's plate, the page in the document column, the label under it. The column starts right under the
      // frame's top edge: the frame learns its height only once it has loaded, and a form's answer is shorter or longer
      // than the form, so a centred column would jump. The label and the frame's notices are v1 islands (`v1Islands`).
      <MinimalLayout c={context} ui="v2" v1Islands reception={{ width: "document", align: "start" }}>
        {view()}
      </MinimalLayout>
    ) : (
      // The header names the page, or the Cloud when it has no title; never Core, which only hosts it.
      <Layout c={context} title={page.title} headTitle="page" fullWidth>
        {/* The app card every app has. No head row: the page shows its own title. No sidebar until Code declares
            navigation. Main scrolls, so the footer with the feat/code label sticks to the card's bottom edge; its own
            fade replaces Main's, which would blend the label out with the content. */}
        <AppWorkspace mobileSurface="flush" class="min-h-0 flex-1" resizable={false} head={false}>
          <AppWorkspace.Content>
            <AppWorkspace.Main class="code-page-main" scrollFade={false}>
              {view()}
            </AppWorkspace.Main>
          </AppWorkspace.Content>
        </AppWorkspace>
      </Layout>
    );
});
