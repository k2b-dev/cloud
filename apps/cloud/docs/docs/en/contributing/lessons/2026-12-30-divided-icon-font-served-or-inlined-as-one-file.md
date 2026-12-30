### A divided font was served, and bundled, as if it were one file

- **What happened:** Three dashboard tests timed out in WebKit as soon as Tabler divided its icon font (#3165, #3166), so Cloud kept the undivided font of an old version for weeks. During the update, the builds of the tools website and of the documentation would also have written almost the whole font into their stylesheets.
- **Root cause:** The test page answered only the first font file. WebKit asked for the other files again and again, several hundred times in one test file, and the page became slower than the time limits allow. Bun's bundler writes font files below about 128 KB into the stylesheet as text, which never happened to the undivided font of 507 KB.
- **Error class:** A test page or a build step assumes how many files a dependency has, or how large they are. It fails somewhere else, or only makes pages slower, when that changes.
- **Guard:** Test pages take the icon font from `packages/ui/test/icon-font.ts`, which serves every file, and the rule `test-icon-font` refuses a page that serves one. The build test of the tools website and `showcase.browser.test.ts` expect each part of the font as a file.
