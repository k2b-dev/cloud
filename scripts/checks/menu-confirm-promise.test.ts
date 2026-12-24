import { expect, test } from "bun:test";
import { menuConfirmFindings } from "./menu-confirm-promise";

const check = (body: string) =>
  menuConfirmFindings("apps/cloud/services/example/src/Menu.tsx", `import { Menu, Dialog, confirm as ask } from "@k2b/ui/v2";\n${body}`);

test("rejects direct, named and transitive confirmation promises returned by menu entries", () => {
  for (const handler of [
    "async () => { await Dialog.confirm({}); }",
    "remove",
    "() => remove()",
    "() => { return remove(); }",
    "() => indirectly()",
  ])
    expect(
      check(
        `const remove = async () => { await ask({}); }; const indirectly = () => remove(); const items = [{ label: "Delete", onClick: ${handler} }];`,
      ),
    ).toHaveLength(1);
});

test("rejects a returned mutation whose onBefore opens the confirmation", () => {
  expect(
    check(
      `const remove = mutation.create({ onBefore: async () => { await Dialog.confirm({}); }, mutation: async () => {} }); const items = [{label: "Delete", onClick: () => remove.mutate()}];`,
    ),
  ).toHaveLength(1);
});

test("accepts detached launchers and ordinary async menu requests", () => {
  for (const handler of [
    "() => void remove()",
    "() => { void remove(); }",
    "() => { remove(); }",
    "async () => { await fetch('/delete'); }",
  ])
    expect(check(`const remove = async () => { await ask({}); }; const items = [{label: "Delete", onClick: ${handler}}];`)).toEqual([]);
});

test("resolves imported aliases and lexical shadows without confusing unrelated confirms", () => {
  expect(check(`function row(ask: () => Promise<void>) { return [{label: "Refresh", onClick: () => ask()}]; }`)).toEqual([]);
  expect(
    menuConfirmFindings(
      "Menu.tsx",
      `import { Dialog as Modal } from "@k2b/ui/v2"; const items = [{label: "Delete", onClick: () => Modal.confirm({})}];`,
    ),
  ).toHaveLength(1);
});

test("accepts async buttons outside menu entry objects and ignores strings", () => {
  expect(
    check(`const explanation = 'onClick: () => Dialog.confirm({})'; const button = <Button onClick={async () => await ask({})} />;`),
  ).toEqual([]);
});

test("accepts synchronous launchers, imported launch helpers and DangerZone actions", () => {
  expect(
    check(
      `import { afterMenu } from "./after-menu"; const remove = async () => { await ask({}); }; const open = () => { void remove(); }; const items = [{label: "Delete", onClick: () => open()}, {label: "Delete", onClick: afterMenu(remove)}]; const zone = { action: {label: "Delete", onClick: remove} };`,
    ),
  ).toEqual([]);
});

test("terminates recursive local callbacks", () => {
  expect(check(`const loop = () => loop(); const items = [{label: "Loop", onClick: loop}];`)).toEqual([]);
});

test("rejects conditional callbacks, logical returns and promise continuations", () => {
  for (const handler of [
    "ok ? remove : undefined",
    "() => ok && remove()",
    "() => ok || remove()",
    "() => ok ?? remove()",
    "() => ask({}).then(yes => yes && go())",
    "() => Promise.resolve().then(() => ask({}))",
    "() => ask({}).catch(() => {})",
    "() => ask({}).finally(() => {})",
  ])
    expect(check(`const remove = async () => { await ask({}); }; const items = [{label: "Delete", onClick: ${handler}}];`)).toHaveLength(1);
});

test("rejects keyed mutation confirmations", () => {
  expect(
    check(
      `const act = mutation.keyed(() => ({onBefore: async () => { await Dialog.confirm({}); }, mutation: async () => {}})); const items = [{label: "Delete", onClick: () => act("k").mutate()}];`,
    ),
  ).toHaveLength(1);
});

test("rejects shorthand, method and quoted menu handlers", () => {
  for (const entry of [
    "{label, onClick}",
    "{label, onClick() { return remove(); }}",
    '{label, "onClick": remove}',
    '{"label": label, onClick: remove}',
  ])
    expect(
      check(`const label = "Delete"; const remove = async () => { await ask({}); }; const onClick = remove; const items = [${entry}];`),
    ).toHaveLength(1);
});
