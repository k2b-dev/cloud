import { createSignal, For, type JSX, Show } from "solid-js";
import { LocaleProvider } from "../src/intl/locale";
import { Bar, Button, Menu, Pane, Popover, Tabs, Text, Workspace } from "../src/v2";
import { type Beside, labelsOf, type Scene } from "./v2-bar-tabs.labels";

// Heads whose start holds only tabs (src/v2/bar-fold-tabs.browser.test.ts): ten views of a made-up list of orders,
// one workspace per case, without an end or with a button in it. Made on the server and hydrated in the browser.

declare global {
  interface Window {
    /** Sets the count of the second view of every head. */
    __k2Count?: (count: number) => void;
    /** Shows or hides the last views of every head. */
    __k2Views?: (all: boolean) => void;
    /** Takes the tabs out of every head's start, or gives them back. */
    __k2Tabs?: (shown: boolean) => void;
  }
}

const icon = () => <Button icon="share" label="Share" />;

/** The parts that stand beside the tabs: all but `iconAfter` before them. */
const parts: Record<Beside, () => JSX.Element> = {
  title: () => <Text type="lead">Orders of the whole workshop this year</Text>,
  button: () => <Button icon="arrow-left">Back to all orders</Button>,
  iconBefore: icon,
  iconAfter: icon,
  icons: () => (
    <>
      {icon()}
      <Button icon="download" label="Export" />
    </>
  ),
  menu: () => <Menu label="Order actions" items={[{ label: "Copy", onClick: () => {} }]} />,
  popover: () => <Popover icon="info-circle" label="About these orders" title="Orders" content={<Text>All of them.</Text>} />,
  meta: () => <Text type="meta">Updated a moment ago</Text>,
  text: () => <Text>Orders of the workshop</Text>,
};

const beside = (part: Beside | undefined, after: boolean) =>
  part !== undefined && (part === "iconAfter") === after ? parts[part]() : undefined;

export function Fixture(props: Scene) {
  const [count, setCount] = createSignal(9);
  const [all, setAll] = createSignal(true);
  const [tabs, setTabs] = createSignal(true);
  if (typeof window !== "undefined") {
    window.__k2Count = setCount;
    window.__k2Views = setAll;
    window.__k2Tabs = setTabs;
  }
  return (
    <For each={props.heads}>
      {(head, at) => (
        <div class="case" data-case={String(at())}>
          <LocaleProvider locale={head.lang}>
            <Workspace>
              <Pane
                label="Orders"
                head={
                  <Bar
                    start={
                      <>
                        {beside(head.beside, false)}
                        <Show when={tabs()} fallback={<span>Orders</span>}>
                          <Tabs
                            label="Orders by state"
                            items={labelsOf(head)
                              .slice(0, all() ? 10 : 7)
                              .map((label, index) => ({
                                label,
                                count: head.counts === false ? undefined : index === 1 ? count() : 7 * (index + 1),
                                href: `#view-${index}`,
                                current: index === head.current,
                              }))}
                          />
                        </Show>
                        {beside(head.beside, true)}
                      </>
                    }
                    end={head.end ? <Button>New order</Button> : undefined}
                  />
                }
              >
                <p>Content</p>
              </Pane>
            </Workspace>
          </LocaleProvider>
        </div>
      )}
    </For>
  );
}
