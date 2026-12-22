import { Chart } from "@k2b/ui";
import { createMemo, createSignal, For, type JSX, onCleanup, onMount, Show } from "solid-js";
import { Icon } from "./icons";

export type CatalogTopic = { slug: string; title: string; href: string; keys: string };

/** What the featured Chart answers to in the search, as in the mockup: any part of these words shows it. */
const chartWords = "chart charts line sparkline visualization trend graph requests area time series api traffic";

const people = ["JL", "AM", "KT", "+4"];

/** One day of API requests per minute, read every two hours. */
const today = [248, 202, 240, 186, 435, 562, 495, 738, 632, 684, 560, 720, 864];

/** The last reading of the featured day and its change against the reading before. */
const latest = today[today.length - 1]!;
const before = today[today.length - 2]!;
const change = Math.round(((latest - before) / before) * 100);

/** A small drawing of what each topic builds; it carries no meaning of its own and is hidden from assistive technology. */
const thumbnails: Record<string, () => JSX.Element> = {
  "forms-and-input": () => (
    <div class="ui-thumb__paper ui-thumb__form">
      <b>Project name</b>
      <span>
        Northwind
        <i />
      </span>
      <div>
        Send updates <em />
      </div>
    </div>
  ),
  "lists-and-tables": () => (
    <div class="ui-thumb__paper ui-thumb__rows">
      <For each={["Atlas", "Marina", "Orbit"]}>
        {(name, index) => (
          <div>
            <i>{name[0]}</i>
            {name}
            <em>{["Live", "Draft", "Live"][index()]}</em>
          </div>
        )}
      </For>
    </div>
  ),
  "actions-and-menus": () => (
    <div class="ui-thumb__actions">
      <b>
        <Icon name="plus" /> New project
      </b>
      <i>
        <Icon name="expand" />
      </i>
    </div>
  ),
  identity: () => (
    <div class="ui-thumb__people">
      <For each={people}>{(initials) => <i>{initials}</i>}</For>
    </div>
  ),
  "filter-sort-group": () => (
    <div class="ui-thumb__filters">
      <Icon name="filter" />
      <b>
        Open <Icon name="close" />
      </b>
      <b>
        Team <Icon name="expand" />
      </b>
    </div>
  ),
  "states-and-notices": () => (
    <div class="ui-thumb__paper ui-thumb__notice">
      <i>
        <Icon name="check" />
      </i>
      <div>
        <b>Import complete</b>
        <br />
        24 records added
      </div>
      <Icon name="close" />
    </div>
  ),
  frame: () => (
    <div class="ui-thumb__paper ui-thumb__frame">
      <div />
      <div />
    </div>
  ),
  "dialogs-and-overlays": () => (
    <div class="ui-thumb__paper ui-thumb__prompt">
      <b>Archive project?</b>
      <div>
        Cancel <strong>Archive</strong>
      </div>
    </div>
  ),
  "record-and-detail": () => (
    <div class="ui-thumb__paper ui-thumb__record">
      <i>
        <Icon name="folder" />
      </i>
      <b>Design library</b>
      <div>12 files · 3 editors</div>
    </div>
  ),
  content: () => (
    <div class="ui-thumb__paper ui-thumb__snippet">
      <em>import</em> {"{ Chart }"}
      <br />
      {"  "}
      <em>from</em> <b>"@k2b/ui"</b>;
    </div>
  ),
};

/**
 * The body of the UI showcase: a search over the topics, the featured Chart, a tile per topic and the way to the whole
 * screens. The search stays in the address (`?q=`), so a reload or a shared link shows the same result.
 */
export default function ShowcaseCatalog(props: {
  topics: readonly CatalogTopic[];
  pages: readonly { label: string; href: string; topic: string }[];
  chartHref: string;
  pwaHref: string;
  screensHref: string;
  initialQuery: string;
}) {
  const [query, setQuery] = createSignal(props.initialQuery);
  let field: HTMLInputElement | undefined;
  const needle = () => query().trim().toLowerCase();
  const results = createMemo(() => (needle() ? props.pages.filter((page) => page.label.toLowerCase().includes(needle())) : []));
  const showChart = () => chartWords.includes(needle()) || results().some((page) => page.topic === "Charts");
  const shown = (topic: CatalogTopic) => topic.keys.toLowerCase().includes(needle());
  const anyTopic = () => props.topics.some(shown);
  const showScreens = () => needle() === "";
  const showPwa = () => "ipad pwa touch stylus tablet".includes(needle()) || results().some((page) => page.topic === "PWA");

  onMount(() => {
    const restore = () => setQuery(new URLSearchParams(location.search).get("q") ?? "");
    window.addEventListener("popstate", restore);
    onCleanup(() => window.removeEventListener("popstate", restore));
  });

  const search = (value: string) => {
    setQuery(value);
    const params = new URLSearchParams(location.search);
    if (value.trim()) params.set("q", value);
    else params.delete("q");
    const next = params.toString();
    history.replaceState(history.state, "", `${location.pathname}${next ? `?${next}` : ""}${location.hash}`);
  };

  return (
    <>
      <form class="ui-show__search" role="search" method="get" onSubmit={(event) => event.preventDefault()}>
        <Icon name="search" />
        <input
          ref={field}
          type="search"
          name="q"
          value={query()}
          placeholder="Find a component or topic…"
          aria-label="Find a component or topic"
          onInput={(event) => search(event.currentTarget.value)}
        />
      </form>
      <form
        class="ui-show__none"
        method="get"
        aria-live="polite"
        onSubmit={(event) => {
          event.preventDefault();
          search("");
          field?.focus();
        }}
      >
        <Show when={!showChart() && !showPwa() && !anyTopic() && !results().length}>
          No matches. <button type="submit">Clear search</button>
        </Show>
      </form>
      <Show when={results().length > 0}>
        <nav class="ui-search-results" aria-label="Matching components">
          <For each={results()}>
            {(result) => (
              <a href={result.href}>
                {result.label}
                <small>{result.topic}</small>
              </a>
            )}
          </For>
        </nav>
      </Show>
      <section hidden={!showChart()}>
        <h2 id="featured">Charts</h2>
        <a class="ui-show__hero" href={props.chartHref}>
          <div>
            <h3>Find a chart</h3>
            <span class="ui-show__sub">Explore trends, comparisons, distributions and more.</span>
            <span class="ui-show__try">
              Browse chart types <span aria-hidden="true">→</span>
            </span>
          </div>
          <div class="ui-show__mini" aria-hidden="true">
            <div class="ui-show__metric">Requests / min</div>
            <b>{latest}</b> <span>{`${change >= 0 ? "↗" : "↘"} ${Math.abs(change)}%`}</span>
            <div class="k2b-ui ui-show__plot" inert>
              <Chart kind="sparkline" data={today} area showLast style={{ height: "82px" }} />
            </div>
          </div>
        </a>
      </section>
      <section hidden={!anyTopic()}>
        <h2 id="topics">Browse by topic</h2>
        <div class="ui-show__tiles">
          <For each={props.topics}>
            {(topic) => (
              <a class="ui-show__tile" href={topic.href} hidden={!shown(topic)}>
                <div class="ui-thumb" aria-hidden="true">
                  {thumbnails[topic.slug]?.()}
                </div>
                <div class="ui-show__caption">
                  {topic.title}
                  <Icon name="arrow" />
                </div>
              </a>
            )}
          </For>
        </div>
      </section>
      <section hidden={!showPwa()}>
        <h2 id="pwa">PWA</h2>
        <p>
          Try the <a href={props.pwaHref}>iPad showcase</a> with a finger or stylus. Browse the{" "}
          <a href={`${props.pwaHref}/components`}>component index</a> or open a <a href={`${props.pwaHref}/examples`}>complete workflow</a>.
        </p>
      </section>
      <section hidden={!showScreens()}>
        <h2 id="screens">Examples</h2>
        <p>
          See how the pieces fit together in <a href={`${props.screensHref}/list-detail`}>a list with detail</a>,{" "}
          <a href={`${props.screensHref}/settings-page`}>a settings page</a> or <a href={`${props.screensHref}/files`}>a folder of files</a>
          .
        </p>
        <a href={props.screensHref}>
          Browse all examples <span aria-hidden="true">→</span>
        </a>
      </section>
    </>
  );
}
