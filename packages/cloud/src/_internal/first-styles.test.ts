import { expect, test } from "bun:test";
import { inflateRawSync } from "node:zlib";
import { catalogSheet } from "../../scripts/first-styles";
import { firstVisitPage, pageClasses, prepareSheet } from "./first-styles";

const classes = (html: string) => {
  const found = pageClasses(html);
  return found && [...found].filter(Boolean).sort();
};

test("finds every class that a page can hold before its islands start", () => {
  expect(classes(`<p class="a b"><p class='c'><p class=d><p CLASS = "e\n\tf">`)).toEqual(["a", "b", "c", "d", "e", "f"]);
  expect(classes(`<p class="[&amp;&gt;svg]:size-4 a">`)).toContain("[&>svg]:size-4");
  // A class that a script of the head sets at once, such as the theme. Scripts that start later are not asked.
  expect(classes(`<script>document.documentElement.classList.add("dark")</script>`)).toContain("dark");
  expect(classes(`<script type="module">x.className = "late"</script><script type="application/json">"data"</script>`)).toEqual([]);
});

test("does not answer for a page whose classes it cannot read", () => {
  expect(pageClasses(`<p class="a&nbsp;b">`)).toBeUndefined();
  expect(pageClasses(`<p class="a&#98;">`)).toBeUndefined();
  expect(pageClasses(`<p class="a`)).toBeUndefined();
  // A loose `&` is no entity.
  expect(classes(`<p class="[&_svg]:size-4">`)).toEqual(["[&_svg]:size-4"]);
});

const sheets = [prepareSheet(catalogSheet(".a{color:red}.b{color:blue}body{margin:0}", "/public/global.css"))];
const scripts = `<script type="module" data-ssr-assets="/_ssr">start()</script>`;
/** What the page holds in its head, as its content, and after it. */
const parts = (content: string, loader = scripts) => {
  const page = firstVisitPage({
    page: (...all) => all.join("<!-- -->"),
    content,
    scripts: loader,
    fonts: "<fonts>",
    sheets,
    addresses: ["/public/global.css?v=sha-1&x"],
    release: "sha-1",
  });
  const [styles, body, end] = page?.split("<!-- -->") ?? [];
  return page === undefined ? undefined : { styles: styles!, content: body!, scripts: end! };
};
const smallStyles = (html: string) => {
  const packed = /\(("[A-Za-z0-9+/=]*"),\d+,/.exec(parts(html)!.styles)![1]!;
  return inflateRawSync(Buffer.from(JSON.parse(packed), "base64")).toString();
};

test("sends the rules of the page, and the complete styles for a browser without scripts", () => {
  expect(smallStyles(`<body class="a">`)).toBe(".a{color:red}body{margin:0}");
  expect(smallStyles(`<body class="b">`)).toBe(".b{color:blue}body{margin:0}");
  expect(parts(`<body class="a">`)!.styles).toContain(`<noscript><link rel="stylesheet" href="/public/global.css?v=sha-1&x"></noscript>`);
});

test("holds the scripts of the page back until the complete styles are there", () => {
  const page = parts(`<body class="a">`)!;
  expect(page.scripts).toStartWith(`<script type="text/plain" data-ssr-assets="/_ssr">start()</script>`);
  expect(page.scripts).toContain("cloud.styles=sha-1; Path=/");
  // Nothing of the page's data can end the scripts of its head.
  expect(page.styles.match(/<\/script/g)).toHaveLength(1);
});

test("does not read the data of the islands, and never skips an element", () => {
  expect(smallStyles(`<body class="a"><solid-island><!--{"html":"class=\\"b&nbsp;c\\""}--><p>`)).toBe(".a{color:red}body{margin:0}");
  expect(smallStyles(`<body><p title="<!--"><p class="b"><p title="-->">`)).toBe(".b{color:blue}body{margin:0}");
});

test("sends the long data of the islands after what a person sees, under a name that nobody can know", () => {
  const long = `ssr-props:{"text":"${"word ".repeat(300)}"}`;
  const island = (data: string) => `<solid-island data-id="a"><!--${data}--><p>seen</p></solid-island>`;
  const { content, scripts: end } = parts(`<body>${island(long)}${island('ssr-props:{"n":1}')}`)!;
  const [, first] = /<!--(cloud-data-[\w-]+-0)-->/.exec(content)!;
  expect(content).toStartWith(`<body>${island(first!)}${island('ssr-props:{"n":1}')}<script>`);
  expect(end).toStartWith(`<script type="text/plain" id="${first}">${long}</script><script type="text/plain" data-ssr-assets=`);
  expect(parts(`<body>${island(long)}`)!.content).not.toContain(first!);
});

test("gives up for a page whose classes or whose scripts it cannot read", () => {
  expect(parts(`<body class="a&nbsp;b">`)).toBeUndefined();
  expect(parts(`<body class="a">`, `<script src="/own.js"></script>`)).toBeUndefined();
});
