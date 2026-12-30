import { Button, Dialog, Field, Input, Notice } from "@k2b/ui/v2";
import { createSignal, createUniqueId, onCleanup, onMount } from "solid-js";
import { useFilesMessages } from "./messages";
import type { Answer, Problem } from "./requests";

/** Files that were not uploaded, or a sentence about something else. */
export type Undone = { files: readonly string[] } | { deed: string };

export type NameTask = {
  title: string;
  /** Where the name is used, such as "in Projects". */
  meta?: string;
  /** The name in the field at first. An empty field means this one too, so clearing it is no dead end. */
  name: string;
  /** The button that does it. */
  action: string;
  /** The folder of the entry, for the words when the name is taken there. */
  place: string;
  /** Its ID: who loses the right for this folder loses the dialog. */
  folder: string;
  /** What did not happen then. Null while the request is on its way. */
  undone: () => Undone | null;
  /** Stores it. A refusal keeps the dialog open with what was typed. */
  run: (name: string) => Promise<Answer<unknown>>;
};

/** Asks for the name of one entry. The server decides whether it is free, at the moment it stores it. */
export const NameDialog = (props: { task: NameTask; onClose: () => void }) => {
  const t = useFilesMessages();
  const form = createUniqueId();
  const [name, setName] = createSignal(props.task.name);
  const [problem, setProblem] = createSignal<{ field: string } | { other: string } | null>(null);
  const [busy, setBusy] = createSignal(false);
  let field: HTMLInputElement | undefined;
  let alive = true;
  onCleanup(() => {
    alive = false;
  });
  // The part a person changes is chosen, so typing replaces it and keeps the extension.
  onMount(() => {
    const dot = props.task.name.lastIndexOf(".");
    requestAnimationFrame(() => field?.setSelectionRange(0, dot > 0 ? dot : props.task.name.length));
  });
  const explain = ({ status, code, message }: Problem) => {
    if (code === "NAME_TAKEN") return { field: t().nameTaken({ name: props.task.place }) };
    if (code?.startsWith("NAME_") && message) return { field: message };
    return { other: status === 0 || !message ? t().noConnection : message };
  };
  const submit = async () => {
    if (busy()) return;
    const wanted = name().trim() || props.task.name;
    if (wanted.includes("/")) {
      setProblem({ field: t().nameSlash });
      return field?.focus();
    }
    setBusy(true);
    setProblem(null);
    const result = await props.task.run(wanted);
    if (!alive) return;
    setBusy(false);
    if (result.ok) return props.onClose();
    setProblem(explain(result.problem));
    field?.focus();
  };
  const at = <K extends "field" | "other">(key: K) => {
    const found = problem();
    return found && key in found ? (found as Record<K, string>)[key] : undefined;
  };
  return (
    <Dialog
      open
      title={props.task.title}
      meta={props.task.meta}
      busy={busy()}
      firstFocus={() => field}
      onOpenChange={(open) => !open && props.onClose()}
      foot={
        <>
          <Button onClick={props.onClose} disabled={busy()}>
            {t().cancel}
          </Button>
          <Button variant="primary" type="submit" form={form} busy={busy()}>
            {props.task.action}
          </Button>
        </>
      }
    >
      <form
        id={form}
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <Field label={t().name} name="name" error={at("field")}>
          <Input
            value={name()}
            autocomplete="off"
            spellcheck={false}
            ref={(element) => {
              if (element instanceof HTMLInputElement) field = element;
            }}
            onInput={(value) => {
              setName(value);
              setProblem(null);
            }}
          />
        </Field>
        {at("other") ? <Notice tone="bad">{at("other")}</Notice> : null}
      </form>
    </Dialog>
  );
};
