### Content references need one clear destination

- **What happened:** Skill-built screens mixed plain references, repeated links and overview chevrons leading to content already on the page.
- **Root cause:** The skill listed link props without saying when a reference or number should use them. Its recipes and starter supplied conflicting examples, and the screenshot diagnostic checked layout but not link placement.
- **Error class:** A visual interaction rule is taught as an API inventory without a consistent example or a guard.
- **Guard:** The skill requires quiet underlined reference values, overview targets with a quiet “›”, no chevron to content already shown, no inner navigation in linked rows and one link per thing per screen. `mockup-shoot.browser.test.ts` extends the starter with linked-row and same-page-figure violations before exercising `shoot.mjs` warnings; valid variants and every starter state stay silent at 390 and 1440 in both themes. It also checks that fitting long names preserves their links. Missing targets and repeated destinations remain a review rule. The primitive guide names the main `Figures` and `StatusRow` link gaps instead of inventing props.
