import { mutation } from "@k2b/stdlib/solid";
import { Button, Dialog, Field, type LookupLoad, Notice, Select, useLocale } from "@k2b/ui/v2";
import { createSignal, Show } from "solid-js";
import { mailConversationUiMessages } from "../mail-conversation-ui-messages";
import { mailMailboxViewMessages } from "../mail-mailbox-view-messages";

/**
 * Links a task or an event of Spaces to the conversation: a search over the items the person may write, one of which is
 * chosen. A link the server refuses stands in the dialog with the choice kept; only a link that worked closes it.
 */
export function MailLinkItemDialogV2(props: {
  search: (query: string, signal: AbortSignal) => Promise<Awaited<ReturnType<LookupLoad>>["items"]>;
  link: (itemId: string, signal: AbortSignal) => Promise<void>;
  onLinked: () => void;
  onClose: () => void;
}) {
  const locale = useLocale();
  const t = mailMailboxViewMessages.resolve([locale()]).t;
  const cancel = mailConversationUiMessages.resolve([locale()]).t.cancel;
  const [chosen, setChosen] = createSignal("");
  const linking = mutation.create<void, string>({
    mutation: (itemId, { abortSignal }) => props.link(itemId, abortSignal),
    onSuccess: () => {
      props.onClose();
      props.onLinked();
    },
  });
  return (
    <Dialog
      title={t.linkSpaceItem}
      open
      onOpenChange={(open) => !open && !linking.loading() && props.onClose()}
      foot={
        <>
          <Button disabled={linking.loading()} onClick={() => props.onClose()}>
            {cancel}
          </Button>
          <Button
            variant="primary"
            mutation={linking}
            failed={false}
            disabled={!chosen()}
            action={() => {
              if (chosen()) return linking.mutate(chosen());
            }}
          >
            {t.linkSpaceItem}
          </Button>
        </>
      }
    >
      <Show when={linking.error()}>{(error) => <Notice tone="bad">{error().message}</Notice>}</Show>
      <Field label={t.taskOrEvent}>
        <Select
          placeholder={t.searchTasksAndEvents}
          value={chosen()}
          onChange={setChosen}
          load={async (query, { signal }) => ({ items: await props.search(query, signal) })}
          disabled={linking.loading()}
        />
      </Field>
    </Dialog>
  );
}
