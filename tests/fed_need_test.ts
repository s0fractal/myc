// tests/fed_need_test.ts — questions from need (MYC-14): an ask names the open
// record it serves, and its answers are run beside a reference. One case per
// rule, printing `ok   ID` or `FAIL ID: detail` as fed0_test.ts does.

import {
  canonical,
  type Json,
  keyPairFromSeed,
  sha256Hex,
  sign,
} from "../src/x7000_fed_envelope.ts";
import type { Roster } from "../src/x7010_fed_hub.ts";
import { view } from "../src/x7020_fed_node.ts";
import {
  answerVerdict,
  reproduceCheck,
  stanceScore,
} from "../src/x7050_fed_check.ts";
import { budgets } from "../src/x7060_fed_budget.ts";
import { checkObjectShape, runTest } from "../src/x7040_fed_replayer.ts";
import {
  type Draft,
  draftProblem,
  ENDINGS,
  fmtReading,
  inputs,
  named,
  needOf,
  needPrompt,
  needs,
  publicStore,
  type Question,
  questionProblem,
  readAnswers,
  readNeed,
  readQuestion,
  unlike,
  wordsIn,
} from "../src/x7090_fed_need.ts";
import { main } from "../src/x7030_fed_cli.ts";

const failures: string[] = [];
function check(id: string, ok: boolean, detail: unknown = ""): void {
  if (!ok) failures.push(id);
  console.log(
    ok ? `ok   ${id}` : `FAIL ${id}: ${JSON.stringify(detail)?.slice(0, 600)}`,
  );
}

const Q: Question = {
  repository: "o/r",
  record: "a".repeat(64),
  name: "half",
  params: ["n", "up"],
  coding: "`up` is 1 to round up.",
  tests: ["half(4, 0) == 2"],
  reference: "def half(n, up):\n    return (n + up) // 2\n",
  grid: [[0, 1, 2, 3], [0, 1]],
  expected: "rounding forgotten",
};
const ID1 = Q.record;
const fence = (s: string) => "```python\n" + s + "\n```";

async function store(...recs: Record<string, unknown>[]) {
  const ids: string[] = [];
  const lines = [];
  for (const r of recs) {
    const rec = {
      kind: "entity",
      actor: "a",
      schema: "obligation@2",
      lineage: null,
      ...r,
    };
    ids.push(await sha256Hex(canonical(rec as unknown as Json)));
    lines.push(JSON.stringify({ record: rec }));
  }
  return { ids, text: lines.join("\n") + "\n" };
}

/** What the code of the federation gives where a question's reference speaks of
 * it: undefined where the code has no such case by itself. Logs here are not
 * signed: `budgets` reads envelopes already admitted. */
function byCode(): Record<string, (...x: number[]) => number | undefined> {
  type Env = Parameters<typeof budgets>[0][number];
  const log = (at = "2026-01-01T00:00:00Z") => {
    const adm: Env[] = [];
    const put = (type: string, from: string, body: Record<string, unknown>) => {
      const id = `${type}${adm.length}`;
      adm.push(
        { id, env: { v: "myc.fed/0", type, from, at, body, sig: "" } } as Env,
      );
      return id;
    };
    const card = (member: string) =>
      put("card", "op", { member, name: member });
    const ask = (from: string, more = {}) =>
      put("ask", from, { prompt: "How many?", to: [], seed: 1, ...more });
    const say = (from: string, a: string, text: string) =>
      put("answer", from, { ask: a, text });
    const check = (a: string, expect: number) =>
      put("check", "op", { ask: a, expect, check: { op: "count" } });
    const refute = (
      from: string,
      target: string,
      expect: number,
      op = "arith",
    ) => put("challenge", from, { target, expect, check: { op } });
    return { adm, put, card, ask, say, check, refute };
  };
  const day = (n: number) =>
    new Date(Date.parse("2026-01-01T00:00:00Z") + n * 86400_000).toISOString()
      .slice(0, 10);
  // Budgets a member can stand at, by the number of days it did nothing.
  const idle = new Map<number, number>();
  {
    const l = log();
    l.card("m");
    for (let d = 0; d < 60; d++) {
      idle.set(budgets(l.adm, day(d)).members.m.budget, d);
    }
  }
  const sealed = "e".repeat(64);
  return {
    "01-budget.json": (counted, days) => {
      const l = log();
      l.card("m");
      for (let k = 0; k < counted; k++) {
        const a = l.ask("op");
        l.say("m", a, "7");
        l.check(a, 7);
      }
      return budgets(l.adm, day(days)).members.m.budget;
    },
    "02-sealed.json": (budget, called, right) => {
      const d = idle.get(budget);
      if (d === undefined) return undefined;
      const l = log();
      l.card("m");
      const later = log(`${day(d)}T00:00:00Z`);
      const a = later.ask("op", { sealed });
      later.say("m", a, called ? "RIGHT" : "WRONG");
      later.put("reveal", "op", { ask: a, claimed: 5, expect: right ? 5 : 6 });
      return budgets([...l.adm, ...later.adm]).members.m.budget;
    },
    "03-stance.json": (stance, verdict) =>
      ["unscored", "supported", "contradicted"].indexOf(
        stanceScore(
          ["unsure", "agree", "disagree"][stance],
          (["silent", "confirmed", "refuted"] as const)[verdict],
        ),
      ),
    "04-first-answer.json": (nth, answer, check) => {
      const l = log();
      l.card("m");
      const a = l.ask("op");
      for (let k = 1; k < nth; k++) l.say("m", a, "3");
      if (check < answer) l.check(a, 7);
      l.say("m", a, "7");
      if (check > answer) l.check(a, 7);
      return budgets(l.adm).members.m.confirmed;
    },
    "05-challenge-counts.json": (rank, at, settled, whose, nth) => {
      const l = log();
      const author = ["w", "c", "asker"][whose];
      for (const m of ["w", "c", "asker"]) l.card(m);
      const a = l.ask("asker");
      for (let k = 1; k < nth; k++) l.say(author, a, "3");
      const x = l.say(author, a, "6");
      for (let k = 1; k < rank; k++) l.refute(`other${k}`, x, 7);
      if (settled < at) l.check(a, 7);
      l.refute("c", x, 7);
      if (settled > at) l.check(a, 7);
      return budgets(l.adm).members.c.challenges;
    },
    "07-arith.json": (a, b, c) => {
      const check = { op: "arith", text: `${a} + ${b} * ${c}` };
      if (checkObjectShape(check, "check").length) return -1;
      const v = Number(BigInt(a) + BigInt(b) * BigInt(c));
      return reproduceCheck({ check, expect: v }, check.text).problem ? -1 : v;
    },
    "08-reading.json": (one, two, asked, gives) =>
      ["silent", "confirmed", "refuted"].indexOf(
        answerVerdict(
          [one, two].filter((n) => n !== -1).join(" and then "),
          gives,
          `Not ${asked}, but?`,
        ),
      ),
    "09-refuted-when.json": (test, seal, gives, expect, wrong) => {
      const l = log();
      for (const m of ["w", "c"]) l.card(m);
      const a = l.ask("op", seal ? { sealed } : {});
      const x = l.say("w", a, seal ? "RIGHT" : String(wrong ? 1 : gives));
      l.refute("c", x, expect, test ? "test" : "arith");
      if (budgets(l.adm).members.c.challenges) return 1;
      if (gives === -1) return 0;
      if (seal) {
        const claimed = wrong ? gives + 1 : gives;
        l.put("reveal", "op", { ask: a, claimed, expect: gives });
      } else l.check(a, gives);
      return 2 * budgets(l.adm).members.c.challenges;
    },
    // Where the asker's own answer is challenged, or one's own, another rule
    // (SPEC §5.2) decides too: this one is read where it stands alone.
    "10-own-ask.json": (asker, answerer, challenger) => {
      if (challenger === answerer || answerer === asker) return undefined;
      const paid = (text: string) => {
        const l = log();
        for (const m of ["1", "2", "3"]) l.card(m);
        const a = l.ask(String(asker));
        const x = l.say(String(answerer), a, text);
        l.refute(String(challenger), x, 7);
        l.check(a, 7);
        return budgets(l.adm).members;
      };
      return paid("7")[answerer].confirmed +
        2 * paid("6")[challenger].challenges;
    },
  };
}

async function cases() {
  check(
    "NEED-QUESTION",
    questionProblem(Q) === null &&
      questionProblem({ ...Q, tests: ["half(4, 0) == 3"] }) !== null &&
      questionProblem({ ...Q, tests: ["other(4, 0) == 2"] }) !== null &&
      questionProblem({ ...Q, grid: [[1], [1], [1]] }) !== null &&
      questionProblem({
          ...Q,
          grid: [Array.from({ length: 4001 }, (_, i) => i), [0]],
        }) !== null &&
      questionProblem({ ...Q, reference: "def half(n, up):\n  return 2\n" }) ===
        null &&
      questionProblem({
          ...Q,
          reference: "def half(n, up):\n    return 8 // n\n",
        }) !== null,
  );

  // Each is refused for what is wrong with it, and not for what comes of it.
  const why = ([
    [{ name: "half it" }, "name is"],
    [{ params: [] }, "params are"],
    [{ coding: " " }, "coding, expected"],
    [{ grid: [[1]] }, "grid lists"],
    [{ tests: [] }, "tests are lines"],
    [{ tests: ["other(4, 0) == 2"] }, "no test of half: other"],
    [{ tests: ["half(4, 0)"] }, "no test of half: half(4, 0)"],
    [{ repository: "o" }, "repository is"],
    [{ record: "ab" }, "record is"],
  ] as [Partial<Question>, string][]).map(([x, says]) => {
    const got = `${questionProblem({ ...Q, ...x })}`;
    return got.startsWith(says) ? "" : `${says}: ${got}`;
  }).filter(Boolean);
  check("NEED-WHY", !why.length, why);

  const { repository: _r, record: _i, ...shape } = Q;
  check(
    "NEED-DRAFT",
    draftProblem({ ...shape, words: "It MUST." }) === null &&
      draftProblem({ ...shape, words: " " }) !== null &&
      draftProblem({ ...shape, words: ["x"] } as unknown as Draft) !== null &&
      draftProblem({ ...shape, words: "x", tests: ["half(4, 0) == 3"] }) !==
        null,
  );

  // The command: named models answer here, once each, and nothing else is
  // asked of the network, which is stood in for.
  const called: string[] = [];
  const told: string[] = [];
  const place = Deno.makeTempDirSync();
  const kept = `${place}/kept`;
  Deno.writeTextFileSync(
    `${place}/q.json`,
    JSON.stringify({ ...shape, words: "It MUST." }),
  );
  // Damaged: named models must not need it (Codex on #58).
  Deno.writeTextFileSync(`${place}/keys.json`, "{");
  const spoilt: string[] = [];
  let slow = 0, overlap = "";
  const was = {
    fetch: globalThis.fetch,
    log: console.log,
    error: console.error,
    exit: Deno.exit,
    home: Deno.env.get("MYC_FED_HOME"),
  };
  const out: string[] = [];
  let lacking = "";
  try {
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      const { pathname } = new URL(url);
      if (pathname === "/api/tags") {
        return Response.json({
          models: ["a:1", "b:1", "c:1"].map((name) => ({ name, digest: "d" })),
        });
      }
      const b = JSON.parse(String(init?.body));
      if (slow) await new Promise((r) => setTimeout(r, slow));
      called.push(`${pathname} ${b.model}`);
      told.push(b.messages[0].content);
      const program = b.model === "a:1"
        ? Q.reference.trim()
        : "def half(n, up):\n    return n // 2";
      return Response.json({
        message: { content: fence(program) },
        done_reason: "stop",
      });
    }) as typeof fetch;
    console.log = (x: string) => out.push(x);
    console.error = (x: string) => {
      if (/no local model/.test(String(x))) lacking = String(x);
    };
    Deno.exit = (() => {
      throw new Error("exit");
    }) as typeof Deno.exit;
    Deno.env.set("MYC_FED_HOME", place);
    const into = (to: string, models: string, ...more: string[]) =>
      main([
        ...["draft", `${place}/q.json`, "--out", to, "--models", models],
        ...more,
      ]);
    const draft = (models: string, ...more: string[]) =>
      into(kept, models, ...more);
    const said = (e: unknown) => void out.push(String(e));
    await draft("a:1").catch(said);
    await draft("a:1,b:1").catch(said);
    await draft("a:1,b:1", "--read").catch(said);
    await draft("a:1,none:1").catch(() => {});
    // Drafts that wait side by side and share the file: each answer stays, and
    // one model's stands once (Codex on #58).
    const [calls, lines] = [called.length, out.length];
    slow = 50;
    overlap = await Promise.all(
      ["a:1", "b:1", "a:1"].map((m) => into(`${place}/shared`, m)),
    ).then(() => {
      const all = JSON.parse(Deno.readTextFileSync(`${place}/shared`));
      return all.map((x: { model: string }) => x.model).sort().join();
    }).catch(String);
    slow = 0;
    called.length = told.length = calls;
    out.length = lines;
    // Kept answers that cannot be read are not written over.
    const text = (x: unknown) => new TextEncoder().encode(JSON.stringify(x));
    const good = text([{ question: "q", model: "a:1", text: "?" }]);
    Deno.writeFileSync(kept, good);
    await draft("a:1", "--read").catch((e) => spoilt.push(`good: ${e}`));
    const bytes = good.map((b) => b === 63 ? 255 : b);
    for (
      const bad of [bytes, text({}), text([null]), text([{ question: "q" }])]
    ) {
      Deno.writeFileSync(kept, bad);
      const why = await draft("c:1").then(() => "", (e) => String(e));
      if (
        !why.includes("cannot be read") ||
        `${Deno.readFileSync(kept)}` !== `${bad}`
      ) spoilt.push(`${new TextDecoder().decode(bad).slice(0, 40)}: ${why}`);
    }
  } finally {
    globalThis.fetch = was.fetch;
    console.log = was.log;
    console.error = was.error;
    Deno.exit = was.exit;
    if (was.home === undefined) Deno.env.delete("MYC_FED_HOME");
    else Deno.env.set("MYC_FED_HOME", was.home);
    Deno.removeSync(place, { recursive: true });
  }
  check("NEED-DRAFT-OVERLAP", overlap === "a:1,b:1", overlap);
  check("NEED-DRAFT-KEPT", !spoilt.length, spoilt);
  check(
    "NEED-DRAFT-RUN",
    called.join() === "/api/chat a:1,/api/chat b:1" &&
      told.every((p) => p === needPrompt(shape, "It MUST.")) &&
      /same {3}a:1/.test(out[2]) && /parts {2}b:1/.test(out[2]) &&
      !/b:1/.test(out[0]) && lacking.includes("none:1"),
    [called, out, lacking],
  );

  // A list of one string reads as the string to a pattern, and is signed as a
  // list: no field takes one for the other.
  const lists =
    (["repository", "record", "name", "coding", "reference"] as const)
      .map((k) =>
        questionProblem({ ...Q, [k]: [Q[k]] } as unknown as Question)
      );
  const inner = [
    { params: [["n"], "up"] },
    { tests: [Q.tests] },
    { grid: ["0123", [0, 1]] },
  ].map((x) => questionProblem({ ...Q, ...x } as unknown as Question));
  check(
    "NEED-TYPES",
    [...lists, ...inner].every((x) => x !== null) &&
      needOf({ need: { repository: "o/r", record: ID1, question: ID1 } }) !==
        null &&
      [{ repository: ["o/r"] }, { record: [ID1] }, { question: [ID1] }].every((
        x,
      ) =>
        needOf({
          need: { repository: "o/r", record: ID1, question: ID1, ...x },
        }) === null
      ),
    [lists, inner],
  );

  // What else the asker put there goes no further: `fed needs --json` prints a
  // need with the engine's own writer, which ends on a deep one (Codex on #69).
  let deep: Json = 1;
  for (let i = 0; i < 12000; i++) deep = [deep];
  const three = { repository: "o/r", record: ID1, question: ID1 };
  check(
    "NEED-ALONE",
    canonical(
          needOf({ need: { ...three, by: deep, x: deep } }) as unknown as Json,
        ) ===
        canonical(three) &&
      needOf({ need: { ...three, by: "ann" } })?.by === "ann" &&
      [undefined, null, 7, "o/r", []].every((need) =>
        needOf({ need }) === null
      ),
  );

  // The header the prompt gives must be one the replayer reads.
  const signatures = [
    { params: ["n", "n"] },
    { params: ["n", "if"] },
    { params: ["n", "not"] },
    { params: ["n"], grid: [[4]] },
  ].map((x) => questionProblem({ ...Q, ...x }));
  const named_if = questionProblem({
    ...Q,
    name: "while",
    tests: ["while(4, 0) == 2"],
  });
  check(
    "NEED-HEADER",
    [...signatures, named_if].every((x) => x?.startsWith("no program can be")),
    [signatures, named_if],
  );

  // Which records are open.
  const one = await store(
    { body: { state: "open", statement: "owed" } },
    { body: { state: "done", statement: "over" } },
    { schema: "claim@1", body: { state: "backed", text: "It MUST." } },
    { schema: "claim@1", body: { state: "backed", text: "It MUST too." } },
    { schema: "pr-head@1", body: { state: "open" } },
  );
  const [owed, over, claim, other, silent] = one.ids;
  const more = await store(
    {
      kind: "attest",
      schema: null,
      actor: "b",
      body: { target: claim, verdict: "accept" },
    },
    {
      kind: "attest",
      schema: null,
      actor: "a",
      body: { target: other, verdict: "accept" },
    },
    { lineage: owed, body: { state: "open", statement: "owed, again" } },
  );
  const both = one.text + more.text;
  const is = async (text: string, id: string) => (await named(text, id))?.open;
  check(
    "NEED-OPEN",
    await is(one.text, owed) === true && await is(one.text, over) === false &&
      await is(both, owed) === false && await is(both, more.ids[2]) === true &&
      await is(one.text, claim) === true && await is(both, claim) === false &&
      await is(both, other) === true && await is(one.text, silent) === false &&
      await named(one.text, "b".repeat(64)) === null &&
      (await named(one.text, claim))!.words === "It MUST.",
  );

  // A finding is open while it stands, as Warrant says of a challenge.
  const against = (target: string, more = {}) => ({
    kind: "challenge",
    schema: "finding@1",
    actor: "c",
    body: { target, statement: "P2 It MUST not", ...more },
  });
  const guard = (quorum: number) => ({ quorum });
  const bases = await store(
    { body: { state: "open", statement: "a head" }, guard: guard(1) },
    against("f".repeat(64)),
  );
  const [base, astray] = bases.ids;
  const then = await store(
    against(base),
    { ...against(base), schema: null },
    { lineage: base, body: { statement: "second" }, guard: guard(1) },
    { lineage: base, body: { statement: "no guard" } },
  );
  const [finding, bare, newer, unguarded] = then.ids;
  // Two are asked for: one, or one twice, does not settle it.
  const pair = { quorum: 2, match: { verdict: "accept", scope: "all" } };
  const two = await store(
    { lineage: base, body: { statement: "by two" }, guard: pair },
    { schema: "claim@1", body: { text: "It MUST." }, guard: guard(2) },
    { schema: "claim@1", body: { text: "It MUST." }, guard: guard(0) },
    {
      lineage: base,
      body: { statement: "of no scope" },
      guard: { quorum: 1, match: { verdict: "accept", scope: null } },
    },
  );
  const [byTwo, claim2, claim0, noScope] = two.ids;
  const last = await store(
    { lineage: newer, body: { statement: "third" }, guard: guard(1) },
    against(newer),
  );
  const verdictOn = (target: string, actor: string, verdict = "accept") => ({
    kind: "attest",
    schema: null,
    actor,
    body: { target, verdict },
  });
  const openAt = async (id: string, ...more: Record<string, unknown>[]) =>
    await is(
      bases.text + then.text + last.text + two.text +
        (await store(...more)).text,
      id,
    );
  const sworn = (actor: string, more = {}) => ({
    ...verdictOn(byTwo, actor),
    body: { target: byTwo, verdict: "accept", scope: "all" },
    ...more,
  });
  const unscoped = verdictOn(noScope, "b"); // says nothing of a scope
  const stands = [
    await openAt(finding),
    await openAt(finding, unscoped),
    await openAt(bare),
    await openAt(finding, verdictOn(newer, "a")), // its own author
    await openAt(finding, verdictOn(newer, "b", "declined")),
    await openAt(finding, verdictOn(base, "b")), // the version it is against
    await openAt(finding, verdictOn(unguarded, "b")),
    await openAt(last.ids[1], verdictOn(newer, "b")),
    await openAt(finding, sworn("b")),
    await openAt(finding, sworn("b"), sworn("b", { at: 9 }), sworn("a")),
    await openAt(finding, sworn("b"), verdictOn(byTwo, "c")), // not all of it
    await openAt(claim2, verdictOn(claim2, "b")),
    await openAt(claim0),
  ];
  const settled = [
    await openAt(finding, verdictOn(newer, "b")),
    await openAt(finding, {
      ...unscoped,
      body: { ...unscoped.body, scope: null },
    }),
    await openAt(finding, verdictOn(last.ids[0], "b")),
    await openAt(finding, sworn("b"), sworn("c")),
    await openAt(claim2, verdictOn(claim2, "b"), verdictOn(claim2, "c")),
    await openAt(finding, {
      lineage: base,
      body: { text: "n" },
      guard: guard(0),
    }),
    await openAt(astray), // against what the store does not hold
  ];
  check(
    "NEED-FINDING",
    stands.every((x) => x === true) && settled.every((x) => x === false) &&
      (await named(bases.text + then.text, finding))!.words ===
        "P2 It MUST not",
    [stands, settled],
  );

  const asked: [string, RequestInit | undefined][] = [];
  const answer = (status: number) =>
    ((u: string, i?: RequestInit) => {
      asked.push([u, i]);
      return Promise.resolve(new Response("lines", { status }));
    }) as typeof fetch;
  const read = await publicStore("o/r", answer(200));
  const refused = await publicStore("o/r", answer(404)).then(
    () => "",
    (e) => e.message,
  );
  const odd = await publicStore("o/r/../x", answer(200)).then(
    () => "",
    (e) => e.message,
  );
  check(
    "NEED-PUBLIC",
    read === "lines" && refused.includes("404") && odd !== "" &&
      asked.length === 2 && asked[0][1]?.credentials === "omit" &&
      asked[0][1]?.headers === undefined,
    [read, refused, odd, asked],
  );

  const W = "It MUST.\nAlways.";
  const prompt = needPrompt(Q, W);
  check(
    "NEED-PROMPT",
    prompt.includes("> It MUST.\n> Always.") && prompt.includes(Q.coding) &&
      prompt.split("\n").includes(Q.tests[0]) && !prompt.includes("// 2") &&
      !prompt.includes(Q.expected),
    prompt,
  );

  // The answers, run over the grid.
  const down = "def half(n, up):\n    return n // 2";
  const rs = readAnswers(Q, [
    {
      id: "1",
      member: "right",
      text: fence("def half(a, b):\n    return (a + b) // 2"),
    },
    { id: "2", member: "down", text: fence(down) },
    { id: "3", member: "down-too", text: fence(down + " + 0") },
    { id: "4", member: "off", text: fence("def half(n, up):\n    return 7") },
    { id: "5", member: "words", text: "I would halve it." },
    { id: "6", member: "words-too", text: "I would not." },
    { id: "7", member: "down", text: fence(Q.reference.trim()) },
    {
      id: "8",
      member: "part",
      text: fence(
        "def half(n, up):\n    return (n + up) // 2 if n else 1 // n",
      ),
    },
  ]);
  const stray = readAnswers(Q, [
    { id: "1", member: "m", text: fence(Q.reference.trim()) + "\n```" },
    { id: "2", member: "n", text: fence("x") + "\n" + fence("y") },
  ]);
  check(
    "NEED-STRAY-FENCE",
    stray[0].state === "same" && stray[1].state === "none",
    stray,
  );
  const by = Object.fromEntries(rs.map((r) => [r.member, r]));
  check(
    "NEED-STATES",
    JSON.stringify(rs.map((r) => [r.member, r.state, r.apart])) ===
      JSON.stringify([
        ["right", "same", 0],
        ["down", "parts", 2],
        ["down-too", "parts", 2],
        ["off", "fails", 8],
        ["words", "none", 8],
        ["words-too", "none", 8],
        ["part", "parts", 2],
      ]),
    rs,
  );
  check(
    "NEED-FIRST-APART",
    JSON.stringify(by.down.first) ===
        JSON.stringify({ input: [1, 1], gives: 0, reference: 1 }) &&
      by.right.first === null,
    by.down,
  );
  check(
    "NEED-ALIKE",
    by.down.alike.join() === "down-too" && by["down-too"].alike.join() ===
        "down" &&
      by.words.alike.length === 0 && by.right.alike.length === 0,
    rs,
  );
  check(
    "NEED-TEXT",
    fmtReading(Q, [by.down]) ===
      "  parts  down: apart at 2 of 8; half(1, 1) gives 0, the reference 1; as down-too",
    fmtReading(Q, rs),
  );

  // In a log: only an ask that names a record is one, and a hub admits it.
  const [op, m, twin] = await Promise.all(
    ["1", "2", "3"].map((x) => keyPairFromSeed(x.repeat(64))),
  );
  const roster = {
    v: "myc.fed/0",
    operators: [{ name: "op", key: op.pub, since: "2026-01-01" }],
  } as Roster;
  const at = "2026-12-22T00:00:00Z";
  const need = {
    repository: Q.repository,
    record: Q.record,
    question: "c".repeat(64),
  };
  const ask = (n: Json, seed: number) =>
    sign(op, "ask", { prompt, to: [], seed, need: n }, at);
  const good = await ask(need, 1);
  const log = [
    await sign(op, "card", {
      member: m.pub,
      node: "n",
      name: "m@n",
      model: { runtime: "ollama", name: "m", digest: "d" },
    }, at),
    good,
    await ask({ ...need, record: "abc" }, 2),
    await ask("o/r", 3),
  ];
  const v0 = await view(roster, log);
  const got = needs(v0);
  const answered = async (k: typeof m, program: string) => {
    const text = fence(program);
    return await sign(k, "answer", {
      ask: got[0]?.id ?? "",
      text,
      text_sha256: await sha256Hex(text),
      model: { runtime: "ollama", name: "m", digest: "d" },
      options: { seed: 1 },
      eval_ms: 1,
      done_reason: "stop",
    }, at);
  };
  log.push(await answered(m, down));
  const v1 = await view(roster, log);
  const back = readNeed(v1, got[0], Q, W) ?? [];
  check(
    "NEED-LOG",
    v1.rejected === 0 && got.length === 1 && got[0].need.record === Q.record &&
      back.length === 1 && back[0].member === m.pub &&
      back[0].name === "m@n" && back[0].state === "parts",
    [v1.rejected, got, back],
  );

  // Two members may carry one name: each keeps its own first answer.
  log.push(
    await sign(op, "card", {
      member: twin.pub,
      node: "n",
      name: "m@n",
      model: { runtime: "ollama", name: "m", digest: "d" },
    }, at),
    await answered(m, Q.reference.trim()),
    await answered(twin, down + " + 0"),
  );
  const v2 = await view(roster, log);
  const twins = readNeed(v2, got[0], Q, W) ?? [];
  const said = fmtReading(Q, twins);
  check(
    "NEED-KEYS",
    v2.rejected === 0 &&
      JSON.stringify(twins.map((r) => [r.member, r.state, r.alike])) ===
        JSON.stringify([
          [m.pub, "parts", [twin.pub]],
          [twin.pub, "parts", [m.pub]],
        ]) &&
      said.includes(`m@n (${m.pub.slice(0, 8)}): apart`) &&
      said.includes(`as m@n (${twin.pub.slice(0, 8)})`),
    [v2.rejected, twins, said],
  );

  // An ask that names one record and a question about another is not read.
  const elsewhere = { ...got[0].need, record: "d".repeat(64) };
  const otherRepo = { ...got[0].need, repository: "o/else" };
  check(
    "NEED-RECORD",
    readNeed(v2, { ...got[0], need: elsewhere }, Q, W) === null &&
      readNeed(v2, { ...got[0], need: otherRepo }, Q, W) === null,
    readNeed(v2, { ...got[0], need: elsewhere }, Q, W),
  );

  // Nor is one whose members saw other words, another coding, other examples,
  // another function or an instruction of its own: those answers say nothing
  // of this record. Nor one whose record nobody here can show.
  const seen = (p: string, words: string | null = W) =>
    unlike({ ...got[0], prompt: p }, Q, words);
  const differ = [
    needPrompt(Q, "It MUST NOT.\nAlways."),
    needPrompt({ ...Q, coding: "`up` is 0 to round up." }, W),
    needPrompt({ ...Q, tests: ["half(4, 0) == 3"] }, W),
    needPrompt({ ...Q, name: "third" }, W),
    needPrompt(Q, W) + " Round down.",
    "Round down. " + needPrompt(Q, W),
    "",
  ].map((p) => seen(p));
  check(
    "NEED-PROMPT-HELD",
    ENDINGS.length === 2 &&
      ENDINGS.every((x) => seen(needPrompt(Q, W, x)) === null) &&
      differ.every((x) => x === "the members were asked something else"),
    differ,
  );
  check(
    "NEED-UNREAD",
    /no store/.test(seen(needPrompt(Q, W), null) ?? "") &&
      readNeed(v2, got[0], Q, null) === null &&
      readNeed(v2, got[0], Q, "Other words.") === null,
    seen(needPrompt(Q, W), null),
  );

  // A store that is cut short or gone takes nothing from the next one.
  const whole = await store({ body: { state: "open", statement: "owed" } });
  const gives = (t: string) => () => Promise.resolve(t);
  const gone = () => Promise.reject(new Error("404"));
  const cut = gives(whole.text + whole.text.slice(0, 20));
  const from = await Promise.all(
    [[cut, gives(whole.text)], [gone, gives(whole.text)], [cut], [gone], []]
      .map((s) => wordsIn(whole.ids[0], s)),
  );
  check(
    "NEED-STORES",
    canonical(from) === canonical(["owed", "owed", null, null, null]),
    from,
  );

  // A record that says nothing lends no words: an ask that quotes an empty
  // line, a title's record or one of blanks, has nothing to be read beside.
  const mute = await store(
    { schema: "pr-head@1", body: { state: "open", title: "a title" } },
    { body: { state: "open", statement: "" } },
    { body: { state: "open", statement: " \n\u200b" } },
    { schema: "claim@1", body: { text: "---" } },
    { body: { state: "open", statement: 7 } },
  );
  const wordless = await Promise.all(mute.ids.map(async (id) => {
    const words = await wordsIn(id, [gives(mute.text)]);
    const ask = { ...got[0], prompt: needPrompt(Q, "") };
    return [
      words,
      (await named(mute.text, id))!.open,
      readNeed(v2, ask, Q, words),
    ];
  }));
  check(
    "NEED-WORDLESS",
    wordless.length === 5 &&
      wordless.every((w) => w[0] === null && w[1] === false && w[2] === null),
    wordless,
  );

  // The digest is the file's own. What is no UTF-8, or no question, is named.
  const bytes = (t: string) => new TextEncoder().encode(t);
  const utf8 = bytes(JSON.stringify({ ...Q, expected: "r\u00e9sum\u00e9" }));
  const latin = Uint8Array.from(
    JSON.stringify({ ...Q, expected: "r\u00e9sum\u00e9" }),
    (c) => c.charCodeAt(0),
  );
  const ofFile = await Promise.all(
    [
      utf8,
      latin,
      new Uint8Array([0xef, 0xbb, 0xbf, ...utf8]),
      bytes("{"),
      bytes("null"),
      bytes('{"x":1}'),
    ].map(readQuestion),
  );
  check(
    "NEED-DIGEST",
    ofFile[0].q?.name === "half" && ofFile[0].why === null &&
      ofFile[0].digest === await sha256Hex(new TextDecoder().decode(utf8)) &&
      ofFile.slice(1).every((f) => f.q === null && !!f.why) &&
      new Set(ofFile.map((f) => f.digest)).size === 6,
    ofFile.map((f) => [f.digest.slice(0, 8), f.why]),
  );

  // Every question kept here can be asked, and serves a record of a store.
  const dir = new URL("../protocols/fed/needs/", import.meta.url);
  const own = Deno.readTextFileSync(
    new URL("../.warrant/records.jsonl", import.meta.url),
  );
  const bad: unknown[] = [];
  let files = 0;
  for (const e of Deno.readDirSync(dir)) {
    if (!e.name.endsWith(".json")) continue;
    files++;
    const q = JSON.parse(Deno.readTextFileSync(new URL(e.name, dir)));
    const why = questionProblem(q);
    if (why) bad.push([e.name, why]);
    if (q.repository === "s0fractal/myc" && !(await named(own, q.record))) {
      bad.push([e.name, "no such record"]);
    }
  }
  check("NEED-FILES", bad.length === 0 && files >= 10, [files, bad]);

  // The references hold what the code does, wherever it has the case.
  const apart: unknown[] = [];
  const read_: Record<string, number> = {};
  for (const [name, code] of Object.entries(byCode())) {
    const q: Question = JSON.parse(Deno.readTextFileSync(new URL(name, dir)));
    for (const x of inputs(q)) {
      const got = code(...x);
      if (got === undefined) continue;
      read_[name] = (read_[name] ?? 0) + 1;
      const ref = runTest(q.reference, `${q.name}(${x.join(", ")}) == 0`);
      if (got !== ref) apart.push([name, x, got, ref]);
    }
  }
  console.log("inputs held to the code:", JSON.stringify(read_));
  check(
    "NEED-HELD",
    apart.length === 0 && Object.keys(read_).length === 9,
    [apart.length, apart.slice(0, 5)],
  );
}

Deno.test("questions from need (MYC-14)", async () => {
  await cases();
  if (failures.length) throw new Error(`failed: ${failures.join(", ")}`);
});
