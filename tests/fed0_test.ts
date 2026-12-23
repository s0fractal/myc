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
import { parseRequestSeed } from "../src/x7030_fed_cli.ts";
import {
  admit,
  type Backend,
  CHALLENGE_QUOTA,
  countOne,
  creditLedger,
  type DayCount,
  handleFed,
  judge,
  MemoryBackend,
  replay,
  type Roster,
} from "../src/x7010_fed_hub.ts";
import {
  chat,
  type Hub,
  nodeOnce,
  THINKING_PREDICT,
} from "../src/x7020_fed_node.ts";
import {
  buildWarrantExport,
  mirrorDiff,
  mirrorSync,
  recordText,
  warrantRecordId,
} from "../src/x7040_fed_warrant.ts";
import {
  challengeShape,
  checkObjectShape,
  programOf,
  quotesInteger,
  reproduce,
  runCheck,
  runProgram,
  runTest,
} from "../src/x7040_fed_replayer.ts";
import {
  answerVerdict,
  dailyQuestion,
  reproduceCheck,
  stanceScore,
  statedInteger,
} from "../src/x7050_fed_check.ts";
import { BUDGET, budgets } from "../src/x7060_fed_budget.ts";
import { CreditLedger, credits } from "../src/x7065_fed_credit.ts";
import {
  callOf,
  catches,
  openSeal,
  outcomeOf,
  revealBody,
  type Sealed,
  sealedQuestion,
  sealOf,
} from "../src/x7055_fed_seal.ts";
import type { Json } from "../src/x7000_fed_envelope.ts";

import worker, { fedBackend, FedQuota } from "../sites/myc.md/worker.ts";

const BUDGET_AS_OF = "2026-12-13";
const DAY4 = "2026-12-14";

/** A wrong statement and a right one, as sealed asks put them. */
const CANARY: Sealed = {
  statement: "'strawberry' has 4 letters 'r'",
  claimed: 4,
  check: { op: "count", text: "strawberry", needle: "r" },
  expect: 3,
  salt: "0123456789abcdef0123456789abcdef",
};
const TRUE_ONE: Sealed = {
  ...CANARY,
  statement: "'strawberry' has 3 letters 'r'",
  claimed: 3,
};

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
  const chal = (body: Record<string, unknown>, by = stranger, at = AT) =>
    sign(by, "challenge", {
      target: wrongId,
      quote: "2 r",
      claimed: 2,
      check: { op: "count", text: "strawberry", needle: "r" },
      expect: 3,
      ...body,
    }, at);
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
  // Sealed asks: what settles them is fixed, unseen, before anyone answers.
  const sealedFrom = log.length;
  const DAY = `${DAY4}T00:00:00Z`;
  const sealedAsk = async (x: Sealed, note = "", sealed?: string) =>
    await sign(op, "ask", {
      prompt: `Right or wrong?\n\n${x.statement}`,
      to: [],
      seed: 3,
      sealed: sealed ?? await sealOf(x),
      ...(note ? { note } : {}),
    }, DAY);
  const answer = async (ask: string, text: string, at = DAY) =>
    await sign(
      m2,
      "answer",
      { ask, text, text_sha256: await sha256Hex(text) },
      at,
    );
  const reveal = (ask: string, x: Sealed, at = DAY, by = op) =>
    sign(by, "reveal", revealBody(ask, x), at);
  const sq = await sealedAsk(CANARY);
  const sqId = await envelopeId(sq);
  const called = await answer(sqId, "WRONG. There are 3.");
  add("operator asks whether a statement is right, sealed", sq, "ADMITTED");
  add("m2 calls it wrong", called, "ADMITTED");
  add(
    "a reveal that differs from the seal",
    await reveal(sqId, { ...CANARY, salt: "1".repeat(32) }),
    "SEAL_MISMATCH",
  );
  add(
    "a reveal signed by a member that did not ask",
    await reveal(sqId, CANARY, DAY, m2),
    "NOT_ASKER",
  );
  add(
    "a reveal of an ask with no seal",
    await reveal(qId, CANARY),
    "NOT_SEALED",
  );
  add(
    "a reveal of an answer, not an ask",
    await reveal(await envelopeId(called), CANARY),
    "NOT_ASK",
  );
  add(
    "a reveal of an ask never admitted",
    await reveal("e".repeat(64), CANARY),
    "UNKNOWN_REF",
  );
  add("the asker opens its seal", await reveal(sqId, CANARY), "ADMITTED");
  for (
    const [note, x, prompted, verdict] of [
      [
        "a seal over a statement the ask does not put",
        {
          ...CANARY,
          statement: "'berry' has 4 letters 'r'",
        },
        CANARY,
        "STATEMENT_NOT_IN_ASK",
      ],
      [
        "a seal over a number the statement does not state",
        {
          ...CANARY,
          claimed: 5,
        },
        CANARY,
        "CLAIM_NOT_QUOTED",
      ],
      [
        "a seal over a check of another text",
        {
          ...CANARY,
          check: { op: "count", text: "raspberry", needle: "r" },
        },
        CANARY,
        "CHECK_NOT_IN_STATEMENT",
      ],
      [
        "a seal over a check that gives another number",
        {
          ...CANARY,
          expect: 2,
        },
        CANARY,
        "NOT_REPRODUCED",
      ],
    ] as [string, Sealed, Sealed, string][]
  ) {
    const bad = await sealedAsk(prompted, "", await sealOf(x));
    add(`the ask of ${note}`, bad, "ADMITTED");
    add(note, await reveal(await envelopeId(bad), x), verdict);
  }
  const lastQ = await sign(op, "ask", {
    prompt: "How many letters 'r' are in 'raspberry'?",
    to: [],
    seed: 6,
  }, DAY);
  const lastId = await envelopeId(lastQ);
  add("operator asks one more question", lastQ, "ADMITTED");
  add("m2 answers it rightly", await answer(lastId, "3"), "ADMITTED");
  add(
    "its check confirms that answer",
    await sign(op, "check", {
      ask: lastId,
      check: { op: "count", text: "raspberry", needle: "r" },
      expect: 3,
    }, DAY),
    "ADMITTED",
  );
  add("m2 repeats it", await answer(lastId, "Indeed 3"), "ADMITTED");
  // Programs (§5.4): `run` settles a question that shows one, `test` runs the
  // one an answer gives.
  const programsFrom = log.length;
  const DAY5 = "2026-12-21T00:00:00Z";
  const shown = "def f(n):\n    return n * n % 7\nprint(f(10))";
  const rq = await sign(op, "ask", {
    prompt: `What does it print?\n\n\`\`\`python\n${shown}\n\`\`\``,
    to: [],
    seed: 7,
  }, DAY5);
  const rqId = await envelopeId(rq);
  const settle = (check: Record<string, string>, expect: number) =>
    sign(op, "check", { ask: rqId, check, expect }, DAY5);
  add("operator asks what a program prints", rq, "ADMITTED");
  add(
    "a run check whose program gives its expect",
    await settle({ op: "run", text: shown }, 2),
    "ADMITTED",
  );
  add(
    "a run check whose expect is another number",
    await settle({ op: "run", text: shown }, 3),
    "NOT_REPRODUCED",
  );
  add(
    "a run check of a part of the program",
    await settle({ op: "run", text: "print(f(10))" }, 2),
    "CHECK_NOT_IN_ASK",
  );
  const cq = await sign(op, "ask", {
    prompt: "Write f(n), the sum of the whole numbers from 1 to n.\n" +
      "It must pass:\nassert f(10) == 55\nf(0) == 0",
    to: [],
    seed: 8,
  }, DAY5);
  const cqId = await envelopeId(cq);
  const given = "def f(n: int) -> int:\n    total = 0\n" +
    "    for i in range(n):\n        total += i\n    return total";
  const coded = await answer(
    cqId,
    `Here it is:\n\n\`\`\`python\n${given}\n\`\`\`\n\nIt adds them up.`,
    DAY5,
  );
  const codedId = await envelopeId(coded);
  const tested = (body: Record<string, unknown>) =>
    sign(stranger, "challenge", {
      target: codedId,
      quote: given,
      claimed: 55,
      check: { op: "test", text: "f(10) == 55" },
      expect: 45,
      ...body,
    }, DAY5);
  add("operator asks for a program that passes two tests", cq, "ADMITTED");
  add("m2 gives a program that stops one short", coded, "ADMITTED");
  add(
    "a stranger's test the answer's program fails",
    await tested({}),
    "ADMITTED",
  );
  add(
    "a test the answer's program passes",
    await tested({
      check: { op: "test", text: "f(0) == 0" },
      claimed: 0,
      expect: 0,
    }),
    "NO_CONTRADICTION",
  );
  add(
    "a test whose expect is not what the program gives",
    await tested({ expect: 54 }),
    "NOT_REPRODUCED",
  );
  add(
    "a test the question does not set",
    await tested({ check: { op: "test", text: "f(1) == 55" }, expect: 0 }),
    "CHECK_NOT_IN_ASK",
  );
  add(
    "a test cut short, f(10) == 5 of f(10) == 55",
    await tested({ check: { op: "test", text: "f(10) == 5" }, claimed: 5 }),
    "CHECK_NOT_IN_ASK",
  );
  add(
    "a test of a part of the answer's program",
    await tested({
      quote: given.replace("\n    return total", "\n    return 1"),
    }),
    "QUOTE_ABSENT",
  );
  add(
    "a test that claims another number than it names",
    await tested({ claimed: 54 }),
    "CLAIM_NOT_QUOTED",
  );
  // Requests and credit (§5.5 / MYC-3): stranger earned 2 credits above
  // (count challenge settled by check, and test challenge on unsealed ask).
  const DAY6 = "2026-12-22T00:00:00Z";
  const reqBy = (by: KeyPair, prompt = "Check this claim", seed = 9) =>
    sign(by, "request", { prompt, to: [], seed }, DAY6);
  const req1 = await reqBy(stranger, "Verify: 2 + 2 = 4", 9);
  const req1Id = await envelopeId(req1);
  const badReq = {
    ...await reqBy(stranger, "x", 10),
    body: { prompt: "", to: [], seed: 10 },
  };
  add("a member with no credit sends a request", await reqBy(m2), "NO_CREDIT");
  add("stranger spends its first credit on a request", req1, "ADMITTED");
  add(
    "m2 answers stranger's request",
    await answer(req1Id, "4", DAY6),
    "ADMITTED",
  );
  add(
    "stranger spends its second credit on a request",
    await reqBy(stranger, "Verify: 3 + 3 = 6", 11),
    "ADMITTED",
  );
  add(
    "stranger with no credit left sends a third request",
    await reqBy(stranger, "One more?", 12),
    "NO_CREDIT",
  );
  add("a request with an empty prompt", badReq, "SHAPE");
  return {
    programsFrom,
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
    sealedFrom,
    sealedAsk,
    answer,
    reveal,
  };
}

/** Verdict of each entry when the whole log replays in order. */
async function verdicts(roster: Roster, envelopes: unknown[]) {
  const ids = new Map<string, Envelope>();
  const members = new Map();
  const ledger = new CreditLedger();
  const out: string[] = [];
  for (const e of envelopes) {
    const j = await judge(e, roster, {
      has: (i) => Promise.resolve(ids.has(i)),
      get: (i) => Promise.resolve(ids.get(i) ?? null),
      member: (p) => Promise.resolve(members.get(p) ?? null),
      credit: (p) => Promise.resolve(ledger.available(p)),
    });
    if (j.ok) {
      ids.set(j.id!, e as Envelope);
      ledger.next(j.id!, e as Envelope);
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
  const budgetAt = async (as_of: string) => {
    const text = canonical(budgets(adm.admitted, as_of) as unknown as Json);
    return { as_of, canonical: text, sha256: await sha256Hex(text) };
  };
  const budgetVec = await budgetAt(BUDGET_AS_OF);
  const creditText = canonical(credits(adm.admitted) as unknown as Json);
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
    budget_sealed: await budgetAt(DAY4),
    credit: { canonical: creditText, sha256: await sha256Hex(creditText) },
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
    // Whatever its clocks say, what a hub admitted a reader admits: histories
    // drawn at random, each envelope received by a clock up to 40 ms off, on a
    // store that knows its last key and on one that does not (KV), where a
    // revocation can still land before the answers it came after (SPEC §9).
    let state = 7;
    const rnd = (n: number) => {
      state = (state * 1103515245 + 12345) % 2147483648;
      return Math.floor(state / 65536) % n;
    };
    const walk = async (
      be: Backend,
      revokes: boolean,
      ms: (n: number) => number,
    ) => {
      const op = await seedKey("op");
      const text_sha256 = await sha256Hex("a");
      let n = 0;
      let stored = 0;
      const post = async (k: KeyPair, type: string, body: unknown) => {
        const e = await sign(k, type as "ask", body as Record<string, Json>);
        const at = new Date(Date.UTC(2026, 11, 23) + ms(n++));
        const j = await admit(be, s.roster, e, at);
        if (j.ok) stored++;
        return j.ok ? j.id! : null;
      };
      const asks: string[] = [];
      const answers: string[] = [];
      const members: KeyPair[] = [];
      for (let i = 0; i < 30; i++) {
        const what = rnd(10);
        const m = members[rnd(members.length || 1)];
        if (!m || what === 0) {
          const k = await seedKey(`clock ${i}`);
          const card = { member: k.pub, name: `m${i}`, node: "n", model };
          if (await post(op, "card", card)) members.push(k);
        } else if (what < 4 || !asks.length) {
          const id = await post(rnd(2) ? op : m, "ask", {
            prompt: `q${i}`,
            to: [],
            seed: i,
          });
          if (id) asks.push(id);
        } else if (what < 8) {
          const id = await post(m, "answer", {
            ask: asks[asks.length - 1],
            text: "a",
            text_sha256,
            model,
            options: { seed: i },
            eval_ms: i,
            done_reason: "stop",
          });
          if (id) answers.push(id);
        } else if (what === 8 && answers.length) {
          const target = answers[answers.length - 1];
          await post(m, "stance", { target, stance: "agree", reason: `${i}` });
        } else if (revokes) await post(op, "revoke", { member: m.pub });
      }
      const log = [];
      for (const k of (await be.list("fed:log:", undefined, 500)).names) {
        let raw = null;
        while (raw === null) raw = await be.get(k); // read once all arrived
        log.push(JSON.parse(raw));
      }
      const r = await replay(s.roster, log);
      return stored === r.admitted.length
        ? []
        : [r.rejected.map((x) => x.problems[0])];
    };
    const shared = (): Backend => {
      const be = new MemoryBackend();
      return {
        get: (k) => be.get(k),
        put: (k, v) => be.put(k, v),
        list: (p, c, l) => be.list(p, c, l),
        takeChallenge: (f, d, l) => be.takeChallenge(f, d, l),
        takeCredit: (f, id, er, sp) => be.takeCredit(f, id, er, sp),
        releaseCredit: (f, id) => be.releaseCredit(f, id),
        settle: be.settle,
      };
    };
    // Each read may still miss a recent write, one key at a time.
    const lagging = (): Backend => {
      const be = shared();
      const late = new Map<string, number>();
      return {
        ...be,
        get: (k) => {
          const n = late.get(k) ?? 0;
          if (n) late.set(k, n - 1);
          return n ? Promise.resolve(null) : be.get(k);
        },
        put: (k, v) => {
          late.set(k, rnd(4));
          return be.put(k, v);
        },
      };
    };
    const off = (n: number) => 100 + n + rnd(81) - 40;
    const lost: unknown[][] = [[], [], [], []];
    for (let i = 0; i < 12; i++) {
      lost[0].push(...await walk(new MemoryBackend(), true, off));
      lost[1].push(...await walk(shared(), false, off));
      lost[3].push(...await walk(lagging(), false, off));
    }
    // One millisecond for all, past the thousandth key of a process.
    for (let i = 0; i < 150; i++) {
      lost[2].push(...await walk(new MemoryBackend(), true, () => 0));
    }
    check("HUB-ORDER", lost[0].length === 0, JSON.stringify(lost[0][0]));
    check("HUB-ORDER-SHARED", lost[1].length === 0, JSON.stringify(lost[1][0]));
    check("HUB-ORDER-WRAP", lost[2].length === 0, JSON.stringify(lost[2][0]));
    check("HUB-ORDER-LAG", lost[3].length === 0, JSON.stringify(lost[3][0]));
  }
  {
    // A revocation that arrives while its member's answer is being admitted
    // (Codex on #58): whichever is taken first, readers admit what was stored.
    const be = new MemoryBackend();
    const at = (i: number, ms: number, last?: () => Promise<null>) =>
      admit(
        be,
        s.roster,
        s.log[i].envelope,
        new Date(1767225600000 + ms),
        last,
      );
    await at(0, 0);
    await at(3, 1);
    const ready = Promise.withResolvers<void>();
    const go = Promise.withResolvers<void>();
    const answer = at(4, 2, async () => {
      ready.resolve();
      await go.promise;
      return null;
    });
    await Promise.race([ready.promise, answer]);
    const revoke = at(12, 3);
    await new Promise((r) => setTimeout(r, 5));
    go.resolve();
    const stored = [(await answer).ok, (await revoke).ok];
    const log = [];
    for (const k of (await be.list("fed:log:", undefined, 500)).names) {
      log.push(JSON.parse((await be.get(k))!));
    }
    const r = await replay(s.roster, log);
    check(
      "HUB-ORDER-OVERLAP",
      stored.every(Boolean) && r.rejected.length === 0,
      JSON.stringify([stored, r.rejected]),
    );
  }
  {
    // A binding stored before its place was kept with it: found through the
    // index, and an answer waits while the index does not show it.
    const be = new MemoryBackend();
    const at = (i: number, ms: number) =>
      admit(be, s.roster, s.log[i].envelope, new Date(1767225600000 + ms));
    await at(3, 0);
    const card = `fed:id:${(await at(0, 10)).id}`;
    const place = be.map.get(card)!;
    for (const [k, v] of be.map) {
      if (!k.startsWith("fed:member:")) continue;
      const { log: _, ...old } = JSON.parse(v);
      be.map.set(k, JSON.stringify(old));
    }
    be.map.delete(card);
    const early = await at(4, 5);
    be.map.set(card, place);
    const later = await at(4, 5);
    const last = be.newest()!;
    // A binding stored now needs no index for its place (Codex on #58).
    const now = new MemoryBackend();
    const on = (i: number, ms: number) =>
      admit(now, s.roster, s.log[i].envelope, new Date(1767225600000 + ms));
    await on(3, 0);
    now.map.delete(`fed:id:${(await on(0, 10)).id}`);
    const kept = await on(4, 5);
    check(
      "HUB-ORDER-BINDING",
      kept.ok && now.newest()!.endsWith(kept.id!),
      JSON.stringify([kept.problems, now.newest()]),
    );
    check(
      "HUB-ORDER-OLD-BINDING",
      !early.ok && early.problems[0].startsWith("NOT_YET ") && later.ok &&
        last > place && last.endsWith(later.id!),
      JSON.stringify([early.problems, later.problems]),
    );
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
  {
    // A burst is limited as a sequence is: nine admitted, then eleven at once
    // (Codex on 323a24dd: all twenty were stored), on a hub in memory, also
    // where it does not take one envelope at a time, and
    // on the worker, whose instances share nothing but KV and one object.
    const burst = await Promise.all(
      Array.from(
        { length: CHALLENGE_QUOTA.perKeyPerDay * 2 },
        (_, n) => s.chal({ quote: "2 r", n }),
      ),
    );
    const first = CHALLENGE_QUOTA.perKeyPerDay - 1;
    const request = (e: unknown) =>
      new Request("https://myc.md/fed/v0/envelopes", {
        method: "POST",
        body: JSON.stringify(e),
      });
    const run = async (
      post: (e: unknown) => Promise<Response | null>,
      has: (id: string) => Promise<string | null>,
    ) => {
      const statuses = [];
      for (const e of burst.slice(0, first)) {
        statuses.push((await post(e))!.status);
      }
      const rest = await Promise.all(burst.slice(first).map(post));
      statuses.push(...rest.map((r) => r!.status));
      let stored = 0;
      for (const e of burst) {
        if (await has(`fed:id:${await envelopeId(e)}`)) stored++;
      }
      return `${stored} stored, ${
        statuses.filter((x) => x === 201).length
      } told 201, ${statuses.filter((x) => x === 429).length} told 429`;
    };
    const n = CHALLENGE_QUOTA.perKeyPerDay;
    const want = `${n} stored, ${n} told 201, ${n} told 429`;

    const log = s.log.slice(0, 18).map((x) => x.envelope);
    const bursts: string[] = [];
    for (const alone of [true, false]) {
      const be = new MemoryBackend();
      const hub: Backend = alone ? be : {
        get: (k) => be.get(k),
        put: (k, v) => be.put(k, v),
        list: (p, c, l) => be.list(p, c, l),
        takeChallenge: (f, d, l) => be.takeChallenge(f, d, l),
        takeCredit: (f, id, er, sp) => be.takeCredit(f, id, er, sp),
        releaseCredit: (f, id) => be.releaseCredit(f, id),
        settle: be.settle,
      };
      for (const e of log) await handleFed(request(e), hub, s.roster);
      bursts.push(
        await run(
          (e) => handleFed(request(e), hub, s.roster),
          (k) => be.get(k),
        ),
      );
    }
    check("HTTP-QUOTA-BURST", bursts.every((x) => x === want), `${bursts}`);

    // The worker's counter: every look and every count waits for storage.
    const tick = () => new Promise<void>((r) => setTimeout(r, 1));
    const kept = new Map<string, unknown>();
    const object = new FedQuota({
      storage: {
        get: async (k) => (await tick(), kept.get(k)),
        put: async (k, v) => (await tick(), void kept.set(k, v)),
      },
    });
    const ask = async (from: string, day: string, look = false) =>
      (await (await object.fetch(
        new Request("https://quota/", {
          method: "POST",
          body: JSON.stringify({ from, day, look }),
        }),
      )).json()).refused as string | null;
    const answers = await Promise.all(
      Array.from({ length: 2 * n }, () => ask("a", "2026-12-19")),
    );
    const took = answers.filter((x) => x === null).length;
    const looked = [
      await ask("b", "2026-12-19", true),
      (kept.get("day") as { all: number }).all,
    ];
    check(
      "FED-QUOTA-OBJECT",
      took === n && looked[0] === null && looked[1] === n,
      `${took} taken, look ${looked}`,
    );

    // The whole limit of the hub, a new day, and a clock that stepped back.
    let c: DayCount | null = null;
    let admitted = 0;
    const add = (from: string, day: string) => {
      const r = countOne(c, from, day);
      if ("next" in r) c = r.next;
      return "next" in r;
    };
    for (let i = 0; i < CHALLENGE_QUOTA.allPerDay + 5; i++) {
      if (add(`k${i}`, "2026-12-19")) admitted++;
    }
    const edges = [
      admitted,
      add("z", "2026-12-20"),
      c!.all,
      add("z", "2026-12-19"),
      c!.all,
      c!.day,
    ].join(" ");
    check(
      "FED-QUOTA-DAY",
      edges === `${CHALLENGE_QUOTA.allPerDay} true 1 true 2 2026-12-20`,
      edges,
    );

    // No counter, no challenge: the worker refuses, and other posts go on.
    const kv = new MemoryBackend();
    const env = {
      MYC_PUBLISHED: {
        get: (k: string) => kv.get(k),
        put: (k: string, v: string) => kv.put(k, v),
      },
    };
    const off = await worker.fetch(request(burst[0]), env);
    const on = await worker.fetch(request(burst[0]), {
      ...env,
      FED_QUOTA: { idFromName: (x: string) => x, get: () => object },
    });
    check(
      "FED-QUOTA-ABSENT",
      off.status === 429 && on.status === 403,
      `${off.status} ${on.status}`,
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
      // The language of run and test, held to CPython: the corpus is what
      // CPython printed (tests/run_corpus.py --write).
      const corpus = JSON.parse(
        Deno.readTextFileSync(new URL("./vectors/run.json", import.meta.url)),
      ).programs as { program: string; prints: number }[];
      const ran = (f: () => number): number | string => {
        try {
          return f();
        } catch (e) {
          return e instanceof RangeError ? `HOST ${e.message}` : "refused";
        }
      };
      const off = corpus.filter((c) =>
        ran(() => runProgram(c.program)) !== c.prints
      );
      check(
        "RUN-CPYTHON",
        corpus.length >= 100 && off.length === 0,
        `${off.length} of ${corpus.length}: ${JSON.stringify(off[0])}`,
      );
      const prints = (e: string, defs = "") =>
        ran(() => runProgram(`${defs}print(${e})`));
      const body = (...lines: string[]) =>
        prints("f(7)", `def f(n):\n${lines.map((l) => `    ${l}\n`).join("")}`);
      const said: [number | string, number | string][] = [
        [prints("-7 // 2"), -4],
        [prints("-7 % 3"), 2],
        [prints("7 % -3"), -2],
        [prints("-2 ** 2"), -4],
        [prints("2 ** 3 ** 2"), 512],
        [prints("(-1) ** 999999999"), -1],
        [prints("True + True"), 2],
        [prints("max(1, True) + (3 < 5 > 4) * 10"), 11],
        [prints("0 or 4 and 5"), 5],
        [prints("10 - 3 - 2"), 5],
        [prints("1 | 6 ^ 3 & 2 << 1 + 1"), 7],
        [prints("(~5 & 255) + (-9 >> 1) + (1 << 4)"), 261],
        [prints("(True & True) == 1 and 2"), 2],
        [prints("1 if 0 else 2 if 0 else 3"), 3],
        [
          body("a, b = 0, 1", "for i in range(n): a, b = b, a + b", "return a"),
          13,
        ],
        [
          body(
            "k = 0",
            "while True:",
            "    k += 1",
            "    if k < n: continue",
            "    break",
            "return k",
          ),
          7,
        ],
        [body("for i in range(9, 0, -4):", "    n += i", "return n"), 22],
        [body("if n < 2:", "    return n", "return f(n - 1) + f(n - 2)"), 13],
        [body('"""Says seven."""', "", "# as it is", "return (", "  n)"), 7],
      ];
      check(
        "RUN-LANGUAGE",
        said.every(([got, want]) => got === want),
        JSON.stringify(said.filter(([got, want]) => got !== want)),
      );
      // What CPython would not print as a whole number, what it cannot read,
      // and what this language leaves out: none of it runs.
      const refused = [
        ...["1 == 1", "7 / 2", "2 ** -1", "1 // 0", "1 % 0", "x", "f(1)"],
        ...["07", "1.0", "1_000", "'1'", "[1]", "1 == not 0", "(1, 2)", "1; 2"],
        ...["True & True", "True ^ False", "1 << -1", "1 << 300", "None"],
        ...["2 ** 60", "abs(1, 2)", "min(1)", "range(3)", "lambda: 1"],
      ].map((e) => prints(e)).concat([
        body("pass"),
        body("return"),
        body("return None"),
        body("return m", "m = 1"),
        body("if n < 0: m = 1", "return m"),
        body("abs = 3", "return abs(1)"),
        body("if n < 0: break", "return n"),
        body("return n", "  return n"),
        body("if n < 0: n = [1]", "return n"),
        body("if n < 0:", "    return 1", "  return 2", "return 3"),
        body("import os", "return n"),
        body("n, m = 1", "return n"),
        body("n: str = 1", "return n"),
        body("for i in range(3, 9, 0): n = 1", "return n"),
        body("range = 1", "for i in range(3): n = i", "return n"),
        ran(() => runProgram("def f(n, n):\n    return n\nprint(f(1, 2))")),
        ran(() => runProgram("def f(n):\n\treturn n\nprint(f(1))")),
        ran(() => runProgram("print(1)\nprint(2)")),
        ran(() => runProgram("def f(n):\n    return n")),
        ran(() => runTest("def f(n): return n\nprint(f(1))", "f(1) == 2")),
        ran(() => runTest("def f(n): return n", "g(1) == 2")),
        ran(() => runTest("def f(n): return n", "f(1, 2) == 2")),
      ]);
      check(
        "RUN-REFUSED",
        refused.every((r) => r === "refused"),
        JSON.stringify(refused),
      );
      // The bounds are the language's own: each holds on both sides, and none
      // is the host's stack.
      const loop = (n: number) =>
        prints(
          `f(${n})`,
          "def f(n):\n    for i in range(n): pass\n    return n\n",
        );
      const recursion = (n: number) =>
        prints(`f(${n})`, "def f(n):\n    return f(n - 1) + 1 if n else 0\n");
      const signs = (n: number) => prints(`${"- ".repeat(n)}1`);
      const bounds = [
        loop(49_994),
        loop(49_995),
        recursion(374),
        recursion(375),
        prints("2 ** 255 * 2 // 2 ** 250"),
        prints("(2 ** 255 * 2 - 1) // 2 ** 250"),
        prints("2 ** 255 // 2 ** 250"),
        signs(19),
        signs(20),
        prints("9007199254740991"),
        prints("9007199254740992"),
      ];
      check(
        "RUN-BOUNDS",
        JSON.stringify(bounds) === JSON.stringify([
          49_994,
          "refused",
          374,
          "refused",
          "refused",
          "refused",
          32,
          -1,
          "refused",
          9007199254740991,
          "refused",
        ]),
        JSON.stringify(bounds),
      );
      const f = "```";
      const holds: [string | null, string | null][] = [
        [programOf("x = 1"), "x = 1"],
        [programOf(`a\n${f}python\nx\ny\n${f}\nb`), "x\ny"],
        [programOf(`${f}\nx\n${f}`), "x"],
        [programOf(`${f}\nx\n${f}\n${f}\ny\n${f}`), null],
        [programOf(`${f}\nx\n`), null],
        [programOf(`see ${f}\nx\n${f}`), null],
      ];
      check(
        "RUN-WHOLE",
        holds.every(([got, want]) => got === want) &&
          at2("a run check whose program") === "ADMITTED" &&
          at2("a run check whose expect") === "NOT_REPRODUCED" &&
          at2("a run check of a part") === "CHECK_NOT_IN_ASK",
        JSON.stringify(holds),
      );
      check(
        "TEST-CHALLENGE",
        at2("a stranger's test") === "ADMITTED" &&
          at2("a test the answer's program passes") === "NO_CONTRADICTION" &&
          at2("a test whose expect") === "NOT_REPRODUCED",
        at2("a stranger's test"),
      );
      check(
        "TEST-LINE",
        at2("a test the question does not set") === "CHECK_NOT_IN_ASK" &&
          at2("a test cut short") === "CHECK_NOT_IN_ASK" &&
          [
            "f(10) == 5 * 11",
            "f(10) == 07",
            "f(x) == 1",
            "f(10)==55",
            "f(1) == 1\n",
          ]
            .every((text) =>
              checkObjectShape({ op: "test", text }, "challenge").length === 1
            ),
        at2("a test cut short"),
      );
      check(
        "TEST-WHOLE",
        at2("a test of a part") === "QUOTE_ABSENT" &&
          at2("a test that claims") === "CLAIM_NOT_QUOTED",
        `${at2("a test of a part")} ${at2("a test that claims")}`,
      );
      {
        // A part of the program that stands in the answer is a program too, and
        // says something else; a program may be longer than other quotes.
        const program = "def f(n):\n    n = n + 1\n    return n";
        const of = (quote: string, answer: string) =>
          reproduce(
            {
              quote,
              claimed: 2,
              expect: 1,
              check: { op: "test", text: "f(1) == 2" },
            },
            answer,
            "f(1) == 2",
          ).problem?.split(" ")[0];
        const part = "def f(n):\n    n = n";
        const twice =
          `${f}\ndef f(n): return n\n${f}\nor\n${f}\n${program}\n${f}`;
        check(
          "TEST-PART",
          of(program, program) === "NOT_REPRODUCED" &&
            of(part, program) === "QUOTE_ABSENT" &&
            of("def f(n): return n", twice) === "QUOTE_ABSENT" &&
            of("def f(n): return n", "def f(n): return n") === undefined,
          `${of(program, program)} ${of(part, program)}`,
        );
        const shape = (op: string, length: number) =>
          challengeShape({
            target: "a".repeat(64),
            quote: "#".repeat(length),
            claimed: 1,
            expect: 2,
            check: op === "test"
              ? { op, text: "f(1) == 1" }
              : { op, text: "1 + 1" },
          }).length;
        const lengths = [
          shape("test", 4000),
          shape("test", 4001),
          shape("arith", 400),
          shape("arith", 401),
        ];
        check("TEST-LONG", lengths.join() === "0,1,0,1", lengths.join());
      }
      check(
        "TEST-ONLY-CHALLENGE",
        checkObjectShape({ op: "test", text: "f(1) == 2" }, "check")
              .length === 1 &&
          checkObjectShape({ op: "test", text: "f(1) == 2" }, "reveal")
              .length === 1 &&
          checkObjectShape({ op: "test", text: "f(1) == 2" }, "challenge")
              .length === 0,
        "the op test outside a challenge",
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
    // The log before its sealed asks: their budgets have cases of their own.
    const unsealed = s.log.slice(0, s.sealedFrom);
    // Budgets replay from the log alone.
    const adm = (await replay(s.roster, unsealed.map((x) => x.envelope)))
      .admitted;
    const m2 = s.m2.pub;
    const b1 = budgets(adm, "2026-12-11").members[m2];
    const b2 = budgets(adm, "2026-12-12").members[m2];
    const b3 = budgets(adm, BUDGET_AS_OF).members[m2];
    // m2's first answer to the question is wrong and its second right: the
    // first counts, so only the days move its budget.
    check(
      "BUDGET-FIRST-ANSWER",
      b1?.budget === BUDGET.START && b2?.budget === 90 && b2?.confirmed === 0,
      JSON.stringify([b1, b2]),
    );
    check("BUDGET-DECAY", b3?.budget === 81, JSON.stringify(b3));
    {
      const at = "2026-12-12T00:00:01Z";
      const q = await sign(s.op, "ask", {
        prompt: "How many letters 'r' are in 'strawberry'?",
        to: [],
        seed: 4,
      }, at);
      const id = await envelopeId(q);
      const says = (text: string) => s.answer(id, text, at);
      const settle = (text: string, expect: number) =>
        s.chk({ ask: id, check: { op: "count", text, needle: "r" }, expect });
      const at12 = async (...more: unknown[]) =>
        budgets(
          (await replay(s.roster, [
            ...unsealed.map((x) => x.envelope),
            q,
            ...more,
          ])).admitted,
          "2026-12-12",
        ).members[m2];
      const three = await settle("strawberry", 3);
      const berry = await settle("berry", 2);
      const grown = await at12(await says("3"), three);
      check(
        "BUDGET-GROW",
        grown?.budget === 100 && grown.confirmed === 1,
        JSON.stringify(grown),
      );
      // Once settled, the answer is public: repeating it earns nothing, and a
      // second check settles nothing.
      const copied = await at12(three, await says("3"), await says("It is 3"));
      const again = await at12(await says("3"), three, await says("so: 3"));
      const second = await at12(await says("2"), three, berry);
      const lateTwo = await at12(three, await says("2"), berry);
      check(
        "BUDGET-FIRST-CHECK",
        copied?.budget === 90 && again?.budget === 100 &&
          second?.budget === 90 && lateTwo?.budget === 90,
        JSON.stringify([copied, again, second, lateTwo]),
      );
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
    // A challenge pays its member when the question is settled, by the number
    // the asker's own check or reveal gives: the first that gave it of an
    // answer that is wrong, another's, and its member's first to the question.
    {
      const at = "2026-12-12T00:00:01Z";
      const m3 = await seedKey("m3");
      const card3 = await sign(s.op, "card", {
        member: m3.pub,
        name: "m3",
        node: "n",
        model,
      }, at);
      const asks = async (prompt: string, by: typeof m3, more = {}) => {
        const q = await sign(
          by,
          "ask",
          { prompt, to: [], seed: 5, ...more },
          at,
        );
        return { q, id: await envelopeId(q) };
      };
      const op = s.op as typeof m3;
      const { q, id } = await asks("What is 439 * 31 + 425?", op);
      const said = await s.answer(id, "It is 14000.", at);
      const true1 = await s.answer(id, "439 * 31 + 425 = 14034.", at);
      const whole = { op: "arith", text: "439 * 31 + 425" };
      const part = { op: "arith", text: "439 * 31" };
      const settled = await s.chk({ ask: id, check: whole, expect: 14034 });
      const at12 = async (log: unknown[], as = "2026-12-12") => {
        const r = await replay(s.roster, [
          ...unsealed.map((x) => x.envelope),
          card3,
          ...log,
        ]);
        if (r.admitted.length !== adm.length + 1 + log.length) return "refused";
        const m = budgets(r.admitted, as).members;
        const of = (k: string) => `${m[k]?.budget}/${m[k]?.challenges}`;
        return { m2: of(m2), m3: of(m3.pub), late: of(s.stranger.pub) };
      };
      const of3 = async (...log: unknown[]) => {
        const r = await at12(log);
        return typeof r === "string" ? r : r.m3;
      };
      const against = async (
        answer: unknown,
        by: typeof m3,
        rest: Record<string, unknown> = {},
        n = 0,
      ) =>
        await s.chal(
          {
            target: await envelopeId(answer as Envelope),
            quote: "14000",
            claimed: 14000,
            check: whole,
            expect: 14034,
            n,
            ...rest,
          },
          by,
          at,
        );
      const half = { check: part, expect: 13609 };
      const mine = await against(said, m3);
      const got = [
        await of3(q, said, mine, settled),
        await of3(q, said, mine, await against(said, m3, {}, 1), settled),
        await of3(q, said, await against(said, s.stranger), mine, settled),
        await of3(q, said, settled, mine),
        await of3(q, said, mine),
      ].join();
      check(
        "BUDGET-CHALLENGE",
        got === "110/1,110/1,100/0,100/0,100/0",
        got,
      );
      // A key enrolled after its challenge was no member when it made it.
      const cardLate = await sign(op, "card", {
        member: s.stranger.pub,
        name: "late",
        node: "n",
        model,
      }, at);
      const early = await against(said, s.stranger);
      const joined = await at12([q, said, early, cardLate, settled]);
      check(
        "BUDGET-LATE-MEMBER",
        typeof joined !== "string" && joined.late === "100/0",
        JSON.stringify(joined),
      );
      // `439 * 31` stands in the question and gives 13609, so a challenge of
      // the right 14034 by it reproduces and is admitted. It earns nothing,
      // and one of a wrong answer does not stand before the true one.
      const right = { quote: "14034", claimed: 14034, ...half };
      const halves = [
        await of3(q, true1, await against(true1, m3, right), settled),
        await of3(q, said, await against(said, m3, half), settled),
        await of3(
          q,
          said,
          await against(said, s.stranger, half),
          mine,
          settled,
        ),
      ].join();
      check("BUDGET-TRUE-CHALLENGE", halves === "100/0,100/0,110/1", halves);
      // The number is right and so is the answer, which also names another.
      const both = await s.answer(id, "It is 14034, not 14000.", at);
      const aside = await of3(q, both, await against(both, m3), settled);
      check("BUDGET-RIGHT-ANSWER", aside === "100/0", aside);
      // A member's second answer, its own, and the asker's own.
      const again = await s.answer(id, "No: 14001.", at);
      const second = { quote: "14001", claimed: 14001 };
      const own = await at12([q, said, await against(said, s.m2), settled]);
      const { q: q2, id: id2 } = await asks("What is 439 * 31 + 425?", s.m2);
      const self = await s.answer(id2, "It is 14000.", at);
      const closes = await s.chk(
        { ask: id2, check: whole, expect: 14034 },
        s.m2,
      );
      const spare = [
        await of3(q, said, again, await against(again, m3, second), settled),
        typeof own === "string" ? own : own.m2,
        await of3(q2, self, await against(self, m3), closes),
      ].join();
      check("BUDGET-CHALLENGED-ANSWER", spare === "100/0,90/0,100/0", spare);
      // A program that fails the question's own test needs no check to be
      // wrong: the question may have no number. Once an answer, any op.
      const { q: code, id: cid } = await asks(
        "Write f so that this holds:\n\nf(3) == 6",
        op,
      );
      const body = "def f(n):\n    return n + 2";
      const prog = await s.answer(cid, body, at);
      const test = {
        quote: body,
        claimed: 6,
        check: { op: "test", text: "f(3) == 6" },
        expect: 5,
      };
      const fails = await against(prog, m3, test);
      const three = { op: "count", text: "Write f", needle: "f" };
      const one = await s.chk({ ask: cid, check: three, expect: 1 });
      const bait = { quote: "2", claimed: 2, check: three, expect: 1 };
      const tested = [
        await of3(code, prog, fails),
        await of3(code, prog, await against(prog, s.stranger, test), fails),
        await of3(code, prog, await against(prog, m3, bait), fails, one),
        await of3(code, prog, one, fails),
      ].join();
      check("BUDGET-TEST", tested === "110/1,100/0,110/1,100/0", tested);
      // Under a sealed ask the reveal settles, by what the answer called.
      const sealed = async (text: string, x: Sealed, ...rest: unknown[]) => {
        const shut = await asks(x.statement, op, { sealed: await sealOf(x) });
        const a = await s.answer(shut.id, text, at);
        const c = await against(a, m3, {
          quote: text,
          claimed: 4,
          check: CANARY.check,
          expect: 3,
        });
        return await of3(
          shut.q,
          a,
          c,
          ...rest,
          await s.reveal(shut.id, x, at),
        );
      };
      // After the first reveal everyone knows; a second one settles nothing.
      const lateToReveal = async () => {
        const shut = await asks(CANARY.statement, op, {
          sealed: await sealOf(CANARY),
        });
        const a = await s.answer(shut.id, "RIGHT: 4", at);
        const c = await against(a, m3, {
          quote: "4",
          claimed: 4,
          check: CANARY.check,
          expect: 3,
        });
        const first = await s.reveal(shut.id, CANARY, at);
        const more = await s.reveal(shut.id, CANARY, "2026-12-12T00:00:02Z");
        return await of3(shut.q, a, first, c, more);
      };
      const opened = [
        await sealed("RIGHT: 4 letters", CANARY),
        await sealed("WRONG: not 4 letters", CANARY),
        await sealed("WRONG: there are 4", TRUE_ONE),
        await sealed("4 letters", CANARY),
        await lateToReveal(),
      ].join();
      check(
        "BUDGET-SEALED-CHALLENGE",
        opened === "110/1,100/0,110/1,100/0,100/0",
        opened,
      );
    }
    // Codex on #24: an operator may ask members another operator enrolled, and
    // need not have signed a card for its asks to count.
    {
      const at = `${DAY4}T00:00:00Z`;
      const op2 = await seedKey("second operator");
      const two = {
        ...s.roster,
        operators: [...s.roster.operators, {
          key: op2.pub,
          name: "two",
          since: "2026-12-11",
        }],
      };
      const shut = await sign(op2, "ask", {
        prompt: CANARY.statement,
        to: [],
        seed: 7,
        sealed: await sealOf(CANARY),
      }, at);
      const open = await sign(op2, "ask", {
        prompt: "How many letters 'r' are in 'strawberry'?",
        to: [],
        seed: 7,
      }, at);
      const [sid, oid] = [await envelopeId(shut), await envelopeId(open)];
      const r = await replay(two, [
        ...unsealed.map((x) => x.envelope),
        shut,
        await s.answer(sid, "WRONG", at),
        await s.reveal(sid, CANARY, at, op2),
        open,
        await s.answer(oid, "3", at),
        await s.chk({ ask: oid }, op2),
      ]);
      const before = budgets(adm, DAY4).members[m2].budget;
      const got = budgets(r.admitted, DAY4).members[m2].budget;
      check(
        "BUDGET-OPERATOR",
        r.admitted.length === adm.length + 6 && got === before + 20,
        `${r.admitted.length - adm.length} ${before} ${got}`,
      );
    }
    // A member may ask, and an asker knows the answer: what it says to its own
    // question, open or sealed, and whom it challenges there pay nothing.
    {
      const at = `${DAY4}T00:00:00Z`;
      const ask = async (by: typeof s.m2, body: Record<string, Json>) =>
        await sign(by, "ask", {
          prompt: "How many letters 'r' are in 'strawberry'?",
          to: [],
          seed: 7,
          ...body,
        }, at);
      const paid = async (by: typeof s.m2) => {
        const plain = await ask(by, {});
        const shut = await ask(by, {
          prompt: CANARY.statement,
          sealed: await sealOf(CANARY),
        });
        const id = await envelopeId(plain);
        const sid = await envelopeId(shut);
        const r = await replay(s.roster, [
          ...unsealed.map((x) => x.envelope),
          plain,
          await s.answer(id, "3", at),
          await s.chk({ ask: id }, by),
          shut,
          await s.answer(sid, "WRONG", at),
          await s.reveal(sid, CANARY, at, by),
        ]);
        const all = r.admitted.length === adm.length + 6;
        const c = catches(r.admitted).members[m2]?.caught ?? 0;
        return all
          ? `${budgets(r.admitted, DAY4).members[m2].budget}/${c}`
          : "refused";
      };
      const m3 = await seedKey("m3");
      const card3 = await sign(s.op, "card", {
        member: m3.pub,
        name: "m3",
        node: "n",
        model,
      }, at);
      const q3 = await ask(m3, {});
      const said = await s.answer(await envelopeId(q3), "There are 2 r.", at);
      const r3 = await replay(s.roster, [
        ...unsealed.map((x) => x.envelope),
        card3,
        q3,
        said,
        await s.chal({ target: await envelopeId(said) }, m3, at),
        await s.chk({ ask: await envelopeId(q3) }, m3),
      ]);
      const got = [
        await paid(s.op as typeof s.m2),
        await paid(s.m2),
        r3.admitted.length - adm.length,
        budgets(r3.admitted, DAY4).members[m3.pub].budget,
      ].join();
      check("BUDGET-ASKER", got === "92/1,72/0,5,100", got);
    }
    // A node does not ask a dormant member.
    {
      const be = new MemoryBackend();
      const asked: string[] = [];
      const old = unsealed.map((x) => x.envelope);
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

  // --- sealed asks -----------------------------------------------------
  {
    const all = s.log.map((x) => x.envelope);
    const vs = await verdicts(s.roster, all);
    const is = (note: string, v: string): [boolean, string] => {
      const got = vs[s.log.findIndex((x) => x.note.startsWith(note))];
      return [got === v, `${got}`];
    };
    check("SEAL-OPEN", ...is("the asker opens its seal", "ADMITTED"));
    check("SEAL-MATCH", ...is("a reveal that differs", "SEAL_MISMATCH"));
    check("SEAL-NONE", ...is("a reveal of an ask with no seal", "NOT_SEALED"));
    check("SEAL-ASKER", ...is("a reveal signed by a member", "NOT_ASKER"));
    check("SEAL-TARGET", ...is("a reveal of an answer", "NOT_ASK"));
    check("SEAL-REF", ...is("a reveal of an ask never", "UNKNOWN_REF"));
    check(
      "SEAL-STATEMENT",
      ...is("a seal over a statement the ask", "STATEMENT_NOT_IN_ASK"),
    );
    check(
      "SEAL-CLAIM",
      ...is("a seal over a number the statement", "CLAIM_NOT_QUOTED"),
    );
    check(
      "SEAL-CHECK",
      ...is("a seal over a check of another", "CHECK_NOT_IN_STATEMENT"),
    );
    check("SEAL-REPRO", ...is("a seal over a check that", "NOT_REPRODUCED"));
    {
      const ask = "a".repeat(64);
      const shaped = async (more: Record<string, Json>) => {
        const e = JSON.parse(JSON.stringify(await s.reveal(ask, CANARY)));
        Object.assign(e.body, more);
        return code((await verifyEnvelope(e)).problems);
      };
      const bad = [
        await shaped({ note: "x" }),
        await shaped({ salt: "short" }),
        await shaped({ claimed: "3" }),
        await shaped({ statement: "" }),
      ];
      check("SEAL-SHAPE", bad.every((c) => c === "SHAPE"), bad.join(","));
    }
    check(
      "SEAL-CALL",
      callOf("**WRONG**: there are 3") === "wrong" &&
        callOf("Right. It is so") === "right" &&
        callOf("The statement is right") === null &&
        callOf("Not right") === null && callOf("") === null &&
        callOf("Rightly so") === null,
      `${callOf("Not right")} ${callOf("**WRONG**: there are 3")}`,
    );
    const wrong = { claimed: 4, expect: 3 }, right = { claimed: 3, expect: 3 };
    const outs = [
      outcomeOf("WRONG", wrong),
      outcomeOf("RIGHT", wrong),
      outcomeOf("RIGHT", right),
      outcomeOf("WRONG", right),
      outcomeOf("It is 3", wrong),
    ].join();
    check("SEAL-OUTCOME", outs === "caught,missed,kept,alarm,silent", outs);

    const bud = async (log: unknown[], as: string) =>
      budgets((await replay(s.roster, log)).admitted, as).members[s.m2.pub]
        ?.budget;
    const before = all.slice(0, s.sealedFrom);
    const told = async (text: string, wrongOne: boolean, n = 0) => {
      const q = await s.sealedAsk(wrongOne ? CANARY : TRUE_ONE, `q${n}`);
      const id = await envelopeId(q);
      return {
        ask: q,
        answer: await s.answer(id, text),
        reveal: await s.reveal(id, wrongOne ? CANARY : TRUE_ONE),
      };
    };
    const base = await bud(before, DAY4) ?? NaN;
    const after = async (text: string, wrongOne: boolean) => {
      const x = await told(text, wrongOne);
      return await bud([...before, x.ask, x.answer, x.reveal], DAY4) ?? NaN;
    };
    const moves = [
      await after("WRONG", true) - base,
      await after("RIGHT", true) - base,
      await after("RIGHT", false) - base,
      await after("WRONG", false) - base,
      await after("no idea", true) - base,
    ].join();
    check("SEAL-BUDGET", moves === "10,-10,10,-10,0", moves);
    {
      const x = await told("RIGHT", true);
      const id = await envelopeId(x.ask);
      const changed = await s.answer(id, "WRONG");
      const shown = [...before, x.ask, x.answer, changed, x.reveal];
      const first = await bud(shown, DAY4) ?? NaN;
      const late = await bud([...before, x.ask, x.reveal, changed], DAY4);
      const twice = await bud([
        ...before,
        x.ask,
        changed,
        x.reveal,
        await s.reveal(id, CANARY, "2026-12-14T00:00:09Z"),
      ], DAY4);
      check(
        "SEAL-FIRST",
        first === base - 10 && late === base && twice === base + 10,
        `first ${first} late ${late} twice ${twice} base ${base}`,
      );
      // Nor does a check settle a sealed ask, whoever asked it.
      const ans3 = await s.answer(id, "WRONG, it is 3");
      const chk = await s.chk({
        ask: id,
        check: CANARY.check,
        expect: CANARY.expect,
      });
      const by = await bud([...before, x.ask, ans3, chk], DAY4);
      check("SEAL-ALONE", by === base, `${by} ${base}`);
      let floor: unknown[] = before;
      for (let n = 0; n < 12; n++) {
        const y = await told("RIGHT", true, n);
        floor = [...floor, y.ask, y.answer, y.reveal];
      }
      const low = await bud(floor, DAY4);
      check("SEAL-FLOOR", low === 0, `${low}`);
    }
    {
      const c = catches((await replay(s.roster, all)).admitted);
      const x = await told("RIGHT", false, 1);
      const y = await told("WRONG", true, 2);
      const more = catches(
        (await replay(s.roster, [
          ...all,
          x.ask,
          x.answer,
          await s.reveal(
            await envelopeId(x.ask),
            TRUE_ONE,
            "2026-12-15T00:00:09Z",
          ),
          y.ask,
          y.answer,
        ])).admitted,
      );
      check(
        "CATCHES",
        canonical(c as unknown as Json) ===
            canonical({
              wrong: 1,
              right: 0,
              unopened: { [s.op.pub]: 4 },
              members: {
                [s.m2.pub]: {
                  caught: 1,
                  missed: 0,
                  kept: 0,
                  alarm: 0,
                  silent: 0,
                },
              },
              days: c.days,
            }) &&
          c.days.join() === "2026-12-14" &&
          more.days.join() === "2026-12-14,2026-12-15" &&
          more.wrong === 1 && more.right === 1 &&
          more.unopened[s.op.pub] === 5 && more.members[s.m2.pub].kept === 1,
        JSON.stringify([c, more]),
      );
    }
    {
      // What a round asks: every draw opens, both kinds come, the prompt does
      // not say which, and the salt hides an otherwise equal secret.
      let wrongs = 0, ok = true, ops = new Set<string>();
      for (let n = 0; n < 64; n++) {
        const h = await sha256Hex(`draw ${n}`);
        const q = await sealedQuestion(fromHex(h));
        const { secret } = q;
        const opens = await openSeal(secret, {
          prompt: q.prompt,
          sealed: q.sealed,
        });
        ok &&= opens === null && secret.claimed >= 0 &&
          !q.prompt.includes(secret.salt) && secret.salt === h.slice(32);
        if (secret.claimed !== secret.expect) wrongs++;
        ops.add(secret.check.op);
      }
      ops = new Set([...ops].sort());
      check(
        "SEAL-DRAW",
        ok && wrongs > 20 && wrongs < 44 && [...ops].join() === "arith,count",
        `${ok} ${wrongs} ${[...ops]}`,
      );
    }
    {
      // A node answers a sealed ask and does not judge others' answers to it.
      const x = await told("WRONG", true, 3);
      const asked: string[] = [];
      const m3 = await seedKey("m3");
      const card3 = await sign(s.op, "card", {
        member: m3.pub,
        name: "m3",
        node: "n",
        model,
      }, "2026-12-14T00:00:00Z");
      const log = [all[0], card3, x.ask] as Envelope[];
      const m2card = all.find((e) =>
        (e as Envelope).type === "card" &&
        (e as Envelope).body.member === s.m2.pub &&
        (e as Envelope).from === s.op.pub
      ) as Envelope;
      log.push(m2card, x.answer as Envelope);
      await nodeOnce(
        { node: "n", operator: s.op, members: { "m:3": m3 } } as never,
        s.roster,
        {
          log: () => Promise.resolve(log),
          post: (e: Envelope) => {
            log.push(e);
            return Promise.resolve({ ok: true, problems: [] });
          },
        } as never,
        {
          stances: true,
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
        } as never,
      );
      check(
        "SEAL-NODE",
        asked.length === 1 && asked[0] === x.ask.body.prompt,
        JSON.stringify(asked),
      );
    }
    {
      // Any key may challenge, and `at` is what its signer wrote: a stranger's
      // challenge dated years ahead moves nobody's days.
      const far = await s.chal({}, s.stranger, "2099-01-01T00:00:00Z");
      const x = await told("WRONG", true);
      const adm = (await replay(s.roster, [
        ...before,
        far,
        x.ask,
        x.answer,
        x.reveal,
      ])).admitted;
      const now = budgets(adm);
      const asOf = budgets(adm, DAY4).members[s.m2.pub]?.budget;
      check(
        "BUDGET-CLOCK",
        adm.some((e) => e.env.at.startsWith("2099")) &&
          now.as_of === DAY4 && asOf === base + 10 &&
          now.members[s.m2.pub]?.budget === base + 10,
        JSON.stringify([now, asOf, base]),
      );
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

  // --- requests & credit (§5.5 / MYC-3) --------------------------------
  {
    const DAY6 = "2026-12-22T00:00:00Z";
    const m3 = await seedKey("m3");
    const m4 = await seedKey("m4");
    const stranger2 = await seedKey("stranger2");
    const reqBase = await sign(
      s.stranger,
      "request",
      { prompt: "Verify", to: [], seed: 1 },
      DAY6,
    );
    const badShapes: Record<string, unknown>[] = [
      { ...reqBase, body: { prompt: "", to: [], seed: 1 } },
      { ...reqBase, body: { prompt: "x".repeat(16001), to: [], seed: 1 } },
      { ...reqBase, body: { prompt: "ok", to: ["not-hex"], seed: 1 } },
      { ...reqBase, body: { prompt: "ok", to: [], seed: 1.5 } },
      { ...reqBase, body: { prompt: "ok", to: [], seed: "1" } },
    ];
    const shapeResults = await Promise.all(badShapes.map(verifyEnvelope));
    const goodShape = await verifyEnvelope(reqBase);
    check(
      "REQ-SHAPE",
      goodShape.ok &&
        shapeResults.every((r) => !r.ok && code(r.problems) === "SHAPE"),
      JSON.stringify([goodShape.ok, shapeResults.map((r) => code(r.problems))]),
    );

    const card3 = await sign(s.op, "card", {
      member: m3.pub,
      name: "qwen@n",
      node: "n",
      model: { runtime: "ollama", name: "qwen3:8b", digest: "d1" },
    }, DAY6);
    const card4 = await sign(s.op, "card", {
      member: m4.pub,
      name: "deepseek@n",
      node: "n",
      model: { runtime: "ollama", name: "deepseek-coder-v2:16b", digest: "d2" },
    }, DAY6);
    const q = await sign(s.op, "ask", {
      prompt: "What is 439 * 31 + 425?",
      to: [],
      seed: 1,
    }, DAY6);
    const qid = await envelopeId(q);
    const wrong = await sign(s.m2, "answer", {
      ask: qid,
      text: "It is 14000.",
      text_sha256: await sha256Hex("It is 14000."),
    }, DAY6);
    const wrongId = await envelopeId(wrong);
    const right = await sign(m3, "answer", {
      ask: qid,
      text: "It is 14034, not 14000.",
      text_sha256: await sha256Hex("It is 14034, not 14000."),
    }, DAY6);
    const whole = { op: "arith", text: "439 * 31 + 425" };
    const part = { op: "arith", text: "439 * 31" };
    const cWhole = await s.chal(
      {
        target: wrongId,
        quote: "14000",
        claimed: 14000,
        check: whole,
        expect: 14034,
      },
      s.stranger,
      DAY6,
    );
    const cPart = await s.chal(
      {
        target: wrongId,
        quote: "14000",
        claimed: 14000,
        check: part,
        expect: 13609,
      },
      stranger2,
      DAY6,
    );
    const cOnRight = await s.chal(
      {
        target: await envelopeId(right),
        quote: "14000",
        claimed: 14000,
        check: whole,
        expect: 14034,
      },
      s.stranger,
      DAY6,
    );
    const settle = await sign(s.op, "check", {
      ask: qid,
      check: whole,
      expect: 14034,
    }, DAY6);
    const cq = await sign(s.op, "ask", {
      prompt: "Write f:\nf(3) == 6",
      to: [],
      seed: 2,
    }, DAY6);
    const cqid = await envelopeId(cq);
    const prog = "def f(n):\n    return n + 2";
    const cAns = await sign(s.m2, "answer", {
      ask: cqid,
      text: prog,
      text_sha256: await sha256Hex(prog),
    }, DAY6);
    const cTest = await s.chal(
      {
        target: await envelopeId(cAns),
        quote: prog,
        claimed: 6,
        check: { op: "test", text: "f(3) == 6" },
        expect: 5,
      },
      s.stranger,
      DAY6,
    );
    // Sealed ask credit settlement: only missed/alarm earn 1 credit.
    const sq = await s.sealedAsk(CANARY);
    const sqId = await envelopeId(sq);
    const sqWrong = await s.answer(sqId, "RIGHT: 4 letters");
    const sqChal = await s.chal(
      {
        target: await envelopeId(sqWrong),
        quote: "4",
        claimed: 4,
        check: CANARY.check,
        expect: 3,
      },
      s.stranger,
      DAY4 + "T00:00:00Z",
    );
    const sqRev = await s.reveal(sqId, CANARY);
    const card2 = await sign(s.op, "card", {
      member: s.m2.pub,
      name: "m2",
      node: "n",
      model,
    }, AT);
    const m2Base = [card2, card3, card4, q, wrong, right];
    const cred2 = async (log: unknown[], key = s.stranger.pub) =>
      credits((await replay(s.roster, log)).admitted).keys[key]?.earned ?? 0;
    const e2 = [
      await cred2([...m2Base, cWhole]),
      await cred2([...m2Base, cWhole, settle]),
      await cred2([...m2Base, cPart, settle], stranger2.pub),
      await cred2([...m2Base, cOnRight, settle]),
      await cred2([card2, cq, cAns, cTest]),
      await cred2([card2, sq, sqWrong, sqChal, sqRev]),
    ];
    check("CREDIT-EARN", e2.join() === "0,1,0,0,1,1", e2.join());

    // Anti-farming limits + no credit from answers to a `request`.
    const cSecond = await s.chal(
      {
        target: wrongId,
        quote: "14000",
        claimed: 14000,
        check: whole,
        expect: 14034,
        n: 2,
      },
      stranger2,
      DAY6,
    );
    const cAsker = await s.chal(
      {
        target: wrongId,
        quote: "14000",
        claimed: 14000,
        check: whole,
        expect: 14034,
      },
      s.op,
      DAY6,
    );
    const cSelf = await s.chal(
      {
        target: wrongId,
        quote: "14000",
        claimed: 14000,
        check: whole,
        expect: 14034,
      },
      s.m2,
      DAY6,
    );
    const wrong2 = await sign(s.m2, "answer", {
      ask: qid,
      text: "Actually 14001.",
      text_sha256: await sha256Hex("Actually 14001."),
    }, DAY6);
    const cAns2 = await s.chal(
      {
        target: await envelopeId(wrong2),
        quote: "14001",
        claimed: 14001,
        check: whole,
        expect: 14034,
      },
      stranger2,
      DAY6,
    );
    const reqPaid = await sign(s.stranger, "request", {
      prompt: "Write f:\nf(3) == 6",
      to: [],
      seed: 3,
    }, DAY6);
    const reqPaidId = await envelopeId(reqPaid);
    const reqAns = await sign(s.m2, "answer", {
      ask: reqPaidId,
      text: prog,
      text_sha256: await sha256Hex(prog),
    }, DAY6);
    const cOnReq = await s.chal(
      {
        target: await envelopeId(reqAns),
        quote: prog,
        claimed: 6,
        check: { op: "test", text: "f(3) == 6" },
        expect: 5,
      },
      stranger2,
      DAY6,
    );
    // A question is settled once: told after its first check, a challenge earns
    // nothing, though the asker checks again.
    const settle2 = await sign(s.op, "check", {
      ask: qid,
      check: whole,
      expect: 14034,
    }, "2026-12-16T00:00:09Z");
    const lims = [
      await cred2([...m2Base, settle, cWhole, settle2]),
      await cred2([...m2Base, cWhole, cSecond, settle], stranger2.pub),
      await cred2([...m2Base, cAsker, settle], s.op.pub),
      await cred2([...m2Base, cSelf, settle], s.m2.pub),
      await cred2([...m2Base, wrong2, cAns2, settle], stranger2.pub),
      await cred2(
        [card2, cq, cAns, cTest, reqPaid, reqAns, cOnReq],
        stranger2.pub,
      ),
    ];
    check("CREDIT-LIMITS", lims.join() === "0,0,0,0,0,0", lims.join());

    // Admission and spend rules: 0 credit refused, non-transferable, duplicate 409.
    const rNoOp = await verdicts(s.roster, [
      card2,
      await sign(s.op, "request", { prompt: "op?", to: [], seed: 1 }, DAY6),
    ]);
    const rNoM2 = await verdicts(s.roster, [
      card2,
      await sign(s.m2, "request", { prompt: "m2?", to: [], seed: 1 }, DAY6),
    ]);
    const rOther = await verdicts(s.roster, [
      card2,
      cq,
      cAns,
      cTest,
      await sign(
        stranger2,
        "request",
        { prompt: "steal", to: [], seed: 1 },
        DAY6,
      ),
    ]);
    check(
      "REQ-ADMIT",
      rNoOp[1] === "NO_CREDIT" && rNoM2[1] === "NO_CREDIT" &&
        rOther[4] === "NO_CREDIT",
      JSON.stringify([rNoOp[1], rNoM2[1], rOther[4]]),
    );

    const reqSpend1 = await sign(
      s.stranger,
      "request",
      { prompt: "first", to: [], seed: 1 },
      DAY6,
    );
    const reqSpend2 = await sign(
      s.stranger,
      "request",
      { prompt: "second", to: [], seed: 2 },
      DAY6,
    );
    const vSpend = await verdicts(s.roster, [
      card2,
      cq,
      cAns,
      cTest,
      reqSpend1,
      reqSpend1,
      reqSpend2,
    ]);
    check(
      "REQ-SPEND",
      vSpend[4] === "ADMITTED" && vSpend[5] === "DUPLICATE" &&
        vSpend[6] === "NO_CREDIT",
      vSpend.slice(4).join(","),
    );

    // Atomic spend on MemoryBackend + GET /fed/v0/credit endpoints.
    {
      const be = new MemoryBackend();
      const post = (e: Envelope) =>
        handleFed(
          new Request("https://hub/fed/v0/envelopes", {
            method: "POST",
            body: JSON.stringify(e),
          }),
          be,
          s.roster,
        );
      for (const e of [card2, cq, cAns, cTest]) {
        const r = await post(e);
        if (!r || r.status !== 201) {
          throw new Error(`setup failed: ${r?.status}`);
        }
      }
      const [b1, b2] = await Promise.all([post(reqSpend1), post(reqSpend2)]);
      const statuses = [b1!.status, b2!.status].sort().join(",");
      // Also verify takeCredit itself stays atomic under concurrent callers
      // without MemoryBackend.exclusive() serialization.
      const raceBe = new MemoryBackend();
      const [tc1, tc2] = await Promise.all([
        raceBe.takeCredit(s.stranger.pub, "r1", 1, 0),
        raceBe.takeCredit(s.stranger.pub, "r2", 1, 0),
      ]);
      const raceOk = [tc1, tc2].filter((x) => x === null).length === 1;
      const dup = await post(reqSpend1);
      const dup2 = await post(reqSpend2);
      const dupStatuses = [dup!.status, dup2!.status].sort().join(",");
      const credAll = await (await handleFed(
        new Request("https://hub/fed/v0/credit"),
        be,
        s.roster,
      ))!.json();
      const credKey = await (await handleFed(
        new Request(`https://hub/fed/v0/credit?key=${s.stranger.pub}`),
        be,
        s.roster,
      ))!.json();
      check(
        "REQ-BURST",
        statuses === "201,403" && raceOk && dupStatuses === "403,409" &&
          credAll.keys[s.stranger.pub]?.earned === 1 &&
          credAll.keys[s.stranger.pub]?.spent === 1 &&
          credKey.available === 0,
        JSON.stringify({ statuses, raceOk, dupStatuses, credAll, credKey }),
      );
    }

    // The hub's stored ledger: the same as a replay after every envelope, read
    // in bounded steps, after the signature, and never from the last moments.
    {
      class Counting extends MemoryBackend {
        reads = 0;
        override get(k: string) {
          this.reads++;
          return super.get(k);
        }
        override list(p: string, c: string | undefined, n: number) {
          this.reads++;
          return super.list(p, c, n);
        }
      }
      const at = (n: number) => new Date(Date.parse("2026-12-18") + n);
      const bad: string[] = [];
      const vec = (await vectorDocument()).log;
      const shown = [
        vec.map((x) => x.envelope),
        [...m2Base, cWhole, settle],
        [card2, sq, sqWrong, sqChal, sqRev],
        [card2, sq, sqWrong, sqChal, cq, cAns, cTest, reqPaid, reqAns, cOnReq],
      ];
      for (const [n, log] of shown.entries()) {
        const be = new Counting();
        const sofar: Envelope[] = [];
        for (const [i, e] of log.entries()) {
          // Nine hours apart: the steps cross days, some of them empty.
          const now = at(i * 9 * 3_600_000 * (i > 40 ? 8 : 1));
          const j = await admit(be, s.roster, e, now);
          if (j.ok) sofar.push(e as Envelope);
          const { ledger } = await creditLedger(be, now);
          const want = credits((await replay(s.roster, sofar)).admitted);
          if (
            canonical(ledger.snapshot() as unknown as Json) !==
              canonical(want as unknown as Json)
          ) bad.push(`${n}.${i}`);
        }
        const was = (await replay(s.roster, log)).admitted.length;
        if (sofar.length !== was) bad.push(`${n}: ${sofar.length} of ${was}`);
      }
      check("CREDIT-STORED", bad.length === 0, bad.join("; "));

      const be = new Counting();
      const key = (n: number, id: string) =>
        `fed:log:${at(n).toISOString()}:000:${id}`;
      const put = async (n: number, e: Envelope) =>
        be.map.set(key(n, await envelopeId(e)), canonical(e));
      for (let n = 0; n < 1200; n++) {
        const id = n.toString(16).padStart(64, "0");
        be.map.set(key(n, id), canonical(q));
      }
      await put(1200, cq);
      await put(1201, cAns);
      await put(1202, cTest);
      const request = (e: unknown) =>
        handleFed(
          new Request("https://hub/fed/v0/envelopes", {
            method: "POST",
            body: JSON.stringify(e),
          }),
          be,
          s.roster,
        );
      const forged = { ...reqSpend1, sig: reqSpend2.sig };
      const r = await request(forged);
      const none = be.reads;
      const steps: string[] = [];
      for (let n = 0; n < 4; n++) {
        be.reads = 0;
        const { ledger } = await creditLedger(be, at(5000));
        steps.push(`${be.reads} ${ledger.available(s.stranger.pub)}`);
      }
      check(
        "CREDIT-READS",
        r!.status === 403 && none === 0 &&
          steps.join() === "502 0,501 0,208 1,3 1",
        `${r!.status} ${none} ${steps}`,
      );

      const late = new Counting();
      late.settle = 120_000;
      const now = at(600_000);
      const log3 = [card2, cq, cAns];
      for (const [i, e] of log3.entries()) {
        await admit(late, s.roster, e, at(i));
      }
      await admit(late, s.roster, cTest, at(500_000));
      const early = await admit(late, s.roster, reqSpend1, now);
      const later = await admit(late, s.roster, reqSpend1, at(620_000));
      check(
        "CREDIT-SETTLE",
        code(early.problems) === "NO_CREDIT" && later.ok,
        JSON.stringify([early, later]),
      );
    }

    // The stored ledger against Codex's four cases on s0fractal/myc#37 (at
    // dc145c87): a name stored late behind it, a name it cannot read yet, two
    // copies of one request at once, and a request whose store failed. In
    // each the hub must answer as a replay of what it stored.
    {
      const { roster: vr, log: vl } = JSON.parse(
        Deno.readTextFileSync(VECTORS),
      );
      const e = (i: number) => vl[i].envelope as Envelope;
      const at = (i: number) => new Date(Date.UTC(2020, 11, 19, 0, 0, i));
      // A setup that fails is a failed case, not a crash that hides the rest.
      const broken: string[] = [];
      const add = async (be: MemoryBackend, i: number, t: number) => {
        const j = await admit(be, vr, e(i), at(t));
        if (!j.ok) broken.push(`${i}: ${j.problems}`);
      };
      const storedLog = (be: MemoryBackend) =>
        [...be.map.keys()].filter((k) => k.startsWith("fed:log:")).sort()
          .map((k) => JSON.parse(be.map.get(k)!) as Envelope)
          .filter((x) => x.type !== "request");
      const agrees = async (be: MemoryBackend, ok: boolean) => {
        const r = await replay(vr, [...storedLog(be), e(73)]);
        return ok === (r.rejected.length === 0);
      };

      // A name stored late, behind the ledger's place: the last of its day,
      // and then with a name after it, too new to count, where a pass stops before the day ends (ask 35 changes no credit).
      const unserial = (b: MemoryBackend): Backend => ({
        get settle() {
          return b.settle;
        },
        get: (k) => b.get(k),
        put: (k, v) => b.put(k, v),
        list: (p, c, l) => b.list(p, c, l),
        takeChallenge: (f, d, l) => b.takeChallenge(f, d, l),
        takeCredit: (f, id, er, sp) => b.takeCredit(f, id, er, sp),
        releaseCredit: (f, id) => b.releaseCredit(f, id),
      });
      const lates: string[] = [];
      for (const newer of [false, true]) {
        const late = new MemoryBackend();
        const hub = unserial(late);
        for (const [t, i] of [15, 16].entries()) await add(late, i, t);
        const go = Promise.withResolvers<void>();
        const ready = Promise.withResolvers<void>();
        const slow = admit(hub, vr, e(27), at(2), async () => {
          ready.resolve();
          await go.promise;
          return null;
        });
        await Promise.race([ready.promise, slow]); // refused: no wait
        for (const [t, i] of [[3, 17], [4, 18], [5, 28]]) {
          const j = await admit(hub, vr, e(i), at(t));
          if (!j.ok) broken.push(`${i}: ${j.problems}`);
        }
        await creditLedger(hub, at(6));
        go.resolve();
        const first = await slow;
        if (newer) await add(late, 35, 200);
        const j1 = await admit(hub, vr, e(73), at(150));
        if (
          !first.ok || !await agrees(late, j1.ok) ||
          code(j1.problems) !== "NO_CREDIT"
        ) lates.push(`${newer}: ${JSON.stringify(j1)}`);
      }
      // Also simulate a late write coming from another process (not inFlight):
      // `through` already passed `at(2)` while `e(27)` arrives behind it later.
      for (const newer of [false, true]) {
        const other = new MemoryBackend();
        const late = new MemoryBackend();
        for (const [t, i] of [[0, 15], [1, 16], [2, 27]]) {
          await add(other, i, t);
        }
        for (const [t, i] of [[0, 15], [1, 16], [3, 17], [4, 18], [5, 28]]) {
          await add(late, i, t);
        }
        await creditLedger(late, at(6));
        for (const [k, v] of other.map) {
          if (k.startsWith("fed:log:") && k.endsWith(vl[27].id)) {
            late.map.set(k, v);
          }
        }
        if (newer) await add(late, 35, 200);
        const j1 = await admit(late, vr, e(73), at(150));
        if (
          !await agrees(late, j1.ok) ||
          code(j1.problems) !== "NO_CREDIT"
        ) lates.push(`cross-${newer}: ${JSON.stringify(j1)}`);
      }
      check(
        "CREDIT-LATE",
        broken.length === 0 && lates.length === 0,
        [...broken, ...lates].join("; "),
      );

      // A name the store lists but cannot read yet.
      const gap = new MemoryBackend();
      for (const [t, i] of [15, 16, 27, 17, 18, 28].entries()) {
        await add(gap, i, t);
      }
      gap.settle = 120_000;
      const get = gap.get.bind(gap);
      let missed = false;
      gap.get = (k: string) => {
        if (!missed && k.startsWith("fed:log:") && k.endsWith(vl[27].id)) {
          missed = true;
          return Promise.resolve(null);
        }
        return get(k);
      };
      await creditLedger(gap, at(140));
      gap.get = get;
      const j2 = await admit(gap, vr, e(73), at(150));
      check(
        "CREDIT-GAP",
        broken.length === 0 &&
          missed && await agrees(gap, j2.ok) &&
          code(j2.problems) === "NO_CREDIT",
        JSON.stringify(j2),
      );

      // Two copies of one request at once, then another request.
      const twice = new MemoryBackend();
      for (const [t, i] of [15, 16, 17, 18, 28, 63, 64, 65].entries()) {
        await add(twice, i, t);
      }
      const tget = twice.get.bind(twice);
      let n = 0;
      const both = Promise.withResolvers<void>();
      twice.get = async (k: string) => {
        const v = await tget(k);
        if (k === "fed:id:" + vl[73].id && ++n <= 2) {
          if (n === 2) both.resolve();
          await Promise.race([
            both.promise,
            new Promise((r) => setTimeout(r, 200)),
          ]);
        }
        return v;
      };
      const post = async (i: number) =>
        (await handleFed(
          new Request("https://hub/fed/v0/envelopes", {
            method: "POST",
            body: JSON.stringify(e(i)),
          }),
          twice,
          vr,
        ))!.status;
      const pair = (await Promise.all([post(73), post(73)])).sort().join();
      const other = await post(75);
      check(
        "REQ-TWICE",
        broken.length === 0 &&
          pair === "201,409" && other === 201,
        JSON.stringify({ pair, other }),
      );

      // A request whose store failed gives its credit back.
      const fail = new MemoryBackend();
      for (const [t, i] of [15, 63, 64, 65].entries()) await add(fail, i, t);
      const put = fail.put.bind(fail);
      let failed = false;
      fail.put = (k: string, v: string) => {
        if (!failed && k.startsWith("fed:log:")) {
          failed = true;
          return Promise.reject(new Error("simulated append failure"));
        }
        return put(k, v);
      };
      let threw = false;
      try {
        await admit(fail, vr, e(73), at(6));
      } catch {
        threw = true;
      }
      fail.put = put;
      const retry = await admit(fail, vr, e(73), at(8));
      const after = (await creditLedger(fail, at(9))).ledger.of(e(73).from);
      check(
        "REQ-RETRY",
        broken.length === 0 &&
          threw && retry.ok && after.spent === 1 && after.available === 0,
        JSON.stringify({ retry, after }),
      );

      // A hub that took longer than half of `settle` stores nothing.
      const slowHub = new MemoryBackend();
      slowHub.settle = 20;
      const waited = await admit(slowHub, vr, e(15), at(0), async () => {
        await new Promise((r) => setTimeout(r, 30));
        return null;
      });
      const quick = await admit(slowHub, vr, e(15), at(0));
      check(
        "REQ-SLOW",
        code(waited.problems) === "RETRY" && quick.ok,
        JSON.stringify([waited, quick]),
      );
    }

    // Durable Object FedQuota serializes concurrent credit spends.
    {
      const mem = new Map<string, unknown>();
      const quota = new FedQuota({
        storage: {
          get: async (k) => {
            await new Promise((r) => setTimeout(r, 1));
            return mem.get(k);
          },
          put: (k, v) => {
            mem.set(k, v);
            return Promise.resolve();
          },
        },
      });
      const take = (id: string, kind = "credit") =>
        quota.fetch(
          new Request("https://quota/", {
            method: "POST",
            body: JSON.stringify({
              kind,
              from: s.stranger.pub,
              id,
              earned: 1,
              logSpent: 0,
            }),
          }),
        ).then((r) => r.json() as Promise<{ refused: string | null }>);
      const [r1, r2] = await Promise.all([take("a"), take("b")]);
      const ok = [r1, r2].filter((x) => x.refused === null).length;
      const no = [r1, r2].filter((x) => x.refused?.startsWith("NO_CREDIT"))
        .length;
      const held = r1.refused === null ? "a" : "b";
      const again = await take(held);
      await take(held, "release");
      const freed = await take("c");
      check(
        "REQ-QUOTA-OBJECT",
        ok === 1 && no === 1 && !!again.refused?.startsWith("DUPLICATE") &&
          freed.refused === null,
        JSON.stringify([r1, r2, again, freed]),
      );
    }

    // Worker fails closed without FED_QUOTA binding.
    {
      const kv = new Map<string, string>();
      const beNoQuota = fedBackend(
        {
          get: (k: string) => Promise.resolve(kv.get(k) ?? null),
          put: (k: string, v: string) => {
            kv.set(k, v);
            return Promise.resolve();
          },
          list: ({ prefix = "" }) =>
            Promise.resolve({
              keys: [...kv.keys()].filter((k) => k.startsWith(prefix)).sort()
                .map((name) => ({ name })),
              list_complete: true,
            }),
        },
        undefined,
      );
      const refused = await beNoQuota.takeCredit(s.stranger.pub, "r", 1, 0);
      const noQuotaRes = await worker.fetch(
        new Request("https://myc.md/fed/v0/envelopes", {
          method: "POST",
          body: JSON.stringify(reqSpend1),
        }),
        {
          MYC_PUBLISHED: {
            get: (k: string) => Promise.resolve(kv.get(k) ?? null),
            put: (k: string, v: string) => {
              kv.set(k, v);
              return Promise.resolve();
            },
            list: ({ prefix = "" }) =>
              Promise.resolve({
                keys: [...kv.keys()].filter((k) => k.startsWith(prefix)).sort()
                  .map((name) => ({ name })),
                list_complete: true,
              }),
          },
        } as never,
      );
      const noQuotaBody = await noQuotaRes.json();
      check(
        "REQ-QUOTA-ABSENT",
        typeof refused === "string" && refused.startsWith("NO_CREDIT") &&
          noQuotaRes.status === 403 &&
          code(noQuotaBody.problems) === "NO_CREDIT",
        JSON.stringify({ refused, status: noQuotaRes.status, noQuotaBody }),
      );
    }

    // A request dated far ahead does not advance member budget days.
    {
      const farReq = await sign(
        s.stranger,
        "request",
        { prompt: "future", to: [], seed: 1 },
        "2099-01-01T00:00:00Z",
      );
      const base = (await replay(s.roster, [card2, cq, cAns, cTest])).admitted;
      const withFar = (await replay(s.roster, [card2, cq, cAns, cTest, farReq]))
        .admitted;
      check(
        "REQ-CLOCK",
        withFar.length === 5 &&
          budgets(withFar).as_of === budgets(base).as_of &&
          budgets(withFar).members[s.m2.pub]?.budget ===
            budgets(base).members[s.m2.pub]?.budget,
        JSON.stringify([budgets(base), budgets(withFar)]),
      );
    }

    // End-to-end: one-time key earns credit, sends request, two model families
    // answer it via nodeOnce, and a dormant member is skipped.
    {
      const oneTime = await seedKey("one-time-req");
      const req = await sign(
        oneTime,
        "request",
        { prompt: "Verify this claim.", to: [], seed: 77 },
        DAY6,
      );
      const cOne = await s.chal(
        {
          target: await envelopeId(cAns),
          quote: prog,
          claimed: 6,
          check: { op: "test", text: "f(3) == 6" },
          expect: 5,
        },
        oneTime,
        DAY6,
      );
      const log: Envelope[] = [card2, card3, card4, cq, cAns, cOne, req];
      const answeredBy: string[] = [];
      const hubObj = {
        log: () => Promise.resolve([...log]),
        post: (e: Envelope) => {
          log.push(e);
          return Promise.resolve({ ok: true, problems: [] });
        },
      };
      await nodeOnce(
        {
          node: "n",
          operator: s.op,
          members: { "qwen3:8b": m3, "deepseek-coder-v2:16b": m4 },
        } as never,
        s.roster,
        hubObj as never,
        {
          stances: false,
          log: () => {},
          chatFn: (m: string, p: string) => {
            if (p === "Verify this claim.") answeredBy.push(m);
            return Promise.resolve({
              text: "verified",
              eval_ms: 1,
              done_reason: "stop",
              num_predict: 1024,
            });
          },
        } as never,
      );
      // Dormant member m3 far in the future (operator ask advances clock) is skipped.
      const futureLog: Envelope[] = [
        card2,
        card3,
        cq,
        cAns,
        cOne,
        await sign(
          s.op,
          "ask",
          { prompt: "late ask", to: [], seed: 77 },
          "2027-06-01T00:00:00Z",
        ),
        await sign(
          oneTime,
          "request",
          { prompt: "late req", to: [], seed: 78 },
          "2027-06-01T00:00:00Z",
        ),
      ];
      const askedLate: string[] = [];
      await nodeOnce(
        { node: "n", operator: s.op, members: { "qwen3:8b": m3 } } as never,
        s.roster,
        {
          log: () => Promise.resolve(futureLog),
          post: () => Promise.resolve({ ok: true, problems: [] }),
        } as never,
        {
          stances: false,
          log: () => {},
          chatFn: (m: string) => {
            askedLate.push(m);
            return Promise.resolve({
              text: "x",
              eval_ms: 1,
              done_reason: "stop",
              num_predict: 1024,
            });
          },
        } as never,
      );
      // The late request is admitted, and only then is m3's silence a skip.
      const fr = await replay(s.roster, futureLog);
      const asleep = budgets(fr.admitted).members[m3.pub]?.dormant === true;
      check(
        "REQ-NODE",
        answeredBy.sort().join(",") === "deepseek-coder-v2:16b,qwen3:8b" &&
          fr.rejected.length === 0 && asleep && askedLate.length === 0,
        JSON.stringify({ answeredBy, askedLate, fr: fr.rejected, asleep }),
      );
    }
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
    const bad: string[] = [];
    for (const want of [committed.budget, committed.budget_sealed]) {
      const got = canonical(budgets(adm, want.as_of) as unknown as Json);
      if (got !== want.canonical || await sha256Hex(got) !== want.sha256) {
        bad.push(`${want.as_of}: ${got}`);
      }
    }
    check("BUDGET-VEC", bad.length === 0, bad.join("; "));
    const gotCredit = canonical(credits(adm) as unknown as Json);
    check(
      "CREDIT-VEC",
      gotCredit === committed.credit.canonical &&
        await sha256Hex(gotCredit) === committed.credit.sha256,
      gotCredit,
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

  // --- warrant export & bidirectional mirror ---------------------------
  {
    const askId = await envelopeId(s.ask);
    const ansId = await envelopeId(s.ans);
    const stance = await sign(
      s.op,
      "stance",
      { target: ansId, stance: "agree", reason: "ok" },
      AT,
    );
    const ask2 = await sign(
      s.op,
      "ask",
      { prompt: "3+3?", to: [], seed: 2 },
      AT,
    );
    const badEnv = await sign(
      s.stranger,
      "ask",
      { prompt: "forged", to: [], seed: 3 },
      AT,
    );
    const roundLog: Envelope[] = [s.card, s.ask, ask2, s.ans, stance, badEnv];
    const exp = await buildWarrantExport(s.roster, roundLog, {
      exporterKey: s.op,
      actorName: "op",
      askId,
    });
    const parsed = exp.lines.map((l) =>
      JSON.parse(l) as {
        record: {
          warrant: string;
          kind: string;
          prev: string | null;
          schema: string | null;
          refs: string[];
          body: Record<string, unknown>;
        };
        sig: { key: string; ed25519: string };
      }
    );
    // Chain prev must stay intact in emission order
    let prevOk = true;
    for (let i = 0; i < parsed.length; i++) {
      if (i === 0 && parsed[i].record.prev !== null) prevOk = false;
      if (i > 0) {
        const expectedPrev = await warrantRecordId(
          parsed[i - 1].record as Parameters<typeof warrantRecordId>[0],
        );
        if (parsed[i].record.prev !== expectedPrev) prevOk = false;
      }
    }
    const entities = parsed.filter((x) => x.record.kind === "entity");
    const exportedIds = entities.map((x) => String(x.record.body.envelope_id));
    const ask2Id = await envelopeId(ask2);
    const ansRec = entities.find((x) => x.record.schema === "fed-answer@1");
    const askRec = entities.find((x) => x.record.schema === "fed-ask@1");
    const askRecId = askRec
      ? await warrantRecordId(
        askRec.record as Parameters<typeof warrantRecordId>[0],
      )
      : "";
    const opPubKey = await crypto.subtle.importKey(
      "raw",
      fromHex(s.op.pub) as BufferSource,
      { name: "Ed25519" },
      false,
      ["verify"],
    );
    const sigDomain = new TextEncoder().encode("warrant-sig-v3:");
    let sigsOk = true;
    for (const p of parsed) {
      if (p.sig.ed25519.length !== 128 || p.sig.key.length !== 64) {
        sigsOk = false;
        break;
      }
      const rid = await warrantRecordId(
        p.record as Parameters<typeof warrantRecordId>[0],
      );
      const ridBytes = fromHex(rid);
      const msg = new Uint8Array(sigDomain.length + ridBytes.length);
      msg.set(sigDomain, 0);
      msg.set(ridBytes, sigDomain.length);
      const ok = await crypto.subtle.verify(
        "Ed25519",
        opPubKey,
        fromHex(p.sig.ed25519) as BufferSource,
        msg as BufferSource,
      );
      if (!ok) sigsOk = false;
    }
    check(
      "EXPORT-ROUND",
      exp.summary.exported === 4 &&
        exp.summary.skipped_rejected === 1 &&
        exp.summary.blobs === 4 &&
        exportedIds.includes(await envelopeId(s.card)) &&
        !exportedIds.includes(ask2Id) &&
        !(await sha256Hex(canonical(badEnv)) in Object.fromEntries(
          [...exp.blobs.keys()].map((k) => [k, true]),
        )) &&
        prevOk &&
        !!ansRec &&
        ansRec.record.body.ask === askRecId &&
        ansRec.record.refs.includes(askRecId) &&
        sigsOk,
      JSON.stringify(exp.summary),
    );
  }
  {
    // A text of a record: whole when it fits, else cut between characters.
    const size = (t: string) =>
      new TextEncoder().encode(JSON.stringify(t)).length - 2;
    const bad: string[] = [];
    for (const ch of ["a", "\u0001", '"', "ї", "漢", "\u{1F600}", "\ud800"]) {
      for (let lead = 0; lead < 8; lead++) {
        const text = "x".repeat(lead) + ch.repeat(60);
        const whole = text.toWellFormed();
        const cut = recordText(text, 40);
        if (
          !cut.isWellFormed() || size(cut) > 40 || !cut.endsWith("…") ||
          !whole.startsWith(cut.slice(0, -1)) || size(cut) < 40 - 7 ||
          recordText(text, size(whole)) !== whole
        ) bad.push(JSON.stringify([ch, lead, cut]));
      }
    }
    check("EXPORT-TEXT", bad.length === 0, bad.join(" "));
  }
  {
    // Every type the log admits is exported, and a round carries what settles
    // it: the asker's check, or the reveal of its seal; and what was said of
    // that, by one whose card then belongs to the round too.
    const log = s.log.map((x) => x.envelope as Envelope);
    const about = (await replay(s.roster, log)).admitted.filter((x) =>
      x.env.type === "check" || x.env.type === "reveal"
    );
    const said = new Map<string, string>(); // a stance's id and its ask
    for (const { id, env } of about) {
      let target = id;
      for (const stance of ["agree", "disagree"]) {
        const on = await sign(
          s.op,
          "stance",
          { target, stance, reason: "" },
          AT,
        );
        log.push(on);
        target = await envelopeId(on);
        said.set(target, String(env.body.ask));
      }
    }
    const admitted = (await replay(s.roster, log)).admitted;
    const records = async (askId?: string) => {
      const exp = await buildWarrantExport(s.roster, log, {
        exporterKey: s.op,
        actorName: "op",
        askId,
      });
      return exp.lines.map((l) =>
        JSON.parse(l).record as {
          kind: string;
          schema: string;
          refs: string[];
          body: Record<string, Json>;
        }
      ).filter((r) => r.kind === "entity");
    };
    const all = await records();
    const types = new Set(admitted.map((x) => x.env.type));
    const bad: string[] = [];
    for (const [id, ask] of said) {
      const round = await records(ask);
      const mine = round.filter((r) => r.body.envelope_id === id);
      if (mine.length !== 1 || !admitted.some((x) => x.id === id)) {
        bad.push(`a stance on ${id.slice(0, 8)} is not in its round`);
      }
      if (round.filter((r) => r.schema === "fed-ask@1").length !== 1) {
        bad.push(`the round of ${ask.slice(0, 8)} holds another ask`);
      }
    }
    for (const type of ["check", "reveal"] as const) {
      const { id, env } = admitted.find((x) => x.env.type === type)!;
      const of = (await records(String(env.body.ask))).find((r) =>
        r.body.envelope_id === id
      );
      const c = env.body.check as Record<string, Json>;
      if (
        of?.schema !== `fed-${type}@1` || of.body.op !== c.op ||
        of.body.text !== c.text || of.body.expect !== env.body.expect ||
        !of.refs.includes(String(of.body.ask)) ||
        (type === "reveal" && of.body.salt !== env.body.salt)
      ) bad.push(`${type}: ${JSON.stringify(of)}`);
    }
    check(
      "EXPORT-TYPES",
      bad.length === 0 && all.length === admitted.length &&
        all.every((r, i) => r.body.envelope_id === admitted[i].id) &&
        new Set(all.map((r) => r.schema)).size === types.size,
      `${bad.join(" ")} ${all.length}/${admitted.length}`,
    );
  }
  {
    const ask2 = await sign(
      s.op,
      "ask",
      { prompt: "3+3?", to: [], seed: 2 },
      AT,
    );
    const ask3 = await sign(
      s.op,
      "ask",
      { prompt: "4+4?", to: [], seed: 3 },
      AT,
    );
    const askId2 = await envelopeId(ask2);
    const askId3 = await envelopeId(ask3);
    const mkHub = (initial: Envelope[], label: string): Hub => {
      const data: Envelope[] = [...initial];
      return {
        label,
        log: () => Promise.resolve([...data]),
        post: async (env) => {
          const r = await replay(s.roster, [...data, env]);
          const id = await envelopeId(env);
          if (r.admitted.some((x) => x.id === id)) {
            data.push(env);
            return { ok: true, id, problems: [] };
          }
          return { ok: false, id, problems: ["REFUSED"] };
        },
      };
    };
    const hA = mkHub([s.card, s.ask, ask2], "A");
    const hB = mkHub([s.card, s.ask, ask3], "B");
    const d0 = await mirrorDiff(await hA.log(), await hB.log(), s.roster);
    const dry = await mirrorSync(hA, hB, s.roster, {
      dryRun: true,
      both: true,
    });
    const dryLenA = (await hA.log()).length;
    const dryLenB = (await hB.log()).length;
    const synced = await mirrorSync(hA, hB, s.roster, { both: true });
    const d1 = await mirrorDiff(await hA.log(), await hB.log(), s.roster);
    check(
      "MIRROR-DIFF",
      d0.diff.only_in_source.length === 1 &&
        d0.diff.only_in_source[0] === askId2 &&
        d0.diff.only_in_target.length === 1 &&
        d0.diff.only_in_target[0] === askId3 &&
        dry.dry_run &&
        dryLenA === 3 &&
        dryLenB === 3 &&
        synced.pushed_to_target.ADMITTED === 1 &&
        synced.pulled_to_source.ADMITTED === 1 &&
        d1.diff.only_in_source.length === 0 &&
        d1.diff.only_in_target.length === 0 &&
        d1.diff.shared.length === 4,
      JSON.stringify({ d0: d0.diff, d1: d1.diff }),
    );
  }

  // Codex #37 F2: duplicate ask in stored log must not reset the first answer.
  {
    const { roster, log } = JSON.parse(
      Deno.readTextFileSync("tests/vectors/fed0.json"),
    );
    const e = (i: number) => log[i].envelope;
    const be = new MemoryBackend();
    be.settle = 120_000;
    const at = (i: number) => new Date(Date.UTC(2020, 11, 20, 0, 0, 0, i));
    for (const [idx, n] of [15, 16, 27].entries()) {
      await admit(be, roster, e(n), at(idx));
    }
    const origGet = be.get.bind(be);
    be.get = (k: string) =>
      k === "fed:id:" + log[16].id ? Promise.resolve(null) : origGet(k);
    await admit(be, roster, e(16), at(3));
    be.get = origGet;
    for (const [idx, n] of [17, 18, 28].entries()) {
      await admit(be, roster, e(n), at(4 + idx));
    }
    const j = await admit(be, roster, e(73), at(130_000));
    const stored = [...be.map.keys()].filter((k) => k.startsWith("fed:log:"))
      .sort().map((k) => JSON.parse(be.map.get(k)!));
    const r = await replay(roster, stored);
    check(
      "CREDIT-DUP-ASK",
      !j.ok && r.rejected.length === 0 && r.duplicates === 1,
      JSON.stringify({ hub: j.ok, dup: r.duplicates, rej: r.rejected }),
    );
  }

  // Codex #37 F3: uncertain append (committed before throwing) keeps credit spent.
  {
    const { roster, log } = JSON.parse(
      Deno.readTextFileSync("tests/vectors/fed0.json"),
    );
    const e = (i: number) => log[i].envelope;
    const be = new MemoryBackend();
    be.settle = 120_000;
    const at = (i: number) => new Date(Date.UTC(2020, 11, 20, 0, 0, 0, i));
    for (const [idx, n] of [15, 63, 64, 65].entries()) {
      await admit(be, roster, e(n), at(idx));
    }
    const origPut = be.put.bind(be);
    const origGet = be.get.bind(be);
    let lost = false;
    let lagged = false;
    be.put = async (k: string, v: string) => {
      await origPut(k, v);
      if (!lost && k.startsWith("fed:log:")) {
        lost = true;
        lagged = true;
        throw new Error("append committed but ack lost");
      }
    };
    be.get = (k: string) =>
      lagged && k.startsWith("fed:log:") ? Promise.resolve(null) : origGet(k);
    try {
      await admit(be, roster, e(73), at(130_000));
    } catch { /* recovered */ }
    be.put = origPut;
    be.get = origGet;
    const j = await admit(be, roster, e(75), at(130_001));
    const stored = [...be.map.keys()].filter((k) => k.startsWith("fed:log:"))
      .sort().map((k) => JSON.parse(be.map.get(k)!));
    const r = await replay(roster, stored);
    check(
      "REQ-UNCERTAIN-PUT",
      !j.ok && r.rejected.length === 0,
      JSON.stringify({ hub: j.ok, rej: r.rejected }),
    );
  }

  // Codex #37 F4: extra signed `ask` field with non-string object must not break replay.
  {
    const op = await keyPairFromSeed("11".repeat(32));
    const roster = {
      v: "myc.fed/0",
      operators: [{ key: op.pub, name: "operator", since: "2026-01-01" }],
    };
    const env = await sign(op, "ask", {
      prompt: "example",
      to: [],
      seed: 1,
      ask: { toString: "example" },
    }, "2026-12-01T00:00:00Z");
    const adm = await admit(new MemoryBackend(), roster, env);
    let ok = false;
    let info = "";
    try {
      const r = await replay(roster, [env]);
      ok = adm.ok && r.admitted.length === 1 && r.rejected.length === 0;
      info = JSON.stringify(r.rejected);
    } catch (err) {
      info = String(err);
    }
    check("CREDIT-EXTRA-ASK", ok, info);
  }

  // Codex #37 F1: non-exclusive backend crossing midnight must not advance ledger past in-flight append.
  {
    const { roster, log } = JSON.parse(
      Deno.readTextFileSync("tests/vectors/fed0.json"),
    );
    const e = (i: number) => log[i].envelope;
    const base = new MemoryBackend();
    const be: Backend = {
      get settle() {
        return base.settle;
      },
      get: (k) => base.get(k),
      put: (k, v) => base.put(k, v),
      list: (p, c, l) => base.list(p, c, l),
      takeChallenge: (f, d, look) => base.takeChallenge(f, d, look),
      takeCredit: (f, id, er, sp) => base.takeCredit(f, id, er, sp),
      releaseCredit: (f, id) => base.releaseCredit(f, id),
    };
    const at = (i: number) => new Date(Date.UTC(2020, 11, 20, 0, 0, 0, i - 6));
    await admit(be, roster, e(15), at(0));
    await admit(be, roster, e(16), at(1));
    const ready = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const slow = admit(be, roster, e(27), at(2), async () => {
      ready.resolve();
      await release.promise;
      return null;
    });
    await ready.promise;
    await admit(be, roster, e(17), at(3));
    await admit(be, roster, e(18), at(4));
    await admit(be, roster, e(28), at(5));
    await creditLedger(be, at(6));
    release.resolve();
    await slow;
    const j = await admit(be, roster, e(73), at(7));
    const stored = [...base.map.keys()].filter((k) => k.startsWith("fed:log:"))
      .sort().map((k) => JSON.parse(base.map.get(k)!));
    const r = await replay(roster, stored);
    check(
      "CREDIT-INFLIGHT-DAY",
      !j.ok && r.rejected.length === 0,
      JSON.stringify({ hub: j.ok, rej: r.rejected }),
    );
  }

  // Codex #37 F5: safe integers outside int32 must round-trip; invalid/empty seeds throw.
  {
    const big = 4294967297;
    let badThrew = false;
    let emptyThrew = false;
    try {
      parseRequestSeed("abc");
    } catch {
      badThrew = true;
    }
    try {
      parseRequestSeed(undefined, true);
    } catch {
      emptyThrew = true;
    }
    check(
      "REQ-SAFE-SEED",
      parseRequestSeed(undefined) === 42 &&
        parseRequestSeed(String(big)) === big &&
        badThrew && emptyThrew,
      JSON.stringify({ badThrew, emptyThrew }),
    );
  }
}

Deno.test("myc.fed/0 conformance", async () => {
  await cases();
  if (failures.length) throw new Error(`FAIL ${failures.join(" ")}`);
});
