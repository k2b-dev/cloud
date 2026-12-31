# Tools

Tools is a website with small tools that run in the browser. It has a photo
editor, a picture converter, a PDF tool, tools for text, codes, and security, and a
speed test, in German and English. It is part of the
[k2b monorepo](../../README.md) and has not been launched yet.

The site needs no Cloud, database, or account. What a person enters stays in the
browser. The build is a folder of static files without server code. Only the speed
test contacts a server, and its page says so.

## Start it

You need Bun 1.4.4 or newer. Run these commands in the root of the repository:

```bash
bun install --frozen-lockfile
bun apps/tools/scripts/dev.ts
```

Open `http://127.0.0.1:4300`. After a change in `apps/tools/src`, the next page
load builds the site again. In a new checkout, the first start also builds
`@k2b/ui`. If you change `packages/ui`, run `bun run --cwd packages/ui build` and
restart the command.

`--host` and `--port` set the address. By default only your own computer can open
the site. It also works behind a reverse proxy under another host name.

## The speed test

The speed test measures against a server of [Speedtest](../speedtest/README.md).
To start the site together with such a server on your computer, without Docker:

```bash
bun apps/tools/scripts/speedtest-dev.ts
```

Open `http://127.0.0.1:4300/en/speedtest/`. `Ctrl+C` stops both. `--host` and
`--port` set the address of the site, and `--speedtest-port` the port of the
measurement server, by default 8080. To restart only the server, add
`--server-only`. The server allows two tests per minute from one address.

For a build, `TOOLS_SPEEDTEST_SERVER` names the server:

```bash
TOOLS_SPEEDTEST_SERVER=https://speedtest.example.org bun apps/tools/scripts/build.ts
```

It is an origin: `https://` and a host name, without a path. Only `localhost` and
`127.0.0.1` may use `http://`. Another value stops the build. Without a value the
build works, and the speed test page says that no server is configured.

## Build it

```bash
bun apps/tools/scripts/build.ts
python3 -m http.server 4301 --bind 127.0.0.1 --directory apps/tools/dist
```

The first command writes `apps/tools/dist`. `--outdir` takes another folder,
which must be empty. The second command is one example of a web server. Any
server that delivers files will do.

- The site has to be at the root of its host name, because its addresses start
  with `/`.
- Every page is a folder with an `index.html`, such as `de/qr/index.html`. A
  static server redirects `/de/qr` to `/de/qr/`.
- `/` opens the site in German or English, as the browser prefers.
- `404.html` is for unknown addresses. Most servers have to be told, such as nginx
  with `error_page 404 /404.html;`. Python's server shows a page of its own.
- The files in `_ssr/` and `assets/` get a new address when their content changes,
  so a server may let browsers cache them for a year. One file is an exception:
  `assets/tabler-icons-complete.woff2` keeps its address in every version. Send it
  with `Cache-Control: no-cache`, so that a browser checks it on every use.
  Otherwise a page that stays open while you publish a new version can miss icons.
  Send an `ETag` or `Last-Modified` too, as most servers do on their own, so that a
  browser does not download an unchanged file again.

## Add a tool

A tool is one folder in `src/tools/` and one entry in the list in
[`src/tools/index.ts`](src/tools/index.ts). `src/tools/color/` is a short example:

| File | Contents |
| --- | --- |
| `tool.tsx` | Its address, category, icon, name, description, and keywords |
| `ColorConverter.island.tsx` | Its page inside `ToolScreen` |
| `messages.ts` | Its texts in German and English |
| `*.test.ts` | Its tests |

The folder has the name of the address. The navigation, the overview, the search,
and both pages follow from the list. Add packages that only this tool needs to
`package.json`. Only the page of the tool loads its code.

Only import `tool.tsx` in the list, never in a page. Otherwise every page would load
every tool.

The shared tests take the tools from the list. They check the pages, titles, keywords,
and layout of a new tool without a change. Only what the tool does needs its own tests.
A test that imports a page imports `src/test-ssr.ts` first.

Do not put what a person enters into the address, a request, or stored data. The
pages forbid requests to other servers in their content security policy
(`src/config.ts`). A tool that needs a server names it in `connect` of its
`tool.tsx`, and only its own page may contact it.

## Decoders

A browser that cannot read a HEIC photo itself gets a decoder, `libheif-js`, on the
pages of the photo editor and the picture converter. It loads only when somebody opens such a file and runs
in a worker from a `blob:` address. Only the page of a tool with `wasmWorker` in its
`tool.tsx` allows that and WebAssembly. The photo editor needs it for HEIC and for its own
worker, which reads a large photo again for a sharp crop or zoom. A decoder that the site delivers is named in
[`THIRD_PARTY_NOTICES.md`](../../THIRD_PARTY_NOTICES.md), which the site publishes as
`licenses.txt`. `src/image-intake/` reads picture files for any tool.

## The PDF tool

`src/tools/pdf/` changes the order and direction of the pages of one PDF with
[`@k2b/stdlib/pdf`](../../packages/stdlib/docs/pdf.md); it writes no PDF bytes of its
own. [pdf.js](https://github.com/mozilla/pdf.js) draws the pictures of the pages, only
for those near the view.

Both run in workers, so the page keeps reacting and **Cancel** ends a function that
hangs. The workers start from `blob:` addresses with their code as text (see
`bundle.ts`), because such a worker keeps the content security policy of the page.
A worker loaded from a file of the site would have none. At most three run at a time:
two of pdf.js for the open file, and one that reads or saves a file and then ends.
Their code loads only when somebody opens a file. The page has `wasmWorker` for the
decoders of scanned pages (JBIG2 and JPEG 2000). The licenses of both libraries are in
`licenses.txt`.

## Check it

```bash
bun run --cwd apps/tools typecheck
bun run test --filter apps/tools
```
