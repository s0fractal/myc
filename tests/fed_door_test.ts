// tests/fed_door_test.ts — what a node owes a dormant member it runs (SPEC
// §5.2.3, MYC-16). Prints `ok   ID` or `FAIL ID: detail` as tests/mutants.py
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
import {
  answerRound,
  nodeOnce,
  type NodeOptions,
  view,
} from "../src/x7020_fed_node.ts";
import { budgets } from "../src/x7060_fed_budget.ts";
import { revealBody, type Sealed, sealOf } from "../src/x7055_fed_seal.ts";
import { returned, returns } from "../src/x7070_fed_selection.ts";
import {
  bookInMemory,
  challengeFrom,
  checkIn,
  doorAnswer,
  type DoorBook,
  type DoorDays,
  isDoorDays,
  putOn,
} from "../src/x7075_fed_door.ts";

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

  /** Run the node over a growing log; `reply` is the model, and `listing`
   * what the hub shows of its log at the nth reading. */
  const run = async (
    start: Envelope[],
    reply: string | ((prompt: string) => string),
    opts: Partial<NodeOptions> = {},
    who: KeyPair = sleeper,
    listing: (log: Envelope[], nth: number) => Envelope[] = (log) => log,
    pass: (...a: Parameters<typeof nodeOnce>) => Promise<unknown> = nodeOnce,
  ) => {
    let nth = 0;
    const log = [...start];
    const asked: string[] = [];
    const posted: Envelope[] = [];
    await pass(
      { node: "n", operator: op, members: { m: who } },
      roster,
      {
        label: "mem",
        log: () => Promise.resolve([...listing(log, nth++)]),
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
    // Three true statements called right, wrong, right: two returns, no canary.
    const log = [...first.log];
    for (const [i, call] of ["RIGHT", "WRONG", "RIGHT"].entries()) {
      const at = `2027-02-1${i + 6}T10:00:00Z`;
      const plain = seal(3, "789"[i]);
      const a = await sealed(plain, at);
      log.push(
        a,
        await answer(sleeper, a, call, at),
        await sign(op, "reveal", revealBody(await envelopeId(a), plain), at),
      );
    }
    const twice = returns((await replay(roster, log)).admitted);
    const by = twice.map((x) => x.via);
    check(
      "DOOR-CAUSE",
      `${by}` === "true statement,true statement" && returned(twice) === 1,
      by,
    );
  }

  // --- what counts as put ------------------------------------------------
  {
    // Of a day's answers only those to sealed asks are of the door's share.
    const open = await ask("An open question?");
    const v = await view(roster, [
      ...cards,
      a1,
      open,
      await answer(sleeper, a1, "RIGHT"),
      await answer(sleeper, open, "yes"),
    ]);
    const put = [...putOn(v, {}, sleeper.pub, T.slice(0, 10))];
    check("DOOR-PUT", put.join() === await envelopeId(a1), put);
  }
  {
    // An answer it has challenged is not shown to it again: the other one is.
    const q = await ask(Q);
    const says = await Promise.all([
      answer(awake, q, "It is 14134."),
      answer(other, q, "It is 14135."),
    ]);
    const log = [...cards, q, ...says];
    const shown: (string | undefined)[] = [];
    for (let i = 0; i < 3; i++) {
      const a = (await doorAnswer(await view(roster, log), sleeper.pub))
        ?.answer;
      shown.push(a?.id);
      if (!a) break;
      const text = String(a.env.body.text);
      log.push(
        await sign(sleeper, "challenge", {
          target: a.id,
          quote: text,
          claimed: Number(text.match(/\d+/)![0]),
          check: { op: "arith", text: "439 * 31 + 425" },
          expect: 14034,
        }, T),
      );
    }
    const ids = await Promise.all(says.map(envelopeId));
    check(
      "DOOR-NOT-AGAIN",
      shown.length === 3 && shown[2] === undefined &&
        shown.slice(0, 2).sort().join() === ids.sort().join(),
      shown,
    );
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
        "WRONG .14034",
        "WRONG 0.14034",
        "WRONG 14034 or 14035",
        "WRONG 1/14034",
        "WRONG 14034%",
        "WRONG x14034",
        "WRONG - 14034",
        "WRONG, not 14034",
        "WRONG minus 14034",
        "WRONG 14,034",
        "WRONG 14 034",
      ]
    ) quiet.push((await run(start, reply)).posted.length);
    check("DOOR-OWN-WORK", quiet.every((n) => n === 0), quiet);

    const door = bookInMemory();
    const passes = [
      (await run(start, "RIGHT", { door })).asked.length,
      (await run(start, "RIGHT", { door })).asked.length,
      (await run(start, "RIGHT", { door, now: new Date(NEXT) })).asked.length,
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
      // 65 characters: it runs, and no challenge may carry it.
      said(`What is ${"1+".repeat(32)}1?`),
      said(`What is ${"1+".repeat(31)}1?`),
    ];
    check(
      "DOOR-PROGRAM",
      got.join(" ; ") === [
        "arith|439 * 31 + 425|",
        "count|red berry|r",
        "run|print(2 + 2)|",
        ...Array(8).fill("none"),
        `arith|${"1+".repeat(31)}1|`,
      ].join(" ; "),
      got,
    );
    const t = "0".repeat(64);
    const marked = [
      "**WRONG: 14034**",
      "WRONG 14034.",
      "Wrong, `14034`",
      "> **WRONG** (14034)",
      "WRONG — 14034",
    ].filter((x) => challengeFrom(t, Q, "14134", x) === null);
    check(
      "DOOR-MARKS",
      marked.length === 0 &&
        challengeFrom(t, Q, "14034", "WRONG 14034") === null,
      marked,
    );
  }

  // --- the day's share, kept outside the log -----------------------------
  {
    // The hub took two answers and lists neither yet, but two more asks.
    const s4 = await sealed(seal(9, "9"));
    const door = bookInMemory();
    const hides = (log: Envelope[]) => log.filter((e) => e.type !== "answer");
    const early = await run([...cards, a1, a2], "RIGHT", { door });
    const late = [...early.log, a3, s4];
    const lagging = await run(late, "RIGHT", { door }, sleeper, hides);
    const listed = await run(late, "RIGHT", { door });
    const next = await run(
      [...early.log, a3],
      "RIGHT",
      { door, now: new Date(NEXT) },
      sleeper,
      hides,
    );
    // One of the two that stands in the log and in the book is one.
    const half = bookInMemory();
    const one = await run([...cards, a1], "RIGHT", { door: half });
    const then = await run([...one.log, a2, a3], "RIGHT", { door: half });
    check(
      "DOOR-LAG",
      [early, lagging, listed, next, one, then].map((x) => x.posted.length)
            .join() ===
          "2,0,0,1,1,1" &&
        !next.asked.some((p) =>
          p.includes(s1.statement) || p.includes(s2.statement)
        ),
      [early, lagging, listed, next, one, then].map((x) => x.asked),
    );

    // Nothing came of it: the share is given back.
    const again = bookInMemory();
    const failing = {
      door: again,
      chatFn: () => Promise.reject(new Error("no model")),
    };
    await run([...cards, a1, q, bad], "", failing);
    const refused = await run(
      [...cards, a1],
      "x".repeat(70_000),
      { door: again },
    );
    const both = await run([...cards, a1, q, bad], "RIGHT", { door: again });
    let days: DoorDays = {};
    await again((now) => days = now);
    check(
      "DOOR-GIVEN-BACK",
      refused.posted.length === 0 && both.asked.length === 2 &&
        Object.keys(days).join() === "2027-02-15" &&
        days["2027-02-15"][sleeper.pub].shown === 1,
      [refused.posted.length, both.asked, days],
    );
    await run([...cards, a2], "RIGHT", {
      door: again,
      now: new Date("2027-02-18T10:00:00Z"),
    });
    await again((now) => days = now);
    const bad_ = [
      null,
      [],
      { d: 1 },
      { d: { m: { asks: {} } } },
      { d: { m: { asks: { a: 1 }, shown: 0 } } },
      { d: { m: { asks: [], shown: 0 } } },
      { d: { m: { asks: {}, shown: 0.5 } } },
    ];
    check(
      "DOOR-BOOK",
      Object.keys(days).join() === "2027-02-18" && isDoorDays(days) &&
        !bad_.some(isDoorDays),
      [days, bad_.map(isDoorDays)],
    );
  }

  // --- the round waits for what a dormant member is still owed -----------
  {
    const open = await ask("What is 7 * 8 + 9? One sentence.");
    const log = [...cards, open, a1, a2];
    const openId = await envelopeId(open);
    const round = async (
      start: Envelope[],
      listing: (log: Envelope[], nth: number) => Envelope[],
      who = sleeper,
    ) => {
      let waits = 0;
      const seals = await Promise.all(
        [a1, a2].filter((x) => start.includes(x)).map(envelopeId),
      );
      const got = await run(
        start,
        "RIGHT",
        {},
        who,
        listing,
        (keys, roster, hub, opts) =>
          answerRound(keys, roster, hub, openId, seals, {
            ...opts,
            door: bookInMemory(),
            wait: () => Promise.resolve(waits++),
          }),
      );
      return `${got.posted.length} after ${waits}`;
    };
    const all = (l: Envelope[]) => l;
    const lags = (n: number) => (l: Envelope[], nth: number) =>
      nth < n ? cards : l;
    const spent = [
      ...cards,
      a3,
      await answer(sleeper, a3, "RIGHT"),
      a1,
      await answer(sleeper, a1, "RIGHT"),
      a2,
      open,
    ];
    const got = [
      await round(log, all),
      await round(log, lags(3)),
      await round(log, lags(99)),
      await round(spent, all),
      await round(
        log,
        (l) => l.filter((e) => e.type !== "answer"),
      ),
      await round(log, lags(2), awake),
      await round([...cards, open, a1], all),
      // The answer to judge is listed first where the round looks whether it
      // is done: one more pass, before the round's check settles its question.
      await round([...cards, q, bad], lags(2)),
    ];
    check(
      "DOOR-ROUND",
      got.join("; ") ===
        "2 after 0; 2 after 1; 0 after 4; 0 after 0; 2 after 0; 3 after 1; 1 after 0; 0 after 1",
      got,
    );
  }

  // --- what the round's last reading first shows -------------------------
  {
    // Five passes of three readings, kept going by a seal that is not listed.
    const at = async (first: number, door = bookInMemory()) => {
      const got = await run(
        [...cards, a1, q, bad],
        "WRONG 14034",
        { door },
        sleeper,
        (l, nth) => nth < first ? cards : l,
        async (keys, roster, hub, opts) =>
          await answerRound(keys, roster, hub, "f".repeat(64), [
            await envelopeId(a1),
          ], { ...opts, door, wait: () => Promise.resolve() }),
      );
      return got.posted.map((e) => e.type).join();
    };
    const spent = bookInMemory();
    await spent(() => ({
      [T.slice(0, 10)]: { [sleeper.pub]: { asks: {}, shown: 1 } },
    }));
    const got = [await at(14), await at(15), await at(14, spent)];
    check("DOOR-LAST", got.join("|") === "answer,challenge||answer", got);

    // A sealed ask first listed there is answered before the round opens it:
    // by a dormant member that seal alone, by any other the open ask too.
    const open = await ask("What is 7 * 8 + 9? One sentence.");
    const seal = async (who: KeyPair, first: number) => {
      const door = bookInMemory();
      const got = await run(
        [...cards, open, a1],
        "RIGHT",
        { door },
        who,
        (l, nth) => nth < first ? cards : l,
        async (keys, roster, hub, opts) =>
          await answerRound(keys, roster, hub, "f".repeat(64), [
            await envelopeId(a1),
          ], { ...opts, door, wait: () => Promise.resolve() }),
      );
      return got.posted.map((e) => e.type).join();
    };
    // Three readings a pass for a dormant member, two for another.
    const late = [
      await seal(sleeper, 14),
      await seal(sleeper, 15),
      await seal(awake, 9),
      await seal(awake, 10),
    ];
    check("DOOR-LAST-SEAL", late.join("|") === "answer||answer,answer|", late);
  }

  // --- a post that ends without a clear word -----------------------------
  {
    const door = bookInMemory();
    const pass = async (word: Record<string, unknown>) => {
      let sent = 0;
      await nodeOnce(
        { node: "n", operator: op, members: { m: sleeper } },
        roster,
        {
          label: "mem",
          log: () => Promise.resolve([...cards, a1, a2, a3]),
          post: () => {
            sent++;
            return Promise.resolve({ ok: false, problems: ["x"], ...word });
          },
        },
        {
          stances: false,
          log: () => {},
          now: new Date(T),
          door,
          chatFn: () =>
            Promise.resolve({
              text: "RIGHT",
              eval_ms: 0,
              done_reason: "stop",
              num_predict: 1024,
            }),
        },
      );
      return sent;
    };
    // Refused, the share is given back; unsure, it is spent.
    const got = [await pass({}), await pass({ unsure: true }), await pass({})];
    check("DOOR-UNSAID", got.join() === "2,2,0", got);
  }

  // --- a pass that runs over midnight ------------------------------------
  {
    const eve = "2027-02-14", day = "2027-02-15";
    const a0 = await sealed(seal(9, "f"));
    /** One pass from a second before midnight, its model two seconds slow. The
     * hub keeps what the node dated, and lists nothing of it yet. */
    const over = async (
      start: Envelope[],
      reply: string,
      door: DoorBook,
      from = `${eve}T23:59:59Z`,
    ) => {
      const now = new Date(from), sent: string[] = [];
      let asked = 0;
      await nodeOnce(
        { node: "n", operator: op, members: { m: sleeper } },
        roster,
        {
          label: "mem",
          log: () => Promise.resolve([...start]),
          post: async (env: Envelope) => {
            sent.push(`${env.type} ${env.at.slice(0, 10)}`);
            return { ok: true, id: await envelopeId(env), problems: [] };
          },
        },
        {
          stances: false,
          log: () => {},
          now,
          door,
          chatFn: () => {
            asked++;
            now.setTime(now.getTime() + 2000);
            return Promise.resolve({
              text: reply,
              eval_ms: 0,
              done_reason: "stop",
              num_predict: 1024,
            });
          },
        },
      );
      return `${asked}: ${sent.join(", ")}`;
    };
    const kept = async (door: DoorBook) => {
      let days: DoorDays = {};
      await door((now) => days = now);
      return [eve, day].map((d) => {
        const m = days[d]?.[sleeper.pub];
        return `${Object.keys(m?.asks ?? {}).length}/${m?.shown ?? 0}`;
      }).join();
    };
    const asks = [...cards, a0, a1, a2, a3], judged = [...cards, q, bad];
    const [one, two, three] = [bookInMemory(), bookInMemory(), bookInMemory()];
    const got = [
      await over(asks, "RIGHT", one),
      await over(asks, "RIGHT", one, `${day}T00:01:00Z`),
      await kept(one),
      await over(judged, "WRONG 14034", two),
      await over(judged, "WRONG 14034", two, `${day}T00:01:00Z`),
      await kept(two),
    ];
    // The new day's share was taken already: what ran over is not sent.
    await three(() => ({
      [day]: { [sleeper.pub]: { asks: { x: true, y: true }, shown: 1 } },
    }));
    got.push(
      await over(asks, "RIGHT", three),
      await over(judged, "WRONG 14034", three),
      await kept(three),
    );
    const want = [
      `2: answer ${day}, answer ${day}`,
      "0: ",
      "0/0,2/0",
      `1: challenge ${day}`,
      "0: ",
      "0/0,0/1",
      "1: ",
      "1: ",
      "0/0,2/1",
    ];
    check("DOOR-MIDNIGHT", got.join(" | ") === want.join(" | "), got);
  }

  // --- a fence around prose is no program --------------------------------
  {
    const sum = await ask("What is 2 + 3? One sentence.");
    const words = await ask("How many words?\n```text\nred green blue\n```");
    const none = [String(words.body.prompt), "What is 999999999 * 999999999?"]
      .every((x) => checkIn(x) === null);
    const got = none && await run([
      ...cards,
      sum,
      await answer(awake, sum, "It is 6."),
      words,
      await answer(awake, words, "3"),
    ], "WRONG 5");
    check(
      "DOOR-PROSE",
      got && got.posted.length === 1 && got.posted[0].body.expect === 5,
      got && got.asked,
    );
  }
}

Deno.test("myc.fed/0 the door back from dormancy", async () => {
  await cases();
  if (failures.length) throw new Error(`FAIL ${failures.join(" ")}`);
});
