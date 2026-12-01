import { Button, ErrorScreen, Pane, Workspace } from "@k2b/ui/v2";
import type { JSX } from "solid-js";
import ErrorPageSearch from "./ErrorPageSearch.island";

export type PageErrorScreenProps = {
  status: number;
  title: string;
  description: string;
  /** The page's way out, home by default; `icon` is a Tabler name without the `ti-` prefix. */
  action: { label: string; href: string; icon?: string };
  /** The address that failed, so "Erneut versuchen" loads it again without a script. */
  retryHref: string;
  labels: { retry: string; search: string; home: string };
  /** The waiting game's invitation, where a generic page offers it. */
  game?: JSX.Element;
  /** In the Empfang column of a page outside the shell: compact, with no search (it needs the shell). */
  compact?: boolean;
};

/**
 * An error page on UI v2 in the Cloud shell (approved direction A "Zeichen"): the code large, the title, one sentence
 * and two ways out, in the middle of the page, without a head of its own. A failure of the server offers to load the
 * same address again first and the page's way out second (home, when its own way out only loads it again); a missing or
 * closed page offers its way out first and the search second.
 */
export default function PageErrorScreen(props: PageErrorScreenProps) {
  return (
    <Workspace>
      {/* named by its status, so a page's own title never stands in an attribute */}
      <Pane label={String(props.status)}>
        <PageErrorContent {...props} />
      </Pane>
    </Workspace>
  );
}

/** The error screen itself, without the place it stands in: a pane of the shell, or the Empfang column. */
export function PageErrorContent(props: PageErrorScreenProps) {
  const failure = () => props.status >= 500;
  // a failed page whose own way out loads the same address again needs no second "try again", but a way home
  const path = (href: string) => new URL(href, "http://page.invalid").pathname;
  const retriesOnly = () => path(props.action.href) === path(props.retryHref);
  const way = (variant: "primary" | "secondary") => (
    <Button variant={variant} icon={props.action.icon ?? "home"} href={props.action.href}>
      {props.action.label}
    </Button>
  );
  return (
    <ErrorScreen
      code={String(props.status)}
      title={props.title}
      text={props.description}
      actions={
        failure() ? (
          <>
            <Button variant="primary" icon="refresh" href={props.retryHref}>
              {props.labels.retry}
            </Button>
            {retriesOnly() ? (
              <Button icon="home" href="/">
                {props.labels.home}
              </Button>
            ) : (
              way("secondary")
            )}
          </>
        ) : (
          <>
            {way("primary")}
            {props.compact ? null : <ErrorPageSearch label={props.labels.search} />}
          </>
        )
      }
      foot={props.game}
      compact={props.compact}
    />
  );
}
