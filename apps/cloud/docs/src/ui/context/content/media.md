# Media preview

`Lightbox` previews files and existing views in a pane or over the whole page. `VideoPlayer` plays one video with the browser's own controls. `PdfViewer` draws a single PDF without the tools of the `Lightbox`. `ZoomPanViewport` makes any content, such as a diagram, zoomable, pannable, and viewable fullscreen. The caller owns media access, URLs, and generation.

## Use media preview

Use [`Lightbox`](#lightbox) for attachments, stored files, and images in text. Put file commands in the viewer so they stay available in full screen. Cloud's `file-previews` check flags custom file dialogs. The same viewer can expand a chart or table that the page already shows.

Use the `Lightbox` for PDFs too, also in place on a page and for a document that a user action generates and [generates again](#preview-a-draft). Do not use `PdfViewer` in an application: people then find the same tools, keys, and error recovery for every file.

Use `VideoPlayer` wherever a stored video should play in place on the page. Use a normal download link when inline inspection is not part of the task.

Use `ZoomPanViewport` when content has detail that does not fit its box, such as a diagram, plan, or large SVG. Do not use it for photos that already open in a `Lightbox`, or for content that should scroll.

## Import

```tsx
import { Lightbox, type LightboxAction, type LightboxFact, type LightboxItem, type LightboxProps } from "@k2b/ui/v2";
import {
  type LightboxRenderers,
  lightboxRenderers,
  PdfThumbnails,
  type PdfThumbnailsProps,
  PdfViewer,
  type PdfViewerProps,
  type PdfViewerRequest,
  ThumbnailStrip,
  type ThumbnailStripItem,
  type ThumbnailStripProps,
  VideoPlayer,
  type VideoPlayerProps,
  ZoomPanViewport,
  type ZoomPanAction,
  type ZoomPanFullscreen,
  type ZoomPanViewportProps,
} from "@k2b/ui";
```

## Lightbox

Import the viewer and its props, item, fact, and action types from `@k2b/ui/v2`. When migrating from the package root, add the v2 stylesheet and choose `renderers` explicitly.

For pictures, PDFs, video, audio, spreadsheets, or an existing view, pass `renderers={null}`. Include the icons and the v2 styles in the page stylesheet.

```css
@import "@k2b/ui/icons/tabler.css";
@import "@k2b/ui/v2.css";
```

For text, Markdown, or code, pass `renderers={lightboxRenderers}` from `@k2b/ui`. Place the viewer inside `.k2b-ui`. In this case use the full stylesheet, which already includes the icons, alongside the v2 styles. Without the text renderer these files show their details and any download action.

```css
@import "@k2b/ui/global.css";
@import "@k2b/ui/v2.css";
```

**In a pane**, give the parent a height and set `embedded`. **Full screen** and **Restore size** keep the document mounted. Omit `onClose`. The viewer tracks the file index itself unless you supply `index` and `onIndexChange`.

```tsx
import { Lightbox, type LightboxProps } from "@k2b/ui/v2";

export function ReportPreview() {
  const preview = {
    embedded: true,
    items: [{ name: "Report.pdf", src: "/api/reports/42/pdf" }],
    initialFit: "page",
    initialPages: "closed",
    renderers: null,
  } satisfies LightboxProps;

  return (
    <div style={{ height: "70dvh" }}>
      <Lightbox {...preview} />
    </div>
  );
}
```

**In a column, panel, dialog, tab or unfolded result**, reserve the height before reading the file. Use `embedded compact` when the surrounding view names the file. The file fills the width with square corners. One strip below it holds the page, zoom, fit and rotation controls between two lines. Put an `arrows-maximize` button labelled **Open large preview** in the surrounding head. Use the same handler for `onOpen` on a fitted picture. Pass the PDF page from `onPageChange` as the large item's `page`. Escape and Close return focus to the opener. Thumbnails, chips and rows open the large viewer directly.

```tsx
<div class="details-file">
  <Lightbox embedded compact items={[file]} onOpen={openLarge} onPageChange={setPage} renderers={lightboxRenderers} />
</div>
```

**For an overlay**, mount the viewer when someone opens a file. Pass a zero-based `index`, update it in `onIndexChange`, and remove the viewer in `onClose`. The [attachment example](#example) keeps the last selection when the viewer closes.

The controls depend on the width of the viewer:

- **Over a window wider than 880 px** they float over the file as separate bars. At the top left are **Close** and the file name with the file list. At the top right are the search of a PDF, **Download**, **More actions**, and **Details**. At the bottom left are the page, zoom, fit, and rotation, or the sheet of a workbook, with the file strip beside them. An arrow at each side goes to the previous or next file. A PDF, a picture, or a text can pass below the bars. A table stands between them.
- **Over a window up to 880 px wide**, such as a phone, the name and the commands form one flat line, and the file strip is the only bar at the bottom. The page, zoom, fit, and rotation, or the sheets of a workbook, stand first in **More actions**. While someone scrolls a PDF, a small sign such as "2 / 3" shows the page.
- **In a pane**, `embedded` keeps one flat line of controls until someone chooses **Full screen**.

When the window changes its size, the file, page, zoom, rotation, search, and panel tab stay as they are. Every button names itself and its key in a tooltip.

Two fingers on a touch screen or a trackpad, and Ctrl or ⌘ with the mouse wheel, zoom a picture, a PDF or a text around the point under them; over any other part of the viewer they do nothing, and they never zoom the browser page.

Keep each `LightboxItem` object stable while switching files so the viewer can restore the reading position, zoom, and rotation. Give each item a `name`. If the name alone does not identify the format, supply `file` with its path, media type, and size.

| Source | What to provide |
| --- | --- |
| `src` | A URL for a picture, video, audio file, PDF, CSV, TSV, or XLSX file. A function can request a fresh URL on each attempt. |
| `load` | An async function returning `FileViewContent`. Use `utf8` for text or `base64` to preserve the original bytes of a PDF or spreadsheet. |
| `preview` | An async function returning a PDF `Blob`, for example after converting an office document. |
| `content` | A function returning a view the page already has. Mount the viewer inside the same context as the original view. |

Forward the loader's `AbortSignal` to `fetch`. Switching files, closing, and retrying cancel the previous request. A failed load offers **Try again**. If conversion fails, the viewer shows **Preview not possible**. Supply `open`, `downloadUrl`, or `onDownload` so people can still access the original.

Use the item's `actions` for commands such as **Save to Files**. Each action needs a label, a Tabler icon class such as `ti ti-download`, and an `onClick` handler. The **More actions** menu of the viewer lists them at any width, together with **Open in new tab** and **Print**. The menu closes when someone chooses an action, so confirm its result with a toast. Set `danger: true` on an action that destroys something, such as **Delete attachment**: it stands in red at the end of the menu, after a line. The viewer's `actions` callback returns an extra control such as **Select** in a file chooser.

With several files a strip at the bottom shows them in order. The arrow keys and a swipe wrap from the last file to the first. The arrows beside the file stop at both ends. The file name and the counter open the complete file list. A single file has no strip. The small pages of a PDF in the [panel](#panel) navigate within the current file. **Open in new tab** requests a fresh URL when `src` is a function. A video whose URL expires does the same and plays on where it stopped. If the browser refuses that, the video waits there paused, and its controls offer Play. Set `newTab: false` on a file that your server offers only as a download. Set `print: false` on a file that should have no **Print** command, such as a contract version with its own print command. The command then leaves the header and the menu, and for Ctrl+P or ⌘P the browser prints the page as it is. This only removes a command: a person who can see a file can still save or print it, so it does not replace a permission check. The name shows the item's `meta` as its hint, so keep facts there that people do not need at a glance. See the [Lightbox reference](/en/ui/v2/content#lightbox) for PDF sizing, scan limits, spreadsheet settings, and all props.

### Panel

One panel on the right shows what fits the file. It has the same width and place for every file, also while a file loads or after it failed.

| File | The panel shows |
| --- | --- |
| PDF with several pages | The tabs **Pages**, with small pictures of the pages, and **Details** |
| Workbook | The sheets with their number of rows |
| CSV, TSV | The delimiter, the encoding, and the view as a table or as text |
| Every file | Its kind, its size, and its pages, pixels, length, or rows and columns, and the facts you add |

The **Details** button at the top right and the key `i` open and close it. In a viewer wider than 1120 px it is open at first. Set `initialPages` to `"open"` or `"closed"` to change that. An `embedded` viewer starts with it closed. Once a person opens or closes it, that choice holds for all files until the viewer closes. In a viewer up to 880 px wide the same content comes from below. A `compact` viewer has no panel. When a CSV file does not read well, it offers the delimiter and the encoding above the table.

Add what your application knows about a file with `facts`, such as who changed it, when, and its folder. They stand before the facts of the viewer, in your order.

```tsx
const item: LightboxItem = {
  name: file.name,
  src: file.url,
  facts: [
    { label: `Changed on ${weekdayAndTime(file.changedAt)}`, value: formatDay(file.changedAt), place: "heading" },
    { label: "Changed by", value: file.author?.name, icon: "ti ti-pencil" },
    { label: "Project", value: () => <Text href={project.href}>{project.name}</Text>, icon: "ti ti-folder", place: "foot" },
  ],
};
```

- Write the values in the person's language and time zone, and pass only what this person may see. On a public page that is usually neither a name nor a folder.
- For a link, draw the value with [Text](/en/ui/v2/content/text) and its `href`.
- A fact without a `value` gets no line, so leave out what you do not know. A getter can supply a value that arrives later.
- `place: "heading"` puts a fact first: its value large, its label below it, and no icon. Use it for one value that people look for first, such as the day of the last change. While its value is on the way, the heading keeps its lines empty.
- `place: "foot"` puts a fact at the lower edge of the panel, below a line, outside what scrolls, with its icon and value. A screen reader also hears its label. Use it for where the file is. The tab **Pages** has no foot.
- One fact of a file can take each place. If two ask for one, the first stands there and the others stay rows, and development warns in the console. The viewer never guesses which fact is a date or a folder.
- When you show a picture made of the file, such as one from a preview service, add its ending to the name in `file.path`: `Plan.pdf.webp` for `Plan.pdf`. Pass the size of the file itself. The details then leave out the pixels of the picture.
- Do not repeat the kind, the size, or the number of pages. The viewer shows them itself.

### Preview a draft

Some documents are made again while people look at them, such as an invoice beside its form. Give every version a new item with the same `stateOf`, an identity of your own that no other file has. The shown version then stays until the new one is drawn, and the page, the place on it, the scale, and the rotation stay as they are.

```tsx
import { Lightbox, type LightboxItem } from "@k2b/ui/v2";
import { createMemo } from "solid-js";

export function InvoicePreview(props: { id: string; draft: string }) {
  const item = createMemo((): LightboxItem => {
    const body = props.draft;
    return {
      name: "Invoice.pdf",
      stateOf: `invoice:${props.id}`,
      src: async (signal) => {
        const response = await fetch("/api/invoices/preview", { method: "POST", body, signal });
        if (!response.ok) throw new Error("The preview failed");
        const address = URL.createObjectURL(await response.blob());
        // the viewer ends the signal when it no longer shows this version
        signal.addEventListener("abort", () => URL.revokeObjectURL(address), { once: true });
        return address;
      },
    };
  });

  return (
    <div style={{ height: "70dvh" }}>
      <Lightbox embedded items={[item()]} renderers={null} />
    </div>
  );
}
```

- Create a new item only when the document changes. Each new item starts a request. When the next item arrives, the signal of the older request stops it.
- If your page makes the document itself, for example after someone presses a button, pass the new item as soon as the work starts, not once the file is there. Its `src` waits for that work and rejects if it fails. Otherwise the viewer can show neither the wait nor the failure. To drop the new version, pass the item that still shows again. The viewer does not load it a second time.
- After 400 ms a thin line at the top edge shows that a newer version loads. If it fails, the error with **Try again** replaces the old pages. The next version shows at the old place again.
- If the new document is shorter, the viewer shows its last page. An open search stays open and searches the new text. The change waits until the text of all pages is read.
- Download, print, and **Open in new tab** always take the shown version. Give each item the `downloadUrl` or `onDownload` of its own version.
- Pictures, tables, and text also stay until the new version is there. Give each version of a picture its own address, because a browser may reuse the picture it already has. Video, audio, and `content` start again.
- `onShown` tells you which item stands in the viewer now, for example so that a second view can start with it. It names items of every kind, also one with `content`, and a file without a preview, which shows its details. It passes `undefined` when a version could not be shown. It also does so while another file or a version of another kind loads, because the old one is gone by then.
- Without `stateOf`, or with an empty one, a new item is another file, even with the same name and address. The next item in a list is always another file.

In Cloud, `createSmallViewer` follows the same rule, and its large view stays open. See [Preview files](/en/docs/platform/file-providers#preview-files).

## Thumbnail strip

`ThumbnailStrip` is a row of image thumbnails, 44 px high, for switching between images: the gallery uses it, and an image editor or a file preview can too. Each item has an `id`, a `name`, an optional `thumbnail` (a URL, or a function that renders the host's own thumbnail component), and an optional `dirty` flag that adds a dot for unsaved edits. `currentItem` names the shown image; it is ringed and scrolled into the middle. `onSelectItem` receives an id. `onAddItems` adds a "+" tile at the end.

The strip scrolls sideways and fades softly only on the side where more images follow. The current image is the strip's one tab stop. The arrow keys, Home, and End move focus between the images and the "+" tile without showing them; Enter or a click shows one. A host that uses the arrow keys itself, as the gallery does for the previous and next image, does not also receive them while the strip has focus.

The host decides where the strip sits, also on a phone, and its surface: over a picture, pass `class="k2b-overlay-surface"`.

```tsx
<ThumbnailStrip
  label="Images"
  class="k2b-overlay-surface"
  items={photos().map((photo) => ({ id: photo.id, name: photo.name, thumbnail: photo.thumbUrl, dirty: photo.edited }))}
  currentItem={current()}
  onSelectItem={setCurrent}
  onAddItems={pickPhotos}
/>
```

## PDF thumbnails

`PdfThumbnails` shows small pictures of a PDF's pages, drawn by pdf.js in the browser from its bytes. `size="sm"` (default) is a strip of 36 px pages beside a name, such as a file in a merge order. Use `size="md"` for a grid of numbered pages to choose from. `limit` shows at most that many pages and a quiet "+n" for the rest. With `selected` (zero-based indexes) and `onToggle`, every page is a toggle button that keeps the 2 px edge of every choice and shows a check once chosen. `onPages` reports the page count once the document opens. If the document cannot open or a page cannot be drawn, `onError` reports the failure and a message replaces the tiles.

Pass `data={null}` while the host still loads the bytes: placeholders hold the place. Every tile keeps its page's proportions as soon as the document opens, and pages draw one after another only when they come near the view, so nothing moves and a long document stays light. pdf.js loads with the first document.

```tsx
<PdfThumbnails data={blob()} title={file.name} limit={6} onPages={setPages} />
<PdfThumbnails data={blob()} title={file.name} size="md" selected={chosen()} onToggle={toggle} />
```

## Video

`VideoPlayer` shows the video from `src` with the browser's native controls: play and pause, seeking, volume, playback speed where the browser offers it, and fullscreen. It never transcodes; the browser decodes what it can. `label` names the video for assistive technology, usually its file name.

The frame's size never depends on the video. It takes the height its host gives it, and where the host leaves the height open, it keeps `ratio`, width divided by height, 16:9 by default. The picture fits inside the frame without cropping on the muted inset surface, so a 9:16 reel and a wide recording both show whole. Nothing moves while the video loads, reports its size, or fails. For a reel on a phone, give the player the screen's height, for example in a dialog that fills the screen.

The browser fetches the video by range while it plays and seeks. Serve `src` inline, with its video media type, and answer `Range` requests with `206 Partial Content`; Safari plays nothing from a server that ignores them. A cross-origin `src` needs CORS headers that expose `Content-Range`. Set `crossOrigin="anonymous"` for a signed URL on another origin, so the browser sends no credentials.

`src` may be `null` while the host still fetches the address, for example a signed URL: the frame shows a loading state at its final size. Without `poster`, the player shows the video's first frame before playback, also on iOS.

Pass `renew` when `src` can expire during playback, such as a short-lived lease. When playback fails, the player asks `renew` for a fresh address of the same video and continues at the same time and speed, playing if it was. It does so after every expiry, also across long pauses. If the browser refuses to play on, the video waits there paused, and its controls offer Play. The renewed address starts at that point through a media fragment, `#t=`, in place of any fragment it brings, so the video does not show its beginning again. A renewed address that fails before it shows that point, or within ten seconds after, ends in the fallback, because a video that cannot play there fails again at once. Issue renewed addresses that stay valid much longer, a minute or more. Changing `src` itself starts a different video from the beginning.

When the browser cannot play the video, for example because of its codec, the frame shows a localized notice with `fallbackAction`, typically a download link, and calls `onFallback`. A video whose picture the browser cannot decode falls back as well, even when its sound would play: an HEVC recording from an iPhone plays in Safari, but a browser without an HEVC decoder would otherwise play only its sound in an empty frame.

Pass `error` to show the host's own content in the frame instead of the video, for example an error with a retry when fetching the address failed. The frame keeps its size, so nothing moves when the error appears or the retry succeeds.

## PDF viewer

`PdfViewer` draws one PDF with a small pill for page and zoom. Applications preview PDFs with the [`Lightbox`](#lightbox). Pass the document in one of three ways:

- `data` as a `Blob` or `ArrayBuffer` when the page already holds the bytes; it shows at once.
- `data` as the address of a PDF on this site; the viewer fetches it with the page's cookies and stops the request when the viewer goes or the address changes.
- `request`, a function that resolves to a `Blob` or `Response`, for a document the server generates. With `autoLoad`, it runs as soon as the viewer shows; without it, the empty state offers one action, named by `loadLabel`, and the pill keeps that action as an icon to render again. `disabled` keeps the request from starting, for example while the form behind it is incomplete.

A failed `Response` becomes the error state with its JSON `message` or the HTTP status; a Blob with a declared type other than `application/pdf` is rejected. The caller owns authentication, request input, server-side rendering, and error wording; a request that should stop when its dialog closes takes the dialog's abort signal.

The viewer is one grey area with the surface radius. The pages, the empty, loading, and error states, and the pill all lie in it, so nothing around it moves while a document arrives. The area takes the height its host gives it, also a smaller one, grows in a flex column, and is 12.5rem tall where nothing sizes it. A long error scrolls inside the area from its top. Do not put the viewer into another card or frame: its ground is the frame.

A new `data` or `request` loads behind the shown pages. They stay, with their zoom, until the new document's first pages are drawn, and then change in one step, so a regenerated report never flashes the loading state. The same pages under the same `title` keep the scroll position; another document starts at its top. When the wait lasts longer than 400 ms, a thin line runs along the top edge of the area; it lies over the ground and moves nothing. Only the last document shows: a newer `data` or `request` drops one still loading. A failed reload replaces the pages with the error and its **Retry**, so an outdated document never stands beside an error; a document pdf.js cannot draw shows its state as on a first load.

The pages lie one below the other in one scroll area, as images drawn by pdf.js, with an invisible text layer over each page, so text can be selected, copied, and found with the browser's search. pdf.js draws the same way in every browser, also on iPad, where an embedded PDF in a frame shows only its first page. Only pages near the view are drawn, and at most 24 drawn pages stay in memory; the others keep their size, so the scroll bar is right from the start. Every page gets its text: near pages at once, the others one after another while the browser is idle, so its search finds text on any page without scrolling there first. Each text layer is built outside the page and added in one step, so even a dense, text-heavy document never blocks the page.

The view starts fitted to the width: every page as wide as the area, so a landscape page among portrait ones never scrolls sideways. A fitted page never grows past 100 %, so zooming the browser out does not enlarge it. A small pill at the bottom shows the current page as "1 / 6", then −, the percentage, and +, which zoom in steps from 25 % to 300 %, and one icon that returns to the fit. The controls are icons only, each with its name as tooltip and accessible name; the pressed fit is its blue icon without a fill. Ctrl or ⌘ with the mouse wheel, a trackpad pinch, and two fingers zoom freely around the pointer. The pill is solid, and the area keeps room below the pages, so the end of the last page always scrolls clear of it. `zoom={false}` leaves the page number and zoom controls out and always fits; the open and render-again icons stay. `page` shows a single page (zero-based).

Pass `fit="page"` where the viewer is a preview beside other content, such as a details panel: the whole first page shows in the area's height, narrower than the area and centred, above the pill, and the fit icon returns to that view. Reading views keep the default `fit="width"`.

Pass `open` to add "Open in new tab" at the end of the pill, for printing, forms, or the browser's own viewer. `open` alone opens a temporary copy of the shown document; it has no file name and does not survive a reload. Pass a stable same-origin address instead, one that returns the PDF with `Content-Disposition: inline`, and the tab opens that address, reloads it, and shows its file name. When the browser blocks the tab, a short alert says so and the document stays. A host that already offers open and download actions, such as a dialog header, leaves `open` out.

The viewer accepts up to 100 MiB, 2,000 pages, and 36 million pixels per source image. An A4 scan at 600 dpi fits. Each page uses a canvas of at most 16 million pixels and at most 4,096 pixels across, even at high zoom.

If the document exceeds a limit or pdf.js cannot draw it, the viewer shows "This PDF cannot be shown here" and calls `onError`. This also applies when a later page contains an image the viewer cannot decode. Pass `open` to offer the original PDF in a new tab. An on-demand request also offers another attempt.

The host's bundler copies the pdf.js engine, its worker, and two image decoder modules next to the app's chunks. The engine and worker load with the first document. The viewer loads the relevant decoder on demand for JPEG 2000, JBIG2, and CCITT fax images. It runs no scripts from the PDF and needs no external service.

```tsx
<PdfViewer data={blob} title="Rental agreement" />
<PdfViewer data={`/api/files/${id}/inline`} open={`/api/files/${id}/inline`} title={file.name} />
<PdfViewer request={renderPreview} loadLabel="Render preview" emptyText="Render the template to inspect it." disabled={!valid()} open title="Invoice" />
```

### Migrate from PdfPreview

`PdfPreview` is gone; `PdfViewer` takes its place with the same request, states, and lazy pdf.js:

- `<PdfPreview request={r} …/>` becomes `<PdfViewer request={r} title=… />`; `title` is now required, `autoLoad` and `emptyText` stay.
- `buttonLabel` becomes `loadLabel`, and `disabled={() => x}` becomes `disabled={x}`.
- `openHref` and the open action become `open`: `true` for the shown document, or the address.
- `children` with `actions` and `content`, `renderError`, `openButtonLabel`, and `onDownload` are gone. Place the viewer in your container, keep download in your own header, and let the viewer's error state show the reason with its retry.
- The browser's viewer in a frame no longer takes over when pdf.js cannot draw a document; pass `open` so people can open it in a new tab.

### In a dialog or pane

Put the viewer in a flex column that fills the remaining height, with explanatory text in `InlineGuidance` above it. The dialog header keeps the title and close; the viewer brings its own states and actions. Do not wrap it in another preview card.

## Zoomable content

`ZoomPanViewport` wraps its children in a focusable group named by `label`. The view always starts at fit, the untransformed layout, and zooms up to 8×. It applies one CSS transform, so SVG stays sharp and the content is never re-rendered. Zoom state is not persisted.

- The floating controls zoom in, zoom out, and reset. With `fullscreen`, a fourth control opens it.
- Ctrl or Cmd with the mouse wheel, and trackpad pinch, zoom toward the pointer. A plain wheel keeps scrolling the page. A two-finger pinch zooms on touch screens.
- Dragging pans only above fit, so clicks and text selection keep working at fit. A drag does not also click the content.
- Panning keeps the content on screen: content larger than the view covers it, smaller content stays inside it. The first child element is measured for this, so pass the diagram element itself.

Without a height, the viewport takes the height of its content. Give it a height to fit the content inside a fixed box. Content that should shrink into that box needs `max-width` and `max-height`; the stage sets both to `100%` on its direct children.

`controls="hover"` hides the controls until the pointer is over the viewport, it has focus, or it is zoomed in. Touch screens always show them. Use it where the content itself is the main interaction, such as an editor preview. With the default `visible`, the controls get their own band above the content.

`fullscreen` opens a dialog with `size: "full"`, the `title` as heading, a fresh copy of the content from `content()`, and the same controls at fit. Escape closes it and focus returns to the control or viewport that opened it. `actions` render as buttons below the view. Each button shows a pending state until a returned promise settles, so handle and report failures inside `onSelect`.

## API reference

Use the exported [`LightboxProps`](/en/ui/v2/content#lightbox) to check which controls a pane or overlay takes. Both require `items` and `renderers`.

```ts
type ThumbnailStripItem = { id: string; name: string; thumbnail?: string | (() => JSX.Element); dirty?: boolean };

type ThumbnailStripProps = {
  items: readonly ThumbnailStripItem[]; currentItem?: string; onSelectItem: (id: string) => void;
  onAddItems?: () => void; label: string; class?: string;
};

type PdfViewerRequest = () => Promise<Response | Blob>;

type PdfViewerProps = {
  title: string; data?: Blob | ArrayBuffer | string; request?: PdfViewerRequest; autoLoad?: boolean;
  disabled?: boolean; emptyText?: string; loadLabel?: string; open?: boolean | string;
  zoom?: boolean; fit?: "width" | "page"; page?: number;
  scale?: number; onReady?: (document: { pages: number }) => void; onPage?: (index: number) => void;
  onError?: (error: unknown) => void; class?: string;
};

type PdfThumbnailsProps = {
  data: Blob | ArrayBuffer | null; title: string; limit?: number; size?: "sm" | "md";
  selected?: ReadonlySet<number>; onToggle?: (index: number) => void;
  onPages?: (count: number) => void; onError?: (error: unknown) => void; class?: string;
};
```

```ts
type VideoPlayerProps = {
  src: string | null; label: string; poster?: string; ratio?: number;
  crossOrigin?: "anonymous" | "use-credentials"; renew?: () => Promise<string>;
  fallbackAction?: JSX.Element; error?: JSX.Element; onFallback?: () => void; class?: string;
};
```

```ts
type ZoomPanAction = { label: string; icon?: string; onSelect: () => void | Promise<void> };

type ZoomPanFullscreen = {
  title: string; content: () => JSX.Element; actions?: readonly ZoomPanAction[];
};

type ZoomPanViewportProps = {
  label: string; children: JSX.Element; fullscreen?: ZoomPanFullscreen;
  controls?: "visible" | "hover"; class?: string; style?: JSX.CSSProperties;
};
```

Omitted labels use localized defaults; without `autoLoad`, `request` runs only after the load action.

## Accessibility

The full-screen dialog takes its accessible name from the file. Focus moves to the preview and returns to the opener on close. Escape closes an overlay or restores an expanded pane. It first closes an open menu, and in a PDF then the search field or, in a narrow viewer, the panel. An embedded viewer handles keys only while the focus is inside it.

With focus on the preview, use the left and right arrow keys to switch files. Use `+` and `-` to zoom and `0` to return to actual size. For audio and video, the arrows seek and Space pauses or resumes the recording. `i` opens and closes the panel with the details. In the small pages of a PDF, the arrow keys, Home and End go through its pages. Use the file strip to switch files during playback. Text fields keep their editing keys.

`PdfViewer` names its page area with `title`. The pill's icons carry their names as tooltips and accessible names; the state actions are native buttons named by their visible labels. Keep `loadLabel` specific when several documents appear on one page. The loading state is a polite status and the error state an alert; when a document turns out not to be drawable, the viewer announces that politely. While a new document loads behind the shown pages, the viewer carries `aria-busy="true"`; the top line is decorative. While a placeholder shows, the viewer itself holds keyboard focus that would otherwise drop; once the first page is drawn, focus moves on to the pages.

`VideoPlayer` names its video with `label`. The browser's controls bring their own labels and keyboard support. With focus on the video, the player adds the same keys in every engine: Space and `K` play and pause, the left and right arrows seek five seconds, `M` mutes, and `F` opens fullscreen. Focus draws its ring around the frame. The loading state is a polite status. The fallback is an alert that names the problem and offers its action; when it replaces the focused video, focus moves to that action, or to the frame when there is none.

`ZoomPanViewport` is a focusable group with the caller's `label` and a localized description of its keys. With focus on the viewport, `+` and `-` zoom, `0` resets, `F` opens fullscreen, and arrow keys pan when zoomed in. At fit, arrow keys keep scrolling the page. Every control has a localized label and a tooltip with its key. Motion is off under `prefers-reduced-motion`.

## Runtime

`Lightbox` loads its frame in the browser after mounting. An embedded preview starts in the page. Only the full-screen view opens a modal dialog.

`PdfViewer` renders its loading or empty state on the server and loads in the browser; a late response after unmount shows nothing. Only "Open in new tab" with `open` alone creates a temporary object URL, which it revokes after a minute.

The server may render their initial markup, but modal behavior, network requests, Blob URLs, and navigation controls run in the browser.

`VideoPlayer` renders its frame and video element on the server, so the frame holds its size before mount. Renewal, the keys, and the fallback require browser code.

`ZoomPanViewport` renders at fit on the server; zoom, pan, and fullscreen require browser code. Mounting it in a separate Solid root, for example inside an editor widget, is supported: it falls back to the document locale.

## Example

This attachment viewer opens a picture or a Markdown file. Include both stylesheets from the [text preview setup](#lightbox). The component keeps its items and current file index when the overlay closes.

```tsx
import { createSignal, Show } from "solid-js";
import { Button, lightboxRenderers } from "@k2b/ui";
import { Lightbox, type LightboxItem } from "@k2b/ui/v2";

export function Attachments() {
  const [open, setOpen] = createSignal(false);
  const [index, setIndex] = createSignal(0);
  const items: LightboxItem[] = [
    { name: "Cover.png", src: "/api/files/cover/preview", downloadUrl: "/api/files/cover/download" },
    {
      name: "Notes.md",
      async load(signal) {
        const response = await fetch("/api/files/notes", { signal });
        if (!response.ok) throw new Error("Could not load notes");
        return { encoding: "utf8", content: await response.text(), mediaType: "text/markdown" };
      },
    },
  ];

  return (
    <div class="k2b-ui">
      <Button onClick={() => setOpen(true)}>Preview attachments</Button>
      <Show when={open()}>
        <Lightbox
          items={items}
          index={index()}
          onIndexChange={setIndex}
          onClose={() => setOpen(false)}
          renderers={lightboxRenderers}
        />
      </Show>
    </div>
  );
}
```

```tsx
<PanelDialog.Body scrollFade={false}>
  <VideoPlayer
    src={leaseUrl()}
    label={file.name}
    crossOrigin="anonymous"
    renew={async () => (await issueLease(file.path)).url}
    fallbackAction={<a href={downloadUrl} download={file.name}>Download</a>}
    error={leaseFailed() ? <Placeholder state="error" description="Could not load the video." action={retry} /> : undefined}
  />
</PanelDialog.Body>
```

```tsx
<ZoomPanViewport
  label="Diagram"
  fullscreen={{
    title: "Release plan",
    content: () => <img src={diagramUrl} alt="Release plan diagram" />,
    actions: [{ label: "Download SVG", icon: "ti ti-download", onSelect: () => downloadSvg() }],
  }}
>
  <img src={diagramUrl} alt="Release plan diagram" />
</ZoomPanViewport>
```

```tsx
<PanelDialog>
  <PanelDialog.Header title="Report preview" close={close} />
  <PanelDialog.Body scrollFade={false}>
    <div style={{ height: "70dvh" }}>
      <Lightbox embedded compact items={[{ name: "Report.pdf", src: "/api/reports/42/pdf" }]} renderers={null} />
    </div>
  </PanelDialog.Body>
</PanelDialog>
```
