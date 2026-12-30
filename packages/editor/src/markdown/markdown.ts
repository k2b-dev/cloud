// Code languages load on first use, so hosts that never show a fenced block of a language never download its parser.
import { commonmarkLanguage, markdown as markdownExt } from "@codemirror/lang-markdown";
import { foldNodeProp, LanguageDescription } from "@codemirror/language";
import type { Extension } from "@codemirror/state";
import { gfm } from "@k2b/ui/text-editor/model";
import { Emoji, Subscript, Superscript } from "@lezer/markdown";
import { codeLanguage, readShown } from "./_lib/read-shown";
import { sizedImageSyntax } from "./image-syntax";
import { bracketLinkSyntax, scriptLinkSyntax } from "./link-syntax";

const codeLanguages = [
  codeLanguage({
    name: "JavaScript",
    alias: ["js", "jsx", "ts", "tsx", "typescript"],
    load: async () => (await import("@codemirror/lang-javascript")).javascript({ jsx: true, typescript: true }),
  }),
  codeLanguage({
    name: "Python",
    alias: ["py"],
    load: async () => (await import("@codemirror/lang-python")).python(),
  }),
  codeLanguage({
    name: "SQL",
    load: async () => (await import("@codemirror/lang-sql")).sql(),
  }),
  codeLanguage({
    name: "HTML",
    alias: ["htm"],
    load: async () => {
      const { html } = await import("@codemirror/lang-html");
      return html();
    },
  }),
  codeLanguage({
    name: "CSS",
    load: async () => (await import("@codemirror/lang-css")).css(),
  }),
  codeLanguage({
    name: "JSON",
    load: async () => (await import("@codemirror/lang-json")).json(),
  }),
  codeLanguage({
    name: "Go",
    alias: ["golang"],
    load: async () => (await import("@codemirror/lang-go")).go(),
  }),
  codeLanguage({
    name: "Java",
    load: async () => (await import("@codemirror/lang-java")).java(),
  }),
  codeLanguage({
    name: "XML",
    alias: ["svg"],
    load: async () => (await import("@codemirror/lang-xml")).xml(),
  }),
  codeLanguage({
    name: "YAML",
    alias: ["yml"],
    load: async () => (await import("@codemirror/lang-yaml")).yaml(),
  }),
  codeLanguage({
    name: "Rust",
    alias: ["rs"],
    load: async () => (await import("@codemirror/lang-rust")).rust(),
  }),
  codeLanguage({
    name: "C++",
    alias: ["cpp", "c", "h", "hpp"],
    load: async () => (await import("@codemirror/lang-cpp")).cpp(),
  }),
  codeLanguage({
    name: "PHP",
    load: async () => (await import("@codemirror/lang-php")).php(),
  }),
];

/**
 * Loads the languages of the fenced blocks in `text`. A page drawn without a browser is drawn once, so its code would stay
 * plain while a language is still on its way.
 */
export const loadCodeLanguages = async (text: string): Promise<void> => {
  const names = new Set([...text.matchAll(/^[ \t>]*(?:`{3,}|~{3,})[ \t]*([^\s`]+)/gm)].map((match) => match[1]!));
  await Promise.allSettled([...names].map((name) => LanguageDescription.matchLanguageName(codeLanguages, name, true)?.load()));
};

/** What `markdownLanguage` of CodeMirror reads, with the tables of the pages that show the text. */
const language = [
  gfm,
  Subscript,
  Superscript,
  Emoji,
  { props: [foldNodeProp.add({ Table: (tree, state) => ({ from: state.doc.lineAt(tree.from).to, to: tree.to }) })] },
];

export const markdownExtension: () => Extension = () => [
  markdownExt({
    base: commonmarkLanguage,
    codeLanguages,
    extensions: [...language, sizedImageSyntax, bracketLinkSyntax, scriptLinkSyntax],
  }),
  readShown,
];
