// myc/src/x7075_fed_door.ts — what a node still puts to a dormant member it
// runs (SPEC §5.2.2): a few sealed asks, and one answer of another member that
// can still be challenged. Both are bounded by the day, and both can bring the
// member back only by work of its own.

import { type Envelope, type Json, sha256Hex } from "./x7000_fed_envelope.ts";
import { programOf, reproduce, runCheck } from "./x7040_fed_replayer.ts";
import { isSeal, statedInteger } from "./x7050_fed_check.ts";
import type { View } from "./x7020_fed_node.ts";

/** Sealed asks a dormant member is put in one UTC day: a day's round has two. */
export const DOOR_SEALED = 2;
/** Answers of other members a dormant member is shown in one UTC day. */
export const DOOR_ANSWERS = 1;

type Entry = { id: string; env: Envelope };
const dayOf = (at: string) => at.slice(0, 10);

/** Of the asks waiting for `pub`, those the door lets through: sealed, not yet
 * opened, not its own, newest first, up to DOOR_SEALED less what it has
 * already answered on `day`. */
export function doorAsks(
  v: Pick<View, "asks" | "answers" | "reveals">,
  waiting: Entry[],
  pub: string,
  day: string,
): Entry[] {
  let left = DOOR_SEALED;
  for (const ask of v.asks) {
    if (!isSeal(ask.env.body.sealed)) continue;
    left -= (v.answers.get(ask.id) ?? []).filter((a) =>
      a.env.from === pub && dayOf(a.env.at) === day
    ).length;
  }
  return waiting.filter((x) =>
    isSeal(x.env.body.sealed) && !v.reveals.has(x.id) && x.env.from !== pub
  ).reverse().slice(0, Math.max(0, left));
}

/** The program a question itself states: its one fenced program, its one letter
 * count, or its one whole sum of products. null when it states none, or when
 * what stands there is a part of something this replayer does not run. */
export function checkIn(
  prompt: string,
): { op: string; text: string; needle?: string } | null {
  if (prompt.includes("```")) {
    const text = programOf(prompt);
    return text === null ? null : { op: "run", text };
  }
  const count = [...prompt.matchAll(/letters? '([^'])'[^']*'([^']+)'/gi)];
  if (count.length === 1) {
    return { op: "count", text: count[0][2], needle: count[0][1] };
  }
  const sums = [...prompt.matchAll(
    /(?<![\w.,]|[-+*/^%()]\s*)\d{1,9}(?: *[+*] *\d{1,9})+(?!\w|[.,]\d|\s*[-+*/^%()])/g,
  )];
  return count.length === 0 && sums.length === 1
    ? { op: "arith", text: sums[0][0] }
    : null;
}

/** The answer a dormant member is shown: of the newest ask that no check has
 * settled and whose question states its program, one first answer of another
 * member that states a number. Which one is chosen by a hash, never by
 * whether it is right: that is for the member to find. */
export async function doorAnswer(
  v: Pick<View, "asks" | "answers" | "challenges" | "checks">,
  pub: string,
): Promise<{ ask: Entry; answer: Entry } | null> {
  for (const ask of [...v.asks].reverse()) {
    const prompt = String(ask.env.body.prompt);
    if (isSeal(ask.env.body.sealed) || v.checks.has(ask.id)) continue;
    if (ask.env.from === pub || !checkIn(prompt)) continue;
    const spoke = new Set<string>([pub, ask.env.from]);
    let best: { key: string; answer: Entry } | null = null;
    for (const answer of v.answers.get(ask.id) ?? []) {
      if (spoke.has(answer.env.from)) continue;
      spoke.add(answer.env.from);
      if (statedInteger(String(answer.env.body.text), prompt) === null) {
        continue;
      }
      const mine = (v.challenges.get(answer.id) ?? []).some((c) =>
        c.env.from === pub
      );
      if (mine) continue;
      const key = await sha256Hex(`${pub} ${answer.id}`);
      if (best === null || key < best.key) best = { key, answer };
    }
    if (best) return { ask, answer: best.answer };
  }
  return null;
}

/** Challenges `pub` signed on `day`: what the log itself shows of its share. */
export function challengedOn(
  v: Pick<View, "challenges">,
  pub: string,
  day: string,
): number {
  return [...v.challenges.values()].flat().filter((c) =>
    c.env.from === pub && dayOf(c.env.at) === day
  ).length;
}

/** The verdict is asked for last: three local models asked for it first wrote
 * down a number before they had worked one out, and then worked out another. */
export function doorPrompt(question: string, answer: string): string {
  return [
    "Another model answered a question. First work out the result yourself, step by step, in a few lines.",
    "Then compare it with that answer and end with exactly one last line:",
    "RIGHT, or WRONG followed by the correct number in digits.",
    "",
    "QUESTION:",
    question,
    "",
    "ANSWER:",
    answer,
  ].join("\n");
}

/** The challenge a member's reply amounts to, or null. The node writes down
 * only the program the question states; the number is the member's own, and
 * unless that program gives the same one, nothing is filed. */
export function challengeFrom(
  target: string,
  prompt: string,
  answer: string,
  reply: string,
): Record<string, Json> | null {
  const said = reply.trim().split("\n").at(-1)!.match(
    /^[^A-Za-z0-9]*WRONG\b[^0-9-]*(-?\d+)(?![\w.,]\d|\w)/i,
  );
  const check = checkIn(prompt);
  const claimed = statedInteger(answer, prompt);
  if (!said || !check || claimed === null) return null;
  let expect: number;
  try {
    expect = runCheck(check);
  } catch {
    return null;
  }
  if (expect !== Number(said[1])) return null;
  const body = { target, quote: String(claimed), claimed, check, expect };
  return reproduce(body, answer, prompt).problem === null ? body : null;
}
