#!/usr/bin/env python3
"""The language of the ops `run` and `test` (src/x7040_fed_replayer.ts) held to CPython.

Programs are generated at random, half of them damaged by a random edit, and run by CPython and by the replayer. The
replayer may refuse a program; when it gives a number, CPython must print that number. `--write` keeps a corpus with
CPython's answers in tests/vectors/run.json, which the case RUN-CPYTHON reads on every check.

    python3 tests/run_corpus.py [--count N] [--seed S] [--write]"""
import argparse
import ast
import contextlib
import io
import json
import random
import signal
import subprocess
import sys
import warnings
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "tests/vectors/run.json"
NAMES = ["n", "a", "b", "k", "i", "j", "total"]
warnings.simplefilter("ignore")


class Gen:
    def __init__(self, rnd: random.Random):
        self.r = rnd
        self.fns: list[tuple[str, int]] = []

    def exp(self, names: list[str], deep: int = 0) -> str:
        r, sub = self.r, lambda: self.exp(names, deep + 1)
        kind = r.randrange(16) if deep < 4 else r.randrange(3)
        if kind < 2 and names:
            return r.choice(names)
        if kind < 3:
            return str(r.choice([0, 1, 2, 3, 5, 7, 10, 97, r.randrange(1000)]))
        if kind < 8:
            return f"{sub()} {r.choice(['+', '-', '*', '//', '%', '+', '-', '*', '&', '|', '^', '<<', '>>'])} {sub()}"
        if kind == 8:
            return f"({sub()})"
        if kind == 9:
            said = r.choice(["-", "+", "~", "not ", "- -", "not not "]) + sub()
            return said if r.random() < 0.2 else f"({said})"
        if kind == 10:
            return f"{sub()} {r.choice(['<', '<=', '>', '>=', '==', '!='])} {sub()}" + (f" < {sub()}" if r.random() < 0.3 else "")
        if kind == 11:
            return f"{sub()} {r.choice(['and', 'or'])} {sub()}" + (f" or {sub()}" if r.random() < 0.3 else "")
        if kind == 12:
            return f"{sub()} if {sub()} else {sub()}"
        if kind == 13:
            return f"{sub()} ** {r.choice(['2', '3', '0', '-1', 'True', '2 ** 2'])}"
        if kind == 14:
            return r.choice([f"abs({sub()})", f"min({sub()}, {sub()})", f"max({sub()}, {sub()}, {sub()})", f"int({sub()})"])
        if not self.fns:
            return r.choice(["True", "False"])
        name, n = r.choice(self.fns)
        return f"{name}({', '.join(sub() for _ in range(n))})"

    def block(self, names: list[str], pad: str, deep: int, loop: bool) -> list[str]:
        r, out = self.r, []
        for _ in range(r.randrange(1, 4)):
            kind = r.randrange(12)
            if kind < 3 or deep > 2:
                n = r.choice(NAMES)
                out.append(pad + r.choice([f"{n} = {self.exp(names)}", f"{n}: int = {self.exp(names)}"]))
                names = [*names, n]
            elif kind == 3:
                out.append(pad + f"{r.choice(names)} {r.choice(['+', '-', '*', '//', '%', '**', '&', '|', '^', '<<', '>>'])}= {self.exp(names, 2)}")
            elif kind == 4:
                x, y = r.choice(NAMES), r.choice(NAMES)
                out.append(pad + r.choice([f"{x}, {y} = {self.exp(names)}, {self.exp(names)}", f"{x} = {y} = {self.exp(names)}"]))
                names = [*names, x, y]
            elif kind < 7:
                out += [pad + f"if {self.exp(names)}:", *self.block(names, pad + "    ", deep + 1, loop)]
                if r.random() < 0.3:
                    out += [pad + f"elif {self.exp(names)}:", *self.block(names, pad + "    ", deep + 1, loop)]
                if r.random() < 0.5:
                    out += [pad + "else:", *self.block(names, pad + "    ", deep + 1, loop)]
            elif kind < 9:
                n = r.choice(NAMES)
                args = r.choice([self.exp(names, 3), f"1, {self.exp(names, 3)} + 1", f"{self.exp(names, 3)}, {r.randrange(9)}, -1", "True, 6, 2"])
                out += [pad + f"for {n} in range({args}):", *self.block([*names, n], pad + "  ", deep + 1, True)]
                names = [*names, n] if r.random() < 0.3 else names
            elif kind == 9:
                out += [pad + "k = 0", pad + f"while k < {r.randrange(12)}:", pad + "    k += 1", *self.block([*names, "k"], pad + "    ", deep + 1, True)]
            elif kind == 10 and loop:
                out.append(pad + f"if {self.exp(names)}: {r.choice(['break', 'continue'])}")
            else:
                out.append(pad + r.choice(["pass", f"return {self.exp(names)}", "# note", '"""A note."""', f"if {self.exp(names)}: return {self.exp(names)}"]))
        return [*out, pad + "pass"]

    def program(self) -> str:
        r, lines = self.r, []
        for name in r.sample(["f", "g", "h", "abs"], r.randrange(1, 4)):
            params = r.sample(NAMES[:4], r.randrange(1, 3))
            self.fns.append((name, len(params)))
            typed = r.random() < 0.3
            lines.append(f"def {name}({', '.join(p + (': int' if typed else '') for p in params)}){' -> int' if typed else ''}:")
            if r.random() < 0.3:
                lines += [f"    if {params[0]} <= 1:", f"        return {self.exp(params, 3)}"]
            if r.random() < 0.8:
                lines.append("    " + " = ".join(x for x in NAMES if x not in params) + f" = {r.randrange(4)}")
            lines += self.block(params, "    ", 0, False) + [f"    return {self.exp(params)}"] + [""] * r.randrange(3)
        name, n = self.fns[-1]
        said = f"{name}({', '.join(str(r.randrange(-3, 14)) for _ in range(n))})"
        return "\n".join([*lines, f"print({said})" if r.random() < 0.3 else f"print(int({said}))"])


def damaged(text: str, r: random.Random) -> str:
    bits = ["(", ")", ":", "=", "==", "\n", " ", "    ", "0", "1", "not ", "-", "**", ",", "#", '"', "'''", "break\n", "return\n", "if ", "else ", "n", "1.0", "07", "_", "\\\n", "~", "&", "<<", "None"]
    for _ in range(r.randrange(1, 3)):
        i = r.randrange(len(text))
        text = text[:i] + r.choice(bits) + text[i + r.choice([0, 0, 1, 2, 5]):]
    return text


def bounded(op: str, a: int, b: int) -> int:
    """`a << b` or `a ** b`, refused where CPython would fill the memory: no signal stops it there.

    The replayer stops at 256 bits, so a number refused here is never one it gives."""
    grows = a != 0 if op == "<<" else abs(a) > 1
    if grows and b * (1 if op == "<<" else abs(a).bit_length()) > 1_000_000:
        raise OverflowError(op)
    return a << b if op == "<<" else a ** b


class Bounded(ast.NodeTransformer):
    OPS = {ast.LShift: "<<", ast.Pow: "**"}

    def call(self, node, left, right):
        args = [ast.Constant(self.OPS[type(node.op)]), left, right]
        return ast.Call(ast.Name("bounded ", ast.Load()), args, [])

    def visit_BinOp(self, node):
        self.generic_visit(node)
        return self.call(node, node.left, node.right) if type(node.op) in self.OPS else node

    def visit_AugAssign(self, node):
        self.generic_visit(node)
        if type(node.op) not in self.OPS or not isinstance(node.target, ast.Name):
            return node
        return ast.Assign([node.target], self.call(node, ast.Name(node.target.id, ast.Load()), node.value))


def cpython(text: str) -> int | None:
    """What CPython prints, when that is one integer."""
    def stop(*_):
        raise TimeoutError
    signal.signal(signal.SIGALRM, stop)
    signal.setitimer(signal.ITIMER_REAL, 0.5)
    out = io.StringIO()
    try:
        with contextlib.redirect_stdout(out):
            compile(text, "p", "exec")  # what is no Python is refused as it stands
            tree = ast.fix_missing_locations(Bounded().visit(ast.parse(text)))
            exec(compile(tree, "p", "exec"), {"__name__": "p", "bounded ": bounded})
        said = out.getvalue()
        return int(said) if len(said) < 400 and said == f"{int(said)}\n" else None
    except (Exception, RecursionError):
        return None
    finally:
        signal.setitimer(signal.ITIMER_REAL, 0)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--count", type=int, default=2000)
    ap.add_argument("--seed", type=int, default=1)
    ap.add_argument("--write", action="store_true", help=f"keep the programs and CPython's answers in {OUT.relative_to(ROOT)}")
    ap.add_argument("--reasons", action="store_true", help="why the replayer refused what CPython runs")
    a = ap.parse_args()
    r = random.Random(a.seed)
    programs = [Gen(r).program() for _ in range(a.count)]
    programs = [damaged(p, r) if i % 2 else p for i, p in enumerate(programs)]
    js = ("import { runProgram } from './src/x7040_fed_replayer.ts';"
          "const all = JSON.parse(await new Response(Deno.stdin.readable).text());"
          "console.log(JSON.stringify(all.map((p) => { try { return runProgram(p); } catch (e) { return String(e.message); } })));")
    ours = json.loads(subprocess.run(["deno", "eval", js], cwd=ROOT, input=json.dumps(programs), capture_output=True, text=True, check=True).stdout)
    wrong, kept, refused = [], [], 0
    for text, got in zip(programs, ours):
        want = cpython(text)
        if isinstance(got, int) and got != want:
            wrong.append((text, got, want))
        elif isinstance(got, int):
            kept.append({"program": text, "prints": got})
        elif want is not None:
            refused += 1
    if a.reasons:
        why = Counter(got for text, got in zip(programs, ours) if isinstance(got, str) and cpython(text) is not None)
        print("\n".join(f"{n:5} {reason}" for reason, n in why.most_common(25)))
    for text, got, want in wrong[:3]:
        print(f"--- {text}\n--- the replayer gives {got}, CPython {want}")
    print(f"{len(programs)} programs: {len(kept)} with the same number, {refused} that only CPython runs, {len(wrong)} wrong")
    if a.write and not wrong:
        short = [k for k in kept if len(k["program"]) < 700][:120]
        OUT.write_text(json.dumps({"by": "python3 tests/run_corpus.py --write", "cpython": sys.version.split()[0], "programs": short}, indent=1) + "\n")
    return 1 if wrong else 0


if __name__ == "__main__":
    sys.exit(main())
