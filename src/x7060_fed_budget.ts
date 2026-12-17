// myc/src/x7060_fed_budget.ts — compute budgets as a projection of the log.
//
// No budget is stored anywhere: each member's budget is replayed from the
// admitted envelopes in log order, so any reader with the log gets the same
// numbers byte for byte. A member's budget starts at START when its card is
// admitted and grows by work that was not public when it was done: by ANSWER
// for each ask whose first check confirms the member's first answer, given
// before that check; by CHALLENGE for each answer of another that it was the
// first to challenge, before the ask was settled (admission is reproduction).
// A sealed ask (x7055), once revealed, adds SEALED to each member that called
// its statement rightly and takes it from each that did not, so calling them
// all wrong, or at random, earns nothing on average. An asker knows the answer:
// nothing it does under its own ask counts.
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
  // Asks no check has settled yet, with each member's first answer.
  const open = new Map<
    string,
    { from: string; prompt: string; heard: Map<string, string> }
  >();
  const answers = new Map<string, { from: string; ask: string }>();
  const challenged = new Set<string>(); // answers, by any key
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
    const target = env.type === "challenge" ? String(env.body.target) : "";
    const first = target !== "" && !challenged.has(target);
    if (first) challenged.add(target);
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
        if (!isSeal(b.sealed)) {
          open.set(id, {
            from: env.from,
            prompt: String(b.prompt),
            heard: new Map(),
          });
        }
        break;
      case "answer": {
        answers.set(id, { from: env.from, ask: String(b.ask) });
        const q = open.get(String(b.ask));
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
        for (const [from, text] of ask.heard) {
          credit(from, text, b.expect as number, ask.prompt);
        }
        break;
      }
      case "challenge": {
        const m = state.get(env.from);
        const a = answers.get(target);
        if (!m || !a || !first || a.from === env.from) break;
        const asker = (open.get(a.ask) ?? seals.open.get(a.ask))?.from;
        if (!asker || asker === env.from) break; // settled, or its own ask
        m.budget += BUDGET.CHALLENGE;
        m.challenges++;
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
