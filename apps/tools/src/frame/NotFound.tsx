import { Button, ErrorScreen, Pane, Workspace } from "@k2b/ui/v2";
import { type Locale, pageHref } from "../site";
import { siteMessages } from "./messages";

/** What an unknown address shows, with the way to all tools. */
export const NotFound = (props: { locale: Locale }) => {
  const t = () => siteMessages.resolve([props.locale]).t;
  return (
    <Workspace>
      <Pane label={t().notFoundTitle}>
        <ErrorScreen
          code="404"
          title={t().notFoundTitle}
          text={t().notFoundText}
          actions={
            <Button variant="primary" href={pageHref(props.locale)}>
              {t().showAll}
            </Button>
          }
        />
      </Pane>
    </Workspace>
  );
};
