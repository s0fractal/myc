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

import { type Envelope, isMoment } from "./x7000_fed_envelope.ts";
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

export const BUDGET_RULES = [
  "default",
  "canary-door",
  "floor",
  "equal-operator",
  "sole",
] as const;
export type BudgetRule = typeof BUDGET_RULES[number];

export const BUDGET_FLOOR = 10;

export function parseBudgetRule(name: string): BudgetRule {
  if ((BUDGET_RULES as readonly string[]).includes(name)) {
    return name as BudgetRule;
  }
  throw new Error(
    `UNKNOWN_RULE ${name} (expected one of ${BUDGET_RULES.join(", ")})`,
  );
}

export interface WakeEvent {
  at: string;
  envelope: string;
  member: string;
  name: string;
  /** A canary is a wrong statement (SPEC §5.3): a true one called right is no canary. */
  via: "canary" | "true statement" | "challenge" | "check";
  budget: number;
}

export interface SilencedAsk {
  ask: string;
  at: string;
  sealed: boolean;
  member: string;
  name: string;
}

/** A sealed ask that waited for a dormant member: the day it was asked and the
 * last day it could be put, which its reveal or the member's revocation sets. */
export interface DoorAsk extends SilencedAsk {
  day: number;
  until: number | null;
}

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

/** The number of a day somebody names, YYYY-MM-DD: 30 February is no day, and
 * read as 2 March it would answer for a day nobody asked about. */
export function dayGiven(day: string): number {
  const at = `${day}T00:00:00Z`;
  if (!isMoment(at)) {
    throw new Error(
      `INVALID_DAY ${day} (expected a day that exists, YYYY-MM-DD)`,
    );
  }
  return dayOf(at);
}
export const dayName = (d: number) =>
  new Date(d * 86_400_000).toISOString().slice(0, 10);

function decayForRule(b: number, rule: BudgetRule): number {
  const drop = Math.ceil((b * BUDGET.DECAY_NUM) / BUDGET.DECAY_DEN);
  if (rule === "floor") {
    return b <= BUDGET_FLOOR ? b : Math.max(BUDGET_FLOOR, b - drop);
  }
  return b - drop;
}

/** A member as the replay holds it. `first` is the name of its first card, which
 * §5.2's budget keeps, for signed records hold its bytes; `name` the newest. */
interface Replayed extends MemberBudget {
  first: string;
  operator: string;
  model: string;
  silentSince: string | null;
}

/** One question a member told apart: a class of question, the day it did, the
 * model its card named then, and for a refutation the answer it refuted. */
export interface Told {
  cls: "count" | "arith" | "run" | "test" | "sealed_right" | "sealed_wrong";
  member: string;
  day: number;
  model: string;
  target?: string;
}

export interface Replay {
  /** How many entries of the log were read before one is past the day asked. */
  read: number;
  asOf: string;
  /** The day of `asOf` as a number, or null where nothing dates the log. */
  end: number | null;
  state: Map<string, Replayed>;
  wakes: WakeEvent[];
  /** Asks admitted while a member was dormant that no pass under the rule has
   * put to it since: it has not come back, and §5.2.3 lets none of them in. */
  silenced: SilencedAsk[];
  /** The sealed ones of others, which §5.2.3 puts a day's share of. */
  door: DoorAsk[];
  /** Those the rule keeps from nobody: the member has come back since, or the
   * ask is its own sealed one, which no node puts to its author. */
  free: SilencedAsk[];
  told: Told[];
  /** The day of every answer, with who gave it. */
  answered: { member: string; day: number }[];
}

const isCheckOp = (op: unknown): op is "count" | "arith" | "run" =>
  op === "count" || op === "arith" || op === "run";

/** Replay admitted envelopes (log order) under a named rule, up to the day `asOf`
 * (YYYY-MM-DD; default: the day of the last envelope). The one reading of who
 * earned what: the budgets, the rules beside them and the witnesses are taken
 * from it. Revoked members are left out. */
export function replayBudgets(
  admitted: { id: string; env: Envelope }[],
  rule: BudgetRule,
  asOf?: string,
): Replay {
  const state = new Map<string, Replayed>();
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
  // "ask key" of every answer, with when the first came and by which model.
  const spoke = new Map<string, { day: number; model: string }>();
  const refuted = new Set<string>(); // answers whose refutation is settled
  type Claim = Told & { member: string; paid: boolean; expect: unknown };
  // Challenges waiting for their ask's number, in log order.
  const waiting = new Map<string, Claim[]>();
  const seals = new SealReader();
  const wakes: WakeEvent[] = [];
  const silenced: SilencedAsk[] = [];
  const door: DoorAsk[] = [];
  const free: SilencedAsk[] = [];
  // A member that is not dormant is put every ask it has not answered, so the
  // ones that waited for it wait no more.
  const freed = <T extends SilencedAsk>(
    from: T[],
    pub: string,
  ): SilencedAsk[] => {
    const out: SilencedAsk[] = [];
    for (let i = from.length; i--;) {
      if (from[i].member !== pub) continue;
      const { ask, at, sealed, member, name } = from.splice(i, 1)[0];
      out.unshift({ ask, at, sealed, member, name });
    }
    return out;
  };
  const told: Told[] = [];
  const answered: { member: string; day: number }[] = [];

  const askerOf = (ask: string) => (open.get(ask) ?? seals.open.get(ask))?.from;

  const isRight = (text: string, exp: number, q: string) =>
    answerVerdict(text, exp, q) === "confirmed";

  /** What an event brings a member when `right` members were right of it. Under
   * `sole` one that others gave as well brings nothing: a member is kept for
   * what would be missed without it. */
  const gainOf = (m: Replayed, step: number, right: number): number =>
    rule === "sole" && right > 1 ? 0 : stepOf(m, step);

  const stepOf = (m: Replayed, step: number): number => {
    if (rule !== "equal-operator") return step;
    let count = 0;
    for (const x of state.values()) {
      if (x.operator === m.operator) count++;
    }
    return Math.max(1, Math.floor(step / count));
  };

  let day: number | null = null;
  const advance = (to: number) => {
    day ??= to;
    for (; day < to; day++) {
      const nextDay = dayName(day + 1);
      for (const m of state.values()) {
        m.budget = decayForRule(m.budget, rule);
        if (m.budget <= 0 && m.silentSince === null) m.silentSince = nextDay;
      }
    }
  };

  const noteWake = (
    envId: string,
    at: string,
    pub: string,
    m: Replayed,
    was: number,
    via: WakeEvent["via"],
  ) => {
    if (was <= 0 && m.budget > 0) {
      m.silentSince = null;
      free.push(...freed(silenced, pub), ...freed(door, pub));
      wakes.push({
        at,
        envelope: envId,
        member: pub,
        name: m.name,
        via,
        budget: m.budget,
      });
    }
  };

  const credit = (
    envId: string,
    at: string,
    from: string,
    right: number,
  ) => {
    const m = state.get(from)!;
    const was = m.budget;
    m.budget += gainOf(m, BUDGET.ANSWER, right);
    m.confirmed++;
    noteWake(envId, at, from, m, was, "check");
  };

  // The first challenge, by any key, that refuted the answer is the one that
  // counts: a key that is no member is paid nothing, and nobody else is. Every
  // member that refuted it told it apart.
  const refute = (envId: string, at: string, c: Claim) => {
    const target = c.target!;
    const m = c.paid ? state.get(c.member) : undefined;
    if (m) {
      const { cls, member, day, model } = c;
      told.push({ cls, member, day, model, target });
    }
    if (refuted.has(target)) return;
    refuted.add(target);
    if (!m) return;
    const was = m.budget;
    m.budget += stepOf(m, BUDGET.CHALLENGE);
    m.challenges++;
    noteWake(envId, at, c.member, m, was, "challenge");
  };

  /** A challenge counts while its ask is open, of an answer that may be paid
   * for, when neither the asker nor the answer's own member made it. */
  const challenge = (envId: string, env: Envelope) => {
    const target = String(env.body.target);
    const a = answers.get(target);
    const asker = a && askerOf(a.ask);
    if (a && asker && asker !== env.from && a.from !== env.from) {
      const c: Claim = {
        cls: (env.body.check as { op: Told["cls"] }).op,
        member: env.from,
        day: dayOf(env.at),
        model: state.get(env.from)?.model ?? "",
        target,
        paid: state.has(env.from),
        expect: env.body.expect,
      };
      if (c.cls === "test" && open.has(a.ask)) refute(envId, env.at, c);
      else {
        const list = waiting.get(a.ask) ?? [];
        waiting.set(a.ask, list);
        list.push(c);
      }
    }
  };

  /** The ask is settled by the number `expect`, which `wrong` reads. */
  const settle = (
    envId: string,
    at: string,
    ask: string,
    expect: unknown,
    wrong: (text: string) => boolean,
  ) => {
    for (const c of waiting.get(ask) ?? []) {
      if (c.expect === expect && wrong(answers.get(c.target!)!.text)) {
        refute(envId, at, c);
      }
    }
    waiting.delete(ask); // the log may open a seal again
  };

  /** From `day` on the asks that `which` picks can be put to nobody. */
  const shut = (which: (x: DoorAsk) => boolean, day: number) => {
    for (const x of door) if (x.until === null && which(x)) x.until = day;
  };

  const stop = asOf !== undefined ? dayGiven(asOf) : null;
  let read = admitted.length;
  for (const [i, { id, env }] of admitted.entries()) {
    // `at` is the signer's word, and any key may challenge: a challenge by a
    // key that is no member earns nothing and moves nobody's days. Every other
    // type was admitted from an operator or a member.
    if (env.type === "challenge" && !state.has(env.from)) {
      challenge(id, env);
      continue;
    }
    if (stop !== null && dayOf(env.at) > stop) {
      read = i;
      break;
    }
    advance(dayOf(env.at));
    const b = env.body as Record<string, unknown>;
    const calls = seals.next(id, env).filter((c) => state.has(c.from));
    const isWon = (outcome: string) =>
      outcome === "caught" || outcome === "kept";
    const right = calls.filter((c) => isWon(c.outcome)).length;
    for (const { from, outcome } of calls) {
      const m = state.get(from)!;
      if (outcome === "silent") continue;
      const won = isWon(outcome);
      const was = m.budget;
      m.budget = Math.max(
        0,
        m.budget +
          (won ? gainOf(m, BUDGET.SEALED, right) : -stepOf(m, BUDGET.SEALED)),
      );
      if (m.budget <= 0 && m.silentSince === null) {
        m.silentSince = dayName(dayOf(env.at));
      }
      const by = outcome === "caught" ? "canary" : "true statement";
      noteWake(id, env.at, from, m, was, by);
      if (won) {
        const cls = outcome === "kept" ? "sealed_right" : "sealed_wrong";
        told.push({ cls, member: from, ...spoke.get(`${b.ask} ${from}`)! });
      }
    }
    switch (env.type) {
      case "card": {
        const pub = String(b.member), name = String(b.name);
        const { name: m } = (b.model ?? {}) as Record<string, unknown>;
        const model = String(m ?? "");
        const cur = state.get(pub);
        if (cur) Object.assign(cur, { name, model });
        else {
          state.set(pub, {
            name,
            first: name,
            operator: env.from,
            model,
            budget: BUDGET.START,
            dormant: false,
            confirmed: 0,
            challenges: 0,
            silentSince: null,
          });
        }
        break;
      }
      case "revoke":
        state.delete(String(b.member));
        shut((x) => x.member === b.member, dayOf(env.at));
        break;
      case "ask": {
        const sealed = isSeal(b.sealed);
        const to = Array.isArray(b.to) ? b.to.map(String) : [];
        for (const pub of [...state.keys()].sort()) {
          const m = state.get(pub)!;
          if (to.length > 0 && !to.includes(pub)) continue;
          if (m.budget <= 0) {
            const x = {
              ask: id,
              at: env.at,
              sealed,
              member: pub,
              name: m.name,
            };
            if (!sealed) silenced.push(x);
            else if (env.from === pub) free.push(x);
            else door.push({ ...x, day: dayOf(env.at), until: null });
          }
        }
        // A sealed ask is settled by its reveal alone, never by a check.
        if (!sealed) {
          open.set(id, {
            from: env.from,
            prompt: String(b.prompt),
            heard: new Map(),
          });
        }
        break;
      }
      case "answer": {
        const ask = String(b.ask);
        const turn = `${ask} ${env.from}`;
        const day = dayOf(env.at);
        answered.push({ member: env.from, day });
        if (!spoke.has(turn)) {
          if (askerOf(ask) !== env.from) {
            answers.set(id, { from: env.from, ask, text: String(b.text) });
          }
          spoke.set(turn, { day, model: state.get(env.from)?.model ?? "" });
        }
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
        const op = (b.check as { op?: unknown } | undefined)?.op;
        const right = [...ask.heard].filter(([from, text]) =>
          state.has(from) && isRight(text, b.expect as number, ask.prompt)
        );
        for (const [from] of right) {
          credit(id, env.at, from, right.length);
          if (isCheckOp(op)) {
            told.push({
              cls: op,
              member: from,
              ...spoke.get(`${b.ask} ${from}`)!,
            });
          }
        }
        settle(
          id,
          env.at,
          String(b.ask),
          b.expect,
          (text) =>
            answerVerdict(text, b.expect as number, ask.prompt) === "refuted",
        );
        break;
      }
      case "reveal": {
        const r = b as unknown as { claimed: number; expect: number };
        shut((x) => x.ask === b.ask, dayOf(env.at));
        settle(
          id,
          env.at,
          String(b.ask),
          r.expect,
          (text) => ["missed", "alarm"].includes(outcomeOf(text, r)),
        );
        break;
      }
      case "challenge":
        challenge(id, env);
        break;
    }
  }
  const end = stop ?? day;
  if (end !== null) advance(end);
  return {
    read,
    asOf: end === null ? "" : dayName(end),
    end,
    state,
    wakes,
    silenced,
    door,
    free,
    told,
    answered,
  };
}

/** The §5.2 budgets. */
export function budgets(
  admitted: { id: string; env: Envelope }[],
  asOf?: string,
): Budgets {
  return budgetsOf(replayBudgets(admitted, "default", asOf), true);
}

/** The budgets a replay gives, each under its member's first name or newest. */
export function budgetsOf(r: Replay, first: boolean): Budgets {
  const members: Record<string, MemberBudget> = {};
  for (const pub of [...r.state.keys()].sort()) {
    const m = r.state.get(pub)!;
    members[pub] = {
      name: first ? m.first : m.name,
      budget: m.budget,
      dormant: m.budget <= 0,
      confirmed: m.confirmed,
      challenges: m.challenges,
    };
  }
  return { as_of: r.asOf, members };
}
