// myc/src/x7040_fed_replayer.ts — the replayer of myc.fed/0 challenges.
//
// A challenge says: "the answer <target> states <claimed> (here is the
// <quote>); running <check> gives <expect>, which is not <claimed>". This
// module decides, from bytes alone, whether that reproduces. It is pure and
// deterministic: every hub runs it before storing a challenge, and every
// reader runs it again on replay, so a challenge counts because the program
// reproduces it, not because its signer was admitted (Warrant 3 §5: a
// challenge by `key:<hex>` is a thesis until a `replayer` reproduces it).
// A challenge may also run the answer itself, when the answer is a program:
// "the question asks for f(10) == 55, and this answer's f gives 54".
//
// In the repository's Warrant profile this program is the actor
// `checker sha256:<D>`, D the SHA-256 of this file's bytes; a change to this
// file is a new actor and needs the profile updated in the same change.

/** The deterministic programs a challenge may name. A new op is a new type of
 * check: every earlier replayer refuses it (SHAPE), so adding one changes no
 * stored log. */
export const CHECK_OPS = ["count", "arith", "run", "test"] as const;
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
  if (o.op === "test") {
    if (what !== "challenge") {
      p.push(`${what}.check.op test runs an answer, and only a challenge may`);
    }
    if (typeof o.text !== "string" || !TEST.test(o.text)) {
      p.push(`${what}.check.text must be NAME(INTEGERS) == INTEGER`);
    }
    return p;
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
  if (o.op === "run") return p;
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
  // A `test` quotes the answer's whole program, any other op some words of it.
  const op = (body.check as { op?: unknown } | null | undefined)?.op;
  const most = op === "test" ? LIMITS.text : LIMITS.quote;
  if (
    typeof body.quote !== "string" || body.quote.length === 0 ||
    body.quote.length > most
  ) p.push(`challenge.quote required (1..${most})`);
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
 * to right, compared by UTF-16 code units. `test` runs `program`, the answer's. */
export function runCheck(
  c: { op: string; text: string; needle?: string },
  program?: string,
): number {
  switch (c.op) {
    case "run":
      return runProgram(c.text);
    case "test":
      if (program === undefined) throw new Error("a test of no program");
      return runTest(program, c.text);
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

// ---------------------------------------------------------------------------
// The language of `run` and `test`: whole-number functions in a subset of
// Python 3. A program of the subset gives what CPython gives, or it does not
// run (an error is thrown, and the envelope that names it is refused): there is
// no third outcome. It reads no file, clock or network, and its steps, depth and
// the size of its numbers are bounded here and not by the host, so that every
// hub and every reader gets the same answer.

/** The bounds of a run. `depth` counts evaluations inside one another. */
export const RUN_LIMITS = {
  steps: 50_000,
  depth: 1500,
  bits: 256,
  nest: 20,
  digits: 18,
} as const;

type Val = bigint | boolean;
interface Run {
  steps: number;
  depth: number;
  fns: Map<string, Fn>;
}
interface Fn {
  params: string[];
  locals: Set<string>;
  body: Stm[];
}
interface Env {
  run: Run;
  locals: Set<string>;
  vars: Map<string, Val>;
}
interface Exp {
  (e: Env): Val;
  /** A call as a statement: its value, if any, is dropped. */
  bare?: (e: Env) => void;
}
type Out = "break" | "continue" | { value?: Val } | null;
type Stm = (e: Env) => Out;

const CAP = 1n << BigInt(RUN_LIMITS.bits);
const int = (v: Val): bigint => typeof v === "boolean" ? (v ? 1n : 0n) : v;
const truth = (v: Val): boolean => typeof v === "boolean" ? v : v !== 0n;
function sized(v: bigint): bigint {
  if (v >= CAP || v <= -CAP) throw new Error("a number is too large");
  return v;
}

/** Every evaluation goes through here: one step, and one deeper while it lasts. */
function ev<T>(f: (e: Env) => T, e: Env): T {
  if (++e.run.steps > RUN_LIMITS.steps) throw new Error("too many steps");
  if (++e.run.depth > RUN_LIMITS.depth) throw new Error("too deep");
  const v = f(e);
  e.run.depth--;
  return v;
}

const ARITHMETIC: Record<string, (a: bigint, b: bigint) => bigint> = {
  "+": (a, b) => a + b,
  "-": (a, b) => a - b,
  "*": (a, b) => a * b,
  "//": (a, b) => {
    if (b === 0n) throw new Error("division by zero");
    const q = a / b;
    return a % b !== 0n && (a < 0n) !== (b < 0n) ? q - 1n : q;
  },
  "%": (a, b) => {
    if (b === 0n) throw new Error("division by zero");
    const r = a % b;
    return r !== 0n && (r < 0n) !== (b < 0n) ? r + b : r;
  },
  "**": (a, b) => {
    if (b < 0n) throw new Error("a negative power is no integer");
    if (a === 1n || b === 0n) return 1n;
    if (a === 0n) return 0n;
    if (a === -1n) return b % 2n === 0n ? 1n : -1n;
    if (b > BigInt(RUN_LIMITS.bits)) throw new Error("a number is too large");
    return a ** b;
  },
  "<<": (a, b) => {
    if (b < 0n) throw new Error("a negative shift");
    if (a === 0n) return 0n;
    if (b > BigInt(RUN_LIMITS.bits)) throw new Error("a number is too large");
    return a << b;
  },
  ">>": (a, b) => {
    if (b < 0n) throw new Error("a negative shift");
    return b > BigInt(RUN_LIMITS.bits) ? (a < 0n ? -1n : 0n) : a >> b;
  },
  "&": (a, b) => a & b,
  "|": (a, b) => a | b,
  "^": (a, b) => a ^ b,
};
/** What `a op b` gives: of two truths, `&`, `|` and `^` give a truth. */
function binary(op: string, a: Val, b: Val): Val {
  const v = sized(ARITHMETIC[op](int(a), int(b)));
  const truths = typeof a === "boolean" && typeof b === "boolean";
  return truths && "&|^".includes(op) ? v !== 0n : v;
}
const COMPARISON: Record<string, (a: bigint, b: bigint) => boolean> = {
  "==": (a, b) => a === b,
  "!=": (a, b) => a !== b,
  "<": (a, b) => a < b,
  "<=": (a, b) => a <= b,
  ">": (a, b) => a > b,
  ">=": (a, b) => a >= b,
};
const extreme = (wins: (a: bigint, b: bigint) => boolean) => (v: Val[]) => {
  if (v.length < 2) throw new Error("min and max take two numbers or more");
  return v.reduce((best, x) => wins(int(x), int(best)) ? x : best);
};
const one = (f: (v: bigint) => bigint) => (v: Val[]) => {
  if (v.length !== 1) throw new Error("wrong number of arguments");
  return f(int(v[0]));
};
const BUILTINS = new Map<string, (v: Val[]) => Val>([
  ["abs", one((v) => v < 0n ? -v : v)],
  ["int", one((v) => v)],
  ["min", extreme((a, b) => a < b)],
  ["max", extreme((a, b) => a > b)],
]);

const LEVELS = [["|"], ["^"], ["&"], ["<<", ">>"], ["+", "-"], [
  "*",
  "//",
  "%",
]];
const KEYWORDS = new Set(
  ("False None True and as assert async await break class continue def del elif else except finally for from " +
    "global if import in is lambda nonlocal not or pass raise return try while with yield")
    .split(" "),
);
const OPERATORS =
  /^(?:(?:\*\*|\/\/|<<|>>|[-+*%&|^])=|\*\*|\/\/|<<|>>|==|!=|<=|>=|->|[-+*%&|^~<>()=:,])/;

interface Tok {
  kind: "name" | "word" | "int" | "op" | "doc" | "line" | "in" | "out" | "end";
  text: string;
}

/** The program's tokens, its indentation as `in` and `out`. */
function tokens(source: string): Tok[] {
  // deno-lint-ignore no-control-regex
  if (/[\x00-\x09\x0b-\x1f\x7f]/.test(source)) {
    throw new Error("a tab or a control character");
  }
  const out: Tok[] = [];
  const indents = [0];
  let parens = 0;
  let fresh = true; // at the start of a line outside parentheses
  for (let i = 0; i < source.length;) {
    if (fresh) {
      const [line] = source.slice(i).match(/^ */)!;
      i += line.length;
      if (source[i] === "\n") {
        i++;
        continue;
      }
      if (source[i] === "#") {
        while (i < source.length && source[i] !== "\n") i++;
        continue;
      }
      if (i >= source.length) break;
      if (line.length > indents[indents.length - 1]) {
        indents.push(line.length);
        out.push({ kind: "in", text: "" });
      }
      while (line.length < indents[indents.length - 1]) {
        indents.pop();
        out.push({ kind: "out", text: "" });
      }
      if (line.length !== indents[indents.length - 1]) {
        throw new Error("an indentation that matches no block");
      }
      fresh = false;
    }
    const rest = source.slice(i);
    let m: RegExpMatchArray | null;
    if (rest[0] === " ") i++;
    else if (rest[0] === "#") {
      while (i < source.length && source[i] !== "\n") i++;
    } else if (rest[0] === "\n") {
      i++;
      if (parens === 0) {
        out.push({ kind: "line", text: "" });
        fresh = true;
      }
    } else if ((m = rest.match(/^[A-Za-z_][A-Za-z0-9_]*/))) {
      if (m[0].startsWith("__")) throw new Error(`the name ${m[0]}`);
      out.push({ kind: KEYWORDS.has(m[0]) ? "word" : "name", text: m[0] });
      i += m[0].length;
    } else if ((m = rest.match(/^[0-9]+/))) {
      const after = rest[m[0].length] ?? "";
      if (
        /[A-Za-z0-9_.]/.test(after) || /^0./.test(m[0]) ||
        m[0].length > RUN_LIMITS.digits
      ) throw new Error(`the number ${m[0]}${after}`);
      out.push({ kind: "int", text: m[0] });
      i += m[0].length;
    } else if (
      (m = rest.match(/^"""[^\\]*?"""/) ?? rest.match(/^'''[^\\]*?'''/) ??
        rest.match(/^"(?!"")[^"\\\n]*"/) ?? rest.match(/^'(?!'')[^'\\\n]*'/))
    ) {
      out.push({ kind: "doc", text: "" });
      i += m[0].length;
    } else if ((m = rest.match(OPERATORS))) {
      if (m[0] === "(") parens++;
      if (m[0] === ")" && --parens < 0) throw new Error("an extra )");
      out.push({ kind: "op", text: m[0] });
      i += m[0].length;
    } else throw new Error(`${JSON.stringify(rest[0])} is not in the language`);
  }
  if (parens > 0) throw new Error("a ( that is not closed");
  if (!fresh) out.push({ kind: "line", text: "" });
  while (indents.pop()! > 0) out.push({ kind: "out", text: "" });
  out.push({ kind: "end", text: "" });
  return out;
}

/** Reads a program: its functions and, for `run`, the expression of the
 * `print` that ends it. Anything outside the subset is an error, also where the
 * program would never come to it. */
class Parser {
  private at = 0;
  private nest = 0;
  private loops = 0;
  private locals = new Set<string>();
  constructor(private readonly toks: Tok[]) {}

  private is(text: string): boolean {
    const t = this.toks[this.at];
    return t.text === text && text !== "";
  }
  private kind(kind: Tok["kind"], ahead = 0): boolean {
    return this.toks[this.at + ahead]?.kind === kind;
  }
  private take(text: string): boolean {
    if (!this.is(text)) return false;
    this.at++;
    return true;
  }
  private fail(want: string): never {
    const t = this.toks[this.at];
    throw new Error(`${want} expected, not ${t.text || t.kind}`);
  }
  private need(text: string): void {
    if (!this.take(text)) this.fail(text);
  }
  private end(kind: Tok["kind"]): void {
    if (!this.kind(kind)) this.fail(`the end of the ${kind}`);
    this.at++;
  }
  private name(): string {
    if (!this.kind("name")) this.fail("a name");
    return this.toks[this.at++].text;
  }
  private deeper<T>(f: () => T): T {
    if (++this.nest > RUN_LIMITS.nest) throw new Error("nested too deep");
    const v = f();
    this.nest--;
    return v;
  }

  program(print: boolean): { fns: Map<string, Fn>; last: Exp | null } {
    const fns = new Map<string, Fn>();
    while (this.take("def")) {
      const name = this.name();
      if (fns.has(name) || name === "print") {
        throw new Error(`a second ${name}`);
      }
      fns.set(name, this.fn());
    }
    let last: Exp | null = null;
    if (print) {
      this.need("print");
      this.need("(");
      last = this.exp();
      this.need(")");
      this.end("line");
    }
    if (!this.kind("end")) this.fail("the end of the program");
    return { fns, last };
  }

  private annotation(): void {
    const t = this.name();
    if (t !== "int" && t !== "bool") throw new Error(`the type ${t}`);
  }

  private fn(): Fn {
    this.locals = new Set();
    const params: string[] = [];
    this.need("(");
    while (!this.is(")")) {
      const p = this.name();
      if (params.includes(p)) throw new Error(`a second parameter ${p}`);
      params.push(p);
      this.locals.add(p);
      if (this.take(":")) this.annotation();
      if (!this.take(",")) break;
    }
    this.need(")");
    if (this.take("->")) this.annotation();
    const body = this.suite();
    return { params, locals: this.locals, body };
  }

  private suite(): Stm[] {
    this.need(":");
    if (!this.kind("line")) return [this.simple()];
    this.at++;
    if (!this.kind("in")) this.fail("a block");
    this.at++;
    return this.deeper(() => {
      const out: Stm[] = [];
      while (!this.kind("out")) out.push(this.statement());
      this.at++;
      return out;
    });
  }

  private statement(): Stm {
    if (this.take("if")) return this.branch();
    if (this.take("while")) {
      const test = this.exp();
      const body = this.loop();
      return (e) => {
        while (truth(ev(test, e))) {
          const r = block(body, e);
          if (r === "break") break;
          if (r !== null && r !== "continue") return r;
        }
        return null;
      };
    }
    if (this.take("for")) {
      const name = this.name();
      this.locals.add(name);
      this.need("in");
      this.need("range");
      const args = this.args();
      const body = this.loop();
      return (e) => {
        if (e.locals.has("range") || e.run.fns.has("range")) {
          throw new Error("range is not the built-in one");
        }
        const v = args.map((a) => int(ev(a, e)));
        if (v.length < 1 || v.length > 3) throw new Error("range takes 1 to 3");
        const [from, to, by] = v.length === 1 ? [0n, v[0], 1n] : [...v, 1n];
        if (by === 0n) throw new Error("range with a step of 0");
        for (let i = from; by > 0n ? i < to : i > to; i += by) {
          e.vars.set(name, i);
          const r = block(body, e);
          if (r === "break") break;
          if (r !== null && r !== "continue") return r;
        }
        return null;
      };
    }
    return this.simple();
  }

  private loop(): Stm[] {
    this.loops++;
    const body = this.suite();
    this.loops--;
    return body;
  }

  private branch(): Stm {
    const arms: [Exp | null, Stm[]][] = [];
    const test = this.exp();
    arms.push([test, this.suite()]);
    while (this.take("elif")) {
      const test = this.exp();
      arms.push([test, this.suite()]);
    }
    if (this.take("else")) arms.push([null, this.suite()]);
    return (e) => {
      for (const [test, body] of arms) {
        if (test === null || truth(ev(test, e))) return block(body, e);
      }
      return null;
    };
  }

  private simple(): Stm {
    const s = this.small();
    this.end("line");
    return s;
  }

  private small(): Stm {
    if (this.kind("doc")) {
      this.at++;
      return () => null;
    }
    if (this.take("pass")) return () => null;
    if (this.is("break") || this.is("continue")) {
      const word = this.toks[this.at++].text as "break" | "continue";
      if (this.loops === 0) throw new Error(`${word} outside a loop`);
      return () => word;
    }
    if (this.take("return")) {
      if (this.take("None") || this.kind("line")) return () => ({});
      const value = this.exp();
      return (e) => ({ value: ev(value, e) });
    }
    const next = this.toks[this.at + 1]?.text;
    if (this.kind("name") && /^(?:\*\*|\/\/|<<|>>|[-+*%&|^])=$/.test(next)) {
      const name = this.name();
      const op = this.toks[this.at++].text.slice(0, -1);
      const value = this.exp();
      this.locals.add(name);
      return (e) => {
        const old = read(name, e);
        e.vars.set(name, binary(op, old, ev(value, e)));
        return null;
      };
    }
    if (this.kind("name") && (next === "=" || next === "," || next === ":")) {
      return this.assignment();
    }
    const value = this.exp();
    return (e) => {
      ev(value.bare ?? value, e);
      return null;
    };
  }

  private assignment(): Stm {
    const names = [this.name()];
    const chained: string[] = [];
    const typed = this.take(":");
    if (typed) this.annotation();
    else while (this.take(",")) names.push(this.name());
    this.need("=");
    while (
      !typed && names.length === 1 && this.toks[this.at + 1]?.text === "="
    ) {
      chained.push(this.name());
      this.need("=");
    }
    const values = [this.exp()];
    while (this.take(",")) values.push(this.exp());
    if (values.length !== names.length) {
      throw new Error(`${values.length} values for ${names.length} names`);
    }
    for (const n of [...names, ...chained]) this.locals.add(n);
    return (e) => {
      const v = values.map((x) => ev(x, e));
      names.forEach((n, i) => e.vars.set(n, v[i]));
      for (const n of chained) e.vars.set(n, v[0]);
      return null;
    };
  }

  private exp(): Exp {
    return this.deeper(() => {
      const yes = this.any();
      if (!this.take("if")) return yes;
      const test = this.any();
      this.need("else");
      const no = this.exp();
      return (e) => truth(ev(test, e)) ? ev(yes, e) : ev(no, e);
    });
  }

  private any(): Exp {
    return this.joined(
      "or",
      true,
      () => this.joined("and", false, () => this.not()),
    );
  }

  /** `a or b or …` and `a and b and …`: the first operand whose truth is
   * `stop`, or the last one. */
  private joined(word: string, stop: boolean, part: () => Exp): Exp {
    const parts = [part()];
    while (this.take(word)) parts.push(part());
    if (parts.length === 1) return parts[0];
    return (e) => {
      let v: Val = stop;
      for (const p of parts) {
        v = ev(p, e);
        if (truth(v) === stop) break;
      }
      return v;
    };
  }

  private not(): Exp {
    if (!this.take("not")) return this.comparison();
    const of = this.deeper(() => this.not());
    return (e) => !truth(ev(of, e));
  }

  private comparison(): Exp {
    const first = this.level(0);
    const rest: [(a: bigint, b: bigint) => boolean, Exp][] = [];
    while (Object.hasOwn(COMPARISON, this.toks[this.at].text)) {
      const op = COMPARISON[this.toks[this.at++].text];
      rest.push([op, this.level(0)]);
    }
    if (rest.length === 0) return first;
    return (e) => {
      let left = int(ev(first, e));
      for (const [op, part] of rest) {
        const right = int(ev(part, e));
        if (!op(left, right)) return false;
        left = right;
      }
      return true;
    };
  }

  /** The binary operators, those that bind least first, each left to right. */
  private level(n: number): Exp {
    if (n === LEVELS.length) return this.sign();
    const first = this.level(n + 1);
    const rest: [string, Exp][] = [];
    while (LEVELS[n].includes(this.toks[this.at].text)) {
      const op = this.toks[this.at++].text;
      rest.push([op, this.level(n + 1)]);
    }
    if (rest.length === 0) return first;
    return (e) => {
      let v = ev(first, e);
      for (const [op, part] of rest) v = binary(op, v, ev(part, e));
      return v;
    };
  }

  private sign(): Exp {
    const op = this.toks[this.at].text;
    if (op !== "-" && op !== "+" && op !== "~") return this.power();
    this.at++;
    const of = this.deeper(() => this.sign());
    return (e) => {
      const v = int(ev(of, e));
      return op === "+" ? v : sized(op === "-" ? -v : ~v);
    };
  }

  private power(): Exp {
    const base = this.atom();
    if (!this.take("**")) return base;
    const to = this.deeper(() => this.sign());
    return (e) => {
      const b = ev(base, e);
      return binary("**", b, ev(to, e));
    };
  }

  private args(): Exp[] {
    this.need("(");
    const out: Exp[] = [];
    while (!this.is(")")) {
      out.push(this.exp());
      if (!this.take(",")) break;
    }
    this.need(")");
    return out;
  }

  private atom(): Exp {
    if (this.take("(")) {
      const v = this.exp();
      this.need(")");
      return v;
    }
    if (this.take("True")) return () => true;
    if (this.take("False")) return () => false;
    if (this.kind("int")) {
      const v = BigInt(this.toks[this.at++].text);
      return () => v;
    }
    const name = this.name();
    if (!this.is("(")) return (e) => read(name, e);
    const args = this.args();
    const bare = (e: Env) => {
      if (e.locals.has(name)) throw new Error(`${name} is no function`);
      const f = e.run.fns.get(name);
      const builtin = f ? undefined : BUILTINS.get(name);
      if (!f && !builtin) throw new Error(`no function ${name}`);
      const v = args.map((a) => ev(a, e));
      return f ? call(f, v, e.run) : builtin!(v);
    };
    const value: Exp = (e) => {
      const v = bare(e);
      if (v === undefined) throw new Error(`${name} returned no value`);
      return v;
    };
    value.bare = bare;
    return value;
  }
}

function read(name: string, e: Env): Val {
  const v = e.vars.get(name);
  if (v === undefined) throw new Error(`${name} has no value`);
  return v;
}

function block(body: Stm[], e: Env): Out {
  for (const s of body) {
    const r = ev(s, e);
    if (r !== null) return r;
  }
  return null;
}

function call(f: Fn, args: Val[], run: Run): Val | undefined {
  if (args.length !== f.params.length) {
    throw new Error("wrong number of arguments");
  }
  const vars = new Map(f.params.map((p, i) => [p, args[i]]));
  const r = block(f.body, { run, locals: f.locals, vars });
  return r !== null && typeof r === "object" ? r.value : undefined;
}

function whole(v: Val | undefined): number {
  if (typeof v !== "bigint") throw new Error("the result is no integer");
  const n = Number(v);
  if (!Number.isSafeInteger(n)) {
    throw new Error("the result is not a safe integer");
  }
  return n;
}

/** What a program of functions and one last `print(EXPRESSION)` prints. */
export function runProgram(source: string): number {
  const { fns, last } = new Parser(tokens(source)).program(true);
  const run: Run = { steps: 0, depth: 0, fns };
  return whole(ev(last!, { run, locals: new Set(), vars: new Map() }));
}

const WHOLE = "(?:0|-?[1-9][0-9]{0,14})";
/** A test: `NAME(INTEGERS) == INTEGER`. */
export const TEST = new RegExp(
  `^([A-Za-z_][A-Za-z0-9_]*)\\(((?:${WHOLE}(?:, ?${WHOLE})*)?)\\) == (${WHOLE})$`,
);

/** The number a test names, or null when it is no test. */
export function testClaims(test: string): number | null {
  const m = test.match(TEST);
  return m ? Number(m[3]) : null;
}

/** What a test's call gives, with the functions of `source`. */
export function runTest(source: string, test: string): number {
  const m = test.match(TEST);
  if (!m) throw new Error("not a test");
  const { fns } = new Parser(tokens(source)).program(false);
  const f = fns.get(m[1]);
  if (!f) throw new Error(`the program has no function ${m[1]}`);
  const args = m[2] === "" ? [] : m[2].split(",").map((a) => BigInt(a.trim()));
  return whole(call(f, args, { steps: 0, depth: 0, fns }));
}

/** The program a text holds: what stands between its two ``` lines, or the
 * whole text when it has none. A text with more has no one program: null. */
export function programOf(text: string): string | null {
  const parts = text.split("```");
  if (parts.length === 1) return text;
  if (parts.length !== 3) return null;
  const inside = parts[1].match(/^[A-Za-z0-9]*\n([^]*)\n$/);
  const fenced = (parts[0] === "" || parts[0].endsWith("\n")) &&
    (parts[2] === "" || parts[2].startsWith("\n"));
  return inside && fenced ? inside[1] : null;
}

/** Whether a check's text is taken from `source` as its op asks: `run` takes
 * the one program, `test` a whole line (after `assert`, if it has one), the
 * others any part. A part of a program, or of a test, would say something else. */
export function takenFrom(
  source: string,
  c: { op: string; text: string },
): boolean {
  if (c.op === "run") return programOf(source) === c.text;
  if (c.op === "test") {
    return source.split("\n").some((l) =>
      l.trim().replace(/^assert /, "") === c.text
    );
  }
  return source.includes(c.text);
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
 * check measures what the question asks is left to the reader.
 *
 * Under `test` the quote is the answer's whole program and `claimed` the number
 * the question's test names: the answer offers its program as one that gives it. */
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
  const test = body.check.op === "test";
  if (
    test
      ? programOf(answerText) !== body.quote
      : !answerText.includes(body.quote)
  ) {
    return {
      problem: test
        ? "QUOTE_ABSENT the quote is not the answer's whole program"
        : "QUOTE_ABSENT the quote is not in the answer's text",
    };
  }
  if (test && testClaims(body.check.text) !== body.claimed) {
    return { problem: "CLAIM_NOT_QUOTED the test names another number" };
  }
  if (!test && !quotesInteger(body.quote, body.claimed)) {
    return {
      problem: "CLAIM_NOT_QUOTED the claimed number is not in the quote",
    };
  }
  if (!takenFrom(askPrompt, body.check)) {
    return {
      problem: "CHECK_NOT_IN_ASK the check's text is not in the question",
    };
  }
  let got: number;
  try {
    got = runCheck(body.check, test ? body.quote : undefined);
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
