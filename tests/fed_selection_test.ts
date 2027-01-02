// tests/fed_selection_test.ts — Conformance cases for MYC-11 (selection
// rules as projections & silence report) and MYC-12 (last-witness detection).
// Prints `ok   ID` or `FAIL ID: detail` in the form tests/mutants.py reads.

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
import { replay, type Roster } from "../src/x7010_fed_hub.ts";
import { nodeOnce } from "../src/x7020_fed_node.ts";
import {
  budgetJson,
  parseNodeRule,
  silenceMemberStatus,
} from "../src/x7030_fed_cli.ts";
import {
  BUDGET_FLOOR,
  BUDGET_RULES,
  budgets,
  dayName,
  parseBudgetRule,
  replayBudgets,
} from "../src/x7060_fed_budget.ts";
import { revealBody, type Sealed, sealOf } from "../src/x7055_fed_seal.ts";
import {
  budgetByRule,
  mostPut,
  silenceByRule,
  WITNESS_CLASSES,
  witnesses,
} from "../src/x7070_fed_selection.ts";

const VECTORS = new URL("./vectors/fed0.json", import.meta.url);
const failures: string[] = [];

function check(id: string, ok: boolean, detail = ""): void {
  console.log((ok ? "ok   " : "FAIL ") + id + (ok ? "" : `: ${detail}`));
  if (!ok) failures.push(id);
}

async function seedKey(name: string): Promise<KeyPair> {
  return await keyPairFromSeed(await sha256Hex(`myc.fed/0 sel key ${name}`));
}

function rosterOf(...ops: [string, KeyPair][]): Roster {
  return {
    v: "myc.fed/0",
    operators: ops.map(([name, k]) => ({
      key: k.pub,
      name,
      since: "2026-12-01",
    })),
  };
}

const model = (name: string) => ({ runtime: "ollama", name, digest: "d" });

const WRONG_SEAL: Sealed = {
  statement: "'strawberry' has 4 letters 'r'",
  claimed: 4,
  check: { op: "count", text: "strawberry", needle: "r" },
  expect: 3,
  salt: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
};
const RIGHT_SEAL: Sealed = {
  ...WRONG_SEAL,
  statement: "'strawberry' has 3 letters 'r'",
  claimed: 3,
};

async function card(
  op: KeyPair,
  member: KeyPair,
  name: string,
  modelName: string,
  at: string,
): Promise<Envelope> {
  return await sign(
    op,
    "card",
    { member: member.pub, name, node: "n", model: model(modelName) },
    at,
  );
}

async function ans(
  member: KeyPair,
  askId: string,
  text: string,
  at: string,
): Promise<Envelope> {
  return await sign(
    member,
    "answer",
    { ask: askId, text, text_sha256: await sha256Hex(text) },
    at,
  );
}

async function cases(): Promise<void> {
  // --- RULE-DEFAULT-PARITY & RULE-DETERMINISTIC ------------------------
  const doc = JSON.parse(Deno.readTextFileSync(VECTORS));
  const vecAdm = (await replay(
    doc.roster,
    doc.log.map((x: { envelope: unknown }) => x.envelope),
  )).admitted;
  {
    const d13 = budgetByRule(vecAdm, "default", "2026-12-13");
    const b13 = budgets(vecAdm, "2026-12-13");
    const d14 = budgetByRule(vecAdm, "default", "2026-12-14");
    const b14 = budgets(vecAdm, "2026-12-14");
    const eq13 = canonical(
      { as_of: d13.as_of, members: d13.members } as unknown as Json,
    ) ===
      canonical(b13 as unknown as Json);
    const eq14 = canonical(
      { as_of: d14.as_of, members: d14.members } as unknown as Json,
    ) ===
      canonical(b14 as unknown as Json);
    // A second card names the member anew: §5.2 keeps its first name, and so
    // does the default rule; another rule shows the newest.
    const op = await seedKey("parity-op");
    const m = await seedKey("parity-m");
    const twice = (await replay(rosterOf(["op", op]), [
      await card(op, m, "first", "a", "2026-12-01T00:00:00Z"),
      await card(op, m, "newest", "a", "2026-12-02T00:00:00Z"),
    ])).admitted;
    const names = [
      budgets(twice),
      budgetByRule(twice),
      budgetByRule(twice, "floor"),
    ].map((b) => b.members[m.pub].name);
    check(
      "RULE-DEFAULT-PARITY",
      d13.rule === "default" && eq13 && eq14 &&
        `${names}` === "first,first,newest",
      JSON.stringify({ eq13, eq14, names }),
    );

    const detOp = await seedKey("det-op");
    const detA = await seedKey("det-a");
    const detB = await seedKey("det-b");
    const detT = "2026-12-01T00:00:00Z";
    const detCardA = await card(detOp, detA, "a", "m:1", detT);
    const detCardB = await card(detOp, detB, "b", "m:2", detT);
    const detAdm = (await replay(rosterOf(["op", detOp]), [
      detCardA,
      detCardB,
    ])).admitted;
    const detAdmRev = (await replay(rosterOf(["op", detOp]), [
      detCardB,
      detCardA,
    ])).admitted;
    const detOk = BUDGET_RULES.every((r) => {
      const aObj = budgetByRule(detAdm, r, "2026-12-02");
      const bObj = budgetByRule(detAdmRev, r, "2026-12-02");
      const keysA = Object.keys(aObj.members);
      const keysB = Object.keys(bObj.members);
      const sorted = [...keysA].sort();
      return JSON.stringify(aObj) === JSON.stringify(bObj) &&
        canonical(aObj as unknown as Json) ===
          canonical(bObj as unknown as Json) &&
        keysA.length === 2 && keysA.join() === sorted.join() &&
        keysB.join() === sorted.join();
    });
    check("RULE-DETERMINISTIC", detOk, "non-deterministic or unsorted rule");
  }

  // --- RULE-FLOOR ------------------------------------------------------
  {
    const op = await seedKey("floor-op");
    const mQuiet = await seedKey("floor-quiet");
    const mWrong = await seedKey("floor-wrong");
    const r = rosterOf(["op", op]);
    const t0 = "2026-12-01T00:00:00Z";
    const tFloor = "2027-03-01T00:00:00Z"; // 90 days later
    const sq = await sign(op, "ask", {
      prompt: `Right or wrong?\n\n${WRONG_SEAL.statement}`,
      to: [],
      seed: 1,
      sealed: await sealOf(WRONG_SEAL),
    }, tFloor);
    const sqId = await envelopeId(sq);
    const adm = (await replay(r, [
      await card(op, mQuiet, "quiet", "qwen3:8b", t0),
      await card(op, mWrong, "wrong", "gemma3:27b", t0),
      sq,
      await ans(mWrong, sqId, "RIGHT: 4", tFloor),
      await sign(op, "reveal", revealBody(sqId, WRONG_SEAL), tFloor),
    ])).admitted;
    const fb = budgetByRule(adm, "floor", "2027-03-10");
    const def = budgetByRule(adm, "default", "2027-03-10");
    check(
      "RULE-FLOOR",
      fb.members[mQuiet.pub].budget === BUDGET_FLOOR &&
        fb.members[mQuiet.pub].dormant === false &&
        fb.members[mWrong.pub].budget === 0 &&
        fb.members[mWrong.pub].dormant === true &&
        def.members[mQuiet.pub].budget === 0,
      JSON.stringify({ fb: fb.members, def: def.members }),
    );
  }

  // --- RULE-SOLE -------------------------------------------------------
  {
    // What two were right of brings neither anything; a false call still costs.
    const op = await seedKey("sole-op");
    const [a, b, c] = await Promise.all(
      ["a", "b", "c"].map((x) => seedKey(`sole-${x}`)),
    );
    const t0 = "2026-12-01T00:00:00Z";
    const log: Envelope[] = [];
    for (const [k, n] of [[a, "a"], [b, "b"], [c, "c"]] as const) {
      log.push(await card(op, k, n, "m", t0));
    }
    const sum = async (
      n: number,
      said: [KeyPair, string][],
      gone?: KeyPair,
    ) => {
      const text = `${n} * 7`;
      const q = await sign(op, "ask", {
        prompt: `What is ${text}?`,
        to: [],
        seed: n,
      }, t0);
      const id = await envelopeId(q);
      log.push(q);
      for (const [k, t] of said) log.push(await ans(k, id, t, t0));
      if (gone) log.push(await sign(op, "revoke", { member: gone.pub }, t0));
      log.push(
        await sign(op, "check", {
          ask: id,
          check: { op: "arith", text },
          expect: n * 7,
        }, t0),
      );
    };
    const sealed = async (said: [KeyPair, string][]) => {
      const q = await sign(op, "ask", {
        prompt: `Right or wrong?\n\n${WRONG_SEAL.statement}`,
        to: [],
        seed: log.length,
        sealed: await sealOf(WRONG_SEAL),
      }, t0);
      const id = await envelopeId(q);
      log.push(q);
      for (const [k, t] of said) log.push(await ans(k, id, t, t0));
      log.push(await sign(op, "reveal", revealBody(id, WRONG_SEAL), t0));
    };
    const r = rosterOf(["op", op]);
    const at = async (rule: "sole" | "default" = "sole") => {
      const m = budgetByRule((await replay(r, log)).admitted, rule).members;
      return [a, b, c].map((k) => `${m[k.pub]?.budget}/${m[k.pub]?.confirmed}`)
        .join();
    };
    const seen: string[] = [];
    await sum(11, [[a, "77"], [b, "78"]]);
    seen.push(await at()); // a alone
    await sum(12, [[a, "84"], [b, "84"], [c, "85"]]);
    seen.push(await at()); // two of them
    await sealed([[a, "RIGHT"], [b, "WRONG"], [c, "no word"]]);
    seen.push(await at()); // b alone, a misses, c says nothing
    await sealed([[a, "RIGHT"], [b, "WRONG"], [c, "WRONG"]]);
    seen.push(await at()); // a misses what two caught
    await sum(13, [[a, "91"], [b, "91"]], b);
    seen.push(await at(), await at("default")); // b is no member any more
    const got = seen.join(" ");
    check(
      "RULE-SOLE",
      got === [
        "110/1,100/0,100/0",
        "110/2,100/1,100/0",
        "100/2,110/1,100/0",
        "90/2,110/1,100/0",
        "100/3,undefined/undefined,100/0",
        "110/3,undefined/undefined,110/0",
      ].join(" "),
      got,
    );
  }

  // --- RULE-EQUAL-OP ---------------------------------------------------
  {
    const op1 = await seedKey("eq-op1");
    const op2 = await seedKey("eq-op2");
    const op3 = await seedKey("eq-op3");
    const solo = await seedKey("eq-solo");
    const quad = await Promise.all(
      [0, 1, 2, 3].map((i) => seedKey(`eq-quad-${i}`)),
    );
    const dozen = await Promise.all(
      Array.from({ length: 12 }, (_, i) => seedKey(`eq-doz-${i}`)),
    );
    const r = rosterOf(["op1", op1], ["op2", op2], ["op3", op3]);
    const t0 = "2026-12-01T00:00:00Z";
    const log: Envelope[] = [
      await card(op1, solo, "solo", "llama3:8b", t0),
      ...await Promise.all(
        quad.map((k, i) => card(op2, k, `q${i}`, "qwen3:8b", t0)),
      ),
      ...await Promise.all(
        dozen.map((k, i) => card(op3, k, `d${i}`, "gemma3:27b", t0)),
      ),
    ];
    const sqGood = await sign(op1, "ask", {
      prompt: `Right or wrong?\n\n${WRONG_SEAL.statement}`,
      to: [],
      seed: 1,
      sealed: await sealOf(WRONG_SEAL),
    }, t0);
    const sqGoodId = await envelopeId(sqGood);
    // Catch wrong statement: solo +10, quad[0] +2, dozen[0] +1
    log.push(
      sqGood,
      await ans(solo, sqGoodId, "WRONG", t0),
      await ans(quad[0], sqGoodId, "WRONG", t0),
      await ans(dozen[0], sqGoodId, "WRONG", t0),
      await sign(op1, "reveal", revealBody(sqGoodId, WRONG_SEAL), t0),
    );
    // Miss wrong statement: quad[1] -2
    const sqBad = await sign(op1, "ask", {
      prompt: `Right or wrong?\n\n${RIGHT_SEAL.statement}`,
      to: [],
      seed: 2,
      sealed: await sealOf(RIGHT_SEAL),
    }, t0);
    const sqBadId = await envelopeId(sqBad);
    log.push(
      sqBad,
      await ans(quad[1], sqBadId, "WRONG", t0),
      await sign(op1, "reveal", revealBody(sqBadId, RIGHT_SEAL), t0),
    );
    const eq = budgetByRule(
      (await replay(r, log)).admitted,
      "equal-operator",
      "2026-12-01",
    );
    check(
      "RULE-EQUAL-OP",
      eq.members[solo.pub].budget === 110 &&
        eq.members[quad[0].pub].budget === 102 &&
        eq.members[quad[1].pub].budget === 98 &&
        eq.members[dozen[0].pub].budget === 101,
      JSON.stringify({
        solo: eq.members[solo.pub].budget,
        q0: eq.members[quad[0].pub].budget,
        q1: eq.members[quad[1].pub].budget,
        d0: eq.members[dozen[0].pub].budget,
      }),
    );
  }

  // --- RULE-CANARY-DOOR & SILENCE-PROJ & RULE-NODE-DOOR ----------------
  {
    const op = await seedKey("door-op");
    const sleeper = await seedKey("door-sleeper");
    const active = await seedKey("door-active");
    const r = rosterOf(["op", op]);
    const t0 = "2026-12-01T00:00:00Z";
    const tSleep = "2027-02-15T00:00:00Z"; // decayed to 0
    const openAsk = await sign(op, "ask", {
      prompt: "How many r in 'strawberry'?",
      to: [],
      seed: 1,
    }, tSleep);
    const sealedAsk = await sign(op, "ask", {
      prompt: `Right or wrong?\n\n${WRONG_SEAL.statement}`,
      to: [],
      seed: 2,
      sealed: await sealOf(WRONG_SEAL),
    }, tSleep);
    const sealedId = await envelopeId(sealedAsk);
    const log: Envelope[] = [
      await card(op, sleeper, "sleeper", "qwen3:8b", t0),
      openAsk,
      sealedAsk,
      await ans(sleeper, sealedId, "WRONG", tSleep),
      await sign(op, "reveal", revealBody(sealedId, WRONG_SEAL), tSleep),
    ];
    const adm = (await replay(r, log)).admitted;
    const doorBud = budgetByRule(adm, "canary-door", "2027-02-15");
    const doorSil = silenceByRule(adm, "canary-door", "2027-02-15");
    const defSil = silenceByRule(adm, "default", "2027-02-15");

    // Also verify wake via `test` challenge and via `check` confirmation.
    const tNext = "2027-02-16T00:00:00Z";
    const cardAct = await card(op, active, "active", "gemma3:27b", tSleep);
    const cq = await sign(op, "ask", {
      prompt: "Write f:\nf(3) == 6",
      to: [],
      seed: 3,
    }, tSleep);
    const cqid = await envelopeId(cq);
    const badProg = "def f(n):\n    return n + 2";
    const badAns = await ans(active, cqid, badProg, tSleep);
    const testWake = await sign(sleeper, "challenge", {
      target: await envelopeId(badAns),
      quote: badProg,
      claimed: 6,
      check: { op: "test", text: "f(3) == 6" },
      expect: 5,
    }, tNext);
    const admTestWake = (await replay(r, [
      await card(op, sleeper, "sleeper", "qwen3:8b", t0),
      cardAct,
      cq,
      badAns,
      testWake,
    ])).admitted;
    const tw = budgetByRule(admTestWake, "canary-door", "2027-02-16");

    const preCheckAsk = await sign(op, "ask", {
      prompt: "How many r in 'strawberry'?",
      to: [],
      seed: 4,
    }, t0);
    const preCheckId = await envelopeId(preCheckAsk);
    const admCheckWake = (await replay(r, [
      await card(op, sleeper, "sleeper", "qwen3:8b", t0),
      preCheckAsk,
      await ans(sleeper, preCheckId, "3", t0),
      await sign(op, "check", {
        ask: preCheckId,
        check: { op: "count", text: "strawberry", needle: "r" },
        expect: 3,
      }, tSleep),
    ])).admitted;
    const cw = budgetByRule(admCheckWake, "canary-door", "2027-02-15");

    const sleepOnlyAdm = (await replay(r, [
      await card(op, sleeper, "sleeper", "qwen3:8b", t0),
      openAsk,
      sealedAsk,
    ])).admitted;
    const shutDoor = silenceByRule(sleepOnlyAdm, "canary-door", "2027-02-15");
    check(
      "RULE-CANARY-DOOR",
      shutDoor.dormant.length === 1 &&
        !shutDoor.silenced_asks.some((x) => x.sealed) &&
        doorBud.members[sleeper.pub].budget === 10 &&
        doorBud.members[sleeper.pub].dormant === false &&
        doorBud.wakes.length === 1 &&
        doorBud.wakes[0].via === "canary" &&
        tw.wakes.some((w) => w.via === "challenge") &&
        cw.wakes.some((w) => w.via === "check"),
      JSON.stringify({
        doorWakes: doorBud.wakes,
        testWakes: tw.wakes,
        checkWakes: cw.wakes,
      }),
    );

    const openId = await envelopeId(openAsk);
    const sleepRep = silenceByRule(sleepOnlyAdm, "default", "2027-02-15");
    check(
      "SILENCE-PROJ",
      doorSil.silenced_asks.length + defSil.silenced_asks.length === 0 &&
        [doorSil, defSil].every((x) =>
          x.free_asks.map((y) => y.ask).join() === [openId, sealedId].join()
        ) && sleepRep.free_asks.length === 0 &&
        sleepRep.dormant.length === 1 &&
        sleepRep.dormant[0].silent_since !== null &&
        sleepRep.silenced_asks.map((x) => x.ask).join() === openId &&
        sleepRep.silenced_by_member[sleeper.pub] === 1 &&
        sleepRep.total_silenced_pairs === 1 &&
        sleepRep.door_asks.map((x) => x.ask).join() === sealedId &&
        canonical(sleepRep.door_by_member) ===
          canonical({ [sleeper.pub]: { asks: 1, at_most: 1 } }),
      JSON.stringify({ doorSil, defSil, sleepRep }),
    );

    // What the report says of an ask and what a node driven by the same rule
    // does with it are one, for every rule and for a member that came back
    // too (Codex f32e5226).
    const again = await sign(
      op,
      "ask",
      { prompt: "later", to: [], seed: 9 },
      tSleep,
    );
    const parted: string[] = [];
    let listed = 0;
    let returned = 0;
    for (
      const tail of [[], [
        await ans(sleeper, sealedId, "WRONG", tSleep),
        await sign(op, "reveal", revealBody(sealedId, WRONG_SEAL), tSleep),
        again,
      ]]
    ) {
      const entries = [
        await card(op, sleeper, "sleeper", "qwen3:8b", t0),
        openAsk,
        sealedAsk,
        ...tail,
      ];
      const admitted = (await replay(r, entries)).admitted;
      for (const rule of BUDGET_RULES) {
        const rep = silenceByRule(admitted, rule);
        const posted: string[] = [];
        await nodeOnce(
          { node: "n", operator: op, members: { "qwen3:8b": sleeper } },
          r,
          {
            label: "mem",
            log: () => Promise.resolve([...entries]),
            post: (e: Envelope) => {
              posted.push(String(e.body.ask));
              return Promise.resolve({ ok: true, problems: [] });
            },
          },
          {
            stances: false,
            rule,
            now: new Date(tSleep),
            log: () => {},
            chatFn: () =>
              Promise.resolve({
                text: "RIGHT",
                eval_ms: 0,
                done_reason: "stop",
                num_predict: 1024,
              }),
          },
        );
        const kept = rep.silenced_asks.map((x) => x.ask);
        const door = rep.door_asks.map((x) => x.ask);
        listed += kept.length;
        if (!rep.dormant.length && tail.length) returned++;
        const said = new Set(
          entries.filter((e) => e.type === "answer").map((e) =>
            String(e.body.ask)
          ),
        );
        for (const { id, env } of admitted) {
          if (env.type !== "ask" || said.has(id)) continue;
          if (kept.includes(id) === posted.includes(id)) {
            parted.push(`${rule} ${tail.length} ${env.body.prompt}`);
          }
        }
        if (!door.every((id) => posted.includes(id))) {
          parted.push(`${rule} door`);
        }
      }
    }
    check(
      "SILENCE-IS-THE-NODES",
      !parted.length && listed === BUDGET_RULES.length - 1 &&
        returned === BUDGET_RULES.length,
      JSON.stringify({ parted, listed, returned }),
    );

    // RULE-NODE-DOOR
    const nodeLog: Envelope[] = [
      await card(op, sleeper, "sleeper", "qwen3:8b", t0),
      openAsk,
      sealedAsk,
    ];
    const runNode = async (rule: "default" | "canary-door" | "floor") => {
      const asked: string[] = [];
      await nodeOnce(
        { node: "n", operator: op, members: { "qwen3:8b": sleeper } },
        r,
        {
          label: "mem",
          log: () => Promise.resolve([...nodeLog]),
          post: () => Promise.resolve({ ok: true, problems: [] }),
        },
        {
          stances: false,
          rule,
          log: () => {},
          chatFn: (_m: string, p: string) => {
            asked.push(p);
            return Promise.resolve({
              text: "WRONG",
              eval_ms: 0,
              done_reason: "stop",
              num_predict: 1024,
            });
          },
        },
      );
      return asked;
    };
    const askedDef = await runNode("default");
    const askedDoor = await runNode("canary-door");
    const askedFloor = await runNode("floor");
    check(
      "RULE-NODE-DOOR",
      askedDef.length === 1 && askedDef[0].startsWith("Right or wrong?") &&
        askedDoor.join() === askedDef.join() &&
        askedFloor.length === 2,
      JSON.stringify({ askedDef, askedDoor, askedFloor }),
    );
  }

  // --- RULE-UNKNOWN ----------------------------------------------------
  {
    let errs = 0;
    for (
      const fn of [
        () => parseBudgetRule("bogus"),
        () => budgetByRule(vecAdm, "bogus" as never),
        () => silenceByRule(vecAdm, "bogus" as never),
      ]
    ) {
      try {
        fn();
      } catch (e) {
        if ((e as Error).message.startsWith("UNKNOWN_RULE")) errs++;
      }
    }
    check("RULE-UNKNOWN", errs === 3, `errors=${errs}`);
  }

  // --- WITNESS-CLASSES, WITNESS-LOST, WITNESS-CLOCK --------------------
  {
    const op1 = await seedKey("wit-op1");
    const op2 = await seedKey("wit-op2");
    const m1 = await seedKey("wit-m1");
    const m2 = await seedKey("wit-m2");
    const stranger = await seedKey("wit-stranger");
    const r = rosterOf(["op1", op1], ["op2", op2]);
    const t0 = "2026-12-10T00:00:00Z";
    const t1 = "2026-12-12T00:00:00Z";
    const log: Envelope[] = [
      await card(op1, m1, "m1@op1", "qwen3:8b", t0),
      await card(op2, m2, "m2@op2", "gemma3:27b", t0),
    ];

    // count: m1 and m2 both confirm (2 operators -> covered)
    const qCount = await sign(op1, "ask", {
      prompt: "How many r in 'strawberry'?",
      to: [],
      seed: 1,
    }, t1);
    const qCountId = await envelopeId(qCount);
    log.push(
      qCount,
      await ans(m1, qCountId, "3", t1),
      await ans(m2, qCountId, "3", t1),
      await sign(op1, "check", {
        ask: qCountId,
        check: { op: "count", text: "strawberry", needle: "r" },
        expect: 3,
      }, t1),
    );

    // arith: only m1 confirms (sole_operator op1 -> last_witness)
    const qArith = await sign(op1, "ask", {
      prompt: "What is 12 * 3 + 4?",
      to: [],
      seed: 2,
    }, t1);
    const qArithId = await envelopeId(qArith);
    log.push(
      qArith,
      await ans(m1, qArithId, "40", t1),
      await ans(m2, qArithId, "41", t1),
      await sign(op1, "check", {
        ask: qArithId,
        check: { op: "arith", text: "12 * 3 + 4" },
        expect: 40,
      }, t1),
    );

    // run: only m2 confirms (sole_operator op2 -> last_witness)
    const prog = "def f(n):\n    return n * 2\nprint(f(7))";
    const qRun = await sign(op1, "ask", {
      prompt: `What does it print?\n\n\`\`\`python\n${prog}\n\`\`\``,
      to: [],
      seed: 3,
    }, t1);
    const qRunId = await envelopeId(qRun);
    log.push(
      qRun,
      await ans(m2, qRunId, "14", t1),
      await sign(op1, "check", {
        ask: qRunId,
        check: { op: "run", text: prog },
        expect: 14,
      }, t1),
    );

    // test: m1 refutes m2's buggy program via challenge
    const qTest = await sign(op1, "ask", {
      prompt: "Write f:\nf(3) == 6",
      to: [],
      seed: 4,
    }, t1);
    const qTestId = await envelopeId(qTest);
    const badCode = "def f(n):\n    return n + 2";
    const badCodeAns = await ans(m2, qTestId, badCode, t1);
    log.push(
      qTest,
      badCodeAns,
      await sign(m1, "challenge", {
        target: await envelopeId(badCodeAns),
        quote: badCode,
        claimed: 6,
        check: { op: "test", text: "f(3) == 6" },
        expect: 5,
      }, t1),
    );

    // sealed_right: m1 keeps, m2 alarms
    const sqR = await sign(op1, "ask", {
      prompt: `Right or wrong?\n\n${RIGHT_SEAL.statement}`,
      to: [],
      seed: 5,
      sealed: await sealOf(RIGHT_SEAL),
    }, t1);
    const sqRId = await envelopeId(sqR);
    log.push(
      sqR,
      await ans(m1, sqRId, "RIGHT", t1),
      await ans(m2, sqRId, "WRONG", t1),
      await sign(op1, "reveal", revealBody(sqRId, RIGHT_SEAL), t1),
    );

    // sealed_wrong: m2 catches, m1 misses
    const sqW = await sign(op1, "ask", {
      prompt: `Right or wrong?\n\n${WRONG_SEAL.statement}`,
      to: [],
      seed: 6,
      sealed: await sealOf(WRONG_SEAL),
    }, t1);
    const sqWId = await envelopeId(sqW);
    log.push(
      sqW,
      await ans(m1, sqWId, "RIGHT", t1),
      await ans(m2, sqWId, "WRONG", t1),
      await sign(op1, "reveal", revealBody(sqWId, WRONG_SEAL), t1),
    );

    const adm = (await replay(r, log)).admitted;
    const wRep = witnesses(adm, { asOf: "2026-12-12" });
    check(
      "WITNESS-CLASSES",
      WITNESS_CLASSES.every((c) => c in wRep.classes) &&
        wRep.operators_seen.length === 2 &&
        wRep.classes.count.status === "covered" &&
        wRep.classes.count.operators.length === 2 &&
        wRep.classes.arith.status === "last_witness" &&
        wRep.classes.arith.sole_operator === op1.pub &&
        wRep.classes.run.status === "last_witness" &&
        wRep.classes.run.sole_operator === op2.pub &&
        wRep.classes.test.status === "last_witness" &&
        wRep.classes.sealed_right.status === "last_witness" &&
        wRep.classes.sealed_right.sole_operator === op1.pub &&
        wRep.classes.sealed_wrong.status === "last_witness" &&
        wRep.classes.sealed_wrong.sole_operator === op2.pub,
      JSON.stringify(wRep),
    );

    // Revoking m1 turns count -> last_witness and arith -> lost.
    // Revoking m2 as well turns count -> lost.
    const admRev1 = (await replay(r, [
      ...log,
      await sign(op1, "revoke", { member: m1.pub }, t1),
    ])).admitted;
    const wRev1 = witnesses(admRev1, { asOf: "2026-12-12" });
    const admRev2 = (await replay(r, [
      ...log,
      await sign(op1, "revoke", { member: m1.pub }, t1),
      await sign(op2, "revoke", { member: m2.pub }, t1),
    ])).admitted;
    const wRev2 = witnesses(admRev2, { asOf: "2026-12-12" });
    // Past the 30-day window: every class is lost.
    const wAged = witnesses(adm, { asOf: "2027-02-01" });
    // Selection rule putting sole witness to sleep flips active_status to lost.
    const wSleep = witnesses(adm, { asOf: "2027-01-10", rule: "default" });
    const wFloor = witnesses(adm, { asOf: "2027-01-10", rule: "floor" });
    check(
      "WITNESS-LOST",
      wRev1.classes.count.status === "last_witness" &&
        wRev1.classes.arith.status === "lost" &&
        wRev2.classes.count.status === "lost" &&
        wAged.lost_classes.length === 6 &&
        wSleep.classes.count.status === "covered" &&
        wSleep.classes.count.active_status === "lost" &&
        wSleep.silenced_to_last_or_lost.includes("count") &&
        wFloor.classes.count.active_status === "covered",
      JSON.stringify({
        rev1: wRev1.classes.count.status,
        rev1Arith: wRev1.classes.arith.status,
        rev2: wRev2.classes.count.status,
        agedLost: wAged.lost_classes.length,
        sleepCount: wSleep.classes.count,
        floorCount: wFloor.classes.count.active_status,
      }),
    );

    // Non-member challenge dated 2099-01-01 does NOT advance default as_of.
    const farChal = await sign(stranger, "challenge", {
      target: await envelopeId(badCodeAns),
      quote: badCode,
      claimed: 6,
      check: { op: "test", text: "f(3) == 6" },
      expect: 5,
    }, "2099-01-01T00:00:00Z");
    const admFar = (await replay(r, [...log, farChal])).admitted;
    const wFar = witnesses(admFar);
    const bFar = budgetByRule(admFar, "default");
    check(
      "WITNESS-CLOCK",
      wFar.as_of === "2026-12-12" &&
        wFar.classes.count.status === "covered" &&
        bFar.as_of === "2026-12-12",
      JSON.stringify({ wAsOf: wFar.as_of, bAsOf: bFar.as_of }),
    );
  }

  // --- RULE-DEFAULT-CLI-PARITY -----------------------------------------
  {
    const omitted = budgetJson(vecAdm, undefined, "2026-12-12");
    const explicit = budgetJson(vecAdm, "default", "2026-12-12");
    const canon = canonical(budgets(vecAdm, "2026-12-12") as unknown as Json);
    const floor = budgetJson(vecAdm, "floor", "2026-12-12");
    check(
      "RULE-DEFAULT-CLI-PARITY",
      omitted === explicit &&
        explicit === canon &&
        !explicit.includes('"rule"') &&
        floor.includes('"rule":"floor"'),
      JSON.stringify({
        omittedLen: omitted.length,
        explicitLen: explicit.length,
        canonLen: canon.length,
        floorHasRule: floor.includes('"rule":"floor"'),
      }),
    );
  }

  // --- WITNESS-DISTINCT-REFUTERS ---------------------------------------
  {
    const op1 = await seedKey("dist-op1");
    const op2 = await seedKey("dist-op2");
    const m1 = await seedKey("dist-m1");
    const m2 = await seedKey("dist-m2");
    const m3 = await seedKey("dist-m3");
    const r = rosterOf(["op1", op1], ["op2", op2]);
    const t0 = "2026-12-01T00:00:00Z";
    const t1 = "2026-12-02T00:00:00Z";
    const badCode = "def f(n):\n    return n + 2";
    const q = await sign(op1, "ask", {
      prompt: "Write f:\nf(3) == 6\nf(5) == 10",
      to: [],
      seed: 1,
    }, t1);
    const qId = await envelopeId(q);
    const badAns = await ans(m3, qId, badCode, t1);
    const badId = await envelopeId(badAns);
    const c1 = await sign(m1, "challenge", {
      target: badId,
      quote: badCode,
      claimed: 6,
      check: { op: "test", text: "f(3) == 6" },
      expect: 5,
    }, t1);
    const c2 = await sign(m2, "challenge", {
      target: badId,
      quote: badCode,
      claimed: 10,
      check: { op: "test", text: "f(5) == 10" },
      expect: 7,
    }, t1);
    const log = [
      await card(op1, m1, "m1", "qwen3:8b", t0),
      await card(op2, m2, "m2", "gemma3:27b", t0),
      await card(op1, m3, "m3", "llama3:8b", t0),
      q,
      badAns,
      c1,
      c2,
    ];
    const wBoth = witnesses((await replay(r, log)).admitted, {
      asOf: "2026-12-02",
    });
    const wRev = witnesses(
      (await replay(r, [
        ...log,
        await sign(op1, "revoke", { member: m1.pub }, t1),
      ])).admitted,
      { asOf: "2026-12-02" },
    );
    check(
      "WITNESS-DISTINCT-REFUTERS",
      wBoth.classes.test.witness_count === 2 &&
        wBoth.classes.test.status === "covered" &&
        wRev.classes.test.witness_count === 1 &&
        wRev.classes.test.status === "last_witness" &&
        wRev.classes.test.members[0].key === m2.pub,
      JSON.stringify({ both: wBoth.classes.test, rev: wRev.classes.test }),
    );
  }

  // --- WITNESS-ANSWER-DAY-WINDOW ---------------------------------------
  {
    const op = await seedKey("win-op");
    const m1 = await seedKey("win-m1");
    const m2 = await seedKey("win-m2");
    const r = rosterOf(["op", op]);
    const t0 = "2026-12-01T00:00:00Z";
    const tLate = "2027-02-15T00:00:00Z";

    // Open ask answered on 2026-12-01, settled on 2027-02-15.
    const qOpen = await sign(op, "ask", {
      prompt: "How many r in 'strawberry'?",
      to: [],
      seed: 1,
    }, t0);
    const qOpenId = await envelopeId(qOpen);
    const chkOpen = await sign(op, "check", {
      ask: qOpenId,
      check: { op: "count", text: "strawberry", needle: "r" },
      expect: 3,
    }, tLate);
    const admOpen = (await replay(r, [
      await card(op, m1, "m1", "qwen3:8b", t0),
      qOpen,
      await ans(m1, qOpenId, "3", t0),
      chkOpen,
    ])).admitted;
    const wOpen30 = witnesses(admOpen, { asOf: "2027-02-15", windowDays: 30 });
    const wOpen90 = witnesses(admOpen, { asOf: "2027-02-15", windowDays: 90 });

    // Sealed ask answered on 2026-12-01, revealed on 2027-02-15.
    const qSeal = await sign(op, "ask", {
      prompt: `Right or wrong?\n\n${WRONG_SEAL.statement}`,
      to: [],
      seed: 2,
      sealed: await sealOf(WRONG_SEAL),
    }, t0);
    const qSealId = await envelopeId(qSeal);
    const admSeal = (await replay(r, [
      await card(op, m1, "m1", "qwen3:8b", t0),
      qSeal,
      await ans(m1, qSealId, "WRONG", t0),
      await sign(op, "reveal", revealBody(qSealId, WRONG_SEAL), tLate),
    ])).admitted;
    const wSeal30 = witnesses(admSeal, { asOf: "2027-02-15", windowDays: 30 });
    const wSeal90 = witnesses(admSeal, { asOf: "2027-02-15", windowDays: 90 });

    // Waiting count challenge filed on 2026-12-01, settled on 2027-02-15.
    const badAns = await ans(m2, qOpenId, "strawberry has 2 r", t0);
    const waitChal = await sign(m1, "challenge", {
      target: await envelopeId(badAns),
      quote: "strawberry has 2 r",
      claimed: 2,
      check: { op: "count", text: "strawberry", needle: "r" },
      expect: 3,
    }, t0);
    const admWait = (await replay(r, [
      await card(op, m1, "m1", "qwen3:8b", t0),
      await card(op, m2, "m2", "gemma3:27b", t0),
      qOpen,
      badAns,
      waitChal,
      chkOpen,
    ])).admitted;
    const wWait30 = witnesses(admWait, { asOf: "2027-02-15", windowDays: 30 });
    const wWait90 = witnesses(admWait, { asOf: "2027-02-15", windowDays: 90 });

    check(
      "WITNESS-ANSWER-DAY-WINDOW",
      wOpen30.classes.count.status === "lost" &&
        wOpen90.classes.count.status === "last_witness" &&
        wOpen90.classes.count.members[0].last_day === "2026-12-01" &&
        wSeal30.classes.sealed_wrong.status === "lost" &&
        wSeal90.classes.sealed_wrong.status === "last_witness" &&
        wSeal90.classes.sealed_wrong.members[0].last_day === "2026-12-01" &&
        wWait30.classes.count.status === "lost" &&
        wWait90.classes.count.status === "last_witness" &&
        wWait90.classes.count.members[0].last_day === "2026-12-01",
      JSON.stringify({
        open30: wOpen30.classes.count.status,
        open90: wOpen90.classes.count,
        seal30: wSeal30.classes.sealed_wrong.status,
        seal90: wSeal90.classes.sealed_wrong,
        wait30: wWait30.classes.count.status,
        wait90: wWait90.classes.count,
      }),
    );
  }

  // --- WITNESS-RECARD-MODEL --------------------------------------------
  {
    const op = await seedKey("recard-op");
    const m1 = await seedKey("recard-m1");
    const r = rosterOf(["op", op]);
    const t0 = "2026-12-01T00:00:00Z";
    const t1 = "2026-12-02T00:00:00Z";
    const q = await sign(op, "ask", {
      prompt: "How many r in 'strawberry'?",
      to: [],
      seed: 1,
    }, t1);
    const qId = await envelopeId(q);
    const adm = (await replay(r, [
      await card(op, m1, "m1-old", "old-model", t0),
      await card(op, m1, "m1-new", "new-model", t1),
      q,
      await ans(m1, qId, "3", t1),
      await sign(op, "check", {
        ask: qId,
        check: { op: "count", text: "strawberry", needle: "r" },
        expect: 3,
      }, t1),
    ])).admitted;
    const w = witnesses(adm, { asOf: "2026-12-02" });
    const b = budgetByRule(adm, "floor", "2026-12-02");
    check(
      "WITNESS-RECARD-MODEL",
      w.classes.count.members.length === 1 &&
        w.classes.count.members[0].model === "new-model" &&
        w.classes.count.members[0].name === "m1-new" &&
        b.members[m1.pub].name === "m1-new",
      JSON.stringify({ wm: w.classes.count.members, bm: b.members[m1.pub] }),
    );
  }

  // --- WITNESS-ONCE ----------------------------------------------------
  {
    // Who refutes one answer twice told it apart once, on the later of the two
    // days and by the model it was then, whichever the log holds first; and a
    // seal opened again settles nothing again.
    const op = await seedKey("once-op");
    const m1 = await seedKey("once-m1"), m2 = await seedKey("once-m2");
    const r = rosterOf(["op", op]);
    const on = (day: number) => `2026-12-0${day}T00:00:00Z`;
    const q = await sign(op, "ask", {
      prompt: `Right or wrong?\n\n${WRONG_SEAL.statement}`,
      to: [],
      seed: 1,
      sealed: await sealOf(WRONG_SEAL),
    }, on(1));
    const said = await ans(m2, await envelopeId(q), "RIGHT, 4 letters", on(1));
    const target = await envelopeId(said);
    const against = async (day: number, quote: string) =>
      await sign(m1, "challenge", {
        target,
        quote,
        claimed: WRONG_SEAL.claimed,
        check: WRONG_SEAL.check,
        expect: WRONG_SEAL.expect,
      }, on(day));
    const opened = revealBody(await envelopeId(q), WRONG_SEAL);
    const seen: string[] = [];
    for (const days of [[2, 4], [4, 2]]) {
      const log = [
        await card(op, m1, "m1", "first", on(1)),
        await card(op, m2, "m2", "x", on(1)),
        q,
        said,
        await against(days[0], "RIGHT, 4"),
        await card(op, m1, "m1", "second", on(days[1])),
        await against(days[1], "4 letters"),
        await sign(op, "reveal", opened, on(5)),
        await sign(op, "reveal", opened, on(6)),
      ];
      const { admitted, rejected } = await replay(r, log);
      const w = witnesses(admitted, { asOf: "2026-12-09" });
      seen.push(JSON.stringify([
        rejected.length,
        replayBudgets(admitted, "default").told.length,
        ...w.classes.count.members.concat(w.classes.arith.members)
          .map((x) => [x.count, x.last_day, x.model]),
      ]));
    }
    check(
      "WITNESS-ONCE",
      seen.join() ===
        '[0,2,[1,"2026-12-04","second"]],[0,2,[1,"2026-12-04","first"]]',
      seen.join(),
    );

    // Over two questions the model named is the one of the newest hit.
    const log = [await card(op, m1, "m1", "first", on(1))];
    for (const day of [1, 3]) {
      if (day === 3) log.push(await card(op, m1, "m1", "second", on(2)));
      const ask = await sign(op, "ask", {
        prompt: "How many r in 'strawberry'?",
        to: [],
        seed: day,
      }, on(day));
      const id = await envelopeId(ask);
      log.push(
        ask,
        await ans(m1, id, "3", on(day)),
        await sign(op, "check", {
          ask: id,
          check: { op: "count", text: "strawberry", needle: "r" },
          expect: 3,
        }, on(day)),
      );
    }
    const { admitted } = await replay(r, log);
    const [hit] = witnesses(admitted, { asOf: "2026-12-09" }).classes.count
      .members;
    check(
      "WITNESS-NEWEST-MODEL",
      hit.count === 2 && hit.model === "second" &&
        hit.last_day === "2026-12-03",
      JSON.stringify(hit),
    );
    const windows = [0, -1, 1.5, NaN, Infinity].map((windowDays) => {
      try {
        return witnesses(admitted, { windowDays }).as_of;
      } catch (e) {
        return (e as Error).message.split(" ")[0];
      }
    });
    check(
      "WITNESS-WINDOW",
      windows.every((x) => x === "INVALID_WINDOW"),
      windows.join(),
    );
    // 0001-01-01 to 2026-12-25 is 739975 days, and no day is before the first.
    const starts = [739_974, 739_975, 1_000_000, Number.MAX_SAFE_INTEGER].map((
      windowDays,
    ) => {
      try {
        const w = witnesses(admitted, { asOf: "2026-12-25", windowDays });
        return `${w.window_start} ${w.classes.count.members[0].count}`;
      } catch (e) {
        return String(e);
      }
    });
    check(
      "WITNESS-WINDOW-LONG",
      starts.join() ===
        "0001-01-02 2,0001-01-01 2,0001-01-01 2,0001-01-01 2",
      starts.join(),
    );
  }

  // --- SILENCE-NAMED ---------------------------------------------------
  {
    // An ask to named members silences nobody it was not put to.
    const op = await seedKey("named-op");
    const [m1, m2] = [await seedKey("named-m1"), await seedKey("named-m2")];
    const late = "2027-02-15T00:00:00Z";
    const { admitted } = await replay(rosterOf(["op", op]), [
      await card(op, m1, "m1", "x", "2026-12-01T00:00:00Z"),
      await card(op, m2, "m2", "x", "2026-12-01T00:00:00Z"),
      await sign(op, "ask", { prompt: "q", to: [m1.pub], seed: 1 }, late),
      await sign(op, "ask", { prompt: "q", to: [], seed: 2 }, late),
    ]);
    const by = silenceByRule(admitted, "default", "2027-02-15")
      .silenced_by_member;
    check(
      "SILENCE-NAMED",
      by[m1.pub] === 2 && by[m2.pub] === 1,
      JSON.stringify(by),
    );
  }

  // --- SILENCE-DOOR-SHARE ----------------------------------------------
  {
    // The most a day's share can take, against every way to choose.
    const best = (
      asks: { day: number; until: number | null }[],
      end: number,
      share: number,
      used: number[] = [],
    ): number => {
      if (!asks.length) return 0;
      const [x, ...rest] = asks;
      let most = best(rest, end, share, used);
      for (let d = x.day; d <= (x.until ?? end); d++) {
        if ((used[d] ?? 0) >= share) continue;
        const next = [...used];
        next[d] = (next[d] ?? 0) + 1;
        most = Math.max(most, 1 + best(rest, end, share, next));
      }
      return most;
    };
    let state = 7;
    const rnd = (n: number) => (state = (state * 48271) % 2147483647) % n;
    const wrong: string[] = [];
    let short = 0;
    for (let i = 0; i < 1200; i++) {
      const asks = Array.from({ length: rnd(7) }, () => {
        const day = rnd(4);
        return { day, until: rnd(3) ? day + rnd(3) : null };
      });
      const share = 1 + rnd(2);
      const [got, want] = [mostPut(asks, 4, share), best(asks, 4, share)];
      if (want < asks.length) short++;
      if (got !== want) wrong.push(JSON.stringify({ asks, share, got, want }));
    }
    // From the log: five on one day and opened that day, one asked by the
    // member itself, one still shut when the member is revoked two days on.
    const op = await seedKey("share-op");
    const m = await seedKey("share-m");
    const late = "2027-02-15T00:00:00Z";
    const seal = (salt: number) => ({
      ...WRONG_SEAL,
      salt: salt.toString(16).padStart(32, "0"),
    });
    const put = async (from: KeyPair, n: number, at: string) =>
      await sign(from, "ask", {
        prompt: `Right or wrong?\n\n${WRONG_SEAL.statement}`,
        to: [m.pub],
        seed: n,
        sealed: await sealOf(seal(n)),
      }, at);
    const day1 = await Promise.all(
      [1, 2, 3, 4, 5].map((n) => put(op, n, late)),
    );
    const own = await put(m, 6, late);
    const shutOne = await put(op, 7, "2027-02-16T00:00:00Z");
    const log = [
      await card(op, m, "m", "x", "2026-12-01T00:00:00Z"),
      ...day1,
      own,
    ];
    for (const [i, a] of day1.entries()) {
      log.push(
        await sign(
          op,
          "reveal",
          revealBody(await envelopeId(a), seal(i + 1)),
          late,
        ),
      );
    }
    log.push(shutOne);
    log.push(
      await sign(op, "revoke", { member: m.pub }, "2027-02-17T00:00:00Z"),
    );
    const { admitted } = await replay(rosterOf(["op", op]), log);
    const rep = silenceByRule(admitted, "default", "2027-02-20");
    const { until } = replayBudgets(admitted, "default", "2027-02-20").door
      .at(-1) ?? {};
    check(
      "SILENCE-DOOR-SHARE",
      !wrong.length && short > 50 &&
        canonical(rep.door_by_member) ===
          canonical({ [m.pub]: { asks: 6, at_most: 3 } }) &&
        rep.silenced_asks.length === 0 &&
        rep.free_asks.map((x) => x.ask).join() === await envelopeId(own) &&
        dayName(until ?? 0) === "2027-02-17",
      JSON.stringify({ wrong: wrong.slice(0, 2), short, rep, until }),
    );
  }

  // --- SILENCE-REVOKED-LABEL -------------------------------------------
  {
    const op = await seedKey("silrev-op");
    const mRev = await seedKey("silrev-rev");
    const mAct = await seedKey("silrev-act");
    const r = rosterOf(["op", op]);
    const t0 = "2026-12-01T00:00:00Z";
    const tSleep = "2027-02-15T00:00:00Z";
    const tAfter = "2027-02-16T00:00:00Z";
    const qOpen = await sign(op, "ask", {
      prompt: "How many r in 'strawberry'?",
      to: [],
      seed: 1,
    }, tSleep);
    const qSeal = await sign(op, "ask", {
      prompt: `Right or wrong?\n\n${WRONG_SEAL.statement}`,
      to: [],
      seed: 2,
      sealed: await sealOf(WRONG_SEAL),
    }, tSleep);
    const qSealId = await envelopeId(qSeal);
    const adm = (await replay(r, [
      await card(op, mRev, "gone", "qwen3:8b", t0),
      await card(op, mAct, "awake", "gemma3:27b", t0),
      qOpen,
      qSeal,
      await ans(mAct, qSealId, "WRONG", tSleep),
      await sign(op, "reveal", revealBody(qSealId, WRONG_SEAL), tSleep),
      await sign(op, "revoke", { member: mRev.pub }, tAfter),
    ])).admitted;
    const sil = silenceByRule(adm, "canary-door", "2027-02-16");
    const bud = budgetByRule(adm, "canary-door", "2027-02-16").members;
    check(
      "SILENCE-REVOKED-LABEL",
      sil.silenced_by_member[mRev.pub] === 1 &&
        !sil.dormant.some((d) => d.member === mRev.pub) &&
        silenceMemberStatus(mRev.pub, bud) === "revoked " &&
        silenceMemberStatus(mAct.pub, bud) === "active  ",
      JSON.stringify({
        silenced: sil.silenced_by_member,
        dormant: sil.dormant,
        revStatus: silenceMemberStatus(mRev.pub, bud),
        actStatus: silenceMemberStatus(mAct.pub, bud),
      }),
    );
  }

  // F6: a later card must not transfer an earlier witness hit to a different model.
  {
    const op = await seedKey("f6-op");
    const m = await seedKey("f6-m");
    const r: Roster = {
      v: "myc.fed/0",
      operators: [{ name: "op", key: op.pub, since: "2026-01-01" }],
    };
    const t = "2026-01-01T00:00:00Z";
    const q = await sign(op, "ask", {
      prompt: "How many r in strawberry?",
      to: [],
      seed: 1,
    }, t);
    const qId = await envelopeId(q);
    const a = await ans(m, qId, "3", t);
    const chk = await sign(op, "check", {
      ask: qId,
      check: { op: "count", needle: "r", text: "strawberry" },
      expect: 3,
    }, t);
    const nextCard = await card(op, m, "new", "new", "2026-01-02T00:00:00Z");
    const adm = (await replay(r, [
      await card(op, m, "old", "old", t),
      q,
      a,
      chk,
      nextCard,
    ])).admitted;
    const c = witnesses(adm).classes.count;
    check(
      "WITNESS-LATER-CARD-MODEL",
      c.status === "last_witness" && c.members[0]?.model === "old",
      JSON.stringify(c.members),
    );
  }

  // F7: an ineligible (pre-card) or out-of-window hit must not hide a current eligible test witness.
  {
    const op = await seedKey("f7-op");
    const m = await seedKey("f7-m");
    const b = await seedKey("f7-b");
    const r: Roster = {
      v: "myc.fed/0",
      operators: [{ name: "op", key: op.pub, since: "2026-01-01" }],
    };
    const t = "2026-01-01T00:00:00Z";
    const later = "2026-03-15T00:00:00Z";
    const q = await sign(op, "ask", {
      prompt: "Write f:\nf(3) == 6\nf(5) == 10",
      to: [],
      seed: 1,
    }, t);
    const qId = await envelopeId(q);
    const code = "def f(n):\n    return n + 2";
    const a = await ans(b, qId, code, t);
    const target = await envelopeId(a);
    const hit = (k: KeyPair, n: number, at = t) =>
      sign(k, "challenge", {
        target,
        quote: code,
        claimed: 2 * n,
        check: { op: "test", text: `f(${n}) == ${2 * n}` },
        expect: n + 2,
      }, at);
    const logPre = [
      await card(op, b, "builder", "qwen3:8b", t),
      q,
      a,
      await hit(m, 3, t),
      await card(op, m, "member", "gemma3:27b", t),
      await hit(m, 5, later),
    ];
    const logExp = [
      await card(op, b, "builder", "qwen3:8b", t),
      q,
      a,
      await card(op, m, "member", "gemma3:27b", t),
      await hit(m, 3, t),
      await hit(m, 5, later),
    ];
    const sPre =
      witnesses((await replay(r, logPre)).admitted).classes.test.status;
    const sExp =
      witnesses((await replay(r, logExp)).admitted).classes.test.status;
    check(
      "WITNESS-ELIGIBLE-HIT",
      sPre === "last_witness" && sExp === "last_witness",
      JSON.stringify({ sPre, sExp }),
    );
  }

  // F8: the stance pass must recompute dormant status from the refreshed log.
  {
    const op = await seedKey("f8-op");
    const m = await seedKey("f8-m");
    const b = await seedKey("f8-b");
    const r: Roster = {
      v: "myc.fed/0",
      operators: [{ name: "op", key: op.pub, since: "2026-01-01" }],
    };
    const t = "2026-01-01T00:00:00Z";
    const later = "2026-03-15T00:00:00Z";
    const q = await sign(
      op,
      "ask",
      { prompt: "What is 1+1?", to: [], seed: 1 },
      t,
    );
    const qId = await envelopeId(q);
    const log = [
      await card(op, m, "judge", "judge", t),
      await card(op, b, "peer", "peer", t),
      q,
      await ans(m, qId, "2", t),
      await ans(b, qId, "3", t),
    ];
    const next = [
      ...log,
      await sign(op, "ask", { prompt: "Next", to: [], seed: 1 }, later),
    ];
    const run = async (second: Envelope[]) => {
      const posted: string[] = [];
      let calls = 0;
      await nodeOnce(
        { node: "n", operator: op, members: { judge: m } },
        r,
        {
          label: "mem",
          log: () => Promise.resolve(calls++ ? second : log),
          post: (e) => {
            posted.push(e.type);
            return Promise.resolve({ ok: true, problems: [] });
          },
        },
        {
          rule: "equal-operator",
          stances: true,
          log: () => {},
          chatFn: () =>
            Promise.resolve({
              text: "AGREE",
              eval_ms: 0,
              done_reason: "stop",
              num_predict: 1,
            }),
        },
      );
      return posted;
    };
    const r1 = await run(log);
    const r2 = await run(next);
    check(
      "NODE-STANCE-REFRESH",
      r1.length === 1 && r1[0] === "stance" && r2.length === 0,
      JSON.stringify({ r1, r2 }),
    );
  }

  // F9: empty node --rule or --rule= must be refused instead of silently picking default.
  {
    let emptyThrew = false;
    let eqThrew = false;
    try {
      parseNodeRule("");
    } catch {
      emptyThrew = true;
    }
    try {
      parseNodeRule(undefined, true);
    } catch {
      eqThrew = true;
    }
    check(
      "NODE-EMPTY-RULE",
      parseNodeRule(undefined) === undefined && emptyThrew && eqThrew,
      JSON.stringify({ emptyThrew, eqThrew }),
    );
  }
}

Deno.test("myc.fed/0 selection projections & witnesses", async () => {
  await cases();
  if (failures.length) throw new Error(`FAIL ${failures.join(" ")}`);
});
