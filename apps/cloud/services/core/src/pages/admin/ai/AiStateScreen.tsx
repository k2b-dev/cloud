import { refreshCurrentPath } from "@k2b/ssr/nav";
import { Empty, Failed, Illustration, type NavProps, useLocale } from "@k2b/ui/v2";
import AreaFrame from "../_area/AreaFrame";
import type { AiAreaSection } from "./area";
import { aiAreaLink, aiSectionLabel } from "./frame";
import { aiAreaMessages } from "./messages";

/**
 * A section that cannot show its content: the person is no administrator (the way back to the start), or the catalog
 * could not be read (try again; nothing changed). The admin bar stays, so every other place is one step away.
 */
export default function AiStateScreen(props: { nav: NavProps; section: AiAreaSection; kind: "noPermission" | "failed" }) {
  const locale = useLocale();
  const t = () => aiAreaMessages.resolve([locale()]).t;
  return (
    <AreaFrame nav={props.nav} area={aiAreaLink(locale())} title={aiSectionLabel(locale(), props.section)}>
      {props.kind === "noPermission" ? (
        <Empty
          illustration={<Illustration name="lock" />}
          text={`${t().nopermTitle}. ${t().nopermSub}`}
          inlineAction={{ label: t().toStart, href: "/" }}
        />
      ) : (
        <Failed
          illustration={<Illustration name="error" />}
          text={`${t().loadFailTitle}. ${t().loadFailSub}`}
          onRetry={() => void refreshCurrentPath()}
        />
      )}
    </AreaFrame>
  );
}
