// tests/fed_shape_test.ts — myc.fed/0: what an envelope of another shape meets,
// each sentence of section 3 broken alone; envelopes nested as deep as their
// size allows; and what a hub's address answers to whoever asks. The form of
// tests/fed0_test.ts: `ok   ID` or `FAIL ID: detail`.

import {
  canonical,
  type Envelope,
  envelopeId,
  fromHex,
  type Json,
  keyPairFromSeed,
  sha256Hex,
  shapeProblems,
  sign,
  verifyEnvelope,
} from "../src/x7000_fed_envelope.ts";
import {
  handleFed,
  judge,
  MemoryBackend,
  replay,
  type Roster,
} from "../src/x7010_fed_hub.ts";
import { remoteHub } from "../src/x7020_fed_node.ts";
import { main } from "../src/x7030_fed_cli.ts";
import { mirrorSync } from "../src/x7040_fed_warrant.ts";

const failures: string[] = [];
function check(id: string, ok: boolean, detail = ""): void {
  console.log((ok ? "ok   " : "FAIL ") + id + (ok ? "" : `: ${detail}`));
  if (!ok) failures.push(id);
}
type Body = Record<string, unknown>;
const H = "ab".repeat(32);

/** Well-formed envelopes, a body for each type. */
const BODIES: Record<string, Body> = {
  card: {
    member: H,
    name: "m",
    node: "n",
    model: { runtime: "r", name: "m", digest: "d" },
  },
  ask: { prompt: "q", to: [H], seed: 1 },
  answer: { ask: H, text: "", text_sha256: H },
  stance: { target: H, stance: "agree", reason: "" },
  revoke: { member: H },
  check: { ask: H, check: { op: "arith", text: "1 + 1" }, expect: 2 },
  reveal: {
    ask: H,
    check: { op: "arith", text: "1 + 1" },
    claimed: 3,
    expect: 2,
    salt: "0f".repeat(16),
    statement: "1 + 1 = 3",
  },
};
const whole = (type: string, more: Body = {}): Body => ({
  v: "myc.fed/0",
  type,
  from: H,
  at: "2026-12-25T00:00:00Z",
  body: BODIES[type],
  sig: H + H,
  ...more,
});

/** Values of every kind that no field below takes. */
const ODD: unknown[] = [null, 7, true, [], {}, ["x"]];
const NO_ID: unknown[] = [
  ...ODD,
  "",
  H.slice(1),
  H + "a",
  H.toUpperCase(),
  H + "\n",
  // sixty-four characters that end as an id does
  "g" + H.slice(1),
];

function shapes(): void {
  // type, field, the values it refuses, and what the refusal names
  const fields: [string, string, unknown[], string][] = [
    ["card", "member", NO_ID, "card.member"],
    ["card", "name", [...ODD, "", "x".repeat(81)], "card.name"],
    ["card", "node", [...ODD, "", "x".repeat(81)], "card.node"],
    [
      "card",
      "model",
      [
        null,
        7,
        undefined,
        "x",
        [],
        ...["runtime", "name", "digest"].flatMap((k) => [
          { ...BODIES.card.model as Body, [k]: 7 },
          { ...BODIES.card.model as Body, [k]: null },
          Object.fromEntries(
            Object.entries(BODIES.card.model as Body).filter(([n]) => n !== k),
          ),
        ]),
      ],
      "card.model",
    ],
    ["ask", "prompt", [...ODD, "", "x".repeat(16001)], "ask.prompt"],
    [
      "ask",
      "to",
      [null, 7, H, {}, [7], [H, "x"], [H.toUpperCase()]],
      "ask.to",
    ],
    ["ask", "seed", [null, "1", true, []], "ask.seed"],
    ["answer", "ask", NO_ID, "answer.ask"],
    ["answer", "text", ODD, "answer.text"],
    ["answer", "text_sha256", NO_ID, "answer.text_sha256"],
    ["stance", "target", NO_ID, "stance.target"],
    ["stance", "stance", [...ODD, "", "Agree", "yes"], "stance.stance"],
    ["stance", "reason", ODD, "stance.reason"],
    ["revoke", "member", NO_ID, "revoke.member"],
    ["check", "ask", NO_ID, "check.ask"],
    ["check", "expect", [null, "2", true], "check.expect"],
    ["reveal", "ask", NO_ID, "reveal.ask"],
    [
      "reveal",
      "salt",
      [...ODD, "", "0f".repeat(15), "0f".repeat(16) + "\n", "0F".repeat(16)],
      "reveal.salt",
    ],
    [
      "reveal",
      "statement",
      [...ODD, "", "x".repeat(20001)],
      "reveal.statement",
    ],
    ["reveal", "claimed", [null, "3", true], "reveal.claimed"],
    ["reveal", "expect", [null, "2", true], "reveal.expect"],
    ...(["check", "reveal"] as const).map((
      t,
    ): [string, string, unknown[], string] => [t, "check", [
      ...ODD,
      [],
      {},
      { op: "arith" },
      { op: "arith", text: "1 + 1", needle: "1" },
      { op: "test", text: "f(1) == 2" },
    ], `${t}.check`]),
  ];
  const passed = Object.keys(BODIES).filter((t) =>
    shapeProblems(whole(t)).length
  );
  const wrong: string[] = [];
  /** `e` is refused as SHAPE, for the one thing that is wrong with it. */
  const refused = (what: string, e: unknown, named: string) => {
    let p: string[];
    try {
      p = shapeProblems(e);
    } catch (err) {
      p = [`fell: ${(err as Error).message}`];
    }
    if (
      !p.length || !p.every((x) => x.startsWith("SHAPE ") && x.includes(named))
    ) wrong.push(`${what}: ${JSON.stringify(p)}`);
  };
  for (const [type, k, values, named] of fields) {
    for (const v of values) {
      const body = { ...BODIES[type], [k]: v };
      if (v === undefined) delete body[k];
      refused(
        `${type}.${k} ${JSON.stringify(v)?.slice(0, 80)}`,
        whole(type, { body }),
        named,
      );
    }
  }
  check(
    "SHAPE-FIELDS",
    passed.length === 0 && wrong.length === 0,
    `refused whole: ${passed}; ${wrong.slice(0, 4).join("; ")}`,
  );

  wrong.length = 0;
  for (const v of ["myc.fed/1", "myc.fed/0 ", "", null, 0]) {
    refused(`v ${v}`, whole("ask", { v }), "v must be");
  }
  for (const type of ["note", "", null, 7, ["ask"], "constructor"]) {
    refused(`type ${type}`, { ...whole("ask"), type }, "unknown type");
  }
  for (const from of NO_ID) refused("from", whole("ask", { from }), "from");
  const sigs = [...ODD, "", H, H + H + "\n", (H + H).toUpperCase(), H + H + H];
  for (const sig of sigs) refused(`sig ${sig}`, whole("ask", { sig }), "sig");
  for (const at of [...ODD, "", "2026-12-25", "2026-12-25T00:00:00Z\n"]) {
    refused(`at ${at}`, whole("ask", { at }), "at must be");
  }
  for (const body of [null, 7, "x", true, []]) {
    refused(`body ${body}`, whole("ask", { body }), "body must be");
  }
  for (const e of [null, 7, "x", true, []]) {
    refused(`envelope ${JSON.stringify(e)}`, e, "envelope must be");
  }
  const { sig: _, ...unsigned } = whole("ask");
  refused("no sig", unsigned, "");
  refused("a seventh key", whole("ask", { more: 1 }), "keys");
  check("SHAPE-ENVELOPE", wrong.length === 0, wrong.slice(0, 4).join("; "));
}

/** 1 inside `d` arrays and objects by turns. */
function nested(d: number): { value: Json; text: string } {
  let value: Json = 1;
  const open: string[] = [], shut: string[] = [];
  for (let i = 0; i < d; i++) value = i % 2 ? [value] : { a: value };
  for (let i = d - 1; i >= 0; i--) {
    open.push(i % 2 ? "[" : '{"a":');
    shut.unshift(i % 2 ? "]" : "}");
  }
  return { value, text: open.join("") + "1" + shut.join("") };
}

async function world() {
  const [op, member, stranger] = await Promise.all(
    ["01", "02", "03"].map((x) => keyPairFromSeed(x.repeat(32))),
  );
  const roster: Roster = {
    v: "myc.fed/0",
    operators: [{ key: op.pub, name: "o", since: "2026-12-25" }],
  };
  const at = "2026-12-25T00:00:00Z";
  const card = await sign(op, "card", {
    ...BODIES.card as { [k: string]: Json },
    member: member.pub,
  }, at);
  const ask = await sign(
    op,
    "ask",
    { prompt: "What is 17 + 25?", to: [], seed: 1 },
    at,
  );
  const text = "17 + 25 = 41";
  const answer = await sign(member, "answer", {
    ask: await envelopeId(ask),
    text,
    text_sha256: await sha256Hex(text),
  }, at);
  const against = async (more: { [k: string]: Json }) =>
    await sign(stranger, "challenge", {
      target: await envelopeId(answer),
      quote: text,
      claimed: 41,
      expect: 42,
      check: { op: "arith", text: "17 + 25" },
      ...more,
    }, at);
  return { roster, op, member, card, ask, answer, against };
}

const url = (path: string) => `http://hub.example/fed/v0${path}`;
const post = (body: string) => ({ method: "POST", body });

async function depth(): Promise<void> {
  // A frame of canonical by recursion, or of an engine's own JSON, is a bound
  // no rule names; the size of an envelope is the rule's.
  let fell = "";
  const w = await world();
  try {
    for (const d of [3, 4000, 32000]) {
      const { value, text } = nested(d);
      if (canonical(value) !== text) fell ||= `${d}: other bytes`;
    }
    const e = await w.against({ x: nested(15000).value });
    const v = await verifyEnvelope(e);
    if (!v.ok) fell ||= `15000: ${v.problems}`;
    const big = await verifyEnvelope({
      ...e,
      body: { ...e.body, x: nested(32000).value },
    });
    if (!big.problems[0]?.startsWith("TOO_LARGE")) {
      fell ||= `32000: ${JSON.stringify(big)}`;
    }
    const log = [w.card, w.ask, w.answer, e];
    const r = await replay(w.roster, log);
    if (r.admitted.length !== 4) fell ||= JSON.stringify(r.rejected);
  } catch (err) {
    fell ||= `${err}`.slice(0, 200);
  }
  check("NEST-ONE-READING", !fell, fell);

  const be = new MemoryBackend();
  let sent = 0, said = "";
  try {
    for (const e of [w.card, w.ask, w.answer]) {
      await handleFed(
        new Request(url("/envelopes"), post(canonical(e))),
        be,
        w.roster,
      );
      sent += canonical(e).length;
    }
    for (const n of [1, 2, 3]) {
      const e = canonical(await w.against({ n, x: nested(3000).value }));
      const r = await handleFed(
        new Request(url("/envelopes"), post(e)),
        be,
        w.roster,
      );
      if (r!.status !== 201) said ||= `${r!.status} ${await r!.text()}`;
      sent += e.length;
    }
    const page =
      await (await handleFed(new Request(url("/log")), be, w.roster))!
        .text();
    if (page.length > sent + 200) {
      said ||= `${sent} sent, ${page.length} served`;
    }
    const read = JSON.parse(page);
    if (read.envelopes.length !== 6 || read.complete !== true) {
      said ||= `${read.envelopes.length} served`;
    }
    const id = await envelopeId(read.envelopes[5]);
    const one = await (await handleFed(
      new Request(url(`/envelope/${id}`)),
      be,
      w.roster,
    ))!.text();
    if (one !== canonical(read.envelopes[5]) + "\n") {
      said ||= `one envelope in ${one.length} characters`;
    }
  } catch (err) {
    said ||= `${err}`.slice(0, 200);
  }
  check("LOG-AS-STORED", !said, said);
}

/** Two hubs over HTTP: what one admitted reaches the other, however deep, and
 * what came after it too; and one ask is shown as it was signed. */
async function passedOn(): Promise<void> {
  const w = await world();
  const asked = [1, 16000].map((d) =>
    // A numeric name first: with one the engine's writer takes its slow road.
    sign(w.op, "ask", {
      prompt: `${d}?`,
      to: [],
      seed: 1,
      "0": true,
      x: nested(d).value,
    }, "2026-12-25T00:00:00Z")
  );
  const [plain, deep] = await Promise.all(asked);
  // No network here: an address is one of two hubs in memory.
  const hubs: Record<string, MemoryBackend> = {
    "a.example": new MemoryBackend(),
    "b.example": new MemoryBackend(),
  };
  const real = { fetch: globalThis.fetch, read: Deno.readFileSync };
  globalThis.fetch = (async (to: string, init?: RequestInit) => {
    const r = new Request(to, init);
    return await handleFed(r, hubs[new URL(to).hostname], w.roster);
  }) as typeof fetch;
  Deno.readFileSync = (path) =>
    path === "roster.example"
      ? new TextEncoder().encode(JSON.stringify(w.roster))
      : real.read(path);
  const [a, b] = Object.keys(hubs).map((h) => remoteHub(`http://${h}`));
  let said = "";
  const print = console.log;
  try {
    for (const e of [deep, plain]) {
      const r = await a.post(e);
      if (!r.ok) said ||= `${r.problems}`;
    }
    await mirrorSync(a, b, w.roster);
    const ids = await Promise.all([deep, plain].map(envelopeId));
    const have = await Promise.all((await b.log()).map(envelopeId));
    if (`${have}` !== `${ids}`) said ||= `${have.length} of 2 passed on`;
  } catch (err) {
    said ||= `${err}`.slice(0, 200);
  }
  check("MIRROR-DEEP", !said, said);
  said = "";
  try {
    for (const e of [deep, plain]) {
      const id = await envelopeId(e);
      let text = "";
      console.log = (x: string) => void (text += x);
      try {
        await main([
          "show",
          id,
          "--json",
          "--hub",
          "http://a.example",
          "--roster",
          "roster.example",
        ]);
      } finally {
        console.log = print;
      }
      const shown = JSON.parse(text).ask;
      const { id: named, ...rest } = shown;
      if (named !== id || canonical(rest) !== canonical(e)) {
        said ||= `${id.slice(0, 12)} shown as ${text.slice(0, 80)}`;
      }
    }
  } catch (err) {
    said ||= `${err}`.slice(0, 200);
  }
  check("SHOW-DEEP", !said, said);
  globalThis.fetch = real.fetch;
  Deno.readFileSync = real.read;
}

/** What an answer need not hold (SPEC §4) is anything its author likes: the
 * answer is shown all the same, and what cannot be run again is said so. */
async function openFields(): Promise<void> {
  const w = await world();
  const be = new MemoryBackend();
  const model = { name: "m", runtime: "ollama", digest: "d" };
  const odd: { [k: string]: Json }[] = [
    { eval_ms: 7 },
    { eval_ms: nested(12000).value },
    { eval_ms: "\u001b[2Jsoon" },
    { model: "m", options: { seed: 1 } },
    { model: { ...model, name: nested(12000).value }, options: { seed: 1 } },
    { model },
    { model, options: { seed: nested(12000).value } },
    { model, options: { seed: 1, num_predict: "all" } },
  ];
  const real = { fetch: globalThis.fetch, read: Deno.readFileSync };
  const was = { log: console.log, error: console.error, exit: Deno.exit };
  globalThis.fetch =
    (async (to: string, init?: RequestInit) =>
      await handleFed(new Request(to, init), be, w.roster)) as typeof fetch;
  Deno.readFileSync = (path) =>
    path === "roster.example"
      ? new TextEncoder().encode(JSON.stringify(w.roster))
      : real.read(path);
  let text = "";
  const run = async (command: string, id: string) => {
    text = "";
    console.log = console.error = (x: string) => void (text += `${x}\n`);
    Deno.exit = (() => {
      throw new Error("exit");
    }) as typeof Deno.exit;
    const where = ["--hub", "http://a.example", "--roster", "roster.example"];
    try {
      await main([command, id, ...where]);
    } catch (err) {
      text += `${err}`.slice(0, 200);
    } finally {
      Object.assign(console, { log: was.log, error: was.error });
      Deno.exit = was.exit;
    }
    return text;
  };
  const hub = remoteHub("http://a.example");
  const wrong: string[] = [];
  for (const e of [w.card, w.ask]) await hub.post(e);
  const ask = await envelopeId(w.ask);
  for (const [n, more] of odd.entries()) {
    const answer = await sign(w.member, "answer", {
      ask,
      text: `Five, ${n}.`,
      text_sha256: await sha256Hex(`Five, ${n}.`),
      ...more,
    }, `2026-12-25T00:00:0${n}Z`);
    if (!(await hub.post(answer)).ok) wrong.push(`${n} not admitted`);
    const shown = await run("show", ask);
    if (!shown.includes(`Five, ${n}.`)) wrong.push(`${n}: ${shown.slice(-80)}`);
    if (shown.split(" ms ").length !== 2 || shown.includes("soon")) {
      wrong.push(`${n}: not one time shown`);
    }
    const again = await run("replay", await envelopeId(answer));
    if (!again.startsWith("this answer does not say how")) {
      wrong.push(`${n} again: ${again.slice(0, 80)}`);
    }
  }
  check("SHOW-OPEN", !wrong.length, wrong.join("; "));
  globalThis.fetch = real.fetch;
  Deno.readFileSync = real.read;
}

async function http(): Promise<void> {
  const w = await world();
  const be = new MemoryBackend();
  const get = async (path: string, init?: RequestInit) => {
    const r = await handleFed(
      new Request(url(path), init),
      be,
      w.roster,
      "S\n",
    );
    return { status: r!.status, text: await r!.text(), headers: r!.headers };
  };
  const bad: string[] = [];
  const want = (what: string, ok: boolean, got: unknown) => {
    if (!ok) bad.push(`${what}: ${JSON.stringify(got)?.slice(0, 160)}`);
  };
  for (const e of [w.card, w.ask, w.answer]) {
    const r = await get("/envelopes", post(canonical(e)));
    want("post", r.status === 201, r);
  }
  const id = await envelopeId(w.ask);
  const again = await get("/envelopes", post(canonical(w.ask)));
  want(
    "again",
    again.status === 409 && JSON.parse(again.text).id === id,
    again,
  );
  const pre = await get("/envelopes", { method: "OPTIONS" });
  want(
    "OPTIONS",
    pre.status === 204 && pre.text === "" &&
      pre.headers.get("access-control-allow-origin") === "*" &&
      pre.headers.get("access-control-allow-headers") === "content-type",
    pre,
  );
  const home = await get("/");
  want(
    "/",
    home.status === 200 && JSON.parse(home.text).v === "myc.fed/0",
    home,
  );
  want("no path", (await get("")).text === home.text, "another page");
  const roster = await get("/roster");
  want(
    "/roster",
    canonical(JSON.parse(roster.text)) === canonical(w.roster),
    roster,
  );
  const spec = await get("/spec");
  want("/spec", spec.status === 200 && spec.text === "S\n", spec);
  const one = await get(`/envelope/${id}`);
  want("/envelope/ID", one.text === canonical(w.ask) + "\n", one);
  const mine = await get(`/member?key=${w.member.pub}`);
  want(
    "/member",
    mine.status === 200 && JSON.parse(mine.text).operator === w.op.pub,
    mine,
  );
  for (
    const [path, init] of [
      [`/member?key=${w.op.pub}`],
      ["/member"],
      [`/envelope/${H}`],
      ["/envelope/"],
      [`/envelope/${id.toUpperCase()}`],
      ["/nothing"],
      ["/envelopes"],
      ["/", post("")],
      ["/log", post("")],
      [`/envelope/${id}`, post("")],
      [`/member?key=${w.member.pub}`, post("")],
      ["/nothing", post(canonical(w.ask))],
    ] as [string, RequestInit?][]
  ) {
    const r = await get(path, init);
    want(
      `${init?.method ?? "GET"} ${path}`,
      r.status === 404 && "error" in JSON.parse(r.text),
      r,
    );
  }
  const none = await get("/nothing");
  want("/nothing", none.text.includes("no such fed route"), none);
  const later = new Map(["fed:log:b", "fed:log:a", "z"].map((k) => [k, ""]));
  want("newest", new MemoryBackend(later).newest() === "fed:log:b", "older");
  check("HUB-ROUTES", bad.length === 0, bad.slice(0, 4).join("; "));

  bad.length = 0;
  const before = be.map.size;
  const huge = await get("/envelopes", post(`"${"x".repeat(210_000)}"`));
  want("large", huge.status === 413 && huge.text.includes("TOO_LARGE"), huge);
  // A body without end is left once it is too long, not read to its end.
  let sent = 0, left = false;
  const endless = await get("/envelopes", {
    method: "POST",
    body: new ReadableStream({
      pull(c) {
        if (sent > 5_000_000) return c.close();
        sent += 10_000;
        c.enqueue(new Uint8Array(10_000).fill(32));
      },
      cancel() {
        left = true;
      },
    }),
  });
  want(
    "endless",
    endless.status === 413 && sent < 400_000 && left,
    { status: endless.status, sent, left },
  );
  const empty = await get("/envelopes", { method: "POST" });
  want("no body", empty.status === 400 && empty.text.includes("SHAPE"), empty);
  const text = await get("/envelopes", post("{"));
  want("no JSON", text.status === 400 && text.text.includes("SHAPE"), text);
  const shape = await get(
    "/envelopes",
    post(canonical({ ...w.ask, v: "x", at: "y" })),
  );
  const said = JSON.parse(shape.text);
  want(
    "shape",
    shape.status === 422 && said.ok === false && said.problems.length === 2,
    shape,
  );
  want("stored", be.map.size === before, be.map.size);
  check("HUB-REFUSES-FIRST", bad.length === 0, bad.join("; "));
}

async function hexed(): Promise<void> {
  const fell = (run: () => unknown) => {
    try {
      run();
      return "";
    } catch (e) {
      return (e as Error).message;
    }
  };
  const bad = ["", "a", "0g", "AB", "ab\n", " ab"].filter((x) =>
    fell(() => fromHex(x)) !== "bad hex"
  );
  const seeds = [];
  for (const x of ["", "01", H + "00", H.toUpperCase()]) {
    const e = await keyPairFromSeed(x).then(() => "", (e) => e.message);
    if (e !== "seed must be 64 hex") seeds.push(x);
  }
  const odd = [new Date(0), new Map(), 1.5, 2 ** 53, undefined, () => 1, NaN]
    .filter((x) => !fell(() => canonical({ x })).startsWith("canonical: "));
  const kp = await keyPairFromSeed("04".repeat(32));
  const unfit = await sign(kp, "ask", { prompt: "", to: [], seed: 1 })
    .then(() => "", (e) => e.message);
  const bare = Object.assign(Object.create(null), { a: 1 });
  check(
    "WRITES-NOTHING-UNFIT",
    !bad.length && !seeds.length && !odd.length &&
      unfit.startsWith("SHAPE ask.prompt") && canonical(bare) === '{"a":1}',
    JSON.stringify({ bad, seeds, odd: odd.map(String), unfit }),
  );
  // judge() meets no envelope of another shape than verifyEnvelope let through
  const j = await judge({ ...whole("ask"), v: "myc.fed/1" }, {
    v: "",
    operators: [],
  }, {
    has: () => Promise.resolve(false),
    get: () => Promise.resolve(null as Envelope | null),
    member: () => Promise.resolve(null),
  });
  check(
    "JUDGE-SHAPE-FIRST",
    !j.ok && j.problems[0].startsWith("SHAPE v must be"),
    JSON.stringify(j),
  );
}

Deno.test("myc.fed/0 shapes, depth and the hub's address", async () => {
  shapes();
  await depth();
  await passedOn();
  await openFields();
  await http();
  await hexed();
  if (failures.length) throw new Error(`FAIL ${failures.join(" ")}`);
});
