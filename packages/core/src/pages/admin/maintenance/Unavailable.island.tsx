import { AdminWorkspace } from "@k2b/cloud/ssr/islands";
import { type NavProps, Notice, Pane } from "@k2b/ui/v2";

/** Maintenance mode when its state cannot be read or is not allowed: the frame, and why; no head, the admin bar names the place. */
export default function MaintenanceUnavailable(props: { nav: NavProps; title: string; message: string }) {
  return (
    <AdminWorkspace nav={props.nav}>
      <Pane label={props.title}>
        <Notice tone="bad">{props.message}</Notice>
      </Pane>
    </AdminWorkspace>
  );
}
