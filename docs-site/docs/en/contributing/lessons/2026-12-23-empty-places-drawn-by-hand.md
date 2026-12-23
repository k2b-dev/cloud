### An empty place drawn by hand misses the next change of all empty places

- **What happened:** After the empty states moved to one motif and one sentence, several screens of the operations area, Grids, Weather and the shared dialogs still showed an old icon, a grey line at the left edge or a dashed box.
- **Root cause:** Those screens drew the empty place themselves with a `<p>`, an icon and app-owned CSS, or passed an `icon` that only guessed the motif. No shared component stood there, so the change could not reach them.
- **Error class:** Shared UI copied into an app, which keeps the look of the day it was copied.
- **Guard:** `scripts/checks/state-motifs.ts` reports an icon, a fallback paragraph and a self-named empty class where `Empty`, `Failed` or `Placeholder` belongs. Its list of old places can only shrink; this change takes 80 of them off.
