---
title: Automate Tools
navTitle: Automation
section: Everyday
order: 232
description: Run local utilities and speed tests with the CLI and process documents through HTTP.
tags: [tools, automation, cli, pdf, network]
updated: 2026-12-13
---

# Automate Tools

## Run Tools from the terminal

Replace `work` with your [Cloud CLI](/en/docs/operations/cli-administration)
profile. If needed, install the plugin with `cld --profile work plugins install tools`.

```bash
cld --profile work --json tools color "#2563eb"
cld --profile work --json tools uuid --count 3
printf %s "hello" | cld --profile work tools encode base64 --stdin
```

The first command returns color formats including `rgb(37, 99, 235)`. The
second returns three UUIDs in `values`. The last prints `aGVsbG8=`. These
commands run locally. Once installed, most utilities need no Cloud connection.

Use `cld --profile work tools help` for the command list and
`cld --profile work tools qr text --help` for an individual command.
Use standard input for sensitive text and key files for encryption keys.
Generated passwords go to standard output.

## Run a speed test from the terminal

```bash
cld --profile work --json tools speedtest --mode quick
```

Progress goes to standard error. Read the completed result from standard
output. A script needs `--json`. Without it the command prints short lines for
a person:

```text
Ping:           12.3 ms (Jitter 1.5 ms)
Download:       93.5 Mbit/s
Upload:         8 Mbit/s (not stable)
Loaded latency: 140.1 ms
```

 The test reports median ping and the mean difference between
successive pings (jitter). Throughput excludes ramp-up. Compare `ping_ms` and
`loaded_latency_ms` to see the effect of traffic. Use `--mode accurate` for a
longer run. **Ctrl+C** cancels the test.

The browser and CLI use HTTP. Only `--udp` selects the separate latency,
jitter, and packet loss test, which skips throughput. The profile's Cloud URL
supplies `tools.speedtest_enabled` and `tools.speedtest_server`. Without a Cloud
URL the default is `https://speedtest.k2b.dev`. A `--server` after `speedtest`
selects an independent measurement server and skips the Cloud settings.
Cloud credentials never go to the measurement server.

The former Cloud measurement and script URLs return HTTP 410 without a
redirect. Get `/cli` from the [standalone server](/en/docs/operations/speedtest-server)
for Node or Bun. The Python script has been retired.

## Convert documents through HTTP

Tools publishes no capabilities. Document conversion has no CLI commands.
Use the [HTTP reference](/en/apps/tools/api) or the installation's
`/tools/api/openapi.json`. All three conversion routes require authentication,
accept OAuth read access, and enforce rate limits. They process input and
output in memory and return private responses with `Cache-Control: private, no-store`.

- Send one multipart `file` to [`POST /tools/api/documents/markdown`](/en/apps/tools/api?op=POST+%2Fdocuments%2Fmarkdown). Check
  `truncated` before using the returned `markdown`.
- Send JSON with `markdown` to [`POST /tools/api/markdown/pdf`](/en/apps/tools/api?op=POST+%2Fmarkdown%2Fpdf) to receive a PDF.
  Combine `templateId` and `customCss` for overrides. With no template,
  supplied CSS defines the complete stylesheet.

Neither route fetches remote resources or reads another app's files.
See the [user guide](/en/apps/tools/guide#convert-a-document-to-markdown)
for file formats and size limits.

## Process PDF pages through the API

Send multipart `files` and one JSON `operation` field to [`POST /tools/api/pdf`](/en/apps/tools/api?op=POST+%2Fpdf).
For example, `{"kind":"extract","pages":[1,3]}` returns the first and third
pages of a PDF. Page numbers start at one.

Supply files in merge order for `merge`. Use one PDF for `extract`, `rotate`,
`reorder`, or `split`. Only `split` returns a ZIP. All others return a PDF.

Defaults allow up to 99 files, 98 total source pages, and 10 MiB each for
input and output. Repeated processing can exhaust the work budget sooner.
For HTTP 422, check that the PDF opens without a password and is undamaged.
