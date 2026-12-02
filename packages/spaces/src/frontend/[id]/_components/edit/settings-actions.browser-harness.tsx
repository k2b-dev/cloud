import { LocaleProvider } from "@k2b/ui";
import { Button, Canvas, Pane, Workspace } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { ResourceShortIdSchema, type SpaceColumn, type SpaceWormhole } from "@/contracts";

const spaceId = ResourceShortIdSchema.parse("Space1");
const { StatusesSection } = await import("./StatusesSection");
const { WormholesSection } = await import("./WormholesSection");
const initialColumn: SpaceColumn = { id: "Col001", spaceId, name: "Ready", color: null, rank: "1024", isDone: false };
const initialWormhole: SpaceWormhole = {
  id: "Wormh1",
  sourceSpaceId: spaceId,
  color: "#6366f1",
  rank: "1024",
  createdAt: "2026-10-15T07:00:00.000Z",
  updatedAt: "2026-10-15T07:00:00.000Z",
  target: { spaceId: "Space2", spaceName: "Support", spaceColor: "#22c55e", columnId: "Col002", columnName: "Open", columnIsDone: false },
};
const root = document.getElementById("root")!;
render(() => {
  const [columns, setColumns] = createSignal([initialColumn]);
  const [wormholes, setWormholes] = createSignal([initialWormhole]);
  return (
    <LocaleProvider locale="en">
      <Workspace>
        <Pane label="Settings">
          <Canvas label="Settings">
            <Button
              onClick={() => {
                setColumns(columns().map((entry) => ({ ...entry })));
                setWormholes(wormholes().map((entry) => ({ ...entry })));
              }}
            >
              Replace rows
            </Button>
            <StatusesSection spaceId={spaceId} columns={columns()} virtualColumns={[]} onDirtyChange={() => undefined} />
            <WormholesSection spaceId={spaceId} initialWormholes={wormholes()} initialDestinations={[]} onDirtyChange={() => undefined} />
          </Canvas>
        </Pane>
      </Workspace>
    </LocaleProvider>
  );
}, root);
document.body.dataset.ready = "true";
