import { solidPage } from "@k2b/fibel/solid";
import { For, Show } from "solid-js";
import { renderToString } from "solid-js/web";
import { fibelHtml } from "../ssr";
import { type Api, type ApiOperation, keyFor, operationLink, readCatalog } from "./catalog";
import { HeadingLink, Operation } from "./Operation";
import RouteSelection from "./RouteSelection.client";

const catalog = readCatalog();
const all = catalog.flatMap((api) => api.operations);
const methods = new Set(all.map(({ method }) => method));
const nameFor = (op: ApiOperation) => op.summary || op.operationId || op.path;
const count = (n: number) => `${n.toLocaleString("en")} operation${n === 1 ? "" : "s"}`;

function Directory() {
  return (
    <div class="api-directory">
      <For each={catalog}>
        {(api) => (
          <a href={api.href}>
            <span class="api-name">
              {api.name} <span aria-hidden="true">→</span>
            </span>
            <span>{api.description}</span>
            <small>
              <code>{api.url}</code> · {count(api.operations.length)}
            </small>
          </a>
        )}
      </For>
    </div>
  );
}

// The same markup serves a selection made in the list and a direct link opened without JavaScript.
export function operationFragment(id: string, key: string) {
  const api = catalog.find((item) => item.id === id);
  const op = api?.operations.find((item) => keyFor(item) === key);
  return api && op ? renderToString(() => <Operation api={api} op={op} />) : undefined;
}

function Reference(props: { api?: Api; request: Request }) {
  const params = new URL(props.request.url).searchParams;
  const key = params.get("op");
  const q = params.get("q")?.trim() ?? "";
  const selection = params.get("method")?.toUpperCase() ?? "";
  // Only an uppercase prefix narrows the method. “Delete contacts” is the name of a POST route.
  const words = q.split(/\s+/);
  const method = methods.has(selection) ? selection : methods.has(words[0]) ? words.shift() : undefined;
  const terms = words.map((term) => term.toLowerCase()).filter(Boolean);
  const filtered = Boolean(q || method);
  const owner = props.api ?? catalog.find((item) => item.id === params.get("app"));
  // A shared cross-app link may have had its search filters stripped.
  const api = props.api ?? (key && !filtered ? owner : undefined);
  const base = api?.href ?? "/en/apps/api";
  const filters = new URLSearchParams(q ? { q } : {});
  if (methods.has(selection)) filters.set("method", selection);
  const close = filters.size ? `${base}?${filters}` : base;
  const link = (op: ApiOperation) => {
    const query = new URLSearchParams(filters);
    if (!api) query.set("app", op.app.id);
    query.set("op", keyFor(op));
    return `${base}?${query}`;
  };
  const list = (api?.operations ?? all).filter((op) => {
    if (method && op.method !== method) return false;
    if (!terms.length) return true;
    const label = [op.app.name, op.method, op.effectivePath, op.operationId, op.summary, ...op.tags].join(" ").toLowerCase();
    return terms.every((term) => label.includes(term));
  });
  const selected = key && list.find((op) => op.app.id === owner?.id && keyFor(op) === key);
  const panel = (
    <div class="api-pane" hidden={!selected}>
      <article class="api-detail" id="api-detail" aria-label="Operation details" tabindex="0">
        <a class="api-close" href={close}>
          <span class="sr-only">Close details</span>
          <i class="ti ti-x" aria-hidden="true" />
        </a>
        <div class="api-content">{selected && owner && <Operation api={owner} op={selected} />}</div>
      </article>
    </div>
  );
  const title = api ? `${api.name} API` : "API reference";
  const groups = Map.groupBy(list, (op) => (api ? op.tags[0] || "Endpoints" : op.app.name));
  return (
    <div class="api-ref">
      <div class="api-browser">
        <div class="api-list" data-app={api?.id}>
          <span class="sr-only api-status" role="status" />
          <div class="api-top">
            <h1 class="heading-anchor" id="api">
              {title}
              <HeadingLink id="api" label={title} />
            </h1>
            {api ? (
              <a class="api-all" href="/en/apps/api">
                All APIs
              </a>
            ) : (
              <span>{`${catalog.length} APIs · ${count(all.length)}`}</span>
            )}
            {api && (
              <a href={api.download} download={`${api.id}.json`}>
                <i class="ti ti-download" aria-hidden="true" /> OpenAPI JSON
              </a>
            )}
          </div>
          <p>
            {api ? (
              api.description
            ) : (
              <>
                Find a route, inspect its inputs and responses, or download a contract. For the APIs on your installation, open{" "}
                <a href="/en/apps/api-docs">API Docs</a>.
              </>
            )}
          </p>
          <form method="get" role="search" class="api-search">
            <button type="submit" aria-label="Search">
              <i class="ti ti-search" aria-hidden="true" />
            </button>
            <input type="search" name="q" value={q} aria-label="Search operations" placeholder="Filter operations…" />
            <select name="method" aria-label="HTTP method">
              <option value="">All methods</option>
              <For each={Array.from(methods).sort()}>
                {(value) => (
                  <option value={value} selected={value === selection}>
                    {value}
                  </option>
                )}
              </For>
            </select>
          </form>
          {key && !selected && (
            <p role="status">
              Operation not found. <a href={close}>Back to results</a>
            </p>
          )}
          <Show when={api || filtered} fallback={<Directory />}>
            {filtered && (
              <div class="api-filtered">
                <span>{count(list.length)}</span>
                <a href={base}>Clear search</a>
              </div>
            )}
            {!list.length && <p>No matching operations. Try a shorter path or a different method.</p>}
            <For each={Array.from(groups)}>
              {([label, operations]) => (
                <div class="api-section">
                  <div class="heading-anchor">
                    <HeadingLink id={`group-${label.replaceAll(" ", "-")}`} label={label} />
                  </div>
                  <details open class="api-group">
                    <summary>
                      <h2 id={`group-${label.replaceAll(" ", "-")}`}>
                        {label.replaceAll(":", " / ")}{" "}
                        <span>
                          {operations.length}
                          <span class="sr-only">{operations.length === 1 ? " operation" : " operations"}</span>
                        </span>
                      </h2>
                    </summary>
                    <For each={operations}>
                      {(op) => (
                        <>
                          <a
                            class="api-row"
                            href={link(op)}
                            data-app={op.app.id}
                            aria-expanded={op === selected ? "true" : "false"}
                            aria-controls="api-detail"
                          >
                            <span data-method={op.method}>{op.method}</span>
                            <code>{op.effectivePath}</code>
                            <span>
                              {nameFor(op)}
                              {op.operation.deprecated === true && " · Deprecated"}
                            </span>
                          </a>
                          {op === selected && panel}
                        </>
                      )}
                    </For>
                  </details>
                </div>
              )}
            </For>
          </Show>
          {!selected && panel}
        </div>
      </div>
      <RouteSelection />
    </div>
  );
}

export const apiPages = [
  solidPage({
    html: fibelHtml,
    collection: "apps",
    path: "/api",
    layout: "full",
    section: "Start",
    order: 20,
    title: "API reference",
    navTitle: "All APIs",
    description: "HTTP operations and OpenAPI contracts for the built-in Cloud applications.",
    content: ["# API reference", "", ...catalog.map((api) => `- [${api.name}](${api.href}) — ${api.description}`)].join("\n"),
    component: ({ request }) => <Reference request={request} />,
  }),
  ...catalog.map((api, index) =>
    solidPage({
      html: fibelHtml,
      collection: "apps",
      path: `/${api.id}/api`,
      layout: "full",
      section: "HTTP APIs",
      order: index + 1000,
      title: `${api.name} API`,
      navTitle: `${api.name} API`,
      description: api.description,
      content: [
        `# ${api.name} API`,
        "",
        api.description,
        "",
        `[OpenAPI JSON](${api.download})`,
        "",
        ...api.operations.map((op) => `- [\`${op.method} ${op.effectivePath}\`](${operationLink(op)}) — ${nameFor(op)}`),
      ].join("\n"),
      component: ({ request }) => <Reference api={api} request={request} />,
    }),
  ),
];
