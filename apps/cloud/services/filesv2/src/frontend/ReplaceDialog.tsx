import { useLocale } from "@k2b/ui";
import { Button, Choice, Dialog, openDialog, Picture, Text } from "@k2b/ui/v2";
import { createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { useReplaceMessages } from "./replace-messages";

export type ReplaceQuestion = {
  /** The names of the files that are there already. */
  names: readonly string[];
  /** How many files the question is about; the others are new. */
  total: number;
  /** Whether the storage keeps the old content of a replaced file as a version. */
  versioned: boolean;
  /** Closes the question with the upload it belongs to. */
  signal: AbortSignal;
};
export type ReplaceAnswer = "overwrite" | "skip";

/** How many names the line under the title says before it counts the rest. */
const NAMES_SHOWN = 3;

/** Asks whether existing files are replaced; null when the question was closed or its signal aborted. */
export const openReplaceDialog = (question: ReplaceQuestion) =>
  openDialog<ReplaceAnswer | null>((close) => <ReplaceDialog {...question} close={close} />);

function ReplaceDialog(props: ReplaceQuestion & { close: (answer: ReplaceAnswer | null) => void }) {
  const t = useReplaceMessages();
  const locale = useLocale();
  const [answer, setAnswer] = createSignal<ReplaceAnswer>("skip");
  const there = () => props.names.length;
  const fresh = () => props.total - there();
  const cards = () => fresh() > 0;
  const title = () => {
    if (props.total === 1) return t().oneThere(props.names[0]!);
    return cards() ? t().someThere({ there: there(), total: props.total }) : t().allThere({ there: there(), total: props.total });
  };
  const names = () => {
    if (props.total === 1) return undefined;
    const shown = props.names.slice(0, there() === NAMES_SHOWN + 1 ? NAMES_SHOWN + 1 : NAMES_SHOWN);
    const rest = there() - shown.length;
    return new Intl.ListFormat(locale(), { type: "conjunction" }).format(rest ? [...shown, t().others(rest)] : shown);
  };
  const stop = () => props.close(null);
  onMount(() => {
    if (props.signal.aborted) return stop();
    props.signal.addEventListener("abort", stop, { once: true });
    onCleanup(() => props.signal.removeEventListener("abort", stop));
  });
  const uploads = (value: ReplaceAnswer) => t().uploadCount(value === "skip" ? fresh() : props.total);
  /** At most three files, which say what kinds there are and not how many. */
  const files = (state?: "replaced") => (
    <Picture.Row>
      <For each={Array.from({ length: Math.min(there(), 2) })}>{() => <Picture.File state={state} />}</For>
      <For each={Array.from({ length: there() === 1 ? Math.min(fresh(), 2) : 1 })}>{() => <Picture.File state="new" />}</For>
    </Picture.Row>
  );
  return (
    <Dialog
      title={title()}
      meta={names()}
      wide={cards()}
      open
      onOpenChange={(open) => {
        if (!open) stop();
      }}
      foot={
        <Show
          when={cards()}
          fallback={
            <>
              <Button onClick={() => props.close("skip")}>{t().skip}</Button>
              <Button variant="primary" danger onClick={() => props.close("overwrite")}>
                {t().replace}
              </Button>
            </>
          }
        >
          <Button onClick={stop}>{t().cancel}</Button>
          <Button variant="primary" icon="upload" type="submit" form="filesv2-replace" reserve={[uploads("skip"), uploads("overwrite")]}>
            {uploads(answer())}
          </Button>
        </Show>
      }
    >
      <Show when={cards()} fallback={<Text>{t().replaceQuestion({ count: there(), versioned: props.versioned })}</Text>}>
        <form
          id="filesv2-replace"
          onSubmit={(event) => {
            event.preventDefault();
            props.close(answer());
          }}
        >
          <Choice
            name="replace-files"
            label={t().question}
            cards
            value={answer()}
            onChange={(value) => setAnswer(value === "overwrite" ? "overwrite" : "skip")}
            options={[
              { value: "skip", label: t().onlyNew(fresh()), meta: t().kept(there()), picture: files() },
              {
                value: "overwrite",
                label: t().all(props.total),
                meta: t().replaced({ count: there(), versioned: props.versioned }),
                picture: files("replaced"),
              },
            ]}
          />
        </form>
      </Show>
    </Dialog>
  );
}
