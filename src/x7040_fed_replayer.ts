// myc/src/x7040_fed_replayer.ts — the replayer of myc.fed/0 challenges.
//
// A challenge says: "the answer <target> states <claimed> (here is the
// <quote>); running <check> gives <expect>, which is not <claimed>". This
// module decides, from bytes alone, whether that reproduces. It is pure and
// deterministic: every hub runs it before storing a challenge, and every
// reader runs it again on replay, so a challenge counts because the program
// reproduces it, not because its signer was admitted (Warrant 3 §5: a
// challenge by `key:<hex>` is a thesis until a `replayer` reproduces it).
//
// In the repository's Warrant profile this program is the actor
// `checker sha256:<D>`, D the SHA-256 of this file's bytes; a change to this
// file is a new actor and needs the profile updated in the same change.

/** The deterministic programs a challenge may name. A new op is a new type of
 * check: every earlier replayer refuses it (SHAPE), so adding one changes no
 * stored log. */
export const CHECK_OPS = ["count", "arith"] as const;
export type CheckOp = typeof CHECK_OPS[number];

export const LIMITS = {
  quote: 400,
  text: 4000,
  needle: 64,
  arith: 64,
} as const;

/** An `arith` expression: non-negative integers joined by + and *, spaces
 * allowed, no parentheses; * binds tighter than +. */
export const ARITH = /^ *[0-9]{1,9}( *[+*] *[0-9]{1,9})* *$/;

/** Shape problems of a check object `{op, ...}` (as `<what>.check`). */
export function checkObjectShape(c: unknown, what: string): string[] {
  const p: string[] = [];
  if (typeof c !== "object" || c === null || Array.isArray(c)) {
    return [`${what}.check must be an object`];
  }
  const o = c as Record<string, unknown>;
  if (!CHECK_OPS.includes(o.op as CheckOp)) {
    return [`${what}.check.op must be one of ${CHECK_OPS.join(",")}`];
  }
  const want = o.op === "count" ? "needle,op,text" : "op,text";
  const keys = Object.keys(o).sort().join(",");
  if (keys !== want) {
    p.push(`${what}.check keys must be ${want} (got ${keys})`);
  }
  if (o.op === "arith") {
    if (
      typeof o.text !== "string" || o.text.length > LIMITS.arith ||
      !ARITH.test(o.text)
    ) {
      p.push(
        `${what}.check.text must be an arith expression (≤${LIMITS.arith})`,
      );
    }
    return p;
  }
  if (
    typeof o.text !== "string" || o.text.length === 0 ||
    o.text.length > LIMITS.text
  ) p.push(`${what}.check.text required (1..${LIMITS.text})`);
  if (
    typeof o.needle !== "string" || o.needle.length === 0 ||
    o.needle.length > LIMITS.needle
  ) p.push(`${what}.check.needle required (1..${LIMITS.needle})`);
  return p;
}

/** Shape problems of a challenge body (strings, without the SHAPE code). */
export function challengeShape(body: Record<string, unknown>): string[] {
  const p: string[] = [];
  if (typeof body.target !== "string" || !/^[0-9a-f]{64}$/.test(body.target)) {
    p.push("challenge.target must be an envelope id");
  }
  if (
    typeof body.quote !== "string" || body.quote.length === 0 ||
    body.quote.length > LIMITS.quote
  ) p.push(`challenge.quote required (1..${LIMITS.quote})`);
  if (!Number.isSafeInteger(body.claimed)) {
    p.push("challenge.claimed must be an integer");
  }
  if (!Number.isSafeInteger(body.expect)) {
    p.push("challenge.expect must be an integer");
  }
  p.push(...checkObjectShape(body.check, "challenge"));
  return p;
}

/** Run a check. `count`: non-overlapping occurrences of needle in text, left
 * to right, compared by UTF-16 code units. */
export function runCheck(
  c: { op: string; text: string; needle?: string },
): number {
  switch (c.op) {
    case "count": {
      const needle = c.needle ?? "";
      let n = 0;
      for (let i = c.text.indexOf(needle); i !== -1;) {
        n++;
        i = c.text.indexOf(needle, i + needle.length);
      }
      return n;
    }
    case "arith": {
      // Sum of products, left to right; refused (thrown) past 2^53.
      if (!ARITH.test(c.text)) throw new Error("not an arith expression");
      let sum = 0;
      for (const term of c.text.split("+")) {
        let prod = 1;
        for (const f of term.split("*")) prod *= Number(f.trim());
        sum += prod;
        if (!Number.isSafeInteger(prod) || !Number.isSafeInteger(sum)) {
          throw new Error("arith result is not a safe integer");
        }
      }
      return sum;
    }
  }
  throw new Error(`unknown check op ${c.op}`);
}

/** Whether `claimed` stands in `quote` as a whole integer token: not part of a
 * longer number, a decimal or a word ("4" is in "there are 4 r", not in
 * "14", "4.5" or "r4"). */
export function quotesInteger(quote: string, claimed: number): boolean {
  const s = String(claimed);
  for (let i = quote.indexOf(s); i !== -1; i = quote.indexOf(s, i + 1)) {
    const before = quote[i - 1] ?? "";
    const after = quote[i + s.length] ?? "";
    const next = quote[i + s.length + 1] ?? "";
    const glued = /[0-9A-Za-z_.-]/.test(before) ||
      /[0-9A-Za-z_]/.test(after) || (after === "." && /[0-9]/.test(next));
    if (!glued) return true;
  }
  return false;
}

export interface Reproduction {
  /** null = reproduces; otherwise `CODE detail`. */
  problem: string | null;
  /** What the check gave, when it ran. */
  got?: number;
}

/** Reproduce a challenge against the answer it targets and that answer's ask.
 * What a reproduction shows: the answer's text contains the quote, the quote
 * states `claimed`, the check's input is taken verbatim from the question,
 * and the check gives `expect`, which differs from `claimed`. Whether the
 * check measures what the question asks is left to the reader. */
export function reproduce(
  body: {
    quote: string;
    claimed: number;
    expect: number;
    check: { op: string; text: string; needle?: string };
  },
  answerText: string,
  askPrompt: string,
): Reproduction {
  if (!answerText.includes(body.quote)) {
    return { problem: "QUOTE_ABSENT the quote is not in the answer's text" };
  }
  if (!quotesInteger(body.quote, body.claimed)) {
    return {
      problem: "CLAIM_NOT_QUOTED the claimed number is not in the quote",
    };
  }
  if (!askPrompt.includes(body.check.text)) {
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
  if (got === body.claimed) {
    return {
      problem: "NO_CONTRADICTION the check agrees with the answer",
      got,
    };
  }
  return { problem: null, got };
}
