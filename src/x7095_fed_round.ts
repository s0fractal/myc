// myc/src/x7095_fed_round.ts — the question of a day's round, drawn from the day
// alone, so that any reader can rebuild it: letters in words, a sum, or a
// program and the number it prints.
//
// Most programs are faults that happened (MYC-19). Real faults live in strings,
// records and clocks, and the replayer runs whole numbers only: of 487 functions
// that the repairs in s0fractal/warrant's corpus (ACC-2) changed, it runs none
// as it stands. So each entry of FAULTS is a model: how the code decided before
// the repair (`was`) and since (`now`), over one whole number, with the day's
// hash choosing the sizes. A member is asked for the smallest number at which
// the two part, which is what a finding's test needs and what `run` settles.
//
// `finding` names the record the model was made from: a challenge in the store
// of that repository. That a model is true to it is the word of whoever wrote
// it, and is reviewed as such; nothing computes it.

import { integerTokens } from "./x7050_fed_check.ts";
import { runCheck } from "./x7040_fed_replayer.ts";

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

export interface Fault {
  repository: string;
  /** The first 12 hex of the challenge's id. */
  finding: string;
  /** What went wrong, with no number in it. */
  words: string;
  /** The bodies of `was(n)` and `now(n)`, the sizes drawn by `d`: `d(k, lo,
   * hi)` is the day's k-th number from lo to hi. */
  model: (d: (k: number, lo: number, hi: number) => number) => {
    was: string[];
    now: string[];
  };
}

export const FAULTS: readonly Fault[] = [
  {
    repository: "s0fractal/myc",
    finding: "d46aa248f516",
    words:
      "A limit must be a whole number. The value typed was rounded before it was looked at, so some that are not whole were taken. Here n is the value in tenths, and the result says whether it is taken.",
    model: (d) => {
      const lo = d(0, 2, 9), hi = lo + d(1, 5, 20);
      return {
        was: [`return ${lo} <= (n + 5) // 10 and (n + 5) // 10 <= ${hi}`],
        now: [`return n % 10 == 0 and ${lo} <= n // 10 and n // 10 <= ${hi}`],
      };
    },
  },
  {
    repository: "s0fractal/myc",
    finding: "bb05b6a0b9aa",
    words:
      "A member is a witness for some days after its answer. The days were counted from when the question was settled, not from the answer. Here n is today's day, and the result says whether the member is a witness.",
    model: (d) => {
      const said = d(0, 3, 30), settled = said + d(1, 2, 25), w = d(2, 20, 40);
      return {
        was: [`return ${settled} <= n and n < ${settled} + ${w}`],
        now: [`return ${settled} <= n and n < ${said} + ${w}`],
      };
    },
  },
  {
    repository: "s0fractal/myc",
    finding: "c2fd46c617f8",
    words:
      "A member may answer a few times on one day. The day was read once, when the pass began, though the pass can go on after midnight. Here n numbers the answers from zero, and the result is the day the answer is counted for.",
    model: (d) => {
      const at = 1440 - d(0, 20, 90), each = d(1, 7, 19);
      return {
        was: [`return ${at} // 1440`],
        now: [`return (${at} + n * ${each}) // 1440`],
      };
    },
  },
  {
    repository: "s0fractal/warrant",
    finding: "40fa7f5c0be1",
    words:
      "A record may be so many bytes long. What the program adds to it by itself was not counted. Here n is how many entries it adds, and the result says whether the record is filed.",
    model: (d) => {
      const body = d(0, 300, 900), entry = d(1, 41, 73);
      const most = body + entry * d(2, 4, 30) + d(3, 1, 40);
      return {
        was: [`return ${body} <= ${most}`],
        now: [`return ${body} + n * ${entry} <= ${most}`],
      };
    },
  },
  {
    repository: "s0fractal/warrant",
    finding: "dccff737983a",
    words:
      "An open brake must be found however far back it is. Only the newest merges were looked through, page by page. Here n is how many merges ago the brake was opened, and the result says whether it is found.",
    model: (d) => {
      const page = d(0, 11, 37), pages = d(1, 3, 9);
      return {
        was: [
          `for p in range(${pages}):`,
          `    if p * ${page} <= n and n < (p + 1) * ${page}:`,
          "        return 1",
          "return 0",
        ],
        now: ["return 1"],
      };
    },
  },
  {
    repository: "s0fractal/myc",
    finding: "e592d19636bf",
    words:
      "A member whose budget has come down to zero is asked nothing. The budget was read before the days that had passed were taken off. Here n is how many days have passed, and the result says whether the member is asked.",
    model: (d) => {
      const has = d(0, 40, 120), off = d(1, 5, 9);
      return {
        was: [`return ${has} > 0`],
        now: [
          `left = ${has}`,
          "for day in range(n):",
          `    left = left - left // ${off} - 1`,
          "return left > 0",
        ],
      };
    },
  },
  {
    repository: "s0fractal/myc",
    finding: "da6c1d52c26c",
    words:
      "A sum longer than the signed form allows is not sent. The program ran it all the same and stopped when it came to sign. Here n is how many terms the sum has, and the result says whether it is sent.",
    model: (d) => {
      const term = d(0, 2, 6), most = d(1, 50, 99);
      return {
        was: ["return 1"],
        now: [`return n * ${term} + (n - 1) * 3 <= ${most}`],
      };
    },
  },
  {
    repository: "s0fractal/interdict-mesh",
    finding: "26d052879117",
    words:
      "A count that was never taken is not a count of zero. Samples are taken every few seconds and the gap between them was read as zero. Here n is the second asked about, and the result is the count.",
    model: (d) => {
      const every = d(0, 4, 9), from = d(1, 2, 6), held = d(2, 11, 40);
      return {
        was: [
          `if n < ${from * every} or n % ${every} > 0:`,
          "    return 0",
          `return ${held} - n // ${every}`,
        ],
        now: [
          `if n < ${from * every}:`,
          "    return 0",
          `return ${held} - n // ${every}`,
        ],
      };
    },
  },
];

/** The most numbers a question's program tries. */
const TOP = 2000;

/** The program of `fault` for a day's hash, and what it prints. The sizes are
 * drawn again until the number printed stands nowhere in the program, for the
 * reading of an answer passes over the numbers of its question. */
export function faultProgram(
  fault: Fault,
  h: Uint8Array,
): string {
  const body = (lines: string[]) => lines.map((x) => `    ${x}`);
  for (let turn = 0; turn < 64; turn++) {
    const { was, now } = fault.model((k, lo, hi) => {
      const at = 16 + 2 * k;
      return lo + (((h[at] << 8) | h[at + 1]) + turn * 37) % (hi - lo + 1);
    });
    const text = [
      "def was(n):",
      ...body(was),
      "",
      "def now(n):",
      ...body(now),
      "",
      "def first():",
      `    for n in range(${TOP}):`,
      "        if was(n) != now(n):",
      "            return n",
      `    return ${TOP}`,
      "",
      "print(first())",
    ].join("\n");
    const gives = runCheck({ op: "run", text });
    if (!integerTokens(text).includes(gives)) return text;
  }
  throw new Error(`${fault.finding}: no sizes give a question`);
}

/** What a member is asked. */
export function faultPrompt(fault: Fault, text: string): string {
  return `A fault that happened, made small. ${fault.words}\n\n` +
    "`was` is how the code decided before the repair, `now` how it decides " +
    "since. At which smallest n do they part? It is the number this program " +
    "prints.\n\n```\n" + text + "\n```\n\n" +
    "Reply with the number first, then one sentence.";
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
  // From ROUND_RUN_FROM on, two days in three show a program: one of the faults,
  // or the loop.
  if (day >= ROUND_RUN_FROM && h[15] % 3 > 0) {
    const fault = FAULTS[h[24] % (FAULTS.length + 1)];
    if (fault) {
      const text = faultProgram(fault, h);
      return {
        prompt: faultPrompt(fault, text),
        seed,
        check: { op: "run", text },
      };
    }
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
