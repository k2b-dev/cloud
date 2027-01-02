import type { DropdownItem } from "@k2b/ui";
import type { MenuChoiceItem, MenuEntry, MenuItem } from "@k2b/ui/v2";
import type { Accessor, JSX } from "solid-js";
import type { MailWorkspaceMessage } from "../../service/workspace";
import type { MailTextEditorActions } from "./MailTextEditor";
import type { MailReplyMailMode } from "./mail-reply-box";

/**
 * Another presentation of the reply box's open draft, chosen by its host (the Mail v2). The composer keeps every
 * draft, save, lease, recipient, attachment, assistant and send rule and hands the frame the parts it already drew
 * (the recipient field, the text, the notices) plus the state and the deeds of its head and its bar. The frame only
 * places them; it never sends, saves or decides on its own. Without a frame the box draws v1, unchanged.
 */
export type MailReplyFrame = {
  /** Capture the conversation and revision when entering note mode, before someone else edits it. */
  summaryWriter?: () => ((body: string) => Promise<void>) | undefined;
  summary?: Accessor<boolean>;
  teamOnly?: Accessor<string>;
  summaryLabel?: Accessor<string>;
  summaryPlaceholder?: Accessor<string>;
  /** The message and the way of answering that the box prepares or shows now; `null` for a draft whose message is not here. */
  answers?: (answer: { message: MailWorkspaceMessage; intent: MailReplyMailMode } | null) => void;
  reveal?: () => void;
  fold?: () => void;
  noteActions?: (actions: {
    disabled: Accessor<boolean>;
    busy: Accessor<boolean>;
    format: MailTextEditorActions["format"];
    discard: () => void;
    save: () => void;
    summarize: () => void;
  }) => JSX.Element;
  render: (parts: MailReplyFrameParts) => JSX.Element;
  modes?: (state: {
    method: MailReplyFrameChoice;
    mailLabel: Accessor<string>;
    mailIcon: Accessor<string>;
    note: Accessor<boolean>;
    write: () => void;
    annotate: () => void;
  }) => JSX.Element;
  /** The words in the empty editor. */
  placeholder: () => string;
  /** Reserves the editor's place during hydration and loading. */
  pending?: () => JSX.Element;
  /** On a phone the message comes first: its reader sees only Reply and Forward, so the editor behind them can wait. */
  afterText?: {
    /** This is such a layout now. */
    applies: Accessor<boolean>;
    /** The person opened the box, or it stands open since the conversation opened. */
    opened: Accessor<boolean>;
    /** The text of the message is on the screen. */
    textStands: Accessor<boolean>;
    /** Draws the reply around the plain field of the first words, whose text stands where the editor's will. */
    around: (field: JSX.Element) => JSX.Element;
  };
  /** Stands in the box's place when no verified sender can send: why, and who can change it. */
  blocked?: () => JSX.Element;
};

/** A menu the frame opens from its own button; the entries are the composer's or the box's. */
export type MailReplyFrameMenu = { label: () => string; items: () => MenuEntry[]; disabled?: () => boolean };

/**
 * A choice of one behind a button (the reply's mode, its sender, its signature): the frame draws it as one v2 choice
 * under its own heading, ticks `value` and closes on a choice. Each option's `value` is what `choose` receives.
 */
export type MailReplyFrameChoice = {
  label: () => string;
  value: () => string;
  options: () => MenuChoiceItem[];
  choose: (value: string) => void;
  disabled?: () => boolean;
  /** Whether the value holds is not known: no option is ticked, because a menu reports no choice of the ticked one. */
  unsettled?: () => boolean;
};
/** The option that carries the tick in a menu. */
export const tickedChoice = (choice: MailReplyFrameChoice) => (choice.unsettled?.() ? "" : choice.value());

const menuItem = (item: Exclude<DropdownItem, { items: unknown }>): MenuItem => ({
  label: item.label,
  icon: item.icon?.replace(/^ti\s+/, "").replace(/^ti-/, ""),
  disabled: item.disabled,
  danger: item.variant === "danger",
  meta: item.description,
  // a toggle of the composer (preview, plain text, subject) stays a tick that keeps the menu open
  ...("choice" in item ? { checked: typeof item.checked === "function" ? item.checked() : item.checked } : {}),
  ...(item.action ? { onClick: item.action } : {}),
  ...(item.href ? { href: item.href } : {}),
});

/**
 * The composer's menus, which v1 draws as `Dropdown` entries, as entries of a v2 `Menu`: a section with a label is a
 * section under that heading, one without stands between lines, a description is the entry's quiet hint.
 */
export const frameMenuEntries = (items: readonly DropdownItem[]): MenuEntry[] =>
  items.flatMap((item): MenuEntry[] =>
    !("items" in item)
      ? [menuItem(item)]
      : item.sectionLabel
        ? [{ title: item.sectionLabel, items: item.items.map(menuItem) }]
        : ["separator", ...item.items.map(menuItem), "separator"],
  );

export type MailReplyFrameParts = {
  /** What is being written, for assistive technology, such as "Reply". */
  label: () => string;
  editable: Accessor<boolean>;
  /** Reply, Reply all, Forward or the internal note: the arrow at the start of the head. */
  mode: MailReplyFrameChoice & { icon: () => string };
  /** The To field: the recipients as removable chips, typed addresses and suggestions. */
  to: JSX.Element;
  recipients: Accessor<string>;
  copies: Accessor<number>;
  /** A recipient that somebody had begun to type came along from the editor before: its field shows. */
  unfinished: boolean;
  resume: () => void;
  preview: () => void;
  previewLabel: () => string;
  fields: (hide: (field: string, run: () => void) => JSX.Element) => JSX.Element;
  /** The sender the reply goes out from; its menu when more than one verified sender can send. */
  sender: () => { text: string; address: string; choice: MailReplyFrameChoice | null } | null;
  /** Someone else writing along in a shared draft. */
  peers: JSX.Element;
  ccShown: Accessor<boolean>;
  bccShown: Accessor<boolean>;
  showBcc: () => void;
  showCc: () => void;
  /** The lines above the text: a suggestion, one-time lines, Cc and Bcc, the subject, and why the draft waits. */
  top: JSX.Element;
  /** The text with its attachments, signature and quote, as one scrolling surface. */
  body: JSX.Element;
  /** Puts the caret at the end of the text and focuses it: a click into the empty room of the writing surface. */
  focusEnd: () => void;
  /** Where a shared draft says why Send waits, right above the bar. */
  hint: JSX.Element;
  tools: {
    /** Formatting is offered for Markdown text only. */
    formatting: Accessor<JSX.Element>;
    attach: { label: () => string; disabled: () => boolean; run: () => void };
    signature: () => MailReplyFrameChoice | null;
    assistant: { label: () => string; disabled: () => boolean; run: () => void };
    /** Link, emoji, image, preview, quote, calendar, delivery options, plain text, subject, window, later. */
    more: MailReplyFrameMenu;
  };
  /**
   * "Write large": the same draft moves into a maximized window with the conversation and preview beside it; making it
   * smaller brings it back here with the caret where it stood. The frame shows it at the end of its head.
   */
  detach: () => void;
  writeLarge: { label: () => string; disabled: () => boolean; run: () => void };
  /** What happens to the text right now (saving, saved, offline, uploading), at its fixed place; a phone shows the symbol. */
  status: JSX.Element;
  discard: { label: () => string; disabled: () => boolean; run: () => void };
  sendLater: MailReplyFrameMenu;
  send: {
    label: () => string;
    /** The same Send as v1's, with every review and guard; after a failure it repeats the failed delivery. */
    run: () => void;
    busy: () => boolean;
    disabled: () => boolean;
    /** Why Send waits, said where Send is. */
    blocked: () => string | null;
  };
};
