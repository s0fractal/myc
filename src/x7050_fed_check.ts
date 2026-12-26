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
  checkObjectShape,
  LIMITS,
  runCheck,
  takenFrom,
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
  p.push(...checkObjectShape(body.check, "check"));
  return p;
}

/** Whether an ask's `sealed` is a seal (x7055). */
export function isSeal(s: unknown): s is string {
  return typeof s === "string" && /^[0-9a-f]{64}$/.test(s);
}

/** Shape problems of a reveal body (x7055), without the SHAPE code. */
export function revealShape(body: Record<string, unknown>): string[] {
  const p: string[] = [];
  const keys = Object.keys(body).sort().join(",");
  if (keys !== "ask,check,claimed,expect,salt,statement") {
    p.push(
      `reveal body keys must be ask,check,claimed,expect,salt,statement (got ${keys})`,
    );
  }
  if (typeof body.ask !== "string" || !/^[0-9a-f]{64}$/.test(body.ask)) {
    p.push("reveal.ask must be an envelope id");
  }
  if (typeof body.salt !== "string" || !/^[0-9a-f]{32}$/.test(body.salt)) {
    p.push("reveal.salt must be 32 lowercase hex");
  }
  if (
    typeof body.statement !== "string" || body.statement.length === 0 ||
    body.statement.length > LIMITS.text
  ) p.push(`reveal.statement required (1..${LIMITS.text})`);
  for (const k of ["claimed", "expect"]) {
    if (!Number.isSafeInteger(body[k])) {
      p.push(`reveal.${k} must be an integer`);
    }
  }
  p.push(...checkObjectShape(body.check, "reveal"));
  return p;
}

/** Reproduce a check against its ask. null = reproduces; else `CODE detail`. */
export function reproduceCheck(
  body: {
    expect: number;
    check: { op: string; text: string; needle?: string };
  },
  askPrompt: string,
): { problem: string | null; got?: number } {
  if (!takenFrom(askPrompt, body.check)) {
    return {
      problem: "CHECK_NOT_IN_ASK the check's text is not in the question",
    };
  }
  let got: number;
  try {
    got = runCheck(body.check);
  } catch (err) {
    return {
      problem: `NOT_REPRODUCED the check does not run: ${
        (err as Error).message
      }`,
    };
  }
  if (got !== body.expect) {
    return {
      problem: `NOT_REPRODUCED the check gives ${got}, not ${body.expect}`,
      got,
    };
  }
  return { problem: null, got };
}

/** Whole integer tokens of a text, in order: not part of a word, a longer
 * number or a decimal ("4" is in "there are 4 r", not in "r4" or "4.5"). */
export function integerTokens(text: string): number[] {
  const out: number[] = [];
  for (const m of text.matchAll(/[0-9]+/g)) {
    const i = m.index!;
    const before = text[i - 1] ?? "";
    const after = text[i + m[0].length] ?? "";
    const next = text[i + m[0].length + 1] ?? "";
    const glued = /[A-Za-z_.-]/.test(before) || /[A-Za-z_]/.test(after) ||
      (after === "." && /[0-9]/.test(next));
    if (glued) continue;
    const n = Number(m[0]);
    if (Number.isSafeInteger(n)) out.push(n);
  }
  return out;
}

/** The integer an answer states: its first whole integer token that is not
 * a number of the question itself (an answer that repeats "439 * 31 + 425"
 * before or after its result is read by the result), or null. */
export function statedInteger(text: string, question = ""): number | null {
  const given = new Set(integerTokens(question));
  return integerTokens(text).find((n) => !given.has(n)) ?? null;
}

export type AnswerVerdict = "confirmed" | "refuted" | "silent";

/** An answer read against its ask's check: confirmed when the integer it
 * states is the check's, refuted when it states another, silent otherwise. */
export function answerVerdict(
  text: string,
  expect: number,
  question = "",
): AnswerVerdict {
  const n = statedInteger(text, question);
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

/** The first day whose round may be arithmetic; earlier days keep the
 * letter-count question they were asked. */
export const ROUND_MIX_FROM = "2026-12-17";

/** The first day whose round may show a program and ask what it prints. Until
 * then no round asked one, and no member had shown that it can tell. */
export const ROUND_RUN_FROM = "2027-01-05";

/** A short program drawn from a day's hash: a loop with a branch, so its number
 * is worked out and not looked up: three rounds of it on one day, ten on another. No number it prints stands in it: the
 * reading of an answer passes over the numbers of its question. */
export function dailyProgram(h: Uint8Array): string {
  const n = 3 + (h[11] % 8), a = 2 + (h[12] % 2), c = 1 + (h[14] % 5);
  for (let b = 2 + (h[13] % 8);; b++) {
    const text = [
      "def f(n):",
      `    total = ${c}`,
      "    for i in range(1, n + 1):",
      `        if i % ${a} == 0:`,
      `            total += i * ${b}`,
      "        else:",
      "            total -= i",
      "    return total",
      "",
      `print(f(${n}))`,
    ].join("\n");
    const gives = runCheck({ op: "run", text });
    if (!integerTokens(text).includes(gives) && gives > 0) return text;
  }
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
  check: { op: "count"; text: string; needle: string } | {
    op: "arith" | "run";
    text: string;
  };
}> {
  const h = new Uint8Array(
    await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(`myc.fed/0 round ${day}`),
    ),
  );
  const seed = ((h[3] << 8) | h[4]) & 0x7fff;
  // From ROUND_RUN_FROM on, one day in three shows a program.
  if (day >= ROUND_RUN_FROM && h[15] % 3 === 0) {
    const text = dailyProgram(h);
    return {
      prompt: "What number does this program print?\n\n```\n" + text +
        "\n```\n\nReply with the number first, then one sentence.",
      seed,
      check: { op: "run", text },
    };
  }
  // From ROUND_MIX_FROM on, one day in two (by the day's hash) asks an
  // arithmetic question instead: a * b + c, settled by the arith op.
  if (day >= ROUND_MIX_FROM && h[5] % 2 === 0) {
    const a = 11 + (((h[6] << 8) | h[7]) % 989);
    const b = 11 + (h[8] % 89);
    const c = ((h[9] << 8) | h[10]) % 1000;
    const text = `${a} * ${b} + ${c}`;
    return {
      prompt: `What is ${text}? ` +
        "Reply with the number (digits only, no separators) and one sentence.",
      seed,
      check: { op: "arith", text },
    };
  }
  const w1 = ROUND_WORDS[h[0] % ROUND_WORDS.length];
  let w2 = ROUND_WORDS[h[1] % ROUND_WORDS.length];
  if (w2 === w1) w2 = ROUND_WORDS[(h[1] + 1) % ROUND_WORDS.length];
  const text = `${w1} ${w2}`;
  const letters = [...new Set(text.replace(/ /g, ""))].sort();
  const needle = letters[h[2] % letters.length];
  return {
    prompt: `How many times does the letter '${needle}' appear in '${text}'? ` +
      "Reply with the number and one sentence.",
    seed,
    check: { op: "count", text, needle },
  };
}
