### Spaces sidebar counts stayed at their page-load values

- **What happened:** The Spaces sidebar shows each Space's open tasks and the My work count. When someone created, completed or moved a task in place, the view refreshed but the sidebar kept the numbers of the page load until the next reload (#1528).
- **Root cause:** The counts came only from the server snapshot (`loadSpacesSidebar`). No route read them again, so the `spaces-data-invalidated` flow that refreshes the view had nothing to refresh them with.
- **Error class:** A number on screen that only the server snapshot knows, so a change made in place leaves it behind.
- **Guard:** `GET /api/spaces/overview/sidebar` reads the same snapshot with the same permission checks, and the sidebar reads it again after every `view` invalidation, keeping its numbers until the new ones arrive. `overview.browser.test.ts` ticks a task off and expects the Space's count and My work to follow. It failed on the code before the fix. `pwa/routes.integration.test.ts` reads the route before and after a completion.
