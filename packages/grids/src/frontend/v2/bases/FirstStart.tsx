import { Button, Inline, Pane, Text, Tiles, useLocale, Workspace } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { GRIDS_ACCENT, v2Paths } from "../paths";
import { trashMessages } from "../trash/messages";
import CreateBaseDialog from "./CreateBaseDialog";
import { basesMessages } from "./messages";

/**
 * Grids v2 for a person without a base, after the recipe `start.tsx` (state `grids`): no sidebar and no switcher, one
 * line in the middle and the blank way as a card that opens the dialog that makes it. Grids v2 has no templates yet,
 * so the blank way stands alone. There is no overview of bases (decided 29.11.): with a base, `/app/grids/v2` opens it.
 */
export default function FirstStart() {
  const locale = useLocale();
  const t = () => basesMessages.resolve([locale()]).t;
  const [creating, setCreating] = createSignal(false);
  return (
    <Workspace>
      <Pane label="Grids" center>
        <Text type="lead">{t().firstLine}</Text>
        <Tiles
          variant="card"
          perRow={4}
          label={t().startWays}
          items={[
            {
              icon: "plus",
              title: t().blankBase,
              meta: t().noTablesYet,
              color: GRIDS_ACCENT,
              preview: { icon: "table" },
              onOpen: () => setCreating(true),
            },
          ]}
        />
        <Inline>
          <Button variant="text" icon="trash" href={v2Paths.trashBases()}>
            {trashMessages.resolve([locale()]).t.bases}
          </Button>
        </Inline>
      </Pane>
      <CreateBaseDialog open={creating()} onOpenChange={setCreating} />
    </Workspace>
  );
}
