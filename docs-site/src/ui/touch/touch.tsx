import { listenPopState } from "@k2b/ssr/nav";
import { Empty, Illustration, List, Row, Section } from "@k2b/ui/v2";
import { type Component, createEffect, createMemo, ErrorBoundary, For, lazy, Match, onCleanup, Show, Suspense, Switch } from "solid-js";
import { Dynamic, render } from "solid-js/web";
import People from "./people";
import { applyTheme, catalog, chapters, closeMenu, flows, navigate, Screen, scene, syncScene, workflow } from "./screen";

const Admission = lazy(() => import("./admission"));
const Cafe = lazy(() => import("./cafe"));
const Inspection = lazy(() => import("./inspection"));
const Returns = lazy(() => import("./returns"));
const Reception = lazy(() => import("./reception"));

const samples: Record<string, Component> = {
  people: People,
  returns: Returns,
  admission: Admission,
  reception: Reception,
  records: lazy(() => import("./records")),
  row: lazy(() => import("./row")),
  quantities: lazy(() => import("./quantities")),
  "locations-demo": lazy(() => import("./locations-demo")),
  navigation: lazy(() => import("./navigation")),
  forms: lazy(() => import("./forms")),
  feedback: lazy(() => import("./feedback")),
  "visit-samples": lazy(() => import("./visit-samples")),
};

function Implementation() {
  return (
    <Screen title="Implementation notes" icon="code" back={() => navigate("list")}>
      <For each={chapters}>
        {([id, title]) => (
          <Section title={title}>
            <List>
              <For each={catalog.filter((item) => item.group === id)}>
                {(entry) => <Row lines={[entry.title, entry.api]} onOpen={() => navigate(entry.slug)} />}
              </For>
            </List>
          </Section>
        )}
      </For>
    </Screen>
  );
}

function App() {
  const parent = window.frameElement?.ownerDocument;
  const theme = () =>
    applyTheme(
      parent
        ? parent.body.dataset.theme === "dark" || parent.documentElement.classList.contains("dark")
        : matchMedia("(prefers-color-scheme: dark)").matches,
    );
  theme();
  if (parent) {
    const observer = new MutationObserver(theme);
    for (const node of [parent.body, parent.documentElement])
      observer.observe(node, { attributes: true, attributeFilter: ["class", "data-theme"] });
    onCleanup(() => observer.disconnect());
  }
  window.addEventListener("hashchange", syncScene);
  onCleanup(() => window.removeEventListener("hashchange", syncScene));
  onCleanup(listenPopState(syncScene));
  const flow = () => {
    const key = scene();
    if (key === "cafe") return "order";
    if (["contact", "signature", "pen-test", "receipt", "outage", "unconfirmed", "revision"].includes(key)) return "reception";
    return flows.some(([slug]) => slug === key) ? key : "returns";
  };
  const entry = createMemo(() => {
    const key = scene();
    if (key === "implementation") return;
    if (key.startsWith("detail-person-"))
      return catalog.find((item) => item.slug === history.state?.from && item.source === "people") ?? catalog[0];
    return catalog.find((item) => item.slug === (key.startsWith("detail-row-") ? "table" : key)) ?? catalog[0];
  });
  createEffect(() => {
    const value = workflow ? (flow() === "order" ? "cafe" : flow()) : scene();
    closeMenu();
    document.title = (workflow ? flows.find(([id]) => id === flow())?.[1] : (entry()?.title ?? "Examples")) + " · iPad";
    window.frameElement?.setAttribute("data-scene", value);
  });
  return (
    <ErrorBoundary
      fallback={
        <Empty
          illustration={<Illustration name="error" />}
          text="The example could not open."
          action={{ label: "Reload", onClick: () => location.reload() }}
        />
      }
    >
      <Suspense fallback={<p role="status">Opening…</p>}>
        <Show
          when={!workflow}
          fallback={
            <Switch>
              <Match when={flow() === "returns"}>
                <Returns />
              </Match>
              <Match when={flow() === "admission"}>
                <Admission />
              </Match>
              <Match when={flow() === "order"}>
                <Cafe />
              </Match>
              <Match when={flow() === "inspection"}>
                <Inspection />
              </Match>
              <Match when={flow() === "reception"}>
                <Show keyed when={scene()}>
                  {(_key) => <Reception />}
                </Show>
              </Match>
            </Switch>
          }
        >
          <div id="catalog">
            <For each={catalog}>
              {(item) => (
                <div id={"demo-" + item.id} class="sample" hidden={entry() !== item}>
                  <Show when={entry() === item}>
                    <Dynamic component={samples[item.source]} />
                  </Show>
                </div>
              )}
            </For>
            <Show when={!entry()}>
              <Implementation />
            </Show>
          </div>
        </Show>
      </Suspense>
    </ErrorBoundary>
  );
}
const root = document.getElementById("view");
if (!root) throw new Error("Missing example host");
root.replaceChildren();
render(App, root);
