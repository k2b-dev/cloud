import { Bar, Button, Text, Workspace } from "@k2b/ui/v2";
import SpeedtestPane, { createSpeedtest, SpeedtestStart, speedtestAction } from "../ui/SpeedtestPane";
import { type SiteLocale, siteText } from "./text";

/**
 * The public speed test: one v2 workspace without a sidebar. The head names the page and holds the start, as the
 * approved mockup draws it ("Erneut messen" at the head's end), beside the other language; on the phone the start floats.
 */
export default function PublicSpeedtest(props: { server: string; locale: SiteLocale }) {
  const text = () => siteText[props.locale];
  const speedtest = createSpeedtest({ server: props.server, initialCliVariant: "node" });
  return (
    <Workspace
      primary={speedtestAction(speedtest)}
      head={
        <Bar
          start={<Text type="body">{text().title}</Text>}
          end={
            <>
              {/* k2b-ui gap: a v2 Button link takes no `lang` / `hreflang`; the v1 header link named the other language so */}
              <Button keep variant="ghost" icon="language" href={props.locale === "de" ? "/en" : "/de"} title={text().language}>
                {props.locale === "de" ? "English" : "Deutsch"}
              </Button>
              <SpeedtestStart speedtest={speedtest} floats />
            </>
          }
        />
      }
    >
      <SpeedtestPane
        speedtest={speedtest}
        label={text().title}
        intro={text().introduction}
        footer={
          <>
            <Text type="meta" muted>
              {text().limits}
            </Text>
            <Text type="meta" muted>
              {text().privacy}
            </Text>
            <Text type="meta" href="https://cloud.k2b.dev">
              {`${text().promotion} · ${text().promotionDetail}`}
            </Text>
          </>
        }
      />
    </Workspace>
  );
}
