import type { Extension } from "@codemirror/state";
import { type SlashAction, type SlashEntry, slashMenu } from "@k2b/editor";
import {
  codeFenceCompletionSource,
  codeFenceLanguages,
  infoBlockCompletionSource,
  tableColumnCompletionSource,
  tableFormulaCompletionSource,
} from "@k2b/editor/markdown";
import { buildAttachmentCompletionSource } from "../../../../lib/editor/attachment-autocomplete";
import { buildNoteLinkCompletionSource, noteLinkSuggestionsAfterDelete } from "../../../../lib/editor/note-link-autocomplete";
import { buildTagCompletionSource } from "../../../../lib/editor/tag-autocomplete";
import { insertCodeBlock } from "../editor-actions";
import { slashCommands } from "./commands";
import { slashCommandMessages } from "./messages";
import type { SlashCommandContext } from "./types";

type Messages = ReturnType<typeof slashCommandMessages.resolve>["t"];

/** An entry of the menu after "/" and of the plus in the bar. */
export type InsertEntry = SlashEntry & { group: string };

/** Words that found a language here before and that say nothing after three backticks. */
const moreWords: Record<string, string[]> = {
  javascript: ["node", "javascriptblock"],
  python: ["pythonblock"],
  sql: ["query", "sqlblock"],
  json: ["jsonblock"],
};

/** The languages of a code block: the same ones as after three backticks, and commands for a shell. */
const codeLanguages = (t: Messages): SlashAction[] => {
  const language = (name: string, label: string, description: string, icon: string, aliases?: string[], tag = name): SlashAction => ({
    id: `code-${name}`,
    name,
    icon,
    label,
    description,
    aliases,
    run: (view) => insertCodeBlock(view, { language: tag }),
  });
  return [
    language("plain", t.noLanguage, t.noLanguageSentence, "ti-code", ["nolanguage", "ohnesprache"], ""),
    // Diagrams and formulas are entries of their own.
    ...codeFenceLanguages
      .filter((one) => !one.bodyPlaceholder)
      .map((one) =>
        language(one.name, one.detail, t.languageSentence({ language: one.detail }), one.icon, [
          // "/h" and "/c" are on the way to a heading and to code.
          ...(one.aliases ?? []).filter((alias) => alias.length > 1),
          ...(moreWords[one.name] ?? []),
        ]),
      ),
    language("bash", t.shell, t.shellSentence, "ti-terminal", ["sh", "shell", "shellblock"]),
  ];
};
/**
 * The entries of a note in their order, in the reader's language and bound to the note: the one list behind the menu
 * after "/" and the plus in the bar.
 */
export const insertEntries = (ctx: SlashCommandContext): InsertEntry[] => {
  const { t } = slashCommandMessages.resolve(ctx.locale ? [ctx.locale] : []);
  return slashCommands.map((command): InsertEntry => {
    const shared = {
      id: command.name,
      name: command.name,
      icon: command.icon,
      group: t[command.group],
      label: t.label({ name: command.name }),
      description: t.sentence({ name: command.name }),
      aliases: command.aliases,
    };
    // A block in a cell would break the table's row.
    const outsideCell = () => !ctx.inCell?.();
    if ("languages" in command) return { ...shared, isEnabled: outsideCell, items: codeLanguages(t), backLabel: t.back };
    return {
      ...shared,
      params: command.params,
      inline: command.inline,
      shortcut: command.shortcut,
      isEnabled: command.inline ? undefined : outsideCell,
      run: (view, params) => command.run(view, ctx, params),
    };
  });
};

/**
 * The note's one completion popup: slash commands, then the more specific sources. Each source self-scopes with a
 * cheap match before the caret, so the ones that do not apply return nothing and never interfere.
 *
 *   1. slash commands     — `/<…>` at the line start or after a space
 *   2. code-fence picker  — ``` at the line start (Markdown context)
 *   3. notice-card picker — `:::` at the line start (Markdown context)
 *   4. table formulas     — `=NAME` in a cell; table columns inside a formula call's parentheses
 *   5. attachments        — `![[`, before note links, whose `[[` it contains
 *   6. note links, tags   — `[[` and `#<word>` (notebook-wide, async)
 */
export const slashCommandsExtension = (ctx: SlashCommandContext): Extension => [
  slashMenu({
    actions: insertEntries(ctx),
    sources: [
      { name: "code-fence", source: codeFenceCompletionSource },
      { name: "notice-card", source: infoBlockCompletionSource },
      { name: "table-formulas", source: tableFormulaCompletionSource },
      { name: "table-columns", source: tableColumnCompletionSource },
      { name: "attachment", source: buildAttachmentCompletionSource(ctx.notebookId) },
      { name: "note-link", source: buildNoteLinkCompletionSource(ctx.notebookId, ctx.locale) },
      { name: "tag", source: buildTagCompletionSource(ctx.notebookId) },
    ],
  }),
  noteLinkSuggestionsAfterDelete,
];
