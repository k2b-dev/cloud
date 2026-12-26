/**
 * The editor writes its styles into the page when it starts. The early view stands in the page before that, so it has the
 * same rules in the app's stylesheet (`styles/note-early-view.css`), under names that a server and a stylesheet share.
 * `early-view-styles.test.ts` writes that file and fails when it no longer matches the editor.
 */
import { highlightingFor } from "@codemirror/language";
import { EditorState, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import type { Tag } from "@lezer/highlight";
import { editor } from "../../../lib/editor";

const themes = {
  light: EditorState.create({ extensions: editor.customLightInit() }),
  dark: EditorState.create({ extensions: editor.customDarkInit() }),
};

const rulesOf = (state: EditorState) => state.facet(EditorView.styleModule).map((module) => module.getRules().split("\n").filter(Boolean));
const LONE_CLASS = /^\.(ͼ[\w$]+) \{/;
/** A highlight style names one class a rule; every other module begins its rules with the editor's own class. */
const isHighlight = (rules: string[]) => rules.length > 1 && rules.every((rule) => LONE_CLASS.test(rule));

/** The generated class names of a theme's syntax colors, each with its stable name. */
const stableNames = (theme: keyof typeof themes) =>
  new Map(
    rulesOf(themes[theme])
      .filter(isHighlight)
      .flat()
      .map((rule, index) => [LONE_CLASS.exec(rule)![1]!, `nb-${theme[0]}${index}`]),
  );
const names = { light: stableNames("light"), dark: stableNames("dark") };

/** The classes of a syntax tag in both themes: the page is drawn before the person's theme is known. */
export const earlyViewClasses = (tags: readonly Tag[]): string | null => {
  const classes = new Set(
    (["light", "dark"] as const).flatMap((theme) =>
      (highlightingFor(themes[theme], tags) ?? "")
        .split(" ")
        .filter(Boolean)
        .map((name) => names[theme].get(name) ?? name),
    ),
  );
  return classes.size ? [...classes].join(" ") : null;
};

/** Boxes the stylesheet draws itself: the scroller, the column, a line, and what the early view never shows. */
const OWN_BOX =
  /^\.(?:cm-(?:editor|scroller|content|line|focused|gutters?|gutterElement|lineNumbers|cursor|selection|activeLine|tooltip|panel|foldPlaceholder|foldGutter|lineWrapping|search|completion|button|textfield)[\w-]*)/;

const LIGHT = ":where(:root:not(.dark))";
const DARK = ":where(.dark)";
const scopes = { light: LIGHT, dark: DARK };
/** The classes CodeMirror gives a light and a dark editor: its base themes name them in their selectors. */
const [lightClass, darkClass] = rulesOf(
  EditorState.create({ extensions: EditorView.baseTheme({ "&light .early": { color: "red" }, "&dark .early": { color: "red" } }) }),
)
  .flat()
  .map((rule) => /^\.(ͼ[\w$]+)/.exec(rule)![1]!);

/** One rule of an editor theme for the early view, or none where it draws a box of its own. */
const earlyRule = (rule: string, scope: string): string[] => {
  // `@media (…) {.ͼ1 .a {…} .ͼ1 .b {…}}` holds rules of its own.
  const [, at, inside] = /^(@[^{]*\{)(.*)\}$/s.exec(rule) ?? [];
  if (at && inside) {
    const rules = (inside.match(/[^{}]+\{[^{}]*\}/g) ?? []).flatMap((inner) => earlyRule(inner.trim(), scope));
    return rules.length ? [`${at}${rules.join(" ")}}`] : [];
  }
  // `.ͼ5 .cm-image-widget {…}`
  const selector = rule.slice(0, rule.indexOf("{"));
  const targets = selector.split(",").map((part) => /^\s*\.(ͼ[\w$]+)\s+(.*?)\s*$/.exec(part));
  // A rule without a target is for the whole editor.
  if (targets.some((target) => !target?.[2] || OWN_BOX.test(target[2]) || target[2].startsWith("&"))) return [];
  const drawn = targets.map((target) => {
    const theme = target![1] === lightClass ? LIGHT : target![1] === darkClass ? DARK : scope;
    return `${theme && `${theme} `}.notebook-note-preview__content ${target![2]}`;
  });
  return [`${drawn.join(", ")} ${rule.slice(selector.length)}`];
};

/** The stylesheet of the early view for the extensions that draw it. */
export const earlyViewStyles = (extensions: Extension): string => {
  const drawing = rulesOf(EditorState.create({ extensions }))
    .reverse()
    .flat()
    .flatMap((rule) => earlyRule(rule, ""));
  const themed = (["light", "dark"] as const).flatMap((theme) => {
    const rules = rulesOf(themes[theme]).reverse();
    return [
      ...rules
        .filter((module) => !isHighlight(module))
        .flat()
        .flatMap((rule) => earlyRule(rule, scopes[theme])),
      ...rules
        .filter(isHighlight)
        .flat()
        .map((rule) => rule.replace(LONE_CLASS, (_match, name: string) => `${scopes[theme]} .${names[theme].get(name)} {`)),
    ];
  });
  return [...new Set([...themed, ...drawing])].join("\n");
};
