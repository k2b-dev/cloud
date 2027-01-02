---
"@k2b/ui": minor
"@k2b/cloud": minor
"@k2b/cloud-product": minor
---

Cloud shows the icons of Tabler 3.61.0. A page loads only the parts of the icon font whose icons it shows, 41 to 121 KB on a phone and 121 to 162 KB on a desktop instead of 507 KB, so the icons appear earlier on a slow connection. The place of an icon that is still loading stays empty. A note can have one of 466 more icons, and 39 icons have a new drawing. The Cloud app for phones keeps the whole icon font, so an icon you first meet without a network still appears. The stylesheet `@k2b/ui/icons/tabler.css` now names about fifty font files: serve all of them, and keep your bundler from writing them into the stylesheet. Serve `tabler-icons-complete.woff2` with `Cache-Control: no-cache` and an `ETag` or `Last-Modified`, because its name stays the same in every version. The README of `@k2b/ui` has an example for Bun.
