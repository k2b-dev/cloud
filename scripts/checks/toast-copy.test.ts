import { expect, test } from "bun:test";
import { type Catalogs, checkToastCopySource, isShortLabel, readCatalog, sentences } from "./toast-copy";

const file = "apps/cloud/services/example/src/frontend/Example.tsx";
const catalogFile = "apps/cloud/services/example/src/frontend/example-messages.ts";
const catalogSource = `import { i18n } from "@k2b/stdlib";
export const exampleMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      sent: "Sent",
      sendingIn: ({ seconds }: { seconds: number }) => \`The message will be sent in \${seconds} s.\`,
      longTitle: "The message could not be sent right now",
      copied: "Link copied",
    },
    de: {
      sent: "Gesendet",
      sendingIn: ({ seconds }) => \`Die Nachricht wird in \${seconds} s gesendet.\`,
      longTitle: "Die Nachricht konnte gerade nicht gesendet werden",
      copied: "Link kopiert",
    },
  },
});
`;
const catalogs: Catalogs = new Map([[catalogFile, readCatalog(catalogFile, catalogSource)]]);
const check = (body: string) =>
  checkToastCopySource(file, `import { exampleMessages } from "./example-messages";\n${body}`, catalogs).map(({ line, key }) => ({
    line,
    kind: key.split(" | ")[1],
  }));

test("a title has at most three words and 32 characters", () => {
  expect(isShortLabel("Gesendet")).toBe(true);
  expect(isShortLabel("Could not save")).toBe(true);
  expect(isShortLabel("Draft could not be saved")).toBe(false);
  expect(isShortLabel("Ausgangspostfachsynchronisierungsfehler")).toBe(false);
});

test("reads both catalogue languages, including message functions with placeholders", () => {
  const entries = readCatalog(catalogFile, catalogSource);
  expect(entries.get("sent")).toEqual(["Sent", "Gesendet"]);
  expect(entries.get("sendingIn")).toEqual(["The message will be sent in X s.", "Die Nachricht wird in X s gesendet."]);
});

test("accepts a short title with a description, and a short message alone", () => {
  expect(check(`toast.success(t().sendingIn({ seconds: 20 }), { title: t().sent });`)).toEqual([]);
  expect(check(`toast("Link copied");\ntoast.success(t().copied);`)).toEqual([]);
  expect(check(`toast.error(error.message, { title: "Not sent", action: { label: "Try again", onClick: retry } });`)).toEqual([]);
});

test("finds prose without a title, a dynamic message without a title, and a long title", () => {
  expect(check(`toast.success(t().sendingIn({ seconds: 20 }));`)).toEqual([{ line: 2, kind: "untitled" }]);
  expect(check(`toast.error(error instanceof Error ? error.message : t().sent);`)).toEqual([{ line: 2, kind: "untitled" }]);
  expect(check(`toast.error("Upload failed", { title: t().longTitle });`)).toEqual([{ line: 2, kind: "title" }]);
  // Either branch of a condition counts.
  expect(check(`toast.success(scheduled ? t().sendingIn({ seconds: 1 }) : t().sent);`)).toEqual([{ line: 2, kind: "untitled" }]);
});

test("finds a tone glyph passed as icon, but allows a glyph that says more", () => {
  expect(check(`toast(t().copied, { iconClass: "ti ti-alert-circle" });`)).toEqual([{ line: 2, kind: "tone-icon" }]);
  expect(check(`toast(t().sendingIn({ seconds: 20 }), { title: t().sent, iconClass: "ti ti-send" });`)).toEqual([]);
});

test("ignores other calls, tests, and the component itself", () => {
  expect(check(`notify(t().sendingIn({ seconds: 20 }));\nhandle.toast?.update("x");`)).toEqual([]);
  expect(
    checkToastCopySource("apps/cloud/services/example/src/Example.test.tsx", `toast("A whole sentence that explains a lot");`, catalogs),
  ).toEqual([]);
  expect(checkToastCopySource("packages/ui/src/feedback/toast.ts", `toast("A whole sentence that explains a lot");`, catalogs)).toEqual([]);
});

test("a v2 toast's message is its title: one sentence passes, a second sentence is a finding", () => {
  const v2 = (message: string) =>
    `import { useToast } from "@k2b/ui/v2";\nconst Example = () => {\n  const toast = useToast();\n  toast(${message}, { status: "bad" });\n};`;
  // long, but one sentence: v2 has no description to move it into, and it is never "untitled"
  expect(
    checkToastCopySource(file, v2(`"The pairing could not be cancelled, so choose Pair a device again to cancel it."`), catalogs),
  ).toEqual([]);
  expect(checkToastCopySource(file, v2('exampleMessages.resolve(["en"]).t.sendingIn({ seconds: 3 })'), catalogs)).toEqual([]);
  const two = checkToastCopySource(file, v2(`"Password changed. You are signed out everywhere else."`), catalogs);
  expect(two.map(({ key }) => key.split(" | ")[1])).toEqual(["v2-sentences"]);
  // v1's toast beside a v2 import keeps the v1 contract
  const v1 = `import { Button } from "@k2b/ui/v2";\nimport { toast } from "@k2b/ui";\ntoast.error("The pairing could not be cancelled. Choose Pair a device again to cancel it.");`;
  expect(checkToastCopySource(file, v1, catalogs).map(({ key }) => key.split(" | ")[1])).toEqual(["untitled"]);
});

test("v2's toast is known by where it comes from, not by its name: a useToast() binding or a ShowToast parameter", () => {
  const kinds = (source: string) => checkToastCopySource(file, source, catalogs).map(({ key }) => key.split(" | ")[1]);
  // a helper that takes the page's toast, under any name: a dynamic message is fine, a second sentence is a finding
  const helper = (name: string, message: string) => `import type { ShowToast } from "@k2b/ui/v2";
export const createRetryToasts = (${name}: ShowToast) => (text: string) => ${name}(${message}, { status: "bad" });`;
  expect(kinds(helper("show", "text"))).toEqual([]);
  expect(kinds(helper("toast", "text"))).toEqual([]);
  expect(kinds(helper("show", `"Saved. The list could not be refreshed."`))).toEqual(["v2-sentences"]);
  // a binding of useToast() under another name, also through an alias of the import
  const bound = `import { useToast as usePageToast } from "@k2b/ui/v2";
const Example = () => {
  const notify = usePageToast();
  notify("Password changed. You are signed out everywhere else.", { status: "ok" });
};`;
  expect(kinds(bound)).toEqual(["v2-sentences"]);
  // a ShowToast of somewhere else is no v2 toast
  expect(kinds(`import type { ShowToast } from "./toast";\nconst f = (show: ShowToast) => show("Saved. Twice.");`)).toEqual([]);
  // the name counts where it is used: v1's imported toast stays v1 beside another function's ShowToast parameter of
  // the same name, and that parameter is v2 inside its own function
  const both = `import { toast } from "@k2b/ui";
import type { ShowToast } from "@k2b/ui/v2";
export const report = (toast: ShowToast) => toast("Saved. The list could not be refreshed.");
export const legacy = () => toast("The pairing could not be cancelled. Choose Pair a device again.");`;
  expect(kinds(both)).toEqual(["v2-sentences", "untitled"]);
});

test("a name that shadows v2's hook, type or toast is no v2 toast: parameters, destructuring, catch and loops", () => {
  const kinds = (source: string) => checkToastCopySource(file, source, catalogs).map(({ key }) => key.split(" | ")[1]);
  const two = `"The pairing could not be cancelled. Choose Pair a device again."`;
  // a parameter named useToast is not v2's hook, so what it returns keeps the v1 rules
  expect(
    kinds(`import { useToast } from "@k2b/ui/v2";
export const legacy = (useToast: () => (text: string) => void) => {
  const toast = useToast();
  toast(${two});
};`),
  ).toEqual(["untitled"]);
  // a local type named ShowToast is not v2's
  expect(
    kinds(`import { useToast } from "@k2b/ui/v2";
type ShowToast = (text: string) => void;
export const legacy = (toast: ShowToast) => toast(${two});`),
  ).toEqual(["untitled"]);
  // a type is resolved among types: a value parameter named ShowToast does not hide v2's type from an annotation ...
  expect(
    kinds(`import type { ShowToast } from "@k2b/ui/v2";
export function report(ShowToast: unknown, notify: ShowToast) {
  notify(${two});
}`),
  ).toEqual(["v2-sentences"]);
  // ... and a block's own type, interface or type parameter of that name hides it, but a variable does not
  const typed = (inner: string) => `import type { ShowToast } from "@k2b/ui/v2";
export const Example = (handlers: unknown[]) => {
  if (handlers.length) {
    ${inner}
    const report = (toast: ShowToast) => toast(${two});
  }
};`;
  expect(kinds(typed("type ShowToast = (text: string) => void;"))).toEqual(["untitled"]);
  expect(kinds(typed("interface ShowToast { (text: string): void }"))).toEqual(["untitled"]);
  expect(kinds(typed("const ShowToast = 1;"))).toEqual(["v2-sentences"]);
  expect(
    kinds(`import type { ShowToast } from "@k2b/ui/v2";
export const report = <ShowToast extends (text: string) => void>(toast: ShowToast) => toast(${two});`),
  ).toEqual(["untitled"]);
  // a type-only import of useToast brings no hook
  expect(
    kinds(`import { type useToast } from "@k2b/ui/v2";
declare const useToast: () => (text: string) => void;
export const legacy = () => {
  const toast = useToast();
  toast(${two});
};`),
  ).toEqual(["untitled"]);
  // destructured, caught and looped names shadow v2's toast of the outer scope
  const shadowed = (inner: string) => `import { useToast } from "@k2b/ui/v2";
export const Example = () => {
  const toast = useToast();
  ${inner}
};`;
  expect(kinds(shadowed(`const report = ({ toast }: { toast: (text: string) => void }) => toast(${two});`))).toEqual(["untitled"]);
  expect(
    kinds(shadowed(`if (handlers) { const { toast } = handlers; toast(${two}); } else { const [toast] = list; toast(${two}); }`)),
  ).toEqual(["untitled", "untitled"]);
  expect(kinds(shadowed(`try { run(); } catch (toast) { toast(${two}); }`))).toEqual(["untitled"]);
  expect(kinds(shadowed(`for (const toast of handlers) toast(${two});`))).toEqual(["untitled"]);
  // and outside those scopes the outer toast is v2 again
  expect(kinds(shadowed(`for (const toast of handlers) toast("Saved"); toast(${two});`))).toEqual(["v2-sentences"]);
});

test("v2's own parts use v2's toast through ./toast", () => {
  const own = `import { useToast } from "./toast";
const Example = () => {
  const toast = useToast();
  toast("Umbenennen did not work.", { status: "bad" });
};`;
  expect(checkToastCopySource("packages/ui/src/v2/example.tsx", own, catalogs)).toEqual([]);
  // a part in a folder of its own reaches it with ../toast, and its own ./toast is another one
  const inFolder = "packages/ui/src/v2/example/part.tsx";
  expect(checkToastCopySource(inFolder, own.replace("./toast", "../toast"), catalogs)).toEqual([]);
  expect(checkToastCopySource(inFolder, own, catalogs).map(({ key }) => key.split(" | ")[1])).toEqual(["untitled"]);
  // elsewhere a local ./toast is no v2 toast
  expect(checkToastCopySource(file, own, catalogs).map(({ key }) => key.split(" | ")[1])).toEqual(["untitled"]);
});

test("counts sentences by their ends, not by dots inside a sentence", () => {
  expect(sentences("Saved.")).toBe(1);
  expect(sentences("Version 1.2 is ready")).toBe(1);
  expect(sentences("Saved. Reload to see it.")).toBe(2);
  expect(sentences("Gespeichert! Lade neu, um es zu sehen.")).toBe(2);
});
