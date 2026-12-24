import { expect, test } from "bun:test";
import { collectMessages, confirmDangerFindings, type Messages } from "./confirm-danger";
import { parseSource } from "./files";

const check = (body: string, catalog = "") => {
  const messages: Messages = new Map();
  collectMessages(parseSource("messages.ts", catalog).sourceFile, messages);
  return confirmDangerFindings(
    "apps/cloud/services/example/src/Screen.tsx",
    `import { Button, confirm, Dialog, Menu } from "@k2b/ui/v2";\n${body}`,
    messages,
  );
};

test("a question that takes something away without the red button is found by its text and by its message key", () => {
  for (const question of [
    `{ title: "Delete invoice?", confirm: "Delete" }`,
    `{ title: "Rechnung 7 löschen?", confirm: "Ja" }`,
    `{ title: t().deleteQuestion({ name }), description: t().deleteDetail, confirm: t().yes }`,
    `{ title: t().question, confirm: t().tokenRevokeConfirm }`,
    `{ title: t().question, confirm: paused ? t().pause : t().remove }`,
    `{ title: t().question, confirm: \`\${t().discard} (3)\` }`,
  ])
    expect(check(`await Dialog.confirm(${question});`)).toHaveLength(1);
});

test("a message key that says nothing is read in the catalogs, where every catalog that has it must agree", () => {
  const ask = `await confirm({ title: t().question, confirm: t().clear });`;
  const catalog = (en: string, de: string) => `i18n.define({ messages: { en: { clear: "${en}" }, de: { clear: "${de}" } } });`;
  expect(check(ask, catalog("Clear", "Entfernen"))).toHaveLength(1);
  expect(check(ask, catalog("Clear up", "Klären"))).toEqual([]);
  expect(check(ask, catalog("Clear", "Entfernen") + catalog("Clear up", "Klären"))).toEqual([]);
});

test("a question that a helper builds or a call completes is found where it is written", () => {
  expect(check(`export const removeQuestion = (t: Words) => ({ title: t.removeFromShift, confirm: t.remove });`)).toHaveLength(1);
  expect(check(`await Dialog.confirm({ ...question, confirm: t().delete });`)).toHaveLength(1);
});

test("a red question, one that takes nothing away, and one that explains its blue button pass", () => {
  for (const question of [
    `{ title: "Delete invoice?", confirm: "Delete", danger: true }`,
    `{ title: t().question, confirm: next ? t().grant : t().revoke, danger: !next }`,
    `{ title: "Leave this page?", confirm: "Leave" }`,
    `{ title: "Restore the deleted invoice?", confirm: "Restore" }`,
    `{ title: "Gelöschte Rechnung wiederherstellen?", confirm: "Wiederherstellen" }`,
    `{ title: "Remove the filter?", confirm: "Remove", danger: false /* only the view changes */ }`,
  ])
    expect(check(`await Dialog.confirm(${question});`)).toEqual([]);
  expect(check(`await Dialog.confirm({ title: "Delete invoice?", confirm: "Delete", danger: false });`)).toHaveLength(1);
});

test("the sentence of an assistant's approval is no question of a page", () => {
  expect(check(`const question = ask({ action: "Delete event", running: "Deleting", confirm: "Delete" });`)).toEqual([]);
});

test("a v1 question needs its danger variant", () => {
  expect(check(`await prompts.confirm(t().body, { title: t().deleteNote, confirmText: t().delete });`)).toHaveLength(1);
  expect(check(`await prompts.confirm(t().discardUnsaved);`)).toHaveLength(1);
  expect(check(`await prompts.confirm(t().body, { title: t().deleteNote, variant: "danger" });`)).toEqual([]);
  expect(check(`await sharedPrompts.confirm(t().body, { title: t().discardTitle, variant: "danger", confirmText: t().discard });`)).toEqual(
    [],
  );
  expect(check(`await prompts.confirm(t().body, { title: t().rename, confirmText: t().save });`)).toEqual([]);
});

test("a question of an app's own settings dialog needs danger as well", () => {
  expect(check(`await settings.confirm(t().body, { title: t().sure, confirmText: t().deleteView });`)).toHaveLength(1);
  expect(check(`await settings.confirm(t().body, { title: t().sure, confirmText: t().deleteView, danger: true });`)).toEqual([]);
  expect(check(`await settings.confirm(t().body, { title: t().sure, confirmText: t().pause });`)).toEqual([]);
});

test("a primary button and a menu entry that take something away are red too", () => {
  expect(check(`const foot = <Button variant="primary" onClick={go}>{t().deleteForever}</Button>;`)).toHaveLength(1);
  expect(check(`const foot = <Button variant="primary" onClick={go}>Delete</Button>;`)).toHaveLength(1);
  expect(check(`const foot = <Button variant="primary" danger onClick={go}>{t().deleteForever}</Button>;`)).toEqual([]);
  expect(check(`const foot = <Button variant="primary" onClick={go}>{t().save}</Button>;`)).toEqual([]);
  const menu = (entry: string) =>
    check(`const more = <Menu items={[{ label: t().edit, onClick: edit }, ...(owner ? [${entry}] : [])]} />;`);
  expect(menu(`{ label: t().delete, icon: "trash", onClick: remove }`)).toHaveLength(1);
  expect(menu(`{ label: t().delete, icon: "trash", danger: true, onClick: remove }`)).toEqual([]);
  // a decision against red needs its reason on a button as well
  expect(check(`const foot = <Button variant="primary" danger={false} onClick={go}>Delete</Button>;`)).toHaveLength(1);
  expect(
    check(`const foot = <Button variant="primary" danger={false /* comes back with one press */} onClick={go}>Remove</Button>;`),
  ).toEqual([]);
});

test("a quiet button, also one of a symbol alone, is red when it deletes, removes or revokes", () => {
  expect(check(`const end = <Button variant="ghost" icon="x" label={t().revokeKey({ name })} onClick={go} />;`)).toHaveLength(1);
  expect(check(`const end = <Button variant="ghost" icon="x" label="Remove the key" onClick={go} />;`)).toHaveLength(1);
  expect(check(`const end = <Button variant="text" onClick={go}>{t().removePeriod}</Button>;`)).toHaveLength(1);
  // a bin says it without its name
  expect(check(`const end = <Button variant="ghost" icon="trash" label={props.label} onClick={go} />;`)).toHaveLength(1);
  expect(check(`const end = <Button danger variant="ghost" icon="trash" label={t().deleteKey} onClick={go} />;`)).toEqual([]);
  expect(check(`const end = <Button variant="danger" onClick={go}>{t().deletePhoto}</Button>;`)).toEqual([]);
  // v1's button has no `danger`: the finding names its red variant
  const [old] = confirmDangerFindings(
    "page.tsx",
    `import { Button } from "@k2b/ui";\nimport { Field } from "@k2b/ui/v2";\nconst end = <Button variant="ghost" onClick={go}>{t().removeLogo}</Button>;`,
  );
  expect(old?.message).toContain('`variant="danger"`');
});

test("what only closes, a link to the trash, a quiet Discard beside Save and a stated reason pass", () => {
  expect(check(`const x = <Button variant="ghost" icon="x" closes label={t().close} onClick={go} />;`)).toEqual([]);
  expect(check(`const x = <Button variant="ghost" icon="x" label={t().close} onClick={go} />;`)).toEqual([]);
  expect(check(`const way = <Button icon="trash" href="/trash">{t().trash}</Button>;`)).toEqual([]);
  expect(check(`const bar = <Button onClick={reset}>{t().discard}</Button>;`)).toEqual([]);
  expect(check(`const bar = <Button variant="primary" onClick={reset}>{t().discard}</Button>;`)).toHaveLength(1);
  expect(
    check(`const chip = <Button danger={false /* a filter goes, nothing is lost */} icon="x" label={t().removeFilter} onClick={go} />;`),
  ).toEqual([]);
});

test("a menu entry is found where it is made: in a constant, in a function and in a list of its own", () => {
  const entry = `{ label: t().delete, onClick: remove }`;
  expect(check(`const items = () => [${entry}]; const more = <Menu items={items()} />;`)).toHaveLength(1);
  expect(check(`function items() { return [${entry}]; } const more = <Menu items={[...items()]} />;`)).toHaveLength(1);
  expect(check(`export const items = (row: Row): MenuEntry[] => [${entry}];`)).toHaveLength(1);
  expect(check(`export const items: MenuItem[] = [${entry.replace("label", "danger: true, label")}];`)).toEqual([]);
  // the v1 menu says it with its variant
  expect(check(`const items = (): DropdownItem[] => [{ label: t().unlink, action: go }];`)).toHaveLength(1);
  expect(check(`const items = (): DropdownItem[] => [{ label: t().unlink, variant: "danger", action: go }];`)).toEqual([]);
});

test("an action as data that takes something away is red wherever a component takes it", () => {
  const remove = `{ label: t().delete, icon: "trash", onClick: remove }`;
  const red = `{ label: t().delete, icon: "trash", danger: true, onClick: remove }`;
  for (const place of [
    (action: string) => `const row = <Row lines={["7"]} action={${action}} />;`,
    (action: string) =>
      `const key = <Section title="Key" actions={set ? [{ label: t().replace, onClick: replace }, ${action}] : undefined} />;`,
    (action: string) =>
      `const bar = <StatusRow lead="" selection={{ count: "3", actions: [${action}], clear: { label: t().close, onClick } }} />;`,
    (action: string) => `const note = <Notice deeds={[...(kept ? [${action}] : [])]}>x</Notice>;`,
    (action: string) => `const actions = () => [${action}]; const key = <Section title="Key" actions={actions()} />;`,
    (action: string) => `const nav = [{ label: "Reports", items: [{ label: "7", href: "/7", menu: [${action}] }] }];`,
    (action: string) => `const deed = () => ({ busy, action: (): Action => (${action}) });`,
    (action: string) => `const deed: Action = ${action};`,
  ]) {
    expect(check(place(remove))).toHaveLength(1);
    expect(check(place(red))).toEqual([]);
  }
  // a component of an app around a `Notice` stands in a file that imports nothing of v2
  const wrapped = (action: string) =>
    confirmDangerFindings("apps/cloud/services/example/src/Editor.tsx", `const note = <DeviceNotice deeds={[${action}]} />;`);
  expect(wrapped(remove)).toHaveLength(1);
  expect(wrapped(red)).toEqual([]);
});

test("an action that only turns red while it deletes, one that says why it is not, and one that is red by its place pass", () => {
  for (const source of [
    `const row = <Row lines={["7"]} action={{ label: done ? t().reload : t().delete, danger: !done, onClick: go }} />;`,
    `const row = <Row lines={["7"]} action={{ label: t().remove, danger: false /* one press brings it back */, onClick: go }} />;`,
    `const zone = <DangerZone label="x" items={[{ title: "x", text: "y", action: { label: t().delete, onClick: go } }]} />;`,
    `const none = <Empty inlineAction={{ label: t().removeFilter, onClick: go }} />;`,
    `const row = <Row lines={["7"]} action={{ label: t().edit, onClick: () => ask({ label: t().delete, onClick: go }) }} />;`,
  ])
    expect(check(source)).toEqual([]);
});
