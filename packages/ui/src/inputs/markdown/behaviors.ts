import { replaceTextareaRange } from "../editor-dom";
import { insertLink, toggleBold, toggleBulletList, toggleCode, toggleHeading, toggleItalic, toggleNumberedList } from "./actions";
import { type EditorShortcut, editorShortcut } from "./shortcut-keys";

const ACTIONS: Record<EditorShortcut, (element: HTMLTextAreaElement) => void> = {
  bold: toggleBold,
  italic: toggleItalic,
  code: toggleCode,
  link: insertLink,
  h1: (element) => toggleHeading(element, 1),
  h2: (element) => toggleHeading(element, 2),
  h3: (element) => toggleHeading(element, 3),
  ordered: toggleNumberedList,
  bullet: toggleBulletList,
};

export const handleShortcut = (event: KeyboardEvent, textarea: HTMLTextAreaElement): boolean => {
  const shortcut = editorShortcut(event);
  if (!shortcut) return false;
  ACTIONS[shortcut](textarea);
  return true;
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
