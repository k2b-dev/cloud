import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { rule } from "./app-navigation";

async function check(files: Record<string, string>, id = "orders") {
  const root = await mkdtemp(join(tmpdir(), "cloud-app-navigation-"));
  try {
    await writeFile(join(root, "package.json"), JSON.stringify({ workspaces: { packages: ["packages/orders"] } }));
    for (const [file, text] of Object.entries(files)) {
      const path = join(root, "packages", id, "src", file);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, text);
    }
    return await rule.run({ workspaceRoot: root, fix: false, flags: new Set() });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("all built-in page roots of an app opt in, including its separate admin pages", async () => {
  const routes = 'routes: ["/app/orders", "/admin/orders", "/api/orders", "/public/orders"]';
  expect(await check({ "config.ts": `defineApp({ ${routes}, pageSwap: ["/app/orders"] })` })).toEqual([
    expect.objectContaining({ message: expect.stringContaining("/admin/orders") }),
  ]);
  expect(await check({ "config.ts": `defineApp({ ${routes}, pageSwap: true })` })).toEqual([]);
  expect(await check({ "config.ts": 'defineApp({ routes: ["/me","/code","/admin","/auth"] })' })).toHaveLength(3);
  expect(await check({ "config.ts": 'defineApp({ routes: ["/tools"], pageSwap: ["/tools"] })' })).toEqual([]);
});

test("the navigation library owns address changes, traversals and list progress in application pages", async () => {
  const findings = await check({
    "frontend/list.tsx": `history.pushState(null, "", "/app/orders");
window.history.replaceState({}, "", href);
window.addEventListener("popstate", update);
history.replaceState({ ...history.state, scroll }, "");
globalThis.history.pushState({ rows: 60 }, "");
savePageState({ scroll, rows: 60 });
replaceUrl(href);`,
    "pages/auth/login.tsx": 'history.replaceState(null, "", "/auth");',
    "frontend/list.browser.test.ts": 'history.pushState(null, "", "/other");',
  });
  expect(findings.map((f) => f.line)).toEqual([1, 2, 3, 4, 5]);
  expect(findings[3]?.message).toContain("savePageState");
});

test("the current window cancels pending navigation even when leaving the app, and a separate tab keeps its own location", async () => {
  const findings = await check({
    "frontend/orders.tsx": `window.location.assign(href);
location.replace("/app/orders");
document.location.href = target;
globalThis.location = url;
tab.location.replace(file);
popup.location.href = destination;
const here = location.href;
documentNavigate(login);
await swapPage(link);`,
  });
  expect(findings.map((f) => f.line)).toEqual([1, 2, 3, 4]);
});

test("an embedded app hands navigation to its host and keeps normal link behavior on SSR", async () => {
  const findings = await check({
    "frontend/orders.tsx": `window.parent.location.assign(link);
window.top?.location.replace(new URL(href));
const manual = <a href={href} onClick={(event) => {
  if (event.ctrlKey || event.metaKey) return;
  event.preventDefault();
  openOrder();
}}>Show</a>;
const view = <Link href={href} onNavigate={navigateOrder} />;
const native = <a download href={file} onClick={(event) => event.stopPropagation()} />;
const drag = <a href={href} onDragStart={(event) => event.preventDefault()} />;
const analytics = <a href={href} onClick={(event) => report(event.metaKey)} />;`,
  });
  expect(findings.map((f) => f.line)).toEqual([1, 2, 3]);
});

test("a Back or Forward handler never adds an entry, whether it is written inline or named", async () => {
  const findings = await check({
    "frontend/orders.tsx": `listenPopState(({ url }) => {
  if (dirty()) return navigate(current(), { scroll: "preserve" });
  void load(url).catch(() => commitHistory(shown()));
  navigate(shown(), { replace: false });
  navigate(shown(), { replace: back });
});
const onBack = async () => {
  if (locked()) navigate(current());
};
function onForward() {
  navigate(shown(), { replace: true });
}
listenPopState(onBack);
listenPopState(onForward);
navigate(next());`,
  });
  expect(findings.map((f) => f.line)).toEqual([2, 3, 4, 8]);
});

test("unsaved input is kept on page swaps too, also in the platform's own forms", async () => {
  const guard = 'window.addEventListener("beforeunload", warn);';
  const files = {
    "frontend/form.tsx": guard,
    "frontend/editor.tsx": `onBeforeLeave(ask);\n${guard}`,
    "frontend/note.tsx": "protectUnsavedInput({ dirty, confirm });",
  };
  for (const id of ["orders", "cloud"]) {
    const findings = await check(files, id);
    expect(findings.map((f) => f.file.split("/").at(-1))).toEqual(["form.tsx"]);
  }
  expect(await check({ "shell.ts": 'window.addEventListener("popstate", update);' }, "cloud")).toEqual([]);
});
