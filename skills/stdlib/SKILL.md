---
name: stdlib
description: Use @k2b/stdlib for encoding, crypto, passwords, dates, holidays, i18n, money, decimals, text, search, streaming, caching, service results, QR codes, finance formats, PDF pages (append, reorder, rotate, put a picture on them), browser files and storage, images, keyboard input, notifications and SolidJS state.
---

# @k2b/stdlib

Choose the public entry point first. Read its reference before writing a call.
Check peers in the consuming package. Workspace dependencies can hide missing peers.

| Entry | Use | Reference |
|---|---|---|
| `@k2b/stdlib` | Shared utilities, including `decimal`, `money`, `i18n`, `ok`, `fail` and `err` | [Core](references/core.md) |
| `@k2b/stdlib/qr` | `qr` payloads and SVG. Requires `lean-qr`. | [QR](references/core.md#qr) |
| `@k2b/stdlib/browser` | Files, OPFS, images, cookies, clipboard, `isComposingKey`, notifications, `kvStore` and theme | [Browser](references/browser.md) |
| `@k2b/stdlib/solid` | SolidJS queries, mutations, optimistic updates, timers, storage, panels and input | [Solid](references/solid.md) |
| `@k2b/stdlib/finance` | DATEV CSV, SEPA and shared errors | [Finance](references/finance.md) |
| `@k2b/stdlib/finance` | `camt`, `einvoice` and `datevXml` | [CAMT](references/camt.md), [E-invoices](references/einvoice.md), [DATEV XML](references/datev-xml.md) |
| `@k2b/stdlib/finance/validate` | Optional XSD checks and checked DATEV packages | [Finance](references/finance.md) |
| `@k2b/stdlib/pdf` | `pdf`: check, append, reorder and rotate PDF files, put a picture on a page. Requires `@cantoo/pdf-lib`. | [PDF](references/pdf.md) |
| `@k2b/stdlib/bun` | `loadDatevXmlSchemas` from a local directory | [DATEV XML](references/datev-xml.md) |

References use `name: (arguments) => returnType` for signatures.
Import the object before the dot. Names without a dot are named exports.
Type shapes illustrate the contract. Import public types with `import type`.
Local helper types are identified where needed.

Keep imports free of required side effects. The package declares `sideEffects: false`.
Register plugins yourself when using dayjs directly. Keep request state local.
For Cloud applications also follow `cloud-dev` and `cloud-ui`.
