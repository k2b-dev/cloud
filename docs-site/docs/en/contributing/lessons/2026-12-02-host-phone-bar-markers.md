### A hosted workspace added a second phone navigation row

- **What happened:** Cloud screen fixtures gained a second menu button or a 44 px empty head. A host declaring only its search or page menu also gained the standalone workspace's phone row.
- **Root cause:** The standalone rule recognised only the new navigation marker, and isolated Cloud fixtures omitted their production layout's host context. Excluding only the scope also let an unmarked outer scope override a marked inner host.
- **Error class:** A shared responsive fallback ignores an existing host ownership signal or its nested scopes.
- **Guard:** `phone-nav.browser.test.ts` checks each of the three host markers alone, including nested scopes and a host inside an unmarked outer scope, before and after mounting. `Layout.render.test.tsx` checks that the real v2 layout with a rail emits its host markers. Cloud fixture frames declare their missing host context; their existing phone geometry assertions remain unchanged.
- **Visual guard:** The same browser test checks that tabs beside a location reach the head's bottom line and retain the starter's 16 px phone gap (12 px on the desktop). An `Inline` centred the tabs at text height and left their active mark above that line.
