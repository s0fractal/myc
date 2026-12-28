// tests/pages_test.ts — what the pages of myc.md build out of others' text: a
// document of the graph, a name taken from the address, an answer fetched from
// elsewhere. None of it may become markup that acts. The page may hold a
// directory of the visitor open, so a script in it reads their files.

import { assertEquals, assertStringIncludes } from "jsr:@std/assert@1";
import worker from "../sites/myc.md/worker.ts";

const APP = await Deno.readTextFile(
  new URL("../sites/myc.md/app.client.js", import.meta.url),
);

/** The page's own renderer, cut out of its script, over a graph of `docs`. */
function renderer(docs: Record<string, string>) {
  const cut = (from: string, to: string) => {
    const a = APP.indexOf(from), b = APP.indexOf(to, a);
    if (a < 0 || b < 0) throw new Error(`${from} .. ${to} is not there`);
    return APP.slice(a, b);
  };
  const api = (path: string) => {
    const at = decodeURIComponent(path.split("target=")[1]);
    if (!(at in docs)) return Promise.reject(new Error(`no ${at}`));
    return Promise.resolve({ source: docs[at] });
  };
  return new Function(
    "api",
    cut("function parseFrontmatterJS", "\n}\n") + "\n}\n" +
      cut("// Rendering", "function initialTarget") +
      "return renderDocument;",
  )(api) as (target: string) => Promise<string>;
}

// A small reader of HTML, as a browser splits it: every tag with its attributes.
function tags(html: string): { name: string; attrs: Record<string, string> }[] {
  const out = [];
  const rest = html.replace(/<style[^>]*>[\s\S]*?<\/style/gi, "<style></style");
  for (
    const m of rest.matchAll(
      /<([a-z][a-z0-9]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/gi,
    )
  ) {
    const attrs: Record<string, string> = {};
    for (
      const a of m[2].matchAll(
        /([^\s"'>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g,
      )
    ) attrs[a[1].toLowerCase()] = a[2] ?? a[3] ?? a[4] ?? "";
    out.push({ name: m[1].toLowerCase(), attrs });
  }
  return out;
}

const PLAIN = new Set(
  "h1 h2 h3 h4 p br strong em code pre a ul li div style".split(" "),
);
const KEPT = new Set(["class", "href", "data-fqdn", "id"]);

/** What in `html` could act, or was never written by the renderer. */
function acts(html: string): string[] {
  return tags(html).flatMap(({ name, attrs }) => [
    ...(PLAIN.has(name) ? [] : [`<${name}>`]),
    ...Object.keys(attrs).filter((a) => !KEPT.has(a)).map((a) =>
      `${name} ${a}`
    ),
    ...("href" in attrs && !/^(https?:|mailto:|[^:]*$)/i.test(attrs.href)
      ? [`href ${attrs.href}`]
      : []),
  ]);
}

const CASES: Record<string, () => Promise<void>> = {};

const HOSTILE = [
  "<img src=x onerror=alert(1)>",
  "[x](javascript:alert(1))",
  "[x](JavaScript:alert(1))",
  "[x](java\tscript:alert(1))",
  "[x](\u0001javascript:alert(1))",
  "[x](data:text/html,<script>alert(1)</script>)",
  "[x](' onmouseover=alert(1) y=')",
  '[x](" onmouseover=alert(1) y=")',
  "```[x](onmouseover=alert(1)//)\ncode\n```",
  "```' onmouseover=alert(1) y='\ncode\n```",
  "[`a`](`' onmouseover=alert(1) y='`)",
  "![' onmouseover=alert(1)](x0001_' onmouseover=alert y='.md)",
  '![a](x0001_" onmouseover=alert y=".md)',
  "\u00000\u0000 \u00001\u0000 [a](\u00000\u0000)",
  "# [x](' onclick=alert(1) y=')",
  "- **[x](' onclick=alert(1) y=')**",
];

// no text of a document becomes markup that acts
CASES["PAGE-TEXT"] = async () => {
  for (const a of HOSTILE) {
    assertEquals(acts(await renderer({ d: a })("d")), [], a);
    for (const b of HOSTILE) {
      const html = await renderer({ d: `${a} ${b}\n\n${b}${a}` })("d");
      assertEquals(acts(html), [], `${a} and ${b}`);
    }
  }
};

// a name nobody has is shown, not run
CASES["PAGE-NAME"] = async () => {
  // myc.md/<name> asks for <name>: whoever writes the link chooses it.
  for (const a of HOSTILE) {
    assertEquals(acts(await renderer({})(a)), [], a);
  }
  assertStringIncludes(
    await renderer({})("<img src=x onerror=alert(1)>"),
    "&lt;img src=x onerror=alert(1)&gt;",
  );
};

// a lens colours the page and cannot leave its element
CASES["PAGE-LENS"] = async () => {
  const lens =
    "```css\np { color: red }</style><img src=x onerror=alert(1)>\n```";
  const html = await renderer({ d: "---\nlens: l\n---\nx", l: lens })("d");
  assertStringIncludes(html, "p { color: red }");
  assertEquals(acts(html), []);
};

// what a document says is still rendered
CASES["PAGE-PLAIN"] = async () => {
  const html = await renderer({
    d: "---\na: b\n---\n# One\n\n- **b** and *i*\n\n[here](https://a.example/?a=1&b=2) " +
      "[there](x0002_b.myc.md)\n\n```ts\nconst a = '$1' < 2; // *not* [a](b)\n```\n\n`a*b*c`\n\n![e](x0002_b.myc.md)",
    "x0002_b.myc.md": "inside **$& $1**",
  })("d");
  for (
    const part of [
      "<h1>One</h1>",
      "<li><strong>b</strong> and <em>i</em></li>",
      "<a href='https://a.example/?a=1&amp;b=2' class='myc-link'>here</a>",
      "<a href='x0002_b.myc.md' class='myc-link'>there</a>",
      "<pre class='code-block'><code class='language-ts'>const a = &#39;$1&#39; &lt; 2; // *not* [a](b)\n</code></pre>",
      "<code>a*b*c</code>",
      '<div class="embedded-body"><p>inside <strong>$&amp; $1</strong></p></div>',
    ]
  ) assertStringIncludes(html, part);
};

// what was fetched is shown as text on /verify
CASES["PAGE-VERIFY"] = async () => {
  // The bundle as the browser runs it, over a page and a network of our own.
  const bad = "<img src=x onerror=alert(1)>";
  const el: Record<
    string,
    { innerHTML: string; onclick?: () => Promise<void> }
  > = { result: { innerHTML: "" }, verify: { innerHTML: "" } };
  const g = globalThis as Record<string, unknown>;
  const fetched = g.fetch;
  g.document = { getElementById: (id: string) => el[id] ?? null };
  g.fetch = (url: string) =>
    Promise.resolve(Response.json(
      url.endsWith("court-attestation.json")
        ? {
          signed_payload: JSON.stringify({
            verdict: {},
            attested_at: bad,
            envelopes: [{ body: 1, substrate_tag: bad, law_hash: bad }],
          }),
        }
        : { keys: {} },
    ));
  try {
    // Not imported: the bundle names a fallback on the network, which an import would fetch.
    const bundle = await Deno.readTextFile(
      new URL("../sites/myc.md/verify.client.js", import.meta.url),
    );
    new Function(bundle.replace(/\nexport \{[\s\S]*$/, "\n"))();
    await el.verify.onclick!();
  } finally {
    delete g.document;
    g.fetch = fetched;
  }
  const html = el.result.innerHTML;
  assertStringIncludes(html, "REJECTED");
  assertEquals(html.split("&lt;img src=x onerror=alert(1)&gt;").length, 4);
  assertEquals(tags(html).filter((t) => t.name === "img"), []);
};

// a page runs the scripts of its own address and no other
CASES["PAGE-POLICY"] = async () => {
  for (const path of ["/", "/verify", "/a-name"]) {
    const r = await worker.fetch(
      new Request("https://myc.md" + path),
      {} as Parameters<typeof worker.fetch>[1],
    );
    const said = r.headers.get("content-security-policy") ?? "";
    const rule = Object.fromEntries(
      said.split(";").map((x) => x.trim().split(" ")).map((
        [k, ...v],
      ) => [k, v]),
    );
    assertEquals(rule["default-src"], ["'none'"], path);
    assertEquals(rule["script-src"]?.[0], "'self'", path);
    assertEquals(said.match(/script-src[^;]*'unsafe-/), null, path);
    assertEquals(rule["base-uri"], ["'none'"], path);
    assertEquals(rule["form-action"], ["'none'"], path);
    // Nothing the page itself needs is shut out by it.
    const html = await r.text();
    for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)) {
      assertStringIncludes(m[1], 'src="/');
      assertEquals(m[2].trim(), "");
    }
    assertEquals(html.match(/\son[a-z]+\s*=/), null, path);
  }
};

Deno.test("pages of myc.md", async () => {
  const bad: string[] = [];
  for (const [name, check] of Object.entries(CASES)) {
    try {
      await check();
      console.log(`ok   ${name}`);
    } catch (e) {
      console.log(`FAIL ${name}: ${(e as Error).message}`);
      bad.push(name);
    }
  }
  if (bad.length) throw new Error(`failed: ${bad.join(", ")}`);
});
