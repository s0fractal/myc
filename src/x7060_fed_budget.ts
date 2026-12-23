// myc/src/x7060_fed_budget.ts — compute budgets as a projection of the log.
//
// No budget is stored anywhere: each member's budget is replayed from the
// admitted envelopes in log order, so any reader with the log gets the same
// numbers byte for byte. A member's budget starts at START when its card is
// admitted and grows by work that was not public when it was done: by ANSWER
// for each ask whose first check confirms the member's first answer, given
// before that check; by CHALLENGE for each wrong answer of another that it was
// the first to refute, before the ask was settled. Admission shows only that
// a challenge's program gives its number: `439 * 31` stands in a question that
// asks for `439 * 31 + 425`. So a challenge is paid when the asker settles the
// ask with that same number and it refutes the answer. Only a program that
// fails a test of its question needs no number of the asker's: it pays at once.
// A sealed ask (x7055), once revealed, adds SEALED to each member that called
// its statement rightly and takes it from each that did not, so calling them
// all wrong, or at random, earns nothing on average. An asker knows the answer:
// nothing it does under its own ask counts.
// A budget loses a tenth of itself, rounded up, at each UTC day
// boundary the log crosses. It reaches zero after about a month without
// reproduced work: such a member is dormant and a node does not ask it.

import type { Envelope } from "./x7000_fed_envelope.ts";
import { answerVerdict, isSeal } from "./x7050_fed_check.ts";
import { outcomeOf, SealReader } from "./x7055_fed_seal.ts";

export const BUDGET = {
  START: 100,
  ANSWER: 10,
  CHALLENGE: 10,
  SEALED: 10,
  /** Each day a budget loses ceil(budget * DECAY_NUM / DECAY_DEN). */
  DECAY_NUM: 1,
  DECAY_DEN: 10,
} as const;

export interface MemberBudget {
  name: string;
  budget: number;
  dormant: boolean;
  confirmed: number;
  challenges: number;
}

export interface Budgets {
  /** The UTC day (YYYY-MM-DD) the budgets are taken at. */
  as_of: string;
  members: Record<string, MemberBudget>;
}

export const dayOf = (at: string) => Math.floor(Date.parse(at) / 86_400_000);
const dayName = (d: number) =>
  new Date(d * 86_400_000).toISOString().slice(0, 10);

export function decay(b: number): number {
  return b - Math.ceil((b * BUDGET.DECAY_NUM) / BUDGET.DECAY_DEN);
}

/** The kinds of question a member can tell right from wrong: the four ops of
 * a check, and sealed statements that were right and that were wrong. */
export type Klass = "count" | "arith" | "run" | "test" | "right" | "wrong";

/** What another projection of the same replay sees (x7065). It is called as
 * the log is read; `state` is the members then, and is not to be changed. */
export interface Watch {
  /** What a day takes of a budget; by default a tenth, rounded up. */
  decay?(budget: number): number;
  /** Before an ask is put, with its day's decay taken. */
  ask?(id: string, env: Envelope, state: Map<string, MemberBudget>): void;
  /** `key` was admitted as a member, bound by `operator`. */
  card?(key: string, operator: string): void;
  /** A question of this kind was settled on `day`. */
  settled?(kind: Klass, day: number): void;
  /** A member told one apart (`right`), or took it for the other. */
  told?(key: string, kind: Klass, right: boolean, day: number): void;
}

/** Replay budgets from admitted envelopes (log order) up to `asOf` (a
 * YYYY-MM-DD day; default: the day of the last envelope). Revoked members are
 * left out. */
export function budgets(
  admitted: { id: string; env: Envelope }[],
  asOf?: string,
  watch: Watch = {},
): Budgets {
  const lose = watch.decay ?? decay;
  const state = new Map<string, MemberBudget>();
  const revoked = new Set<string>();
  // Asks no check has settled yet, with each member's first answer.
  const open = new Map<
    string,
    { from: string; prompt: string; heard: Map<string, string> }
  >();
  // Answers a challenge may be paid for: each member's first to another's ask.
  const answers = new Map<
    string,
    { from: string; ask: string; text: string }
  >();
  const spoke = new Set<string>(); // "ask key" of every answer
  const refuted = new Set<string>(); // answers whose refutation is settled
  // Challenges waiting for their ask's number, in log order.
  const waiting = new Map<
    string,
    {
      target: string;
      from: string;
      member: boolean;
      expect: unknown;
      op: Klass;
    }[]
  >();
  const seals = new SealReader();
  const askerOf = (ask: string) => (open.get(ask) ?? seals.open.get(ask))?.from;
  let day: number | null = null;
  const advance = (to: number) => {
    if (day === null) {
      day = to;
      return;
    }
    for (; day < to; day++) {
      for (const m of state.values()) m.budget = lose(m.budget);
    }
  };
  const credit = (
    from: string,
    text: string,
    exp: number,
    q: string,
    op: Klass,
  ) => {
    const m = state.get(from);
    if (!m) return;
    const said = answerVerdict(text, exp, q);
    if (said !== "silent") watch.told?.(from, op, said === "confirmed", day!);
    if (said !== "confirmed") return;
    m.budget += BUDGET.ANSWER;
    m.confirmed++;
  };
  // The first challenge, by any key, that refuted the answer is the one that
  // counts: a key that is no member is paid nothing, and nobody else is.
  const refute = (
    target: string,
    from: string,
    member: boolean,
    op: Klass,
  ) => {
    if (refuted.has(target)) return;
    refuted.add(target);
    const m = state.get(from);
    if (op === "test") watch.settled?.(op, day!);
    if (!m || !member) return;
    watch.told?.(from, op, true, day!);
    m.budget += BUDGET.CHALLENGE;
    m.challenges++;
  };
  /** A challenge counts while its ask is open, of an answer that may be paid
   * for, when neither the asker nor the answer's own member made it. */
  const challenge = (env: Envelope) => {
    const target = String(env.body.target);
    const a = answers.get(target);
    const asker = a && askerOf(a.ask);
    if (a && asker && asker !== env.from && a.from !== env.from) {
      const { op } = env.body.check as { op: Klass };
      const member = state.has(env.from);
      if (op === "test" && open.has(a.ask)) {
        refute(target, env.from, member, op);
      } else {
        const list = waiting.get(a.ask) ?? [];
        waiting.set(a.ask, list);
        const { expect } = env.body;
        list.push({ target, from: env.from, member, expect, op });
      }
    }
  };
  /** The ask is settled by the number `expect`, which `wrong` reads. */
  const settle = (
    ask: string,
    expect: unknown,
    wrong: (text: string) => boolean,
  ) => {
    for (const c of waiting.get(ask) ?? []) {
      if (c.expect === expect && wrong(answers.get(c.target)!.text)) {
        refute(c.target, c.from, c.member, c.op);
      }
    }
    waiting.delete(ask);
  };
  const stop = asOf !== undefined ? dayOf(`${asOf}T00:00:00Z`) : null;
  for (const { id, env } of admitted) {
    // `at` is the signer's word, and any key may challenge: a challenge by a
    // key that is no member earns nothing and moves nobody's days. Every other
    // type was admitted from an operator or a member.
    if (env.type === "challenge" && !state.has(env.from)) {
      challenge(env);
      continue;
    }
    if (stop !== null && dayOf(env.at) > stop) break;
    advance(dayOf(env.at));
    const b = env.body as Record<string, unknown>;
    const opened = env.type === "reveal" && seals.open.has(String(b.ask));
    for (const { from, outcome } of seals.next(id, env)) {
      const m = state.get(from);
      if (!m || outcome === "silent") continue;
      const won = outcome === "caught" || outcome === "kept";
      const wrong = outcome === "caught" || outcome === "missed";
      watch.told?.(from, wrong ? "wrong" : "right", won, day!);
      m.budget = Math.max(0, m.budget + (won ? 1 : -1) * BUDGET.SEALED);
    }
    switch (env.type) {
      case "card": {
        const pub = String(b.member);
        if (!state.has(pub) && !revoked.has(pub)) {
          watch.card?.(pub, env.from);
          state.set(pub, {
            name: String(b.name),
            budget: BUDGET.START,
            dormant: false,
            confirmed: 0,
            challenges: 0,
          });
        }
        break;
      }
      case "revoke":
        revoked.add(String(b.member));
        state.delete(String(b.member));
        break;
      case "ask":
        watch.ask?.(id, env, state);
        // A sealed ask is settled by its reveal alone, never by a check.
        if (!isSeal(b.sealed)) {
          open.set(id, {
            from: env.from,
            prompt: String(b.prompt),
            heard: new Map(),
          });
        }
        break;
      case "answer": {
        const ask = String(b.ask);
        const turn = `${ask} ${env.from}`;
        if (!spoke.has(turn) && askerOf(ask) !== env.from) {
          answers.set(id, { from: env.from, ask, text: String(b.text) });
        }
        spoke.add(turn);
        const q = open.get(ask);
        if (q && q.from !== env.from && !q.heard.has(env.from)) {
          q.heard.set(env.from, String(b.text));
        }
        break;
      }
      case "check": {
        // The first check settles the ask. Its number is public from then on:
        // an answer that comes later, or again, earns nothing.
        const ask = open.get(String(b.ask));
        if (!ask) break;
        open.delete(String(b.ask));
        const { op } = b.check as { op: Klass };
        watch.settled?.(op, day!);
        for (const [from, text] of ask.heard) {
          credit(from, text, b.expect as number, ask.prompt, op);
        }
        settle(
          String(b.ask),
          b.expect,
          (text) =>
            answerVerdict(text, b.expect as number, ask.prompt) === "refuted",
        );
        break;
      }
      case "reveal": {
        const r = b as unknown as { claimed: number; expect: number };
        // `next` above has closed it: a second reveal opens nothing.
        if (opened) {
          watch.settled?.(r.claimed === r.expect ? "right" : "wrong", day!);
        }
        settle(
          String(b.ask),
          r.expect,
          (text) => ["missed", "alarm"].includes(outcomeOf(text, r)),
        );
        break;
      }
      case "challenge":
        challenge(env);
        break;
    }
  }
  const end = stop ?? day;
  if (end !== null) advance(end);
  const members: Record<string, MemberBudget> = {};
  for (const pub of [...state.keys()].sort()) {
    const m = state.get(pub)!;
    members[pub] = { ...m, dormant: m.budget <= 0 };
  }
  return { as_of: end === null ? "" : dayName(end), members };
}
