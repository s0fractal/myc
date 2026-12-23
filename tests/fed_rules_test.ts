// tests/fed_rules_test.ts — other rules of selection and the last witness
// (x7065), over logs written by hand. That a second reader computes the same
// from random logs is in fed0_worlds_test.ts.

import type { Envelope } from "../src/x7000_fed_envelope.ts";
import { budgets } from "../src/x7060_fed_budget.ts";
import { FLOOR, RULES, select, witnesses } from "../src/x7065_fed_rules.ts";

const failures: string[] = [];
function check(id: string, got: unknown, want: unknown): void {
  const [g, w] = [got, want].map((x) => JSON.stringify(x));
  console.log((g === w ? "ok   " : "FAIL ") + id + (g === w ? "" : `: ${g}`));
  if (g !== w) failures.push(id);
}

/** Admitted envelopes, unsigned: the projections read no signature. */
class Log {
  adm: { id: string; env: Envelope }[] = [];
  day = 1;
  put(from: string, type: string, body: Record<string, unknown>): string {
    const at = new Date(Date.UTC(2027, 0, this.day)).toISOString()
      .replace(".000Z", "Z");
    const id = `${type}${this.adm.length}`;
    this.adm.push({ id, env: { from, type, at, body } as unknown as Envelope });
    return id;
  }
  card = (op: string, member: string) =>
    this.put(op, "card", { member, name: member });
  ask = (to: string[] = [], sealed = false) =>
    this.put("op", "ask", {
      prompt: "2 * 3",
      to,
      ...(sealed ? { sealed: "0".repeat(64) } : {}),
    });
  /** An ask answered by these and settled: 6 is right. */
  open(said: Record<string, string>, op = "arith") {
    const ask = this.ask();
    for (const [m, text] of Object.entries(said)) {
      this.put(m, "answer", { ask, text });
    }
    this.put("op", "check", { ask, check: { op, text: "2 * 3" }, expect: 6 });
  }
  sealed(right: boolean, said: Record<string, string>) {
    const ask = this.ask([], true);
    for (const [m, text] of Object.entries(said)) {
      this.put(m, "answer", { ask, text });
    }
    const claimed = right ? 6 : 7;
    this.put("op", "reveal", { ask, claimed, expect: 6 });
  }
}

const day = (n: number) =>
  new Date(Date.UTC(2027, 0, n)).toISOString().slice(0, 10);

Deno.test("rules of selection and the last witness", () => {
  {
    // All are at 0 when `first` is asked; b (of operator op, as a) earns by an
    // answer it gave all the same, and a and c (of op2) stay at 0.
    const l = new Log();
    for (const [op, m] of [["op", "a"], ["op", "b"], ["op2", "c"]]) {
      l.card(op, m);
    }
    l.day = 35;
    l.open({ b: "6" });
    l.day = 40;
    const first = l.adm.find((x) => x.env.type === "ask")!.id;
    const [all, _toB, seal] = [l.ask(), l.ask(["b"]), l.ask([], true)];
    const is = (rule: string) => {
      const s = select(l.adm, rule);
      return Object.values(s.members).map((
        m,
      ) => [m.budget, m.dormant, m.weight, m.unasked]);
    };
    const b = budgets(l.adm).members;
    check("RULE-SPEC", is("spec"), [
      [0, true, 0, [first, all, seal]],
      [b.b.budget, false, 1000, [first]],
      [0, true, 0, [first, all, seal]],
    ]);
    check("RULE-DOOR", is("door"), [
      [0, true, 0, [first, all]],
      [b.b.budget, false, 1000, [first]],
      [0, true, 0, [first, all]],
    ]);
    const f = select(l.adm, "floor").members;
    check("RULE-FLOOR", [
      f.a.budget,
      f.c.budget,
      f.b.budget >= FLOOR,
      Object.values(f).some((m) => m.dormant || m.unasked.length),
    ], [FLOOR, FLOOR, true, false]);
    // op2 has nobody else: c is heard, and weighs as much as a and b together.
    check("RULE-OPERATOR", is("operator"), [
      [0, true, 0, [all, seal]],
      [b.b.budget, false, 500, []],
      [0, false, 500, []],
    ]);
    // A false call takes a budget below the floor, and decay leaves it there.
    const g = new Log();
    g.card("op", "a");
    g.day = 60;
    g.sealed(true, { a: "WRONG" });
    g.day = 61;
    g.ask();
    const low = select(g.adm, "floor").members.a;
    check("RULE-FLOOR-LOST", [low.budget, low.dormant], [0, true]);
    let why = "";
    try {
      select(l.adm, "toString");
    } catch (e) {
      why = (e as Error).message;
    }
    check(
      "RULE-NAMED",
      why,
      `no rule toString: ${Object.keys(RULES)}`
        .replaceAll(",", ", "),
    );
  }
  {
    // Two witnesses, one, none: as one falls silent and the other's day passes.
    const l = new Log();
    for (const [op, m] of [["op", "a"], ["op2", "b"], ["op", "c"]]) {
      l.card(op, m);
    }
    l.open({ a: "6", b: "6", c: "5" });
    l.day = 10;
    l.open({ a: "7", b: "It is 6.", c: "none" });
    const arith = (d: number) => {
      const k = witnesses(l.adm, day(d)).kinds.arith;
      return [k.settled, k.witnesses, k.operators, k.last];
    };
    check("WITNESS-LAST", [arith(30), arith(31), arith(40)], [
      [2, ["a", "b"], ["op", "op2"], null],
      [1, ["b"], ["op2"], "member"],
      [0, [], [], null],
    ]);
    check("WITNESS-COUNTS", witnesses(l.adm, day(10)).kinds.arith.members, {
      a: { told: 1, of: 2 },
      b: { told: 2, of: 2 },
      c: { told: 0, of: 1 },
    });
    l.put("op2", "revoke", { member: "b" });
    check("WITNESS-REVOKED", arith(31), [1, [], [], null]);
  }
  {
    // One that calls all wrong catches each canary and tells nothing apart.
    const l = new Log();
    for (const m of ["a", "b", "c"]) l.card("op", m);
    l.sealed(true, { a: "RIGHT", b: "WRONG", c: "right" });
    l.sealed(false, { a: "WRONG", b: "WRONG", c: "wrong" });
    const { right, wrong } = witnesses(l.adm).kinds;
    check("WITNESS-CONSTANT", [
      right.witnesses,
      wrong.witnesses,
      wrong.last,
      wrong.members.b,
      right.members.b,
      right.settled,
    ], [["a", "c"], ["a", "c"], "operator", { told: 1, of: 1 }, {
      told: 0,
      of: 1,
    }, 1]);
  }
  if (failures.length) throw new Error("FAIL " + failures.join(" "));
});
