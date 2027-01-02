import { membersOf, sameMember } from "@k2b/editor/markdown/lib/property-block";
import { isTagName, normalizeTag } from "@k2b/editor/markdown/lib/tags";
import { accountOf, type MemberKind, readMember, showMember } from "@k2b/editor/values";
import { isComposingKey } from "@k2b/stdlib/browser";
import { query } from "@k2b/stdlib/solid";
import { personColor, useLocale } from "@k2b/ui";
import { Failed, Input } from "@k2b/ui/v2";
import { createEffect, createMemo, createSignal, createUniqueId, For, onCleanup, onMount, Show, untrack } from "solid-js";
import { apiClient } from "@/api/client";
import type { PropertyPerson } from "../../../../lib/note-properties";
import { notebookTagNames } from "../../../lib/editor/tag-autocomplete";
import { TagLabel } from "../../../lib/TagLabel";
import { notebookWorkspaceMessages } from "../../messages";
import { findPeople } from "./find-people";
import type { NoteHeadStore } from "./head-store";
import type { HeadProperty } from "./note-head";
import { notePropertyMessages } from "./property-messages";

/** Rows the list draws; whoever looks for another one types more letters. */
const ROWS = 50;
/** A search that leaves the browser waits for the next letter. */
const PAUSE_MS = 150;

type Row = { member: string; label: string; meta?: string; person?: PropertyPerson; title?: string };

/**
 * The people, tags or links of a property in one list: a search field, and what it finds with a tick at what the
 * property holds. Every press is in the note at once, and the list stays open for the next one. The focus stays in the
 * field; the arrow keys move the marked row and Enter takes it.
 */
export function MemberPicker(props: { head: NoteHeadStore; property: HeadProperty; kind: MemberKind }) {
  const locale = useLocale();
  const t = () => notePropertyMessages.resolve([locale()]).t;
  const properties = props.head.properties;
  const { kind } = props;
  const listId = createUniqueId();
  const held = createMemo(() => (props.property.value === null ? [] : membersOf(String(props.property.value))));
  const holds = (member: string) => held().some((other) => sameMember(readMember(kind, other) ?? other, member));
  /** What the property held when the list opened stands first, so that no row moves when one is pressed. */
  const first: Row[] = (props.property.value === null ? [] : (props.property.members ?? [])).map(({ stored, member, text }) => {
    const person = member ? properties.people()[accountOf(member) ?? ""] : undefined;
    return { member: member ?? stored, label: person?.name ?? text, meta: person?.account, person: person ?? undefined };
  });

  const [typed, setTyped] = createSignal("");
  const [asked, setAsked] = createSignal("");
  let pause: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(pause));
  const type = (text: string) => {
    setTyped(text);
    setEntered(false);
    setActive(0);
    clearTimeout(pause);
    // The tags of the notebook are all here already.
    if (kind === "tags") return;
    pause = setTimeout(() => setAsked(text.trim()), PAUSE_MS);
  };

  const people = async (search: string, signal: AbortSignal): Promise<Row[]> =>
    (await findPeople({ search }, signal)).map((person) => ({
      member: `user:${person.id}`,
      label: person.name,
      meta: person.account,
      person,
    }));
  const tags = async (): Promise<Row[]> => {
    const names = await notebookTagNames(props.head.notebookId);
    if (!names) throw new Error(t().searchFailed);
    return names.map((name) => ({ member: `#${name}`, label: name }));
  };
  const notes = async (search: string, signal: AbortSignal): Promise<Row[]> => {
    const response = await apiClient[":id"].titles.$get(
      { param: { id: props.head.notebookId }, query: search ? { q: search } : {} },
      { init: { signal } },
    );
    if (!response.ok) throw new Error(t().searchFailed);
    const { data } = await response.json();
    const untitled = notebookWorkspaceMessages.resolve([locale()]).t.untitled;
    // A note that links to itself says nothing.
    return data.flatMap(({ id, title }) =>
      id === props.head.noteId() ? [] : [{ member: `note://${id}`, label: title || untitled, title: title || untitled }],
    );
  };
  /** An answer names the words it was asked for, because the one before it stays until the next is here. */
  const found = query.create<string, { search: string; rows: Row[] }>({
    source: asked,
    load: async (search, { abortSignal }) => ({
      search,
      rows: await (kind === "person" ? people(search, abortSignal) : kind === "tags" ? tags() : notes(search, abortSignal)),
    }),
  });
  /** The answer is for what stands in the field now; the tags are all here with the first one. */
  const answers = () => found.data() !== undefined && (kind === "tags" || found.data()!.search === typed().trim());
  const waiting = () => !answers() && !found.error();

  const matches = (row: Row, text: string) =>
    [row.label, row.meta ?? ""].some((words) => words.normalize("NFC").toLowerCase().includes(text));
  const rows = createMemo<Row[]>(() => {
    const text = typed().trim();
    const plain = (kind === "tags" ? normalizeTag(text) : text).normalize("NFC").toLowerCase();
    const shown = first.filter((row) => !plain || matches(row, plain));
    const add = (row: Row) => {
      if (!shown.some((other) => sameMember(other.member, row.member))) shown.push(row);
    };
    // An address is a link by itself, whatever the search finds.
    const address = kind === "link" && text ? readMember("link", text) : null;
    if (address) add({ member: address, label: showMember(address, {}), meta: t().newAddress });
    // Until the answer to these words is here, what was found before shows as far as it fits them.
    const fits = answers() && kind !== "tags";
    for (const row of found.data()?.rows ?? []) if (!plain || fits || matches(row, plain)) add(row);
    const all = shown.slice(0, ROWS);
    // A word that is no tag yet can become one; it stands last, so that Enter takes the tag that exists.
    if (kind === "tags" && plain && isTagName(plain) && !shown.some(({ member }) => sameMember(member, plain)))
      all.push({ member: `#${plain}`, label: plain, meta: t().newTag });
    return all;
  });

  const [active, setActive] = createSignal(0);
  const at = () => Math.min(active(), rows().length - 1);
  const optionId = (index: number) => `${listId}-${index}`;
  const take = (row: Row | undefined) => {
    if (!row) return;
    if (row.person) properties.meet(row.person);
    if (row.title) properties.meetNote({ noteId: row.member.slice("note://".length), title: row.title });
    const gone = held().filter((other) => sameMember(readMember(kind, other) ?? other, row.member));
    properties.changeMembers(props.property.key, gone.length > 0 ? { remove: gone } : { add: [row.member] });
  };

  /** Enter was pressed before the search had an answer. */
  const [entered, setEntered] = createSignal(false);
  createEffect(() => {
    if (!entered() || waiting()) return;
    setEntered(false);
    if (!found.error()) take(untrack(() => rows()[at()]));
  });

  let field: HTMLInputElement | HTMLTextAreaElement | undefined;
  let list: HTMLUListElement | undefined;
  onMount(() => {
    if (!field) return;
    field.setAttribute("role", "combobox");
    field.setAttribute("aria-expanded", "true");
    field.setAttribute("aria-autocomplete", "list");
    field.setAttribute("aria-controls", listId);
    field.focus({ preventScroll: true });
  });
  createEffect(() => {
    const index = at();
    if (index < 0) field?.removeAttribute("aria-activedescendant");
    else {
      field?.setAttribute("aria-activedescendant", optionId(index));
      list?.children[index]?.scrollIntoView({ block: "nearest" });
    }
  });
  const placeholder = () => ({ person: t().findPerson, tags: t().findTag, link: t().findLink })[kind];

  return (
    <div class="nb-prop-pick">
      <Input
        label={placeholder()}
        placeholder={placeholder()}
        value={typed()}
        ref={(input) => {
          field = input;
        }}
        onInput={type}
        onKeyDown={(event) => {
          if (isComposingKey(event)) return;
          const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
          if (step && rows().length > 0) setActive((at() + step + rows().length) % rows().length);
          else if (event.key === "Enter") {
            const row = rows()[at()];
            // What was typed last may not be found yet: an answer to other words is not taken for it, but the next one is.
            if (row && (answers() || first.includes(row) || row.meta === t().newAddress)) take(row);
            else if (waiting()) setEntered(true);
          } else if (!step) return;
          event.preventDefault();
        }}
      />
      <Show when={!found.error()} fallback={<Failed quiet text={t().searchFailed} onRetry={() => void found.refresh()} />}>
        <ul
          id={listId}
          role="listbox"
          aria-label={props.property.name}
          aria-multiselectable="true"
          aria-busy={waiting()}
          ref={(element) => {
            list = element;
          }}
        >
          <For each={rows()}>
            {(row, index) => (
              // biome-ignore lint/a11y/useKeyWithClickEvents: the field handles the keys through aria-activedescendant.
              <li
                id={optionId(index())}
                role="option"
                aria-selected={holds(row.member)}
                data-active={index() === at() ? "" : undefined}
                onPointerMove={() => setActive(index())}
                // The field keeps the focus, and with it the keyboard of a phone.
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => take(row)}
              >
                <Show when={kind === "person"}>
                  <Show
                    when={row.person?.avatarHash ? row.person : undefined}
                    fallback={
                      <span class="nb-title-face" aria-hidden="true" style={{ background: personColor(row.label) }}>
                        {Array.from(row.label)[0]?.toUpperCase()}
                      </span>
                    }
                  >
                    {(person) => (
                      <img
                        class="nb-title-face"
                        alt=""
                        src={`/api/accounts/users/${encodeURIComponent(person().id)}/avatar?rev=${encodeURIComponent(person().avatarHash!)}`}
                      />
                    )}
                  </Show>
                </Show>
                <Show when={kind === "link"}>
                  <i class={`ti ti-${row.member.startsWith("note://") ? "file-text" : "world"}`} aria-hidden="true" />
                </Show>
                <span class="nb-nm">
                  <Show when={kind === "tags" && isTagName(normalizeTag(row.label))} fallback={row.label}>
                    <TagLabel tag={row.label} />
                  </Show>
                </span>
                <Show when={row.meta}>
                  <small>{row.meta}</small>
                </Show>
                <Show when={holds(row.member)}>
                  <i class="ti ti-check nb-tick" aria-hidden="true" />
                </Show>
              </li>
            )}
          </For>
        </ul>
        <Show when={rows().length === 0 && !waiting()}>
          <p role="status">{t().nothingFound}</p>
        </Show>
      </Show>
    </div>
  );
}
