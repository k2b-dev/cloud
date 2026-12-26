import { ButtonLink, Illustration, Placeholder } from "@k2b/ui";
import type { Context } from "hono";
import type { PageErrorOptions, PageErrorStatus } from "../_internal/page-responses";
import { PWA_SCOPE } from "../contracts/pwa";
import { invitationHtml, maintenanceGameMessages, offersMaintenanceGame } from "../maintenance-game";
import { getLocale } from "../server/locale";
import { resolveAppPresentation } from "../shared/app-presentation";
import ErrorPageGame from "./ErrorPageGame.island";
import { ERROR_PAGE_GAME_CSS } from "./error-page-game-styles";
import Layout from "./Layout";
import MinimalLayout from "./MinimalLayout";
import PageErrorScreen, { PageErrorContent } from "./PageErrorScreen";
import PwaLayout from "./PwaLayout";
import { pageErrorMessages } from "./page-error-messages";
import { pwaMessages } from "./pwa-messages";
import { getRuntimeContext } from "./runtime";

/**
 * The part a page of the mobile app belongs to, by its owner, in the reader's language. Read from the whole registry:
 * the display view leaves out apps with declared access until it is preloaded, and the owner names only itself here.
 */
const pwaPartName = (c: Context): string | undefined => {
  const owner = c.get("page").pwaOwner;
  const app = owner ? getRuntimeContext(c).apps.find((candidate) => candidate.id === owner && candidate.pwa) : undefined;
  return app ? resolveAppPresentation(app, getLocale(c)).name : undefined;
};

export const renderPageError = (c: Context, status: PageErrorStatus, options: PageErrorOptions) => {
  const { t } = pageErrorMessages.resolve([getLocale(c)]);
  // In the mobile app a part that refuses names itself, so the person knows what to ask for.
  const part = options.layout === "pwa" && status === 403 ? pwaPartName(c) : undefined;
  const partText = part ? pwaMessages.resolve([getLocale(c)]).t : undefined;
  const title =
    options.title ??
    (part && partText ? partText.partForbidden({ name: part }) : status === 403 ? t.forbidden : status === 404 ? t.notFound : t.failed);
  const description =
    options.description ??
    (part && partText
      ? partText.partForbiddenDescription({ name: part })
      : status === 403
        ? t.forbiddenDescription
        : status === 404
          ? t.notFoundDescription
          : t.failedDescription);
  const action = options.action ?? { label: t.home, href: "/" };
  c.get("page").title = title;
  // Only the generic „not found“ and server failure offer the mini game, below the way out.
  const offered = offersMaintenanceGame(status, { ...options, path: c.req.path });
  const game = () => {
    const words = maintenanceGameMessages.resolve([getLocale(c)]).t;
    return (
      <>
        <style innerHTML={ERROR_PAGE_GAME_CSS} />
        <div innerHTML={invitationHtml(words)} />
        <ErrorPageGame t={words} />
      </>
    );
  };

  if (options.layout === "pwa") {
    const pwa = pwaMessages.resolve([getLocale(c)]).t;
    return () => (
      <PwaLayout c={c} title={title}>
        <Placeholder
          state={status >= 500 ? "error" : "empty"}
          illustration={<Illustration name={status === 403 ? "lock" : status === 404 ? "missing" : "error"} />}
          title={title}
          description={description}
          action={
            <ButtonLink href={options.action?.href ?? PWA_SCOPE} variant="secondary">
              {options.action?.label ?? pwa.errorAction}
            </ButtonLink>
          }
        />
      </PwaLayout>
    );
  }

  const screen = {
    status,
    title,
    description,
    action,
    // never a protocol-relative address: `//elsewhere.example/a` stays on this Cloud
    retryHref: `${c.req.path.replace(/^\/+/, "/")}${new URL(c.req.url).search}`,
    labels: { retry: t.retry, search: t.search, home: t.home },
    game: offered ? game() : undefined,
  };
  return () =>
    options.layout === "minimal" ? (
      // a page outside the shell: the Empfang frame, the house's plate on top (cloud-dev/core-besucherseiten-v2, 34)
      <MinimalLayout c={c} ui="v2" reception={{ width: "form" }}>
        <PageErrorContent {...screen} compact />
      </MinimalLayout>
    ) : (
      // The Cloud shell's error page is a v2 screen; the minimal and the mobile app's pages follow with their v2 frames
      // (#4227, #4248). The shell gets no title: the phone bar shows the app, and the document keeps the page's title
      // through `page.title`.
      <Layout c={c} fullWidth ui="v2">
        <PageErrorScreen {...screen} />
      </Layout>
    );
};
