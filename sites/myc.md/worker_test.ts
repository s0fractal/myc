import worker from "./worker.ts";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

Deno.test("myc.md worker serves the PWA shell", async () => {
  const response = await worker.fetch(new Request("https://myc.md/"));
  assert(response.status === 200, "root should return 200");
  assert(
    response.headers.get("content-type")?.includes("text/html"),
    "root should be html",
  );
  const body = await response.text();
  assert(
    body.includes("local-first resolver shell"),
    "shell text should render",
  );
  assert(body.includes("/manifest.webmanifest"), "manifest should be linked");
  assert(body.includes("tab-summary"), "shell should include summary tab");
  assert(
    body.includes("tab-availability"),
    "shell should include access tab",
  );
  assert(
    body.includes("availability-badge"),
    "shell should show availability badge",
  );
  assert(body.includes("version-value"), "shell should show resolver version");
  assert(body.includes("graph-report"), "shell should show graph report");
  assert(body.includes("load-graph-btn"), "shell should include graph loader");
  assert(
    body.includes("verification-btn"),
    "shell should include verification receipt button",
  );
  assert(
    body.includes("adapter-dry-run-btn"),
    "shell should include adapter dry-run button",
  );
  assert(body.includes("adapter-input"), "shell should include adapter input");
  assert(body.includes("edge-list"), "shell should include edge list");
  assert(
    body.includes("connection-note"),
    "shell should include connection note",
  );
  assert(body.includes("retry-btn"), "shell should include retry button");

  const app = await worker.fetch(new Request("https://myc.md/app.js"));
  assert(app.status === 200, "app script should return 200");
  const appBody = await app.text();
  assert(
    appBody.includes("/availability?target="),
    "app should call availability endpoint",
  );
  assert(
    appBody.includes("/adapter-dry-run?adapter="),
    "app should call adapter dry-run endpoint",
  );
  assert(
    appBody.includes("/verification"),
    "app should call verification endpoint",
  );
  assert(
    appBody.includes("/verification-source?name="),
    "app should call verification source endpoint",
  );
  assert(
    appBody.includes("VerificationReceipt"),
    "app should render verification receipts in index list",
  );
  assert(
    appBody.includes("/verify-projections"),
    "app should verify generated projections",
  );
  assert(
    appBody.includes("index_synced"),
    "app should show projection freshness fields",
  );
});

Deno.test("myc.md worker serves manifest and service worker", async () => {
  const manifest = await worker.fetch(
    new Request("https://myc.md/manifest.webmanifest"),
  );
  assert(manifest.status === 200, "manifest should return 200");
  const manifestBody = await manifest.json();
  assert(manifestBody.name === "myc.md", "manifest name should match");

  const serviceWorker = await worker.fetch(new Request("https://myc.md/sw.js"));
  assert(serviceWorker.status === 200, "service worker should return 200");
  const swBody = await serviceWorker.text();
  assert(swBody.includes("CACHE_NAME"), "service worker should cache shell");
});

Deno.test("myc.md worker falls back to shell for FQDN routes", async () => {
  const response = await worker.fetch(
    new Request("https://task.s0fractal.h.38bfd1d80cb9.myc.md/"),
  );
  assert(response.status === 200, "subdomain route should return shell");
  const body = await response.text();
  assert(body.includes("graph-canvas"), "shell should include graph canvas");
});

// --- provenance-corruption guard (GOAL: adversary / notary) ---
// The PWA JS lived INSIDE a `const JS = \`…\`` template literal, which silently
// ate the backslashes in every regex + string escape (\/ → /, "…\n" → a real
// newline), so the served app.js was a SYNTAX ERROR and the whole PWA never ran
// on the deployed site — the commitment/frontmatter code was dead. The durable
// fix moved the JS to `app.client.js`, served VERBATIM (import … type "text"),
// where single backslashes are correct normal JS. These guards red the instant
// the corruption returns: worker.ts must carry no JS blob (→ no `\\`), and the
// verbatim client must keep single backslashes (a `\\` there means someone
// re-introduced template-literal doubling).
const WORKER_SRC = Deno.readTextFileSync(
  new URL("./worker.ts", import.meta.url),
);
const CLIENT_SRC = Deno.readTextFileSync(
  new URL("./app.client.js", import.meta.url),
);

Deno.test("PWA sources are not escape-corrupted (zero double-backslashes)", () => {
  const wd = WORKER_SRC.match(/\\\\/g)?.length ?? 0;
  const cd = CLIENT_SRC.match(/\\\\/g)?.length ?? 0;
  assert(
    wd === 0 && cd === 0,
    `escape corruption: worker.ts has ${wd} and app.client.js has ${cd} double-backslash sequence(s). The verbatim client needs SINGLE backslashes; a double means the template-literal doubling was re-introduced, which would break the regexes + commitment separator.`,
  );
});

Deno.test("app.client.js commitment uses the canonical formula (fqdn + real newline + body.trimEnd)", () => {
  assert(
    CLIENT_SRC.includes('fqdn + "\\n" + contentBody.trimEnd()'),
    "the PWA commitment must hash fqdn + a real newline + body.trimEnd(), matching src/x0200_resolve.ts canonicalCommitment (conformance vector 0cd0ac37…)",
  );
});

Deno.test("myc.md worker publishes the omega mesh relay multiaddr (CONNECT resonance)", async () => {
  const response = await worker.fetch(
    new Request("https://myc.md/.well-known/omega-relay"),
  );
  assert(response.status === 200, "relay endpoint should return 200");
  const body = await response.text();
  assert(
    body.startsWith("/dns4/relay.myc.md/tcp/443/wss/p2p/"),
    "should serve the relay wss multiaddr (the mesh bootstrap)",
  );
});

// --- witness→publish gate (structural). The full signature gate (valid witness
// accepted, bad-sig + unknown-voice rejected) is validated live end-to-end; here
// we lock the non-network structural guards. ---
const mockEnv = () => {
  const m = new Map<string, string>();
  return {
    MYC_PUBLISHED: {
      get: (k: string) => Promise.resolve(m.get(k) ?? null),
      put: (k: string, v: string) => {
        m.set(k, v);
        return Promise.resolve();
      },
    },
  };
};

Deno.test("/publish requires a store, valid json, and a witness", async () => {
  // no KV store bound → 503 (never silently drops a publish)
  let r = await worker.fetch(
    new Request("https://myc.md/publish", { method: "POST", body: "{}" }),
    {},
  );
  assert(r.status === 503, "no store → 503");
  // malformed json → 400
  r = await worker.fetch(
    new Request("https://myc.md/publish", { method: "POST", body: "nope" }),
    mockEnv(),
  );
  assert(r.status === 400, "bad json → 400");
  // records without a witness → 400 (the gate is mandatory)
  r = await worker.fetch(
    new Request("https://myc.md/publish", {
      method: "POST",
      body: JSON.stringify({ records: [{ fqdn: "x", rawText: "y" }] }),
    }),
    mockEnv(),
  );
  assert(r.status === 400, "missing witness → 400");
});

Deno.test("GET requests are never treated as a publish", async () => {
  const r = await worker.fetch(
    new Request("https://myc.md/publish"),
    mockEnv(),
  );
  assert(
    r.status !== 200 || !(await r.text()).includes('"ok":true'),
    "GET /publish must not publish",
  );
});

function same(got: unknown, want: unknown) {
  assert(
    got === want,
    `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`,
  );
}

/** The served service worker, run with a cache and a network of its own. */
async function shellWorker(script: string) {
  const kept = new Map<string, string>();
  const net = { up: true, page: "first" };
  const path = (r: Request | string) =>
    new URL(typeof r === "string" ? r : r.url, "https://myc.md").pathname;
  const reach = (r: Request | string) =>
    net.up
      ? Promise.resolve(new Response(`${net.page} ${path(r)}`))
      : Promise.reject(new TypeError("no network"));
  const cache = {
    addAll: async (all: string[]) => {
      for (const a of all) kept.set(a, await (await reach(a)).text());
    },
    put: async (r: Request | string, x: Response) =>
      void kept.set(path(r), await x.text()),
  };
  const caches = {
    open: () => Promise.resolve(cache),
    keys: () => Promise.resolve([]),
    match: (r: Request | string) =>
      Promise.resolve(
        kept.has(path(r)) ? new Response(kept.get(path(r))) : undefined,
      ),
  };
  const on: Record<string, (event: unknown) => void> = {};
  const self = {
    addEventListener: (name: string, f: (event: unknown) => void) =>
      on[name] = f,
    skipWaiting() {},
    clients: { claim() {} },
  };
  new Function("self", "caches", "fetch", "location", script)(
    self,
    caches,
    reach,
    { origin: "https://myc.md" },
  );
  const waits: Promise<unknown>[] = [];
  on.install({ waitUntil: (p: Promise<unknown>) => waits.push(p) });
  await Promise.all(waits);
  /** What the page gets: text, "left to the browser", or "failed". */
  const ask = async (p: string, mode = "no-cors", method = "GET") => {
    let answer: Promise<Response> | undefined;
    const waits: Promise<unknown>[] = [];
    on.fetch({
      request: { url: `https://myc.md${p}`, mode, method },
      respondWith: (x: Promise<Response>) => answer = x,
      waitUntil: (x: Promise<unknown>) => waits.push(x),
    });
    if (!answer) return "left to the browser";
    try {
      const got = await (await answer).text();
      await Promise.all(waits);
      return got;
    } catch {
      return "failed";
    }
  };
  return { net, ask };
}

Deno.test("a returning visitor sees today's page, and the last one seen when there is no network", async () => {
  const script = await (await worker.fetch(new Request("https://myc.md/sw.js")))
    .text();
  const { net, ask } = await shellWorker(script);
  net.page = "second";
  same(await ask("/", "navigate"), "second /");
  same(await ask("/app.js"), "second /app.js");
  net.up = false;
  same(await ask("/", "navigate"), "second /");
  same(await ask("/app.js"), "second /app.js");
  same(await ask("/styles.css"), "first /styles.css");
  for (const p of ["/fed", "/snapshot.json", "/attestation", "/health"]) {
    same(await ask(p, "navigate"), "left to the browser");
  }
  // data is the browser's to fetch: a failed read is never the front page with status 200
  same(await ask("/fed/log"), "left to the browser");
  same(await ask("/", "cors", "POST"), "left to the browser");
});
