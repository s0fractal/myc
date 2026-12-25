// myc/src/x7070_fed_selection.ts — Selection rules as counterfactual
// projections over the admitted log (MYC-11) and last-witness detection
// across checkable question classes (MYC-12).
//
// Nothing here rewrites the log or alters §5.2's default budget: every rule
// replays deterministically from the same admitted envelopes, so readers can
// compare whom each rule would silence, how dormant members return under
// `canary-door`, and which checkable classes are down to their last witness.

import type { Envelope } from "./x7000_fed_envelope.ts";
import { answerVerdict, isSeal } from "./x7050_fed_check.ts";
import { catches, outcomeOf, SealReader } from "./x7055_fed_seal.ts";
import {
  BUDGET,
  type Budgets,
  budgets,
  type MemberBudget,
} from "./x7060_fed_budget.ts";

export const BUDGET_RULES = [
  "default",
  "canary-door",
  "floor",
  "equal-operator",
] as const;
export type BudgetRule = typeof BUDGET_RULES[number];

export const BUDGET_FLOOR = 10;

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
  via: "canary" | "challenge" | "check";
  budget: number;
}

export interface RuleBudgets extends Budgets {
  rule: BudgetRule;
  wakes: WakeEvent[];
}

export interface SilencedAsk {
  ask: string;
  at: string;
  sealed: boolean;
  member: string;
  name: string;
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
  silenced_asks: SilencedAsk[];
  silenced_by_member: Record<string, number>;
  total_silenced_pairs: number;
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

const dayOf = (at: string) => Math.floor(Date.parse(at) / 86_400_000);
const dayName = (d: number) =>
  new Date(d * 86_400_000).toISOString().slice(0, 10);

function decayForRule(b: number, rule: BudgetRule): number {
  const drop = Math.ceil((b * BUDGET.DECAY_NUM) / BUDGET.DECAY_DEN);
  if (rule === "floor") {
    return b <= BUDGET_FLOOR ? b : Math.max(BUDGET_FLOOR, b - drop);
  }
  return b - drop;
}

interface InternalMember extends MemberBudget {
  operator: string;
  model: string;
  silentSince: string | null;
}

interface Simulation {
  asOf: string;
  state: Map<string, InternalMember>;
  wakes: WakeEvent[];
  silenced: SilencedAsk[];
}

function simulateRule(
  admitted: { id: string; env: Envelope }[],
  rule: BudgetRule,
  asOf?: string,
): Simulation {
  const state = new Map<string, InternalMember>();
  const revoked = new Set<string>();
  const open = new Map<
    string,
    { from: string; prompt: string; heard: Map<string, string> }
  >();
  const answers = new Map<
    string,
    { from: string; ask: string; text: string }
  >();
  const spoke = new Set<string>();
  const refuted = new Set<string>();
  const waiting = new Map<
    string,
    { target: string; from: string; member: boolean; expect: unknown }[]
  >();
  const seals = new SealReader();
  const wakes: WakeEvent[] = [];
  const silenced: SilencedAsk[] = [];

  const askerOf = (ask: string) => (open.get(ask) ?? seals.open.get(ask))?.from;

  const stepOf = (pub: string): number => {
    if (rule !== "equal-operator") return BUDGET.ANSWER;
    const op = state.get(pub)?.operator;
    if (!op) return BUDGET.ANSWER;
    let count = 0;
    for (const m of state.values()) {
      if (m.operator === op) count++;
    }
    return Math.max(1, Math.floor(BUDGET.ANSWER / Math.max(1, count)));
  };

  let day: number | null = null;
  const advance = (to: number) => {
    if (day === null) {
      day = to;
      return;
    }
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
    m: InternalMember,
    was: number,
    via: WakeEvent["via"],
  ) => {
    if (was <= 0 && m.budget > 0) {
      m.silentSince = null;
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
    text: string,
    exp: number,
    q: string,
  ) => {
    const m = state.get(from);
    if (!m || answerVerdict(text, exp, q) !== "confirmed") return;
    const was = m.budget;
    m.budget += stepOf(from);
    m.confirmed++;
    noteWake(envId, at, from, m, was, "check");
  };

  const refute = (
    envId: string,
    at: string,
    target: string,
    from: string,
    member: boolean,
  ) => {
    if (refuted.has(target)) return;
    refuted.add(target);
    const m = state.get(from);
    if (!m || !member) return;
    const was = m.budget;
    m.budget += stepOf(from);
    m.challenges++;
    noteWake(envId, at, from, m, was, "challenge");
  };

  const challenge = (envId: string, env: Envelope) => {
    const target = String(env.body.target);
    const a = answers.get(target);
    const asker = a && askerOf(a.ask);
    if (a && asker && asker !== env.from && a.from !== env.from) {
      const { op } = env.body.check as { op: string };
      const member = state.has(env.from);
      if (op === "test" && open.has(a.ask)) {
        refute(envId, env.at, target, env.from, member);
      } else {
        const list = waiting.get(a.ask) ?? [];
        waiting.set(a.ask, list);
        list.push({ target, from: env.from, member, expect: env.body.expect });
      }
    }
  };

  const settle = (
    envId: string,
    at: string,
    ask: string,
    expect: unknown,
    wrong: (text: string) => boolean,
  ) => {
    for (const c of waiting.get(ask) ?? []) {
      if (c.expect === expect && wrong(answers.get(c.target)!.text)) {
        refute(envId, at, c.target, c.from, c.member);
      }
    }
    waiting.delete(ask);
  };

  const stop = asOf !== undefined ? dayOf(`${asOf}T00:00:00Z`) : null;
  for (const { id, env } of admitted) {
    if (env.type === "challenge" && !state.has(env.from)) {
      challenge(id, env);
      continue;
    }
    if ((env.type as string) === "request") continue;
    if (stop !== null && dayOf(env.at) > stop) break;
    advance(dayOf(env.at));
    const b = env.body as Record<string, unknown>;
    for (const { from, outcome } of seals.next(id, env)) {
      const m = state.get(from);
      if (!m || outcome === "silent") continue;
      const won = outcome === "caught" || outcome === "kept";
      const was = m.budget;
      m.budget = Math.max(0, m.budget + (won ? 1 : -1) * stepOf(from));
      if (m.budget <= 0 && m.silentSince === null) {
        m.silentSince = dayName(dayOf(env.at));
      }
      noteWake(id, env.at, from, m, was, "canary");
    }
    switch (env.type) {
      case "card": {
        const pub = String(b.member);
        if (!revoked.has(pub)) {
          const modelObj = (b.model ?? {}) as Record<string, unknown>;
          const cur = state.get(pub);
          if (cur) {
            cur.name = String(b.name);
            cur.model = String(modelObj.name ?? "");
          } else {
            state.set(pub, {
              name: String(b.name),
              operator: env.from,
              model: String(modelObj.name ?? ""),
              budget: BUDGET.START,
              dormant: false,
              confirmed: 0,
              challenges: 0,
              silentSince: null,
            });
          }
        }
        break;
      }
      case "revoke":
        revoked.add(String(b.member));
        state.delete(String(b.member));
        break;
      case "ask": {
        const sealed = isSeal(b.sealed);
        const to = Array.isArray(b.to) ? b.to.map(String) : [];
        for (const pub of [...state.keys()].sort()) {
          const m = state.get(pub)!;
          if (to.length > 0 && !to.includes(pub)) continue;
          if (m.budget <= 0) {
            if (rule === "canary-door" && sealed) continue;
            silenced.push({
              ask: id,
              at: env.at,
              sealed,
              member: pub,
              name: m.name,
            });
          }
        }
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
        const ask = open.get(String(b.ask));
        if (!ask) break;
        open.delete(String(b.ask));
        for (const [from, text] of ask.heard) {
          credit(id, env.at, from, text, b.expect as number, ask.prompt);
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
    asOf: end === null ? "" : dayName(end),
    state,
    wakes,
    silenced,
  };
}

/** Replay member budgets under a named selection rule. The `default` rule
 * returns the exact §5.2 `budgets()` members and `as_of` byte for byte. */
export function budgetByRule(
  admitted: { id: string; env: Envelope }[],
  rule: BudgetRule = "default",
  asOf?: string,
): RuleBudgets {
  const checked = parseBudgetRule(rule);
  const sim = simulateRule(admitted, checked, asOf);
  if (checked === "default") {
    return { rule: "default", ...budgets(admitted, asOf), wakes: sim.wakes };
  }
  const members: Record<string, MemberBudget> = {};
  for (const pub of [...sim.state.keys()].sort()) {
    const m = sim.state.get(pub)!;
    members[pub] = {
      name: m.name,
      budget: m.budget,
      dormant: m.budget <= 0,
      confirmed: m.confirmed,
      challenges: m.challenges,
    };
  }
  return { rule: checked, as_of: sim.asOf, members, wakes: sim.wakes };
}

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

/** Report dormant members and every ask admitted while they were dormant
 * under the named selection rule. */
export function silenceByRule(
  admitted: { id: string; env: Envelope }[],
  rule: BudgetRule = "default",
  asOf?: string,
): SilenceReport {
  const checked = parseBudgetRule(rule);
  const sim = simulateRule(admitted, checked, asOf);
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
  return {
    rule: checked,
    as_of: sim.asOf,
    dormant,
    silenced_asks: sim.silenced,
    silenced_by_member: sortedByMember,
    total_silenced_pairs: sim.silenced.length,
  };
}

function witnessStatus(n: number): "covered" | "last_witness" | "lost" {
  if (n === 0) return "lost";
  if (n === 1) return "last_witness";
  return "covered";
}

function isCheckOp(op: unknown): op is "count" | "arith" | "run" {
  return op === "count" || op === "arith" || op === "run";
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

  // First pass: discover effective `as_of` ignoring non-member challenges and
  // `request` envelopes, matching `budgets()` clock semantics.
  const knownMembers = new Set<string>();
  const revokedEarly = new Set<string>();
  let lastDay: number | null = null;
  for (const { env } of admitted) {
    if (env.type === "challenge" && !knownMembers.has(env.from)) continue;
    if ((env.type as string) === "request") continue;
    const d = dayOf(env.at);
    if (lastDay === null || d > lastDay) lastDay = d;
    const b = env.body as Record<string, unknown>;
    if (env.type === "card") {
      const pub = String(b.member);
      if (!revokedEarly.has(pub)) knownMembers.add(pub);
    } else if (env.type === "revoke") {
      const pub = String(b.member);
      revokedEarly.add(pub);
      knownMembers.delete(pub);
    }
  }
  const endDay = opts.asOf !== undefined
    ? dayOf(`${opts.asOf}T00:00:00Z`)
    : lastDay;
  const asOfName = endDay === null ? "" : dayName(endDay);
  const windowStartDay = endDay === null ? null : endDay - (windowDays - 1);
  const windowStartName = windowStartDay === null
    ? ""
    : dayName(windowStartDay);

  const members = new Map<
    string,
    { name: string; operator: string; model: string }
  >();
  const revoked = new Set<string>();
  const open = new Map<
    string,
    {
      from: string;
      prompt: string;
      heard: Map<string, { text: string; day: number; model: string }>;
    }
  >();
  const sealedHeard = new Map<
    string,
    Map<string, { day: number; model: string }>
  >();
  const answers = new Map<
    string,
    { from: string; ask: string; text: string }
  >();
  const spoke = new Set<string>();
  const waiting = new Map<
    string,
    {
      target: string;
      from: string;
      member: boolean;
      expect: unknown;
      op: string;
      day: number;
      model: string;
    }[]
  >();
  const seals = new SealReader();
  const hits: {
    cls: WitnessClass;
    member: string;
    day: number;
    model: string;
  }[] = [];
  const refutedHits = new Map<
    string,
    { cls: WitnessClass; member: string; day: number; model: string }
  >();
  const answerDays: { member: string; day: number }[] = [];

  const inWindow = (day: number) =>
    endDay !== null && windowStartDay !== null && day >= windowStartDay &&
    day <= endDay;
  const askerOf = (ask: string) => (open.get(ask) ?? seals.open.get(ask))?.from;
  const recordHit = (
    cls: WitnessClass,
    member: string,
    day: number,
    model: string,
  ) => {
    hits.push({ cls, member, day, model });
  };
  const refute = (
    target: string,
    from: string,
    member: boolean,
    op: string,
    day: number,
    model: string,
  ) => {
    if (!member || !members.has(from) || !inWindow(day)) return;
    if (op !== "test" && !isCheckOp(op)) return;
    const key = `${target} ${from} ${op}`;
    const prev = refutedHits.get(key);
    if (prev) {
      if (day >= prev.day) {
        prev.day = day;
        prev.model = model;
      }
      return;
    }
    const hit: {
      cls: WitnessClass;
      member: string;
      day: number;
      model: string;
    } = { cls: op as WitnessClass, member: from, day, model };
    refutedHits.set(key, hit);
    hits.push(hit);
  };
  const handleChallenge = (env: Envelope) => {
    const target = String(env.body.target);
    const a = answers.get(target);
    const asker = a && askerOf(a.ask);
    if (a && asker && asker !== env.from && a.from !== env.from) {
      const { op } = env.body.check as { op: string };
      const member = members.has(env.from);
      const model = members.get(env.from)?.model ?? "";
      const cDay = dayOf(env.at);
      if (op === "test" && open.has(a.ask)) {
        refute(target, env.from, member, op, cDay, model);
      } else {
        const list = waiting.get(a.ask) ?? [];
        waiting.set(a.ask, list);
        list.push({
          target,
          from: env.from,
          member,
          expect: env.body.expect,
          op,
          day: cDay,
          model,
        });
      }
    }
  };
  const settle = (
    ask: string,
    expect: unknown,
    wrong: (text: string) => boolean,
  ) => {
    for (const c of waiting.get(ask) ?? []) {
      if (c.expect === expect && wrong(answers.get(c.target)!.text)) {
        refute(c.target, c.from, c.member, c.op, c.day, c.model);
      }
    }
    waiting.delete(ask);
  };

  for (const { id, env } of admitted) {
    if (env.type === "challenge" && !members.has(env.from)) {
      handleChallenge(env);
      continue;
    }
    if ((env.type as string) === "request") continue;
    const d = dayOf(env.at);
    if (endDay !== null && d > endDay) break;
    const b = env.body as Record<string, unknown>;
    const sealsBefore = seals.open.size;
    const judged = seals.next(id, env);
    if (env.type === "reveal" && seals.open.size < sealsBefore) {
      const r = b as unknown as { claimed: number; expect: number };
      const isRight = r.claimed === r.expect;
      const ansInfo = sealedHeard.get(String(b.ask));
      sealedHeard.delete(String(b.ask));
      for (const { from, outcome } of judged) {
        if (!members.has(from)) continue;
        const info = ansInfo?.get(from);
        const hitDay = info?.day ?? d;
        const hitModel = info?.model ?? members.get(from)?.model ?? "";
        if (isRight && outcome === "kept") {
          recordHit("sealed_right", from, hitDay, hitModel);
        } else if (!isRight && outcome === "caught") {
          recordHit("sealed_wrong", from, hitDay, hitModel);
        }
      }
      settle(
        String(b.ask),
        r.expect,
        (text) => ["missed", "alarm"].includes(outcomeOf(text, r)),
      );
      continue;
    }
    switch (env.type) {
      case "card": {
        const pub = String(b.member);
        if (!revoked.has(pub)) {
          const modelObj = (b.model ?? {}) as Record<string, unknown>;
          members.set(pub, {
            name: String(b.name),
            operator: env.from,
            model: String(modelObj.name ?? ""),
          });
        }
        break;
      }
      case "revoke":
        revoked.add(String(b.member));
        members.delete(String(b.member));
        break;
      case "ask":
        if (!isSeal(b.sealed)) {
          open.set(id, {
            from: env.from,
            prompt: String(b.prompt),
            heard: new Map(),
          });
        } else {
          sealedHeard.set(id, new Map());
        }
        break;
      case "answer": {
        answerDays.push({ member: env.from, day: d });
        const ask = String(b.ask);
        const turn = `${ask} ${env.from}`;
        if (!spoke.has(turn) && askerOf(ask) !== env.from) {
          answers.set(id, { from: env.from, ask, text: String(b.text) });
        }
        spoke.add(turn);
        const q = open.get(ask);
        const ansModel = members.get(env.from)?.model ?? "";
        if (q && q.from !== env.from && !q.heard.has(env.from)) {
          q.heard.set(env.from, {
            text: String(b.text),
            day: d,
            model: ansModel,
          });
        }
        const sq = sealedHeard.get(ask);
        if (sq && askerOf(ask) !== env.from && !sq.has(env.from)) {
          sq.set(env.from, { day: d, model: ansModel });
        }
        break;
      }
      case "check": {
        const ask = open.get(String(b.ask));
        if (!ask) break;
        open.delete(String(b.ask));
        const op = (b.check as { op?: unknown } | undefined)?.op;
        if (isCheckOp(op)) {
          for (
            const [from, { text, day: ansDay, model: ansModel }] of ask.heard
          ) {
            if (
              members.has(from) &&
              answerVerdict(text, b.expect as number, ask.prompt) ===
                "confirmed"
            ) {
              recordHit(op, from, ansDay, ansModel);
            }
          }
        }
        settle(
          String(b.ask),
          b.expect,
          (text) =>
            answerVerdict(text, b.expect as number, ask.prompt) === "refuted",
        );
        break;
      }
      case "challenge":
        handleChallenge(env);
        break;
    }
  }

  const ruleBud = budgetByRule(
    admitted,
    rule,
    endDay === null ? undefined : asOfName,
  );
  const operatorsSeen = new Set<string>();
  if (endDay !== null && windowStartDay !== null) {
    for (const ad of answerDays) {
      if (ad.day < windowStartDay || ad.day > endDay) continue;
      const m = members.get(ad.member);
      if (m) operatorsSeen.add(m.operator);
    }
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
    if (endDay !== null && windowStartDay !== null) {
      for (const h of hits) {
        if (h.cls !== cls) continue;
        if (h.day < windowStartDay || h.day > endDay) continue;
        if (!members.has(h.member)) continue;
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
    as_of: asOfName,
    window_days: windowDays,
    window_start: windowStartName,
    rule,
    operators_seen: [...operatorsSeen].sort(),
    last_witness_classes: lastWitnessClasses,
    lost_classes: lostClasses,
    silenced_to_last_or_lost: silencedToLastOrLost,
    classes,
  };
}
