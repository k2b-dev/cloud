import type { Text } from "@codemirror/state";

const texts = new WeakMap<Text, string>();

/** The whole text of a document. Several extensions ask for it after the same key, and it is read only once. */
export const docText = (doc: Text): string => {
  let text = texts.get(doc);
  if (text === undefined) {
    text = doc.toString();
    texts.set(doc, text);
  }
  return text;
};
