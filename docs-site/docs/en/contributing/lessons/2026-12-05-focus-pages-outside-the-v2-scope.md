### A v2 focus page stood outside the v2 scope

- **What happened:** Mail's local compose page on v2 (`focusMode`) showed its loading, "gone", and failed states as unstyled text. The empty state's icon, text, and action ran together in one line.
- **Root cause:** `@k2b/ui/v2.css` styles its parts only inside `.k2-ui`. `Layout` adds that class to the content area of the full shell for `ui="v2"`. The focus branch renders its own `<main>` and did not add the class.
- **Error class:** A layout variant with its own render path that misses a scope the main path sets.
- **Guard:** The focus branch's `<main>` adds `k2-ui` for `ui="v2"`. `Layout.render.test.tsx` checks the exact classes of the focus area for v2 and v1 next to the full shell's scope check.
