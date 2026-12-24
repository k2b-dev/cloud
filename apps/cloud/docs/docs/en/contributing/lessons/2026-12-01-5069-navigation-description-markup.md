### A markup assertion rejects the intended accessibility attributes

- **What happened:** The PWA Start server-rendering test failed after navigation descriptions gained accessible description targets.
- **Root cause:** The test required an attribute-free `<small>` element. The reserved summary line still contained the same non-breaking space, but the intended `id` and `aria-hidden` attributes made the literal assertion fail.
- **Error class:** A consumer test pins incidental markup instead of the behavior it protects.
- **Guard:** `StartParts.render.test.tsx` verifies the reserved summary and static description through their distinct `aria-describedby` targets. `shell-islands.behavior.test.tsx` verifies that the summary keeps its description target before a reply, after a reply and after a failed refresh.
