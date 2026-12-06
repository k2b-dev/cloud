/**
 * The folder `cld code pull` writes a Code into, relative to its checkout root, with "/" between parts: `me/<code id>`
 * for personal Code, `<app>/<code id>` for an app's Code, and `<app>/<resource id>` for a resource's Code
 * (`<app>/@<code id>` when the resource id is no plain folder name). The Code page names the same folder above a file.
 * Folder names never derive from titles, email addresses or display names.
 */
export type CodeFolderOwner = { kind: "person" } | { kind: "app"; appId: string } | { kind: "resource"; ref: { type: string; id: string } };

const PLAIN = /^[a-zA-Z0-9_-]+$/;

const part = (value: string) => {
  if (!PLAIN.test(value)) throw new Error("Owner ID is not a short filesystem-safe resource ID.");
  return value;
};

export function codeFolder(owner: CodeFolderOwner, codeId: string): string {
  if (owner.kind === "person") return `me/${codeId}`;
  if (owner.kind === "app") return `${part(owner.appId)}/${codeId}`;
  return `${part(owner.ref.type.split(".")[0]!)}/${PLAIN.test(owner.ref.id) ? owner.ref.id : `@${codeId}`}`;
}
