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
