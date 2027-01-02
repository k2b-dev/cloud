import { isComposingKey } from "@k2b/stdlib/browser";
import { IconButton, useLocale } from "@k2b/ui";
import { createEffect, createSignal, createUniqueId, For, on, onCleanup, Show, untrack } from "solid-js";
import { apiClient } from "../../api/client";
import { mailRecipientSuggestionsSchema } from "../../contracts";
import { suggestContacts } from "./contact-capabilities";
import { mailComposerMessages } from "./mail-composer-messages";
import { useMailContactDirectory } from "./mail-contact-directory-context";
import {
  commitMailRecipients,
  formatMailRecipient,
  parseMailRecipient,
  shouldCommitMailRecipient,
  splitMailRecipients,
} from "./mail-recipient";

type RecipientSuggestion = { label: string; address: string; context: string | null; source: "contacts" | "mailbox" };

/** Text in a recipient field that is no recipient yet, and the address of the recipient that it changes. */
export type UnfinishedRecipient = { text: string; changes: string | null };

/** What the composer may ask a recipient field, such as right before it sends. */
export type MailRecipientField = {
  /**
   * Takes every complete address still typed in the field. Returns `false` when text remains that is not an address:
   * the field then keeps it, marks it, and takes the focus, so nothing typed goes missing from the message.
   */
  commitPending: () => boolean;
  /** Whether the field holds typed text that is not a recipient yet. */
  pending: () => boolean;
  /** That text, for the field of the editor that takes the place of this one. */
  unfinished: () => UnfinishedRecipient | null;
  /** Whether this is the element that the person types recipients into. */
  owns: (element: Element | null) => boolean;
  /** Goes on with the typed text: the focus is back in the field. False when it holds none or is not on screen. */
  resume: () => boolean;
  /** The field the message cannot go without (To): Send marks it and puts the caret there when nobody is addressed. */
  required: boolean;
  /**
   * Marks the empty field with the reason inside it and takes the focus; the next recipient or keystroke clears it.
   * False when the field is not on screen (another pane shows), so the caller says it elsewhere.
   */
  requireRecipient: (message: string) => boolean;
};

export default function MailRecipientInput(props: {
  value: () => string[];
  onChange: (value: string[]) => void;
  placeholder: string;
  disabled?: boolean;
  /** Blocks typing for a moment, such as while the message is sending, and keeps the focus where it is. */
  readOnly?: boolean;
  mailboxId?: string;
  /** Hands the composer this field's last check before sending; the returned function ends the registration. */
  register?: (field: MailRecipientField) => () => void;
  /** What the field held in the editor whose place this one takes. */
  unfinished?: UnfinishedRecipient;
  /** The field the message cannot go without (To). */
  required?: boolean;
  focusRef?: (focus: () => void) => void;
  /** What a chip shows, such as the name alone in a head; the full recipient stays its hint and its name. */
  chipText?: (recipient: string) => string;
}) {
  const locale = useLocale();
  const t = () => mailComposerMessages.resolve([locale()]).t;
  const suggestTarget = useMailContactDirectory().suggest;
  const fieldId = createUniqueId().replace(/[^a-zA-Z0-9_-]/g, "-");
  const errorId = `${fieldId}-recipient-error`;
  const listboxId = `${fieldId}-recipient-suggestions`;
  const optionId = (index: number) => `${listboxId}-${index}`;
  const before = untrack(() => props.unfinished);
  const changedIndex = untrack(() =>
    before?.changes ? props.value().findIndex((value) => parseMailRecipient(value)?.address === before.changes) : -1,
  );
  const [query, setQuery] = createSignal(before?.text ?? "");
  const [suggestions, setSuggestionList] = createSignal<RecipientSuggestion[]>([]);
  const [activeIndex, setActiveIndex] = createSignal(-1);
  /** Both pointer and keyboard selection must still match this query. */
  let suggestionsQuery = "";
  const setSuggestions = (next: RecipientSuggestion[], forQuery = "") => {
    setActiveIndex(-1);
    suggestionsQuery = forQuery;
    setSuggestionList(next);
  };
  const [lookupFailed, setLookupFailed] = createSignal(false);
  const [attempt, setAttempt] = createSignal(0);
  const [loading, setLoading] = createSignal(false);
  const [validationError, setValidationError] = createSignal<string | null>(null);
  /**
   * Send without anybody addressed: the reason stands inside the empty field, where its placeholder was, so the field
   * keeps its size and nothing below it moves.
   */
  const [missing, setMissing] = createSignal<string | null>(null);
  const missingShown = () => (props.value().length === 0 && !query() ? missing() : null);
  // A recipient from a suggestion or a paste ends the mark too, so removing it later never brings an old error back.
  createEffect(
    on(
      () => props.value().length,
      (count) => count > 0 && setMissing(null),
      { defer: true },
    ),
  );
  // A field with many recipients scrolls: the line with the caret stays in view while they come in.
  createEffect(
    on(
      () => props.value().length,
      () => document.activeElement === input && input?.scrollIntoView({ block: "nearest", inline: "nearest" }),
      { defer: true },
    ),
  );
  const missingId = `${fieldId}-recipient-missing`;
  const [editingIndex, setEditingIndex] = createSignal<number | null>(changedIndex < 0 ? null : changedIndex);
  let editingAddress: string | null = changedIndex < 0 ? null : (before?.changes ?? null);
  let editWidth: number | undefined;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let controller: AbortController | null = null;
  let disposed = false;
  let input: HTMLInputElement | undefined;
  let pillButtons: HTMLButtonElement[] = [];

  /** Adds every address in `raw`; text that is no address stays in the field, marked. True when nothing stays. */
  const add = (raw: string): boolean => {
    // Resolve the pill by address immediately: a remote edit can change array positions before effects run.
    const index =
      editingAddress === null ? null : props.value().findIndex((value) => parseMailRecipient(value)?.address === editingAddress);
    if (index === -1) {
      editingAddress = null;
      setEditingIndex(null);
      setValidationError(t().recipientRemovedRemotely);
      focusInput();
      return false;
    }
    const committed = commitMailRecipients(props.value(), raw, index);
    if (committed.values !== props.value()) {
      editingAddress = null;
      setEditingIndex(null);
      props.onChange(committed.values);
      setSuggestions([]);
    }
    setQuery(committed.rest);
    setValidationError(committed.rest ? t().enterValidEmail : null);
    return !committed.rest;
  };

  /** A pasted list becomes one pill per address; a single pasted address stays ordinary typing. */
  const paste = (event: ClipboardEvent) => {
    const text = event.clipboardData?.getData("text") ?? "";
    if (props.readOnly || splitMailRecipients(text).length < 2) return;
    event.preventDefault();
    // The list takes the place of a selection, as ordinary pasting would; text around it stays.
    const value = input?.value ?? query();
    const start = input?.selectionStart ?? value.length;
    const end = input?.selectionEnd ?? value.length;
    add(`${value.slice(0, start)}\n${text}\n${value.slice(end)}`);
    focusInput();
  };

  onCleanup(
    props.register?.({
      commitPending: () => {
        const pending = query().trim();
        if (!pending || add(pending)) return true;
        setValidationError(t().recipientNotSent({ text: query() }));
        focusInput(true);
        return false;
      },
      pending: () => Boolean(query().trim()),
      unfinished: () => (query().trim() ? { text: query(), changes: editingAddress } : null),
      owns: (element) => element !== null && element === input,
      resume: () => {
        if (!query().trim() || !input?.getClientRects().length) return false;
        input.focus();
        return true;
      },
      required: Boolean(props.required),
      requireRecipient: (message) => {
        // Cleared first, so a second Send inserts the alert again and screen readers say it again.
        setMissing(null);
        setMissing(message);
        focusInput(true);
        return Boolean(input?.isConnected && input.getClientRects().length > 0);
      },
    }) ?? (() => undefined),
  );

  // Formatting quotes a name with a comma ("Kolb, Bernd"), so the list splitter keeps it whole.
  const pick = (suggestion: RecipientSuggestion) =>
    suggestionsQuery === query().trim() &&
    suggestions().includes(suggestion) &&
    !props.disabled &&
    !props.readOnly &&
    add(formatMailRecipient({ name: suggestion.label === suggestion.address ? null : suggestion.label, address: suggestion.address }));

  /** Closes the list and ends a pending lookup, so its answer cannot reopen the list without new input. */
  const dismissSuggestions = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    controller?.abort();
    controller = null;
    setLoading(false);
    setLookupFailed(false);
    setSuggestions([]);
  };

  /** Arrow keys move through the open list, Enter takes the highlighted entry, Escape closes the list. */
  const handleSuggestionKey = (event: KeyboardEvent): boolean => {
    const count = suggestions().length;
    if (event.key === "Escape" && count === 0 && (timer || controller || lookupFailed())) {
      event.preventDefault();
      dismissSuggestions();
      return true;
    }
    if (count === 0) return false;
    if (event.key !== "Escape" && suggestionsQuery !== query().trim()) return false;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      setActiveIndex((index) => (index < 0 ? (step > 0 ? 0 : count - 1) : (index + step + count) % count));
      document.getElementById(optionId(activeIndex()))?.scrollIntoView({ block: "nearest" });
      return true;
    }
    const active = suggestions()[activeIndex()];
    if (event.key === "Enter" && active) {
      event.preventDefault();
      pick(active);
      return true;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      dismissSuggestions();
      return true;
    }
    return false;
  };

  const focusInput = (now = false) => {
    const focus = () => {
      input?.focus();
      const caret = input?.value.length ?? 0;
      input?.setSelectionRange(caret, caret);
      // WebKit may expose only the caret at the edge of the horizontally scrolling recipient row.
      input?.scrollIntoView({ block: "nearest", inline: "nearest" });
    };
    if (now) focus();
    else queueMicrotask(focus);
  };

  props.focusRef?.(() => focusInput(true));

  const edit = (index: number) => {
    const recipient = props.value()[index];
    if (recipient === undefined || props.disabled) return;
    // Keep the address's place when its button and remove action give way to a text field.
    editWidth = pillButtons[index]?.parentElement?.getBoundingClientRect().width;
    editingAddress = parseMailRecipient(recipient)?.address ?? null;
    setEditingIndex(index);
    setQuery(recipient);
    setSuggestions([]);
    setValidationError(null);
    focusInput();
  };

  /** Ends the change and keeps the recipient as it was. Escape stays in the field; leaving it goes where the press went. */
  const cancelEdit = (stay: boolean) => {
    editingAddress = null;
    setEditingIndex(null);
    setQuery("");
    setSuggestions([]);
    setValidationError(null);
    if (stay) focusInput();
  };

  const focusPill = (index: number) => {
    const target = pillButtons[index];
    if (target?.isConnected) target.focus();
    else focusInput();
  };

  const remove = (index: number, focusAfter = false) => {
    const next = props.value().filter((_, candidateIndex) => candidateIndex !== index);
    if (editingIndex() === index) {
      editingAddress = null;
      setEditingIndex(null);
      setQuery("");
    }
    props.onChange(next);
    if (focusAfter) queueMicrotask(() => focusPill(Math.min(index, next.length - 1)));
  };

  createEffect(
    on(
      props.value,
      (values) => {
        if (editingAddress === null) return;
        const index = values.findIndex((value) => parseMailRecipient(value)?.address === editingAddress);
        if (index < 0) {
          // Preserve the typed query, but never apply it to the next person's pill.
          editingAddress = null;
          setEditingIndex(null);
          setValidationError(t().recipientRemovedRemotely);
          focusInput();
        } else setEditingIndex(index);
      },
      { defer: true },
    ),
  );

  const handlePillKeyDown = (event: KeyboardEvent, index: number) => {
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      focusPill(Math.max(0, index - 1));
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      focusPill(index + 1);
    } else if (event.key === "Home") {
      event.preventDefault();
      focusPill(0);
    } else if (event.key === "End") {
      event.preventDefault();
      focusInput();
    } else if (event.key === "Enter" || event.key === "F2") {
      event.preventDefault();
      edit(index);
    } else if (event.key === "Backspace" || event.key === "Delete") {
      event.preventDefault();
      remove(index, true);
    }
  };

  let typed = false;
  createEffect(() => {
    const value = query().trim();
    const mailboxId = props.mailboxId;
    // Text that came along looks nobody up: a list would open over the reply without a key pressed.
    if (!typed && before && value === before.text.trim()) return;
    typed = true;
    attempt();
    setLookupFailed(false);
    setSuggestions([]);
    if (timer) clearTimeout(timer);
    controller?.abort();
    controller = null;
    if (value.length < 2 || (!suggestTarget && !mailboxId)) {
      setLoading(false);
      return;
    }
    setLoading(true);
    timer = setTimeout(async () => {
      timer = null;
      const request = new AbortController();
      controller = request;
      const contacts: RecipientSuggestion[] = [];
      const mailbox: RecipientSuggestion[] = [];
      const publish = () => {
        if (disposed || controller !== request) return;
        const activeAddress = suggestionsQuery === value ? suggestions()[activeIndex()]?.address : undefined;
        const seen = new Set<string>();
        const merged = [...contacts, ...mailbox].filter((item) => {
          if (seen.has(item.address)) return false;
          seen.add(item.address);
          return true;
        });
        setSuggestions(merged, value);
        if (activeAddress) setActiveIndex(merged.findIndex((item) => item.address === activeAddress));
      };
      try {
        let succeeded = false;
        await Promise.allSettled([
          (async () => {
            if (!suggestTarget) return;
            const result = await suggestContacts(suggestTarget, { query: value, limit: 8 }, request.signal);
            for (const contact of result.data) {
              const context = [contact.companyName, contact.jobTitle, contact.phones[0]?.phone].filter(Boolean).join(" · ") || null;
              for (const { email } of contact.emails) {
                contacts.push({ label: contact.displayName, address: email.trim().toLowerCase(), context, source: "contacts" });
              }
            }
            succeeded = true;
            publish();
          })(),
          (async () => {
            if (!mailboxId) return;
            const response = await apiClient.mailboxes[":mailboxId"]["recipient-suggestions"].$get(
              { param: { mailboxId }, query: { query: value, limit: "8" } },
              { init: { signal: request.signal } },
            );
            if (!response.ok) throw new Error("Recipient suggestions unavailable");
            for (const item of mailRecipientSuggestionsSchema.parse(await response.json()).items) {
              const address = item.address.trim().toLowerCase();
              mailbox.push({ label: item.displayName ?? address, address, context: null, source: "mailbox" });
            }
            succeeded = true;
            publish();
          })(),
        ]);
        if (!disposed && controller === request) setLookupFailed(!succeeded);
        publish();
      } finally {
        if (!disposed && controller === request) {
          controller = null;
          setLoading(false);
        }
      }
    }, 180);
  });

  onCleanup(() => {
    disposed = true;
    if (timer) clearTimeout(timer);
    controller?.abort();
    controller = null;
  });

  return (
    <div class="relative min-w-0">
      <div
        class="no-scrollbar mail-recipient-control mail-recipient-input flex h-[var(--ui-control-md)] w-full flex-nowrap items-center gap-1 overflow-x-auto overflow-y-hidden px-2 py-1"
        data-disabled={props.disabled ? "true" : undefined}
        data-invalid={validationError() || missingShown() ? "true" : undefined}
        data-missing={missingShown() ? "" : undefined}
        data-filled={props.value().length > 0 ? "" : undefined}
        data-editing={editingIndex() === null ? undefined : "true"}
      >
        <i class="ti ti-at shrink-0 text-dimmed" aria-hidden="true" />
        <For each={props.value()}>
          {(recipient, index) => (
            <Show
              when={editingIndex() === index()}
              fallback={
                <span class="mail-recipient-pill-shell mr-1 inline-flex h-7 max-w-56 shrink-0 items-center gap-1.5">
                  <button
                    ref={(element) => {
                      pillButtons[index()] = element;
                    }}
                    type="button"
                    class="mail-recipient-pill min-w-0 flex-1 truncate rounded text-left"
                    aria-label={t().editRecipient({ recipient })}
                    title={t().editRecipientHint({ recipient })}
                    disabled={props.disabled || props.readOnly}
                    onClick={() => edit(index())}
                    onKeyDown={(event) => handlePillKeyDown(event, index())}
                  >
                    {props.chipText ? props.chipText(recipient) : recipient}
                  </button>
                  <IconButton
                    type="button"
                    variant="text"
                    size="xs"
                    class="mail-recipient-remove !h-6 !w-6 !p-0 enabled:hover:!text-[var(--k2b-danger-text)] focus-visible:!text-[var(--k2b-danger-text)]"
                    label={t().removeRecipient({ recipient })}
                    disabled={props.disabled || props.readOnly}
                    onClick={() => remove(index(), true)}
                  >
                    <i class="ti ti-x" aria-hidden="true" />
                  </IconButton>
                </span>
              }
            >
              <input
                ref={input}
                style={{ "--mail-edit-width": editWidth ? `${editWidth}px` : undefined }}
                class="mail-recipient-edit h-7 min-w-40 max-w-72 rounded-[var(--ui-radius-control)] px-2 outline-none"
                value={query()}
                disabled={props.disabled}
                readOnly={props.readOnly}
                aria-label={t().editRecipient({ recipient })}
                aria-invalid={Boolean(validationError())}
                title={validationError() ?? undefined}
                aria-describedby={validationError() ? errorId : undefined}
                autocomplete="off"
                role="combobox"
                aria-autocomplete="list"
                aria-expanded={suggestions().length > 0}
                aria-controls={suggestions().length > 0 ? listboxId : undefined}
                aria-activedescendant={activeIndex() >= 0 ? optionId(activeIndex()) : undefined}
                onInput={(event) => {
                  setQuery(event.currentTarget.value);
                  setValidationError(null);
                }}
                onPaste={paste}
                onKeyDown={(event) => {
                  // An IME composition owns its keys until it ends.
                  if (isComposingKey(event) || props.readOnly) return;
                  if (handleSuggestionKey(event)) return;
                  if (shouldCommitMailRecipient(query(), event.key)) {
                    event.preventDefault();
                    add(query().replace(/[,;]$/, ""));
                  } else if (event.key === "Escape") {
                    event.preventDefault();
                    cancelEdit(true);
                  }
                }}
                onBlur={() => {
                  if (props.readOnly) return;
                  if (editingAddress !== parseMailRecipient(recipient)?.address) return;
                  if (query().trim()) add(query());
                  else cancelEdit(false);
                }}
              />
            </Show>
          )}
        </For>
        <Show when={editingIndex() === null}>
          <input
            ref={input}
            class="h-7 min-w-32 flex-1 text-ellipsis bg-transparent px-1 outline-none"
            value={query()}
            placeholder={missingShown() ?? (props.value().length === 0 ? props.placeholder : t().addAnotherRecipient)}
            disabled={props.disabled}
            readOnly={props.readOnly}
            aria-label={props.placeholder}
            aria-invalid={Boolean(validationError() || missingShown())}
            title={validationError() ?? undefined}
            aria-required={props.required ? "true" : undefined}
            aria-describedby={validationError() ? errorId : missingShown() ? missingId : undefined}
            autocomplete="off"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={suggestions().length > 0}
            aria-controls={suggestions().length > 0 ? listboxId : undefined}
            aria-activedescendant={activeIndex() >= 0 ? optionId(activeIndex()) : undefined}
            onInput={(event) => {
              setQuery(event.currentTarget.value);
              setValidationError(null);
              setMissing(null);
            }}
            onPaste={paste}
            onKeyDown={(event) => {
              // An IME composition owns its keys until it ends.
              if (isComposingKey(event) || props.readOnly) return;
              if (handleSuggestionKey(event)) return;
              if (shouldCommitMailRecipient(query(), event.key)) {
                event.preventDefault();
                add(query().replace(/[,;]$/, ""));
              } else if ((event.key === "ArrowLeft" || event.key === "Backspace") && !query() && props.value().length > 0) {
                event.preventDefault();
                focusPill(props.value().length - 1);
              }
            }}
            onBlur={() => {
              if (props.readOnly) return;
              if (query().includes("@")) add(query());
            }}
          />
        </Show>
        {/* The spinner keeps its slot while idle, so the field never changes width when a lookup starts. */}
        <i
          class="ti ti-loader-2 w-4 shrink-0 text-center text-dimmed"
          classList={{ "animate-spin": loading(), invisible: !loading() }}
          aria-hidden="true"
        />
      </div>
      <Show when={missingShown()}>
        {(message) => (
          <span id={missingId} class="sr-only" role="alert">
            {message()}
          </span>
        )}
      </Show>
      <Show when={validationError()}>
        {(message) => (
          <p id={errorId} class="mt-1 text-xs text-[var(--k2b-danger-text)]">
            {message()}
          </p>
        )}
      </Show>
      <Show when={lookupFailed()}>
        <div role="alert" class="mail-recipient-suggestions absolute inset-x-0 top-full z-30 mt-1 p-2 text-xs">
          {t().lookupFailed}{" "}
          <button
            type="button"
            class="underline"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              focusInput(true);
              setAttempt((n) => n + 1);
            }}
          >
            {t().retry}
          </button>
        </div>
      </Show>
      <Show when={suggestions().length > 0}>
        <div
          id={listboxId}
          class="mail-recipient-suggestions absolute inset-x-0 top-full z-30 mt-1 max-h-60 overflow-y-auto p-1"
          role="listbox"
          aria-label={props.placeholder}
        >
          <For each={suggestions()}>
            {(suggestion, index) => (
              <button
                id={optionId(index())}
                type="button"
                tabIndex={-1}
                class="flex w-full min-w-0 items-center gap-2 rounded px-2 py-2 text-left hover:bg-[var(--ui-hover)] data-[active=true]:bg-[var(--ui-hover)]"
                role="option"
                aria-selected={activeIndex() === index()}
                data-active={activeIndex() === index() ? "true" : undefined}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => pick(suggestion)}
              >
                <i class={suggestion.source === "mailbox" ? "ti ti-mail text-dimmed" : "ti ti-user text-dimmed"} aria-hidden="true" />
                <Show when={suggestion.source === "mailbox"}>
                  <span class="sr-only">{t().fromThisMailbox}</span>
                </Show>
                <span class="min-w-0 flex-1">
                  <span class="block truncate text-sm text-primary">{suggestion.label}</span>
                  <Show when={suggestion.label !== suggestion.address}>
                    <span class="block truncate text-xs text-dimmed">{suggestion.address}</span>
                  </Show>
                  <Show when={suggestion.context}>
                    {(context) => <span class="block truncate text-[10px] text-dimmed">{context()}</span>}
                  </Show>
                </span>
              </button>
            )}
          </For>
        </div>
      </Show>
    </div>
  );
}
