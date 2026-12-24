import { Button, Canvas, Pane, RecordHead, useLocale } from "@k2b/ui/v2";
import GridsV2Frame from "../_frame/GridsV2Frame";
import type { BaseLink, BaseView } from "../bases/api";
import { frameBase } from "../bases/frame-base";
import { basesMessages } from "../bases/messages";
import type { BaseCode } from "../model";
import { v2Paths } from "../paths";
import { codeMessages } from "./messages";

/** The outer document belongs to Core. Only Core hosts the isolated page and its provenance. */
export default function BasePage(props: { base: BaseView; bases: readonly BaseLink[]; nav: BaseCode; page: BaseCode["pages"][number] }) {
  const locale = useLocale();
  return (
    <GridsV2Frame
      base={frameBase(props.base, basesMessages.resolve([locale()]).t.tables, props.nav)}
      bases={props.bases}
      current={props.page.href}
    >
      <Pane
        label={props.page.title}
        back={{ label: props.base.name, href: v2Paths.base(props.base.id) }}
        head={
          <RecordHead
            name={props.page.title}
            mark={{ icon: "code" }}
            meta={props.base.name}
            actions={
              <Button
                icon="external-link"
                label={codeMessages.resolve([locale()]).t.separate}
                href={props.page.href}
                onNavigate={() => {
                  window.open(props.page.href, "_blank", "noopener");
                }}
              />
            }
          />
        }
      >
        <Canvas label={props.page.title} height="fill">
          <iframe title={props.page.title} src={props.page.href} width="100%" height="100%" />
        </Canvas>
      </Pane>
    </GridsV2Frame>
  );
}
