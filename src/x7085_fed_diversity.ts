// myc/src/x7085_fed_diversity.ts — Behavioral diversity projection over the
// admitted myc.fed/0 log (MYC-17).
//
// Declared operator and model strings are cheap to vary. Two members that are
// both right show nothing about each other: the truth is common to all. Two that
// miss the same asks in the same way do. So a pair is measured on the settled
// asks both spoke to and at least one of them missed, and agrees where both gave
// the same wrong answer (the same number, the same wrong call of a sealed
// statement). Pairs with rho >= threshold collapse into clusters by
// single-linkage union-find; a pair with too few misses is not measured, which
// is not the same as independent. Nothing here rewrites the log or alters §5.2
// budgets.

import { dayGiven } from "./x7060_fed_budget.ts";
import type { Envelope } from "./x7000_fed_envelope.ts";
import { answerVerdict, isSeal, statedInteger } from "./x7050_fed_check.ts";
import { SealReader } from "./x7055_fed_seal.ts";

export const DIVERSITY_THRESHOLD_BPS = 8500;
export const DIVERSITY_MIN_SHARED = 3;

/** Outcomes that say a member was right; every other recorded one is a miss. */
const RIGHT = new Set(["confirmed", "caught", "kept"]);

export interface DiversityOptions {
  asOf?: string;
  thresholdBps?: number;
  minShared?: number;
}

export interface DiversityPair {
  members: [string, string];
  /** Settled asks both spoke to and at least one of them missed. */
  shared: number;
  /** Those of them that both missed in the same way. */
  agree: number;
  rho_bps: number;
  correlated: boolean;
}

export interface DiversityCluster {
  members: string[];
  models: string[];
  operators: string[];
  size: number;
}

export interface DiversityReport {
  as_of: string;
  threshold_bps: number;
  min_shared: number;
  settled_asks: number;
  raw_members: number;
  raw_operators: number;
  /** Clusters: an upper bound while pairs are left unmeasured. */
  effective_families: number;
  effective_ratio_bps: number;
  unmeasured_pairs: number;
  monoculture_pairs: DiversityPair[];
  pairs: DiversityPair[];
  clusters: DiversityCluster[];
}

const dayOf = (at: string) => Math.floor(Date.parse(at) / 86_400_000);
const dayName = (d: number) =>
  new Date(d * 86_400_000).toISOString().slice(0, 10);

/** Compute behavioral diversity over settled open checks and revealed sealed
 * asks up to `asOf`, ignoring non-member challenge timestamps for the default
 * clock (matching §5.2 budgets). */
export function diversity(
  admitted: { id: string; env: Envelope }[],
  opts: DiversityOptions = {},
): DiversityReport {
  const thresholdBps = opts.thresholdBps ?? DIVERSITY_THRESHOLD_BPS;
  const minShared = opts.minShared ?? DIVERSITY_MIN_SHARED;
  if (
    !Number.isSafeInteger(thresholdBps) || thresholdBps < 1 ||
    thresholdBps > 10000
  ) {
    throw new Error(
      `INVALID_THRESHOLD ${thresholdBps} (expected an integer in [1, 10000])`,
    );
  }
  if (!Number.isSafeInteger(minShared) || minShared < 1) {
    throw new Error(
      `INVALID_MIN_SHARED ${minShared} (expected a positive integer)`,
    );
  }

  // First pass: discover default `as_of`, ignoring non-member challenges and
  // `request` envelopes so untrusted timestamps cannot move the clock.
  const known = new Set<string>();
  const revokedEarly = new Set<string>();
  let lastDay: number | null = null;
  for (const { env } of admitted) {
    if (env.type === "challenge" && !known.has(env.from)) continue;
    if ((env.type as string) === "request") continue;
    const d = dayOf(env.at);
    if (lastDay === null || d > lastDay) lastDay = d;
    const b = env.body as Record<string, unknown>;
    if (env.type === "card") {
      const pub = String(b.member);
      if (!revokedEarly.has(pub)) known.add(pub);
    } else if (env.type === "revoke") {
      const pub = String(b.member);
      revokedEarly.add(pub);
      known.delete(pub);
    }
  }
  const endDay = opts.asOf !== undefined ? dayGiven(opts.asOf) : lastDay;
  const asOfName = endDay === null ? "" : dayName(endDay);

  const members = new Map<
    string,
    { name: string; operator: string; model: string }
  >();
  const revoked = new Set<string>();
  const open = new Map<
    string,
    { from: string; prompt: string; heard: Map<string, string> }
  >();
  const seals = new SealReader();
  const outcomes = new Map<string, Map<string, string>>();
  const settledAsks = new Set<string>();

  const recordOutcome = (pub: string, askId: string, label: string) => {
    let map = outcomes.get(pub);
    if (!map) {
      map = new Map();
      outcomes.set(pub, map);
    }
    if (!map.has(askId)) map.set(askId, label);
  };

  for (const { id, env } of admitted) {
    if (env.type === "challenge" && !members.has(env.from)) continue;
    if ((env.type as string) === "request") continue;
    const d = dayOf(env.at);
    if (endDay !== null && d > endDay) break;
    const b = env.body as Record<string, unknown>;
    const sealsBefore = seals.open.size;
    const judged = seals.next(id, env);
    if (env.type === "reveal" && seals.open.size < sealsBefore) {
      const askId = String(b.ask);
      settledAsks.add(askId);
      for (const j of judged) {
        if (j.outcome !== "silent") recordOutcome(j.from, askId, j.outcome);
      }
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
      case "revoke": {
        const pub = String(b.member);
        revoked.add(pub);
        members.delete(pub);
        break;
      }
      case "ask":
        if (!isSeal(b.sealed)) {
          open.set(id, {
            from: env.from,
            prompt: String(b.prompt),
            heard: new Map(),
          });
        }
        break;
      case "answer": {
        const askId = String(b.ask);
        const q = open.get(askId);
        if (q && q.from !== env.from && !q.heard.has(env.from)) {
          q.heard.set(env.from, String(b.text));
        }
        break;
      }
      case "check": {
        const askId = String(b.ask);
        const ask = open.get(askId);
        if (!ask) break;
        open.delete(askId);
        settledAsks.add(askId);
        for (const [from, text] of ask.heard) {
          const verdict = answerVerdict(text, b.expect as number, ask.prompt);
          if (verdict === "silent") continue;
          recordOutcome(
            from,
            askId,
            verdict === "refuted"
              ? `refuted ${statedInteger(text, ask.prompt)}`
              : verdict,
          );
        }
        break;
      }
    }
  }

  // Only non-revoked members with at least one settled outcome enter clustering.
  const active = [...members.keys()]
    .filter((pub) => outcomes.has(pub) && outcomes.get(pub)!.size > 0)
    .sort();
  const operators = new Set(active.map((pub) => members.get(pub)!.operator));

  const parent = new Map<string, string>(active.map((pub) => [pub, pub]));
  const find = (x: string): string => {
    let cur = x;
    while (parent.get(cur) !== cur) cur = parent.get(cur)!;
    while (parent.get(x) !== cur) {
      const next = parent.get(x)!;
      parent.set(x, cur);
      x = next;
    }
    return cur;
  };

  const pairs: DiversityPair[] = [];
  let unmeasured = 0;
  for (let i = 0; i < active.length; i++) {
    const a = active[i];
    const ma = outcomes.get(a)!;
    for (let j = i + 1; j < active.length; j++) {
      const b = active[j];
      const mb = outcomes.get(b)!;
      let shared = 0;
      let agree = 0;
      for (const [askId, va] of ma) {
        const vb = mb.get(askId);
        if (vb === undefined || (RIGHT.has(va) && RIGHT.has(vb))) continue;
        shared++;
        if (va === vb) agree++;
      }
      if (shared < minShared) {
        unmeasured++;
        continue;
      }
      const rhoBps = Math.floor((agree * 10000) / shared);
      const correlated = agree * 10000 >= thresholdBps * shared;
      if (correlated) {
        const ra = find(a);
        const rb = find(b);
        if (ra !== rb) parent.set(rb, ra);
      }
      pairs.push({
        members: [a, b],
        shared,
        agree,
        rho_bps: rhoBps,
        correlated,
      });
    }
  }

  const grouped = new Map<string, string[]>();
  for (const pub of active) {
    const root = find(pub);
    const list = grouped.get(root) ?? [];
    list.push(pub);
    grouped.set(root, list);
  }
  const clusters: DiversityCluster[] = [...grouped.values()]
    .map((ms) => {
      const sorted = [...ms].sort();
      return {
        members: sorted,
        models: [...new Set(sorted.map((p) => members.get(p)!.model))].sort(),
        operators: [...new Set(sorted.map((p) => members.get(p)!.operator))]
          .sort(),
        size: sorted.length,
      };
    })
    .sort((x, y) => y.size - x.size || (x.members[0] < y.members[0] ? -1 : 1));

  const rawMembers = active.length;
  const effectiveFamilies = clusters.length;
  const effectiveRatioBps = rawMembers === 0
    ? 0
    : Math.floor((effectiveFamilies * 10000) / rawMembers);

  return {
    as_of: asOfName,
    threshold_bps: thresholdBps,
    min_shared: minShared,
    settled_asks: settledAsks.size,
    raw_members: rawMembers,
    raw_operators: operators.size,
    effective_families: effectiveFamilies,
    effective_ratio_bps: effectiveRatioBps,
    unmeasured_pairs: unmeasured,
    monoculture_pairs: pairs.filter((p) => p.correlated),
    pairs,
    clusters,
  };
}
