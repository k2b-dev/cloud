import { replaceTextareaRange } from "../editor-dom";
import { insertLink, toggleBold, toggleBulletList, toggleCode, toggleHeading, toggleItalic, toggleNumberedList } from "./actions";
import { editorShortcut } from "./shortcut-keys";

/** By the key that `editorShortcut` returns. */
const ACTIONS: Record<string, (element: HTMLTextAreaElement) => void> = {
  b: toggleBold,
  i: toggleItalic,
  e: toggleCode,
  k: insertLink,
  Digit1: (element) => toggleHeading(element, 1),
  Digit2: (element) => toggleHeading(element, 2),
  Digit3: (element) => toggleHeading(element, 3),
  Digit7: toggleNumberedList,
  Digit8: toggleBulletList,
};

export const handleShortcut = (event: KeyboardEvent, textarea: HTMLTextAreaElement): boolean => {
  const action = ACTIONS[editorShortcut(event) ?? ""];
  action?.(textarea);
  return Boolean(action);
};

const LIST_RE = /^(\s*)([-*+]|\d+\.)(\s+)(.*)$/;

export const handleListContinuation = (textarea: HTMLTextAreaElement): boolean => {
  const { value, selectionStart, selectionEnd } = textarea;
  if (selectionStart !== selectionEnd) return false;
  const lineStart = value.lastIndexOf("\n", selectionStart - 1) + 1;
  const nextNewline = value.indexOf("\n", selectionStart);
  const lineEnd = nextNewline === -1 ? value.length : nextNewline;
  const match = LIST_RE.exec(value.slice(lineStart, lineEnd));
  if (!match) return false;

  const [, indent = "", marker = "-", spaces = " ", content = ""] = match;
  const markerEnd = lineStart + indent.length + marker.length + spaces.length;
  if (selectionStart < markerEnd) return false;
  if (content.trim() === "") {
    replaceTextareaRange(textarea, lineStart, lineEnd, "");
    return true;
  }
  const numbered = /^(\d+)\.$/.exec(marker);
  const nextMarker = numbered ? `${Number.parseInt(numbered[1]!, 10) + 1}.` : marker;
  replaceTextareaRange(textarea, selectionStart, selectionStart, `\n${indent}${nextMarker}${spaces}`);
  return true;
};

const URL_RE = /^https?:\/\/\S+$/;
const validUrl = (value: string): boolean => {
  try {
    new URL(value);
    return true;
  } catch {
    return false;
  }
};

export const handleSmartPaste = (event: ClipboardEvent, textarea: HTMLTextAreaElement): boolean => {
  const value = event.clipboardData?.getData("text/plain").trim();
  if (!value || !URL_RE.test(value) || !validUrl(value) || textarea.selectionStart === textarea.selectionEnd) {
    return false;
  }
  insertLink(textarea, value.replace(/\(/g, "%28").replace(/\)/g, "%29"));
  return true;
};
