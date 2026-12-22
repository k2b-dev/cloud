import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { rule } from "./app-navigation";

async function check(files: Record<string, string>) {
  const root = await mkdtemp(join(tmpdir(), "cloud-app-navigation-"));
  try {
    await writeFile(join(root, "package.json"), JSON.stringify({ workspaces: { packages: ["packages/orders"] } }));
    for (const [file, text] of Object.entries(files)) {
      const path = join(root, "packages/orders/src", file);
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

test("URL changes and history traversal belong to SSR, scroll snapshots and test fixtures do not", async () => {
  const findings = await check({
    "frontend/list.tsx": `history.pushState(null, "", "/app/orders");
window.history.replaceState({}, "", href);
window.addEventListener("popstate", update);
history.replaceState({ ...history.state, scroll }, "");`,
    "pages/auth/login.tsx": 'history.replaceState(null, "", "/auth");',
    "frontend/list.browser.test.ts": 'history.pushState(null, "", "/other");',
  });
  expect(findings.map((f) => f.line)).toEqual([1, 2, 3]);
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
