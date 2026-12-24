import { prompts } from "../src/feedback/prompts";
import { Button, Dialog, Pane, Text, Workspace } from "../src/v2";

/** The same question asked by `Dialog.confirm` and by the older `prompts.confirm`: they look the same. */
const words = {
  title: "Delete “Meeting notes”?",
  text: "The note goes to the trash with its history. An administrator can bring it back until it is removed from there for good.",
};

export const Demo = () => (
  <Workspace>
    <Pane label="Notes">
      <Text>Meeting notes</Text>
      <Button onClick={() => void Dialog.confirm({ title: words.title, description: words.text, confirm: "Delete", danger: true })}>
        Ask in v2
      </Button>
      <Button onClick={() => void prompts.confirm(words.text, { title: words.title, confirmText: "Delete", variant: "danger" })}>
        Ask with prompts
      </Button>
    </Pane>
  </Workspace>
);
