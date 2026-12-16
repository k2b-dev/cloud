import { createSignal } from "solid-js";
import { Nav, navRail, Pane, Text, Workspace } from "../src/v2";

export function Demo(props: { minimum?: number; preferred?: number } = {}) {
  const [preferred, setPreferred] = createSignal<number | undefined>(props.preferred ?? 1126);
  if (typeof window !== "undefined") window.__panePreference = setPreferred;
  return (
    <Workspace
      collapsible={navRail}
      sidebar={<Nav title="Workshop" icon="hammer" groups={[{ items: [{ label: "Orders", icon: "list", href: "#orders" }] }]} />}
    >
      <Pane label="Order workspace">
        <Pane.Split>
          <Pane label="Orders" width={{ min: props.minimum ?? 640, default: 1126 }} preferredWidth={preferred()}>
            <Text>Order A-1042</Text>
          </Pane>
          <Pane side label="Notes" width={{ fixed: 200 }}>
            <Text>Notes</Text>
          </Pane>
        </Pane.Split>
      </Pane>
    </Workspace>
  );
}
