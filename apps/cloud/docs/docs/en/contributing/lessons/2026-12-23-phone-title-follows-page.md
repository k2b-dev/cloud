### The phone's bar kept the name of the page before

- **What happened:** On a phone a person went from a storage in Files to Activity. The bar at the top still said "Personal". After a reload it said "Activity".
- **Root cause:** The bar took its title from the server's first page. `layout.update()` changed the document title, the page trail and the way up, but the title beside them read a fixed property.
- **Error class:** One of several places that show the same name does not follow a change in place.
- **Guard:** `phone-title.behavior.test.tsx` mounts the bar, changes the page in place and expects the new name in the title and in its menu. A bar that names the app keeps the app's name.
