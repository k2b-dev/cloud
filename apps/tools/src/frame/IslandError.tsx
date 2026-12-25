import type { IslandErrorProps } from "@k2b/ssr";
import { Failed, Pane, useLocale, Workspace } from "@k2b/ui/v2";
import { siteMessages } from "./messages";

/** The page could not be drawn: its place says so and offers to draw it again. */
export default function IslandError(props: IslandErrorProps) {
  const locale = useLocale();
  const t = () => siteMessages.resolve([locale()]).t;
  return (
    <Workspace>
      <Pane label={t().siteName}>
        <Failed text={t().renderError} onRetry={() => props.reset()} />
      </Pane>
    </Workspace>
  );
}
