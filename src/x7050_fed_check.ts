// myc/src/x7050_fed_check.ts — the `check` type of myc.fed/0.
//
// A check settles a question with a checkable answer: the ask's own signer
// names a deterministic program (one of the replayer's ops) whose input is
// taken verbatim from the question, and the number it gives. A hub stores the
// check only when the program, run again, gives that number. Answers are then
// read against it (answerVerdict) and stances scored against the answers
// (stanceScore): a projection every reader recomputes from the log.
//
// The program itself is the replayer's (runCheck in x7040); this module adds
// no op, so the replayer's digest, and its actor in the profile, stay as they
// are.

import {
  CHECK_OPS,
  type CheckOp,
  LIMITS,
  runCheck,
} from "./x7040_fed_replayer.ts";

/** Shape problems of a check body (strings, without the SHAPE code). */
export function checkShape(body: Record<string, unknown>): string[] {
  const p: string[] = [];
  const keys = Object.keys(body).sort().join(",");
  if (keys !== "ask,check,expect") {
    p.push(`check body keys must be ask,check,expect (got ${keys})`);
  }
  if (typeof body.ask !== "string" || !/^[0-9a-f]{64}$/.test(body.ask)) {
    p.push("check.ask must be an envelope id");
  }
  if (!Number.isSafeInteger(body.expect)) {
    p.push("check.expect must be an integer");
  }
  const c = body.check as Record<string, unknown> | undefined;
  if (typeof c !== "object" || c === null || Array.isArray(c)) {
    p.push("check.check must be an object");
    return p;
  }
  if (!CHECK_OPS.includes(c.op as CheckOp)) {
    p.push(`check.check.op must be one of ${CHECK_OPS.join(",")}`);
    return p;
  }
  const ck = Object.keys(c).sort().join(",");
  if (ck !== "needle,op,text") {
    p.push(`check.check keys must be needle,op,text (got ${ck})`);
  }
  if (
    typeof c.text !== "string" || c.text.length === 0 ||
    c.text.length > LIMITS.text
  ) p.push(`check.check.text required (1..${LIMITS.text})`);
  if (
    typeof c.needle !== "string" || c.needle.length === 0 ||
    c.needle.length > LIMITS.needle
  ) p.push(`check.check.needle required (1..${LIMITS.needle})`);
  return p;
}

/** Reproduce a check against its ask. null = reproduces; else `CODE detail`. */
export function reproduceCheck(
  body: { expect: number; check: { op: string; text: string; needle: string } },
  askPrompt: string,
): { problem: string | null; got?: number } {
  if (!askPrompt.includes(body.check.text)) {
    return {
      problem: "CHECK_NOT_IN_ASK the check's text is not in the question",
    };
  }
  const got = runCheck(body.check);
  if (got !== body.expect) {
    return {
      problem: `NOT_REPRODUCED the check gives ${got}, not ${body.expect}`,
      got,
    };
  }
  return { problem: null, got };
}

/** The integer an answer states: its last whole integer token (not part of a
 * word, a longer number or a decimal), or null when it states none. */
export function statedInteger(text: string): number | null {
  let last: number | null = null;
  for (const m of text.matchAll(/[0-9]+/g)) {
    const i = m.index!;
    const before = text[i - 1] ?? "";
    const after = text[i + m[0].length] ?? "";
    const next = text[i + m[0].length + 1] ?? "";
    const glued = /[A-Za-z_.-]/.test(before) || /[A-Za-z_]/.test(after) ||
      (after === "." && /[0-9]/.test(next));
    if (glued) continue;
    const n = Number(m[0]);
    if (Number.isSafeInteger(n)) last = n;
  }
  return last;
}

export type AnswerVerdict = "confirmed" | "refuted" | "silent";

/** An answer read against its ask's check: confirmed when the integer it
 * states is the check's, refuted when it states another, silent otherwise. */
export function answerVerdict(text: string, expect: number): AnswerVerdict {
  const n = statedInteger(text);
  if (n === null) return "silent";
  return n === expect ? "confirmed" : "refuted";
}

/** A stance scored against the verdict of the answer it targets. */
export function stanceScore(
  stance: string,
  verdict: AnswerVerdict,
): "supported" | "contradicted" | "unscored" {
  if (verdict === "silent" || stance === "unsure") return "unscored";
  const right = (stance === "agree") === (verdict === "confirmed");
  return right ? "supported" : "contradicted";
}

/** Words a daily round draws from: common, mixed letters, no apostrophes. */
export const ROUND_WORDS = [
  "mississippi",
  "assessments",
  "strawberry",
  "raspberry",
  "bookkeeper",
  "committee",
  "possession",
  "parallel",
  "occurrence",
  "accommodate",
  "embarrass",
  "millennium",
  "questionnaire",
  "sufficient",
  "beginning",
  "address",
  "necessary",
  "successful",
  "tomorrow",
  "referee",
  "balloon",
  "coffee",
  "banana",
  "pepper",
  "cabbage",
  "giraffe",
  "horrible",
  "illusion",
  "kangaroo",
  "lollipop",
  "mammoth",
  "noodle",
  "rhythm",
  "season",
  "tennessee",
  "umbrella",
  "vacuum",
  "woodpecker",
] as const;

/** The checkable question of a day's round, derived from the day alone (so
 * any reader can rebuild it): two words, a letter that occurs in them, and
 * the check that settles it. */
export async function dailyQuestion(day: string): Promise<{
  prompt: string;
  seed: number;
  check: { op: "count"; text: string; needle: string };
}> {
  const h = new Uint8Array(
    await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(`myc.fed/0 round ${day}`),
    ),
  );
  const w1 = ROUND_WORDS[h[0] % ROUND_WORDS.length];
  let w2 = ROUND_WORDS[h[1] % ROUND_WORDS.length];
  if (w2 === w1) w2 = ROUND_WORDS[(h[1] + 1) % ROUND_WORDS.length];
  const text = `${w1} ${w2}`;
  const letters = [...new Set(text.replace(/ /g, ""))].sort();
  const needle = letters[h[2] % letters.length];
  return {
    prompt: `How many times does the letter '${needle}' appear in '${text}'? ` +
      "Reply with the number and one sentence.",
    seed: ((h[3] << 8) | h[4]) & 0x7fff,
    check: { op: "count", text, needle },
  };
}
