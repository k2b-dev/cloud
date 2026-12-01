import { expect, test } from "bun:test";
import { checkCodePage } from "./page-gate";

const codes = async (body: string) => (await checkCodePage(body)).map((finding) => `${finding.severity}:${finding.code}`);

test("a page written with the kit passes the gate", async () => {
  expect(
    await codes(`<title>Orders</title><main class="page"><h1>Orders</h1>
      <div class="stats"><div class="stat"><span>Open</span><strong>12</strong></div></div>
      <form method="post" action="./orders"><label class="field"><span>Customer</span><input name="customer"></label>
      <button class="btn primary">Add</button></form>
      <div class="scroll"><table class="table"><thead><tr><th>A</th><th>B</th><th>C</th><th>D</th><th>E</th></tr></thead>
      <tbody><tr><td>1</td><td>2</td><td>3</td><td>4</td><td>5</td></tr></tbody></table></div>
      <img src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E" alt="Logo"></main>`),
  ).toEqual([]);
});

test("the gate names what breaks a page: accessibility, the frame's limits and phone widths", async () => {
  const found = await codes(`<main><h1>Bad</h1>
    <img src="https://example.com/a.png"><input name="q"><button></button><a href="/x"></a><form action="/save"><button formaction="/other">Go</button></form>
    <input type="password" name="secret">
    <table><tr><td>1</td><td>2</td><td>3</td><td>4</td><td>5</td></tr></table>
    <iframe src="https://example.com"></iframe>
    <style>.wide { width: 1200px } .full { min-height: 100vh } @media (min-width: 800px) { .ok { width: 900px } }</style>
    <div style="position: fixed; width: 640px">Floating</div></main>`);
  for (const code of [
    "error:page_title",
    "error:page_external_resource",
    "error:page_nested_frame",
    "error:page_credentials",
    "error:page_root_address",
    "warning:page_wide_table",
    "error:page_fixed_width",
    "error:page_viewport_height",
    "warning:page_fixed_position",
    "error:axe_image_alt",
    "error:axe_label",
    "error:axe_button_name",
    "error:axe_link_name",
  ])
    expect(found).toContain(code);
  // A width inside a media query decides for itself where it applies.
  expect(found.filter((code) => code === "error:page_fixed_width")).toHaveLength(2);
  expect(found.filter((code) => code === "error:page_root_address")).toHaveLength(3);
});

test("the gate never runs the page's scripts or loads anything", async () => {
  const marker = "__codeGateRan";
  await checkCodePage(`<title>T</title><h1>T</h1><img src=x onerror="globalThis.${marker}=1"><script>globalThis.${marker} = 1</script>`);
  expect(marker in globalThis).toBe(false);
});

test("a hostile page costs the gate's own process, never Core: too many elements, nested frames and deep trees", async () => {
  const started = performance.now();
  const many = await codes(`<title>Many</title><h1>Many</h1>${"<button>x</button>".repeat(6000)}`);
  expect(many).toEqual(["warning:page_too_large_to_check"]);
  expect(await codes('<title>Frame</title><h1>Frame</h1><iframe srcdoc=""></iframe>')).toContain("error:page_nested_frame");
  expect(await codes(`<title>Deep</title><h1>Deep</h1>${"<div>".repeat(80)}x${"</div>".repeat(80)}`)).toContain(
    "warning:page_too_deep_to_check",
  );
  expect(performance.now() - started).toBeLessThan(10_000);
}, 20_000);

test("the gate stops at its deadline and when its caller gives up", async () => {
  const controller = new AbortController();
  controller.abort();
  expect(await checkCodePage("<title>T</title>", controller.signal)).toEqual([
    { code: "page_gate_failed", severity: "warning", message: "The gate did not get to this page in time; run the test again." },
  ]);
});

test("depth is counted in the text before any DOM, template contents included, raw text and void elements not", async () => {
  const { codePageDepth } = await import("./page-gate-analysis");
  expect(codePageDepth("<div><p>a<br>b<img src=x></p></div>")).toBe(2);
  expect(codePageDepth(`<template>${"<div>".repeat(70)}</template>`)).toBe(71);
  expect(codePageDepth(`<script>${"<div>".repeat(70)}</script><p>x</p>`)).toBe(1);
  expect(codePageDepth(`<!-- ${"<div>".repeat(70)} --><p/>`)).toBe(0);
  expect(await codes(`<title>T</title><h1>T</h1><template>${"<div>".repeat(80)}</template>`)).toContain("warning:page_too_deep_to_check");
});

test("the gate opens no connection for anything the page names: preloads, images, fonts, styles, scripts or frames", async () => {
  let connections = 0;
  const listener = Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: { open: () => void connections++, data: () => {} },
  });
  try {
    const at = (path: string) => `http://127.0.0.1:${listener.port}/${path}`;
    const secure = (path: string) => `https://127.0.0.1:${listener.port}/${path}`;
    await checkCodePage(`<title>Probe</title><main><h1>Probe</h1>
      <link rel="preload" as="fetch" crossorigin="use-credentials" href="${secure("preload")}">
      <link rel="preload" as="fetch" href="${at("preload-plain")}">
      <link rel="prefetch" href="${at("prefetch")}"><link rel="modulepreload" href="${at("module")}">
      <link rel="stylesheet" href="${at("style")}"><link rel="icon" href="${at("icon")}">
      <link rel="preload" as="image" imagesrcset="${at("set")} 1x">
      <img alt="" src="${at("image")}" srcset="${at("srcset")} 2x">
      <picture><source srcset="${at("source")}"><img alt="" src="data:,x"></picture>
      <video poster="${at("poster")}" src="${at("video")}"></video>
      <style>@import url("${at("import")}"); @font-face { font-family: P; src: url("${at("font")}") } h1 { font-family: P; background: url("${at("background")}") }</style>
      <script src="${at("script")}"></script><script type="module" src="${at("module-script")}"></script>
      <iframe src="${at("frame")}"></iframe><object data="${at("object")}"></object><embed src="${at("embed")}">
      <meta http-equiv="refresh" content="0; url=${at("refresh")}"></main>`);
    await Bun.sleep(300);
    expect(connections).toBe(0);
  } finally {
    listener.stop(true);
  }
}, 30_000);
