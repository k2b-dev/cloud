# Markdown content

`MarkdownView` renders Markdown safely by default with shared prose styles. `MarkdownEditor` owns interactive Markdown editing. The caller owns the Markdown source and persistence.

## Use Markdown content

Use `MarkdownView` for notes, descriptions, comments, help, and generated content whose source is Markdown.

Use `MarkdownEditor` when the same surface also edits Markdown. Use the [MarkdownEditor reference](/en/ui/input/markdown-editor) for its completion, save, and input API.

## Import

```tsx
import { MarkdownEditor, MarkdownView, renderSafeMarkdown } from "@k2b/ui";
```

Renderers with their own Markdown pipeline import the info-block and link
helpers:

```ts
import {
  findMarkdownInfoBlocks,
  MARKDOWN_CALLOUT_CLASSES,
  markdownInfoBlocks,
  markdownTokenizer,
  renderMarkdownInfoBlock,
  scanMarkdownInfoBlock,
} from "@k2b/ui";
import { markdownLinkReference, markStandaloneLinks, renderMarkdownLink } from "@k2b/ui";
```

## Render Markdown

Pass untrusted Markdown directly:

```tsx
<MarkdownView markdown={markdownSource} />
```

Raw HTML and unsafe URL protocols are escaped. If an application already has
sanitized, trusted HTML, cross the boundary explicitly with
`trustedHtml={html}`. Never pass user-controlled HTML through that property.
A text that cannot be read as Markdown is shown as it was written.

Use `renderSafeMarkdown(markdownSource)` only when a non-component boundary
needs the same escaped HTML output. `MarkdownView` remains the normal UI API.

### Control resource loading and navigation

For isolated or offline content, set `allowImages={false}` to render image alt
text without requesting the image resource. Images remain enabled by default.
An optional `linkProtocols` allowlist contains protocol names including the
colon, such as `["https:", "http:", "mailto:"]`; relative links are checked
against HTTPS. `linkTarget="_blank"` adds `rel="noopener noreferrer"`.
These options also work with `renderSafeMarkdown(source, options)`. They apply
to Markdown rendering only; `trustedHtml` already crosses an explicit trust
boundary and bypasses the renderer.

`NoticeCard` and Markdown callouts keep their own inner spacing. They sit one
paragraph apart from the surrounding prose; ordinary Markdown paragraphs
retain the standard prose spacing.

### Info blocks

Markdown callouts show a light tint and a decorative type icon. The icon and
title use the tone colour; body text stays neutral. The
[`NoticeCard`](/en/ui/feedback/blocks) component keeps its calm look with
neutral text and no icon. Callout icons are inline SVG, so they print without
an icon font.

Write a block as a quote whose first line starts with a word in `[!…]`, as on
GitHub and in Obsidian. Any word works:

```md
> [!warning] Before deleting
> Export the data first. **Deleting cannot be undone.**

> [!recipe] Pancakes
> Mix flour, milk, and eggs.
```

| Word | Icon | Colour | Shows its name without a title |
| --- | --- | --- | --- |
| `note`, `info`, `success`, `warning`, `danger` | one each | gray, blue, green, amber, red | No |
| `tip` | light bulb | green | Yes |
| `important` | message with an exclamation mark | violet | Yes |
| `caution` | octagon with an exclamation mark | red | Yes |
| any other word | bookmark | gray | Yes |

- A word has up to 60 characters: letters and digits of any language, spaces,
  `-`, and `_`. It starts with a letter or a digit. Letter case makes no
  difference.
- The rest of the line is an optional plain-text title, after a space. The
  title is the visible heading. Without a title, `tip`, `important`, and
  `caution` show their name in the render locale, such as "Tip" or German
  "Tipp", and any other word shows itself. For the first five words, only
  screen readers hear the name; sighted readers see the icon and tint only.
  Add a title when the word matters.
- What follows a `|` behind the word, such as `[!info|50]`, and a `+` or `-`
  behind the brackets are not part of the word. They stay in the source, do
  not show, and change nothing.
- The block goes as far as the quote. Two blocks need a blank line between
  them.
- Every other quote stays a quote, such as one that starts with a link
  `[!word](…)` or a linked picture.

The older form with `:::` knows only the first five words. It looks the same
and stays readable, so stored text needs no change:

```md
:::warning Before deleting
Export the data first. **Deleting cannot be undone.**
:::
```

- The opening line holds `:::`, the type in any letter case, and an optional
  plain-text title.
- The block ends at a line holding only `:::`, indented no deeper than the
  opener. A `:::` inside code, a list, a quote, or an HTML block does not end
  it.

For both forms:

- The body is ordinary Markdown with the same escaping and link rules as the
  rest of the view. Raw HTML stays text.
- Blocks work at the top level of a document. Inside a list, a quote, or
  another block, the text stays as written. So does a `:::` block without its
  closing line.

This grammar and markup are one implementation: `MarkdownView` and every
renderer built on the exports below produce the same blocks. A renderer may be
stricter about one case and mark a block without its closing line as invalid,
so the author sees what to fix.

Our own rule for the signs of lists and quotes reads the same text as the one
in the new version. It is part of `markdownInfoBlocks`; a renderer without info
blocks calls `marked.setOptions({ tokenizer: markdownTokenizer() })` on its own
instance.

A renderer with its own `marked` instance adds `markdownInfoBlocks({ locale })`;
its body still runs through that instance's renderer and sanitizer. Locales
that share a UI message catalog get the same extension object, so a server
that caches one `marked` instance per extension keeps a bounded cache whatever
locale a request sends. A renderer that scans source lines itself uses
`scanMarkdownInfoBlock(source)` for the block's type, word, title, body, and
extent, and `renderMarkdownInfoBlock({ type, word, title, bodyHtml, locale })`
for the markup. Pass `word` on: it decides the look of a quote's block, whose
`type` is `note` for every word beyond the five. `findMarkdownInfoBlocks(source)`
returns every block of a whole document with its offset `from`; use it when only
the document can tell whether a quote stands at the top level. Both accept any
line endings; `from` and `length` count the source as given, and `body` uses
`\n` and has no `>`. In `body`, a line of a quote that had no `>` may stand
further right, so that it stays text; a view that shows the lines as written
takes such a line from the source. `bodyHtml` crosses a trust boundary: the
caller sanitizes it. `renderSafeMarkdown(source, { locale })` names untitled blocks
in that locale; `MarkdownView` passes the inherited render locale.

`MARKDOWN_CALLOUT_CLASSES` exports `root: "k2b-callout"` and
`icon: "k2b-callout__icon"`. The root also uses `NOTICE_CARD_CLASSES.root`;
the title and body use its title and body classes. Hosts with their own
sanitizer keep `svg` only when its class is exactly `k2b-callout__icon`,
replace its attributes with `MARKDOWN_CALLOUT_ICON_ATTRIBUTES`, and keep only
`path` children with only `d`, dropping other children and text; all other
SVG tags and paths are discarded while ordinary content survives.

Prose stays flat on the surrounding surface. Links follow
[Links and references](#links-and-references). Inline code and fenced code blocks are text on a light fill
without a frame; quotes are marked by a rule at their start edge. Inside a
tinted group such as a dialog section, code fills follow
`--k2b-field-surface`, so they stay visible. Any other tinted host sets
`--k2b-field-surface` to its base surface, as dialog groups do.
Long words and URLs wrap instead of widening the page.

### Links and references

Every rendered link is one of two kinds, and the link destination decides
which:

- A **reference** points to content of the host: any relative URL that stays
  on the host. `#anchor` is a heading of the same document; a relative URL
  whose last path segment has a file extension is a file; any other relative
  URL is a page. A reference is
  a calm pill: a neutral fill, the text in the prose colour, and an icon whose
  colour names the type. PDFs are red, images violet, design files orange,
  notes blue-gray, headings and pages gray, and tasks green. Any other file
  shows the icon of its file family in the muted text colour.
- A **web link** (an absolute URL, or a relative one that a browser resolves
  to another host, such as `//host` or `/\host`) is prose text with a thin
  underline in the link accent, then the host it leads to in a quieter
  colour and a small ↗. The host is also part of the link's accessible name,
  so words from a model or another person never pass as one of Cloud's own
  actions. Link text that is the address itself shows no second host. A
  **mail link** (`mailto:`, `tel:`) has neither host nor arrow.

A link around an image is the image: a plain anchor without pill or arrow,
named by the image's alternative text.

A reference's accessible name starts with its type in the render locale, as
in "PDF: Brand-2026.pdf" or "Heading: Accent colour". The type names are
PDF, Image, Design file, File, Note, Heading, Task, and Page.

Hover darkens only a pill's fill and strengthens only a web link's underline;
keyboard focus draws the shared focus outline. No state changes font weight,
padding, or borders, so no text moves. A long name wraps inside its pill,
which repeats its padding and rounded corners on every line. In forced-colour
modes, where the fill disappears, pills are underlined.

The link accent is the optional host hook `--k2b-link-accent`; it defaults to
`--k2b-action`. The reference colours are the tokens `--k2b-reference-surface`,
`--k2b-reference-surface-hover`, `--k2b-reference-pdf`, `--k2b-reference-image`,
`--k2b-reference-design`, `--k2b-reference-note`, `--k2b-reference-heading`,
and `--k2b-reference-task`, with light and dark values. On the default
surfaces, pill text, muted labels, and sizes keep at least 4.5:1 and icons at
least 3:1, also on the hover fill.

A renderer that knows more about a link than its URL renders it with
`renderMarkdownLink({ href, html, reference, standalone, locale })`. The
`reference` names the kind (`file`, `note`, `heading`, `task`, or `page`) and
optionally the file's name, which decides its type, a formatted `size`, and
for a heading in another document that document's title, shown first as
"Notes › Heading". A file shows its size only when the link stands alone on
its line, as in a list of files; `markStandaloneLinks(token, set)` marks those
links from `walkTokens` of a renderer with GFM line breaks. Without a
`reference`, the helper renders a web or mail link. `markdownLinkReference(href)`
is the classification `MarkdownView` uses. URL classification never yields a
task: the `task` kind exists for renderers that know a link points to a task,
and no built-in renderer produces it yet, so a link to a Spaces item renders as
a page. `html` crosses a trust boundary:
the caller sanitizes it, and a sanitizer keeps the `class`, `aria-label`,
`data-reference`, and `data-link` attributes.

A renderer that builds the pill element itself, such as an editor widget,
reuses the same parts: `markdownReferenceType(reference, text)` gives the
type, `markdownReferenceIcon(type, fileName)` its Tabler glyph, and
`markdownReferenceTypeLabel(type, locale)` the localized type name that
starts the accessible name.

### Highlight known inline tokens

Pass exact `inlineTokens` when an authoring preview needs to distinguish known
variables or placeholders from ordinary prose:

```tsx
<MarkdownView markdown="Hello @auth.name" inlineTokens={["@auth.name"]} />
```

The safe renderer decorates matching standalone text tokens while parsing the
Markdown. It does not rewrite rendered HTML, inline code, code blocks, link
destinations, or trusted HTML. Callers must provide the complete allowlist;
unknown text stays ordinary Markdown. Use
`renderSafeMarkdown(source, { inlineTokens })` at non-component boundaries.

The component does not impose a reading width. The parent owns width, scrolling, and surrounding layout. A `FileView` with `variant="plain"` caps Markdown at a reading measure of 72 characters.

Set `headingScale` to `"compact"`, `"normal"`, or `"large"`. Compact mode uses smaller headings and tighter paragraph spacing for embedded content such as comments and dialogs. Normal is the default prose hierarchy, and large gives standalone pages a stronger hierarchy. The scale changes presentation only; Markdown heading levels remain intact. Use `class` for other context-specific text sizing.

## Editing and preview

Keep the Markdown string as the source of truth and pass the same value to the
editor and preview. Saving still belongs to the parent mutation or form.

## Accessibility

Rendered Markdown must preserve a useful heading order and descriptive link text. Do not use `headingScale` to repair an incorrect document structure.

Give standalone editors an `aria-label` when no visible label references them.
Preview and edit modes need visible names when both are present.

## Runtime

`MarkdownView` is server-renderable and needs no browser code for ordinary Markdown.
Optional client enhancements belong to the host's browser code.

`MarkdownEditor` and a reactive live preview require browser code. The initial preview can still be rendered on the server from the initial Markdown value.

## Example

```tsx
const [source, setSource] = createSignal("# Release notes");

<div class="app-markdown-split">
  <MarkdownEditor
    value={source()}
    onValueChange={setSource}
    aria-label="Release notes Markdown"
    fill
  />

  <section aria-label="Release notes preview">
    <MarkdownView markdown={source()} />
  </section>
</div>;
```

## Tables

Markdown tables omit the header row when all header cells are blank. Partially
filled headers stay visible. Tables are hairlines on the reading surface: no
frame or fill, a stronger line under the header, and a fine line between rows,
so a cell that wraps still belongs to one row. The text of the first and last
columns lines up with the surrounding prose. Header cells align with their
column: at the start by default, or with the column's GFM alignment (`:-:`,
`--:`). Body cells use tabular figures, so numbers line up. Inline formatting
is preserved.

This hairline style belongs to documents: Notebooks pages, Fibel pages,
and mail bodies. In a Cloud chat or Assistant answer, a table is a data result,
so a Markdown table there takes the look of the view table beside it: a framed
island with the grey header band, a line under every row, lighter column lines,
and the compact cell padding of `DataTable`.

The table reaches 0.5rem past the prose on both sides, and every cell pads its
text by 0.5rem, so columns sit 1rem apart. The lines therefore run 0.5rem past
the outer text. Cloud's Markdown tables use the same geometry for their hover:
a row's fill and a column's band are exactly as wide as the lines and reach
0.5rem past the text on every side. Wide tables scroll within a
keyboard-focusable container, including that extra 0.5rem. Its focus ring sits
inside its edge, in the space beside the text.

A table at the start of the content keeps the 0.5rem above its header, so its
header text starts that much lower than a paragraph would.

A host that scrolls or clips its content needs at least 0.5rem of inline
padding around a Markdown table. Without it, a scrolling host scrolls sideways
by that amount, and a clipping host cuts the line ends. If the host is flush
with its surroundings, pair the padding with an equal negative margin, so the
text stays in place. The bodies of `prompts` dialogs, `FileView` previews and
excerpts of a document, and the clamp of a collapsed `MessageRow` already do
this.
