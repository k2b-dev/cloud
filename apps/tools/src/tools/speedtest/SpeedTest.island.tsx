import SpeedtestPane, { createSpeedtest, SpeedtestStart, speedtestAction } from "@k2b/speedtest/pane";
import { Empty, Illustration, Pane, useLocale } from "@k2b/ui/v2";
import ToolScreen from "../../frame/ToolScreen";
import type { Site } from "../../site";
import { speedtestPageMessages } from "./messages";

type Props = { site: Site; server?: string };

/**
 * The speed test: the measurement of `@k2b/speedtest` against the server the site was built with. It is the one tool
 * that contacts a server, and its page says so.
 */
export default function SpeedTest(props: Props) {
  return props.server ? <Measurement site={props.site} server={props.server} /> : <NoServer site={props.site} />;
}

/** The name of the tool in the language of the page, as the navigation shows it. */
const toolName = (site: Site) => site.tools.find((tool) => tool.id === site.open)!.name;

function Measurement(props: { site: Site; server: string }) {
  const locale = useLocale();
  const t = () => speedtestPageMessages.resolve([locale()]).t;
  const speedtest = createSpeedtest({ server: props.server, initialCliVariant: "node" });
  return (
    <ToolScreen site={props.site} primary={speedtestAction(speedtest)} end={<SpeedtestStart speedtest={speedtest} floats />}>
      <SpeedtestPane
        speedtest={speedtest}
        label={toolName(props.site)}
        intro={t().contacts}
        limitNote={t().limitReached}
        footer={<p>{t().limits}</p>}
      />
    </ToolScreen>
  );
}

function NoServer(props: { site: Site }) {
  const locale = useLocale();
  const t = () => speedtestPageMessages.resolve([locale()]).t;
  return (
    <ToolScreen site={props.site}>
      <Pane label={toolName(props.site)}>
        <Empty illustration={<Illustration name="offline" />} text={t().noServer} />
      </Pane>
    </ToolScreen>
  );
}
