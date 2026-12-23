import { ButtonLink, IconButtonLink, type PageTrailLink, useLocale } from "@k2b/ui";
import CloudShell from "./CloudShell.island";
import type { LayoutBreadcrumb } from "./layout-runtime";
import { platformMessages } from "./platform-messages";

type LayoutHeaderProps = {
  authenticated: boolean;
  /** The page is built with `@k2b/ui/v2`: the search button opens the search of its head when it has one. */
  pageSearch?: boolean;
  panelOpen?: boolean;
  title?: string;
  /** The title is the page's own name (`headTitle="page"`), so it follows the page when that changes in place. */
  namesPage?: boolean;
  /** A signed-in v2 page: the page above it (`null`: none), which the phone bar names as its way up in the title's place. */
  up?: PageTrailLink | null;
  launchpad: boolean;
  breadcrumbs?: LayoutBreadcrumb[];
  /** Where Sign in leads on signed-out pages; it returns the person to this page afterwards. */
  loginHref?: string;
};

/**
 * Phones (below `md`) always get this header. From `md` it remains only on
 * anonymous pages; signed-in people reach Home, search, the panel, the app grid,
 * and their profile through the rail, so the app area starts at the top edge.
 * On a signed-in phone it is the title row on the app gradient: it holds the
 * title, search, the panel control when available, and the app menu, which
 * leads with Start. Anonymous pages have no rail: their header is the
 * same floating card at every width with Home, the app grid when apps
 * are open to visitors, language, appearance, and Sign in. Between Home and
 * the controls it shows the app name from `md` and the breadcrumbs from `lg`.
 * Home and Sign in stay server markup, so focus on them survives the shell's
 * mount; the shell renders the title and the controls between them.
 */
export default function LayoutHeader(props: LayoutHeaderProps) {
  const locale = useLocale();
  const t = () => platformMessages.resolve([locale()]).t;
  return (
    <header
      class={`layout-header paper min-h-[2.875rem] shrink-0 items-center max-lg:px-2 max-lg:py-1.5 lg:px-3 lg:py-2 ${props.authenticated ? "max-lg:flex lg:hidden" : "flex"}`}
      style="box-shadow: var(--ui-shadow-surface)"
      // read by the shell in the browser; here it costs no island props
      data-names-page={props.namesPage ? "" : undefined}
    >
      {/* A long title must not squeeze the button; `shrink-0` sits on a wrapper because the button's own
          styles would win over a utility on the link. */}
      {!props.authenticated && (
        <div class="flex shrink-0">
          <IconButtonLink href="/" label={t().home}>
            <img src="/branding/logo" alt="" class="h-6 w-6" />
          </IconButtonLink>
        </div>
      )}
      <CloudShell
        slot="header"
        panelOpen={props.panelOpen}
        authenticated={props.authenticated}
        // only a v2 page sends it, so the island's props of every other page stay as they were
        {...(props.pageSearch ? { pageSearch: true } : {})}
        title={props.title}
        // only a signed-in v2 page sends it, so the island's props of every other page stay as they were
        {...(props.up !== undefined ? { up: props.up } : {})}
        launchpad={props.launchpad}
        breadcrumbs={props.breadcrumbs}
      />
      {!props.authenticated && (
        <div class="ml-2 flex shrink-0">
          <ButtonLink href={props.loginHref ?? "/auth/login"} variant="primary">
            <i class="ti ti-login" aria-hidden="true" />
            {t().signIn}
          </ButtonLink>
        </div>
      )}
    </header>
  );
}
