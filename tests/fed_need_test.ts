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
  fmtReading,
  named,
  needPrompt,
  needs,
  publicStore,
  type Question,
  questionProblem,
  readAnswers,
  readNeed,
} from "../src/x7090_fed_need.ts";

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

  const prompt = needPrompt(Q, "It MUST.\nAlways.");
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
  const [op, m] = await Promise.all(
    ["1", "2"].map((x) => keyPairFromSeed(x.repeat(64))),
  );
  const roster = {
    v: "myc.fed/0",
    operators: [{ name: "op", key: op.pub, since: "2026-01-01" }],
  } as Roster;
  const at = "2026-12-22T00:00:00Z";
  const need = {
    repository: "o/r",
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
  const text = fence(down);
  log.push(
    await sign(m, "answer", {
      ask: got[0]?.id ?? "",
      text,
      text_sha256: await sha256Hex(text),
      model: { runtime: "ollama", name: "m", digest: "d" },
      options: { seed: 1 },
      eval_ms: 1,
      done_reason: "stop",
    }, at),
  );
  const v1 = await view(roster, log);
  const back = readNeed(v1, got[0]?.id ?? "", Q);
  check(
    "NEED-LOG",
    v1.rejected === 0 && got.length === 1 && got[0].need.record === Q.record &&
      back.length === 1 && back[0].member === "m@n" &&
      back[0].state === "parts",
    [v1.rejected, got, back],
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
}

Deno.test("questions from need (MYC-14)", async () => {
  await cases();
  if (failures.length) throw new Error(`failed: ${failures.join(", ")}`);
});
