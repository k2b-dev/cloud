# Changelog

## 0.26.5

### Patch Changes

- 970eee9: A link to a place on a page, such as `/me/notifications#quiet-hours`, holds when an island starts after the page has loaded. Before, the island drew its part anew and the page or a scroll area in it went back to the top. A person who has scrolled on in the meantime stays where they are.
- f35f043: When an island mounts, the page, the scroll areas around it and the areas with `data-scroll-preserve` inside it stay where the person scrolled them, also in Safari and when nothing has the focus. An island that draws part of its markup in an effect of its mount no longer scrolls the page to the focused element in that part.
- 6a444fb: Scripts with these libraries start in Safari 15.4 and later. Before, one expression that Safari before 16.4 cannot read stopped the whole script, so buttons, menus and dialogs did nothing. Menus, dialogs, calendars and charts also no longer call what these versions lack. In `@k2b/ui`, three parts still need Safari 16.4 until the next change: the text editor, views that render Markdown, and the custom elements of `dist/elements.js`.

## 0.26.4

### Patch Changes

- 2f3f65a: An island that starts while a person is already on the page gives the focus back to the same element without scrolling to
  it. The page stays where the person reads, and so does every scroll area around that element, inside and around the
  island, also when the island reads the scroll position or the size of the window while it draws. Before, a button or a
  field that they had pressed or typed in jumped back into view.

## 0.26.3

### Patch Changes

- ae804f9: The README now says that a page swap takes the title and the description from the head of the fetched page. It named only the title before. It also says more exactly when a failed rollback does not reload. The code stays the same.

## 0.26.2

### Patch Changes

- 3cb5adc: Update the bundled libraries, among them Hono, DOMPurify, sanitize-html and Papa Parse.

## 0.26.1

### Patch Changes

- 1c5ea41: The install commands in the README name the supported versions. Without them, Bun and npm install SolidJS 2, and Hono 5 for `@k2b/ssr`, which do not work with these packages.
- 9402ad3: The README leads to the k2b monorepo, and its links also work on npm.

## [0.26.0](https://github.com/k2b-dev/cloud/compare/npm-ssr-v0.25.0...npm-ssr-v0.26.0) (2026-12-22)


### Features

* **cloud:** keep work in context across apps and preserve Mail and Grids data ([#6500](https://github.com/k2b-dev/cloud/issues/6500)) ([2454358](https://github.com/k2b-dev/cloud/commit/245435829a3e1b2087ce0eee3f2ec10fba763a02))
* **ssr:** ask before Back or Forward drops unsaved input and keep the history intact ([#6505](https://github.com/k2b-dev/cloud/issues/6505)) ([1aa6e8a](https://github.com/k2b-dev/cloud/commit/1aa6e8a7f55f3432909dd06eea54026e18b1d82f))
* **ssr:** respect native link and form targets across navigation ([#6515](https://github.com/k2b-dev/cloud/issues/6515)) ([45df212](https://github.com/k2b-dev/cloud/commit/45df21224868b7dfd5dfa7db80a89050f0579d71))

## [0.25.0](https://github.com/k2b-dev/cloud/compare/npm-ssr-v0.24.1...npm-ssr-v0.25.0) (2026-12-16)


### Features

* **cloud:** streamline Code reviews and navigation and add an event calendar and HTML controls ([#6467](https://github.com/k2b-dev/cloud/issues/6467)) ([b82e155](https://github.com/k2b-dev/cloud/commit/b82e155c944053629a5ab4d3dc9d926a7d9aef94))

## [0.24.1](https://github.com/k2b-dev/cloud/compare/npm-ssr-v0.24.0...npm-ssr-v0.24.1) (2026-12-05)


### Bug Fixes

* **ssr:** a page swap keeps the search field that started it ([#5635](https://github.com/k2b-dev/cloud/issues/5635)) ([4d21cf4](https://github.com/k2b-dev/cloud/commit/4d21cf4f1638852987b8e4fee1aab7cb52426114))
* **ssr:** a production island build takes each package's production code, whatever NODE_ENV the build runs with ([#5678](https://github.com/k2b-dev/cloud/issues/5678)) ([bb43d54](https://github.com/k2b-dev/cloud/commit/bb43d5439d90cc95d4a81969c81f77ca501a5281))

## [0.24.0](https://github.com/k2b-dev/cloud/compare/npm-ssr-v0.23.2...npm-ssr-v0.24.0) (2026-12-02)


### Features

* **assistant:** the Assistant runs on UI v2 ([#4280](https://github.com/k2b-dev/cloud/issues/4280)) ([8e65cfc](https://github.com/k2b-dev/cloud/commit/8e65cfcacef4c6222cf14c2d611cdc7aec61605c))
* **ssr:** a pressed link starts its page request before the click, without skipping the server's check ([#4806](https://github.com/k2b-dev/cloud/issues/4806)) ([1a28183](https://github.com/k2b-dev/cloud/commit/1a28183354bb844362675b59b5948ad600da4555))
* **ssr:** island props travel in a comment instead of an escaped attribute ([#4510](https://github.com/k2b-dev/cloud/issues/4510)) ([8b24085](https://github.com/k2b-dev/cloud/commit/8b240854cfb5ab2d21175f753cb23768111dcba0))
* **ssr:** refreshCurrentPath() updates a swappable page in place without losing work, and loaded islands swap a frame sooner ([#4813](https://github.com/k2b-dev/cloud/issues/4813)) ([a134771](https://github.com/k2b-dev/cloud/commit/a1347718d579b99b26b00cf7dc4bb50ba4747a80))

## [0.23.2](https://github.com/k2b-dev/cloud/compare/npm-ssr-v0.23.1...npm-ssr-v0.23.2) (2026-11-24)


### Bug Fixes

* **deps:** raise seroval, the MCP SDK, body-parser and undici past their high advisories ([#4098](https://github.com/k2b-dev/cloud/issues/4098)) ([2fe5d7f](https://github.com/k2b-dev/cloud/commit/2fe5d7f07911ebd414c262c82a60485aa0320059))

## [0.23.1](https://github.com/k2b-dev/cloud/compare/npm-ssr-v0.23.0...npm-ssr-v0.23.1) (2026-11-22)


### Bug Fixes

* **ssr:** keep unused barrel modules out of island static closures ([#3901](https://github.com/k2b-dev/cloud/issues/3901)) ([1257c4b](https://github.com/k2b-dev/cloud/commit/1257c4bf3f6f975d4f31bd890f909c1a91b5f35e))

## [0.23.0](https://github.com/k2b-dev/cloud/compare/npm-ssr-v0.22.0...npm-ssr-v0.23.0) (2026-11-21)


### Features

* **ssr:** load islands with only the page language's catalogs ([#3813](https://github.com/k2b-dev/cloud/issues/3813)) ([e39e932](https://github.com/k2b-dev/cloud/commit/e39e932c555d1db7e734cc932a52fe3a75ca7bc2))

## [0.22.0](https://github.com/k2b-dev/cloud/compare/npm-ssr-v0.21.3...npm-ssr-v0.22.0) (2026-11-17)


### Features

* **ssr:** page swaps fall back safely with a reported reason, give up after a deadline, and protect unsaved input ([#3460](https://github.com/k2b-dev/cloud/issues/3460)) ([268ca18](https://github.com/k2b-dev/cloud/commit/268ca184154d4a76a82673f44a6a7a3b9624d8f0))


### Bug Fixes

* **ssr:** keep text typed before an island renders, so the first chat message is sent; name untitled chats in the caller's language ([#3544](https://github.com/k2b-dev/cloud/issues/3544)) ([38ec07f](https://github.com/k2b-dev/cloud/commit/38ec07f502642dbc42d973a2deb434789bb4cb02))

## [0.21.3](https://github.com/k2b-dev/cloud/compare/npm-ssr-v0.21.2...npm-ssr-v0.21.3) (2026-11-15)


### Bug Fixes

* **ssr:** dispose dev reload listeners between browser tests ([#3350](https://github.com/k2b-dev/cloud/issues/3350)) ([de0b57c](https://github.com/k2b-dev/cloud/commit/de0b57cc105c7e6861fd57eabf5f4ec7beeed7f0)), closes [#3287](https://github.com/k2b-dev/cloud/issues/3287)

## [0.21.2](https://github.com/k2b-dev/cloud/compare/npm-ssr-v0.21.1...npm-ssr-v0.21.2) (2026-11-12)


### Bug Fixes

* **ssr:** release the updated JSX transform dependency ([#3214](https://github.com/k2b-dev/cloud/issues/3214)) ([773347a](https://github.com/k2b-dev/cloud/commit/773347a0f2d240db16b351d85bd709a1a63d45bb))

## [0.21.1](https://github.com/k2b-dev/cloud/compare/npm-ssr-v0.21.0...npm-ssr-v0.21.1) (2026-11-08)


### Bug Fixes

* **ssr:** focus survives an island's first render, and focused charts keep their tooltip ([#2851](https://github.com/k2b-dev/cloud/issues/2851)) ([115b3f3](https://github.com/k2b-dev/cloud/commit/115b3f31770747b84852fa50f7b05c7e509d4e9b))

## [0.21.0](https://github.com/k2b-dev/cloud/compare/npm-ssr-v0.20.2...npm-ssr-v0.21.0) (2026-11-03)


### Features

* **accounts:** pages, filters and actions change without a document load ([#2535](https://github.com/k2b-dev/cloud/issues/2535)) ([7753c4b](https://github.com/k2b-dev/cloud/commit/7753c4b15804139486bfd58a01bb6d28e8186283))

## [0.20.2](https://github.com/k2b-dev/cloud/compare/npm-ssr-v0.20.1...npm-ssr-v0.20.2) (2026-10-30)


### Bug Fixes

* **ssr:** a view transition that has not reached its update within 200 ms is skipped ([#2126](https://github.com/k2b-dev/cloud/issues/2126)) ([4f3d7c2](https://github.com/k2b-dev/cloud/commit/4f3d7c2cdc6d2e46732b95b39e2cf1afaf64b11d))

## [0.20.1](https://github.com/k2b-dev/cloud/compare/npm-ssr-v0.20.0...npm-ssr-v0.20.1) (2026-10-27)


### Bug Fixes

* **ssr:** a skipped view transition raises no unhandled error ([#1918](https://github.com/k2b-dev/cloud/issues/1918)) ([e21b7e6](https://github.com/k2b-dev/cloud/commit/e21b7e6d1e4d608f0185c08a4d1a79883854f576))

## [0.20.0](https://github.com/k2b-dev/cloud/compare/npm-ssr-v0.19.0...npm-ssr-v0.20.0) (2026-10-23)


### Features

* **cloud:** keep the shell and panel during in-app page changes ([#1653](https://github.com/k2b-dev/cloud/issues/1653)) ([7dc9247](https://github.com/k2b-dev/cloud/commit/7dc92472f4eada6534a6a55c4e9bef3d0e90168d))
* **ui:** keep workspace controls reachable across layouts ([#1661](https://github.com/k2b-dev/cloud/issues/1661)) ([9a53dff](https://github.com/k2b-dev/cloud/commit/9a53dff2d06dd60749e15b08dc5056570652b0ca))


### Bug Fixes

* **deps:** remove vulnerable runtime and build dependency copies ([#1682](https://github.com/k2b-dev/cloud/issues/1682)) ([fba8cb9](https://github.com/k2b-dev/cloud/commit/fba8cb99b44b4684f74ff00a91e6e61237e17c9c))
* **ssr:** pass spread island props to the browser ([#1781](https://github.com/k2b-dev/cloud/issues/1781)) ([9c0cc00](https://github.com/k2b-dev/cloud/commit/9c0cc00ec7a50f1790ee851300596b92a66c385c))

## [0.19.0](https://github.com/k2b-dev/cloud/compare/npm-ssr-v0.18.0...npm-ssr-v0.19.0) (2026-10-20)


### Features

* **ssr:** give history one owner, so Back and Forward swap between server pages and islands keep their own entries ([#1616](https://github.com/k2b-dev/cloud/issues/1616)) ([50192a8](https://github.com/k2b-dev/cloud/commit/50192a883d417c6136659de59e86cf9f320719cf))
* **ssr:** let islands veto a page swap, and roll Back and Forward back when they do ([#1628](https://github.com/k2b-dev/cloud/issues/1628)) ([fc6520f](https://github.com/k2b-dev/cloud/commit/fc6520fa955a3b184f3191f8434f1d9225fa899a))

## [0.18.0](https://github.com/k2b-dev/cloud/compare/npm-ssr-v0.17.0...npm-ssr-v0.18.0) (2026-10-20)


### Features

* **ssr:** let nav swap a server-rendered page into the content column, newest navigation wins, any failure loads the document ([#1589](https://github.com/k2b-dev/cloud/issues/1589)) ([353e3fa](https://github.com/k2b-dev/cloud/commit/353e3fa069b2e16825ccd5e4a3ac8a0c7db5260a))
* **ssr:** mount islands in inserted content, and on removal dispose them and close open dialogs ([#1570](https://github.com/k2b-dev/cloud/issues/1570)) ([1c176dd](https://github.com/k2b-dev/cloud/commit/1c176dd731b4854629e5bd39bf7737f32c04e8fe)), closes [#1560](https://github.com/k2b-dev/cloud/issues/1560)

## [0.17.0](https://github.com/k2b-dev/cloud/compare/npm-ssr-v0.16.0...npm-ssr-v0.17.0) (2026-10-16)


### Features

* **ssr:** content-hashed island asset URLs and modulepreload for the page's island modules ([#1219](https://github.com/k2b-dev/cloud/issues/1219)) ([a254388](https://github.com/k2b-dev/cloud/commit/a254388aad6301f3d8afe57e41cd1e0a33fcdc9f))

## [0.16.0](https://github.com/k2b-dev/cloud/compare/npm-ssr-v0.15.1...npm-ssr-v0.16.0) (2026-10-15)


### Features

* **ssr:** mount island props without eval so pages run under a CSP without unsafe-eval ([#1106](https://github.com/k2b-dev/cloud/issues/1106)) ([06b0b42](https://github.com/k2b-dev/cloud/commit/06b0b4280a1dfa858ee4ee4be5b6922106659d72)), closes [#1080](https://github.com/k2b-dev/cloud/issues/1080)

## [0.15.1](https://github.com/k2b-dev/cloud/compare/npm-ssr-v0.15.0...npm-ssr-v0.15.1) (2026-10-13)


### Bug Fixes

* **ssr:** fail the build when an island imports another island ([#1069](https://github.com/k2b-dev/cloud/issues/1069)) ([aea0429](https://github.com/k2b-dev/cloud/commit/aea0429f2fef9acf03c5df01bb79056433d56b4b))
