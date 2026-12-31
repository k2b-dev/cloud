---
"@k2b/ui": minor
---

A v2 toast with `status: "bad"` and `keep` stays until someone closes it, also without `retry` or `undo`. Before, `keep` was ignored there, and a message that named what was lost went away after five seconds.
