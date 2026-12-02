### A hosted workspace added a second phone navigation row

- **What happened:** Cloud screen fixtures gained a second menu button or a 44 px empty head. A host declaring only its search or page menu also gained the standalone workspace's phone row.
- **Root cause:** The standalone rule recognised only the new navigation marker, and isolated Cloud fixtures omitted their production layout's host context.
- **Error class:** A shared responsive fallback ignores an existing host ownership signal or its nested scopes.
- **Guard:** `phone-nav.browser.test.ts` checks each of the three host markers alone, including nested scopes, before and after mounting. `Layout.render.test.tsx` checks that the real v2 layout with a rail emits its host markers. Cloud fixture frames declare their missing host context; their existing phone geometry assertions remain unchanged.
