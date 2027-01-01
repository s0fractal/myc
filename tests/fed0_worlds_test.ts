// myc/tests/fed0_worlds_test.ts — one random log, two readers: src/ and
// tests/fed0_reader.py, which shares no code with it, must give every
// envelope the same verdict and the members the same budgets. The logs hold
// what the vectors do not: values at a limit, letters outside ASCII, moments
// that do not exist, keys under which anyone can sign, and envelopes with more
// than one thing wrong. What both readers get wrong is not seen here.
//
//   deno run -A tests/fed0_worlds_test.ts FIRST COUNT    # more worlds

import {
  canonical,
  DOMAIN,
  type Envelope,
  envelopeId,
  type Json,
  type KeyPair,
  keyPairFromSeed,
  sha256Hex,
  sign,
  toHex,
} from "../src/x7000_fed_envelope.ts";
import {
  judge,
  type MemberState,
  replay,
  type Roster,
} from "../src/x7010_fed_hub.ts";
import { budgets } from "../src/x7060_fed_budget.ts";
import { catches, sealOf } from "../src/x7055_fed_seal.ts";
import { diversity } from "../src/x7085_fed_diversity.ts";
import {
  returns,
  silenceByRule,
  witnesses,
} from "../src/x7070_fed_selection.ts";
import { selectRoundEnvelopes } from "../src/x7040_fed_warrant.ts";
import { runProgram } from "../src/x7040_fed_replayer.ts";

type Body = Record<string, unknown>;
export interface World {
  roster: Roster;
  log: unknown[];
  as_of?: string;
}

/** Keys of small order: R = the identity and S = 0 pass for one message in
 * their order, for the identity itself for every one. */
const WEAK = [
  "01" + "00".repeat(31),
  "00".repeat(32),
  "ec" + "ff".repeat(30) + "7f",
  "ee" + "ff".repeat(30) + "7f",
  "01" + "00".repeat(30) + "80",
  "ed" + "ff".repeat(30) + "7f",
  "26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05",
  "c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac03fa",
];

/** Every verdict SPEC.md names, but the hub's own NOT_YET and RATE_LIMITED. */
const CODES =
  ("ADMITTED DUPLICATE SHAPE TOO_LARGE BAD_SIGNATURE NOT_OPERATOR " +
    "OPERATOR_AS_MEMBER REBOUND REVOKED UNKNOWN_MEMBER NOT_BINDING_OPERATOR " +
    "NOT_MEMBER NOT_PARTY UNKNOWN_REF NOT_ANSWER QUOTE_ABSENT CLAIM_NOT_QUOTED " +
    "CHECK_NOT_IN_ASK NOT_REPRODUCED NO_CONTRADICTION NOT_ASK NOT_ASKER " +
    "NOT_SEALED SEAL_MISMATCH STATEMENT_NOT_IN_ASK CHECK_NOT_IN_STATEMENT")
    .split(" ");

const PROGRAM =
  "def f(n: int) -> int:\n    total = 0\n    for i in range(n):\n        total += i\n    return total";

async function keys(): Promise<KeyPair[]> {
  const names = ["op", "op2", "a", "b", "c", "d", "x"];
  const seeds = names.map((n) => sha256Hex(`myc.fed/0 vector key ${n}`));
  return await Promise.all((await Promise.all(seeds)).map(keyPairFromSeed));
}
const KEYS = await keys();
const [OP, OP2, A, B, C, D, X] = KEYS;
const SIGNERS = new Map(
  await Promise.all(
    KEYS.map(async (k) =>
      [
        k.pub,
        await crypto.subtle.importKey(
          "pkcs8",
          Uint8Array.from(
            k.priv.match(/../g)!,
            (x) => parseInt(x, 16),
          ) as BufferSource,
          { name: "Ed25519" },
          false,
          ["sign"],
        ),
      ] as const
    ),
  ),
);

function random(seed: number): (n: number) => number { // mulberry32
  let state = seed + 1;
  return (n) => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % n;
  };
}

export async function world(seed: number): Promise<World> {
  const rnd = random(seed);
  const pick = <T>(xs: readonly T[]): T => xs[rnd(xs.length)];
  const odd = (n: number) => rnd(n) === 0;

  const roster: Roster = {
    v: "myc.fed/0",
    operators: [OP, OP2].map((k) => ({ key: k.pub, name: "", since: "" })),
  };
  const log: unknown[] = [];
  // What stands so far, so that most of what comes next speaks of it.
  const stands = new Map<string, Envelope>();
  const members = new Map<string, MemberState>();
  const look = {
    has: (i: string) => Promise.resolve(stands.has(i)),
    get: (i: string) => Promise.resolve(stands.get(i) ?? null),
    member: (p: string) => Promise.resolve(members.get(p) ?? null),
  };
  const made: { id: string; env: Envelope }[] = [];
  const secrets = new Map<string, Body>();
  let ms = Date.UTC(2026, 11, 1) + rnd(86_400) * 1000;

  const at = () => {
    if (odd(40)) {
      return pick([
        "2026-02-30T00:00:00Z",
        "2026-13-01T00:00:00Z",
        "2026-12-02T24:00:00Z",
        "2026-12-02T23:59:60Z",
        "2026-12-02T10:00:00z",
        "2026-12-02T10:00:00.0Z",
        "2026-12-02T10:00:00Z\n",
        "2028-02-29T10:00:00Z",
        "0000-01-01T00:00:00Z",
        "+010000-01-01T00:00:00Z",
      ]);
    }
    ms += pick([0, 1, 60, 3600, 20_000, 90_000, 200_000, -50_000]) * 1000;
    return new Date(ms).toISOString().slice(0, 19) + "Z";
  };

  const post = async (k: KeyPair | string, type: string, body: Body) => {
    const from = typeof k === "string" ? k : k.pub;
    const e: Body = { v: "myc.fed/0", type, from, at: at(), body };
    let sig = "01" + "00".repeat(63);
    try {
      if (typeof k !== "string") {
        const said = new TextEncoder().encode(DOMAIN + canonical(e));
        sig = toHex(
          new Uint8Array(
            await crypto.subtle.sign(
              "Ed25519",
              SIGNERS.get(k.pub)!,
              said as BufferSource,
            ),
          ),
        );
      }
    } catch {
      /* a value no envelope can carry: refused before its signature */
    }
    const env = { ...e, sig } as unknown as Envelope;
    if (odd(80)) env.sig = sig.replace(/^../, (h) => h === "00" ? "01" : "00");
    if (odd(200)) delete (env as unknown as Body).v;
    if (odd(200)) (env as unknown as Body).sig = [sig];
    if (odd(100)) {
      log.push(pick([
        null,
        [],
        "",
        0,
        { ...env, body: null },
        {
          ...env,
          body: [],
        },
        { ...env, body: "" },
        { ...env, from: [from] },
        [env],
      ]));
    }
    log.push(env);
    if (odd(30)) log.push(env);
    const j = await judge(env, roster, look);
    if (j.ok) stands.set(j.id!, env);
    if (j.member) members.set(j.member.pub, j.member.state);
    if (j.id && (j.ok || odd(12))) made.push({ id: j.id, env });
    return j.id;
  };

  const ofType = (t: string) => made.filter((m) => m.env.type === t);
  const id = (t: string) =>
    odd(25) ? "0".repeat(64) : (pick(
      odd(25) ? made : ofType(t).slice(-6),
    ) ?? { id: "f".repeat(64) }).id;

  const someone = () =>
    odd(12) ? X : odd(25) ? pick(WEAK) : pick([OP, OP, A, A, B, B, C, D, OP2]);
  const party = () => odd(15) ? X : pick([OP, OP2, A, B, C]);
  const long = (n: number) => pick(["x", "ї", "😀", "\u2028"]).repeat(n);

  const glue = () =>
    pick([
      "",
      " ",
      "\n",
      "-",
      ".",
      "r",
      "ї",
      "_",
      "'",
      "0",
      "…",
      "\u00a0",
      "٣",
      ".5",
      ".x",
    ]);
  const number = (n: number) =>
    odd(5) ? `${glue()}${n}${glue()}${odd(3) ? "5" : ""}` : String(n);

  const question = () => {
    const a = 2 + rnd(30), b = 2 + rnd(30), c = rnd(50);
    switch (rnd(4)) {
      case 0: {
        const text = `${a} * ${b} + ${c}`;
        const part = odd(5) ? pick([`${a} * ${b}`, `${b} + ${c}`, text]) : text;
        return {
          prompt: `What is ${number(rnd(9))}: ${text}?`,
          check: { op: "arith", text: part } as Body,
          gives: part.split("+").map((t) =>
            t.split("*").map(Number).reduce((x, y) => x * y, 1)
          ).reduce((x, y) => x + y),
        };
      }
      case 1: {
        const text = pick([
          "strawberry raspberry",
          "ааа ааа",
          "ррр😀р",
          "aaaa",
        ]);
        const needle = pick(["r", "а", "аа", "р", "aa", "rr", "\ude00", "😀"]);
        return {
          prompt: `How many '${needle}' are in '${text}'?`,
          check: { op: "count", text, needle } as Body,
          gives: text.split(needle).length - 1,
        };
      }
      case 2: {
        const text = `${PROGRAM}\nprint(f(${a}))`;
        const open = pick(["```", "```", "```python", "``` python"]);
        const shown = odd(5) ? text : `Read:\n${open}\n${text}\n\`\`\`\nWhat?`;
        return {
          prompt: shown,
          check: { op: "run", text } as Body,
          gives: a * (a - 1) / 2,
        };
      }
      default: {
        const text = `f(${a}) == ${a * (a - 1) / 2 + pick([0, 0, a])}`;
        const line = pick(["", "assert ", "    assert ", "\ufeff", "- "]) +
          text + pick(["", " ", "\u00a0", "\u001f", "\u0085", "\r", "."]);
        return {
          prompt: `Write f, so that\n${line}\nholds.`,
          check: { op: "test", text } as Body,
          gives: a * (a - 1) / 2,
        };
      }
    }
  };
  const asked = new Map<string, ReturnType<typeof question>>();

  const spoil = (b: Body): Body => {
    if (!odd(18)) return b;
    const k = pick(Object.keys(b));
    const value = pick<unknown>([
      null,
      "",
      0,
      -0,
      1.5,
      9007199254740992,
      -9007199254740991,
      [],
      {},
      true,
      "a".repeat(64),
      "A".repeat(64),
      undefined,
      [b[k]], // JavaScript reads ["ab"] as "ab" wherever it wants a text
      { runtime: 1, name: "m", digest: "d" },
      { runtime: "r", name: "m" },
    ]);
    const { [k]: _, ...rest } = b;
    return value === undefined ? rest : { ...rest, [k]: value };
  };
  const spare = (b: Body): Body =>
    odd(15)
      ? {
        ...b,
        [pick(["need", "é", "\uffff", "😀", "\u0000", "__proto__x"])]: pick<
          Json
        >(["\ud800 alone", "\u007f\u0001\b", -0, [null, false], {
          b: 1,
          a: 2,
        }]),
      }
      : b;

  for (const k of [A, B, C]) {
    if (odd(6)) continue;
    await post(k === C ? OP2 : OP, "card", {
      member: k.pub,
      name: "a",
      node: "n",
      model: { runtime: "r", name: "m", digest: "d" },
    });
  }
  /** Bodies at a limit and one past it, by a fault that no other hides. */
  const atLimit = async () => {
    const over = rnd(2);
    const size = (n: number) => {
      const c = pick(["x", "ї", "😀"]);
      return c.repeat(Math.floor(n / c.length)) + "x".repeat(n % c.length);
    };
    const ask = async (prompt: string, seed = 0) =>
      await post(OP, "ask", { prompt, to: [], seed }) ?? "";
    const settle = async (check: Body, expect: number, prompt?: string) =>
      await post(OP, "check", {
        ask: await ask(prompt ?? `${check.text}`),
        check,
        expect,
      });
    const reply = async (ask: string, text: string) =>
      await post(A, "answer", { ask, text, text_sha256: "0".repeat(64) }) ?? "";
    switch (rnd(8)) {
      case 0:
        return await settle(
          { op: "count", text: size(4000 + over), needle: "x" },
          (4000 + over) % 2,
        );
      case 1: {
        const needle = size(64 + over);
        const text = needle + "y" + needle;
        return await settle({ op: "count", text, needle }, 2);
      }
      case 2:
        return await settle({
          op: "arith",
          text: "1 + 2" + " ".repeat(59 + over),
        }, 3);
      case 3: {
        const text = pick([
          "94906265 * 94906265 + 118484768",
          "9007199 * 1000000000 + 254740991",
          "9007199 * 1000000000 + 254740992",
          "999999999 * 999999999 * 0",
          "0007 * 010",
        ]);
        const gives = text.split("+").map((t) =>
          t.split("*").map(Number).reduce((x, y) => x * y, 1)
        ).reduce((x, y) => x + y);
        return await settle(
          { op: "arith", text },
          Number.isSafeInteger(gives) ? gives : 0,
        );
      }
      case 4: {
        const target = await reply(await ask("1 + 1"), "7" + size(500));
        return await post(X, "challenge", {
          target,
          quote: "7" + size(399 + over),
          claimed: 7,
          check: { op: "arith", text: "1 + 1" },
          expect: 2,
        });
      }
      case 5: {
        const text = "f(3) == 4";
        const head = "def f(n):\n    return n # ";
        const program = head + size(4000 + over - head.length);
        const target = await reply(await ask(text), program);
        return await post(X, "challenge", {
          target,
          quote: program,
          claimed: 4,
          check: { op: "test", text },
          expect: 3,
        });
      }
      case 6: {
        const check = { op: "count", text: "xyx", needle: "x" };
        const secret = {
          statement: "xyx 2" + size(3995 + over).replaceAll("x", "."),
          claimed: 2,
          check,
          expect: 2,
          salt: "0".repeat(32),
        };
        const sealed = await sealOf(secret);
        const prompt = secret.statement;
        return await post(OP, "reveal", {
          ask: await post(OP, "ask", { prompt, to: [], seed: 0, sealed }) ?? "",
          ...secret,
        });
      }
      default: {
        const to = await ask("?");
        const bare = { v: "myc.fed/0", type: "answer", from: A.pub };
        const rest = new TextEncoder().encode(canonical({
          ...bare,
          at: "2026-12-01T00:00:00Z",
          sig: "0".repeat(128),
          body: { ask: to, text: "", text_sha256: "0".repeat(64) },
        })).length;
        const c = pick(["x", "ї", "€"]);
        const each = new TextEncoder().encode(c).length;
        const room = 65536 + over - rest;
        const text = c.repeat(Math.floor(room / each)) +
          "x".repeat(room % each);
        return await reply(to, text);
      }
    }
  };

  if (odd(4)) await atLimit();
  const steps = 14 + rnd(40);
  for (let n = 0; n < steps; n++) {
    const what = rnd(100);
    if (what < 6) {
      await post(
        odd(6) ? someone() : pick([OP, OP, OP2]),
        "card",
        spoil(spare({
          member: odd(12) ? pick([OP.pub, X.pub]) : pick([A, B, C, D]).pub,
          name: odd(15) ? long(pick([40, 41, 80, 81])) : `m${n}`,
          node: "n",
          model: { runtime: "", name: "m", digest: "d" },
        })),
      );
    } else if (what < 8) {
      await post(pick([OP, OP, OP2, A]), "revoke", {
        member: pick([A, B, C, D, X]).pub,
      });
    } else if (what < 26) {
      const q = question();
      const body: Body = {
        prompt: odd(40) ? long(pick([8000, 8001, 16000, 16001])) : q.prompt,
        to: odd(9) ? [A.pub] : [],
        seed: n,
      };
      if (odd(3) && q.check.op !== "test") {
        const claimed = q.gives + pick([0, 0, 1, 10]);
        const secret = {
          statement: `${q.check.text} = ${number(claimed)}`,
          claimed,
          check: q.check,
          expect: q.gives + (odd(12) ? 1 : 0),
          salt: `${n % 10}`.repeat(32),
        };
        body.prompt = `Right or wrong?\n\n${
          odd(10) ? q.check.text : secret.statement
        }`;
        body.sealed = await sealOf(
          secret as unknown as Parameters<
            typeof sealOf
          >[0],
        );
        if (odd(20)) body.sealed = [body.sealed];
        const last = await post(party(), "ask", body);
        if (last) {
          secrets.set(last, secret);
          asked.set(last, q);
        }
      } else {
        const last = await post(party(), "ask", spoil(spare(body)));
        if (last) asked.set(last, q);
      }
    } else if (what < 56) {
      const ask = id("ask");
      const q = asked.get(ask);
      const right = q?.gives ?? 5;
      const stated = number(
        odd(2) ? right : right + pick([1, 2, -1, -2 * right]),
      );
      const text = secrets.has(ask)
        ? pick([
          "RIGHT",
          "Wrong.",
          "**right**",
          "1. WRONG",
          "not right",
          "ſ",
          "",
        ]) +
          ` ${stated}`
        : q?.check.op === "test"
        ? pick(["", "Here:\n```python\n", "```\n"]) +
          PROGRAM.replace("0", pick(["0", "0", "1", "n"])) +
          pick(["", "\n```\n", "\n```", "\n```."])
        : pick(["", "It is ", `${q?.prompt} `, "7 or "]) + stated;
      await post(
        pick([A, A, B, B, C, D, someone()]),
        "answer",
        spoil(spare({
          ask,
          text: odd(150) ? long(pick([21_600, 32_600, 65_000])) : text,
          text_sha256: "0".repeat(64),
          eval_ms: n,
        })),
      );
    } else if (what < 60) {
      await post(
        someone(),
        "stance",
        spoil({
          target: id("answer"),
          stance: pick(["agree", "disagree", "unsure"]),
          reason: "",
        }),
      );
    } else if (what < 82) {
      const target = id("answer");
      const env = made.find((m) => m.id === target)?.env;
      const ask = String(env?.body.ask);
      const q = { ...(asked.get(ask) ?? question()) };
      const said = String(env?.body.text ?? "5");
      // A part of the question gives a number of its own: it stands, and counts
      // for nothing unless the asker's number is the same.
      if (q.check.op === "arith" && odd(3)) {
        const text = String(q.check.text).split(" + ")[0];
        q.check = { op: "arith", text };
        q.gives = text.split("*").map(Number).reduce((x, y) => x * y, 1);
      }
      const test = q.check.op === "test";
      const program = /```\w*\n([^]*)\n```/.exec(said)?.[1] ?? said;
      const numbers = [...said.matchAll(/-?[0-9]+/g)].map((m) => Number(m[0]));
      const claimed = test
        ? Number(String(q.check.text).split("== ")[1])
        : pick(numbers.length ? numbers : [5]);
      const gives = test
        ? pick([q.gives, q.gives + 1, q.gives * 2])
        : q.gives + (odd(12) ? 1 : 0);
      await post(
        pick([A, B, C, D, X, X, OP, someone()]),
        "challenge",
        spoil(spare({
          target,
          quote: test ? program : odd(4) ? said : said.slice(rnd(4), 390),
          claimed,
          check: odd(20) ? spoil(q.check) : q.check,
          expect: gives,
        })),
      );
    } else {
      const ask = id("ask");
      const env = made.find((m) => m.id === ask)?.env;
      const q = asked.get(ask) ?? question();
      const by = KEYS.find((k) => k.pub === env?.from);
      const secret = secrets.get(ask);
      if (secret && !odd(8)) {
        await post(odd(10) ? someone() : by ?? OP, "reveal", {
          ask,
          ...secret,
          ...(odd(12) ? { salt: "f".repeat(32) } : {}),
        });
      } else {
        await post(
          odd(10) ? someone() : by ?? OP,
          "check",
          spoil({ ask, check: q.check, expect: q.gives + (odd(12) ? 1 : 0) }),
        );
      }
    }
  }
  // As a reader gets it: through JSON, where a value is what the bytes say.
  const w: World = {
    roster,
    log: JSON.parse(JSON.stringify(log)),
  };
  if (odd(3)) {
    w.as_of = new Date(ms + pick([0, 0, 30, -3]) * 86_400_000)
      .toISOString().slice(0, 10);
  }
  return w;
}

export async function ours(w: World): Promise<string> {
  const r = await replay(w.roster, w.log);
  const refused = new Map(r.rejected.map((x) => [x.index, x.problems[0]]));
  const seen = new Map<string, number>();
  for (const { id } of r.admitted) seen.set(id, 1);
  const verdicts: string[] = [];
  for (const [n, e] of w.log.entries()) {
    const why = refused.get(n);
    if (why) {
      verdicts.push(why.split(" ")[0]);
      continue;
    }
    const id = await envelopeId(e as Envelope);
    verdicts.push(seen.get(id) === 1 ? "ADMITTED" : "DUPLICATE");
    seen.set(id, 2);
  }
  let b: unknown;
  try {
    b = budgets(r.admitted, w.as_of);
  } catch (e) {
    b = `it fell: ${(e as Error).message}`;
  }
  return canonical({ verdicts, budgets: b } as unknown as Json);
}

export async function theirs(
  ws: World[],
  written: (ws: unknown) => string = JSON.stringify,
): Promise<string[]> {
  return (await reader("--worlds", written(ws))).map(canonical);
}

async function reader(mode: string, given: string): Promise<Json[]> {
  const p = new Deno.Command("python3", {
    args: [
      new URL("./fed0_reader.py", import.meta.url).pathname,
      mode,
    ],
    stdin: "piped",
    stdout: "piped",
    stderr: "inherit",
  }).spawn();
  const w = p.stdin.getWriter();
  await w.write(new TextEncoder().encode(given));
  await w.close();
  const out = await p.output();
  return JSON.parse(new TextDecoder().decode(out.stdout));
}

/** What a program is damaged with: what Python has and the language has not,
 * and what stands where it may not. */
const BITS =
  ('( ) , = : \n 1 0 _ None return x range print int + - * ** // / ; \\ \t "" ' +
    '\'a\' """ if else not and True x:int . 1_0 0x1 00 é ① break continue pass ' +
    "def in is for ~ < == += # [ ] @ := -> 1234567890123456789 \r while (None) (a) " +
    ",) f(1) bool str global *a a=1").split(" ");

/** Programs of the corpus, each damaged in one to three places. */
export async function programs(seed: number, count: number): Promise<string[]> {
  const file = new URL("./vectors/run.json", import.meta.url);
  const whole = (JSON.parse(await Deno.readTextFile(file)).programs as {
    program: string;
  }[]).map((p) => p.program);
  const rnd = random(seed);
  return Array.from({ length: count }, () => {
    const parts = whole[rnd(whole.length)].match(
      /[A-Za-z_]+|\d+| +|\n|[^\sA-Za-z_\d]+/g,
    )!;
    for (let n = 1 + rnd(3); n > 0; n--) {
      const at = rnd(parts.length), bit = BITS[rnd(BITS.length)];
      const way = rnd(4);
      if (way === 0) parts[at] = "";
      else if (way === 1) parts[at] = `(${parts[at]})`;
      else parts[at] = way === 2 ? bit : `${bit} ${parts[at]}`;
    }
    return parts.join("");
  });
}

/** Programs made up by the grammar of SPEC §5.4 itself, most of them within the
 * language: blocks on the line of their `:` or below it, expressions of every
 * kind, about the twenty levels that may stand inside one another. */
export function written(seed: number, count: number): string[] {
  const rnd = random(seed);
  const one = (from: string) => {
    const all = from.split(" ");
    return all[rnd(all.length)];
  };
  const exp = (d: number): string => {
    const e = () => exp(d - 1);
    if (d <= 0) return one("a b n 0 1 2 7 True False");
    return [
      () => `${e()} ${one("+ - * // % & | ^ << >> **")} ${e()}`,
      () => `${e()} ${one("== != < <= > >=")} ${e()}`,
      () => `${e()} ${one("and or")} ${e()}`,
      () => `${one("- + ~ not")} ${e()}`,
      () => `(${e()})`,
      () => `(${e()} if ${e()} else ${e()})`,
      () => `${one("abs int")}(${e()}${one("- - - ,").replace("-", "")})`,
      () => `${one("min max")}(${e()}, ${e()})`,
      () => `${e()} + ${e()} - ${e()}`,
      () => exp(0),
    ][rnd(10)]();
  };
  // One kind of thing, inside itself so many times.
  const deep = (n: number): string => {
    const [head, tail] = [
      ["(", ")"],
      ["+", ""],
      ["-", ""],
      ["not ", ""],
      [
        "abs(",
        ")",
      ],
      ["2 ** ", ""],
      ["1 if a else ", ""],
      ["~(", ")"],
    ][rnd(8)];
    return head.repeat(n) + "a" + tail.repeat(n);
  };
  const block = (d: number, pad: string, loop: boolean): string => {
    const line = () => {
      const v = one("a b n");
      return [
        () => `${v} = ${exp(2)}`,
        () => `${v} ${one("+= -= *= //= %= &= |= ^= <<= >>= **=")} ${exp(1)}`,
        () => `a, b = ${exp(1)}, ${exp(1)}`,
        () => `a = b = ${exp(1)}`,
        () => `${v}: ${one("int bool")} = ${exp(1)}`,
        () => `return ${exp(2)}`,
        () => loop ? one("break continue") : "pass",
        () => rnd(6) ? exp(1) : `${v} = ${deep(17 + rnd(5))}`,
      ][rnd(8)]();
    };
    const body = (inLoop: boolean) =>
      rnd(3) === 0
        ? ` ${line().replace(/^(break|continue)$/, inLoop ? "$1" : "pass")}\n`
        : `\n${block(d - 1, pad + " ".repeat(1 + rnd(4)), inLoop)}`;
    let out = "";
    for (let n = 1 + rnd(3); n > 0; n--) {
      const way = d > 0 ? rnd(6) : 5;
      if (way === 0) {
        out += `${pad}if ${exp(2)}:${body(loop)}`;
        if (rnd(2)) out += `${pad}elif ${exp(1)}:${body(loop)}`;
        if (rnd(2)) out += `${pad}else:${body(loop)}`;
      } else if (way === 1) out += `${pad}while ${exp(1)}:${body(true)}`;
      else if (way === 2) {
        const range = ["range(3)", "range(a, 5)", "range(9, b, -2)"][rnd(3)];
        const it = rnd(9) ? range : `(${range})`;
        out += `${pad}for ${one("a n")} in ${it}:${body(true)}`;
      } else out += `${pad}${line()}\n`;
    }
    return out;
  };
  return Array.from(
    { length: count },
    () =>
      `def f(a, b):\n  n = 3\n${block(2, "  ", false)}  return a + b\nprint(f(${
        rnd(9)
      }, ${rnd(4)}) + 0)`,
  );
}

const printed = (p: string): number | null => {
  try {
    return runProgram(p);
  } catch {
    return null;
  }
};

/** The programs that one reader runs and the other does not, or otherwise. */
export async function apartOn(ps: string[]) {
  const mine = ps.map(printed);
  const other = await reader("--programs", JSON.stringify(ps));
  return {
    ran: mine.filter((x) => x !== null).length,
    apart: ps.flatMap((p, i) =>
      mine[i] === other[i] ? [] : [`${mine[i]}, theirs ${other[i]}: ${p}`]
    ),
  };
}

/** The worlds whose two readings differ, and the verdicts met. */
export async function compare(seeds: number[]) {
  const ws = await Promise.all(seeds.map(world));
  const [us, them] = [await Promise.all(ws.map(ours)), await theirs(ws)];
  const met = new Map<string, number>();
  const apart: { seed: number; what: string }[] = [];
  for (const [i, w] of ws.entries()) {
    const a = JSON.parse(us[i]), b = JSON.parse(them[i]);
    for (const v of a.verdicts) met.set(v, (met.get(v) ?? 0) + 1);
    if (us[i] === them[i]) continue;
    const n = (a.verdicts as string[]).findIndex((v, n) => v !== b.verdicts[n]);
    apart.push({
      seed: seeds[i],
      what: n >= 0
        ? `${n}: ours ${a.verdicts[n]}, theirs ${b.verdicts[n]}: ${
          JSON.stringify(w.log[n]).slice(0, 700)
        }`
        : `budgets: ours ${JSON.stringify(a.budgets)}, theirs ${
          JSON.stringify(b.budgets)
        }`,
    });
  }
  return { apart, met };
}

/** What the keys no operator is and no card names said, taken out of a log with
 * all that speaks of it: the readings of the rest that change by it. A member's
 * challenge may count once no stranger was the first to refute the same answer. */
export async function without(seeds: number[]) {
  const moved: string[] = [];
  let taken = 0;
  for (const seed of seeds) {
    const w = await world(seed);
    const log = w.log as (Envelope | null)[];
    const known = new Set([
      ...w.roster.operators.map((o) => o.key),
      ...log.filter((e) => e?.type === "card").map((e) => e!.body?.member),
    ]);
    const stranger = (e: Envelope | null) =>
      typeof e?.from === "string" && !known.has(e.from);
    const gone = new Set<unknown>();
    for (const e of log) {
      if (stranger(e)) gone.add(await envelopeId(e!).catch(() => ""));
    }
    const rest = [...log.keys()].filter((i) =>
      !stranger(log[i]) && !gone.has(log[i]?.body?.target) &&
      !gone.has(log[i]?.body?.ask)
    );
    taken += log.length - rest.length;
    const all = JSON.parse(await ours(w));
    const few = JSON.parse(await ours({ ...w, log: rest.map((i) => log[i]) }));
    if (`${rest.map((i) => all.verdicts[i])}` !== `${few.verdicts}`) {
      moved.push(`${seed}: a verdict`);
    }
    if (all.budgets.as_of !== few.budgets.as_of) moved.push(`${seed}: the day`);
    for (const [k, now] of Object.entries(few.budgets.members)) {
      const m = now as { challenges: number };
      const was = all.budgets.members[k];
      if (was?.challenges < m.challenges) continue;
      if (canonical(was ?? null) !== canonical(now as Json)) {
        moved.push(`${seed}: the budget of ${k.slice(0, 8)}`);
      }
    }
  }
  return { moved, taken };
}

const upFrom = (first: number, count: number) =>
  Array.from({ length: count }, (_, i) => first + i);
/** Worlds that hold what few do: a challenge by another number than the
 * asker's (85, 867), a letter outside ASCII before a number (357, 1337). */
const RARE = [357, 867, 1337];

Deno.test("two readers of one log agree (worlds)", async () => {
  const failures: string[] = [];
  const check = (id: string, ok: boolean, detail: string) => {
    console.log((ok ? "ok   " : "FAIL ") + id + (ok ? "" : `: ${detail}`));
    if (!ok) failures.push(id);
  };
  // tests/mutants.py names the cases a mutant must fail, and only the parts
  // that hold them are run for it: whole, this test takes twenty seconds.
  const only = Deno.env.get("FED0_ONLY")?.split(" ");
  const part = async (ids: string[], run: () => Promise<void>) => {
    if (!only || ids.some((id) => only.includes(id))) await run();
  };
  await part(["READERS-AGREE", "READERS-MEET"], async () => {
    const { apart, met } = await compare([...upFrom(0, 100), ...RARE]);
    check(
      "READERS-AGREE",
      apart.length === 0,
      `${apart.length}, the first is ${apart[0]?.seed}: ${apart[0]?.what}`,
    );
    // Worlds that reached no refusal would agree about nothing.
    const never = CODES.filter((c) => !met.has(c));
    check("READERS-MEET", never.length === 0, `never met: ${never}`);
  });
  await part(["READERS-DEEP"], async () => {
    // One ask as deep as its size allows: the reading is not the engine's stack's.
    let x: Json = 1;
    for (let i = 0; i < 4000; i++) x = i % 2 ? [x] : { a: x };
    const deep: World = {
      roster: { v: "", operators: [{ key: OP.pub, name: "o", since: "" }] },
      log: [await sign(OP, "ask", { prompt: "q", to: [], seed: 1, x })],
    };
    const mine = await ours(deep).catch((e) => `${e}`);
    // JSON.stringify recurses as well: the world is written as an envelope is.
    const [other] = await theirs([deep], canonical).catch((e) => [`${e}`]);
    check(
      "READERS-DEEP",
      mine === other && JSON.parse(mine).verdicts[0] === "ADMITTED",
      `ours ${mine.slice(0, 200)}, theirs ${other?.slice(0, 200)}`,
    );
  });
  await part(["EXTRAS-MOVE-NOTHING"], async () => {
    // Section 4 lets a signed body hold more than its type asks for. Under
    // every name another type gives a meaning, as deep as an envelope can be
    // or an id of the log, it moves none of what is read from the log.
    const v = JSON.parse(
      await Deno.readTextFile(new URL("./vectors/fed0.json", import.meta.url)),
    );
    const log = v.log.map((x: { envelope: Envelope }) => x.envelope);
    const { admitted } = await replay(v.roster, log);
    const asks = admitted.filter((x) => x.env.type === "ask");
    const read = (a: typeof admitted) =>
      Object.entries({
        budgets: () => budgets(a),
        catches: () => catches(a),
        diversity: () => diversity(a, { minShared: 1 }),
        witnesses: () => witnesses(a),
        returns: () => returns(a),
        silence: () => silenceByRule(a),
        rounds: () =>
          asks.map(({ id }) => selectRoundEnvelopes(a, id).map((x) => x.id)),
      }).map(([name, f]) => {
        try {
          return [name, JSON.stringify(f())];
        } catch (e) {
          return [name, `${e}`];
        }
      });
    const plain = Object.fromEntries(read(admitted));
    let deep: Json = 1;
    for (let i = 0; i < 12000; i++) deep = [deep];
    const names = ["ask", "target", "member", "claimed", "expect", "salt"];
    const moved: string[] = [];
    for (const [what, x] of [["deep", deep], ["an id", asks[0].id]] as const) {
      const dressed = admitted.map(({ id, env }) => ({
        id,
        env: {
          ...env,
          body: {
            ...Object.fromEntries(names.map((n) => [n, x])),
            ...env.body,
          },
        } as Envelope,
      }));
      for (const [name, got] of read(dressed)) {
        if (got !== plain[name]) moved.push(`${what}: ${name} ${got}`);
      }
    }
    check(
      "EXTRAS-MOVE-NOTHING",
      moved.length === 0 && plain.rounds.length > 200 &&
        !Object.values(plain).some((s) => /^\w*Error/.test(String(s))),
      moved.map((m) => m.slice(0, 120)).join("; ") || JSON.stringify(plain),
    );
  });
  await part(["LETTERS-LISTED"], async () => {
    // The list is Unicode 15.0.0's, where the host's Python has just that one
    // (CI's 3.12 has); a later one still calls each of them a letter.
    const { code, stdout, stderr } = await new Deno.Command("python3", {
      args: [
        "-c",
        "import sys, unicodedata as u; sys.path.insert(0, 'tests'); import fed0_reader as f\n" +
        "host = {c for c in range(0x110000) if u.category(chr(c))[0] == 'L'}\n" +
        "print(len(f.LISTED), sorted(f.LISTED - host)[:3], sorted(host - f.LISTED)[:3] if u.unidata_version == '15.0.0' else [])",
      ],
      cwd: new URL("..", import.meta.url).pathname,
      env: { LD_LIBRARY_PATH: "/none", PYTHONDONTWRITEBYTECODE: "1" },
    }).output();
    const said = new TextDecoder().decode(code ? stderr : stdout).trim();
    check("LETTERS-LISTED", said === "136104 [] []", said);
  });
  await part(["READERS-WORD"], async () => {
    // An answer's first word is of letters: ① is none (Codex, G1 on #62).
    const v = JSON.parse(
      await Deno.readTextFile(new URL("./vectors/fed0.json", import.meta.url)),
    );
    const env = (i: number): Envelope => v.log[i].envelope;
    const judge2 = await keyPairFromSeed(v.keys.m2.seed);
    const words = await Promise.all(
      ["1 WRONG", "① WRONG", "Ⅳ. wrong", "ªWRONG", "\u1c89 WRONG"].map(
        async (text) => {
          const body = {
            ask: env(40).body.ask,
            text,
            text_sha256: await sha256Hex(text),
          };
          const said = await sign(judge2, "answer", body, env(40).at);
          return { roster: v.roster, log: [env(15), env(39), said, env(46)] };
        },
      ),
    );
    const heard = await Promise.all(words.map(ours));
    const earned = heard.map((h) =>
      JSON.parse(h).budgets.members[judge2.pub].budget
    );
    check(
      "READERS-WORD",
      `${heard}` === `${await theirs(words)}` && earned[0] > earned[3] &&
        earned[1] === earned[0] && earned[2] === earned[0] &&
        earned[4] === earned[0], // a letter since Unicode 16 (Codex on #69)
      `ours ${earned}`,
    );
  });
  await part(["READERS-ANSWER-ASK"], async () => {
    // An answer names an ask. One that names a card or an answer was admitted,
    // and a challenge of it read that card's prompt: as "straw,berry" here, and
    // as nothing in the second reader (Codex on 6d22f44f6908).
    const card = (prompt: Json) =>
      sign(OP, "card", {
        member: A.pub,
        name: "a",
        node: "n",
        model: { runtime: "r", name: "m", digest: "d" },
        prompt,
      }, "2026-12-01T00:00:00Z");
    const told = async (ask: string, text: string) =>
      await sign(A, "answer", {
        ask,
        text,
        text_sha256: await sha256Hex(text),
      }, "2026-12-01T00:00:01Z");
    const cards = [await card(["straw", "berry"]), await card({ a: 1 })];
    const worlds = await Promise.all(
      [[cards[0], "straw,berry"], [cards[1], "[object Object]"]].map(
        async ([c, text]) => {
          const a = await told(await envelopeId(c as Envelope), "2");
          const again = await told(await envelopeId(a), "2");
          const x = await sign(X, "challenge", {
            target: await envelopeId(a),
            quote: "2",
            claimed: 2,
            check: { op: "count", text: text as string, needle: "q" },
            expect: 0,
          }, "2026-12-01T00:00:02Z");
          return {
            roster: {
              v: "myc.fed/0",
              operators: [{ key: OP.pub, name: "", since: "" }],
            } as Roster,
            log: [c, a, again, x],
          };
        },
      ),
    );
    const heard = await Promise.all(worlds.map(ours));
    const refused = await Promise.all(
      worlds.map(async (w) =>
        (await replay(w.roster, w.log)).rejected.map((r) =>
          `${r.index} ${r.problems[0].split(" ")[0]}`
        )
      ),
    );
    check(
      "READERS-ANSWER-ASK",
      `${heard}` === `${await theirs(worlds)}` &&
        refused.every((r) =>
          `${r}` === "1 UNKNOWN_REF,2 UNKNOWN_REF,3 UNKNOWN_REF"
        ),
      `${refused}`,
    );
  });
  await part(["READERS-SPELLING"], async () => {
    // A number is the double nearest to what is written: an envelope whose text
    // says 3.0 has the id, the signature and the verdict of the one that says 3
    // (Codex on 072a122a09a7). The first five are 3, the others no safe integer.
    const v = JSON.parse(
      await Deno.readTextFile(new URL("./vectors/fed0.json", import.meta.url)),
    );
    const log = [15, 55, 56, 57].map((i) => v.log[i].envelope as Envelope);
    const at = log.findIndex((e) => e.type === "check" && e.body.expect === 3);
    const said = ["3", "3.0", "3e0", "0.3E+1", "3.0000000000000001"];
    const none = [
      "3.5",
      "3.000000000000001",
      "9007199254740993",
      "1e400",
      "9".repeat(4301),
    ];
    // Spelled in a field the types name, and in one they do not, which breaks
    // the signature: an unsafe number is refused before that is looked at.
    const where = ['"expect":3', '"x":3'];
    const verdicts: string[][] = [];
    let same = at >= 0;
    for (const field of where) {
      const line = log.map((e, i) =>
        i === 0 && field !== where[0]
          ? { ...e, body: { ...e.body, x: 3 } } as Envelope
          : e
      );
      const text = JSON.stringify([{ roster: v.roster, log: line }]);
      for (const written of [...said, ...none]) {
        const raw = text.replace(field, field.slice(0, -1) + written);
        same &&= written === "3" || raw !== text;
        const world = JSON.parse(raw) as World[];
        const mine = await ours(world[0]);
        same &&= mine === (await theirs(world, () => raw))[0];
        (verdicts[where.indexOf(field)] ??= []).push(mine);
      }
    }
    const [named, beside] = verdicts;
    check(
      "READERS-SPELLING",
      same && named.slice(0, 5).every((x) => x === named[0]) &&
        named.slice(5).every((x) =>
          x !== named[0] && JSON.parse(x).verdicts[at] === "SHAPE"
        ) &&
        beside.every((x, i) =>
          JSON.parse(x).verdicts[0] === (i < 5 ? "BAD_SIGNATURE" : "SHAPE")
        ),
      `same ${same} at ${at} ${
        verdicts.map((w) => w.map((x) => JSON.parse(x).verdicts))
      }`,
    );
  });
  await part(["READERS-LONG"], async () => {
    // A number past 2^53 - 1 is none that an answer states, however long: Python
    // stops at the digits it will read (Codex on 5a112131f930).
    const v = JSON.parse(
      await Deno.readTextFile(new URL("./vectors/fed0.json", import.meta.url)),
    );
    const env = (i: number): Envelope => v.log[i].envelope;
    const m2 = await keyPairFromSeed(v.keys.m2.seed);
    const words = await Promise.all(
      [
        "9".repeat(4300) + " 3",
        "9".repeat(4301) + " 3",
        "0".repeat(4301) + "3",
        "9007199254740992 3",
        "9".repeat(4301) + " 4",
      ].map(async (text) => {
        const text_sha256 = await sha256Hex(text);
        const body = { ask: await envelopeId(env(16)), text, text_sha256 };
        const said = await sign(m2, "answer", body, env(17).at);
        return { roster: v.roster, log: [env(15), env(16), said, env(28)] };
      }),
    );
    const heard = await Promise.all(words.map(ours));
    const earned = heard.map((h) =>
      JSON.parse(h).budgets.members[m2.pub].budget
    );
    const second = await theirs(words).catch((err) => `${err}`.slice(-200));
    check(
      "READERS-LONG",
      `${heard}` === `${second}` && earned[0] > earned[4] &&
        earned.slice(1, 4).every((n) => n === earned[0]),
      `ours ${earned} theirs ${second}`.slice(0, 400),
    );
  });
  await part(["READERS-PROGRAMS"], async () => {
    // What Python reads and the language has not, and the other way round.
    const fixed: [string, number | null][] = [
      ["print(1000 + 1)", 1001],
      ["print(1_000 + 1)", null],
      ["print(0x10)", null],
      ["print(1234567890123456789 // 10 ** 9)", null],
      ["def f(a):\n    if a: return a\n    return b.c\nprint(f(1))", null],
      ["def f(a):\n    (a) = 2\n    return a\nprint(f(1))", null],
      ["def f(a):\n    a, b = (a, 2)\n    return b\nprint(f(1))", null],
      ["def f(a):\n    a, b = (a), (2)\n    return b\nprint(f(1))", 2],
      ["def f(a: (int)):\n    return a\nprint(f(1))", null],
      ["def f(a, a):\n    return a\nprint(f(1, 2))", null],
      ["def f(a):\n    a: int\n    return a\nprint(f(1))", null],
      ["def f(a):\n    if a > 1: break\n    return a\nprint(f(1))", null],
      [
        "def range(a):\n    return a\ndef f():\n    for i in range(2): pass\n    return i\nprint(f())",
        null,
      ],
      [
        "def f(a,):\n    'a \u00e9 text'\n    return a  # \\ ; \u00e9\nprint(f(1,))",
        1,
      ],
      // Codex on #69: outside a loop's head `range` is a name like any other.
      ["def range(n): return n + 2\nprint(range(3))", 5],
      [
        "def f(n):\n    if n: return n + 2\n    return range(4)\nprint(f(3))",
        5,
      ],
      ["def f(n):\n    if n: return n + 2\n    return g(h)\nprint(f(3))", 5],
      ["def f(n):\n    if range(4): return n + 2\nprint(f(3))", null],
      ["print(range(4))", null],
      ["def f(range):\n    return range\nprint(f(3))", 3],
      [
        "def f(range):\n    for i in range(3): pass\n    return i\nprint(f(3))",
        null,
      ],
      ["print(1,)", null],
      ["def f(a):\n    return a\n    *b = 1\nprint(f(1))", null],
      ["def f(a):\n    return a\n    b, = 1, 2\nprint(f(1))", null],
      ["def f(a):\n    return a\n    b = (1, 2)\nprint(f(1))", null],
      ["(print(1))", null],
      // Codex on #69: a suite on its header's line, parentheses round a range.
      [
        "def f(n):\n    for i in range(n): y = i + 2\n    return y\nprint(f(4))",
        5,
      ],
      ["def f(x):\n    if abs(x): y = x + 2\n    return y\nprint(f(3))", 5],
      [
        "def f(n):\n    for i in (range(n)): pass\n    return i\nprint(f(4))",
        null,
      ],
      ["def f(a):\n    a ** 2\n    return a\nprint(f(3))", 3],
      // Twenty levels stand inside one another, and no twenty-first: print's own
      // expression is the first of them.
      ...([
        ["(", ")", 0],
        ["+", "", 0],
        ["-", "", 0],
        ["not ", "", null],
        ["abs(", ")", 0],
        ["1 ** ", "", 1],
        ["1 if 0 else ", "", 0],
      ] as [string, string, number | null][]).flatMap(([head, tail, gives]) => {
        const p = (n: number) => `print(${head.repeat(n)}0${tail.repeat(n)})`;
        return [[p(19), gives], [p(20), null]] as [string, number | null][];
      }),
      ...[[18, 1], [19, null]].map(([n, gives]) =>
        [
          `def f():\n${
            Array.from({ length: n! }, (_, i) => " ".repeat(i + 1) + "if 1:\n")
              .join("")
          }${" ".repeat(n! + 1)}return 1\nprint(f())`,
          gives,
        ] as [string, number | null]
      ),
      // The bounds of a run: 1500 evaluations inside one another, 50000 in all.
      ...([["f(499)", 0], ["+f(499)", null]] as const).map(([last, gives]) =>
        [
          `def f(n):\n    if n: return f(n - 1)\n    return 0\nprint(${last})`,
          gives,
        ] as [string, number | null]
      ),
      ...[[49994, 49994], [49995, null]].map(([n, gives]) =>
        [
          `def f(n):\n    for i in range(n): pass\n    return n\nprint(f(${n}))`,
          gives,
        ] as [string, number | null]
      ),
    ];
    const told = await apartOn(fixed.map(([p]) => p));
    const misread = fixed.filter(([p, n]) => printed(p) !== n);
    const many = await apartOn(await programs(1, 6000));
    const wrongly = [...told.apart, ...misread.map(([p]) => p), ...many.apart];
    check(
      "READERS-PROGRAMS",
      wrongly.length === 0 && many.ran > 300,
      `${wrongly.length} apart, ${many.ran} ran, the first is ${wrongly[0]}`,
    );
  });
  await part(["READERS-GRAMMAR"], async () => {
    const made = await apartOn(written(1, 1500));
    check(
      "READERS-GRAMMAR",
      made.apart.length === 0 && made.ran > 800,
      `${made.apart.length} apart, ${made.ran} ran, the first is ${
        made.apart[0]
      }`,
    );
  });
  await part(["READER-ENDS"], async () => {
    // The reader works in a thread, which keeps what argparse ends the program
    // with: help that was given is no failure, and a wrong call is one.
    const ends = await Promise.all([["--help"], []].map(async (args) => {
      const r = await new Deno.Command("python3", {
        args: ["tests/fed0_reader.py", ...args],
        stdout: "null",
        stderr: "null",
      }).output();
      return r.code;
    }));
    check("READER-ENDS", `${ends}` === "0,2", `${ends}`);
  });
  await part(["STRANGERS-MOVE-NOTHING"], async () => {
    const { moved, taken } = await without(upFrom(0, 150));
    check(
      "STRANGERS-MOVE-NOTHING",
      moved.length === 0 && taken > 500,
      `${moved.slice(0, 5)}; ${taken} taken`,
    );
  });
  if (failures.length) throw new Error(failures.join(" "));
});

if (import.meta.main) {
  const [first, count] = Deno.args.map(Number);
  const { apart, met } = await compare(upFrom(first, count));
  console.log(JSON.stringify(Object.fromEntries([...met].sort())));
  for (const a of apart.slice(0, 12)) console.log(a.seed, a.what);
  console.log(`${apart.length} of ${count} read apart`);
}
