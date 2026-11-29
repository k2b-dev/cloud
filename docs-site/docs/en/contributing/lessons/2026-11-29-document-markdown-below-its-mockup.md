### Document to Markdown landed below its approved mockup

- **What happened:** The Document to Markdown tool reached `main` with its file name twice (in the path and again in the head below it), preview headings in the page's 18 px lead, a quote's table shown as a list, and a section line that ended in the middle of the Markdown column. Design QA rated it 8 of 12 against the mockup.
- **Root cause:** The side-by-side images used a fixture whose quote had a list where the mockup has a table, the path kept the file name after the head started to show it, Prose renders a document's `#` as its 18 px lead, and the two columns used sections, whose bottom line stops where the content stops. The clearance looked at two of the seven side-by-side images.
- **Error class:** A screen cleared against its mockup with fixtures and images that do not show every part the mockup draws.
- **Guard:** `document-markdown.render.test.tsx` checks that the converted file's name stands once and not in the path, that the preview sets `#` as a column heading (`quietHeadings`), and the browser harness's quote carries a real Markdown table that `tools-v2.browser.test.ts` measures at 1440, 1024 and 390 px.
