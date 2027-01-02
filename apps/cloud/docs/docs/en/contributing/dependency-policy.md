---
title: Dependency policy
navTitle: Dependency policy
section: Contributing
order: 1306
description: Where dependencies are declared, which root overrides and patches exist, why, and when each one can go.
tags: [contributing, dependencies, security]
updated: 2026-12-30
---

# Dependency policy

Declare every dependency in the package that imports it. Shared versions live
in the root workspace catalog; private packages refer to them with `catalog:`.
Published packages (`@k2b/cloud`, `@k2b/ui`) use concrete versions because
their npm artifacts must not contain catalog references.

`bun install` applies a three-day release-age gate to new npm versions. The
first-party packages explicitly listed in `bunfig.toml` are excluded so a
coordinated Cloud update can use a new release immediately. Lifecycle scripts
are denied by default; add a trusted dependency only after verifying why its
install script is required.

Update `bun.lock` together with the manifest. `bun run check` verifies that
manifests, catalog, lockfile, and published-package constraints agree. A
concrete pin of a catalog dependency, in a published package, in the root
`devDependencies`, or in the root `overrides`, must equal the catalog
version, and `bun.lock` must resolve that dependency to the catalog version
for every workspace package. Otherwise the workspace installs two copies,
and types, `instanceof` checks, and browser builds stop matching.

Dependabot opens weekly grouped pull requests for the workspace and for GitHub
Actions. It does not read Bun catalogs yet
([dependabot-core#14320](https://github.com/dependabot/dependabot-core/issues/14320)):
it bumps the concrete pins and leaves the catalog behind, and it proposes no
update for a catalog entry that no concrete pin mirrors. When
`bun run check dependencies` fails on a Dependabot pull request, set each
reported catalog entry to the bumped version in the root `package.json`, run
`bun install`, and push the result to the pull request branch.

## Deferred grouped updates

The November 2026 group keeps these exact pins. Update each with its focused
regression checks before including it in another group.

| Dependency | Retained version | Reason and verification |
| --- | --- | --- |
| `@types/bun` | `1.4.2` | New SQL result metadata and reserved-connection types require a separate migration of query fixtures and mocks; run workspace typechecks with the new types. The Bun runtime stays at `1.4.4`. |
| `@biomejs/biome` | `2.5.14` | The new Markdown formatter requires a repository-wide formatting migration; handle that separately from dependency fixes. |
| `imapflow` | `2.0.7` | The update breaks connection-failure and throttled-fetch behavior; the connector's protocol tests must pass before adoption. |
| `hucre` | `1.1.0` | The update bypasses the existing ODS row-container patch and loses spreadsheet values; `apps/cloud/services/assistant/src/artifacts/runtime/sheet.test.ts` checks the read and round trip. |
| `hono-openapi` | `1.3.3` | The update drops UUID metadata for transformed principal IDs and changes response schemas; Chat OpenAPI and Grids document-route tests check those contracts. |
| `seroval` | `1.6.7` | The update makes unused SSR code change the measured island bundle size through minifier naming and chunk hashes; `scripts/fixtures/island-bundle-size.test.ts` checks both dead-code independence and real compressed growth. |
| `@babel/core`, `@babel/preset-typescript` in `@k2b/ssr` | `7.29.7` | The group upgrades these from major 7 to 8; the JSX builder, unused client imports, type-only island imports, and example compiler need a coordinated migration. Other packages retain their Babel 8 updates. |

`@tabler/icons-webfont` in `@k2b/ui` draws the icon font, and `@tabler/icons` in
`@k2b/cloud` holds the single drawings. Update both to the same version;
`packages/cloud/scripts/tabler-drawings.test.ts` checks it. Then write the list of
icon names again with `bun packages/ui/scripts/icon-names.ts --write`.

## Root overrides

Overrides force one version of a transitive dependency across the workspace.
Each one exists for a reason and has a removal condition.

| Override | Reason | Remove when |
| --- | --- | --- |
| `zod` | One Zod instance across `@k2b/cloud`, applications, and `hono-openapi`; mixed majors break schema identity checks. | Every consumer's peer range allows the catalog version without an override. |
| `@k2b/sync` | One Sync client per process; a second copy would register duplicate NATS consumers. | Every consumer's peer range allows the catalog version. |
| `bun` | `bun-plugin-tailwind` declares the npm package `bun` as a peer dependency (`>=1.0.0`), so `bun.lock` holds a copy of the runtime, although images install without scripts and run the Bun of their base image. Versions before 1.4.4 fall under the brotli decoder advisory (GHSA-663w-cv8g-jj2p). Move the pin together with the Bun that Cloud runs. | `bun-plugin-tailwind` no longer declares the `bun` peer dependency, or no workspace uses the plugin. |
| `nodemailer` | Pin the audited major shared by platform outgoing mail in `@k2b/cloud` and Mail. | All direct dependents use the catalog version. |
| `fast-uri` | Pin the transitive of `ajv` (through `@modelcontextprotocol/sdk` and Filegate's OpenAPI parser) above the authority-injection and host-confusion advisories (GHSA-qw65-cvwx-89v3, GHSA-58mr-gqgx-xq4g). | The transitive dependents resolve to a patched release on their own. |
| `nanoid` | Pin the 3.x line to a release above the predictable-ID advisory (GHSA-mwcw-c2x4-8c55) for dependents still on 3.x. | No dependency requires `nanoid@3`. |
| `@xmldom/xmldom` | Pin above the multiple-root-element advisory (GHSA-crh6-fp67-6883) for XML consumers such as calendar and DATEV imports. | The transitive dependents resolve to a patched release. |
| `svgo` | Pin the 3.x line used by icon and asset builds so a stray 2.x copy does not enter the tree. | All dependents share one range. |
| `domutils` | One current major for Mail's CSS inliner and the HTML parser of `@k2b/cloud`; the inliner's packages still ask for 3.x. | The inliner's own ranges reach 4.x. |
| `parse5` | One current major for Mail's CSS inliner and the JSX compiler of `@k2b/ssr`; both still ask for 7.x. | Both ranges reach 8.x. |
| `lodash-es` | Pin above the `_.template` code-injection advisory (GHSA-r5fr-rjxr-66jc). Mermaid 12 requires chevrotain `~11.1.2`, and chevrotain 11.1.2 with its `@chevrotain/*` packages pins `lodash-es` exactly at the vulnerable 4.17.23, so no in-range update reaches the fix. | The chevrotain release that mermaid resolves reaches a patched `lodash-es` on its own. |

The origin of each override is `git log -S'"<name>"' -- package.json`. The
supply-chain hardening commit (`506eb4895`) added `fast-uri`, `nanoid`, and
`sharp`; `@xmldom/xmldom` and `svgo` followed later without an advisory link in
their commit. Verify the current advisory state with `bun audit` before
removing any of them.

## Patches

`patches/` holds Bun patch files applied at install time through
`patchedDependencies`. Each patch names an upstream issue or the reason it
cannot be upstreamed.

| Patch | Reason | Remove when |
| --- | --- | --- |
| `hucre@1.1.0` | The ODS reader skipped rows nested in `table-row-group`, `table-header-rows`, and `table-rows`; Assistant code mode read incomplete workbooks. Added in `feat(assistant): read ODS workbooks in code mode`. | An upstream `hucre` release walks nested row containers. |
| `domutils@4.1.2` | Version 4 no longer passes on the node checks of `domhandler` that the packages behind Mail's CSS inliner import from it, and without them no outgoing HTML mail renders. The patch exports them again; `apps/cloud/services/mail/src/service/compose-renderer.test.ts` renders through the inliner. | The `domutils` override goes. |
| `bun-plugin-tailwind@0.1.2` | Bun 1.4.2 keeps only the first of adjacent `@supports` rules with the same condition ([oven-sh/bun#24770](https://github.com/oven-sh/bun/issues/24770)), so Tailwind's `color-mix()` polyfill lost mixed colors. The root patch keeps only the `@property` polyfill; `packages/cloud/src/styles/tokens.test.ts` checks mixed tokens and no color-mix polyfill. Standalone apps use `@k2b/cloud/scripts/tailwind.ts` through build and preload to remove generated color-mix fallbacks before bundling; Tailwind v4's supported browsers implement `color-mix()`. Wrapper tests in `packages/cloud/scripts/tailwind.test.ts` cover Tailwind 4.3.3's flat and the plugin's bundled 4.1.14 `& { }` shapes, shorthand/gradient values, matching importance, and byte-identical passthrough for mismatched importance. `scripts/check-cloud-packed-consumer.ts` builds a standalone app with the published, unpatched plugin. See [Styling and accessibility](/en/docs/frontend/styling-and-accessibility#mix-semantic-colors). | Bun merges same-condition `@supports` rules ([oven-sh/bun#38589](https://github.com/oven-sh/bun/pull/38589)) and mixed-value tests pass without either workaround; remove the color-mix transform, root patch, and polyfill-removal assertions, including the packed-consumer's no-polyfill assertion. Keep mixed-value assertions. |
| `zod@4.6.7` | The JSON Schema importer compiled `pattern` and `patternProperties` without Unicode mode, so capability validation rejected names with letters such as `C` or `p` and let invisible control characters pass. `tests/capability-pattern-roundtrip.test.ts` compares both. | The importer of an upstream `zod` release compiles these patterns in Unicode mode. |
| `@k2b/fibel@0.12.1` | The documentation website's assistant gave up after 15 seconds without a first byte and after a pause of 30 seconds; a site cannot set either, and the patch raises both to 60 seconds. Its waiting dots also need CSS escapes, because Bun's build writes other characters of a `String.raw` literal as `\u2022`. `apps/cloud/docs/src/assistant.test.ts` checks both. | A `@k2b/fibel` release waits at least as long or lets a site set both limits, and writes the dots as CSS escapes. |
| `lib0@0.2.119`, `@codemirror/view@6.43.15`, `@lezer/highlight@1.2.5`, `@lezer/markdown@1.8.1` | Each of them makes a few constants or classes with a function call or an assignment when its file loads. A bundler keeps these, and everything behind them, although nothing uses them: `lib0/dom` brought a whole schema validator into every page with a shared text. The patches mark these places with `/*@__PURE__*/`, and change no value. `packages/ui/src/text-editor/text-editor-bundle.test.ts` checks the size. | The package marks the calls itself. `lib0` 0.2.121 and `@lezer/markdown` 1.8.3 do not yet. |
| `y-codemirror.next@0.3.6` | `yCollab` brought the cursors of other people into the first part of every page with a shared text, also where nobody passes an awareness. The patch loads them with a dynamic import right after the first picture of the text, and tries again with the next awareness update if that fails. `packages/ui/src/text-editor/text-editor-cursors.browser.test.ts` checks that they appear by themselves and that writing goes on without them. | The package lets an application load the cursors later, and `yCollab` does not import them without an awareness. |

The Cloud build and preload also align the plugin's generated `@property`
fallback with Tailwind 4.3.5. WebKit supports registered properties and
`margin-trim: block` but can reject `margin-trim: inline`. Testing the latter
applies redundant defaults to every element and pseudo-element. Remove
this transform when the plugin emits the block test for both new and
rebundled sheets. Keep the compiled CSS test in `packages/cloud/scripts/tailwind.test.ts`.

To change a patch, edit the installed package under `node_modules`, run
`bun patch --commit <package>`, and describe the reason in the pull request.
A patch without a removal condition is a fork; prefer upstreaming.
