/**
 * Edits one table as Markdown, in its place in the formatted view. It loads with the first focus in a table, so it takes
 * everything it shares with the grid as `tools`.
 */
import type { EditorView } from "@codemirror/view";
import { textEditorMessages } from "./messages";
import type { SourceTools } from "./table";
import { focusTableTarget } from "./table-changes";
import { type Change, gridLine, rowCount } from "./table-lines";
import { applyChanges, completeColumns } from "./table-ops";
import { afterPicture } from "./table-picture";

/** A local source draft for one table. Invalid drafts never replace shared text.
 * Collaborative structure changes require the host's confirmed anchored action. */
export const openTableSource = (view: EditorView, wrap: HTMLElement, tools: SourceTools) => {
  const { cellAtPos, cellChanges, choices, choose, Compartment, currentTable, dispatchChanges, displayCell } = tools;
  const { EditorState, EditorView, findTables, finish, history, historyKeymap, keymap } = tools;
  const { findWrap, scanTables, shapeOf, sources, tableHost, tableIssues, tablesIn } = tools;
  if (view.state.readOnly || sources.has(wrap)) return;
  finish(view);
  const table = currentTable(view, wrap);
  if (!table) return;
  // The Markdown of a picture is not in the note yet.
  const index = tablesIn(view.state).indexOf(table);
  const later = () => {
    const wrap = findWrap(view, index);
    if (wrap) openTableSource(view, wrap, tools);
  };
  if (afterPicture(view, later)) return;
  const host = view.state.facet(tableHost);
  const en = textEditorMessages.resolve(["en"]).t;
  const labels = host?.sourceLabels?.() ?? {
    edit: en.editMarkdown,
    valid: en.markdownValid,
    invalid: en.markdownInvalid,
    changed: en.markdownChanged,
    structural: en.markdownStructural,
    done: en.showTable,
    discard: en.discardMarkdown,
    continue: en.continueMarkdown,
    line: en.markdownLine,
    separator: (header, separator) => en.markdownSeparator({ header, separator }),
    extra: en.markdownExtra,
    complete: en.completeColumns,
  };
  const base = view.state.sliceDoc(table.from, table.to);
  const original = choices.get(view)?.a;
  const originalCell = original && gridLine(table, original.r)?.cells[original.c];
  const overlay = document.createElement("div");
  overlay.className = "k2b-ste-table-source";
  const bar = document.createElement("div");
  bar.className = "k2b-ste-source-bar";
  const status = document.createElement("span");
  status.textContent = labels.valid;
  status.setAttribute("role", "status");
  const body = document.createElement("div");
  body.className = "k2b-ste-source-body";
  const error = document.createElement("div");
  error.className = "k2b-ste-source-error";
  error.setAttribute("role", "alert");
  error.hidden = true;
  const button = (label: string, run: () => void) => {
    const element = document.createElement("button");
    element.type = "button";
    element.textContent = label;
    element.onclick = run;
    return element;
  };
  const close = (r: number, c: number, changed: number[] = [], restoreFocus = true) => {
    stop();
    sources.delete(wrap);
    overlay.remove();
    delete wrap.dataset.source;
    wrap.style.removeProperty("height");
    const current = currentTable(view, wrap);
    if (current && restoreFocus) choose(view, wrap, { r, c });
    wrap
      .querySelectorAll<HTMLElement>("tr")
      .forEach((row) => row.toggleAttribute("data-source-changed", changed.includes(Number(row.dataset.r))));
  };
  const fail = (message: string, line?: number, complete?: () => void, focus = true) => {
    error.hidden = false;
    error.dataset.tone = complete ? "warning" : "error";
    status.textContent = labels.edit;
    const selectLine = () => {
      const target = source.state.doc.line(Math.min(line ?? 1, source.state.doc.lines));
      source.dispatch({ selection: { anchor: target.from, head: target.to }, scrollIntoView: true });
      source.focus();
    };
    error.replaceChildren(
      document.createTextNode(`${complete || line === undefined ? "" : (labels.line?.(line) ?? en.markdownLine(line))}${message}`),
      ...(complete ? [button(labels.complete ?? en.completeColumns, complete)] : []),
      button(labels.continue, selectLine),
      button(labels.discard, () => close(original?.r ?? 0, original?.c ?? 0)),
    );
    if (focus) source.focus();
  };
  const parsed = () => {
    const draft = source.state.doc.toString();
    const scan = scanTables(draft);
    const { tables } = scan;
    const issues = tableIssues(scan);
    const next = tables[0];
    return next && tables.length === 1 && next.from === 0 && next.to === draft.length && !issues.extraCells && !issues.missingSeparator
      ? next
      : null;
  };
  const apply = (): void => {
    if (view.state.readOnly || sources.get(wrap)?.pending) return;
    const current = currentTable(view, wrap);
    const draft = source.state.doc.toString();
    const candidate = findTables(draft)[0];
    const extra = candidate?.lines.find((line) => line.cells.length > candidate.columns);
    if (candidate && candidate.from === 0 && candidate.to === draft.length && extra) {
      const line = source.state.doc.lineAt(extra.from).number;
      return fail(labels.extra?.(line) ?? en.markdownExtra(line), line, () => {
        source.dispatch({ changes: completeColumns(candidate) });
        apply();
      });
    }
    const next = parsed();
    if (!next) {
      // Count source cells for diagnostics only; the public GFM parser remains
      // the authority for whether this draft can replace a table.
      const split = (text: string) => {
        const cells = [""];
        for (let index = 0; index < text.length; index++) {
          const char = text[index]!;
          if (char === "\\" && index + 1 < text.length) cells[cells.length - 1] += char + text[++index];
          else if (char === "|") cells.push("");
          else cells[cells.length - 1] += char;
        }
        if (cells.length > 1 && !cells[0]!.trim()) cells.shift();
        if (cells.length > 1 && !cells.at(-1)!.trim()) cells.pop();
        return cells.map((cell) => cell.trim());
      };
      if (source.state.doc.lines > 1) {
        const header = split(source.state.doc.line(1).text),
          separator = split(source.state.doc.line(2).text);
        if (separator.every((cell) => /^:?-+:?$/.test(cell)) && header.length !== separator.length)
          return fail(
            labels.separator?.(header.length, separator.length) ??
              en.markdownSeparator({ header: header.length, separator: separator.length }),
            2,
          );
        if (!separator.every((cell) => /^:?-+:?$/.test(cell))) return fail(labels.invalid, 2);
      }
      return fail(labels.invalid, candidate ? source.state.doc.lineAt(Math.min(candidate.to + 1, draft.length)).number : 1);
    }
    if (!current || view.state.sliceDoc(current.from, current.to) !== base) return fail(labels.changed);
    let changes: Change[] = [];
    let structural = false;
    if (host?.structure) {
      structural =
        shapeOf(current) !== shapeOf(next) ||
        view.state.sliceDoc(current.lines[1]!.from, current.lines[1]!.to) !== source.state.sliceDoc(next.lines[1]!.from, next.lines[1]!.to);
      if (!structural) {
        for (let r = 0; r < rowCount(next); r++) {
          const old = gridLine(current, r)!;
          const row = gridLine(next, r)!;
          for (let c = 0; c < next.columns; c++) {
            const before = old.cells[c],
              after = row.cells[c];
            if (!before || !after) {
              structural = true;
              break;
            }
            if (before.text !== after.text) changes.push(...cellChanges(before.text, displayCell(after.text), before.from));
          }
        }
        // Formatting pipes and padding is structural even when dimensions match.
        structural ||=
          applyChanges(
            base,
            changes.map((change) => ({
              ...change,
              from: change.from - current.from,
              to: change.to - current.from,
            })),
          ) !== draft;
      }
    } else changes = [{ from: current.from, to: current.to, insert: draft }];
    const hit = cellAtPos(EditorState.create({ doc: source.state.doc }), source.state.selection.main.head);
    const changed = Array.from({ length: rowCount(next) }, (_, row) => row).filter((row) => {
      const before = gridLine(current, row),
        after = gridLine(next, row);
      return !before || !after || view.state.sliceDoc(before.from, before.to) !== source.state.sliceDoc(after.from, after.to);
    });
    if (structural) {
      const structure = host?.structure;
      if (!structure?.replaceSource) return fail(labels.structural);
      if (!(structure.ready ?? structure.available)()) {
        host?.onError("structureUnavailable");
        return;
      }
      const session = sources.get(wrap)!;
      session.pending = true;
      // Keep native focus on the action while waiting. Disabling a focused
      // button blurs it to body, losing the draft's focus ownership on receipt.
      // The pending guard above prevents keyboard and pointer resubmission.
      done.setAttribute("aria-disabled", "true");
      overlay.setAttribute("aria-busy", "true");
      status.textContent = labels.applying ?? en.applyingTable;
      source.dispatch({ effects: readOnly.reconfigure(EditorState.readOnly.of(true)) });
      // The host captures the table witnesses synchronously, before any await.
      const target = {
        tableFrom: current.from,
        rowFrom: current.lines[0]!.from,
        columnFrom: current.lines[0]!.cells[0]!.from,
        row: 0,
        column: 0,
      };
      const settled = () => {
        if (sources.get(wrap) !== session) return false;
        session.pending = false;
        done.removeAttribute("aria-disabled");
        overlay.removeAttribute("aria-busy");
        source.dispatch({ effects: readOnly.reconfigure(EditorState.readOnly.of(view.state.readOnly)) });
        return true;
      };
      try {
        void structure.replaceSource(target, base, draft, { row: hit?.r ?? 0, column: hit?.c ?? 0 }).then(
          (resolve) => {
            if (settled()) {
              const restoreFocus = overlay.contains(view.dom.ownerDocument.activeElement);
              close(0, 0, changed, false);
              if (restoreFocus && resolve) focusTableTarget(view, tools, resolve());
            }
          },
          () => {
            if (settled())
              fail(
                labels.applyFailed ?? en.markdownApplyFailed,
                undefined,
                undefined,
                overlay.contains(view.dom.ownerDocument.activeElement),
              );
          },
        );
      } catch {
        if (settled()) fail(labels.applyFailed ?? en.markdownApplyFailed);
      }
      return;
    }
    if (changes.length && !dispatchChanges(view, changes, "whole")) return;
    close(hit?.r ?? original?.r ?? 0, hit?.c ?? original?.c ?? 0, changed);
  };
  const readOnly = new Compartment();
  const source = new EditorView({
    parent: body,
    state: EditorState.create({
      doc: base,
      selection: { anchor: Math.max(0, (originalCell?.from ?? table.from) - table.from) },
      extensions: [
        readOnly.of(EditorState.readOnly.of(false)),
        history(),
        keymap.of([
          {
            key: "Escape",
            run: () => {
              apply();
              return true;
            },
          },
          ...historyKeymap,
        ]),
        EditorView.contentAttributes.of({ "aria-label": labels.edit }),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            status.textContent = parsed() ? labels.valid : labels.invalid;
            error.hidden = true;
          }
        }),
      ],
    }),
  });
  const done = button(labels.done, apply);
  done.className = "k2b-button";
  done.dataset.size = "sm";
  bar.append(status, done);
  overlay.append(bar, body, error);
  const beforeUnload = (event: BeforeUnloadEvent) => {
    if (source.state.doc.toString() === base) return;
    event.preventDefault();
    event.returnValue = "";
  };
  view.dom.ownerDocument.defaultView?.addEventListener("beforeunload", beforeUnload);
  const stop = () => {
    view.dom.ownerDocument.defaultView?.removeEventListener("beforeunload", beforeUnload);
    source.destroy();
  };
  sources.set(wrap, {
    element: overlay,
    pending: false,
    editor: source,
    setEditable: (on) => {
      const locked = !on || !!sources.get(wrap)?.pending;
      if (source.state.readOnly !== locked) source.dispatch({ effects: readOnly.reconfigure(EditorState.readOnly.of(locked)) });
    },
    remove: () => {
      const draft = source.state.doc.toString();
      if (draft !== base) queueMicrotask(() => host?.onRecovery(draft));
      stop();
    },
  });
  wrap.style.height = `${wrap.getBoundingClientRect().height}px`;
  wrap.dataset.source = "1";
  wrap.querySelectorAll("tr").forEach((row) => row.removeAttribute("data-source-changed"));
  wrap.append(overlay);
  source.focus();
};
