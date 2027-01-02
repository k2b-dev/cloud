import { navigate as navigateUrl } from "@k2b/ssr/nav";
import { isComposingKey } from "@k2b/stdlib/browser";
import {
  type Action,
  Bar,
  Button,
  Dialog,
  Empty,
  Icon,
  Illustration,
  Inline,
  Input,
  List,
  Pane,
  pageAccent,
  Row,
  Section,
  Text,
  Tools,
  Workspace,
} from "@k2b/ui/v2";
import { createMemo, createSignal, For, type JSX, onCleanup, Show } from "solid-js";
import directory from "../../../assets/pwa/catalog.json" with { type: "json" };
import { sceneName } from "../pwa/scene";

export const { catalog, chapters, flows } = directory;
export const workflow = location.pathname.endsWith("flows.html");
const [scene, setScene] = createSignal(read());
function read() {
  const target = sceneName(location.hash.slice(1));
  return target || (workflow ? "returns" : "list");
}

export { scene };
export function navigate(target: string) {
  if (scene() === target) return;
  navigateUrl("#" + target, { state: { from: scene() }, scroll: "manual", viewTransition: false });
  setScene(target);
}
export function back(target: string) {
  if (history.state?.from === target) history.back();
  else replaceScene(target);
}
let endVisit: (() => void) | undefined;
/** While a visitor has the device, history navigation can only end the visit. */
export function guardVisit(end: () => void) {
  endVisit = end;
  onPreviewHidden(end);
  onCleanup(() => {
    if (endVisit === end) endVisit = undefined;
  });
}

/** Switching to Code hides the iframe without a browser visibilitychange. */
export function onPreviewHidden(stop: () => void) {
  const stage = window.frameElement?.parentElement;
  if (!stage) return;
  const observer = new MutationObserver(() => {
    if (stage.hidden) stop();
  });
  observer.observe(stage, { attributes: true, attributeFilter: ["hidden"] });
  onCleanup(() => observer.disconnect());
  if (stage.hidden) stop();
}
export function replaceScene(target: string) {
  navigateUrl("#" + target, { replace: true, state: null, scroll: "manual", viewTransition: false });
  setScene(target);
}
export function syncScene() {
  if (endVisit) {
    endVisit();
    replaceScene(scene());
  } else setScene(read());
}
const [open, menu] = createSignal(false);
export const openMenu = () => menu(true);
export function closeMenu() {
  menu(false);
}
const [theme, setTheme] = createSignal<"light" | "dark">("light");
export function applyTheme(dark: boolean) {
  const value = dark ? "dark" : "light";
  document.body.dataset.theme = value;
  document.documentElement.classList.toggle("dark", dark);
  setTheme(value);
}
export const matchText = (value: string) =>
  value
    .normalize("NFD")
    .replace(/\p{Mark}/gu, "")
    .trim()
    .toLowerCase();
function Navigation() {
  const [query, search] = createSignal("");
  // The host owns the example collection and its source files. A standalone preview
  // can switch documents directly, but a frame must take the Code tab with it.
  const switchHref = window.frameElement?.getAttribute("data-pwa-switch");
  const choices = createMemo(() =>
    workflow ? flows.map(([slug, title, icon, reason]) => ({ slug, title, icon, reason, group: "examples", keywords: "" })) : catalog,
  );
  const results = () => choices().filter((item) => matchText([item.title, item.keywords].join(" ")).includes(matchText(query())));
  const pick = (target: string) => {
    menu(false);
    search("");
    navigate(target);
  };
  const groups = workflow ? [["examples", "Examples"]] : chapters;
  return (
    <Dialog
      open={open()}
      onOpenChange={(value) => {
        menu(value);
        if (!value) search("");
      }}
      title="Menu"
      foot={
        <Tools>
          <Show when={!window.frameElement}>
            <Button icon={theme() === "dark" ? "sun" : "moon"} onClick={() => applyTheme(theme() !== "dark")}>
              {theme() === "dark" ? "Light" : "Dark"}
            </Button>
          </Show>
          <Button
            href={switchHref ?? (workflow ? "showcase.html#list" : "flows.html#returns")}
            onNavigate={switchHref ? ({ href }) => window.parent.location.assign(href) : undefined}
            icon={workflow ? "components" : "device-tablet"}
          >
            {workflow ? "Components" : "Examples"}
          </Button>
        </Tools>
      }
    >
      <Input
        id="query"
        type="search"
        value={query()}
        label={workflow ? "Search examples" : "Search components"}
        placeholder="Search"
        icon="search"
        onInput={search}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !isComposingKey(event) && results().length) {
            event.preventDefault();
            const exact = results().find((item) => matchText(item.title) === matchText(query()));
            pick((exact ?? results()[0]).slug);
          }
        }}
      />
      <Show
        when={results().length}
        fallback={
          <Empty
            illustration={<Illustration name="search" />}
            text="No matches."
            action={{ label: "Clear search", onClick: () => search("") }}
          />
        }
      >
        <For each={groups}>
          {([id, title]) => {
            const entries = createMemo(() => results().filter((item) => item.group === id));
            return (
              <Show when={entries().length}>
                <Section title={title}>
                  <List>
                    <For each={entries()}>
                      {(entry) => (
                        <Row icon={entry.icon} lines={[entry.title]} current={scene() === entry.slug} onOpen={() => pick(entry.slug)} />
                      )}
                    </For>
                  </List>
                </Section>
              </Show>
            );
          }}
        </For>
      </Show>
      <Show when={!workflow && !query()}>
        <List>
          <Row lines={["Implementation notes"]} icon="code" onOpen={() => pick("implementation")} />
        </List>
      </Show>
    </Dialog>
  );
}

/** Only the sample app knows where Back goes or when handing the device to a guest is safe. */
export function Screen(props: {
  title: string;
  icon?: string;
  back?: () => void;
  primary?: Action;
  tools?: JSX.Element;
  status?: JSX.Element;
  above?: JSX.Element;
  controls?: JSX.Element;
  guest?: boolean;
  accent?: string;
  children: JSX.Element;
}) {
  return (
    <Workspace
      touch={{
        menu: props.guest ? undefined : { label: "Open menu", onClick: openMenu },
        back: props.back ? { label: "Back", onClick: props.back } : undefined,
      }}
      accent={pageAccent(props.accent ?? "#10746e")}
      primary={props.primary}
    >
      <Pane
        label={props.title}
        scrollKey="page"
        head={
          <Bar
            start={
              <Inline>
                <Show when={props.icon}>{(icon) => <Icon name={icon()} tone="app" />}</Show>
                <h1 id="pageTitle" tabIndex={-1}>
                  <Text type="lead">{props.title}</Text>
                </h1>
              </Inline>
            }
            end={props.tools}
          />
        }
        status={props.status}
        above={props.above}
        controls={props.controls}
      >
        {props.children}
        {/* The selection count stays live under a modal. Keep the menu in the same
            pane so the scroll region still contains the active dialog controls. */}
        <Show when={!props.guest}>
          <Navigation />
        </Show>
      </Pane>
    </Workspace>
  );
}

/** Retain only the scroll position and the accessible focus target, in this instance. */
export function returnPoint() {
  let offset = 0;
  let label = "";
  const scroller = () =>
    Array.from(document.querySelectorAll<HTMLElement>("#view [data-scroll-preserve]")).find(
      (element) => element.clientHeight > 0 && element.scrollHeight > element.clientHeight,
    );
  const target = () =>
    Array.from(document.querySelectorAll<HTMLButtonElement>("#view button")).find(
      (el) => el.getAttribute("aria-label") === label && el.getClientRects().length,
    );
  let position = 0;
  return {
    remember(name: string) {
      offset = scroller()?.scrollTop ?? 0;
      label = name;
      position = target()?.getBoundingClientRect().top ?? 0;
    },
    restore() {
      if (!label) return;
      const remember = label;
      // The pane and the virtual phone view both register their scrollers on mount.
      queueMicrotask(() => {
        if (label !== remember) return;
        const scroll = scroller();
        if (scroll) scroll.scrollTop = offset;
        requestAnimationFrame(() => {
          if (label !== remember) return;
          const button = target();
          // A person can already be typing by the time the virtual rows are ready.
          if (button && (!document.activeElement || document.activeElement === document.body)) {
            const top = button.getBoundingClientRect().top;
            if (scroll) scroll.scrollTop += top - Math.min(position, scroll.clientHeight - 64);
            button.focus({ preventScroll: true });
          }
          label = "";
        });
      });
    },
  };
}
