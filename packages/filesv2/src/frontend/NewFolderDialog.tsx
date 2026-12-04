import { Button, type DialogRender, prompts, SegmentedControl, TextInput } from "@k2b/ui";
import { For, Show } from "solid-js";
import { BATCH_LIMIT, type FolderBatchResult } from "../contracts";
import { useBrowserMessages } from "./browser-messages";
import type { PlannedFolder } from "./folder-plan";
import { createFolderPlanner } from "./folder-planner";
import { useFilesMessages } from "./messages";

type NewFolderOptions = {
  title: string;
  baseId: string;
  /** Base-relative folder the new folders go into; "" at the base root. */
  parent: string;
  /** Display name of the base, the first crumb of the location line. */
  location: string;
  /** A submit that created only part of the plan; the listing behind the dialog shows what exists now. */
  onPartial: () => void;
};

/**
 * Asks for one name or a small tree: `A/B` nests, a comma in the last part creates siblings. Resolves with the
 * outcome once everything exists; a partial outcome stays in the dialog until the name is fixed or the dialog closes.
 * While folders are being created the dialog cannot be dismissed, so their outcome is always reported.
 */
export const openNewFolderDialog = (options: NewFolderOptions) =>
  prompts.dialog<FolderBatchResult>(
    (close, context) => <NewFolderDialog {...options} close={close} setDismissHandler={context.setDismissHandler} />,
    { title: options.title, icon: "ti ti-folder-plus" },
  );

function NewFolderDialog(
  props: NewFolderOptions & {
    close: (result?: FolderBatchResult) => void;
    setDismissHandler: Parameters<DialogRender<FolderBatchResult>>[1]["setDismissHandler"];
  },
) {
  const b = useBrowserMessages();
  const t = useFilesMessages();
  const planner = createFolderPlanner({
    baseId: props.baseId,
    parent: props.parent,
    onDone: (result) => props.close(result),
    onPartial: () => props.onPartial(),
    messages: b,
    unavailable: () => t().unavailable,
  });
  const { input, setInput, commas, setCommas, plan, rows, toCreate, canSubmit, saving, submit, summary, note } = planner;
  props.setDismissHandler(() => {
    if (!saving()) props.close();
  });
  const icon = (folder: PlannedFolder) => `ti ti-${planner.icon(folder)}`;
  const typed = () => input().split("/");
  const location = () => [props.location, ...(props.parent ? props.parent.split("/") : []), ...(input() ? typed() : [])].join(" / ");

  return (
    <form
      class="filesv2-new-folder"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      {/* One line that never wraps: the middle of a long path gives way first, then the two ends. */}
      <p class="filesv2-new-folder__crumb" title={location()}>
        <i class="ti ti-folder" aria-hidden="true" />
        <span class="filesv2-new-folder__base">{props.location}</span>
        <Show when={props.parent}>
          <span class="filesv2-new-folder__separator">/</span>
          <span class="filesv2-new-folder__parent">
            <bdi>{props.parent.split("/").join(" / ")}</bdi>
          </span>
        </Show>
        <Show when={input()}>
          <span class="filesv2-new-folder__separator">/</span>
          <span class="filesv2-new-folder__typed">
            <bdi>
              <For each={typed()}>
                {(segment, index) => (
                  <>
                    <Show when={index()}>
                      <span class="filesv2-new-folder__separator"> / </span>
                    </Show>
                    {segment}
                  </>
                )}
              </For>
            </bdi>
          </span>
        </Show>
      </p>
      <TextInput
        label={b().newFolderName}
        value={input}
        onValueChange={setInput}
        maxLength={4096}
        readOnly={saving()}
        autocomplete="off"
        spellcheck={false}
        autofocus
      />
      <section class="filesv2-new-folder__preview" aria-label={b().folderPreview}>
        <p class="filesv2-new-folder__summary" role="status" data-tone={summary().tone}>
          {summary().text}
        </p>
        <ul class="filesv2-new-folder__tree">
          <For each={rows()}>
            {(folder) => (
              <li class="filesv2-new-folder__row" style={{ "--filesv2-new-folder-depth": Math.min(folder.depth, 6) }}>
                <i class={icon(folder)} data-tone={note(folder)?.tone ?? "new"} aria-hidden="true" />
                <span class="filesv2-new-folder__name" data-empty={folder.name ? undefined : "true"} title={folder.name}>
                  {folder.name || b().folderEmptyName}
                </span>
                <Show when={note(folder)}>
                  {(current) => (
                    <span class="filesv2-new-folder__note" data-tone={current().tone} title={current().text}>
                      {current().text}
                    </span>
                  )}
                </Show>
              </li>
            )}
          </For>
        </ul>
        {/* One reserved line below the tree: how the syntax works, or what a typed comma means. */}
        <div class="filesv2-new-folder__mode">
          <Show when={plan().comma} fallback={<span>{b().newFolderHint}</span>}>
            <span aria-hidden="true">{b().folderComma}</span>
            <SegmentedControl
              size="sm"
              ariaLabel={b().folderComma}
              stretch
              value={commas}
              onValueChange={setCommas}
              disabled={saving()}
              options={[
                { value: "split", label: b().folderCommaSplit },
                { value: "literal", label: b().folderCommaLiteral },
              ]}
            />
          </Show>
        </div>
      </section>
      <div class="filesv2-new-folder__actions">
        <Button type="button" variant="secondary" disabled={saving()} onClick={() => props.close()}>
          {b().cancel}
        </Button>
        <Button type="submit" loading={saving()} disabled={!canSubmit()}>
          {/* The longest label reserves the width, so the count never moves the buttons. */}
          <span class="filesv2-new-folder__label" data-reserve={b().createFolders(BATCH_LIMIT)}>
            <span>{b().createFolders(toCreate())}</span>
          </span>
        </Button>
      </div>
    </form>
  );
}
