import axeSource from "axe-core/axe.min.js" with { type: "text" };
import { type Element as DomElement, Window } from "happy-dom";
import { codeFrameDocument, codePageTitle } from "./page-contract";
import type { CodePageFinding } from "./test-contract";

/**
 * The gate's bounds, before any rule runs: findings one page returns, and the size of DOM axe reads. A page beyond them
 * gets a finding that says so instead of a check that would take the worker's whole budget.
 */
export const CODE_PAGE_GATE_LIMITS = Object.freeze({ findings: 30, elements: 1500, depth: 64 });

type AxeResult = { violations: { id: string; impact: string | null; help: string; nodes: { target: unknown[] }[] }[] };
const selector = (target: unknown[] | undefined) => (target ?? []).map(String).join(" ").slice(0, 200) || undefined;

/** Values in a style that break a phone's width (390 px), stretch the frame, or float out of the page's flow. */
function layoutFindings(styles: { text: string; target?: string }[]): CodePageFinding[] {
  const findings: CodePageFinding[] = [];
  for (const style of styles) {
    // Rules inside a media query decide for themselves at which width they apply.
    const text = style.text.replace(/@media[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, "");
    for (const match of text.matchAll(/(?:^|[;{\s])(min-width|width)\s*:\s*(\d+(?:\.\d+)?)px/g))
      if (Number(match[2]) > 390)
        findings.push({
          code: "page_fixed_width",
          severity: "error",
          message: `${match[1]}: ${match[2]}px is wider than a phone (390 px); use max-width, percentages or a media query.`,
          ...(style.target ? { target: style.target } : {}),
        });
    if (/(?:^|[;{\s])(?:min-)?height\s*:\s*100d?vh/.test(text))
      findings.push({
        code: "page_viewport_height",
        severity: "error",
        message: "A height of 100vh follows the frame, which grows with the page; let the content decide the height.",
        ...(style.target ? { target: style.target } : {}),
      });
    if (/position\s*:\s*fixed/.test(text))
      findings.push({
        code: "page_fixed_position",
        severity: "warning",
        message: "position: fixed sticks to the frame, not to the screen; the frame is as tall as the page.",
        ...(style.target ? { target: style.target } : {}),
      });
  }
  return findings;
}

const VOID_ELEMENTS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);
const RAW_TEXT = new Set(["script", "style", "textarea", "title", "xmp", "iframe", "noembed", "noframes", "noscript"]);

/**
 * How deep the page's elements nest, read in one pass over the text before any DOM is built, the contents of
 * `<template>` included. Text inside raw-text elements, comments and declarations do not count.
 */
export function codePageDepth(body: string): number {
  let depth = 0;
  let deepest = 0;
  const tag = /<!--[\s\S]*?(?:-->|$)|<![^>]*>|<\/([a-zA-Z][\w-]*)[^>]*>|<([a-zA-Z][\w-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g;
  for (let match = tag.exec(body); match; match = tag.exec(body)) {
    if (match[1]) {
      depth = Math.max(0, depth - 1);
      continue;
    }
    const name = match[2]?.toLowerCase();
    if (!name) continue;
    if (VOID_ELEMENTS.has(name) || match[3]?.trimEnd().endsWith("/")) continue;
    deepest = Math.max(deepest, ++depth);
    if (RAW_TEXT.has(name)) {
      const close = body.toLowerCase().indexOf(`</${name}`, tag.lastIndex);
      tag.lastIndex = close < 0 ? body.length : close;
    }
  }
  return deepest;
}

/**
 * Cloud's quality gate for one Code page: the page as the frame holds it, read by a DOM without layout and without
 * running any of the page's scripts, then axe's accessibility rules that need no layout, and checks for what breaks
 * a page on a phone or inside the frame. It never loads anything: no script, style, image or frame.
 */
export async function analyzeCodePage(body: string): Promise<CodePageFinding[]> {
  const findings: CodePageFinding[] = [];
  if (!codePageTitle(body))
    findings.push({ code: "page_title", severity: "error", message: "The page has no <title>; Cloud shows its title outside the frame." });
  // Counted in the text, before a DOM exists: a page of thousands of elements is reported, not parsed.
  const tags = body.match(/<[a-zA-Z]/g)?.length ?? 0;
  if (tags > CODE_PAGE_GATE_LIMITS.elements) {
    findings.push({
      code: "page_too_large_to_check",
      severity: "warning",
      message: `The page has ${tags} elements; the gate checks pages of up to ${CODE_PAGE_GATE_LIMITS.elements}. Page through long lists instead.`,
    });
    return findings;
  }
  if (codePageDepth(body) > CODE_PAGE_GATE_LIMITS.depth) {
    findings.push({
      code: "page_too_deep_to_check",
      severity: "warning",
      message: `The page nests elements deeper than ${CODE_PAGE_GATE_LIMITS.depth} levels; the gate checks flatter pages.`,
    });
    return findings;
  }
  const window = new Window({
    url: "https://code-page.invalid/",
    settings: {
      // No resource the page names is ever requested: preloads, images, fonts, styles, scripts, frames. Every
      // request Happy DOM would send gets an empty refusal instead, before it leaves the process.
      fetch: {
        interceptor: {
          beforeAsyncRequest: async ({ window }) => new window.Response(null, { status: 403 }),
          beforeSyncRequest: ({ request, window }) => ({
            status: 403,
            statusText: "Forbidden",
            ok: false,
            url: request.url,
            redirected: false,
            headers: new window.Headers(),
            body: null,
          }),
        },
      },
      disableJavaScriptEvaluation: true,
      disableJavaScriptFileLoading: true,
      disableCSSFileLoading: true,
      disableIframePageLoading: true,
      disableComputedStyleRendering: true,
      navigation: { disableMainFrameNavigation: true, disableChildFrameNavigation: true, disableChildPageNavigation: true },
    },
  });
  try {
    const document = window.document;
    document.write(codeFrameDocument({ body, locale: "en", theme: "light" }));
    // The page's own markup only: Cloud's head carries a script by design.
    for (const element of document.body.querySelectorAll(
      "script[src], link[href], img[src], source[src], video[src], audio[src], iframe, object, embed",
    )) {
      const address = element.getAttribute("src") ?? element.getAttribute("href") ?? "";
      const tag = element.tagName.toLowerCase();
      if (tag === "iframe" || tag === "object" || tag === "embed")
        findings.push({ code: "page_nested_frame", severity: "error", message: `<${tag}> cannot load inside a Code page.`, target: tag });
      else if (!/^(?:data|blob):/i.test(address))
        findings.push({
          code: "page_external_resource",
          severity: "error",
          message: `${tag} loads "${address.slice(0, 120)}", which the frame blocks; inline the file as a data: URL or SVG, or read data from an own route with fetch("./…").`,
          target: tag,
        });
    }
    // As on any website, "/x" is the Cloud's root, outside this Code; the page's own addresses are relative.
    for (const element of document.body.querySelectorAll("a[href], area[href], form[action], [formaction]")) {
      const attribute = element.hasAttribute("formaction") ? "formaction" : element.hasAttribute("action") ? "action" : "href";
      const address = element.getAttribute(attribute) ?? "";
      if (address.startsWith("/") && !address.startsWith("//"))
        findings.push({
          code: "page_root_address",
          severity: "error",
          message: `${attribute}="${address.slice(0, 120)}" names the Cloud's root, outside this Code; write it relative to the page, such as ".${address.slice(0, 120)}".`,
          target: element.tagName.toLowerCase(),
        });
    }
    for (const input of document.body.querySelectorAll(
      'input[type="password" i], input[autocomplete*="password" i], input[autocomplete="one-time-code" i]',
    ))
      findings.push({
        code: "page_credentials",
        severity: "error",
        message: "A Code page never asks for passwords or codes; Cloud warns visitors not to enter them.",
        target: input.getAttribute("name") ? `input[name="${input.getAttribute("name")}"]` : "input",
      });
    for (const table of document.body.querySelectorAll("table"))
      if ((table.querySelector("tr")?.children.length ?? 0) > 4 && !table.closest(".scroll"))
        findings.push({
          code: "page_wide_table",
          severity: "warning",
          message: 'A table with more than four columns needs <div class="scroll"> around it, or it overflows a phone.',
          target: "table",
        });
    findings.push(
      ...layoutFindings([
        ...[...document.body.querySelectorAll("style")].map((style) => ({ text: style.textContent ?? "" })),
        ...[...document.body.querySelectorAll("[style]")].map((element) => ({
          text: `{${element.getAttribute("style")}}`,
          target: element.tagName.toLowerCase(),
        })),
      ]),
    );
    // Nested frames are already named; axe never enters one, and none stays for it to try.
    for (const frame of document.body.querySelectorAll("iframe, frame, object, embed")) frame.remove();
    let depth = 0;
    for (
      let level: DomElement[] = document.body.firstElementChild ? [document.body] : [];
      level.length;
      level = level.flatMap((element) => [...element.children])
    ) {
      if (++depth > CODE_PAGE_GATE_LIMITS.depth || level.length > CODE_PAGE_GATE_LIMITS.elements) {
        findings.push({
          code: "page_too_deep_to_check",
          severity: "warning",
          message: `The page nests elements deeper than ${CODE_PAGE_GATE_LIMITS.depth} levels; the gate checked it without accessibility rules.`,
        });
        return findings.slice(0, CODE_PAGE_GATE_LIMITS.findings);
      }
    }
    // axe runs in the page's DOM; it is Cloud's script, the page's own scripts stay off.
    window.eval(axeSource);
    const axe = (window as unknown as { axe: { run: (context: unknown, options: unknown) => Promise<AxeResult> } }).axe;
    const result = await axe.run(document, {
      iframes: false,
      resultTypes: ["violations"],
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "best-practice"] },
      // Without layout these rules cannot measure: colours, sizes and scrolling need the browser.
      rules: { "color-contrast": { enabled: false }, "target-size": { enabled: false }, "scrollable-region-focusable": { enabled: false } },
    });
    for (const violation of result.violations)
      for (const node of violation.nodes.slice(0, 3)) {
        const target = selector(node.target);
        findings.push({
          code: `axe_${violation.id.replaceAll("-", "_")}`,
          severity: violation.impact === "critical" || violation.impact === "serious" ? "error" : "warning",
          message: violation.help,
          ...(target ? { target } : {}),
        });
      }
    return findings.slice(0, CODE_PAGE_GATE_LIMITS.findings);
  } catch (error) {
    // A page the DOM or axe cannot read is a finding the author can act on, never a failed test run.
    findings.push({
      code: "page_gate_failed",
      severity: "warning",
      message: `The gate could not read this page (${error instanceof Error ? error.message.slice(0, 120) : "unknown error"}); check its markup.`,
    });
    return findings.slice(0, CODE_PAGE_GATE_LIMITS.findings);
  } finally {
    await window.happyDOM.close();
  }
}
