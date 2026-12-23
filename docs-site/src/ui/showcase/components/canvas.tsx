import { Canvas, Empty, Failed, Illustration, Loading } from "@k2b/ui/v2";
import { createSignal, For } from "solid-js";
import { showcase } from "../showcase";

/** Where each room lies on a grid of three columns and two rows. */
const rooms = [
  { name: "Workshop", area: "1 / 1 / 3 / 3" },
  { name: "Office", area: "1 / 3" },
  { name: "Storage", area: "2 / 3" },
];
const stops = [
  { name: "Depot", x: 50, y: 140 },
  { name: "Farm shop", x: 160, y: 50 },
  { name: "Museum", x: 270, y: 120 },
  { name: "Lake house", x: 370, y: 40 },
];

export default showcase(Canvas, {
  lead: "A place for a drawing of your own, such as a plan, a map or a chart.",
  start: { content: "plan", height: 220 },
  options: [
    { name: "content", values: { plan: "Floor plan", route: "Route", loading: "Loading", empty: "Empty", failed: "Failed" } },
    { name: "height", min: 160, max: 280, step: 20 },
  ],
  variants: {
    "Floor plan": {},
    Route: { content: "route" },
    Loading: { content: "loading" },
    Empty: { content: "empty" },
    Failed: { content: "failed" },
  },
  place: "field",
  height: 300,
  example: (p, retry) => {
    const [room, setRoom] = createSignal("Office");
    return (
      <Canvas label={p.content === "route" ? "Route with four stops" : "Plan of the ground floor"} height={p.height}>
        {p.content === "plan" && (
          <div style={{ display: "grid", gap: "6px", height: "100%", "grid-template": "1fr 1fr / 1fr 1fr 1fr" }}>
            <For each={rooms}>
              {(each) => (
                <button
                  type="button"
                  aria-pressed={room() === each.name}
                  onClick={() => setRoom(each.name)}
                  style={{
                    "grid-area": each.area,
                    border: 0,
                    "border-radius": "6px",
                    font: "inherit",
                    color: room() === each.name ? "var(--k2-app-text)" : "var(--k2-muted)",
                    background: room() === each.name ? "var(--k2-app-tint)" : "var(--k2-n100)",
                  }}
                >
                  {each.name}
                </button>
              )}
            </For>
          </div>
        )}
        {p.content === "route" && (
          <svg viewBox="0 0 420 190" width="100%" height="100%" aria-hidden="true">
            <polyline
              points={stops.map((stop) => `${stop.x},${stop.y}`).join(" ")}
              fill="none"
              stroke-width="3"
              style={{ stroke: "var(--k2-app-text)" }}
            />
            <For each={stops}>
              {(stop) => (
                <g style={{ fill: "var(--k2-surface)", stroke: "var(--k2-app-text)" }}>
                  <circle cx={stop.x} cy={stop.y} r="6" stroke-width="3" />
                  <text
                    x={stop.x}
                    y={stop.y + (stop.y < 100 ? -16 : 26)}
                    text-anchor="middle"
                    font-size="12"
                    stroke="none"
                    style={{ fill: "var(--k2-text)" }}
                  >
                    {stop.name}
                  </text>
                </g>
              )}
            </For>
          </svg>
        )}
        {p.content === "loading" && <Loading rows={5} />}
        {p.content === "empty" && <Empty illustration={<Illustration name="welcome" />} text="This building has no plan yet." />}
        {p.content === "failed" && <Failed text="The plan could not be loaded." onRetry={retry} />}
      </Canvas>
    );
  },
});
