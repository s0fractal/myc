// tests/fed0_test.ts — myc.fed/0 conformance: one case per rule of
// protocols/fed/SPEC.md. Each case prints `ok   ID` or `FAIL ID: detail`
// (the form warrant's claims and mutant harness read); a mutant in
// tests/mutants.py is killed only by a FAIL of a case it names.
//
// The vectors in tests/vectors/fed0.json are fixed keys, envelopes, their
// canonical bytes, ids and the verdict of every one under the rule, so that
// another implementation can check itself without this code.
// MYC_WRITE_VECTORS=1 rewrites them (a change to them is a protocol change).

import {
  canonical,
  DOMAIN,
  type Envelope,
  envelopeId,
  fromHex,
  type KeyPair,
  keyPairFromSeed,
  MAX_ENVELOPE_BYTES,
  sha256Hex,
  sign,
  verifyEnvelope,
} from "../src/x7000_fed_envelope.ts";
import {
  CHALLENGE_QUOTA,
  handleFed,
  judge,
  MemoryBackend,
  replay,
  type Roster,
} from "../src/x7010_fed_hub.ts";
import { chat, nodeOnce, THINKING_PREDICT } from "../src/x7020_fed_node.ts";
import { quotesInteger, runCheck } from "../src/x7040_fed_replayer.ts";
import {
  answerVerdict,
  dailyQuestion,
  reproduceCheck,
  stanceScore,
  statedInteger,
} from "../src/x7050_fed_check.ts";
import { BUDGET, budgets } from "../src/x7060_fed_budget.ts";
import type { Json } from "../src/x7000_fed_envelope.ts";

const BUDGET_AS_OF = "2026-12-13";

const VECTORS = new URL("./vectors/fed0.json", import.meta.url);
const failures: string[] = [];

function check(id: string, ok: boolean, detail = ""): void {
  console.log((ok ? "ok   " : "FAIL ") + id + (ok ? "" : `: ${detail}`));
  if (!ok) failures.push(id);
}

const code = (p: string[] | undefined) => (p?.[0] ?? "").split(" ")[0];
const AT = "2026-12-11T00:00:00Z";
const model = { runtime: "ollama", name: "m:1", digest: "d" };

async function seedKey(name: string): Promise<KeyPair & { seed: string }> {
  const seed = await sha256Hex(`myc.fed/0 vector key ${name}`);
  return { ...(await keyPairFromSeed(seed)), seed };
}

function rosterOf(...ops: [string, KeyPair][]): Roster {
  return {
    v: "myc.fed/0",
    operators: ops.map(([name, k]) => ({
      key: k.pub,
      name,
      since: "2026-12-11",
    })),
  };
}

/** The vector scenario: a log in order, each entry with its verdict. */
async function scenario() {
  const op = await seedKey("op");
  const stranger = await seedKey("stranger");
  const m1 = await seedKey("m1");
  const m2 = await seedKey("m2");
  const roster = rosterOf(["op", op]);
  const card = await sign(
    op,
    "card",
    { member: m1.pub, name: "m1", node: "n", model },
    AT,
  );
  const ask = await sign(op, "ask", { prompt: "2+2?", to: [], seed: 7 }, AT);
  const askId = await envelopeId(ask);
  const ans = await sign(m1, "answer", {
    ask: askId,
    text: "4",
    text_sha256: await sha256Hex("4"),
  }, AT);
  const tampered = { ...ask, body: { ...ask.body, prompt: "2+3?" } };
  const floaty = JSON.parse(JSON.stringify(ask));
  floaty.body.seed = 1.5;
  const log: { note: string; envelope: unknown; verdict: string }[] = [];
  const add = (note: string, envelope: unknown, verdict: string) =>
    log.push({ note, envelope, verdict });
  add("operator binds m1", card, "ADMITTED");
  add(
    "a key outside the roster binds m2",
    await sign(
      stranger,
      "card",
      { member: m2.pub, name: "m2", node: "n", model },
      AT,
    ),
    "NOT_OPERATOR",
  );
  add(
    "operator binds its own key",
    await sign(op, "card", { member: op.pub, name: "o", node: "n", model }, AT),
    "OPERATOR_AS_MEMBER",
  );
  add("operator asks", ask, "ADMITTED");
  add("m1 answers", ans, "ADMITTED");
  add(
    "unbound m2 answers",
    await sign(m2, "answer", {
      ask: askId,
      text: "5",
      text_sha256: await sha256Hex("5"),
    }, AT),
    "NOT_MEMBER",
  );
  add(
    "m1 takes a stance on its answer",
    await sign(m1, "stance", {
      target: await envelopeId(ans),
      stance: "agree",
      reason: "2+2 is 4",
    }, AT),
    "ADMITTED",
  );
  add(
    "m1 answers an ask never admitted",
    await sign(m1, "answer", {
      ask: "f".repeat(64),
      text: "?",
      text_sha256: await sha256Hex("?"),
    }, AT),
    "UNKNOWN_REF",
  );
  add(
    "a stranger asks",
    await sign(stranger, "ask", { prompt: "hi", to: [], seed: 0 }, AT),
    "NOT_PARTY",
  );
  add("the same ask again", ask, "DUPLICATE");
  add("a body byte changed after signing", tampered, "BAD_SIGNATURE");
  add("a float in the body", floaty, "SHAPE");
  add(
    "operator revokes m1",
    await sign(op, "revoke", { member: m1.pub }, AT),
    "ADMITTED",
  );
  add(
    "revoked m1 answers",
    await sign(m1, "answer", {
      ask: askId,
      text: "four",
      text_sha256: await sha256Hex("four"),
    }, AT),
    "NOT_MEMBER",
  );
  add(
    "operator binds revoked m1 again",
    await sign(
      op,
      "card",
      { member: m1.pub, name: "m1b", node: "n", model },
      "2026-12-11T00:00:01Z",
    ),
    "REVOKED",
  );
  // Challenges: any key, admitted only when the replayer reproduces them.
  const q = await sign(op, "ask", {
    prompt: "How many r are in 'strawberry'? (and in 'berry'?)",
    to: [],
    seed: 1,
  }, AT);
  const qId = await envelopeId(q);
  const wrong = await sign(m2, "answer", {
    ask: qId,
    text: "There are 2 r in it.",
    text_sha256: await sha256Hex("There are 2 r in it."),
  }, AT);
  const wrongId = await envelopeId(wrong);
  const chal = (body: Record<string, unknown>, by = stranger) =>
    sign(by, "challenge", {
      target: wrongId,
      quote: "2 r",
      claimed: 2,
      check: { op: "count", text: "strawberry", needle: "r" },
      expect: 3,
      ...body,
    }, AT);
  add(
    "operator binds m2",
    await sign(op, "card", {
      member: m2.pub,
      name: "m2",
      node: "n",
      model,
    }, AT),
    "ADMITTED",
  );
  add("operator asks a checkable question", q, "ADMITTED");
  add("m2 answers it wrongly", wrong, "ADMITTED");
  add(
    "a stranger's challenge the replayer reproduces",
    await chal({}),
    "ADMITTED",
  );
  add(
    "a challenge whose check does not give its expect",
    await chal({ expect: 4 }),
    "NOT_REPRODUCED",
  );
  add(
    "a challenge quoting text the answer does not contain",
    await chal({ quote: "3 r" }),
    "QUOTE_ABSENT",
  );
  add(
    "a challenge whose quote does not state the claimed number",
    await chal({ claimed: 5 }),
    "CLAIM_NOT_QUOTED",
  );
  add(
    "a challenge whose check reads text not in the question",
    await chal({ check: { op: "count", text: "rrr", needle: "r" } }),
    "CHECK_NOT_IN_ASK",
  );
  add(
    "a challenge whose check agrees with the answer",
    await chal({
      check: { op: "count", text: "berry", needle: "r" },
      expect: 2,
    }),
    "NO_CONTRADICTION",
  );
  add(
    "a challenge of an ask, not an answer",
    await chal({ target: qId }),
    "NOT_ANSWER",
  );
  add(
    "a challenge of an envelope never admitted",
    await chal({ target: "e".repeat(64) }),
    "UNKNOWN_REF",
  );
  add(
    "a stranger takes a stance",
    await sign(stranger, "stance", {
      target: wrongId,
      stance: "disagree",
      reason: "it is 3",
    }, AT),
    "NOT_PARTY",
  );
  // Checks: the ask's own signer settles it; the program is rerun.
  const DAY2 = "2026-12-12T00:00:00Z";
  const right = await sign(m2, "answer", {
    ask: qId,
    text: "Counting again: 3",
    text_sha256: await sha256Hex("Counting again: 3"),
  }, AT);
  const chk = (body: Record<string, unknown>, by = op) =>
    sign(by, "check", {
      ask: qId,
      check: { op: "count", text: "strawberry", needle: "r" },
      expect: 3,
      ...body,
    }, DAY2);
  add("m2 answers it again, rightly", right, "ADMITTED");
  add("the asker settles its ask with a check", await chk({}), "ADMITTED");
  add(
    "a check whose program does not give its expect",
    await chk({ expect: 4 }),
    "NOT_REPRODUCED",
  );
  add(
    "a check whose text is not in the question",
    await chk({ check: { op: "count", text: "rrr", needle: "r" } }),
    "CHECK_NOT_IN_ASK",
  );
  add(
    "a check signed by a member that did not ask",
    await chk({}, m2),
    "NOT_ASKER",
  );
  add(
    "a check of an answer, not an ask",
    await chk({ ask: wrongId }),
    "NOT_ASK",
  );
  add(
    "a check of an ask never admitted",
    await chk({ ask: "e".repeat(64) }),
    "UNKNOWN_REF",
  );
  add(
    "a second check of the same ask, reproduced",
    await chk({
      check: { op: "count", text: "berry", needle: "r" },
      expect: 2,
    }),
    "ADMITTED",
  );
  // The arith op: + and * over integers taken from the question.
  const aq = await sign(op, "ask", {
    prompt: "What is 12 * 3 + 4? And 99999999 * 99999999 * 999?",
    to: [],
    seed: 2,
  }, DAY2);
  const aqId = await envelopeId(aq);
  const arith = (text: string, expect: number) =>
    sign(
      op,
      "check",
      { ask: aqId, check: { op: "arith", text }, expect },
      DAY2,
    );
  add("operator asks an arithmetic question", aq, "ADMITTED");
  add(
    "an arith check that reproduces (* before +)",
    await arith("12 * 3 + 4", 40),
    "ADMITTED",
  );
  add(
    "an arith check whose expect is the left-to-right value",
    await arith("12 * 3 + 4", 84),
    "NOT_REPRODUCED",
  );
  add(
    "an arith check past 2^53 does not run",
    await arith("99999999 * 99999999 * 999", 0),
    "NOT_REPRODUCED",
  );
  return {
    op,
    stranger,
    m1,
    m2,
    roster,
    log,
    ask,
    card,
    ans,
    q,
    wrong,
    right,
    chal,
    chk,
    aq,
  };
}

/** Verdict of each entry when the whole log replays in order. */
async function verdicts(roster: Roster, envelopes: unknown[]) {
  const ids = new Map<string, Envelope>();
  const members = new Map();
  const out: string[] = [];
  for (const e of envelopes) {
    const j = await judge(e, roster, {
      has: (i) => Promise.resolve(ids.has(i)),
      get: (i) => Promise.resolve(ids.get(i) ?? null),
      member: (p) => Promise.resolve(members.get(p) ?? null),
    });
    if (j.ok) {
      ids.set(j.id!, e as Envelope);
      if (j.member) members.set(j.member.pub, j.member.state);
    }
    out.push(j.ok ? "ADMITTED" : code(j.problems));
  }
  return out;
}

async function vectorDocument() {
  const s = await scenario();
  const canon: { value: unknown; canonical: string }[] = [];
  for (
    const value of [
      { b: 1, a: [true, null, "x"] },
      { "￿": 1, "\u{1F600}": 2, "é": 3, "Z": 4, "a": 5 },
      { n: -0, s: 'line\nbreak   "q"' },
    ]
  ) canon.push({ value, canonical: canonical(value) });
  const log = [];
  const got = await verdicts(s.roster, s.log.map((x) => x.envelope));
  for (let i = 0; i < s.log.length; i++) {
    const e = s.log[i].envelope as Envelope;
    let text = "", id = "";
    try {
      text = canonical(e);
      id = await sha256Hex(text);
    } catch { /* the float entry has no canonical form */ }
    log.push({
      note: s.log[i].note,
      envelope: e,
      canonical: text,
      id,
      verdict: got[i],
    });
  }
  const adm = await replay(s.roster, s.log.map((x) => x.envelope));
  const bud = budgets(adm.admitted, BUDGET_AS_OF);
  const budgetVec = {
    as_of: BUDGET_AS_OF,
    canonical: canonical(bud as unknown as Json),
    sha256: await sha256Hex(canonical(bud as unknown as Json)),
  };
  return {
    v: "myc.fed/0",
    what:
      "Conformance vectors: canonical bytes, envelope ids and the verdict " +
      "of each envelope when the log replays in order under roster. Keys are " +
      'Ed25519 from seed = SHA-256("myc.fed/0 vector key <name>").',
    domain: DOMAIN,
    keys: Object.fromEntries(
      (["op", "stranger", "m1", "m2"] as const).map((
        n,
      ) => [n, { seed: s[n].seed, pub: s[n].pub }]),
    ),
    roster: s.roster,
    canonical: canon,
    log,
    budget: budgetVec,
  };
}

async function cases(): Promise<void> {
  const s = await scenario();

  // --- envelope --------------------------------------------------------
  check(
    "CANON-ORDER",
    canonical({ "￿": 1, "\u{1F600}": 2, "a": 3 }) ===
      '{"a":3,"\u{1F600}":2,"￿":1}',
    "keys sort by UTF-16 code units",
  );
  let refused = false;
  try {
    canonical({ x: 0.5 });
  } catch {
    refused = true;
  }
  check("CANON-FLOAT", refused, "a float was given canonical bytes");
  check("CANON-NEGZERO", canonical(-0) === "0", canonical(-0));
  {
    // A signature over the canonical bytes without the domain prefix is not
    // a myc.fed/0 signature.
    const priv = await crypto.subtle.importKey(
      "pkcs8",
      fromHex(s.op.priv) as BufferSource,
      { name: "Ed25519" },
      false,
      ["sign"],
    );
    const { sig: _sig, ...unsigned } = s.ask;
    const raw = new Uint8Array(
      await crypto.subtle.sign(
        "Ed25519",
        priv,
        new TextEncoder().encode(canonical(unsigned)) as BufferSource,
      ),
    );
    const hex = Array.from(raw, (b) => b.toString(16).padStart(2, "0")).join(
      "",
    );
    const v = await verifyEnvelope({ ...s.ask, sig: hex });
    check("SIG-DOMAIN", code(v.problems) === "BAD_SIGNATURE", code(v.problems));
  }
  {
    const t = { ...s.ask, body: { ...s.ask.body, prompt: "2+3?" } };
    const v = await verifyEnvelope(t);
    check("SIG-TAMPER", code(v.problems) === "BAD_SIGNATURE", code(v.problems));
  }
  check(
    "ID-HASH",
    (await envelopeId(s.ask)) === (await sha256Hex(canonical(s.ask))),
  );
  {
    const v = await verifyEnvelope({ ...s.ask, extra: 1 });
    check("SHAPE-KEYS", code(v.problems) === "SHAPE", code(v.problems));
  }
  {
    const big = await sign(s.op, "answer", {
      ask: "0".repeat(64),
      text: "x".repeat(MAX_ENVELOPE_BYTES),
      text_sha256: "0".repeat(64),
    }, AT);
    const v = await verifyEnvelope(big);
    check("SIZE-LIMIT", code(v.problems) === "TOO_LARGE", code(v.problems));
  }
  {
    // One spelling per instant: milliseconds, and anything after the Z, refused.
    const bad = [];
    for (const at of ["2026-12-11T00:00:00.000Z", "2026-12-11T00:00:00Zx"]) {
      const v = await verifyEnvelope({ ...s.ask, at });
      if (code(v.problems) !== "SHAPE") bad.push(`${at}: ${code(v.problems)}`);
    }
    check("AT-FORMAT", bad.length === 0, bad.join("; "));
  }

  // --- admission -------------------------------------------------------
  const v = await verdicts(s.roster, s.log.map((x) => x.envelope));
  const at = (note: string) => v[s.log.findIndex((x) => x.note === note)];
  check(
    "CARD-OPERATOR",
    at("a key outside the roster binds m2") === "NOT_OPERATOR",
    at("a key outside the roster binds m2"),
  );
  check(
    "CARD-OPERATOR-MEMBER",
    at("operator binds its own key") === "OPERATOR_AS_MEMBER",
    at("operator binds its own key"),
  );
  {
    const op2 = s.stranger;
    const two = rosterOf(["op", s.op], ["op2", op2]);
    const rebind = await sign(
      op2,
      "card",
      { member: s.m1.pub, name: "x", node: "n", model },
      AT,
    );
    const r = await verdicts(two, [s.card, rebind]);
    check("CARD-REBIND", r[1] === "REBOUND", r[1]);
    const rv = await sign(op2, "revoke", { member: s.m1.pub }, AT);
    const r2 = await verdicts(two, [s.card, rv]);
    check("REVOKE-OPERATOR", r2[1] === "NOT_BINDING_OPERATOR", r2[1]);
  }
  check(
    "REVOKED-STAYS",
    at("operator binds revoked m1 again") === "REVOKED",
    at("operator binds revoked m1 again"),
  );
  check(
    "REVOKED-SILENT",
    at("revoked m1 answers") === "NOT_MEMBER",
    at("revoked m1 answers"),
  );
  check(
    "ASK-ROLE",
    at("a stranger asks") === "NOT_PARTY" && at("operator asks") === "ADMITTED",
    `${at("a stranger asks")} ${at("operator asks")}`,
  );
  check(
    "ANSWER-ROLE",
    at("unbound m2 answers") === "NOT_MEMBER" &&
      at("m1 answers") === "ADMITTED",
    `${at("unbound m2 answers")} ${at("m1 answers")}`,
  );
  check(
    "ANSWER-REF",
    at("m1 answers an ask never admitted") === "UNKNOWN_REF",
    at("m1 answers an ask never admitted"),
  );
  {
    const st = await sign(s.m1, "stance", {
      target: "e".repeat(64),
      stance: "agree",
      reason: "",
    }, AT);
    const r = await verdicts(s.roster, [s.card, st]);
    check("STANCE-REF", r[1] === "UNKNOWN_REF", r[1]);
    const out = await sign(s.stranger, "stance", {
      target: await envelopeId(s.ask),
      stance: "disagree",
      reason: "",
    }, AT);
    const r2 = await verdicts(s.roster, [s.ask, out]);
    check("STANCE-ROLE", r2[1] === "NOT_PARTY", r2[1]);
  }
  {
    const r = await replay(s.roster, [s.card, s.ask, s.ans, s.ans]);
    check(
      "REPLAY-DUP",
      r.duplicates === 1 && r.rejected.length === 0 && r.admitted.length === 3,
      JSON.stringify({ d: r.duplicates, rej: r.rejected.length }),
    );
    const o = await replay(s.roster, [s.ask, s.ans, s.card]);
    check(
      "REPLAY-ORDER",
      o.rejected.length === 1 && o.rejected[0].index === 1,
      JSON.stringify(o.rejected),
    );
  }

  // --- challenges ------------------------------------------------------
  {
    const vs = await verdicts(s.roster, s.log.map((x) => x.envelope));
    const at = (note: string) =>
      vs[s.log.findIndex((x) => x.note.startsWith(note))];
    const is = (note: string, v: string): [boolean, string] => [
      at(note) === v,
      `${at(note)}`,
    ];
    check(
      "CHAL-OPEN",
      ...is("a stranger's challenge the replayer", "ADMITTED"),
    );
    check(
      "CHAL-REPRO",
      ...is("a challenge whose check does not give", "NOT_REPRODUCED"),
    );
    check("CHAL-QUOTE", ...is("a challenge quoting text", "QUOTE_ABSENT"));
    check(
      "CHAL-CLAIM",
      ...is("a challenge whose quote does not", "CLAIM_NOT_QUOTED"),
    );
    check(
      "CHAL-ASK",
      ...is("a challenge whose check reads", "CHECK_NOT_IN_ASK"),
    );
    check(
      "CHAL-CONTRA",
      ...is("a challenge whose check agrees", "NO_CONTRADICTION"),
    );
    check("CHAL-TARGET", ...is("a challenge of an ask", "NOT_ANSWER"));
    check("CHAL-REF", ...is("a challenge of an envelope never", "UNKNOWN_REF"));
    check("CHAL-PARTY", ...is("a stranger takes a stance", "NOT_PARTY"));

    // A challenge by a key outside the roster changes no membership.
    const r = await replay(s.roster, s.log.map((x) => x.envelope));
    check(
      "CHAL-NO-MEMBERSHIP",
      !r.members.has(s.stranger.pub) && r.members.size === 2,
      [...r.members.keys()].map((k) => k.slice(0, 8)).join(","),
    );
    // The claimed number must stand as a whole integer in the quote.
    const tok: [string, number, boolean][] = [
      ["there are 4 r", 4, true],
      ["4", 4, true],
      ["(4)", 4, true],
      ["it is 4.", 4, true],
      ["14 r", 4, false],
      ["41", 4, false],
      ["4.5", 4, false],
      ["r4", 4, false],
      ["-4", 4, false],
      ["4th", 4, false],
      ["-4 degrees", -4, true],
    ];
    const badTok = tok.filter(([q, n, w]) => quotesInteger(q, n) !== w);
    check(
      "CHAL-TOKEN",
      badTok.length === 0,
      badTok.map(([q, n]) => `${JSON.stringify(q)}/${n}`).join("; "),
    );
    // count: non-overlapping occurrences, left to right.
    const counts: [string, string, number][] = [
      ["strawberry raspberry", "r", 6],
      ["rrr", "rr", 1],
      ["aaaa", "aa", 2],
      ["abc", "x", 0],
      ["😀😀", "😀", 2],
    ];
    const badCount = counts.filter(([t, n, w]) =>
      runCheck({ op: "count", text: t, needle: n }) !== w
    );
    check(
      "CHAL-COUNT",
      badCount.length === 0,
      badCount.map(([t, n]) => `${t}/${n}`).join("; "),
    );
    // An op the replayer does not know is refused as SHAPE, never run.
    const signed = JSON.parse(JSON.stringify(await s.chal({})));
    signed.body.check.op = "eval";
    const unknownOp = await verifyEnvelope(signed);
    // Also when its keys are those of a known op.
    const bare = JSON.parse(JSON.stringify(await s.chal({})));
    bare.body.check = { op: "eval", text: "strawberry" };
    const bareOp = await verifyEnvelope(bare);
    check(
      "CHAL-OPS",
      code(unknownOp.problems) === "SHAPE" &&
        code(bareOp.problems) === "SHAPE" &&
        bareOp.problems.some((p) => p.includes("check.op must be one of")),
      `${code(unknownOp.problems)} ${bareOp.problems.join("; ")}`,
    );
    // The repository's Warrant profile names this replayer by its digest.
    const src = Deno.readFileSync(
      new URL("../src/x7040_fed_replayer.ts", import.meta.url),
    );
    const digest = [
      ...new Uint8Array(await crypto.subtle.digest("SHA-256", src)),
    ].map((b) => b.toString(16).padStart(2, "0")).join("");
    const profile = JSON.parse(
      Deno.readTextFileSync(new URL("../.warrant/v3.json", import.meta.url)),
    );
    const replayers: string[] = profile.profile.roles.replayer ?? [];
    check(
      "REPLAYER-DIGEST",
      replayers.includes(`checker sha256:${digest}`),
      `profile replayer ${JSON.stringify(replayers)}, file ${digest}`,
    );
  }

  // --- http ------------------------------------------------------------
  {
    const be = new MemoryBackend();
    const post = (e: unknown) =>
      handleFed(
        new Request("https://hub.test/fed/v0/envelopes", {
          method: "POST",
          body: JSON.stringify(e),
        }),
        be,
        s.roster,
      );
    const a = (await post(s.ask))!.status;
    const b = (await post(s.ask))!.status;
    const c = (await post(
      await sign(s.stranger, "ask", { prompt: "x", to: [], seed: 0 }, AT),
    ))!.status;
    check("HTTP-CODES", a === 201 && b === 409 && c === 403, `${a} ${b} ${c}`);
  }
  {
    // A hub limits challenges per key and per day, counting admitted ones.
    const be = new MemoryBackend();
    const post = async (e: unknown) =>
      (await handleFed(
        new Request("https://hub.test/fed/v0/envelopes", {
          method: "POST",
          body: JSON.stringify(e),
        }),
        be,
        s.roster,
      ))!.status;
    for (const e of s.log.slice(0, 18).map((x) => x.envelope)) await post(e);
    const statuses: number[] = [];
    // A refused challenge does not count.
    statuses.push(await post(await s.chal({ expect: 4 })));
    for (let i = 0; i < CHALLENGE_QUOTA.perKeyPerDay + 1; i++) {
      // Distinct bytes: each quote names the same claim with a new suffix.
      statuses.push(await post(await s.chal({ quote: "2 r", n: i })));
    }
    const other = await seedKey(`quota other`);
    statuses.push(await post(await s.chal({ n: 0 }, other)));
    const want = [
      403,
      ...Array(CHALLENGE_QUOTA.perKeyPerDay).fill(201),
      429,
      201,
    ];
    check(
      "HTTP-QUOTA",
      JSON.stringify(statuses) === JSON.stringify(want),
      statuses.join(","),
    );
  }

  // --- checks and budgets ----------------------------------------------
  {
    const vs = await verdicts(s.roster, s.log.map((x) => x.envelope));
    const at = (note: string) =>
      vs[s.log.findIndex((x) => x.note.startsWith(note))];
    const is = (note: string, v: string): [boolean, string] => [
      at(note) === v,
      `${at(note)}`,
    ];
    check("CHECK-OPEN", ...is("the asker settles its ask", "ADMITTED"));
    check(
      "CHECK-REPRO",
      ...is("a check whose program does not give", "NOT_REPRODUCED"),
    );
    check("CHECK-ASK", ...is("a check whose text is not", "CHECK_NOT_IN_ASK"));
    check("CHECK-ASKER", ...is("a check signed by a member", "NOT_ASKER"));
    check("CHECK-TARGET", ...is("a check of an answer, not", "NOT_ASK"));
    check("CHECK-REF", ...is("a check of an ask never", "UNKNOWN_REF"));
    check(
      "CHECK-TOKEN",
      statedInteger("r4 has 14.5 or 7th, then 3 left") === 3 &&
        statedInteger("none") === null &&
        statedInteger("it is 12.") === 12 &&
        statedInteger("version 2.5") === null &&
        // The first integer that is not the question's own: the result, not
        // the operands repeated before or after it.
        statedInteger(
            "439 * 31 + 425 = 13609 + 425 = 14034",
            "What is 439 * 31 + 425?",
          ) === 13609 &&
        statedInteger(
            "14034 / The result of multiplying 439 by 31 and adding 425.",
            "What is 439 * 31 + 425?",
          ) === 14034 &&
        statedInteger("13609425 which equals 14034.") === 13609425,
      `${statedInteger("r4 has 14.5 or 7th, then 3 left")}`,
    );
    check(
      "CHECK-VERDICT",
      answerVerdict("There are 2 r in it.", 3) === "refuted" &&
        answerVerdict("Counting again: 3", 3) === "confirmed" &&
        answerVerdict("I cannot say", 3) === "silent",
      answerVerdict("There are 2 r in it.", 3),
    );
    check(
      "CHECK-STANCE",
      stanceScore("agree", "refuted") === "contradicted" &&
        stanceScore("disagree", "refuted") === "supported" &&
        stanceScore("agree", "confirmed") === "supported" &&
        stanceScore("disagree", "confirmed") === "contradicted" &&
        stanceScore("unsure", "confirmed") === "unscored" &&
        stanceScore("agree", "silent") === "unscored",
      "stance scores",
    );
    {
      // A check's body is shaped: exactly ask, check, expect.
      const bad = JSON.parse(JSON.stringify(await s.chk({})));
      bad.body.note = "x";
      const v = await verifyEnvelope(bad);
      check(
        "CHECK-SHAPE",
        !v.ok && code(v.problems) === "SHAPE",
        v.problems.join("; "),
      );
    }
    {
      // A day's round question is derived from the day alone, settles by its
      // own check, and asks about a letter that occurs.
      const days = ["2026-12-15", "2026-12-16", "2027-01-01"];
      const ok = await Promise.all(days.map(async (d) => {
        const q = await dailyQuestion(d);
        const again = await dailyQuestion(d);
        const n = runCheck(q.check);
        return JSON.stringify(q) === JSON.stringify(again) && n >= 1 &&
          reproduceCheck({ check: q.check, expect: n }, q.prompt).problem ===
            null;
      }));
      check("ROUND-DAY", ok.every(Boolean), JSON.stringify(ok));
    }
    {
      // arith: + and *, * first, integers only; past 2^53 it does not run.
      const vs2 = await verdicts(s.roster, s.log.map((x) => x.envelope));
      const at2 = (note: string) =>
        vs2[s.log.findIndex((x) => x.note.startsWith(note))];
      let threw = false;
      try {
        runCheck({ op: "arith", text: "99999999 * 99999999 * 999" });
      } catch {
        threw = true;
      }
      check(
        "ARITH-RUN",
        runCheck({ op: "arith", text: "2 + 3 * 4" }) === 14 &&
          runCheck({ op: "arith", text: " 7*6 " }) === 42 && threw &&
          at2("an arith check that reproduces") === "ADMITTED" &&
          at2("an arith check whose expect") === "NOT_REPRODUCED" &&
          at2("an arith check past") === "NOT_REPRODUCED",
        `${threw} ${at2("an arith check that reproduces")}`,
      );
      const shaped = async (c: unknown) => {
        const e = JSON.parse(JSON.stringify(await s.chk({})));
        e.body.check = c;
        return code((await verifyEnvelope(e)).problems);
      };
      const bad = [
        await shaped({ op: "arith", text: "2 - 3" }),
        await shaped({ op: "arith", text: "2 * (3 + 4)" }),
        await shaped({ op: "arith", text: "2 + 3", needle: "x" }),
        await shaped({ op: "count", text: "strawberry" }),
      ];
      check(
        "ARITH-SHAPE",
        bad.every((c) => c === "SHAPE"),
        bad.join(","),
      );
      // A challenge may use arith too.
      const wrongMath = await sign(s.m2, "answer", {
        ask: await envelopeId(s.aq),
        text: "12 * 3 + 4 = 44",
        text_sha256: await sha256Hex("12 * 3 + 4 = 44"),
      }, AT);
      const ch = await sign(s.stranger, "challenge", {
        target: await envelopeId(wrongMath),
        quote: "= 44",
        claimed: 44,
        check: { op: "arith", text: "12 * 3 + 4" },
        expect: 40,
      }, AT);
      const vr = await verdicts(s.roster, [
        ...s.log.map((x) => x.envelope),
        wrongMath,
        ch,
      ]);
      check(
        "ARITH-CHALLENGE",
        vr[vr.length - 1] === "ADMITTED",
        vr[vr.length - 1],
      );
      // Rounds before ROUND_MIX_FROM keep the question they were asked.
      const old = await dailyQuestion("2026-12-05");
      const fifteen = await dailyQuestion("2026-12-15");
      const mixed = await dailyQuestion("2026-12-20");
      check(
        "ROUND-MIX",
        old.check.op === "count" &&
          fifteen.prompt.includes("'tennessee parallel'") &&
          mixed.check.op === "arith" &&
          mixed.check.text === "439 * 31 + 425",
        `${old.check.op} ${mixed.check.text}`,
      );
    }
    // Budgets replay from the log alone.
    const adm = (await replay(s.roster, s.log.map((x) => x.envelope)))
      .admitted;
    const m2 = s.m2.pub;
    const b1 = budgets(adm, "2026-12-11").members[m2];
    const b2 = budgets(adm, "2026-12-12").members[m2];
    const b3 = budgets(adm, BUDGET_AS_OF).members[m2];
    // Day 11: START. Day 12: decayed to 90, then the first check confirms
    // m2's second answer (+10) and refutes its first (+0).
    check(
      "BUDGET-GROW",
      b1?.budget === BUDGET.START && b2?.budget === 100 &&
        b2?.confirmed === 1,
      JSON.stringify([b1, b2]),
    );
    check("BUDGET-DECAY", b3?.budget === 90, JSON.stringify(b3));
    {
      // An answer after the second check (expect 2) is read against the
      // first (expect 3): "it is 2" is refuted, not confirmed.
      const after = await sign(s.m2, "answer", {
        ask: await envelopeId(s.q),
        text: "it is 2",
        text_sha256: await sha256Hex("it is 2"),
      }, "2026-12-12T00:00:01Z");
      const more = (await replay(s.roster, [
        ...s.log.map((x) => x.envelope),
        after,
      ])).admitted;
      const bf = budgets(more, "2026-12-12").members[m2];
      check("BUDGET-FIRST-CHECK", bf?.confirmed === 1, JSON.stringify(bf));
    }
    const late = budgets(adm, "2027-03-01").members[m2];
    check(
      "BUDGET-DORMANT",
      late?.budget === 0 && late.dormant === true,
      JSON.stringify(late),
    );
    check(
      "BUDGET-REVOKED",
      budgets(adm).members[s.m1.pub] === undefined,
      "revoked m1 has a budget",
    );
    // A member's own admitted challenge grows its budget.
    const own = await s.chal({ n: "own" }, s.m2);
    const withOwn = (await replay(s.roster, [
      ...s.log.map((x) => x.envelope),
      own,
    ])).admitted;
    const bo = budgets(withOwn, BUDGET_AS_OF).members[m2];
    check(
      "BUDGET-CHALLENGE",
      bo?.challenges === 1 && bo.budget === 90 + BUDGET.CHALLENGE - 1,
      JSON.stringify(bo),
    );
    // A node does not ask a dormant member.
    {
      const be = new MemoryBackend();
      const asked: string[] = [];
      const old = s.log.map((x) => x.envelope);
      const q2 = await sign(s.op, "ask", {
        prompt: "late question",
        to: [],
        seed: 0,
      }, "2027-03-01T00:00:00Z");
      const hubOf = {
        log: () => Promise.resolve([...old, q2] as Envelope[]),
        post: () => Promise.resolve({ ok: true, problems: [] }),
      };
      await nodeOnce(
        { node: "n", operator: s.op, members: { "m:1": s.m2 } } as never,
        s.roster,
        hubOf as never,
        {
          stances: false,
          log: () => {},
          chatFn: (m: string) => {
            asked.push(m);
            return Promise.resolve({
              text: "x",
              eval_ms: 0,
              done_reason: "stop",
              num_predict: 1024,
            });
          },
        } as never,
      );
      check("BUDGET-NODE", asked.length === 0, asked.join(","));
      void be;
    }
  }

  // --- a model that thinks past its limit ------------------------------
  {
    // Stands for ollama: no text until the limit reaches `needs` tokens.
    const real = globalThis.fetch;
    const limits: number[] = [];
    const run = async (needs: number, first?: number) => {
      limits.length = 0;
      globalThis.fetch = ((_u: unknown, init?: RequestInit) => {
        const n = JSON.parse(String(init?.body)).options.num_predict;
        limits.push(n);
        return Promise.resolve(Response.json(
          n < needs
            ? { message: { content: "" }, done_reason: "length" }
            : { message: { content: " 1 " }, done_reason: "stop" },
        ));
      }) as typeof fetch;
      try {
        return await chat("m:1", "q", 0, first);
      } finally {
        globalThis.fetch = real;
      }
    };
    const slow = await run(4000);
    check(
      "CHAT-THINKING",
      slow.text === "1" && limits.join() === `1024,${THINKING_PREDICT}` &&
        slow.num_predict === THINKING_PREDICT,
      JSON.stringify({ slow, limits }),
    );
    const quick = await run(1);
    check(
      "CHAT-ONCE",
      quick.num_predict === 1024 && limits.join() === "1024",
      JSON.stringify({ quick, limits }),
    );
    const mute = await run(1e9);
    check(
      "CHAT-MUTE",
      mute.text === "" && mute.done_reason === "length" && limits.length === 2,
      JSON.stringify({ mute, limits }),
    );
  }

  // --- vectors ---------------------------------------------------------
  const doc = await vectorDocument();
  const text = JSON.stringify(doc, null, 1) + "\n";
  if (Deno.env.get("MYC_WRITE_VECTORS") === "1") {
    Deno.writeTextFileSync(VECTORS, text);
  }
  const committed = JSON.parse(Deno.readTextFileSync(VECTORS));
  check(
    "VEC-BYTES",
    JSON.stringify(committed.canonical) === JSON.stringify(doc.canonical) &&
      committed.log.every((
        x: { canonical: string; id: string },
        i: number,
      ) => x.canonical === doc.log[i].canonical && x.id === doc.log[i].id),
    "canonical bytes or ids differ from tests/vectors/fed0.json",
  );
  {
    const adm = (await replay(
      committed.roster,
      committed.log.map((x: { envelope: unknown }) => x.envelope),
    )).admitted;
    const got = canonical(
      budgets(adm, committed.budget.as_of) as unknown as Json,
    );
    check(
      "BUDGET-VEC",
      got === committed.budget.canonical &&
        (await sha256Hex(got)) === committed.budget.sha256,
      got,
    );
  }
  const replayed = await verdicts(
    committed.roster,
    committed.log.map((x: { envelope: unknown }) => x.envelope),
  );
  check(
    "VEC-JUDGE",
    committed.log.every((x: { verdict: string }, i: number) =>
      x.verdict === replayed[i]
    ),
    `expected ${
      committed.log.map((x: { verdict: string }) => x.verdict).join(",")
    } got ${replayed.join(",")}`,
  );
}

Deno.test("myc.fed/0 conformance", async () => {
  await cases();
  if (failures.length) throw new Error(`FAIL ${failures.join(" ")}`);
});
