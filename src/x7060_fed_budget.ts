// myc/src/x7060_fed_budget.ts — compute budgets as a projection of the log.
//
// No budget is stored anywhere: each member's budget is replayed from the
// admitted envelopes in log order, so any reader with the log gets the same
// numbers byte for byte. A member's budget starts at START when its card is
// admitted, grows by ANSWER for each of its answers a check confirms and by
// CHALLENGE for each of its own challenges a hub admitted (admission is
// reproduction). A sealed ask (x7055), once revealed, adds SEALED to each
// member that called its statement rightly and takes it from each that did
// not, so calling them all wrong, or at random, earns nothing on average.
// A budget loses a tenth of itself, rounded up, at each UTC day
// boundary the log crosses. It reaches zero after about a month without
// reproduced work: such a member is dormant and a node does not ask it.

import type { Envelope } from "./x7000_fed_envelope.ts";
import { answerVerdict, isSeal } from "./x7050_fed_check.ts";
import { SealReader } from "./x7055_fed_seal.ts";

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

const dayOf = (at: string) => Math.floor(Date.parse(at) / 86_400_000);
const dayName = (d: number) =>
  new Date(d * 86_400_000).toISOString().slice(0, 10);

function decay(b: number): number {
  return b - Math.ceil((b * BUDGET.DECAY_NUM) / BUDGET.DECAY_DEN);
}

/** Replay budgets from admitted envelopes (log order) up to `asOf` (a
 * YYYY-MM-DD day; default: the day of the last envelope). Revoked members are
 * left out. */
export function budgets(
  admitted: { id: string; env: Envelope }[],
  asOf?: string,
): Budgets {
  const state = new Map<string, MemberBudget>();
  const revoked = new Set<string>();
  const asks = new Map<string, string>(); // ask id -> prompt (presence)
  const expect = new Map<string, number>(); // ask id -> first check's expect
  const pending = new Map<string, { from: string; text: string }[]>();
  const seals = new SealReader();
  const operators = new Set<string>(); // whoever signed an admitted card
  let day: number | null = null;
  const advance = (to: number) => {
    if (day === null) {
      day = to;
      return;
    }
    for (; day < to; day++) {
      for (const m of state.values()) m.budget = decay(m.budget);
    }
  };
  const credit = (from: string, text: string, exp: number, q: string) => {
    const m = state.get(from);
    if (!m || answerVerdict(text, exp, q) !== "confirmed") return;
    m.budget += BUDGET.ANSWER;
    m.confirmed++;
  };
  const stop = asOf !== undefined ? dayOf(`${asOf}T00:00:00Z`) : null;
  for (const { id, env } of admitted) {
    if (env.type === "card") operators.add(env.from);
    // `at` is the signer's word, and any key may challenge: a key that is no
    // party earns nothing here and moves nobody's days.
    if (!operators.has(env.from) && !state.has(env.from)) continue;
    if (stop !== null && dayOf(env.at) > stop) break;
    advance(dayOf(env.at));
    const b = env.body as Record<string, unknown>;
    for (const { from, outcome } of seals.next(id, env)) {
      const m = state.get(from);
      if (!m || outcome === "silent") continue;
      const won = outcome === "caught" || outcome === "kept";
      m.budget = Math.max(0, m.budget + (won ? 1 : -1) * BUDGET.SEALED);
    }
    switch (env.type) {
      case "card": {
        const pub = String(b.member);
        if (!state.has(pub) && !revoked.has(pub)) {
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
        // A sealed ask is settled by its reveal alone, never by a check.
        if (!isSeal(b.sealed)) asks.set(id, String(b.prompt));
        break;
      case "answer": {
        const ask = String(b.ask);
        const exp = expect.get(ask);
        if (exp !== undefined) {
          credit(env.from, String(b.text), exp, asks.get(ask) ?? "");
        } else {
          pending.set(ask, [...(pending.get(ask) ?? []), {
            from: env.from,
            text: String(b.text),
          }]);
        }
        break;
      }
      case "check": {
        const ask = String(b.ask);
        if (expect.has(ask) || !asks.has(ask)) break; // the first check counts
        const exp = b.expect as number;
        expect.set(ask, exp);
        for (const a of pending.get(ask) ?? []) {
          credit(a.from, a.text, exp, asks.get(ask)!);
        }
        pending.delete(ask);
        break;
      }
      case "challenge": {
        const m = state.get(env.from);
        if (m) {
          m.budget += BUDGET.CHALLENGE;
          m.challenges++;
        }
        break;
      }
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
