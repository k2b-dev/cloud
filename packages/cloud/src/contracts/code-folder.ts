/**
 * The folder `cld code pull` writes a Code into, relative to its checkout root, with "/" between parts: `me/<code id>`
 * for personal Code, `<app>/<code id>` for an app's Code, and `<app>/<resource id>` for a resource's Code.
 * A resource's Code moves to `<app>/@<code id>` when its resource ID is no plain folder name, or when `taken`: that
 * folder already holds another Code, as when two resource types share an ID. Only the checkout knows that, so the Code
 * page names the default folder. `@` cannot occur in a plain resource ID, so the two never collide.
 * Folder names never derive from titles, email addresses or display names.
 */
export type CodeFolderOwner = { kind: "person" } | { kind: "app"; appId: string } | { kind: "resource"; ref: { type: string; id: string } };

const PLAIN = /^[a-zA-Z0-9_-]+$/;

const part = (value: string) => {
  if (!PLAIN.test(value)) throw new Error("Owner ID is not a short filesystem-safe resource ID.");
  return value;
};

export function codeFolder(owner: CodeFolderOwner, codeId: string, taken = false): string {
  if (owner.kind === "person") return `me/${codeId}`;
  if (owner.kind === "app") return `${part(owner.appId)}/${codeId}`;
  return `${part(owner.ref.type.split(".")[0]!)}/${!taken && PLAIN.test(owner.ref.id) ? owner.ref.id : `@${codeId}`}`;
}
