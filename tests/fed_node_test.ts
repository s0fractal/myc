// tests/fed_node_test.ts — a node's round, its hub over HTTP and its ollama:
// whom a node asks and whom it does not, what it does with an answer that is
// refused, and what a hub or a model that fails leaves working. The form of
// tests/fed0_test.ts: `ok   ID` or `FAIL ID: detail`.

import { join } from "jsr:@std/path@1.1.4";
import {
  canonical,
  type Envelope,
  envelopeId,
  type Json,
  type KeyPair,
  keyPairFromSeed,
  sha256Hex,
  sign,
} from "../src/x7000_fed_envelope.ts";
import {
  admit,
  type Backend,
  handleFed,
  MemoryBackend,
  type Roster,
} from "../src/x7010_fed_hub.ts";
import {
  chat,
  FileBackend,
  type Hub,
  hubRoutes,
  initKeys,
  keepSeal,
  loadRoster,
  loadSeals,
  localHub,
  memberKeys,
  memberName,
  nodeOnce,
  openHub,
  openSeals,
  postSealed,
  remoteHub,
  THINKING_PREDICT,
  view,
  writeWhole,
} from "../src/x7020_fed_node.ts";
import { main } from "../src/x7030_fed_cli.ts";
import { localPlace } from "../src/x7080_fed_trace.ts";

const failures: string[] = [];
function check(id: string, ok: boolean, detail = ""): void {
  console.log((ok ? "ok   " : "FAIL ") + id + (ok ? "" : `: ${detail}`));
  if (!ok) failures.push(id);
}
/** What `run` gives, or the message it fell with: a crash is a result too. */
const got = async <T>(run: () => T | Promise<T>): Promise<T | string> => {
  try {
    return await run();
  } catch (err) {
    return `fell: ${(err as Error).message}`;
  }
};
const AT = "2026-12-25T00:00:00Z";
type Body = { [k: string]: Json };

async function world() {
  const [op, a, b, c] = await Promise.all(
    ["01", "0a", "0b", "0c"].map((x) => keyPairFromSeed(x.repeat(32))),
  );
  const roster: Roster = {
    v: "myc.fed/0",
    operators: [{ key: op.pub, name: "o", since: "2026-01-01" }],
  };
  const be = new MemoryBackend();
  const put = async (kp: KeyPair, type: string, body: Body, at = AT) => {
    const env = await sign(kp, type as "ask", body, at);
    const j = await admit(be, roster, env);
    if (!j.ok) throw new Error(`${type}: ${j.problems}`);
    return await envelopeId(env);
  };
  const card = (kp: KeyPair, name: string, at = AT) =>
    put(op, "card", {
      member: kp.pub,
      name,
      node: "n",
      model: { runtime: "ollama", name, digest: "d" },
    }, at);
  const ask = (prompt: string, to: string[] = []) =>
    put(op, "ask", { prompt, to, seed: 7 });
  const answer = async (kp: KeyPair, id: string, text: string) =>
    await put(kp, "answer", {
      ask: id,
      text,
      text_sha256: await sha256Hex(text),
    });
  const hub: Hub = {
    label: "memory",
    post: (env) => admit(be, roster, env),
    log: async () => {
      const r = await handleFed(
        new Request("http://hub.example/fed/v0/log"),
        be,
        roster,
      );
      return (await r!.json()).envelopes as Envelope[];
    },
  };
  /** A round of `members`; the models asked, and what the node said. */
  const round = async (
    members: Record<string, KeyPair>,
    stances: boolean,
    h: Hub = hub,
    says: (m: string, p: string) => string = () => "AGREE\nit is so",
  ) => {
    const asked: string[] = [], said: string[] = [];
    const posted = await got(() =>
      nodeOnce({ node: "n", operator: op, members }, roster, h, {
        stances,
        log: (l) => said.push(l),
        chatFn: (m, p) => {
          asked.push(`${m}|${p.startsWith("Another model") ? "judge" : p}`);
          return Promise.resolve({
            text: says(m, p),
            eval_ms: 1,
            done_reason: "stop",
            num_predict: 1024,
          });
        },
      })
    );
    return { posted, asked: asked.join(), said: said.join("\n") };
  };
  return { op, a, b, c, roster, be, put, card, ask, answer, hub, round };
}

async function rounds(): Promise<void> {
  const bad: string[] = [];
  const want = (what: string, r: { [k: string]: unknown }, w: unknown[]) => {
    const g = JSON.stringify([r.posted, r.asked]);
    if (g !== JSON.stringify(w)) bad.push(`${what}: ${g} ${r.said}`);
  };
  {
    const w = await world();
    await w.card(w.a, "a");
    await w.ask("for all");
    await w.ask("for b", [w.b.pub]);
    await w.ask("for a", [w.b.pub, w.a.pub]);
    want("no card", await w.round({ "m:b": w.b }, true), [0, ""]);
    want("asked", await w.round({ "m:a": w.a }, false), [
      2,
      "m:a|for all,m:a|for a",
    ]);
    want("answered", await w.round({ "m:a": w.a }, false), [0, ""]);
    await w.ask("later");
    await w.put(w.op, "revoke", { member: w.a.pub });
    want("revoked", await w.round({ "m:a": w.a }, true), [0, ""]);
  }
  check("NODE-ASKS", bad.length === 0, bad.join("; "));

  bad.length = 0;
  {
    const w = await world();
    await w.card(w.a, "a");
    await w.card(w.b, "b");
    await w.card(w.c, "c");
    const q = await w.ask("q", [w.a.pub, w.b.pub]);
    await w.answer(w.b, q, "one");
    // a member that was not asked judges nobody, nor does one judge itself
    want("off", await w.round({ "m:b": w.b }, false), [0, ""]);
    want("alone", await w.round({ "m:b": w.b }, true), [0, ""]);
    await w.answer(w.a, q, "two");
    want("silent", await w.round({ "m:c": w.c }, true), [0, ""]);
    want("told not to", await w.round({ "m:a": w.a }, false), [0, ""]);
    want("judges", await w.round({ "m:a": w.a }, true), [1, "m:a|judge"]);
    want("judged", await w.round({ "m:a": w.a }, true), [0, ""]);
    const v = await view(w.roster, await w.hub.log());
    const st = [...v.stances.values()].flat();
    if (
      st.length !== 1 || st[0].env.from !== w.a.pub ||
      st[0].env.body.stance !== "agree"
    ) bad.push(`stances ${canonical(st as unknown as Json)}`);
    // a card revoked after the member answered
    await w.put(w.op, "revoke", { member: w.b.pub });
    want("revoked", await w.round({ "m:b": w.b }, true), [0, ""]);
  }
  {
    // One dormant member beside it is no reason for the others to judge.
    const w = await world();
    await w.card(w.c, "c", "2026-01-02T00:00:00Z");
    await w.card(w.a, "a");
    await w.card(w.b, "b");
    const q = await w.ask("q");
    await w.answer(w.a, q, "one");
    await w.answer(w.b, q, "two");
    const both = { "m:c": w.c, "m:a": w.a };
    want("beside, told not to", await w.round(both, false), [0, ""]);
    want("beside", await w.round(both, true), [1, "m:a|judge"]);
  }
  check("NODE-JUDGES", bad.length === 0, bad.join("; "));

  bad.length = 0;
  {
    // One model falls at its first question: it is asked no more this round,
    // the other goes on. What a hub refuses is said and not counted.
    const w = await world();
    await w.card(w.a, "a");
    await w.card(w.b, "b");
    await w.ask("p");
    await w.ask("q");
    const both = { "m:a": w.a, "m:b": w.b };
    const no: Hub = {
      ...w.hub,
      post: () => Promise.resolve({ ok: false, problems: ["RATE_LIMITED x"] }),
    };
    const r = await w.round({ "m:b": w.b }, false, no);
    want("refused", r, [0, "m:b|p,m:b|q"]);
    if (r.said.split("refused: RATE_LIMITED x").length !== 3) bad.push(r.said);
    const broken = await w.round(both, true, w.hub, (m) => {
      if (m === "m:a") throw new Error("no such model");
      return "x";
    });
    want("broken", broken, [2, "m:a|p,m:b|p,m:b|q"]);
    if (!broken.said.includes("m:a failed, skipped this pass: no such model")) {
      bad.push(broken.said);
    }
    want("then", await w.round({ "m:a": w.a }, false), [2, "m:a|p,m:a|q"]);
    const s = await w.round({ "m:a": w.a }, true, no);
    want("refused stance", s, [0, "m:a|judge,m:a|judge"]);
    if (s.said.split("refused: RATE_LIMITED x").length !== 3) bad.push(s.said);
    want(
      "broken judge",
      await w.round({ "m:a": w.a }, true, w.hub, () => {
        throw new Error("gone");
      }),
      [0, "m:a|judge"],
    );
  }
  check("NODE-GOES-ON", bad.length === 0, bad.join("; "));

  bad.length = 0;
  {
    // A dormant member is shown an answer it may refute, and the node says so,
    // counts what the hub took and names what it refused. With nobody dormant
    // and no stances the log is read once.
    const w = await world();
    await w.card(w.c, "c", "2026-01-02T00:00:00Z");
    await w.card(w.a, "a");
    const q = await w.ask("What is 439 * 31 + 425? Reply with the number.");
    const id = await w.answer(w.a, q, "It is 14134.");
    const says = () => "WRONG 14034";
    let reads = 0;
    const no: Hub = {
      ...w.hub,
      post: () => Promise.resolve({ ok: false, problems: ["SHUT x"] }),
      log: () => (reads++, w.hub.log()),
    };
    const told = [
      "c: dormant (budget 0), at most 0 sealed ask(s) put",
      `c: judges ${id.slice(0, 12)}`,
    ];
    for (
      const [h, n, more] of [[no, 0, ["  refused: SHUT x"]], [
        w.hub,
        1,
        [],
      ]] as const
    ) {
      const r = await w.round({ "m:c": w.c }, false, h, says);
      if (r.posted !== n || r.said !== [...told, ...more].join("\n")) {
        bad.push(`${r.posted}: ${r.said}`);
      }
    }
    reads = 0;
    await w.round({ "m:a": w.a }, false, no);
    if (reads !== 1) bad.push(`${reads} readings`);
  }
  check("NODE-SAYS", bad.length === 0, bad.join("; "));

  {
    // What one instant brought is listed as it came, by a store too that can
    // not say what it listed last (the public hub's).
    const w = await world();
    const { be } = w;
    const plain: Backend = {
      get: (k) => be.get(k),
      put: (k, v) => be.put(k, v),
      list: (p, c, n) => be.list(p, c, n),
      takeChallenge: (...x) => be.takeChallenge(...x),
    };
    const now = new Date("2026-12-26T00:00:00Z"), ids: string[] = [];
    for (let i = 0; i < 40; i++) {
      const e = await sign(
        w.op,
        "ask",
        { prompt: `${i}`, to: [], seed: i },
        AT,
      );
      const j = await admit(plain, w.roster, e, now);
      ids.push(j.id!);
    }
    const listed = await Promise.all((await w.hub.log()).map(envelopeId));
    check("LOG-ONE-INSTANT", ids.length === 40 && listed.join() === ids.join());
  }
}

async function views(): Promise<void> {
  const w = await world();
  await w.card(w.a, "a");
  const text = "17 + 25 = 41";
  const q = await w.ask("What is 17 + 25?");
  const id = await w.answer(w.a, q, text);
  const chk = { op: "arith", text: "17 + 25" };
  const first = await w.put(w.op, "check", { ask: q, check: chk, expect: 42 });
  await w.put(
    w.op,
    "check",
    { ask: q, check: chk, expect: 42 },
    "2026-12-25T00:00:01Z",
  );
  const ch = await w.put(w.b, "challenge", {
    target: id,
    quote: text,
    claimed: 41,
    expect: 42,
    check: chk,
  });
  const v = await view(w.roster, await w.hub.log());
  const is = [
    v.checks.size === 1 && v.checks.get(q)?.id === first,
    v.challenges.size === 1 && v.challenges.get(id)?.[0].id === ch,
    v.reveals.size === 0 && v.stances.size === 0,
    v.asks.length === 1 && v.answers.get(q)?.length === 1,
    memberName(v, w.a.pub, w.roster) === "a",
    memberName(v, w.op.pub, w.roster) === "operator:o",
    memberName(v, w.b.pub, w.roster) === `key:${w.b.pub.slice(0, 12)}`,
  ];
  check("VIEW-BY-TYPE", is.every(Boolean), `${is}`);
}

/** `run` where every request is answered by `reply`: no network is used, and a
 * reader that never stops asking falls at the hundredth request. */
async function serving<T>(
  reply: (r: Request) => Response | Promise<Response>,
  run: (base: string) => Promise<T>,
): Promise<T> {
  const was = globalThis.fetch;
  let n = 0;
  globalThis.fetch = (to, init) => {
    if (++n > 100) return Promise.reject(new Error("endless"));
    return Promise.resolve(reply(new Request(to as string, init)));
  };
  try {
    return await run("http://hub.example");
  } finally {
    globalThis.fetch = was;
  }
}

/** The roster and a writer's key: a file that holds something else is an error
 * that names the file. */
async function ownFiles(): Promise<void> {
  const dir = Deno.makeTempDirSync();
  try {
    const file = join(dir, "roster.json"), keys = join(dir, "trace-keys");
    const op = { key: "a", name: "b", since: "c" };
    const read = async (text: string) => {
      Deno.writeTextFileSync(file, text);
      return `${await got(() =>
        Promise.resolve().then(() => loadRoster(file).operators.length)
      )}`;
    };
    const whole = await read(JSON.stringify({ operators: [op, op] }));
    const hurt = [];
    for (
      const text of [
        "",
        "{",
        "null",
        "[]",
        "{}",
        '{"operators":{}}',
        '{"operators":[null]}',
        JSON.stringify({ operators: [op, { ...op, key: 1 }] }),
      ]
    ) hurt.push(await read(text));
    Deno.removeSync(file);
    hurt.push(
      `${await got(() =>
        Promise.resolve().then(() => loadRoster(file).operators.length)
      )}`,
    );
    check(
      "ROSTER-READ",
      whole === "2" &&
        hurt.every((x) => x.startsWith(`fell: ${file} cannot be read: `)),
      `${whole}; ${hurt.join("; ")}`,
    );
    Deno.mkdirSync(keys);
    const said = [];
    for (const text of ["", "{", "null", '{"pub":1,"priv":"a"}']) {
      Deno.writeTextFileSync(join(keys, "ann.json"), text);
      said.push(
        `${await got(() =>
          Promise.resolve().then(() => localPlace(dir).key("ann"))
        )}`,
      );
    }
    check(
      "TRACE-KEY-FILE",
      said.every((x) =>
        x.startsWith(`fell: ${join(keys, "ann.json")} cannot be read: `)
      ) && localPlace(dir).key("bob") === null,
      said.join("; "),
    );
  } finally {
    Deno.removeSync(dir, { recursive: true });
  }
}

async function overHttp(): Promise<void> {
  const w = await world();
  const e = await sign(w.op, "ask", { prompt: "q", to: [], seed: 1 }, AT);
  const log = async (pages: unknown[], status = 200) => {
    let n = 0;
    return await serving(
      () => Response.json(pages[Math.min(n++, pages.length - 1)], { status }),
      async (base) =>
        `${await got(async () =>
          (await remoteHub(base).log()).length
        )} in ${n}`,
    );
  };
  const page = (cursor: string | null, complete: boolean) => ({
    envelopes: [e],
    cursor,
    complete,
  });
  const read = [
    await log([page("a", false), page("b", false), page(null, true)]),
    await log([page("a", true)]),
    await log([page("a", false), page(null, false)]),
    await log([page("a", false)]),
    await log([page(null, true)], 500),
  ];
  check(
    "HUB-LOG-WHOLE",
    read[0] === "3 in 3" && read[1] === "1 in 1" &&
      read[2].startsWith("fell: hub log: ") &&
      read[3].startsWith("fell: hub log: ") &&
      read[4] === "fell: hub log: HTTP 500 in 1",
    read.join("; "),
  );
  // A page of something else, or no JSON at all, is said in the same words.
  const odd: string[] = [];
  for (
    const text of [
      "<html>",
      "null",
      "[]",
      "{}",
      '{"complete":true}',
      '{"envelopes":"ab","complete":true}',
      '{"envelopes":null,"complete":true}',
      '{"envelopes":[],"complete":"no"}',
    ]
  ) {
    odd.push(
      await serving(
        () => new Response(text),
        async (base) =>
          `${await got(async () => (await remoteHub(base).log()).length)}`,
      ),
    );
  }
  const strange = await log([{ ...page(null, false), cursor: 7 }]);
  check(
    "HUB-LOG-PAGE",
    odd.every((x) => x === "fell: hub log: the answer is no page of a log") &&
      strange === "fell: hub log: not complete, and no next page in 1",
    `${odd.join("; ")}; ${strange}`,
  );
  const post = (r: () => Response) =>
    serving(
      r,
      async (base) => JSON.stringify(await got(() => remoteHub(base).post(e))),
    );
  const told = [
    await post(() => Response.json({ ok: true, id: "i" })),
    await post(() =>
      Response.json({ error: "no such route" }, { status: 404 })
    ),
    await post(() => new Response("<html>Bad gateway", { status: 502 })),
    await post(() => new Response('{"ok":tru', { status: 201 })),
    await post(() => new Response('{"ok":tru', { status: 403 })),
    await post(() => Response.json({ error: "store" }, { status: 500 })),
  ];
  // The status speaks before the body, which may hold anything (Codex on #69).
  const taken = [{ id: "i" }, { ok: false }, 7, [], { problems: 7 }];
  for (const body of taken) {
    told.push(await post(() => Response.json(body, { status: 201 })));
  }
  told.push(
    await post(() => new Response(null, { status: 201 })),
    await post(() => Response.json({ ok: true }, { status: 403 })),
    await post(() => Response.json({ ok: true }, { status: 500 })),
    await post(() => Response.json({ problems: ["a", 7] }, { status: 403 })),
    await post(() => Response.json({ problems: 7 }, { status: 403 })),
  );
  const id = await envelopeId(e);
  check(
    "HUB-POST-TOLD",
    told[0] === told[3] &&
      told[1].includes("no such route") && told[2].includes("HTTP 502") &&
      told[2].startsWith('{"ok":false') && told[2].includes('"unsure":true') &&
      told[3] === `{"ok":true,"id":"${id}","problems":[]}` &&
      told[4] === '{"ok":false,"problems":["HTTP 403, no JSON"]}' &&
      told[5] === '{"ok":false,"problems":["store"],"unsure":true}' &&
      !told[1].includes("unsure") &&
      told.slice(6, 12).every((x) => x === told[3]) &&
      told[12] === '{"ok":false,"problems":["HTTP 403, no reason given"]}' &&
      told[13] ===
        '{"ok":false,"problems":["HTTP 500, no reason given"],"unsure":true}' &&
      told[14] === '{"ok":false,"problems":["a"]}' && told[15] === told[12],
    told.join("; "),
  );
}

async function models(): Promise<void> {
  type Call = { think?: boolean; options: { num_predict: number } };
  const talk = async (replies: [number, unknown][], first?: number) => {
    const calls: Call[] = [];
    const out = await serving(async (r) => {
      calls.push(await r.json());
      const [status, body] =
        replies[Math.min(calls.length, replies.length) - 1];
      return Response.json(body, { status });
    }, async (base) => {
      Deno.env.set("OLLAMA_HOST", base);
      const x = await got(() => chat("m", "p", 1, first));
      return typeof x === "string" ? x : `${x.text}/${x.num_predict}`;
    });
    return `${out} ${
      calls.map((c) => `${"think" in c}:${c.options.num_predict}`)
    }`;
  };
  const said = (content: string, done_reason: string): [number, unknown] => [
    200,
    { message: { content }, done_reason },
  ];
  const cut = said("", "length"), T = THINKING_PREDICT;
  const was = Deno.env.get("OLLAMA_HOST");
  const cases = [
    [await talk([said("x", "stop")]), "x/1024 true:1024"],
    [await talk([[400, {}], said("x", "stop")]), "x/1024 true:1024,false:1024"],
    [await talk([cut, said("x", "stop")]), `x/${T} true:1024,true:${T}`],
    [await talk([said("x", "length")]), "x/1024 true:1024"],
    [await talk([said("", "stop")]), "/1024 true:1024"],
    [await talk([cut], T), `/${T} true:${T}`],
    [
      await talk([[500, { error: "e" }]]),
      'fell: ollama m: HTTP 500 {"error":"e"} true:1024',
    ],
  ];
  // A question that shows a program: thought over, under the longer limit, and
  // said to be so only where the model has the switch.
  const program = "What does it print?\n\n```\nprint(1 + 1)\n```\n\nSay it.";
  type Asked = { think?: boolean; options: { num_predict: number } };
  const how = async (refuses: boolean, prompt: string, first?: number) => {
    const calls: string[] = [];
    const out = await serving(async (r) => {
      const b = await r.json() as Asked;
      calls.push(`${b.think}:${b.options.num_predict}`);
      return refuses && b.think !== undefined
        ? Response.json({}, { status: 400 })
        : Response.json({ message: { content: "2" }, done_reason: "stop" });
    }, async (base) => {
      Deno.env.set("OLLAMA_HOST", base);
      return await chat("m", prompt, 1, first).then(
        (x) => `${x.think}/${x.num_predict}`,
        (e) => `fell: ${e.message}`,
      );
    });
    return `${out} ${calls}`;
  };
  const thought = [
    await how(false, program),
    await how(true, program),
    await how(false, program, 200),
    await how(false, "Write a program.\n\n```\ndef f(n):\n```\n"),
    await how(false, "What does print(1) print?"),
    await how(false, program.replace("```\n", "```python\n")),
    await how(false, program.replace("print(1", "print (1")),
    await how(
      false,
      "Which prints 2?\n\n```\nprint(1)\n```\n\n```\nprint(2)\n```\n",
    ),
    await how(false, "Write one with print(n).\n\n```\ndef f(n):\n```\n"),
  ].join("; ");
  check(
    "CHAT-PROGRAM",
    thought ===
      `true/${T} true:${T}; undefined/${T} true:${T},undefined:${T}; ` +
        "undefined/200 false:200; undefined/1024 false:1024; " +
        "undefined/1024 false:1024; " +
        `true/${T} true:${T}; `.repeat(3) + "undefined/1024 false:1024",
    thought,
  );
  {
    // The answer says that it was thought over, and a replay asks the same way.
    const w = await world(), home = Deno.makeTempDirSync();
    await w.card(w.a, "m:a");
    const q = await w.ask(program);
    const seen: string[] = [];
    const real = { log: console.log, home: Deno.env.get("MYC_FED_HOME") };
    let told = "";
    try {
      await serving(async (r) => {
        if (new URL(r.url).pathname === "/api/tags") {
          return Response.json({ models: [{ name: "m:a", digest: "d" }] });
        }
        const b = await r.json() as Asked;
        seen.push(`${b.think}:${b.options.num_predict}`);
        return Response.json({
          message: { content: "2" },
          done_reason: "stop",
        });
      }, async (base) => {
        Deno.env.set("OLLAMA_HOST", base);
        Deno.env.set("MYC_FED_HOME", home);
        await nodeOnce(
          { node: "n", operator: w.op, members: { "m:a": w.a } },
          w.roster,
          w.hub,
          { stances: false, log: () => {} },
        );
        const log = await w.hub.log();
        const ans = log.find((e) => e.type === "answer" && e.body.ask === q)!;
        told = canonical(ans.body.options as Json);
        const at = join(home, "h.json"), ros = join(home, "roster.json");
        Deno.writeTextFileSync(ros, JSON.stringify(w.roster));
        const held = new FileBackend(at);
        for (const e of log) await admit(held, w.roster, e);
        console.log = () => {};
        await main([
          "replay",
          await envelopeId(ans),
          "--hub",
          `file:${at}`,
          "--roster",
          ros,
        ]);
      });
    } finally {
      console.log = real.log;
      if (real.home === undefined) Deno.env.delete("MYC_FED_HOME");
      else Deno.env.set("MYC_FED_HOME", real.home);
    }
    check(
      "ANSWER-THOUGHT",
      told === `{"num_predict":${T},"seed":7,"temperature":0,"think":true}` &&
        seen.join() === `true:${T},true:${T}`,
      `${told} ${seen}`,
    );
  }
  if (was === undefined) Deno.env.delete("OLLAMA_HOST");
  else Deno.env.set("OLLAMA_HOST", was);
  const bad = cases.filter(([g, w]) => g !== w).map((x) => x.join(" not "));
  check("CHAT-CALLS", bad.length === 0, bad.join("; "));
}

async function files(): Promise<void> {
  const home = Deno.makeTempDirSync();
  const was = Deno.env.get("MYC_FED_HOME"),
    hubWas = Deno.env.get("MYC_FED_HUB");
  Deno.env.set("MYC_FED_HOME", home);
  Deno.env.delete("MYC_FED_HUB");
  try {
    const none = await got(() => memberKeys("m:1"));
    await initKeys("n");
    const one = await memberKeys("m:1"), two = await memberKeys("m:2");
    const again = await memberKeys("m:1");
    check(
      "KEYS-STAY",
      none === "fell: no keys: run `fed init` first" &&
        again.members["m:1"].pub === one.members["m:1"].pub &&
        again.members["m:2"].pub === two.members["m:2"].pub,
      `${canonical(none as Json)}`,
    );
    // A seal is kept until a hub has its reveal: a refusal loses no secret.
    const w = await world();
    const no = { post: () => Promise.resolve({ ok: false, problems: ["X"] }) };
    const quiet = () => {};
    const unsent = await postSealed(w.op, no, 1, quiet);
    const sent = await postSealed(w.op, w.hub, 1, quiet);
    await openSeals(w.op, no, quiet);
    const kept = Object.keys(loadSeals());
    const secret = loadSeals()[sent[0]];
    await openSeals(w.op, w.hub, quiet);
    const left = Object.keys(loadSeals());
    await keepSeal(sent[0], secret);
    await new Promise((r) => setTimeout(r, 1100)); // another moment, another id
    await openSeals(w.op, w.hub, quiet);
    const v = await view(w.roster, await w.hub.log());
    const opened = v.admitted.filter((x) => x.env.type === "reveal");
    check(
      "SEALS-KEPT",
      unsent.length === 0 && sent.length === 1 && kept.length === 2 &&
        left.length === 1 && left[0] !== sent[0] &&
        v.reveals.get(sent[0])?.id === opened[0].id,
      JSON.stringify({ unsent, sent, kept, left, opened: opened.length }),
    );
    check("VIEW-FIRST-REVEAL", opened.length === 2, `${opened.length} opened`);
    const roster: Roster = { v: "", operators: [] };
    const labels = [undefined, "local", "file:/x/y", "https://h.example/"]
      .map((s) => openHub(s, roster).label);
    check(
      "HUB-BY-NAME",
      labels.join() ===
        `local:${join(home, "hub.json")},local:${
          join(home, "hub.json")
        },local:/x/y,https://h.example/fed/v0`,
      labels.join(),
    );
    const path = join(home, "h.json");
    const be = localHub(roster, path).be as FileBackend;
    await be.exclusive(() => be.put("k", "one"));
    const ino = Deno.statSync(path).ino;
    await be.exclusive(() => be.put("k", "one"));
    const same = Deno.statSync(path).ino === ino;
    await be.exclusive(() => be.put("k", "two"));
    const other = localHub(roster, path).be;
    check(
      "FILE-HUB-WRITES-CHANGE",
      same && await other.get("k") === "two",
      `${same} ${await other.get("k")}`,
    );
    // A path that cannot be read is no empty hub.
    const shut = await got(() => localHub(roster, join(path, "x")).label);
    check("FILE-HUB-UNREADABLE", shut.startsWith("fell: "), shut);
  } finally {
    if (was === undefined) Deno.env.delete("MYC_FED_HOME");
    else Deno.env.set("MYC_FED_HOME", was);
    if (hubWas !== undefined) Deno.env.set("MYC_FED_HUB", hubWas);
  }
}

/** `fed node` over a hub that cannot be read at first: it says so, goes on and
 * reads it when it can; asked for one round, it fails. */
async function staysUp(): Promise<void> {
  const w = await world();
  const home = Deno.makeTempDirSync();
  Deno.writeTextFileSync(
    join(home, "keys.json"),
    JSON.stringify({ node: "n", operator: w.op, members: {} }),
    { mode: 0o600 },
  );
  const path = join(home, "h.json");
  const cli = new URL("../src/x7030_fed_cli.ts", import.meta.url).pathname;
  const start = (...args: string[]) =>
    new Deno.Command(Deno.execPath(), {
      // deno-fmt-ignore
      args: ["run", "-A", "-q", "--no-check", cli, "node", "--hub", `file:${path}`, ...args],
      env: { MYC_FED_HOME: home, OLLAMA_HOST: "http://127.0.0.1:9" },
      stdout: "null",
      stderr: "piped",
    }).spawn();
  Deno.writeTextFileSync(path, "not JSON");
  const once = await start("--once").output();
  const p = start("--interval", "0.05");
  let said = "", failed = 0;
  const late = setTimeout(() => p.kill(), 20_000);
  for await (const x of p.stderr.pipeThrough(new TextDecoderStream())) {
    said += x;
    failed = said.split("round failed").length - 1;
    if (failed >= 2) Deno.writeTextFileSync(path, "{}\n");
    if (said.includes("posted 0")) break;
  }
  clearTimeout(late);
  try {
    p.kill();
  } catch { /* it has ended */ }
  await p.status;
  // No number of seconds would be no pause at all.
  const odd = await start("--once", "--interval", "soon").output();
  check("NODE-INTERVAL", odd.code !== 0, `${odd.code}`);
  check(
    "NODE-STAYS-UP",
    failed >= 2 && said.includes("posted 0") && once.code !== 0,
    `${once.code} ${said.slice(0, 400)}`,
  );
}

/** The hub in a file, as another process and as HTTP see it. */
async function fileHub(): Promise<void> {
  const w = await world();
  const home = Deno.makeTempDirSync(), path = join(home, "h.json");
  const one = localHub(w.roster, path), two = localHub(w.roster, path);
  // A log longer than one page is read whole, each entry once. Were a page
  // asked for again and again, the tenth asking ends it.
  const env = await sign(w.op, "ask", { prompt: "q", to: [], seed: 1 }, AT);
  const many = Object.fromEntries(
    Array.from({ length: 1001 }, (_, i) => [
      `fed:log:${String(i).padStart(5, "0")}`,
      JSON.stringify({ ...env, at: String(i) }),
    ]),
  );
  Deno.writeTextFileSync(path, JSON.stringify(many));
  const list = one.be.list.bind(one.be);
  let asked = 0;
  one.be.list = (...x) => {
    if (++asked > 10) throw new Error("endless");
    return list(...x);
  };
  const log = await got(async () => (await one.log()).map((e) => e.at));
  check(
    "FILE-HUB-PAGES",
    Array.isArray(log) && log.length === 1001 && new Set(log).size === 1001,
    `${Array.isArray(log) ? log.length : log}`,
  );
  // One key asked for, with no listing before it, is the file's as it stands.
  writeWhole(path, JSON.stringify({ ...many, "fed:id:x": "there" }));
  const there = await two.be.get("fed:id:x");
  check("FILE-HUB-ONE-KEY", there === "there", `${there}`);
  // A name that cannot be written over leaves no half of it beside.
  Deno.mkdirSync(join(home, "dir", "in"), { recursive: true });
  const fell = await got(() => writeWhole(join(home, "dir"), "x"));
  const names = [...Deno.readDirSync(home)].map((e) => e.name).sort();
  check(
    "WRITE-LEAVES-NOTHING",
    `${fell}`.startsWith("fell: ") && names.join() === "dir,h.json",
    `${fell} ${names}`,
  );
  // Asked as `serve` asks it, without a port: tests are given no network.
  const routes = hubRoutes(w.roster, path);
  const read = async (at: string) => {
    const r = await routes(new Request(`http://127.0.0.1${at}`));
    return `${r.status} ${await r.text()}`;
  };
  const spec = await read("/fed/v0/spec"), other = await read("/fed/v1/log");
  const kept = Deno.readTextFileSync(
    new URL("../protocols/fed/SPEC.md", import.meta.url),
  );
  // While one admission has the file, what it has put is what it reads, though
  // somebody writes over the file without asking; and it is stored whole.
  const held = localHub(w.roster, join(home, "held.json"));
  await held.be.exclusive!(async () => {
    await held.be.put("a", "1");
    Deno.writeTextFileSync(join(home, "held.json"), '{"z":"9"}');
    await held.be.get("a");
    await held.be.put("b", "2");
  });
  const whole = Deno.readTextFileSync(join(home, "held.json")).trim();
  // Those that ask at once have it in the order they asked, however many they
  // are: a wait for the lock takes a thread, and the one who has it needs one, so
  // one waits for it at a time. (Whether 700 that wait at once stop for good is
  // the machine's to say: they do on a Mac, and on GitHub's Linux not always.)
  // In a process of its own, for one that waits so cannot be ended from within.
  const src = (f: string) =>
    JSON.stringify(new URL(`../src/${f}`, import.meta.url).href);
  const child = new Deno.Command(Deno.execPath(), {
    args: [
      "eval",
      "--no-check",
      `import { FileBackend } from ${src("x7020_fed_node.ts")};
      import { sha256Hex } from ${src("x7000_fed_envelope.ts")};
      const be = new FileBackend(${JSON.stringify(join(home, "q", "h.json"))});
      const turns = [], lock = Deno.FsFile.prototype.lock;
      let waiting = 0, most = 0;
      Deno.FsFile.prototype.lock = async function (x) {
        most = Math.max(most, ++waiting);
        try { return await lock.call(this, x); } finally { waiting--; }
      };
      await Promise.all(Array.from({ length: 700 }, (_, i) =>
        be.exclusive(async () => {
          await sha256Hex(String(i));
          turns.push(i);
        })));
      console.log(turns.length, turns.every((t, i) => t === i), most);`,
    ],
    stdout: "piped",
    stderr: "null",
  }).spawn();
  const late = setTimeout(() => child.kill("SIGKILL"), 20_000);
  const turns = new TextDecoder().decode((await child.output()).stdout).trim();
  clearTimeout(late);
  // A file nobody wrote since is not read again.
  const readFile = Deno.readFileSync;
  let readings = 0;
  Object.assign(Deno, {
    readFileSync: (p: string) => (readings++, readFile(p)),
  });
  try {
    for (let i = 0; i < 5; i++) await held.be.get("a");
  } finally {
    Object.assign(Deno, { readFileSync: readFile });
  }
  // A folder that is gone is no empty hub.
  const under = join(home, "under"),
    lost = localHub(w.roster, join(under, "h"));
  Deno.writeTextFileSync(under, "a file now");
  const empty = await got(() => lost.be.get("a"));
  check(
    "FILE-HUB-ALONE",
    whole === '{"a":"1","b":"2"}' &&
      turns === "700 true 1" && readings <= 1 &&
      `${empty}`.startsWith("fell: "),
    `${whole} | ${turns} | ${readings} | ${empty}`,
  );
  check(
    "SERVE-ROUTES",
    spec === `200 ${kept}` && other.startsWith("404 myc.fed/0 hub"),
    `${spec.slice(0, 80)} | ${other.slice(0, 80)}`,
  );
}

Deno.test("myc.fed/0 a node's round, its hub and its models", async () => {
  await rounds();
  await views();
  await overHttp();
  await ownFiles();
  await models();
  await files();
  await fileHub();
  await staysUp();
  if (failures.length) throw new Error(`FAIL ${failures.join(" ")}`);
});
