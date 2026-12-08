import { Button, Inline, Pane, Text, Tiles, useLocale, usePhone, Workspace } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import type { TemplateSummary } from "../../../v2/templates/summaries";
import { v2Paths } from "../paths";
import { createImportFlow, type ImportAsked } from "../transfer/ImportFlow";
import { transferMessages } from "../transfer/messages";
import { trashMessages } from "../trash/messages";
import CreateBaseDialog, { type NewBaseAsked } from "./CreateBaseDialog";
import { baseColor } from "./identity";
import { basesMessages } from "./messages";

/**
 * Grids v2 for a person without a base, after the recipe `start.tsx` (state `grids`) and mockup
 * cloud-dev/grids-v2-templates-board v5, part 1: no sidebar and no switcher, one line in the middle and the ways to
 * start as cards, the empty base first and then the templates, each in its colour with its tables. A card opens the
 * dialog that makes the base, with its template chosen; `asked` opens it with the page, as the address asks
 * (`?new=base&template=…`), so a reload shows it again. The last card makes a base from an exported file, as the
 * dialog's "Aus einer Datei" does; `importing` brings back an import the address names. There is no overview of bases
 * (decided 29.11.): with a base, `/app/grids/v2` opens it.
 */
export default function FirstStart(props: { templates: readonly TemplateSummary[]; asked?: NewBaseAsked; importing?: ImportAsked }) {
  const locale = useLocale();
  const phone = usePhone();
  const t = () => basesMessages.resolve([locale()]).t;
  const words = () => transferMessages.resolve([locale()]).t;
  const imports = createImportFlow(props.importing);
  const [creating, setCreating] = createSignal(props.asked !== undefined);
  const [template, setTemplate] = createSignal(props.asked?.template);
  const start = (id?: string) => {
    setTemplate(id);
    setCreating(true);
  };
  return (
    <Workspace>
      <Pane label="Grids" center>
        <Text type="lead">{t().firstLine}</Text>
        <Text>{t().firstHint}</Text>
        <Tiles
          variant="card"
          perRow={4}
          label={t().startWays}
          items={[
            {
              // the empty base stays neutral, the templates carry their colours
              icon: "plus",
              title: t().blankBase,
              meta: t().noTablesYet,
              preview: { icon: "plus" },
              onOpen: () => start(),
            },
            ...props.templates.map((entry) => ({
              icon: entry.sign.icon,
              title: entry.title,
              meta: entry.tables.join(", "),
              color: baseColor(entry.sign.color),
              preview: { icon: entry.sign.icon },
              onOpen: () => start(entry.id),
            })),
            {
              // a file stays neutral as the empty base, last (mockup v5)
              icon: "file-import",
              title: words().fromFile,
              meta: phone() ? words().fromFileShort : words().fromFileMeta,
              preview: { icon: "file-import" },
              onOpen: () => void imports.choose(),
            },
          ]}
        />
        <Inline>
          <Button variant="text" icon="trash" href={v2Paths.trashBases()}>
            {trashMessages.resolve([locale()]).t.bases}
          </Button>
        </Inline>
      </Pane>
      <CreateBaseDialog
        open={creating()}
        onOpenChange={setCreating}
        templates={props.templates}
        template={template()}
        onFromFile={() => void imports.choose()}
      />
      {imports.view()}
    </Workspace>
  );
}
