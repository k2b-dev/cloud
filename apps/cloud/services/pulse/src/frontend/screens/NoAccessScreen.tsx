import V2WorkspaceNavigation from "@k2b/cloud/ssr/V2WorkspaceNavigation";
import { clipboard } from "@k2b/stdlib/browser";
import { Band, Bar, Button, Icon, Inline, Nav, Pane, Text, useToast, Workspace } from "@k2b/ui/v2";
import type { PulseNav } from "../../contracts";
import { usePulseMessages } from "../use-messages";
import { createBaseNav } from "./base-nav";
import { useScreenMessages } from "./messages";

/**
 * A base the person cannot open (headless concept v3, image 04), in Pulse's frame: the bases they can open in the
 * sidebar, "Kein Zugriff" in the head, what to do, and "Link kopieren" to send the address to someone who manages the
 * base. It names no one, no admin, owner or member, and nothing about the base beyond its address; the page answers 403.
 */
export default function NoAccessScreen(props: { nav: PulseNav }) {
  const t = usePulseMessages();
  const words = useScreenMessages();
  const toast = useToast();
  const nav = createBaseNav(props.nav, () => "");
  const copy = () =>
    void clipboard.copy(location.href).then(
      () => toast(words().linkCopied, { status: "ok" }),
      () => toast(words().linkCopyFailed, { status: "bad" }),
    );
  return (
    <>
      <V2WorkspaceNavigation label={t().appName} groups={nav.groups()} />
      {nav.dialog()}
      <Workspace
        sidebar={<Nav title={t().appName} icon="activity-heartbeat" groups={nav.groups()} />}
        sidebarLabel={words().bases}
        head={
          <Bar
            start={
              <Inline>
                <Icon name="lock" tone="muted" />
                <Text type="lead">{words().noAccessHead}</Text>
              </Inline>
            }
          />
        }
      >
        <Pane label={words().noAccessHead}>
          <Band>
            <Text>{words().noAccessLead}</Text>
            <Text type="meta" muted>
              {words().noAccessDetail}
            </Text>
          </Band>
          <Bar
            start={
              <Button icon="copy" onClick={copy}>
                {words().copyLink}
              </Button>
            }
          />
        </Pane>
      </Workspace>
    </>
  );
}
