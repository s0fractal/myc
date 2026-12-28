// tests/fed_diversity_test.ts — Conformance cases for MYC-17 (behavioral
// diversity projection over settled open checks and revealed sealed asks).
// Prints `ok   ID` or `FAIL ID: detail` in the form tests/mutants.py reads.

import {
  canonical,
  type Envelope,
  envelopeId,
  type KeyPair,
  keyPairFromSeed,
  sha256Hex,
  sign,
} from "../src/x7000_fed_envelope.ts";
import { replay, type Roster } from "../src/x7010_fed_hub.ts";
import { revealBody, type Sealed, sealOf } from "../src/x7055_fed_seal.ts";
import { diversity } from "../src/x7085_fed_diversity.ts";
import { diversityJson, main } from "../src/x7030_fed_cli.ts";
import { budgets } from "../src/x7060_fed_budget.ts";
import { budgetByRule, witnesses } from "../src/x7070_fed_selection.ts";

const VECTORS = new URL("./vectors/fed0.json", import.meta.url);
const failures: string[] = [];

function check(id: string, ok: boolean, detail = ""): void {
  console.log((ok ? "ok   " : "FAIL ") + id + (ok ? "" : `: ${detail}`));
  if (!ok) failures.push(id);
}

async function seedKey(name: string): Promise<KeyPair> {
  return await keyPairFromSeed(await sha256Hex(`myc.fed/0 div key ${name}`));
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
  salt: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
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
  // --- DIV-PARITY ------------------------------------------------------
  const doc = JSON.parse(Deno.readTextFileSync(VECTORS));
  const vecAdm = (await replay(
    doc.roster,
    doc.log as Envelope[],
  )).admitted;
  const d1 = diversity(vecAdm, { asOf: "2026-12-12" });
  const d2 = diversity(vecAdm, { asOf: "2026-12-12" });
  const j1 = diversityJson(vecAdm, { asOf: "2026-12-12" });
  check(
    "DIV-PARITY",
    canonical(d1 as unknown as Parameters<typeof canonical>[0]) ===
        canonical(d2 as unknown as Parameters<typeof canonical>[0]) &&
      j1 === canonical(d1 as unknown as Parameters<typeof canonical>[0]),
    JSON.stringify({ d1, d2 }),
  );

  // --- DIV-CLONE-COLLAPSE & DIV-ORTHOGONAL & DIV-REVOKED-RECARD --------
  const op1 = await seedKey("div-op1");
  const op2 = await seedKey("div-op2");
  const op3 = await seedKey("div-op3");
  const mA = await seedKey("div-mA");
  const mB = await seedKey("div-mB"); // clone of mA wearing different op & model
  const mC = await seedKey("div-mC"); // orthogonal to mA & mB
  const mRev = await seedKey("div-mRev"); // revoked before as_of
  const stranger = await seedKey("div-stranger");
  const r = rosterOf(["op1", op1], ["op2", op2], ["op3", op3]);
  const t0 = "2026-12-01T00:00:00Z";
  const t1 = "2026-12-02T00:00:00Z";
  const t2 = "2026-12-03T00:00:00Z";

  const qOpen = await sign(op1, "ask", {
    prompt: "How many r in 'strawberry'?",
    to: [],
    seed: 1,
  }, t1);
  const qOpenId = await envelopeId(qOpen);

  const qSeal = await sign(op1, "ask", {
    prompt: `Right or wrong?\n\n${WRONG_SEAL.statement}`,
    to: [],
    seed: 2,
    sealed: await sealOf(WRONG_SEAL),
  }, t1);
  const qSealId = await envelopeId(qSeal);

  const log: Envelope[] = [
    await card(op1, mA, "alpha-old", "model-alpha-v1", t0),
    await card(op1, mA, "alpha-new", "model-alpha-v2", t1),
    await card(op2, mB, "beta-clone", "model-disguised", t0),
    await card(op3, mC, "gamma", "model-gamma", t0),
    await card(op1, mRev, "revoked", "model-rev", t0),
    qOpen,
    await ans(mA, qOpenId, "2", t1),
    await ans(mB, qOpenId, "2", t1),
    await ans(mC, qOpenId, "3", t1),
    await ans(mRev, qOpenId, "2", t1),
    await sign(op1, "check", {
      ask: qOpenId,
      check: { op: "count", text: "strawberry", needle: "r" },
      expect: 3,
    }, t1),
    qSeal,
    await ans(mA, qSealId, "RIGHT", t1),
    await ans(mB, qSealId, "RIGHT", t1),
    await ans(mC, qSealId, "WRONG", t1),
    await ans(mRev, qSealId, "RIGHT", t1),
    await sign(op1, "reveal", revealBody(qSealId, WRONG_SEAL), t1),
    await sign(op1, "revoke", { member: mRev.pub }, t2),
  ];

  const adm = (await replay(r, log)).admitted;
  const rep = diversity(adm, { asOf: "2026-12-03", minShared: 1 });
  const pairAB = rep.pairs.find((p) =>
    p.members.includes(mA.pub) && p.members.includes(mB.pub)
  );
  const pairAC = rep.pairs.find((p) =>
    p.members.includes(mA.pub) && p.members.includes(mC.pub)
  );
  const cloneCluster = rep.clusters.find((c) => c.size === 2);

  check(
    "DIV-CLONE-COLLAPSE",
    rep.raw_members === 3 &&
      rep.raw_operators === 3 &&
      rep.effective_families === 2 &&
      rep.settled_asks === 2 &&
      rep.monoculture_pairs.length === 1 &&
      pairAB?.rho_bps === 10000 &&
      pairAB?.correlated === true &&
      cloneCluster !== undefined &&
      cloneCluster.operators.length === 2,
    JSON.stringify({ rep }),
  );

  check(
    "DIV-ORTHOGONAL",
    pairAC?.shared === 2 &&
      pairAC?.agree === 0 &&
      pairAC?.rho_bps === 0 &&
      pairAC?.correlated === false,
    JSON.stringify({ pairAC }),
  );

  check(
    "DIV-REVOKED-RECARD",
    !rep.clusters.some((c) => c.members.includes(mRev.pub)) &&
      cloneCluster !== undefined &&
      cloneCluster.models.includes("model-alpha-v2") &&
      !cloneCluster.models.includes("model-alpha-v1"),
    JSON.stringify({ clusters: rep.clusters }),
  );

  // --- DIV-SETTLED-ONCE & DIV-AS-OF ------------------------------------
  // An answer given after the number is public is no outcome, though the asker
  // checks the ask again; and a report of a day reads nothing of the days after,
  // a member's later card least of all.
  const again = (await replay(r, [
    ...log.filter((e) => e.from !== mC.pub),
    await ans(mC, qOpenId, "2", t2),
    await sign(op1, "check", {
      ask: qOpenId,
      check: { op: "count", text: "strawberry", needle: "r" },
      expect: 3,
    }, t2),
    await card(op3, mC, "late", "model-late", t2),
  ])).admitted;
  const twice = diversity(again, { minShared: 1 });
  check(
    "DIV-SETTLED-ONCE",
    again.length === log.length + 1 && twice.raw_members === 2 &&
      twice.settled_asks === 2,
    JSON.stringify([again.length, log.length, twice]),
  );
  const early = diversity(adm, { asOf: "2026-12-01", minShared: 1 });
  const then = diversity(adm, { asOf: "2026-12-02", minShared: 1 });
  check(
    "DIV-AS-OF",
    early.as_of === "2026-12-01" && early.settled_asks === 0 &&
      early.raw_members === 0 && then.raw_members === 4 &&
      rep.raw_members === 3,
    JSON.stringify([early, then]),
  );

  // --- DIV-RIGHT-ALIKE & DIV-WRONG-APART --------------------------------
  // mA and mB are right together and mC and mD wrong together, on two asks;
  // mC and mD state different numbers, and mE states none.
  const mD = await seedKey("div-mD");
  const mE = await seedKey("div-mE");
  const log2: Envelope[] = [
    await card(op1, mA, "alpha", "model-alpha", t0),
    await card(op2, mB, "beta", "model-beta", t0),
    await card(op3, mC, "gamma", "model-gamma", t0),
    await card(op3, mD, "delta", "model-delta", t0),
    await card(op3, mE, "epsilon", "model-epsilon", t0),
  ];
  for (const [seed, word, n] of [[3, "strawberry", 3], [4, "raspberry", 3]]) {
    const q = await sign(op1, "ask", {
      prompt: `How many r in '${word}'?`,
      to: [],
      seed: Number(seed),
    }, t1);
    const qid = await envelopeId(q);
    log2.push(
      q,
      await ans(mA, qid, "3", t1),
      await ans(mB, qid, "3", t1),
      await ans(mC, qid, "2", t1),
      await ans(mD, qid, "1", t1),
      await ans(mE, qid, "I cannot say", t1),
      await sign(op1, "check", {
        ask: qid,
        check: { op: "count", text: String(word), needle: "r" },
        expect: Number(n),
      }, t1),
    );
  }
  const alike = diversity((await replay(r, log2)).admitted, { minShared: 1 });
  const pairOf = (x: KeyPair, y: KeyPair) =>
    alike.pairs.find((p) =>
      p.members.includes(x.pub) && p.members.includes(y.pub)
    );
  check(
    "DIV-RIGHT-ALIKE",
    alike.settled_asks === 2 && pairOf(mA, mB) === undefined &&
      alike.unmeasured_pairs === 1 && alike.monoculture_pairs.length === 0 &&
      alike.effective_families === 4,
    JSON.stringify({ alike }),
  );
  check(
    "DIV-WRONG-APART",
    alike.raw_members === 4 && pairOf(mC, mD)?.shared === 2 &&
      pairOf(mC, mD)?.agree === 0,
    JSON.stringify({ alike }),
  );

  // --- DIV-BOUNDS-CLOCK ------------------------------------------------
  const throws = (fn: () => unknown) => {
    try {
      fn();
      return false;
    } catch {
      return true;
    }
  };
  const badBounds = [
    throws(() => diversity(adm, { thresholdBps: 0 })),
    throws(() => diversity(adm, { thresholdBps: 10001 })),
    throws(() => diversity(adm, { thresholdBps: 8500.5 })),
    throws(() => diversity(adm, { minShared: 0 })),
    throws(() => diversity(adm, { minShared: 1.5 })),
  ].every(Boolean);

  const farChal = await sign(stranger, "challenge", {
    target: await envelopeId(
      await ans(mA, qOpenId, "2", t1),
    ),
    quote: "2",
    claimed: 2,
    check: { op: "count", text: "strawberry", needle: "r" },
    expect: 3,
  }, "2099-01-01T00:00:00Z");
  const repFar = diversity([...adm, {
    id: await envelopeId(farChal),
    env: farChal,
  }]);
  const repMin3 = diversity(adm, { asOf: "2026-12-03", minShared: 3 });

  check(
    "DIV-BOUNDS-CLOCK",
    badBounds &&
      repFar.as_of === "2026-12-03" &&
      repMin3.pairs.length === 0 &&
      repMin3.effective_families === 3,
    JSON.stringify({ badBounds, farAsOf: repFar.as_of, min3: repMin3.pairs }),
  );
}

/** What a person types: an option that names no whole number, or no day, is
 * refused before anything is counted, by every projection that takes one. */
async function typed(): Promise<void> {
  const real = {
    fetch: globalThis.fetch,
    log: console.log,
    error: console.error,
    exit: Deno.exit,
  };
  const run = async (...args: string[]) => {
    let out = "", err = "";
    globalThis.fetch = (() =>
      Promise.resolve(
        Response.json({ envelopes: [], cursor: null, complete: true }),
      )) as typeof fetch;
    console.log = (x: string) => void (out += x);
    console.error = (x: string) => void (err += x);
    Deno.exit = (() => {
      throw new Error("exit");
    }) as typeof Deno.exit;
    try {
      await main([...args, "--json", "--hub", "http://hub.example"]);
    } catch (e) {
      if ((e as Error).message !== "exit") err ||= `threw ${e}`;
    } finally {
      globalThis.fetch = real.fetch;
      console.log = real.log;
      console.error = real.error;
      Deno.exit = real.exit;
    }
    return err ? err.split(" ")[0] : (JSON.parse(out).as_of ?? "said");
  };
  const got: string[] = [];
  const want: string[] = [];
  const say = async (word: string, ...args: string[]) => {
    want.push(`${args.join(" ")} ${word}`);
    got.push(`${args.join(" ")} ${await run(...args)}`);
  };
  for (const n of ["10000.0000000000001", "0", "10001", "1e3", "0x10"]) {
    await say("INVALID_THRESHOLD", "diversity", `--threshold-bps=${n}`);
  }
  for (const n of ["0.99999999999999999", "0", "9007199254740993"]) {
    await say("INVALID_MIN_SHARED", "diversity", `--min-shared=${n}`);
  }
  for (const option of ["threshold-bps", "min-shared", "as-of"]) {
    await say("INVALID_OPTION", "diversity", `--${option}=`);
  }
  // An option left empty or mistyped is refused, not left out: the answer
  // would be about another hub or another day than was asked.
  for (
    const args of [
      ["--as-of", ""],
      ["--min-shared", "--both"],
      ["--asof=2028-02-29"],
      ["--hbu", "http://other.example"],
      ["-x"],
    ]
  ) {
    await say("INVALID_OPTION", "diversity", ...args);
  }
  await say("INVALID_WINDOW", "witnesses", "--window=0.99999999999999999");
  await say("", "diversity", "--threshold-bps=10000", "--min-shared=1");
  await say("", "diversity", "--threshold-bps=1");
  check("CLI-WHOLE", `${got}` === `${want}`, got.join("; "));

  got.length = want.length = 0;
  for (const cmd of ["budget", "silence", "witnesses", "diversity"]) {
    for (const day of ["2026-02-29", "2026-13-01", "2026-2-1", "tomorrow"]) {
      await say("INVALID_DAY", cmd, `--as-of=${day}`);
    }
  }
  await say("2028-02-29", "diversity", "--as-of=2028-02-29");
  const read: [string, (asOf: string) => { as_of: string }][] = [
    ["budgets", (asOf) => budgets([], asOf)],
    ["budgetByRule", (asOf) => budgetByRule([], "floor", asOf)],
    ["witnesses", (asOf) => witnesses([], { asOf })],
    ["diversity", (asOf) => diversity([], { asOf })],
  ];
  for (const [name, f] of read) {
    for (const [day, word] of [["2026-02-29", ""], ["2028-02-29", "read"]]) {
      let is = "read";
      try {
        f(day);
      } catch (e) {
        is = (e as Error).message.startsWith("INVALID_DAY") ? "" : `${e}`;
      }
      want.push(`${name} ${day} ${word}`);
      got.push(`${name} ${day} ${is}`);
    }
  }
  check("DAY-GIVEN", `${got}` === `${want}`, got.join("; "));
}

Deno.test("myc.fed/0 behavioral diversity projection", async () => {
  await cases();
  await typed();
  if (failures.length) throw new Error(`FAIL ${failures.join(" ")}`);
});
