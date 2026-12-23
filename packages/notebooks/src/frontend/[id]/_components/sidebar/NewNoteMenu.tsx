import { Dropdown, useLocale } from "@k2b/ui";
import { Button, Icon, Text, Tools } from "@k2b/ui/v2";
import { createMemo, createSignal, onMount } from "solid-js";
import type { PageTemplateSummary } from "@/lib/page-templates";
import { shortcutLabel } from "../../../lib/shortcut-label";
import { notebookWorkspaceMessages } from "../../messages";
import { type NewNoteMenuChoice, newNoteMenuModel } from "./page-template-menu";

/**
 * One button in two parts: the pencil writes at once, the chevron joined to it opens the searchable templates. v2's
 * SplitButton always shows its words and its menu has no search, so the two parts are joined by the sidebar's styles.
 */
export default function NewNoteMenu(props: {
  templates: readonly PageTemplateSummary[];
  choose: (choice: NewNoteMenuChoice) => void;
  pending: boolean;
}) {
  const locale = useLocale();
  const t = () => notebookWorkspaceMessages.resolve([locale()]).t;
  const model = createMemo(() => newNoteMenuModel({ templates: props.templates, t: t(), choose: props.choose }));
  // The server does not know the keyboard, so the hint names its keys once the page is alive.
  const [alive, setAlive] = createSignal(false);
  onMount(() => setAlive(true));
  return (
    <Tools>
      <Button
        variant="ghost"
        label={t().newNote}
        title={alive() ? `${t().newNote} (${shortcutLabel("Mod-Alt-n", locale())})` : t().newNote}
        icon="pencil-plus"
        busy={props.pending}
        onClick={() => props.choose({ type: "blank" })}
      />
      <Dropdown.Root
        items={model().items}
        search={model().search}
        label={t().newFromTemplate}
        icons="tile"
        phone="sheet"
        width="18.75rem"
        disabled={props.pending}
        sheetTop={() => <Text weight="strong">{t().newFromTemplate}</Text>}
      >
        <Dropdown.Trigger iconOnly size="sm" label={t().newFromTemplate} tooltip={t().newFromTemplate}>
          <Icon name="chevron-down" />
        </Dropdown.Trigger>
      </Dropdown.Root>
    </Tools>
  );
}
