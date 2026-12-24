import type { JSX } from "solid-js";
import { type HomeRoute, homeExamples, homeRoutes } from "./content";
import HomeInteractions from "./HomeInteractions.client";
import HomeShortcuts from "./HomeShortcuts.client";
import type { HomeState } from "./home-state";

/*
 * The landing page, ported from the approved mockup v7. Every interactive part is a group of buttons
 * (`data-home-switch`) and one or more stacks of panels (`data-home-panels`) with the same name. The server
 * renders the chosen panel of each stack visible and the others hidden and inert; HomeInteractions only moves
 * that choice in the browser, so nothing is rendered twice and nothing moves when the script arrives.
 */

const Icon = (props: { name: string }) => <i aria-hidden="true" class={`ti ti-${props.name}`} />;

/** The feat/code mark: the wordmark's slash as a small commit graph. */
const FeatCodeMark = () => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
    <path d="M10 14.5l4.8 -6" stroke-width="2.5" />
    <circle cx="8" cy="17" r="3.4" />
    <circle cx="16" cy="7" r="2.2" stroke="#16a34a" stroke-width="4.4" />
  </svg>
);

const href = (path: string) => (path.startsWith("http") || path.startsWith("#") ? path : `/en/${path}`);

const route = (n: number): HomeRoute => {
  const entry = homeRoutes[n];
  if (!entry) throw new Error(`The landing page links to guide ${n}, which is not in homeRoutes.`);
  return entry;
};

const More = (props: { path: string; title: string }) => (
  <a class="more" href={href(props.path)}>
    {props.title}
    <Icon name="arrow-right" />
  </a>
);

/** A link to a guide by its index in homeRoutes, with the guide's title unless another is given. */
const Guide = (props: { n: number; title?: string }) => <More path={route(props.n)[1]} title={props.title ?? route(props.n)[0]} />;

/** One stack: every panel in the same grid cell, only the chosen one visible, focusable and read. */
function Panels<T>(props: { items: readonly T[]; active: number; children: (item: T, index: number) => JSX.Element }) {
  return (
    <>
      {props.items.map((item, k) => (
        <div aria-hidden={k === props.active ? "false" : "true"} inert={k !== props.active}>
          {props.children(item, k)}
        </div>
      ))}
    </>
  );
}

/** The props of one button in a switch group. */
const choice = (group: string, index: number, active: number) => ({
  type: "button" as const,
  "data-home-switch": group,
  "data-index": String(index),
  "aria-pressed": index === active ? ("true" as const) : ("false" as const),
});

const WindowHead = (props: { icon: string; name: string; page: string }) => (
  <div class="windowHead">
    <Icon name={props.icon} />
    <b>{props.name}</b>
    <Icon name="chevron-right" />
    {props.page}
    <span class="avatar">AJ</span>
  </div>
);

const DataRows = (props: { rows: readonly (readonly [string, string])[] }) => (
  <>
    {props.rows.map(([key, value]) => (
      <div class="datum">
        <span>{key}</span>
        <code>{value}</code>
      </div>
    ))}
  </>
);

/* --- intro ---------------------------------------------------------------- */

const deckIcons = ["code", "note", "folders", "layout-kanban", "cloud", "sparkles", "address-book", "activity-heartbeat", "calendar-event"];
const deckColors = ["#0f766e", "#cc9207", "#2563eb", "#008f4c", "", "#7c3aed", "#2563eb", "#e34c68", "#0e7490"];
const layers = [
  ["Apps", "Connect your app to Spaces and Gustav.", "#apps", "apps"],
  ["Platform", "Follow a request through the gateway.", "#platform", "layers-intersect"],
  ["Infrastructure", "See what runs on your servers.", "#infrastructure", "server"],
] as const;

const Wires = () => (
  <>
    {[0, 1, 2, 3].map((j) => (
      <g transform={`rotate(${j * 90} 150 150)`}>
        {[0, 1, 2, 3, 4, 5, 6, 7].map((k) => (
          <>
            <path d={`M${114 + k * 10} 110v-${12 + Math.abs(k - 3) * 6}l${k > 3 ? 1 : -1} -1 L${28 + k * 34} 42v-20`} />
            <circle cx={28 + k * 34} cy="22" r="3" fill="white" />
          </>
        ))}
      </g>
    ))}
  </>
);

const Intro = (props: { layer: number }) => (
  <section class="wrap intro">
    <div class="copy">
      <a class="news" href="#code">
        <FeatCodeMark />
        <b>feat/code</b> <span>Automate service requests</span>
        <Icon name="chevron-right" />
      </a>
      <h1>
        Build your apps
        <br />
        on your own
        <br />
        <em>infrastructure.</em>
      </h1>
      <p class="lead">
        Cloud is an open-source platform for TypeScript apps. Deploy each as a separate service with shared sign‑in, permissions, UI
        components and AI.
      </p>
      <div class="actions">
        <a class="btn primary" href={href("docs/build/getting-started")}>
          Build your first app <Icon name="arrow-right" />
        </a>
        <a class="btn" href="#apps">
          Explore apps
        </a>
      </div>
    </div>
    <div class="fig">
      <div class="drawing" aria-hidden="true">
        <div class="iso" data-home-mirror="layer" data-n={String(props.layer)}>
          <div class="rack plate">
            <div class="vents" />
          </div>
          <div class="board plate">
            <svg viewBox="0 0 300 300" stroke="#bae0ff" fill="none" stroke-width="1.5">
              <Wires />
            </svg>
          </div>
          <div class="deck">
            {deckIcons.map((icon, n) => (
              <div class="tile" style={deckColors[n] ? { color: deckColors[n] } : undefined}>
                {n === 4 ? <img src="/assets/logo.svg" alt="" /> : <Icon name={icon} />}
              </div>
            ))}
          </div>
        </div>
      </div>
      <div class="legend" role="group" aria-label="Layers">
        {layers.map(([title, , , icon], j) => (
          <button {...choice("layer", j, props.layer)}>
            <Icon name={icon} />
            {title}
          </button>
        ))}
      </div>
      <div id="caption" class="stack" aria-live="polite" data-home-panels="layer">
        <Panels items={layers} active={props.layer}>
          {([, label, target]) => (
            <a href={target}>
              {label}
              <Icon name="arrow-right" />
            </a>
          )}
        </Panels>
      </div>
    </div>
  </section>
);

/* --- inside the platform -------------------------------------------------- */

const Laptop = () => (
  <svg viewBox="0 0 240 154" class="laptop" aria-hidden="true">
    <defs>
      <linearGradient id="home-laptop-frame" x2="0" y2="1">
        <stop stop-color="#f8fbff" />
        <stop offset="1" stop-color="#b5c5d9" />
      </linearGradient>
      <linearGradient id="home-laptop-display" x2=".85" y2="1">
        <stop stop-color="#d5ecff" />
        <stop offset=".54" stop-color="#78b3ff" />
        <stop offset="1" stop-color="#285de0" />
      </linearGradient>
      <clipPath id="home-laptop-glass">
        <rect x="28" y="15" width="184" height="111" rx="4" />
      </clipPath>
    </defs>
    <ellipse cx="120" cy="142" rx="106" ry="5" fill="#46639b" opacity=".12" />
    <rect x="21" y="7" width="198" height="128" rx="10" stroke="#6883a4" stroke-width="1.25" fill="url(#home-laptop-frame)" />
    <rect x="23.5" y="9.5" width="193" height="124" rx="8" fill="#243751" />
    <g clip-path="url(#home-laptop-glass)">
      <rect x="28" y="15" width="184" height="111" fill="url(#home-laptop-display)" />
      <path d="M20 110Q102 149 161 60T248 26V150H20Z" fill="#1453c6" opacity=".18" />
      <path d="M20 84Q48 21 135 81T233 89V150H20Z" fill="#d0edff" opacity=".19" />
      <circle cx="120" cy="70" r="21" fill="white" fill-opacity=".16" stroke="white" stroke-width="3" />
      <path d="m110 70 7 7 13-14" stroke="white" stroke-width="3.5" fill="none" stroke-linecap="round" stroke-linejoin="round" />
    </g>
    <circle cx="120" cy="12.2" r="1" fill="#849dbe" />
    <path d="M5 132H235V135Q233 141 218 141H22Q7 141 5 135Z" fill="url(#home-laptop-frame)" stroke="#819bb9" />
    <path d="M100 132H140Q139 136 135 136H105Q101 136 100 132" fill="#8fa9c6" />
  </svg>
);

const routerCode = `<span>new</span> Hono&lt;RelayContext&gt;()
  .use(<em>"*"</em>, middleware.logger())
  .use(<em>"*"</em>, middleware.runtime())
  .use(<em>"*"</em>, middleware.settings())
  .route(<em>"/api/relay"</em>, api)
  .route(<em>"/app/relay"</em>, pages)`;

const accessModes = ["View", "Edit"] as const;

const steps = [
  {
    title: "Browser",
    icon: "browser",
    heading: "Open a service request",
    body: "Acme’s IT team built Relay to manage support tickets. Alex signs in to Cloud and opens IT-1042, a request for a laptop for Maya’s first day. The team can release Relay independently.",
    guide: 1,
    label: "Build your first app",
    screen: (state: HomeState) => (
      <>
        <WindowHead icon="headset" name="Acme Relay" page="IT service desk" />
        <div class="product">
          <div>
            <small>IT-1042</small>
            <h3>New laptop</h3>
            <span class="status">{state.handedOver ? "Completed" : "In progress"}</span>
          </div>
          <Laptop />
        </div>
        <div classList={{ progress: true, complete: state.handedOver }}>
          <div>
            <b>Maya Chen</b>
            <span id="taskCount">{state.handedOver ? "4 of 4 steps" : "3 of 4 steps"}</span>
          </div>
          <div class="meter" />
        </div>
      </>
    ),
  },
  {
    title: "Gateway",
    icon: "route",
    heading: "Register your routes",
    body: "Relay registers its route prefixes at startup. The gateway matches the ticket URL to /app/relay and forwards the request to a Relay instance on the private network.",
    guide: 25,
    label: "How routing works",
    screen: () => (
      <>
        <div class="windowHead">
          <Icon name="route" />
          <b>Route registry</b>
          <span class="good">Matched</span>
        </div>
        <div class="reg">
          <code>GET /app/relay/tickets/1042</code>
          <DataRows
            rows={[
              ["Page prefix", "/app/relay"],
              ["API prefix", "/api/relay"],
              ["Application", "relay"],
              ["Service", "app-relay"],
            ]}
          />
        </div>
      </>
    ),
  },
  {
    title: "Middleware",
    icon: "adjustments",
    heading: "Set up the request",
    body: "Choose middleware for your Hono router. The runtime supplies the app registry and reports route templates for telemetry. Settings middleware loads the values your app declares.",
    guide: 17,
    label: "Request middleware",
    screen: () => (
      <>
        <WindowHead icon="file-code" name="Relay" page="router.ts" />
        <pre innerHTML={routerCode} />
      </>
    ),
  },
  {
    title: "Identity",
    icon: "fingerprint",
    heading: "Choose who can edit",
    body: "Cloud identifies Alex. Relay checks ticket permissions for each operation. Switch between View and Edit to see how Alex’s access to IT-1042 changes.",
    guide: 21,
    label: "Resource permissions",
    screen: (state: HomeState) => (
      <>
        <WindowHead icon="lock" name="IT-1042" page="Access" />
        <div class="reg">
          <div class="who">
            <span class="avatar">AJ</span> Alex Jordan
          </div>
          <div class="datum">
            <span>Ticket access</span>
            <div class="switch" role="group" aria-label="Ticket access">
              {accessModes.map((mode, n) => (
                <button {...choice("access", n, state.access)}>{mode}</button>
              ))}
            </div>
          </div>
          <div id="grant" class="stack" aria-live="polite" data-home-panels="access">
            <Panels items={accessModes} active={state.access}>
              {(mode) => (
                <DataRows
                  rows={[
                    ["Ticket details", "Read"],
                    ["Setup checklist", mode === "Edit" ? "Read and update" : "Read"],
                    ["Attachments", mode === "Edit" ? "Read and upload" : "Read"],
                  ]}
                />
              )}
            </Panels>
          </div>
        </div>
      </>
    ),
  },
  {
    title: "Cloud UI",
    icon: "layout",
    heading: "Render the ticket",
    body: "Relay renders the ticket on the server with Cloud navigation and @k2b/ui components. SolidJS islands handle interactions. Check the last step to finish Maya’s request.",
    guide: 22,
    label: "SolidJS islands",
    screen: (state: HomeState) => (
      <>
        <WindowHead icon="device-laptop" name="IT-1042" page="Laptop setup" />
        <div class="reg checklist">
          {["Assign laptop LT-247 to Maya", "Install standard apps", "Verify sign-in"].map((task) => (
            <div>
              <Icon name="circle-check" />
              {task}
            </div>
          ))}
          <button id="finish" type="button" data-home-finish aria-pressed={state.handedOver ? "true" : "false"}>
            <Icon name={state.handedOver ? "circle-check" : "circle"} />
            Hand over the laptop
          </button>
          <div class="meter" />
        </div>
      </>
    ),
  },
];

const Platform = (props: { state: HomeState }) => (
  <section class="band" id="platform">
    <div class="wrap">
      <div class="heading">
        <h2>Inside the platform</h2>
        <Guide n={0} title="Platform overview" />
      </div>
      <p class="subtitle">Follow a ticket through Acme Relay, a fictional IT service desk built on Cloud.</p>
      <div class="track" role="group" aria-label="Request path">
        {steps.map((step, j) => (
          <button id={`step-${j}`} {...choice("step", j, props.state.step)}>
            <span>
              <Icon name={step.icon} />
            </span>
            {step.title}
          </button>
        ))}
      </div>
      <div class="split inspect">
        <div class="story stack" aria-live="polite" id="explain" data-home-panels="step">
          <Panels items={steps} active={props.state.step}>
            {(step) => (
              <>
                <h3>{step.heading}</h3>
                <p>{step.body}</p>
                <Guide n={step.guide} title={step.label} />
              </>
            )}
          </Panels>
        </div>
        <div class="window stack" id="screen" data-home-panels="step">
          <Panels items={steps} active={props.state.step}>
            {(step) => step.screen(props.state)}
          </Panels>
        </div>
      </div>
    </div>
  </section>
);

/* --- built-in apps -------------------------------------------------------- */

const answers = [
  "Hand over laptop LT-247 and set up her dock on Monday. I can link the IT checklist to the handover task.",
  "Maya has laptop LT-247. Set up her dock on Monday. I can link the IT checklist to the setup task.",
];

const integrations = [
  {
    icon: "layout-kanban",
    name: "Spaces",
    body: "Plan onboarding tasks on a board or calendar. Relay reads the tasks linked to Maya’s ticket.",
    guide: 28,
    preview: (state: HomeState) => (
      <>
        <WindowHead icon="layout-kanban" name="Spaces" page="IT onboarding" />
        <div class="reg">
          <small>Maya Chen · First week</small>
          {[
            ["Hand over laptop LT-247", "Mon"],
            ["Set up the docking station", "Mon"],
            ["Review app access with Maya", "Tue"],
          ].map(([task, day], n) => (
            <div class="task">
              <Icon name={n === 0 && state.handedOver ? "circle-check" : "circle"} /> {task}
              <small>{day}</small>
            </div>
          ))}
        </div>
      </>
    ),
  },
  {
    icon: "note",
    name: "Notebooks",
    body: "Collaborative Markdown notebooks let your team edit the same setup guide in real time.",
    guide: 5,
    preview: () => (
      <>
        <WindowHead icon="note" name="Notebooks" page="IT handbook" />
        <div class="reg note">
          <small>Onboarding / Devices</small>
          <h3>Laptop handover</h3>
          <p>Match the asset label to the ticket. Ask the new starter to sign in, then record the handover in Relay.</p>
          <div>
            <Icon name="link" /> Acme Relay · IT-1042
          </div>
        </div>
      </>
    ),
  },
  {
    icon: "sparkles",
    name: "Gustav",
    body: "Ask Cloud’s AI assistant to check the plan against the handbook. Review changes before Gustav applies them.",
    guide: 29,
    preview: (state: HomeState) => (
      <>
        <WindowHead icon="sparkles" name="Gustav" page="IT-1042" />
        <div class="reg chat">
          <div>What’s left for Maya’s first day?</div>
          <div class="stack" id="chatAnswer" data-home-panels="answer">
            <Panels items={answers} active={state.handedOver ? 1 : 0}>
              {(answer) => <p>{answer}</p>}
            </Panels>
          </div>
          <small>
            <Icon name="shield-check" /> Awaiting your approval
          </small>
        </div>
      </>
    ),
  },
];

/** More built-in apps: a guide index and the sentence the strip shows for it. */
const extraApps: readonly (readonly [number, string])[] = [
  [40, "Explore device metrics with read-only SQL."],
  [3, "Build a database of devices, owners and service requests."],
  [4, "Assign conversations in a shared inbox and draft replies together."],
  [41, route(41)[3]],
  [6, "Browse shared folders and download project files."],
  ...[42, 43, 44, 45].map((n) => [n, route(n)[3]] as const),
];

const Apps = (props: { state: HomeState }) => (
  <section class="wrap section" id="apps">
    <div class="heading">
      <h2>Work with built-in apps</h2>
      <More path="apps" title="Explore all apps" />
    </div>
    <p class="subtitle">Start with the apps your team uses every day. Connect your own app through typed Queries and Actions.</p>
    <div class="split connections">
      <div class="chooser" role="group" aria-label="Built-in apps">
        {integrations.map((app, n) => (
          <button {...choice("app", n, props.state.app)}>
            <Icon name={app.icon} />
            <span>
              <b>{app.name}</b>
              {app.body}
            </span>
            <Icon name="chevron-right" />
          </button>
        ))}
      </div>
      <div>
        <div class="stack window" id="appPreview" aria-live="polite" data-home-panels="app">
          <Panels items={integrations} active={props.state.app}>
            {(app) => app.preview(props.state)}
          </Panels>
        </div>
        <div class="pair">
          <div id="appLink" class="stack" data-home-panels="app">
            <Panels items={integrations} active={props.state.app}>
              {(app) => <Guide n={app.guide} title={`Explore ${app.name}`} />}
            </Panels>
          </div>
        </div>
      </div>
    </div>
    <div class="extra">
      <div class="extraIntro">
        <h3>Explore more built-in apps</h3>
        <div id="hint" class="stack" aria-live="polite" data-home-panels="extra">
          <Panels items={extraApps} active={props.state.extra}>
            {([n, sentence]) => (
              <a href={href(route(n)[1])}>
                <span>
                  <strong>{route(n)[0]}</strong> {sentence}
                </span>
                <Icon name="arrow-right" />
              </a>
            )}
          </Panels>
        </div>
      </div>
      <div class="extraControls" role="group" aria-label="More Cloud apps">
        {extraApps.map(([n], k) => (
          <button id={`extra-${k}`} aria-controls="hint" data-home-preview {...choice("extra", k, props.state.extra)}>
            <Icon name={route(n)[2]} />
            {route(n)[0]}
          </button>
        ))}
      </div>
    </div>
  </section>
);

/* --- feat/code ------------------------------------------------------------ */

const Automation = (props: { example: number }) => (
  <section class="band" id="code">
    <div class="wrap split">
      <div class="story">
        <div class="eyebrow">
          <FeatCodeMark />
          feat/code
        </div>
        <div class="stack" id="exampleText" aria-live="polite" data-home-panels="example">
          <Panels items={homeExamples} active={props.example}>
            {(example) => (
              <>
                <h2>{example.title}</h2>
                <p>{example.body}</p>
              </>
            )}
          </Panels>
        </div>
        <p>Cloud builds a typed SDK from your installed apps. Your editor suggests the available actions as you type.</p>
        <Guide n={36} title="How Code approvals work" />
      </div>
      <div class="window editor">
        <div class="editorHead">
          <div class="switch" role="group" aria-label="Automation example">
            {homeExamples.map((example, n) => (
              <button id={`example-${n}`} {...choice("example", n, props.example)}>
                {example.label}
              </button>
            ))}
          </div>
          <small>TypeScript</small>
        </div>
        <div class="stack" id="snippet" data-home-panels="example">
          <Panels items={homeExamples} active={props.example}>
            {(example) => (
              <>
                <pre innerHTML={example.code} />
                <div>
                  <a href={href(example.path)}>
                    {example.linkLabel}
                    <Icon name="arrow-up-right" />
                  </a>
                </div>
              </>
            )}
          </Panels>
        </div>
      </div>
    </div>
  </section>
);

/* --- operations ----------------------------------------------------------- */

const timings = ["auth", "settings", "runtime", "ssr_data", "ssr_finalize", "ssr_render"];
const records = [
  {
    name: "Ticket",
    title: "GET /app/relay/tickets/:id",
    values: [7, 4, 3, 68, 6, 18],
    summary: "Relay loads the ticket and its checklist in 68 ms. Rendering the ticket takes another 18 ms.",
  },
  {
    name: "Queue",
    title: "GET /app/relay/tickets",
    values: [8, 3, 4, 32, 5, 46],
    summary: "Relay loads the support queue in 32 ms. Rendering the rows and shared navigation takes 46 ms.",
  },
];

const operationNotes = [
  [
    "activity",
    "Request telemetry",
    "Explore route traffic in Gateway Ops. The Server-Timing header shows how each page spends time on the server.",
    19,
  ],
  [
    "list-details",
    "Structured logs",
    "Give each log entry a source and request ID. Filter by both to bring together the entries for a single ticket update.",
    38,
  ],
  [
    "clock-play",
    "Background jobs",
    "Queue a handover receipt with NATS JetStream. Key it by ticket ID and revision so each handover gets one receipt.",
    18,
  ],
  [
    "broadcast",
    "Live updates",
    "Publish changes after the transaction commits. The open queue can show the new ticket status as soon as Alex records the handover.",
    10,
  ],
] as const;

const utilities = [
  ["mail-forward", "Outgoing mail", "Send a handover receipt through a managed sender and track delivery.", "platform/outgoing-mail"],
  ["bell", "Notifications", "Let Maya know when her laptop is ready. Respect her delivery preferences.", "platform/notifications"],
  ["database", "Object storage", "Store a signed handover form in your installation’s S3 bucket.", "platform/object-store"],
  ["search", "Global search", "Find a ticket alongside tasks and mail, with access checked by each app.", "platform/search"],
  ["file-check", "Audit events", "Record who changed device access and when.", "platform/audit-events"],
  ["adjustments", "Settings", "Declare the settings your app needs and read them in a request.", "platform/settings"],
] as const;

const Operations = (props: { measure: number }) => (
  <section id="operations" class="section wrap">
    <div class="heading">
      <h2>See your app at work</h2>
      <Guide n={16} title="Gateway Ops" />
    </div>
    <p class="subtitle">Follow a page request, find its logs and track the work that continues in the background.</p>
    <div class="diagnose split">
      <div class="notes">
        {operationNotes.map(([icon, title, body, n]) => (
          <div>
            <Icon name={icon} />
            <div>
              <a href={href(route(n)[1])}>
                {title}
                <Icon name="arrow-up-right" />
              </a>
              <p>{body}</p>
            </div>
          </div>
        ))}
      </div>
      <div class="chart window">
        <div class="chartHead">
          <div class="switch" role="group" aria-label="Sample request">
            {records.map((record, j) => (
              <button id={`record-${j}`} {...choice("measure", j, props.measure)}>
                {record.name}
              </button>
            ))}
          </div>
          <small>Sample data</small>
        </div>
        <div id="timing" class="stack" aria-live="polite" data-home-panels="measure">
          <Panels items={records} active={props.measure}>
            {(record) => (
              <>
                <code>Server-Timing</code>
                <h3>{record.title}</h3>
                <div class="bars">
                  {timings.map((key, j) => {
                    const value = record.values[j] ?? 0;
                    return (
                      <div class="bar">
                        <code>{key}</code>
                        <div>
                          <span class={value === Math.max(...record.values) ? "high" : ""} style={{ width: `${(value * 100) / 80}%` }} />
                        </div>
                        <code>{value} ms</code>
                      </div>
                    );
                  })}
                </div>
                <p>{record.summary}</p>
              </>
            )}
          </Panels>
        </div>
      </div>
    </div>
    <div class="toolbox">
      <div class="heading">
        <h3>Shared services for every app</h3>
        <Guide n={13} title="Platform APIs" />
      </div>
      <div class="utilities">
        {utilities.map(([icon, name, copy, path]) => (
          <a class="utility" href={href(`docs/${path}`)}>
            <Icon name={icon} />
            <span>
              <b>{name}</b>
              <small>{copy}</small>
            </span>
          </a>
        ))}
      </div>
      <div class="identity">
        <div>
          <h3>One sign-in across your tools</h3>
          <p>Connect external apps to Cloud with OAuth 2.0 and OpenID Connect. Choose the scopes and callbacks for each client.</p>
          <More path="apps/oauth" title="Register a client" />
        </div>
        <div class="soon">
          <span>Coming soon</span>
          <b>Bring your own identity provider</b>
          <p>Connect your organization’s sign-in system through a provider API in Core.</p>
        </div>
      </div>
    </div>
  </section>
);

/* --- administration ------------------------------------------------------- */

const consoleModes = [
  {
    name: "cld",
    icon: "terminal-2",
    kind: "Example commands",
    title: "Inspect a running installation",
    body: "Use an administrator profile to inspect app registrations, collect diagnostics and manage settings. Your app can add its own commands through a CLI module.",
    guide: 32,
    label: "CLI administration",
    lines: [
      ["Registered applications", "cld --profile demo admin apps list"],
      ["Health, jobs and telemetry", "cld --profile demo admin diagnose --json"],
      ["Available operations", "cld --profile demo capabilities catalog"],
    ],
  },
  {
    name: "MCP server",
    icon: "plug-connected",
    kind: "Cloud tools",
    title: "Connect an MCP client",
    body: "Sign in with OAuth to use the live tools on your installation. Clients can discover event schemas, read resources and call app Actions with the caller’s permissions.",
    guide: 31,
    label: "Cloud MCP server",
    lines: [
      ["Streamable HTTP endpoint", "/api/mcp/v1"],
      ["Discover declared events", "cloud__events__list"],
      ["Read a resource by reference", "cloud__resource__read"],
    ],
  },
  {
    name: "AI controls",
    icon: "shield-check",
    kind: "Example policy",
    title: "Choose how AI runs",
    body: "Assign models to classes and set where each provider may process data. Apps check resource permissions. When an Action needs approval, Gustav presents the exact change for review.",
    guide: 34,
    label: "Tools and approvals",
    lines: [
      ["Model class for request summaries", "fast"],
      ["Example provider data boundary", "private"],
      ["Link a guide to a task", "Review before execution"],
    ],
  },
] as const;

const resources = [
  [35, "Choose where Cloud processes AI requests."],
  [39, "Get structured results from a model."],
  [37, "Subscribe to changes in other apps."],
] as const;

const Admin = (props: { mode: number }) => (
  <section class="band" id="admin">
    <div class="wrap">
      <div class="heading">
        <h2>Administer Cloud with cld</h2>
        <Guide n={33} title="Add CLI commands" />
      </div>
      <p class="subtitle">Check service health, connect clients to the Cloud MCP server and set AI policies.</p>
      <div class="split admin">
        <div>
          <div class="switch" aria-label="Administration" role="group">
            {consoleModes.map((mode, j) => (
              <button {...choice("admin", j, props.mode)}>{mode.name}</button>
            ))}
          </div>
          <div class="stack story" id="adminText" aria-live="polite" data-home-panels="admin">
            <Panels items={consoleModes} active={props.mode}>
              {(mode) => (
                <>
                  <h3>{mode.title}</h3>
                  <p>{mode.body}</p>
                  <Guide n={mode.guide} title={mode.label} />
                </>
              )}
            </Panels>
          </div>
        </div>
        <div class="stack window" id="consoleView" data-home-panels="admin">
          <Panels items={consoleModes} active={props.mode}>
            {(mode, n) => (
              <>
                <div class="windowHead">
                  <Icon name={mode.icon} />
                  <b>{mode.name}</b>
                  <small>{mode.kind}</small>
                </div>
                <div class="commands">
                  {mode.lines.map(([label, command]) => (
                    <div>
                      <small>{label}</small>
                      <code>
                        {n === 0 ? <span>$ </span> : null}
                        {command}
                      </code>
                    </div>
                  ))}
                </div>
              </>
            )}
          </Panels>
        </div>
      </div>
      <div class="resources">
        {resources.map(([n, body]) => (
          <a href={href(route(n)[1])}>
            <span>
              <Icon name={route(n)[2]} />
              <b>{route(n)[0]}</b>
              <Icon name="arrow-right" />
            </span>
            <small>{body}</small>
          </a>
        ))}
      </div>
    </div>
  </section>
);

/* --- infrastructure ------------------------------------------------------- */

const services = [
  [
    "world",
    "HTTPS gateway",
    "Expose only the gateway. Forward the original Origin header and WebSocket upgrades through your reverse proxy. Keep app ports on the private network.",
    20,
  ],
  [
    "fingerprint",
    "Core",
    "Start Core first and wait for its schema setup and identity checks. Test a normal sign-in before removing the temporary administrator token.",
    2,
  ],
  [
    "headset",
    "Acme Relay",
    "Deploy your app as an independent Bun service on the private network. Check its readiness endpoint, then open a ticket through the public gateway.",
    15,
  ],
  [
    "activity",
    "Gateway Ops",
    "Use an administrator account to check route ownership, inspect request telemetry and find background jobs. Match a ticket request to the Relay prefix.",
    16,
  ],
  [
    "database",
    "Postgres",
    "Keep ticket data in tables that Relay owns. Back up the database and the independent encryption secrets needed to restore it.",
    20,
  ],
  [
    "share",
    "NATS JetStream",
    "Reserve persistent storage for the registry, live events and durable work. Use one Sync namespace for the installation and size storage for replicated streams.",
    20,
  ],
  [
    "bolt",
    "Valkey",
    "Provide a Redis-compatible service for rate limits, caches and short-lived authentication flows. Browser sessions use signed tokens.",
    20,
  ],
] as const;

const Infrastructure = (props: { service: number }) => {
  const node = (k: number) => {
    const [icon, name] = services[k] ?? services[0];
    return (
      <button id={`service-${k}`} {...choice("service", k, props.service)}>
        <Icon name={icon} />
        {name}
      </button>
    );
  };
  return (
    <section class="section wrap" id="infrastructure">
      <div class="heading">
        <h2>What runs on your servers</h2>
        <Guide n={2} title="Deployment requirements" />
      </div>
      <p class="subtitle">Select a service in this example deployment to see how it supports Acme Relay.</p>
      <div class="split deploy">
        <div class="topology" role="group" aria-label="Deployment services">
          <div>{node(0)}</div>
          <div class="fork" />
          <div>
            {node(1)}
            {node(2)}
            {node(3)}
          </div>
          <div class="bus">
            <span>Private network</span>
          </div>
          <div>
            {node(4)}
            {node(5)}
            {node(6)}
          </div>
        </div>
        <div class="story stack" id="serviceInfo" aria-live="polite" data-home-panels="service">
          <Panels items={services} active={props.service}>
            {([, title, body, n]) => (
              <>
                <h3>{title}</h3>
                <p>{body}</p>
                <Guide n={n} />
              </>
            )}
          </Panels>
        </div>
      </div>
    </section>
  );
};

/* --- next steps ----------------------------------------------------------- */

const chapters = [
  ["terminal-2", "Build an app", "Register your own service and make your first request through the gateway.", 1],
  ["layout", "Build a page", "Add navigation and a server-rendered page with interactive SolidJS components.", 27],
  ["checklist", "Verify a deployment", "Check route registration, access and background work on your installation.", 15],
] as const;

const Onward = () => (
  <section class="band next">
    <div class="wrap">
      <div class="heading">
        <h2>Start building</h2>
        <More path="docs" title="All documentation" />
      </div>
      <div class="chapters">
        {chapters.map(([icon, title, body, n]) => (
          <a href={href(route(n)[1])}>
            <span>
              <Icon name={icon} />
              <Icon name="arrow-right" />
            </span>
            <h3>{title}</h3>
            <p>{body}</p>
          </a>
        ))}
      </div>
    </div>
  </section>
);

export default function HomePage(props: { state: HomeState }) {
  return (
    <div class="k2-ui cloud-home">
      <Intro layer={props.state.layer} />
      <Platform state={props.state} />
      <Apps state={props.state} />
      <Automation example={props.state.example} />
      <Operations measure={props.state.measure} />
      <Admin mode={props.state.admin} />
      <Infrastructure service={props.state.service} />
      <Onward />
      <HomeInteractions />
      <HomeShortcuts />
    </div>
  );
}
