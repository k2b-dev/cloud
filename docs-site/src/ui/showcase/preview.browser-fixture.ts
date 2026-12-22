// Network idle can precede the island replacing the server DOM. Its props comment disappears on mount.
// Wait before reading boxes or pressing controls. A detached header still has text but every box is zero.
export const showcaseMounted = () =>
  [...document.querySelectorAll("solid-island")].every((island) => island.firstChild?.nodeType !== Node.COMMENT_NODE);
