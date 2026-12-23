// myc/src/x7065_fed_rules.ts — other rules of selection, and the last witness,
// as projections of the same log.
//
// Who is asked is decided by a rule: a member whose budget is 0 is dormant.
// `spec` is the rule of SPEC 5.2, by which every node runs. The others are
// computed beside it so that whom a rule silences can be seen before one is
// chosen. A rule here changes what a day takes of a budget, or who is asked
// though his budget is 0; what a budget grows by is the same in all.
//
// The log was made under `spec`. An ask that a node did not put to a member
// has no answer of it, so another rule is not credited with what the member
// would have said: its budgets are a lower bound of it, not a rerun.
//
// A witness of a kind of question is a member that told right from wrong in
// one: what the budgets pay for (x7060). Accuracy can rise while a kind loses
// its last witness, and only a list by kind shows it.

import type { Envelope } from "./x7000_fed_envelope.ts";
import { isSeal } from "./x7050_fed_check.ts";
import {
  budgets,
  dayOf,
  decay,
  type Klass,
  type MemberBudget,
} from "./x7060_fed_budget.ts";

type Log = { id: string; env: Envelope }[];
type State = Map<string, MemberBudget>;

/** Where decay stops under `floor`: only lost seals take a budget below. */
export const FLOOR = 10;
/** Days a witness is counted for, the day asked about among them. */
export const WINDOW = 30;

interface Rule {
  says: string;
  decay?(budget: number): number;
  /** Whether a member at 0 is asked all the same. */
  stillAsked?(
    key: string,
    ask: Envelope | null,
    state: State,
    operator: Map<string, string>,
  ): boolean;
  /** Each operator weighs the same, whatever its members' budgets. */
  perOperator?: boolean;
}

export const RULES: Record<string, Rule> = {
  spec: { says: "SPEC 5.2: a member at 0 is not asked" },
  door: {
    says: "a member at 0 is still put sealed asks, and may come back by them",
    stillAsked: (_key, ask) => ask !== null && isSeal(ask.body.sealed),
  },
  floor: {
    says: `decay stops at ${FLOOR}: only false calls of sealed asks lead to 0`,
    decay: (b) => Math.max(Math.min(b, FLOOR), decay(b)),
  },
  operator: {
    says: "operators weigh the same, and one is never silent whole",
    perOperator: true,
    stillAsked: (key, _ask, state, operator) =>
      ![...state].some(([k, m]) =>
        m.budget > 0 && operator.get(k) === operator.get(key)
      ),
  },
};

export interface Ruled extends Omit<MemberBudget, "confirmed" | "challenges"> {
  /** Its share of what all weigh, in thousandths, rounded down. */
  weight: number;
  /** The asks to it, or to all, that this rule would not have put to it. */
  unasked: string[];
}
export interface Selection {
  as_of: string;
  rule: string;
  members: Record<string, Ruled>;
}

/** The members, their weight and whom it silences, under the rule `name`. */
export function select(admitted: Log, name: string, asOf?: string): Selection {
  if (!Object.hasOwn(RULES, name)) {
    throw new Error(`no rule ${name}: ${Object.keys(RULES).join(", ")}`);
  }
  const rule = RULES[name];
  const operator = new Map<string, string>();
  const unasked = new Map<string, string[]>();

  const silent = (key: string, ask: Envelope | null, state: State) =>
    state.get(key)!.budget <= 0 &&
    !rule.stillAsked?.(key, ask, state, operator);
  const b = budgets(admitted, asOf, {
    decay: rule.decay,
    card: (key, from) => void operator.set(key, from),
    ask(id, env, state) {
      const to = env.body.to as string[];
      for (const key of state.keys()) {
        if (key === env.from || (to.length && !to.includes(key))) continue;
        if (!silent(key, env, state)) continue;
        unasked.set(key, [...unasked.get(key) ?? [], id]);
      }
    },
  });
  const last: State = new Map(Object.entries(b.members));
  const sum = (keys: string[]) =>
    keys.reduce((n, k) => n + last.get(k)!.budget, 0);
  const all = [...last.keys()];
  const groups = rule.perOperator
    ? Object.values(Object.groupBy(all, (k) => operator.get(k)!)) as string[][]
    : [all];
  const members: Selection["members"] = {};
  for (const key of all) {
    const group = groups.find((g) => g.includes(key))!;
    const { name, budget } = last.get(key)!;
    // An operator with nothing left is heard by all its members alike.
    const [part, whole] = sum(group) || !rule.perOperator
      ? [budget, sum(group)]
      : [1, group.length];
    members[key] = {
      name,
      budget,
      dormant: silent(key, null, last),
      weight: whole ? Math.floor((1000 * part) / (whole * groups.length)) : 0,
      unasked: unasked.get(key) ?? [],
    };
  }
  return { as_of: b.as_of, rule: name, members };
}

export interface Kind {
  /** Questions of the kind that were settled; of `test`, answers refuted. */
  settled: number;
  /** Of each member that spoke to one: how many it told apart. */
  members: Record<string, { told: number; of: number }>;
  witnesses: string[];
  operators: string[];
  /** Who is lost with one departure: "member", "operator", or nobody. */
  last: "member" | "operator" | null;
}
export interface Witnesses {
  as_of: string;
  kinds: Record<Klass, Kind>;
}

/** Who told each kind of question apart in the last WINDOW days. A member that
 * calls every statement wrong tells nothing apart, so a witness of sealed
 * statements has called both a right and a wrong one truly. */
export function witnesses(admitted: Log, asOf?: string): Witnesses {
  const operator = new Map<string, string>();
  const heard: [string, Klass, boolean, number][] = [];
  const settled: [Klass, number][] = [];
  const b = budgets(admitted, asOf, {
    card: (key, from) => void operator.set(key, from),
    settled: (kind, day) => void settled.push([kind, day]),
    told: (key, kind, right, day) => void heard.push([key, kind, right, day]),
  });
  const from = b.as_of ? dayOf(`${b.as_of}T00:00:00Z`) - WINDOW : 0;
  const kinds = {} as Record<Klass, Kind>;
  for (
    const k of ["count", "arith", "run", "test", "right", "wrong"] as const
  ) {
    const members: Kind["members"] = {};
    // A revoked member is no witness: it is not among the members.
    for (const [key, kind, right, day] of heard) {
      if (kind !== k || day <= from || !Object.hasOwn(b.members, key)) continue;
      const m = members[key] ??= { told: 0, of: 0 };
      m.of++;
      if (right) m.told++;
    }
    kinds[k] = {
      settled: settled.filter(([kind, day]) => kind === k && day > from).length,
      members,
      witnesses: [],
      operators: [],
      last: null,
    };
  }
  const twin: Partial<Record<Klass, Klass>> = {
    right: "wrong",
    wrong: "right",
  };
  for (const [k, kind] of Object.entries(kinds) as [Klass, Kind][]) {
    const told = (kind: Kind, key: string) =>
      (kind.members[key]?.told ?? 0) > 0;
    kind.witnesses = Object.keys(kind.members).filter((key) =>
      told(kind, key) && told(kinds[twin[k] ?? k], key)
    ).sort();
    kind.operators = [...new Set(kind.witnesses.map((w) => operator.get(w)!))]
      .sort();
    kind.last = kind.witnesses.length === 1
      ? "member"
      : kind.operators.length === 1
      ? "operator"
      : null;
  }
  return { as_of: b.as_of, kinds };
}
