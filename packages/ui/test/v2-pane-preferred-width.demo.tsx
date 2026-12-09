import { createSignal, Show } from "solid-js";
import { Bar, Nav, navRail, Pane, Text, Workspace } from "../src/v2";

declare global {
  interface Window {
    __panePreference?: (width: number | undefined) => void;
    __paneDetail?: (open: boolean) => void;
    __paneNested?: (nested: boolean) => void;
    __paneRail?: (enabled: boolean) => void;
  }
}

export function Demo() {
  const [preferred, setPreferred] = createSignal<number | undefined>(1126);
  const [detail, setDetail] = createSignal(true);
  const [nested, setNested] = createSignal(false);
  const [rail, setRail] = createSignal(true);
  if (typeof window !== "undefined") {
    window.__panePreference = setPreferred;
    window.__paneDetail = setDetail;
    window.__paneNested = setNested;
    window.__paneRail = setRail;
  }
  const list = () => (
    <Pane label="Orders" width={{ min: 640, default: 1126 }} preferredWidth={preferred()}>
      <Text>Order A-1042</Text>
    </Pane>
  );
  return (
    <Workspace
      collapsible={rail() && navRail}
      detail={400}
      sidebar={<Nav title="Workshop" icon="hammer" groups={[{ items: [{ label: "Orders", icon: "list", href: "#orders" }] }]} />}
      head={<Bar start={<Text type="lead">Orders</Text>} />}
    >
      <Show
        when={nested()}
        fallback={
          <Pane.Split>
            {list()}
            <Show when={detail()}>
              <Pane label="Details" detail>
                <Text>Order details</Text>
              </Pane>
            </Show>
          </Pane.Split>
        }
      >
        <Pane label="Order workspace">
          <Pane.Split>
            {list()}
            <Pane label="Notes" width={{ fixed: 200 }}>
              <Text>Notes</Text>
            </Pane>
          </Pane.Split>
        </Pane>
      </Show>
    </Workspace>
  );
}
