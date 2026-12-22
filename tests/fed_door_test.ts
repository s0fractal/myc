// tests/fed_door_test.ts — what a node owes a dormant member it runs (SPEC
// §5.2.2, MYC-16). Prints `ok   ID` or `FAIL ID: detail` as tests/mutants.py
// reads. The log grows as the node posts, and every envelope is admitted by the
// protocol's own replay, so a challenge here is one a hub would store.

import {
  type Envelope,
  envelopeId,
  type Json,
  type KeyPair,
  keyPairFromSeed,
  sha256Hex,
  sign,
} from "../src/x7000_fed_envelope.ts";
import { replay, type Roster } from "../src/x7010_fed_hub.ts";
import { nodeOnce, type NodeOptions } from "../src/x7020_fed_node.ts";
import { budgets } from "../src/x7060_fed_budget.ts";
import { revealBody, type Sealed, sealOf } from "../src/x7055_fed_seal.ts";
import { returns } from "../src/x7070_fed_selection.ts";
import { challengeFrom, checkIn } from "../src/x7075_fed_door.ts";

const failures: string[] = [];
function check(id: string, ok: boolean, detail: unknown = ""): void {
  console.log(
    (ok ? "ok   " : "FAIL ") + id + (ok ? "" : `: ${JSON.stringify(detail)}`),
  );
  if (!ok) failures.push(id);
}
const key = async (name: string) =>
  await keyPairFromSeed(await sha256Hex(`myc.fed/0 door key ${name}`));

const T0 = "2026-12-01T00:00:00Z";
const T = "2027-02-15T10:00:00Z"; // whoever earned nothing since T0 is at 0
const NEXT = "2027-02-16T10:00:00Z";
const Q = "What is 439 * 31 + 425? Reply with the number and one sentence.";
const seal = (claimed: number, salt: string): Sealed => ({
  statement: `'strawberry' has ${claimed} letters 'r'`,
  claimed,
  check: { op: "count", text: "strawberry", needle: "r" },
  expect: 3,
  salt: salt.repeat(32),
});

async function cases(): Promise<void> {
  const op = await key("op");
  const sleeper = await key("sleeper");
  const awake = await key("awake");
  const other = await key("other");
  const roster: Roster = {
    v: "myc.fed/0",
    operators: [{ key: op.pub, name: "op", since: "2026-12-01" }],
  };
  const card = (m: KeyPair, name: string, at: string) =>
    sign(op, "card", {
      member: m.pub,
      name,
      node: "n",
      model: { runtime: "ollama", name, digest: "d" },
    }, at);
  const ask = (
    prompt: string,
    at = T,
    more: Record<string, Json> = {},
    by = op,
  ) => sign(by, "ask", { prompt, to: [], seed: 1, ...more }, at);
  const answer = async (m: KeyPair, to: Envelope, text: string, at = T) =>
    await sign(m, "answer", {
      ask: await envelopeId(to),
      text,
      text_sha256: await sha256Hex(text),
      model: { runtime: "ollama", name: "m", digest: "d" },
      options: { temperature: 0, seed: 1, num_predict: 1024 },
      eval_ms: 1,
    }, at);
  const sealed = async (s: Sealed, at = T, by = op) =>
    await ask(`Right or wrong?\n\n${s.statement}`, at, {
      sealed: await sealOf(s),
    }, by);
  const cards = [
    await card(sleeper, "sleeper", T0),
    await card(awake, "awake", T),
    await card(other, "other", T),
  ];

  /** Run the node over a growing log; `reply` is the model. */
  const run = async (
    start: Envelope[],
    reply: string | ((prompt: string) => string),
    opts: Partial<NodeOptions> = {},
    who: KeyPair = sleeper,
  ) => {
    const log = [...start];
    const asked: string[] = [];
    const posted: Envelope[] = [];
    await nodeOnce(
      { node: "n", operator: op, members: { m: who } },
      roster,
      {
        label: "mem",
        log: () => Promise.resolve([...log]),
        post: async (env: Envelope) => {
          // The node signs with the clock; the log's day is the test's.
          const e = await sign(who, env.type, env.body, T);
          const r = await replay(roster, [...log, e]);
          const ok = r.rejected.length === 0;
          if (ok) log.push(e), posted.push(e);
          return { ok, problems: ok ? [] : ["refused"] };
        },
      },
      {
        stances: false,
        log: () => {},
        now: new Date(T),
        chatFn: (_m: string, p: string) => {
          asked.push(p);
          return Promise.resolve({
            text: typeof reply === "string" ? reply : reply(p),
            eval_ms: 0,
            done_reason: "stop",
            num_predict: 1024,
          });
        },
        ...opts,
      },
    );
    return { asked, posted, log };
  };
  const budgetOf = async (log: Envelope[], pub = sleeper.pub) =>
    budgets((await replay(roster, log)).admitted).members[pub].budget;

  // --- sealed asks through the door --------------------------------------
  const s1 = seal(4, "a"), s2 = seal(5, "b"), s3 = seal(6, "c");
  const [a1, a2, a3] = [await sealed(s1), await sealed(s2), await sealed(s3)];
  {
    const mine = await sealed(seal(7, "d"), T, sleeper);
    const opened = await sealed(seal(8, "e"));
    const start = [
      ...cards,
      a1,
      a2,
      a3,
      mine,
      opened,
      await sign(
        op,
        "reveal",
        revealBody(await envelopeId(opened), seal(8, "e")),
        T,
      ),
      await ask("An open question?"),
    ];
    const first = await run(start, "WRONG");
    check(
      "DOOR-SEALED",
      first.asked.length === 2 &&
        first.asked[0].includes(s3.statement) &&
        first.asked[1].includes(s2.statement),
      first.asked,
    );
    const again = await run(first.log, "WRONG");
    const later = await run(first.log, "WRONG", { now: new Date(NEXT) });
    check(
      "DOOR-DAY",
      again.asked.length === 0 && later.asked.length === 1 &&
        later.asked[0].includes(s1.statement),
      [again.asked, later.asked],
    );
    // The whole way: at 0, one sealed ask called rightly, and back.
    const back = [
      ...first.log,
      await sign(op, "reveal", revealBody(await envelopeId(a3), s3), T),
    ];
    const right = seal(3, "f");
    const aRight = await sealed(right);
    const alarmed = [
      ...back,
      aRight,
      await answer(sleeper, aRight, "WRONG"),
      await sign(op, "reveal", revealBody(await envelopeId(aRight), right), T),
    ];
    const r = returns((await replay(roster, alarmed)).admitted);
    check(
      "DOOR-BACK",
      await budgetOf(first.log) === 0 && await budgetOf(back) === 10 &&
        r.length === 1 && r[0].member === sleeper.pub && r[0].via === "canary",
      r,
    );
    check("DOOR-ALARMS", r[0]?.alarm === 1 && r[0]?.right === 1, r);
  }

  // --- another member's answer -------------------------------------------
  const q = await ask(Q);
  const bad = await answer(awake, q, "It is 14134.");
  const good = await answer(other, q, "14034, by hand.");
  {
    const start = [...cards, q, bad];
    const got = await run(
      start,
      "439 * 31 = 13609, and 425 more.\nWRONG 14034",
    );
    const c = got.posted[0];
    check(
      "DOOR-CHALLENGE",
      got.asked.length === 1 && got.asked[0].includes("It is 14134.") &&
        got.posted.length === 1 && c?.type === "challenge" &&
        c.from === sleeper.pub && c.body.expect === 14034 &&
        c.body.claimed === 14134,
      got,
    );
    const settled = [
      ...got.log,
      await sign(op, "check", {
        ask: await envelopeId(q),
        check: { op: "arith", text: "439 * 31 + 425" },
        expect: 14034,
      }, T),
    ];
    const r = returns((await replay(roster, settled)).admitted);
    check(
      "DOOR-CHALLENGE-BACK",
      await budgetOf(settled) === 10 && r[0]?.via === "challenge",
      r,
    );
    // The number is the member's own work: without it nothing is filed.
    const quiet = [];
    for (
      const reply of [
        "RIGHT 14034",
        "WRONG",
        "WRONG 14035",
        "WRONG 14034.5",
        "I think it is WRONG 14034",
        "The answer is wrong.\n14034",
        "WRONG 14034\nNo: it is right.",
      ]
    ) quiet.push((await run(start, reply)).posted.length);
    check("DOOR-OWN-WORK", quiet.every((n) => n === 0), quiet);

    const shown = new Map<string, number>();
    const passes = [
      (await run(start, "RIGHT", { shown })).asked.length,
      (await run(start, "RIGHT", { shown })).asked.length,
      (await run(start, "RIGHT", { shown, now: new Date(NEXT) })).asked.length,
      (await run([...got.log, good], "RIGHT")).asked.length,
    ];
    check("DOOR-ANSWER-DAY", passes.join() === "1,0,1,0", passes);

    const settledFirst = await run(
      settled.filter((e) => e.type !== "challenge"),
      "WRONG 14034",
    );
    const own = await run(
      [...cards, await ask(Q, T, {}, sleeper)].concat(
        await answer(awake, await ask(Q, T, {}, sleeper), "14134"),
      ),
      "WRONG 14034",
    );
    const asker = await ask(Q, T, {}, awake);
    const byAsker = await run(
      [...cards, asker, await answer(awake, asker, "14134")],
      "WRONG 14034",
    );
    const second = await run(
      [
        ...cards,
        q,
        await answer(awake, q, "I cannot say."),
        bad,
      ],
      "WRONG 14034",
    );
    const vague = await ask("What is love?");
    const noProgram = await run(
      [...cards, vague, await answer(awake, vague, "It is 7.")],
      "WRONG 8",
    );
    const pays = [settledFirst, own, byAsker, second, noProgram].map((x) =>
      x.asked.length
    );
    check("DOOR-WORTH", pays.every((n) => n === 0), pays);

    // Which answer is shown does not follow from which one is wrong.
    const picks = new Set<string>();
    for (let i = 0; i < 12; i++) {
      const m = await key(`pick${i}`);
      const x = await run(
        [await card(m, `pick${i}`, T0), ...cards, q, bad, good],
        "RIGHT",
        {},
        m,
      );
      picks.add(x.asked[0]?.includes("It is 14134.") ? "bad" : "good");
    }
    check("DOOR-PICK", picks.size === 2, [...picks]);

    const old = await ask("What is 2 * 3 + 40? One sentence.");
    const newest = await run(
      [...cards, old, await answer(awake, old, "47"), q, bad],
      "RIGHT",
    );
    check("DOOR-NEWEST", newest.asked[0]?.includes(Q), newest.asked);

    const active = await run([...cards, q, bad], "14034", {}, other);
    const stance = await run([...cards, q, bad], "RIGHT", { stances: true });
    check(
      "DOOR-ONLY-DORMANT",
      active.asked.join() === Q && stance.posted.length === 0 &&
        stance.asked.length === 1,
      [active.asked, stance.asked],
    );
  }

  // --- the program a question states --------------------------------------
  {
    const said = (p: string) => {
      const c = checkIn(p);
      return c ? `${c.op}|${c.text}|${c.needle ?? ""}` : "none";
    };
    const got = [
      said(Q),
      said("How many times does the letter 'r' appear in 'red berry'? Reply."),
      said("What does this print?\n```python\nprint(2 + 2)\n```"),
      said("What is 10 - 3 * 2?"),
      said("What is 3 * 2 / 4?"),
      said("What is 1.5 * 2?"),
      said("What is (3 + 4) * 2?"),
      said("What is 1,000 + 5?"),
      said("Is 2 + 2 more than 3 * 1?"),
      said("Letter 'a' in 'banana', letter 'b' in 'bob'?"),
    ];
    check(
      "DOOR-PROGRAM",
      got.join(" ; ") === [
        "arith|439 * 31 + 425|",
        "count|red berry|r",
        "run|print(2 + 2)|",
        ...Array(7).fill("none"),
      ].join(" ; "),
      got,
    );
    const t = "0".repeat(64);
    check(
      "DOOR-MARKS",
      challengeFrom(t, Q, "14134", "**WRONG: 14034**") !== null &&
        challengeFrom(t, Q, "14034", "WRONG 14034") === null,
    );
  }
}

Deno.test("myc.fed/0 the door back from dormancy", async () => {
  await cases();
  if (failures.length) throw new Error(`FAIL ${failures.join(" ")}`);
});
