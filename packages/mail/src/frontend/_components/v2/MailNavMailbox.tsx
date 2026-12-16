import { Button, Canvas, Menu, Nav, type NavProps } from "@k2b/ui/v2";
import type { mailV2NavGroups } from "./mail-v2-nav";

/** Remains in view as the folders scroll. The name always opens this mailbox’s inbox. */
export function MailNavMailbox(props: Pick<NavProps, "primary" | "actions" | "foot"> & { navigation: ReturnType<typeof mailV2NavGroups> }) {
  const box = () => props.navigation.mailbox;
  return (
    <Nav
      title="Mail"
      icon="mail"
      primary={props.primary}
      actions={props.actions}
      groups={props.navigation.sidebar}
      foot={props.foot}
      switcher={
        <Canvas label={box().label}>
          <div class="mail-rp mailbox-switch">
            <Button variant="text" href={box().href} onNavigate={box().onNavigate} icon={box().icon} title={box().label}>
              {box().label}
            </Button>
            <Menu label={props.navigation.management.label} items={[...box().menu, ...props.navigation.management.items]} />
          </div>
        </Canvas>
      }
    />
  );
}
