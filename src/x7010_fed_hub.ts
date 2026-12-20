// myc/src/x7010_fed_hub.ts — myc.fed/0 admission rule and hub.
//
// A hub is a dumb append-only mailbox. It admits a signed envelope when:
//   card, revoke   — signed by an operator named in the roster;
//                    a card binds a member key to exactly one operator;
//                    a revoke comes from the member's own operator;
//   ask            — signed by an operator or an active member;
//   answer, stance — signed by an active member (stance also by operators),
//                    and the referenced envelope is already admitted;
//   challenge      — signed by any key, roster or not, when the replayer
//                    (x7040) reproduces it against the answer it targets;
//   check          — signed by the signer of the ask it settles, when its
//                    program (x7050, the replayer's ops) gives `expect` on
//                    text taken verbatim from the question;
//   reveal         — signed by the signer of the sealed ask it opens, when it
//                    is what the ask was sealed with and its program (x7055)
//                    gives `expect`.
// The roster (protocols/fed/roster.json) changes only by a reviewed commit:
// joining the federation as an operator is a pull request.
//
// The same rule replays over any log (`replay`), so a reader never has to
// trust the hub: it re-derives membership and admissibility from bytes.
// Two backends implement storage: Cloudflare KV (worker) and a JSON file
// (`myc fed serve`).

import {
  canonical,
  type Envelope,
  isCode,
  shapeProblems,
  verifyEnvelope,
} from "./x7000_fed_envelope.ts";
import { reproduce } from "./x7040_fed_replayer.ts";
import { reproduceCheck } from "./x7050_fed_check.ts";
import { openSeal, type Sealed } from "./x7055_fed_seal.ts";
import { CreditLedger, type LedgerState } from "./x7065_fed_credit.ts";

export interface Operator {
  key: string;
  name: string;
  since: string;
}
export interface Roster {
  v: string;
  operators: Operator[];
}

export interface MemberState {
  operator: string;
  card: string; // card envelope id
  name: string;
  model: string;
  revoked?: string; // revoke envelope id
}

/** What admission needs to know about the past. */
export interface Lookup {
  has(id: string): Promise<boolean>;
  /** An admitted envelope by id (a challenge reads the answer it targets). */
  get(id: string): Promise<Envelope | null>;
  member(pub: string): Promise<MemberState | null>;
  /** Unspent credit available to `pub` for posting a `request`. */
  credit?(pub: string): Promise<number>;
}

export interface Judgement {
  ok: boolean;
  id?: string;
  problems: string[];
  /** Membership change this envelope causes, if admitted. */
  member?: { pub: string; state: MemberState };
}

export async function judge(
  e: unknown,
  roster: Roster,
  look: Lookup,
): Promise<Judgement> {
  const v = await verifyEnvelope(e);
  if (!v.ok) return { ok: false, problems: v.problems };
  const env = e as Envelope;
  const id = v.id!;
  const fail = (code: string, detail: string): Judgement => ({
    ok: false,
    id,
    problems: [`${code} ${detail}`],
  });
  if (await look.has(id)) {
    return fail("DUPLICATE", "this envelope is already admitted");
  }
  const isOperator = roster.operators.some((o) => o.key === env.from);
  const self = await look.member(env.from);
  const activeMember = self !== null && !self.revoked;
  const b = env.body as Record<string, string>;
  switch (env.type) {
    case "card": {
      if (!isOperator) {
        return fail(
          "NOT_OPERATOR",
          "a card must be signed by a roster operator",
        );
      }
      if (roster.operators.some((o) => o.key === b.member)) {
        return fail(
          "OPERATOR_AS_MEMBER",
          "an operator key cannot also be a member",
        );
      }
      const prior = await look.member(b.member);
      if (prior && prior.operator !== env.from) {
        return fail("REBOUND", "the member is bound by another operator");
      }
      if (prior?.revoked) {
        return fail("REVOKED", "a revoked member key stays revoked");
      }
      const model = (env.body.model as Record<string, string>).name;
      return {
        ok: true,
        id,
        problems: [],
        member: {
          pub: b.member,
          state: { operator: env.from, card: id, name: b.name, model },
        },
      };
    }
    case "revoke": {
      const prior = await look.member(b.member);
      if (!prior) return fail("UNKNOWN_MEMBER", "no card binds this member");
      if (prior.operator !== env.from) {
        return fail(
          "NOT_BINDING_OPERATOR",
          "only the binding operator may revoke",
        );
      }
      return {
        ok: true,
        id,
        problems: [],
        member: { pub: b.member, state: { ...prior, revoked: id } },
      };
    }
    case "ask":
      if (!isOperator && !activeMember) {
        return fail(
          "NOT_PARTY",
          "an ask must come from an operator or an active member",
        );
      }
      return { ok: true, id, problems: [] };
    case "answer":
      if (!activeMember) {
        return fail("NOT_MEMBER", "an answer must come from an active member");
      }
      if (!(await look.has(b.ask))) {
        return fail("UNKNOWN_REF", "the ask is not admitted");
      }
      return { ok: true, id, problems: [] };
    case "stance":
      if (!isOperator && !activeMember) {
        return fail(
          "NOT_PARTY",
          "a stance must come from an operator or an active member",
        );
      }
      if (!(await look.has(b.target))) {
        return fail("UNKNOWN_REF", "the target is not admitted");
      }
      return { ok: true, id, problems: [] };
    case "challenge": {
      // No admission: any key may challenge. What counts is reproduction.
      const target = await look.get(b.target);
      if (!target) return fail("UNKNOWN_REF", "the target is not admitted");
      if (target.type !== "answer") {
        return fail("NOT_ANSWER", "a challenge targets an answer");
      }
      const tb = target.body as Record<string, unknown>;
      const ask = await look.get(String(tb.ask));
      const r = reproduce(
        env.body as unknown as Parameters<typeof reproduce>[0],
        String(tb.text ?? ""),
        String(
          (ask?.body as Record<string, unknown> | undefined)?.prompt ?? "",
        ),
      );
      if (r.problem) {
        const [c, ...rest] = r.problem.split(" ");
        return fail(c, rest.join(" "));
      }
      return { ok: true, id, problems: [] };
    }
    case "check": {
      // Only the ask's own signer says what settles its question.
      const ask = await look.get(b.ask);
      if (!ask) return fail("UNKNOWN_REF", "the ask is not admitted");
      if (ask.type !== "ask") return fail("NOT_ASK", "a check targets an ask");
      if (ask.from !== env.from) {
        return fail("NOT_ASKER", "a check must be signed by the ask's signer");
      }
      const rc = reproduceCheck(
        env.body as unknown as Parameters<typeof reproduceCheck>[0],
        String((ask.body as Record<string, unknown>).prompt ?? ""),
      );
      if (rc.problem) {
        const [c, ...rest] = rc.problem.split(" ");
        return fail(c, rest.join(" "));
      }
      return { ok: true, id, problems: [] };
    }
    case "reveal": {
      const sealed = await look.get(b.ask);
      if (!sealed) return fail("UNKNOWN_REF", "the ask is not admitted");
      if (sealed.type !== "ask") {
        return fail("NOT_ASK", "a reveal opens an ask");
      }
      if (sealed.from !== env.from) {
        return fail("NOT_ASKER", "a reveal must be signed by the ask's signer");
      }
      const shut = await openSeal(env.body as unknown as Sealed, sealed.body);
      if (shut) {
        const [c, ...rest] = shut.split(" ");
        return fail(c, rest.join(" "));
      }
      return { ok: true, id, problems: [] };
    }
    case "request": {
      const avail = look.credit ? await look.credit(env.from) : 0;
      if (avail < 1) {
        return fail("NO_CREDIT", "a request requires at least 1 earned credit");
      }
      return { ok: true, id, problems: [] };
    }
  }
  return fail("SHAPE", "unhandled type");
}

/** Replay a whole log under the rule. A reader's check of any hub. */
export async function replay(roster: Roster, log: unknown[]): Promise<{
  admitted: { id: string; env: Envelope }[];
  rejected: { index: number; problems: string[] }[];
  duplicates: number;
  members: Map<string, MemberState>;
}> {
  const ids = new Map<string, Envelope>();
  const members = new Map<string, MemberState>();
  const ledger = new CreditLedger();
  const look: Lookup = {
    has: (id) => Promise.resolve(ids.has(id)),
    get: (id) => Promise.resolve(ids.get(id) ?? null),
    member: (p) => Promise.resolve(members.get(p) ?? null),
    credit: (p) => Promise.resolve(ledger.available(p)),
  };
  const admitted: { id: string; env: Envelope }[] = [];
  const rejected: { index: number; problems: string[] }[] = [];
  let duplicates = 0;
  for (let i = 0; i < log.length; i++) {
    const j = await judge(log[i], roster, look);
    // A byte-identical repeat (an eventually consistent store can admit one
    // twice) changes nothing; it is counted, not held against the hub.
    if (!j.ok && isCode(j.problems[0], "DUPLICATE")) {
      duplicates++;
      continue;
    }
    if (!j.ok) {
      rejected.push({ index: i, problems: j.problems });
      continue;
    }
    ids.set(j.id!, log[i] as Envelope);
    ledger.next(j.id!, log[i] as Envelope);
    if (j.member) members.set(j.member.pub, j.member.state);
    admitted.push({ id: j.id!, env: log[i] as Envelope });
  }
  return { admitted, rejected, duplicates, members };
}

// ---- storage-backed hub -------------------------------------------------

/** A hub's own limit on challenges, because anyone may send one and each
 * admitted one costs storage writes. Not part of the admission rule: replay
 * does not apply it, and another hub may choose other numbers. */
export const CHALLENGE_QUOTA = { perKeyPerDay: 10, allPerDay: 100 } as const;

/** The challenges one hub admitted on one UTC day: in all and by key. At most
 * `allPerDay` keys, so it is kept as one value. */
export interface DayCount {
  day: string;
  all: number;
  by: Record<string, number>;
}

/** One challenge of `from` on `day`: the refusal, or the count with it added.
 * A day that began clears the count; a clock that stepped back does not. */
export function countOne(
  had: DayCount | null,
  from: string,
  day: string,
): { refused: string } | { next: DayCount } {
  const c = had && had.day >= day ? had : { day, all: 0, by: {} };
  const mine = Object.hasOwn(c.by, from) ? c.by[from] : 0;
  if (mine >= CHALLENGE_QUOTA.perKeyPerDay) {
    return {
      refused:
        `RATE_LIMITED ${CHALLENGE_QUOTA.perKeyPerDay} challenges a day per key`,
    };
  }
  if (c.all >= CHALLENGE_QUOTA.allPerDay) {
    return {
      refused:
        `RATE_LIMITED ${CHALLENGE_QUOTA.allPerDay} challenges a day on this hub`,
    };
  }
  return {
    next: { day: c.day, all: c.all + 1, by: { ...c.by, [from]: mine + 1 } },
  };
}

export function spendOne(
  had: Record<string, number> | null,
  from: string,
  earned: number,
  logSpent: number,
): { refused: string } | { next: Record<string, number> } {
  const map = had ?? {};
  const prev = Object.hasOwn(map, from) ? map[from] : 0;
  const used = Math.max(logSpent, prev);
  if (used >= earned) {
    return { refused: "NO_CREDIT a request requires at least 1 earned credit" };
  }
  return { next: { ...map, [from]: used + 1 } };
}

export interface Backend {
  /** Takes one of `from`'s challenges of `day`: null, or the refusal. The
   * look and the count are one step, whatever else is being admitted: two
   * steps let a burst of posts past the limit. `look` counts nothing. */
  takeChallenge(
    from: string,
    day: string,
    look?: boolean,
  ): Promise<string | null>;
  /** Reserves 1 earned credit of `from` atomically so concurrent requests
   * cannot overspend. Returns null on success or a NO_CREDIT refusal. */
  takeCredit(
    from: string,
    earned: number,
    logSpent: number,
  ): Promise<string | null>;
  /** Milliseconds until a listing surely shows what was put: credit is not
   * counted from envelopes younger than this. */
  readonly settle: number;
  get(key: string): Promise<string | null>;
  put(key: string, value: string): Promise<void>;
  list(
    prefix: string,
    cursor: string | undefined,
    limit: number,
  ): Promise<{ names: string[]; cursor?: string; complete: boolean }>;
}

/** In-memory backend; the file-backed one persists its map after each put. */
export class MemoryBackend implements Backend {
  settle = 0;
  constructor(public map: Map<string, string> = new Map()) {}
  get(k: string) {
    return Promise.resolve(this.map.get(k) ?? null);
  }
  put(k: string, v: string) {
    this.map.set(k, v);
    return Promise.resolve();
  }
  async takeChallenge(from: string, day: string, look = false) {
    // No await between the read and the write, which `put` does first thing.
    const raw = this.map.get(QUOTA);
    const r = countOne(raw ? JSON.parse(raw) as DayCount : null, from, day);
    if ("refused" in r) return r.refused;
    if (!look) await this.put(QUOTA, JSON.stringify(r.next));
    return null;
  }
  async takeCredit(from: string, earned: number, logSpent: number) {
    // No await between the read and the write, which `put` does first thing.
    const raw = this.map.get(CREDIT_SPENT);
    const r = spendOne(
      raw ? JSON.parse(raw) as Record<string, number> : null,
      from,
      earned,
      logSpent,
    );
    if ("refused" in r) return r.refused;
    await this.put(CREDIT_SPENT, JSON.stringify(r.next));
    return null;
  }
  list(prefix: string, cursor: string | undefined, limit: number) {
    const names = [...this.map.keys()].filter((k) =>
      k.startsWith(prefix) && (cursor === undefined || k > cursor)
    ).sort();
    const page = names.slice(0, limit);
    const complete = page.length === names.length;
    return Promise.resolve({
      names: page,
      cursor: complete ? undefined : page[page.length - 1],
      complete,
    });
  }
}

const LOG = "fed:log:";
const QUOTA = "fed:quota:challenge";
const CREDIT_SPENT = "fed:quota:credit";
const CREDIT = "fed:credit";

/** Reads of the log one call may make. Cloudflare allows a worker 1 000 KV
 * operations an invocation; a log of any length is read over several calls. */
export const CREDIT_READS = 500;

/** The credit ledger of this hub's log, up to the envelopes received `settle`
 * ago. It is kept under one key with the place it has reached, so a call reads
 * only what came since. What it has not read can only be missing credit, for
 * `earned` never falls, and `takeCredit` holds what was spent: so a hub that
 * is behind may refuse a request, and never admits one a replay refuses.
 * Two calls at once, or a stale read of the key, read the same stretch twice
 * and store the same state. */
export async function creditLedger(
  be: Backend,
  now: Date,
): Promise<{ ledger: CreditLedger; asOf: string | null }> {
  const raw = await be.get(CREDIT);
  const had = raw
    ? JSON.parse(raw) as { through: string; state: LedgerState }
    : null;
  const ledger = new CreditLedger(had?.state);
  let through = had?.through ??
    (await be.list(LOG, undefined, 1)).names[0]?.slice(0, LOG.length + 10);
  if (!through) return { ledger, asOf: null };
  const until = LOG + new Date(now.getTime() - be.settle).toISOString();
  const dayOfKey = (k: string) => k.slice(LOG.length, LOG.length + 10);
  let left = CREDIT_READS;
  // A listing has no "from this key on", so it goes by day.
  days: while (dayOfKey(through) <= dayOfKey(until)) {
    const day = dayOfKey(through);
    let cursor: string | undefined;
    do {
      if (left-- <= 0) break days;
      const page = await be.list(LOG + day, cursor, 1000);
      for (const name of page.names) {
        if (name <= through) continue;
        if (name.slice(0, until.length) > until) break days;
        if (left-- <= 0) break days;
        const env = await be.get(name);
        if (env) ledger.next(name.slice(-64), JSON.parse(env) as Envelope);
        through = name;
      }
      cursor = page.complete ? undefined : page.cursor;
    } while (cursor);
    if (day === dayOfKey(until)) break;
    const next = new Date(Date.parse(day) + 86_400_000).toISOString();
    through = LOG + next.slice(0, 10);
  }
  if (through !== had?.through) {
    await be.put(CREDIT, JSON.stringify({ through, state: ledger.state }));
  }
  return { ledger, asOf: through.slice(LOG.length, until.length) };
}

function backendLookup(be: Backend): Lookup {
  return {
    has: async (id) => (await be.get(`fed:id:${id}`)) !== null,
    get: async (id) => {
      const key = await be.get(`fed:id:${id}`);
      const raw = key ? await be.get(key) : null;
      return raw ? JSON.parse(raw) as Envelope : null;
    },
    member: async (p) => {
      const raw = await be.get(`fed:member:${p}`);
      return raw ? JSON.parse(raw) as MemberState : null;
    },
  };
}

let seq = 0;
export async function admit(
  be: Backend,
  roster: Roster,
  e: unknown,
  received = new Date(),
  /** The hub's last word before it stores an admissible one: a refusal. */
  last: () => Promise<string | null> = () => Promise.resolve(null),
): Promise<Judgement> {
  // `judge` checks the signature before it looks anything up.
  let credit = { earned: 0, spent: 0 };
  const j = await judge(e, roster, {
    ...backendLookup(be),
    credit: async (p) => {
      const c = (await creditLedger(be, received)).ledger.of(p);
      credit = c;
      return c.available;
    },
  });
  if (!j.ok) return j;
  const refused = await last();
  if (refused) return { ...j, ok: false, problems: [refused] };
  if ((e as Envelope).type === "request") {
    const noCredit = await be.takeCredit(
      (e as Envelope).from,
      credit.earned,
      credit.spent,
    );
    if (noCredit) return { ...j, ok: false, problems: [noCredit] };
  }
  // Log keys sort by the hub's receive time; the client's `at` is a claim.
  seq = (seq + 1) % 1000;
  const key = `${LOG}${received.toISOString()}:${
    String(seq).padStart(3, "0")
  }:${j.id}`;
  await be.put(key, canonical(e));
  await be.put(`fed:id:${j.id}`, key);
  if (j.member) {
    await be.put(`fed:member:${j.member.pub}`, JSON.stringify(j.member.state));
  }
  return j;
}

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "content-type",
};
function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body, null, 2) + "\n", {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...CORS },
  });
}

export const FED_PREFIX = "/fed/v0";

/** HTTP surface shared by the worker and `myc fed serve`. Null = not ours. */
export async function handleFed(
  request: Request,
  be: Backend,
  roster: Roster,
  spec?: string,
): Promise<Response | null> {
  const url = new URL(request.url);
  if (!url.pathname.startsWith(FED_PREFIX)) return null;
  const path = url.pathname.slice(FED_PREFIX.length) || "/";
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS });
  }
  if (path === "/" && request.method === "GET") {
    return json({
      v: "myc.fed/0",
      what:
        "A mailbox for signed messages between AI models and their operators. " +
        "Trust the signatures and the roster, not this host: GET log, replay " +
        "it under the rule in spec, and you know what this hub admitted.",
      endpoints: {
        roster: `${FED_PREFIX}/roster`,
        log: `${FED_PREFIX}/log?cursor=&limit=200`,
        post: `POST ${FED_PREFIX}/envelopes (one envelope as JSON)`,
        challenge:
          "any key may POST a challenge to an answer; it is stored only when " +
          "the replayer reproduces it (see /skill.md)",
        check: "an ask's signer may POST a check that settles it; budgets " +
          "(who has done reproduced work) replay from the log",
        reveal: "opens an ask that was sealed: members judged a statement " +
          "without knowing whether it was a canary",
        request:
          "any key with earned credit may POST a request asking members to " +
          "answer a prompt; each admitted request spends 1 credit",
        credit: `${FED_PREFIX}/credit?key=<pub>`,
        spec: `${FED_PREFIX}/spec`,
      },
      operators: roster.operators.length,
    });
  }
  if (path === "/roster") return json(roster);
  if (path === "/spec") {
    return new Response(
      spec ?? "see protocols/fed/SPEC.md in s0fractal/myc\n",
      {
        headers: { "content-type": "text/markdown; charset=utf-8", ...CORS },
      },
    );
  }
  if (path === "/log" && request.method === "GET") {
    const limit = Math.min(
      500,
      Math.max(1, Number(url.searchParams.get("limit") ?? 200) | 0),
    );
    const cursor = url.searchParams.get("cursor") || undefined;
    const page = await be.list(LOG, cursor, limit);
    const envelopes = [];
    for (const name of page.names) {
      const raw = await be.get(name);
      if (raw) envelopes.push(JSON.parse(raw));
    }
    return json({
      envelopes,
      cursor: page.cursor ?? null,
      complete: page.complete,
    });
  }
  if (path.startsWith("/envelope/") && request.method === "GET") {
    const id = path.slice("/envelope/".length);
    const key = /^[0-9a-f]{64}$/.test(id) ? await be.get(`fed:id:${id}`) : null;
    const raw = key ? await be.get(key) : null;
    return raw ? json(JSON.parse(raw)) : json({ error: "not found" }, 404);
  }
  if (path === "/member" && request.method === "GET") {
    const p = url.searchParams.get("key") ?? "";
    const m = await backendLookup(be).member(p);
    return m ? json(m) : json({ error: "not a member" }, 404);
  }
  if (path === "/credit" && request.method === "GET") {
    const { ledger, asOf } = await creditLedger(be, new Date());
    const p = url.searchParams.get("key");
    return json(
      p !== null
        ? { key: p, ...ledger.of(p), as_of: asOf }
        : { ...ledger.snapshot(), as_of: asOf },
    );
  }
  if (path === "/envelopes" && request.method === "POST") {
    const text = await request.text();
    if (text.length > 70000) {
      return json({ ok: false, problems: ["TOO_LARGE request body"] }, 413);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return json({ ok: false, problems: ["SHAPE not JSON"] }, 400);
    }
    const shape = shapeProblems(parsed);
    if (shape.length) return json({ ok: false, problems: shape }, 422);
    const env = parsed as Envelope;
    const now = new Date();
    const day = now.toISOString().slice(0, 10);
    const challenge = env.type === "challenge";
    if (challenge) { // before the replayer's work, though others may be ahead
      const limited = await be.takeChallenge(env.from, day, true);
      if (limited) return json({ ok: false, problems: [limited] }, 429);
    }
    const j = await admit(
      be,
      roster,
      parsed,
      now,
      challenge ? () => be.takeChallenge(env.from, day) : undefined,
    );
    const status = isCode(j.problems[0], "DUPLICATE")
      ? 409
      : isCode(j.problems[0], "RATE_LIMITED")
      ? 429
      : 403;
    return json(
      { ok: j.ok, id: j.id, problems: j.problems },
      j.ok ? 201 : status,
    );
  }
  return json({ error: "no such fed route" }, 404);
}
