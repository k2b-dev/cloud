# Browser utilities

Import from `@k2b/stdlib/browser`. Run DOM and storage calls in the browser.
Handle denied permissions and unavailable APIs. Both ZIP and image callbacks
use the local `Progress` shape below. `percent` is a fraction from 0 to 1.

Clipboard, notifications, OPFS and `kvStore` require a secure context. Check
`navigator.storage.getDirectory` before using OPFS.

## Files and archives

Import `files` or the individual functions with the same names.
`OPFS` is also available as `files.OPFS`.

```text
files.downloadFileFromContent: (content: string | Uint8Array | ArrayBuffer | Blob, filename: string, mimeType?: string) => void
files.createZip: (files: ZipFile[], options?: { compressionLevel?: number; onProgress?: (progress: Progress) => void }) => Promise<Uint8Array>
files.extractZip: (data: Uint8Array, options?: { onProgress?: (progress: Progress) => void; maxEntries?: number; maxBytes?: number }) => Promise<{ filename: string; data: Uint8Array }[]>
files.downloadAsZip: (files: ZipFile[], zipFilename?: string, options?: { compressionLevel?: number; onProgress?: (progress: Progress) => void }) => Promise<void>
files.createDownloadLink: (content: BlobPart, filename: string, mimeType?: string, linkText?: string, className?: string) => HTMLAnchorElement
files.showFileDialog: (conf: { accept?: string; multiple?: false }) => Promise<File>
files.showFileDialog: (conf: { accept?: string; multiple: true }) => Promise<File[]>
files.showFolderDialog: (accept?: string) => Promise<File[]>
files.path: (strings: TemplateStringsArray, ...values: unknown[]) => string
files.mimeTypesToAccept: (mimeTypes: string) => string
files.checkMimeType: (fileOrType: File | string, accept: string) => boolean
files.compress: (data: Uint8Array) => Promise<Uint8Array>
files.decompress: (data: Uint8Array) => Promise<Uint8Array>
files.OPFS.getDirHandle: (segments: string[], create?: boolean) => Promise<FileSystemDirectoryHandle>
files.OPFS.write: (name: string, data: Uint8Array) => Promise<void>
files.OPFS.read: (name: string) => Promise<Uint8Array | undefined>
files.OPFS.delete: (name: string) => Promise<void>
files.OPFS.ls: (dirPath?: string) => Promise<string[]>
files.getMimeType: (filenameOrExt: string) => string | null
files.getExtension: (mimeType: string) => string | null
```

```text
type Progress = { current: number; total: number; percent: number };
type ZipSource = string | Blob | ArrayBuffer | Uint8Array;
type ZipFile = {
  filename: string;
  source: ZipSource;
  mimeType?: string;
};
```

- Use `files.showFileDialog({})` for one file and `{ multiple: true }` for an array.
  Cancellation and empty selections reject. Treat MIME checks as selection hints.
  Validate content on the server. `files.path` is a tagged template. It sanitizes
  interpolated segments and adds short hashes. Keep literal path parts trusted.
- Downloads default to `text/plain`. Generated links default to `Download` and
  `hover-text`. Their object URLs expire after 60 seconds or 100 ms after a click.
- ZIP creation stores or deflates each file, whichever is smaller.
  `compressionLevel` is accepted but unused. No ZIP64. The download name defaults
  to `download.zip`. Extraction accepts stored and deflated entries and defaults
  to 65535 entries and 256 MiB total output. Limits apply before and after each
  inflate. Validate extracted names before writing. `compress` and `decompress` use gzip.
- OPFS paths use slashes. `getDirHandle` defaults to `create: false`. `write` creates
  parents and overwrites existing files. `read` returns undefined for `NotFoundError`
  and propagates other failures. `delete` recursively removes directories and their
  contents. Verify the target first. `ls` defaults to the root, sorts names and appends
  `/` to directories. It returns `[]` on failure, so an empty result alone does not
  establish that the directory is empty.

```ts
import { files } from "@k2b/stdlib/browser";

const archive = await files.createZip([{ filename: "note.txt", source: "Hello" }]);
const entries = await files.extractZip(archive, { maxEntries: 1, maxBytes: 1024 });
```

## Images

`img` aliases `images`. Only `ImgData` is an exported image type.
The other names here describe local types.

```text
images.create: (source: Source) => Promise<ImgData>
images.batch: <T>(sources: Source[], transform: (data: Promise<ImgData>) => Promise<T>, opts?: { onProgress?: (progress: Progress) => void }) => Promise<T[]>
images.resize: (width?: number, height?: number, fit?: Fit, letterboxColor?: string) => Transform
images.crop: (x: number, y: number, w: number, h: number) => Transform
images.filter: (filterStr: string) => Transform
images.rotate: (deg: 90 | 180 | 270) => Transform
images.flip: (horizontal?: boolean, vertical?: boolean) => Transform
images.apply: (fn: (ctx: CanvasRenderingContext2D, canvas: HTMLCanvasElement) => void) => Transform
images.toBlob: (format?: Format, quality?: number) => Transform<Blob>
images.toBase64: (format?: Format, quality?: number) => Transform<string>
images.toFile: (name: string, format?: Format, quality?: number) => Transform<File>
images.toCanvas: (data: ImgData | Promise<ImgData>) => Promise<HTMLCanvasElement>
images.filters.blur: (px: number) => string
images.filters.brightness: (v: number) => string
images.filters.contrast: (v: number) => string
images.filters.saturate: (v: number) => string
images.filters.hue: (deg: number) => string
images.presets.avatar: (src: Source, size?: number, quality?: number, fmt?: Format) => Promise<string>
images.presets.thumbnail: (src: Source, maxSize?: number, letterboxColor?: string, fmt?: Format) => Promise<string>
```

```text
type ImgData = Readonly<{
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
}>;
type Fit = "cover" | "contain" | "fill";
type Format = "jpeg" | "webp" | "png";
type Source = File | Blob | HTMLImageElement | HTMLCanvasElement | string;
type Transform<T = ImgData> = (data: ImgData | Promise<ImgData>) => Promise<T>;
```

`create` loads the source.
URL sources load with `crossOrigin: "anonymous"` and need appropriate cross-origin
response headers. Blob and File object URLs are revoked automatically after loading.
Chain transforms with `then`. `toCanvas` consumes data
directly. `batch` runs sequentially and passes a promise to the transform.
Image dimensions are pixels. Use positive finite sizes. With one dimension
`resize` preserves the aspect ratio. With both, `fill` stretches by default,
`cover` crops and `contain` pads with `#000` by default. Flip defaults to horizontal.

`images.filters.vintage`, `images.filters.grayscale`, `images.filters.dramatic` and
`images.filters.soft` are CSS strings. The filter functions also produce strings.
Output defaults to WebP at quality 0.9. `toBase64` returns a data URL.
Avatar defaults to 512 px and quality 0.8. Thumbnail defaults to a 300 px
square with black padding and uses quality 0.8. Both default to WebP.

```ts
import { images } from "@k2b/stdlib/browser";

function thumbnails(files: File[]) {
  return images.batch(files, source => source
    .then(images.resize(300, 300, "cover"))
    .then(images.toBlob("webp", 0.8)));
}
```

## Persistent key-value storage

`kvStore` uses OPFS. Its methods except `delete` and `clear` are also named exports.
Use prefixes to separate records. `clear` affects the whole store.

```text
kvStore.set: (key: string, value: unknown) => Promise<void>
kvStore.get: <T = unknown>(key: string) => Promise<T | undefined>
kvStore.setBytes: (key: string, data: Uint8Array) => Promise<void>
kvStore.getBytes: (key: string) => Promise<Uint8Array | undefined>
kvStore.has: (key: string) => Promise<boolean>
kvStore.keys: (prefix?: string) => Promise<string[]>
kvStore.meta: (key: string) => Promise<KVEntryMeta | undefined>
kvStore.size: () => Promise<number>
kvStore.delete: (key: string) => Promise<void>
kvStore.clear: () => Promise<void>
kvStore.watch: (callback: (event: KVEvent) => void, prefix?: string) => (() => void)
kvStore.destroy: () => void
```

```text
type KVEntryMeta = {
  key: string;
  size: number;
  timestamp: number;
  type: "json" | "bin";
};
type KVEvent = {
  type: "set" | "delete" | "clear";
  key: string;
};
```

- Match `set` with `get` and `setBytes` with `getBytes`. A missing key or
  wrong storage type returns undefined. JSON values must serialize.
  Validate decoded data. `get<T>` alone provides no runtime check.
- `size` counts entries. Metadata records bytes and a millisecond timestamp.
  Values up to 4096 bytes stay inline. Handle quota failures.
- `watch` returns an unsubscribe function. Cross-tab changes use BroadcastChannel
  where available. Web Locks serialize writes across tabs. The fallback queues
  only local writes. `destroy` releases local resources and leaves persisted data.
- Use `delete(key)` to remove a value. `set(key, undefined)` rejects with `TypeError`.
  An unreadable JSON index throws. Surface that failure before attempting recovery.
  `clear()` propagates deletion failures other than `NotFoundError` and emits
  `{ type: "clear", key: "" }` to every watcher regardless of prefix.

## Cookies and theme

Cookie methods also have matching named exports. Writes default to 31536000
seconds, `path=/`, `SameSite=Lax`, and Secure on HTTPS. Invalid names can throw. The JSON reader uses its
fallback on missing or invalid JSON.

```text
cookies.readJsonCookie: <T>(name: string, defaultValue: T) => T
cookies.writeJsonCookie: <T>(name: string, data: T, maxAge?: number, secure?: boolean) => void
cookies.readCookie: (name: string) => string | null
cookies.writeCookie: (name: string, value: string, maxAge?: number, secure?: boolean) => void
cookies.deleteCookie: (name: string) => void
theme.getCurrent: () => ThemeMode
theme.getPersisted: () => ThemeMode | null
theme.set: (mode: ThemeMode) => ThemeMode
theme.toggle: () => ThemeMode
```

```text
type ThemeMode = "light" | "dark";
```

`getCurrent` checks the root's `dark` class and defaults to light.
`getPersisted` checks the `theme` cookie and returns null for missing or
unrecognized values. `set` and `toggle` update the class and cookie in the browser.

## Input and notifications

`clipboard.copy` aliases `copyToClipboard`. It requires clipboard access and
can reject. For Enter on a text field always skip `isComposingKey(event)`.
It checks both `isComposing` and key code 229.

```text
clipboard.copy: (text: string) => Promise<void>
isComposingKey: (event: Pick<KeyboardEvent, "isComposing" | "keyCode">) => boolean
notifications.isSupported: () => boolean
notifications.getPermission: () => NotificationPermissionState
notifications.requestPermission: () => Promise<boolean>
notifications.show: (options: ShowNotificationOptions) => NotificationHandle | null
```

```text
type NotificationPermissionState = "granted" | "denied" | "default";
type ShowNotificationOptions = {
  title: string;
  body: string;
  icon?: string;
  image?: string;
  tag?: string;
  autoCloseMs?: number;
  onClick?: () => void;
  onClose?: () => void;
};
type NotificationHandle = {
  close: () => void;
};
```

Notification methods also have matching named exports. Unsupported permission
reads return `"denied"`. Request permission from a user action. A refusal or
request failure returns false. `show` can return null. Automatic closing
requires a positive `autoCloseMs`.
