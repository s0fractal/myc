// myc/src/x7070_fed_selection.ts — Selection rules as counterfactual
// projections over the admitted log (MYC-11) and last-witness detection
// across checkable question classes (MYC-12).
//
// Nothing here rewrites the log or alters §5.2's default budget: every rule
// replays deterministically from the same admitted envelopes, so readers can
// compare whom each rule would silence, how dormant members return, and which
// checkable classes are down to their last witness.

import type { Envelope } from "./x7000_fed_envelope.ts";
import { catches } from "./x7055_fed_seal.ts";
import {
  type BudgetRule,
  type Budgets,
  budgetsOf,
  dayGiven,
  dayName,
  type DoorAsk,
  parseBudgetRule,
  type Replay,
  replayBudgets,
  type SilencedAsk,
  type Told,
  type WakeEvent,
} from "./x7060_fed_budget.ts";
import { DOOR_SEALED } from "./x7075_fed_door.ts";

export const WITNESS_CLASSES = [
  "count",
  "arith",
  "run",
  "test",
  "sealed_right",
  "sealed_wrong",
] as const;
export type WitnessClass = typeof WITNESS_CLASSES[number];

export const WITNESS_WINDOW_DAYS = 30;

export interface RuleBudgets extends Budgets {
  rule: BudgetRule;
  wakes: WakeEvent[];
}

export interface DormantMember {
  member: string;
  name: string;
  operator: string;
  budget: number;
  silent_since: string | null;
}

export interface SilenceReport {
  rule: BudgetRule;
  as_of: string;
  dormant: DormantMember[];
  /** Asks the rule put to nobody they were for: each stands here for certain. */
  silenced_asks: SilencedAsk[];
  silenced_by_member: Record<string, number>;
  total_silenced_pairs: number;
  /** Sealed asks that waited for a dormant member. §5.2.3 puts it a day's share
   * of them; which ones depends on when its node ran, and no log tells that. */
  door_asks: SilencedAsk[];
  /** For each member how many those are, and the most its node can have put. */
  door_by_member: Record<string, { asks: number; at_most: number }>;
  /** Asks the rule keeps from nobody: the member has come back since, or the
   * ask is its own sealed one, which no node puts to its author. */
  free_asks: SilencedAsk[];
}

/** The most of `asks` that can be put at `share` a day, each on a day from its
 * own to the last it waits: every day takes those that end soonest. */
export function mostPut(
  asks: Pick<DoorAsk, "day" | "until">[],
  end: number,
  share: number = DOOR_SEALED,
): number {
  const left = asks.map((x) => ({ from: x.day, to: x.until ?? end }))
    .filter((x) => x.from <= x.to).sort((a, b) => a.to - b.to);
  let put = 0;
  let day = -Infinity;
  while (left.length) {
    day = Math.max(
      day + 1,
      left.reduce((d, x) => Math.min(d, x.from), Infinity),
    );
    for (let n = 0; n < share; n++) {
      const i = left.findIndex((x) => x.from <= day && x.to >= day);
      if (i < 0) break;
      left.splice(i, 1);
      put++;
    }
    for (let i = left.length; i--;) if (left[i].to <= day) left.splice(i, 1);
  }
  return put;
}

export interface WitnessMember {
  key: string;
  name: string;
  operator: string;
  model: string;
  dormant: boolean;
  count: number;
  last_day: string;
}

export interface ClassWitnesses {
  status: "covered" | "last_witness" | "lost";
  active_status: "covered" | "last_witness" | "lost";
  witness_count: number;
  active_count: number;
  sole_operator: string | null;
  operators: string[];
  members: WitnessMember[];
}

export interface WitnessReport {
  as_of: string;
  window_days: number;
  window_start: string;
  rule: BudgetRule;
  operators_seen: string[];
  last_witness_classes: WitnessClass[];
  lost_classes: WitnessClass[];
  silenced_to_last_or_lost: WitnessClass[];
  classes: Record<WitnessClass, ClassWitnesses>;
}

/** Replay member budgets under a named selection rule. The `default` rule
 * returns the exact §5.2 `budgets()` members and `as_of` byte for byte. */
export function budgetByRule(
  admitted: { id: string; env: Envelope }[],
  rule: BudgetRule = "default",
  asOf?: string,
): RuleBudgets {
  const checked = parseBudgetRule(rule);
  return ruled(checked, replayBudgets(admitted, checked, asOf));
}

const ruled = (rule: BudgetRule, r: Replay): RuleBudgets => ({
  rule,
  ...budgetsOf(r, rule === "default"),
  wakes: r.wakes,
});

/** A member that was at 0 and is not any more. */
export interface Return extends WakeEvent {
  /** Right statements it called wrong, of all right ones it judged: a member
   * that calls everything wrong also comes back, and is seen here. */
  alarm: number;
  right: number;
}

/** Every return from dormancy under the §5.2 budget, in log order, with what
 * the member's calls on sealed asks have been so far. */
export function returns(admitted: { id: string; env: Envelope }[]): Return[] {
  const calls = catches(admitted).members;
  return budgetByRule(admitted).wakes.map((w) => {
    const { alarm, kept } = calls[w.member] ?? { alarm: 0, kept: 0 };
    return { ...w, alarm, right: alarm + kept };
  });
}

/** How many members `back` tells of: one may come back more than once. */
export const returned = (back: Return[]): number =>
  new Set(back.map((r) => r.member)).size;

/** Report dormant members and every ask admitted while a member was dormant
 * under the named rule, by what became of it. */
export function silenceByRule(
  admitted: { id: string; env: Envelope }[],
  rule: BudgetRule = "default",
  asOf?: string,
): SilenceReport {
  const checked = parseBudgetRule(rule);
  const sim = replayBudgets(admitted, checked, asOf);
  const dormant: DormantMember[] = [];
  for (const pub of [...sim.state.keys()].sort()) {
    const m = sim.state.get(pub)!;
    if (m.budget <= 0) {
      dormant.push({
        member: pub,
        name: m.name,
        operator: m.operator,
        budget: m.budget,
        silent_since: m.silentSince,
      });
    }
  }
  const silencedByMember: Record<string, number> = {};
  for (const s of sim.silenced) {
    silencedByMember[s.member] = (silencedByMember[s.member] ?? 0) + 1;
  }
  const sortedByMember: Record<string, number> = {};
  for (const pub of Object.keys(silencedByMember).sort()) {
    sortedByMember[pub] = silencedByMember[pub];
  }
  const waited: Record<string, DoorAsk[]> = {};
  for (const x of sim.door) (waited[x.member] ??= []).push(x);
  return {
    rule: checked,
    as_of: sim.asOf,
    dormant,
    silenced_asks: sim.silenced,
    silenced_by_member: sortedByMember,
    total_silenced_pairs: sim.silenced.length,
    door_asks: sim.door.map(({ day: _, until: __, ...x }) => x),
    free_asks: sim.free,
    door_by_member: Object.fromEntries(
      Object.keys(waited).sort().map((pub) => [pub, {
        asks: waited[pub].length,
        at_most: mostPut(waited[pub], sim.end!),
      }]),
    ),
  };
}

function witnessStatus(n: number): "covered" | "last_witness" | "lost" {
  if (n === 0) return "lost";
  if (n === 1) return "last_witness";
  return "covered";
}

/** Report, for each of the six checkable question classes over the last
 * `windowDays` (default 30) ending at `as_of`, which non-revoked members and
 * distinct operators told it apart (MYC-12). */
export function witnesses(
  admitted: { id: string; env: Envelope }[],
  opts: { asOf?: string; windowDays?: number; rule?: BudgetRule } = {},
): WitnessReport {
  const rule = parseBudgetRule(opts.rule ?? "default");
  const windowDays = opts.windowDays ?? WITNESS_WINDOW_DAYS;
  if (!Number.isSafeInteger(windowDays) || windowDays < 1) {
    throw new Error(`INVALID_WINDOW window must be a positive integer`);
  }

  const sim = replayBudgets(admitted, rule, opts.asOf);
  const { end: endDay, state: members } = sim;
  // No envelope is dated before the year 1, so a longer window asks no more.
  const windowStartDay = endDay === null
    ? null
    : Math.max(dayGiven("0001-01-01"), endDay - (windowDays - 1));
  const inWindow = (day: number) =>
    endDay !== null && windowStartDay !== null && day >= windowStartDay &&
    day <= endDay;
  // Who refuted one answer in one way more than once told it apart once, on
  // the last of those days in the window.
  const hits: Told[] = [];
  const refutations = new Map<string, Told>();
  for (const t of sim.told) {
    if (!inWindow(t.day)) continue;
    const key = `${t.target} ${t.member} ${t.cls}`;
    const prev = t.target === undefined ? undefined : refutations.get(key);
    if (!prev) {
      const hit = { ...t };
      hits.push(hit);
      if (t.target !== undefined) refutations.set(key, hit);
    } else if (t.day >= prev.day) {
      prev.day = t.day;
      prev.model = t.model;
    }
  }
  const ruleBud = ruled(rule, sim);
  const operatorsSeen = new Set<string>();
  for (const ad of sim.answered) {
    const m = members.get(ad.member);
    if (m && inWindow(ad.day)) operatorsSeen.add(m.operator);
  }

  const classes = {} as Record<WitnessClass, ClassWitnesses>;
  const lastWitnessClasses: WitnessClass[] = [];
  const lostClasses: WitnessClass[] = [];
  const silencedToLastOrLost: WitnessClass[] = [];

  for (const cls of WITNESS_CLASSES) {
    const byMember = new Map<
      string,
      { count: number; lastDay: number; model: string }
    >();
    for (const h of hits) {
      if (h.cls !== cls || !members.has(h.member)) continue;
      const cur = byMember.get(h.member);
      if (!cur) {
        byMember.set(h.member, { count: 1, lastDay: h.day, model: h.model });
      } else {
        cur.count++;
        if (h.day >= cur.lastDay) {
          cur.lastDay = h.day;
          cur.model = h.model;
        }
      }
    }
    const list: WitnessMember[] = [...byMember.keys()].sort().map((key) => {
      const m = members.get(key)!;
      const stat = byMember.get(key)!;
      const dormant = ruleBud.members[key]?.dormant === true;
      return {
        key,
        name: m.name,
        operator: m.operator,
        model: stat.model,
        dormant,
        count: stat.count,
        last_day: dayName(stat.lastDay),
      };
    });
    const ops = [...new Set(list.map((x) => x.operator))].sort();
    const activeCount = list.filter((x) => !x.dormant).length;
    const status = witnessStatus(list.length);
    const activeStatus = witnessStatus(activeCount);
    classes[cls] = {
      status,
      active_status: activeStatus,
      witness_count: list.length,
      active_count: activeCount,
      sole_operator: ops.length === 1 ? ops[0] : null,
      operators: ops,
      members: list,
    };
    if (status === "last_witness") lastWitnessClasses.push(cls);
    if (status === "lost") lostClasses.push(cls);
    if (status === "covered" && activeStatus !== "covered") {
      silencedToLastOrLost.push(cls);
    } else if (status === "last_witness" && activeStatus === "lost") {
      silencedToLastOrLost.push(cls);
    }
  }

  return {
    as_of: sim.asOf,
    window_days: windowDays,
    window_start: windowStartDay === null ? "" : dayName(windowStartDay),
    rule,
    operators_seen: [...operatorsSeen].sort(),
    last_witness_classes: lastWitnessClasses,
    lost_classes: lostClasses,
    silenced_to_last_or_lost: silencedToLastOrLost,
    classes,
  };
}
