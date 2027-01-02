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
      if ((await look.get(b.ask))?.type !== "ask") {
        return fail("UNKNOWN_REF", "no ask of this id is admitted");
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
  const look: Lookup = {
    has: (id) => Promise.resolve(ids.has(id)),
    get: (id) => Promise.resolve(ids.get(id) ?? null),
    member: (p) => Promise.resolve(members.get(p) ?? null),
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

/** How far ahead of a hub's clock an envelope may be dated. Budgets read days
 * from `at`, so one date years ahead would put every member to sleep. */
export const AHEAD_MS = 600_000;

/** The challenges one hub admitted on one UTC day: by key, and in `all` those
 * of keys that are no party. At most `allPerDay` keys and the parties, so it
 * is kept as one value. */
export interface DayCount {
  day: string;
  all: number;
  by: Record<string, number>;
}

/** One challenge of `from` on `day`: the refusal, or the count with it added.
 * The limit in all is for keys nobody vouches for: a `party` (an operator or an
 * active member) neither waits for it nor uses it up. A day that began clears the count; a clock that stepped back does not. */
export function countOne(
  had: DayCount | null,
  from: string,
  day: string,
  party = false,
): { refused: string } | { next: DayCount } {
  const c = had && had.day >= day ? had : { day, all: 0, by: {} };
  const mine = Object.hasOwn(c.by, from) ? c.by[from] : 0;
  if (mine >= CHALLENGE_QUOTA.perKeyPerDay) {
    return {
      refused:
        `RATE_LIMITED ${CHALLENGE_QUOTA.perKeyPerDay} challenges a day per key`,
    };
  }
  if (!party && c.all >= CHALLENGE_QUOTA.allPerDay) {
    return {
      refused:
        `RATE_LIMITED ${CHALLENGE_QUOTA.allPerDay} challenges a day by keys of no party`,
    };
  }
  return {
    next: {
      day: c.day,
      all: c.all + (party ? 0 : 1),
      by: { ...c.by, [from]: mine + 1 },
    },
  };
}

export interface Backend {
  /** Takes one of `from`'s challenges of `day`: null, or the refusal. The
   * look and the count are one step, whatever else is being admitted: two
   * steps let a burst of posts past the limit. `look` counts nothing. */
  takeChallenge(
    from: string,
    day: string,
    look?: boolean,
    party?: boolean,
  ): Promise<string | null>;
  get(key: string): Promise<string | null>;
  put(key: string, value: string): Promise<void>;
  /** Runs one admission alone, where several may write the same store. */
  exclusive?<T>(run: () => Promise<T>): Promise<T>;
  /** The last key of the log, where the store can tell it without a delay. */
  newest?(): string | null;
  list(
    prefix: string,
    cursor: string | undefined,
    limit: number,
  ): Promise<{ names: string[]; cursor?: string; complete: boolean }>;
}

/** In-memory backend; the file-backed one persists its map after each put. */
export class MemoryBackend implements Backend {
  constructor(public map: Map<string, string> = new Map()) {}
  get(k: string) {
    return Promise.resolve(this.map.get(k) ?? null);
  }
  put(k: string, v: string) {
    this.map.set(k, v);
    return Promise.resolve();
  }
  #turn: Promise<unknown> = Promise.resolve();
  /** One process still interleaves: a revocation could pass between the
   * judging of its member's answer and the place that answer gets. */
  exclusive<T>(run: () => Promise<T>): Promise<T> {
    const mine = this.#turn.then(run);
    this.#turn = mine.catch(() => {});
    return mine;
  }
  newest() {
    let last: string | null = null;
    for (const k of this.map.keys()) {
      if (k.startsWith(LOG) && (last === null || k > last)) last = k;
    }
    return last;
  }
  async takeChallenge(
    from: string,
    day: string,
    look = false,
    party = false,
  ) {
    // No await between the read and the write, which `put` does first thing.
    const raw = this.map.get(QUOTA);
    const had = raw ? JSON.parse(raw) as DayCount : null;
    const r = countOne(had, from, day, party);
    if ("refused" in r) return r.refused;
    if (!look) await this.put(QUOTA, JSON.stringify(r.next));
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

/** A binding as stored: with the log key of the card or revocation that made
 * it. Bindings stored before 2026-12-23 have none. */
type Bound = MemberState & { log?: string };

/** What an admission rested on: its log keys, and whether one had no place
 * yet in what the store shows here. */
interface Past {
  saw: string[];
  unplaced: boolean;
}

/** The past as `be` holds it; `past` takes the places of all it showed. */
function backendLookup(
  be: Backend,
  past: Past = { saw: [], unplaced: false },
): Lookup {
  const keyOf = async (id: string) => {
    const key = await be.get(`fed:id:${id}`);
    if (key) past.saw.push(key);
    return key;
  };
  return {
    has: async (id) => (await keyOf(id)) !== null,
    get: async (id) => {
      const key = await keyOf(id);
      const raw = key ? await be.get(key) : null;
      return raw ? JSON.parse(raw) as Envelope : null;
    },
    member: async (p) => {
      const raw = await be.get(`fed:member:${p}`);
      if (!raw) return null;
      const { log, ...m } = JSON.parse(raw) as Bound;
      if (log) past.saw.push(log);
      else if (!await keyOf(m.revoked ?? m.card)) past.unplaced = true;
      return m;
    },
  };
}

let seq = 0;
function logKey(at: Date, id: string): string {
  seq = (seq + 1) % 1000;
  return `${LOG}${at.toISOString()}:${String(seq).padStart(3, "0")}:${id}`;
}

export function admit(
  be: Backend,
  roster: Roster,
  e: unknown,
  received = new Date(),
  /** The hub's last word before it stores an admissible one: a refusal. */
  last: () => Promise<string | null> = () => Promise.resolve(null),
  /** Its first word, before the replayer's work. Both are asked in the turn this
   * envelope has the store to itself: what stood before it, a card posted at the
   * same moment too, has been stored by then. */
  first: () => Promise<string | null> = () => Promise.resolve(null),
): Promise<Judgement> {
  const run = async () => {
    const refused = await first();
    if (refused) return { ok: false, problems: [refused] };
    return admitOne(be, roster, e, received, last);
  };
  return be.exclusive ? be.exclusive(run) : run();
}

async function admitOne(
  be: Backend,
  roster: Roster,
  e: unknown,
  received: Date,
  last: () => Promise<string | null>,
): Promise<Judgement> {
  const past: Past = { saw: [], unplaced: false };
  const j = await judge(e, roster, backendLookup(be, past));
  if (!j.ok) return j;
  if (past.unplaced) {
    const why = "NOT_YET the binding has no place in the log here yet; " +
      "send the same envelope again later";
    return { ...j, ok: false, problems: [why] };
  }
  const refused = await last();
  if (refused) return { ...j, ok: false, problems: [refused] };
  // Log keys sort by the hub's receive time; the client's `at` is a claim.
  // Clocks step back and machines differ, so the time only proposes a place:
  // an answer listed before its ask is one every reader would refuse.
  let key = logKey(received, j.id!);
  const after = [be.newest?.() ?? "", ...past.saw].sort().at(-1)!;
  if (key <= after) {
    const at = Date.parse(after.slice(LOG.length, LOG.length + 24));
    key = logKey(new Date(at + 1), j.id!);
  }
  await be.put(key, canonical(e));
  await be.put(`fed:id:${j.id}`, key);
  if (j.member) {
    const bound: Bound = { ...j.member.state, log: key };
    await be.put(`fed:member:${j.member.pub}`, JSON.stringify(bound));
  }
  return j;
}

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "content-type",
};
function json(body: unknown, status = 200): Response {
  return written(JSON.stringify(body, null, 2), status);
}
/** The largest request body read: an envelope of 65536 canonical bytes may be
 * sent with some space around its members, or its letters escaped. */
const MAX_BODY_BYTES = 210_000;
/** The body of `request`, or null once it is longer than `max` bytes: a sender
 * decides how much it sends, the hub how much it holds. */
async function bounded(request: Request, max: number): Promise<string | null> {
  const parts: Uint8Array[] = [];
  let size = 0;
  const reader = request.body?.getReader();
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) {
      await reader.cancel();
      return null;
    }
    parts.push(value);
  }
  return await new Blob(parts as BlobPart[]).text();
}
/** A response of JSON already written. What senders wrote goes out this way, in
 * the bytes stored: indented, an envelope of 4 kB nested two thousand deep made
 * a page of 8 MB, and anyone may have a challenge stored. */
function written(text: string, status = 200): Response {
  return new Response(text + "\n", {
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
    const envelopes: string[] = [];
    for (const name of page.names) {
      const raw = await be.get(name);
      if (raw) envelopes.push(raw);
    }
    const rest = canonical({
      complete: page.complete,
      cursor: page.cursor ?? null,
    });
    return written(
      `{"envelopes":[\n${envelopes.join(",\n")}\n],${rest.slice(1)}`,
    );
  }
  if (path.startsWith("/envelope/") && request.method === "GET") {
    const id = path.slice("/envelope/".length);
    const key = /^[0-9a-f]{64}$/.test(id) ? await be.get(`fed:id:${id}`) : null;
    const raw = key ? await be.get(key) : null;
    return raw ? written(raw) : json({ error: "not found" }, 404);
  }
  if (path === "/member" && request.method === "GET") {
    const p = url.searchParams.get("key") ?? "";
    const m = await backendLookup(be).member(p);
    return m ? json(m) : json({ error: "not a member" }, 404);
  }
  if (path === "/envelopes" && request.method === "POST") {
    const text = await bounded(request, MAX_BODY_BYTES);
    if (text === null) {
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
    // Whether the hub's limit in all holds the sender: read when it is asked, a
    // card may have been admitted since the request came.
    const party = async () => {
      const m = await backendLookup(be).member(env.from);
      return roster.operators.some((o) => o.key === env.from) ||
        (m !== null && !m.revoked);
    };
    const ahead = Date.parse(env.at) > now.getTime() + AHEAD_MS
      ? `AHEAD dated ${env.at}, and it is ${now.toISOString()} here`
      : null;
    const take = async (look: boolean) =>
      challenge
        ? await be.takeChallenge(env.from, day, look, await party())
        : null;
    // The look spares the replayer's work. An envelope dated ahead is refused
    // for that whatever the count: sent again once the clock is there, it may
    // find room, and a sender told of the limit alone would not know to wait.
    const first = async () => {
      const limited = await take(true);
      return limited ? ahead ?? limited : null;
    };
    const last = async () => ahead ?? await take(false);
    const j = await admit(be, roster, parsed, now, last, first);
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
