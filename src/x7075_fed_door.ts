// myc/src/x7075_fed_door.ts — what a node still puts to a dormant member it
// runs (SPEC §5.2.3): a few sealed asks, and one answer of another member that
// can still be challenged. Both are bounded by the day, and both can bring the
// member back only by work of its own.

import { type Envelope, type Json, sha256Hex } from "./x7000_fed_envelope.ts";
import {
  checkObjectShape,
  programOf,
  reproduce,
  runCheck,
} from "./x7040_fed_replayer.ts";
import { isSeal, statedInteger } from "./x7050_fed_check.ts";
import type { View } from "./x7020_fed_node.ts";

/** Sealed asks a dormant member is put in one UTC day: a day's round has two. */
export const DOOR_SEALED = 2;
/** Answers of other members a dormant member is shown in one UTC day. */
export const DOOR_ANSWERS = 1;

type Entry = { id: string; env: Envelope };
const dayOf = (at: string) => at.slice(0, 10);

/** What a node has put to its dormant members, by UTC day and key: the sealed
 * asks, each true once a hub took the answer, and how many answers of others
 * were shown. The log alone does not tell: its listing can lag what a hub took
 * (SPEC §9), and an answer called right leaves nothing there. */
export type DoorDays = Record<
  string,
  Record<string, { asks: Record<string, boolean>; shown: number }>
>;
/** Where that is kept. `next` gets what is kept now, and no other pass writes
 * between: two programs of one node share the day's work. */
export type DoorBook = (
  next: (now: DoorDays) => DoorDays,
) => Promise<DoorDays>;

export const isDoorDays = (x: unknown): boolean => {
  const obj = (o: unknown): o is Record<string, unknown> =>
    typeof o === "object" && o !== null && !Array.isArray(o);
  return obj(x) &&
    Object.values(x).every((day) =>
      obj(day) &&
      Object.values(day).every((m) =>
        obj(m) && Number.isSafeInteger(m.shown) && obj(m.asks) &&
        Object.values(m.asks).every((sent) => typeof sent === "boolean")
      )
    );
};

/** A book for one process. */
export function bookInMemory(): DoorBook {
  let days: DoorDays = {};
  return (next) => Promise.resolve(days = next(days));
}

const NOTHING = { asks: {}, shown: 0 };
const kept = (days: DoorDays, day: string, pub: string) =>
  days[day]?.[pub] ?? NOTHING;

/** Write down for `pub` what `alter` gives, or nothing when it gives null.
 * Days before yesterday are let go: no listing lags so long. */
export async function noteDoor(
  book: DoorBook,
  day: string,
  pub: string,
  alter: (
    now: { asks: Record<string, boolean>; shown: number },
  ) => { asks: Record<string, boolean>; shown: number } | null,
): Promise<boolean> {
  let done = false;
  const yesterday = new Date(Date.parse(`${day}T00:00:00Z`) - 86_400_000)
    .toISOString().slice(0, 10);
  await book((days) => {
    const then = alter(kept(days, day, pub));
    if (then === null) return days;
    done = true;
    return {
      ...Object.fromEntries(
        Object.entries(days).filter(([d]) => d >= yesterday),
      ),
      [day]: { ...days[day], [pub]: then },
    };
  });
  return done;
}

/** The sealed asks `pub` was put on `day`, by the log and by the book: one ask
 * that stands in both is counted once. */
export function putOn(
  v: Pick<View, "asks" | "answers">,
  days: DoorDays,
  pub: string,
  day: string,
): Set<string> {
  const put = new Set(Object.keys(kept(days, day, pub).asks));
  for (const ask of v.asks) {
    if (!isSeal(ask.env.body.sealed)) continue;
    const said = (v.answers.get(ask.id) ?? []).some((a) =>
      a.env.from === pub && dayOf(a.env.at) === day
    );
    if (said) put.add(ask.id);
  }
  return put;
}

/** Whether a hub took the answer of `pub` to `ask`, by the book. */
export const sentTo = (days: DoorDays, pub: string, ask: string): boolean =>
  Object.values(days).some((d) => d[pub]?.asks[ask] === true);

/** Whether the sealed `ask` still waits for the dormant `pub` on `day`: no
 * answer of its own is known, and its share leaves room for one. */
export function stillOwed(
  v: Pick<View, "asks" | "answers">,
  days: DoorDays,
  pub: string,
  day: string,
  ask: string,
): boolean {
  if (sentTo(days, pub, ask)) return false;
  if ((v.answers.get(ask) ?? []).some((a) => a.env.from === pub)) return false;
  const put = putOn(v, days, pub, day);
  return put.has(ask) || put.size < DOOR_SEALED;
}

/** Of the asks waiting for `pub`, those the door lets through: sealed, not yet
 * opened, not its own, not put to it before, newest first. How many of them
 * its share still allows is asked as each is taken. */
export function doorAsks(
  v: Pick<View, "asks" | "answers" | "reveals">,
  waiting: Entry[],
  pub: string,
  day: string,
  days: DoorDays,
): Entry[] {
  const put = putOn(v, days, pub, day);
  return waiting.filter((x) =>
    isSeal(x.env.body.sealed) && !v.reveals.has(x.id) && x.env.from !== pub &&
    !put.has(x.id) && !sentTo(days, pub, x.id)
  ).reverse().slice(0, DOOR_SEALED);
}

/** The program a question itself states: its one fenced program, its one letter
 * count, or its one whole sum of products. null when it states none, or when
 * what stands there is no program of §5.4, more than a challenge may carry
 * (§4, `SHAPE`), or a part of something else: a
 * question nobody can challenge would take the day's one answer from another. */
export function checkIn(
  prompt: string,
): { op: string; text: string; needle?: string } | null {
  const check = statedIn(prompt);
  if (!check || checkObjectShape(check, "challenge").length) return null;
  try {
    runCheck(check);
    return check;
  } catch {
    return null;
  }
}

function statedIn(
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

/** Whether the dormant `pub` is still to be shown an answer on `day`: there is
 * one to show, and neither the book nor the log has it down as shown. */
export async function answerOwed(
  v: Pick<View, "asks" | "answers" | "challenges" | "checks">,
  days: DoorDays,
  pub: string,
  day: string,
): Promise<boolean> {
  const shown = Math.max(kept(days, day, pub).shown, challengedOn(v, pub, day));
  return shown < DOOR_ANSWERS && await doorAnswer(v, pub) !== null;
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
  // The line it was asked for and nothing beside it, marks apart: what stands
  // near a number (".5", "5%", "5 or 6", "not 5") makes it another one.
  const said = reply.trim().split("\n").at(-1)!.match(
    /^[\s*_`"'#>-]*WRONG[\s*_`"':=,(—–]+(-?\d+)[\s*_`"')]*[.!]?[\s*_`"')]*$/i,
  );
  const check = checkIn(prompt);
  const claimed = statedInteger(answer, prompt);
  if (!said || !check || claimed === null) return null;
  const expect = runCheck(check);
  if (expect !== Number(said[1])) return null;
  const body = { target, quote: String(claimed), claimed, check, expect };
  return reproduce(body, answer, prompt).problem === null ? body : null;
}
