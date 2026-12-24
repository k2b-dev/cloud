### A shared input rule shrank the survey text area

- **What happened:** Public Code surveys showed a 56 px text area even though the template requested at least 84 px.
- **Root cause:** Grouping text inputs, selects and text areas with `:is()` gave every field the specificity of the input type exclusions. The template's later `textarea` rule lost the cascade.
- **Error class:** A shared selector changes the priority of unrelated defaults.
- **Guard:** Keep input type exclusions inside `:where()`. The public survey in `packages/core/src/code/page-frames.browser.test.ts` measures the template's actual field height on phones and desktops.
