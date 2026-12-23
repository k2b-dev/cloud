import { AdminWorkspace } from "@k2b/cloud/ssr/islands";
import { Empty, Illustration, type NavProps, Pane } from "@k2b/ui/v2";
import { useCodeText } from "./parts";

/** A person without the Code policy admin right sees only that Cloud admins manage Code, and the way to the start. */
export default function NoAccessScreen(props: { nav: NavProps }) {
  const t = useCodeText();
  return (
    <AdminWorkspace nav={props.nav}>
      <Pane label={t().area}>
        <Empty
          fill
          illustration={<Illustration name="lock" />}
          title={t().nopermTitle}
          text={t().nopermSub}
          inlineAction={{ label: t().toStart, href: "/" }}
        />
      </Pane>
    </AdminWorkspace>
  );
}
