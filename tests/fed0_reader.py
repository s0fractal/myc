#!/usr/bin/env python3
"""A second reader of myc.fed/0: the rules of protocols/fed/SPEC.md in another language, sharing no code with src/ (its
author had read src/). It replays a log under a roster and gives each envelope's verdict and the members' budgets. Python's standard library alone, so a reader who trusts
neither this repository's code nor the hub can run it.

    python3 tests/fed0_reader.py https://myc.md                 # the hub's log under the hub's roster
    python3 tests/fed0_reader.py LOG.json --roster ROSTER.json  # a list of envelopes from a file
    python3 tests/fed0_reader.py --worlds < WORLDS.json         # many logs at once (tests/fed0_worlds_test.ts)
    python3 tests/fed0_reader.py --programs < PROGRAMS.json     # what each program prints, null for one that does not run

Prints JSON: how many were admitted, what was refused and why, and the budgets. Exit 1 when an envelope was refused.
What it does not show: that the hub showed everything (SPEC section 8), or that an answer is true."""
import ast
import argparse
import datetime
import hashlib
import json
import re
import sys
import threading
import unicodedata
import urllib.request

# ---- Ed25519 (RFC 8032), without the cofactor, by keys that are canonical points and not of small order

P = 2**255 - 19
L = 2**252 + 27742317777372353535851937790883648493
D = -121665 * pow(121666, P - 2, P) % P
ONE = (0, 1, 1, 0)


def add(p, q):
    a, b = (p[1] - p[0]) * (q[1] - q[0]) % P, (p[1] + p[0]) * (q[1] + q[0]) % P
    c, d = 2 * p[3] * q[3] * D % P, 2 * p[2] * q[2] % P
    e, f, g, h = b - a, d - c, d + c, b + a
    return e * f % P, g * h % P, f * g % P, e * h % P


def times(n, p):
    out = ONE
    while n:
        if n & 1:
            out = add(out, p)
        p, n = add(p, p), n >> 1
    return out


def point(raw):
    """The point 32 bytes name, or None: y is below P, x exists, and there is no negative zero."""
    y = int.from_bytes(raw, "little")
    sign, y = y >> 255, y & (2**255 - 1)
    if y >= P:
        return None
    x2 = (y * y - 1) * pow(D * y * y + 1, P - 2, P) % P
    x = pow(x2, (P + 3) // 8, P)
    if (x * x - x2) % P:
        x = x * pow(2, (P - 1) // 4, P) % P
    if (x * x - x2) % P or (x == 0 and sign):
        return None
    x = P - x if x & 1 != sign else x
    return x, y, 1, x * y % P


def pack(p):
    z = pow(p[2], P - 2, P)
    return (p[1] * z % P | (p[0] * z % P & 1) << 255).to_bytes(32, "little")


BASE = point((4 * pow(5, P - 2, P) % P).to_bytes(32, "little"))


def signed(key, message, sig):
    a, s = point(key), int.from_bytes(sig[32:], "little")
    if a is None or pack(times(8, a)) == pack(ONE) or s >= L:
        return False
    k = int.from_bytes(hashlib.sha512(sig[:32] + key + message).digest(), "little") % L
    x, y, z, t = times(k, a)
    return pack(add(times(s, BASE), (-x % P, y, z, -t % P))) == sig[:32]


# ---- section 3: the envelope

SAFE = 2**53 - 1
LETTERS = "0123456789abcdef"


def whole(v):
    return isinstance(v, int) and not isinstance(v, bool) and -SAFE <= v <= SAFE


def halves(s):
    """The text with a character for each of its UTF-16 code units: the unit of every length, search and count."""
    raw = s.encode("utf-16-le", "surrogatepass")
    return "".join(chr(raw[i] | raw[i + 1] << 8) for i in range(0, len(raw), 2)) if not s.isascii() else s


def units(s):
    return len(halves(s))


def within(part, whole_text):
    return halves(part) in halves(whole_text)


def text(s):
    return re.sub("[\ud800-\udfff]", lambda m: f"\\u{ord(m[0]):04x}", json.dumps(s, ensure_ascii=False))


def canonical(v):
    """Written with a stack of its own, not by recursion: 65536 bytes hold thirty thousand nested arrays."""
    out, todo = [], [(False, v)]            # what is still to be written, last first: text as it stands, or a value
    while todo:
        plain, v = todo.pop()
        if plain:
            out.append(v)
        elif v is None or isinstance(v, bool):
            out.append({None: "null", True: "true", False: "false"}[v])
        elif isinstance(v, str):
            out.append(text(v))
        elif isinstance(v, int):
            if not whole(v):
                raise ValueError("a number that is not a safe integer")
            out.append(str(v))
        elif isinstance(v, list):
            out.append("[")
            todo.append((True, "]"))
            for n in range(len(v) - 1, -1, -1):
                todo += [(False, v[n]), (True, "," if n else "")]
        elif isinstance(v, dict):
            out.append("{")
            todo.append((True, "}"))
            keys = sorted(v, key=lambda k: k.encode("utf-16-be", "surrogatepass"))
            for n in range(len(keys) - 1, -1, -1):
                todo += [(False, v[keys[n]]), (True, ("," if n else "") + text(keys[n]) + ":")]
        else:
            raise ValueError("no such value")
    return "".join(out)


def is_hex(v, n):
    return isinstance(v, str) and len(v) == n and all(c in LETTERS for c in v)


def moment(v):
    """`at` as a time, or None: the one form, and a second that UTC has."""
    if not isinstance(v, str) or not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z", v):
        return None
    try:
        return datetime.datetime(int(v[:4]), int(v[5:7]), int(v[8:10]), int(v[11:13]), int(v[14:16]), int(v[17:19]))
    except ValueError:
        return None


# ---- section 4: the bodies

def words(v, most, least=1):
    return isinstance(v, str) and least <= units(v) <= most


NUMBER = r"(?:0|-?[1-9][0-9]{0,14})"
TEST = re.compile(rf"([A-Za-z_][A-Za-z0-9_]*)\(((?:{NUMBER}(?:, ?{NUMBER})*)?)\) == ({NUMBER})")
ARITH = re.compile(r" *[0-9]{1,9}( *[+*] *[0-9]{1,9})* *")


def check_shape(c, kind):
    if not isinstance(c, dict):
        return False
    op, t = c.get("op"), c.get("text")
    if set(c) != ({"op", "text", "needle"} if op == "count" else {"op", "text"}):
        return False
    if op == "count":
        return words(t, 4000) and words(c["needle"], 64)
    if op == "arith":
        return words(t, 64) and ARITH.fullmatch(t) is not None
    if op == "run":
        return words(t, 4000)
    return op == "test" and kind == "challenge" and isinstance(t, str) and TEST.fullmatch(t) is not None


def body_shape(kind, b):
    if kind == "card":
        m = b.get("model")
        return is_hex(b.get("member"), 64) and words(b.get("name"), 80) and words(b.get("node"), 80) \
            and isinstance(m, dict) and all(isinstance(m.get(k), str) for k in ("runtime", "name", "digest"))
    if kind == "revoke":
        return is_hex(b.get("member"), 64)
    if kind == "ask":
        return words(b.get("prompt"), 16000) and isinstance(b.get("to"), list) \
            and all(is_hex(k, 64) for k in b["to"]) and whole(b.get("seed"))
    if kind == "answer":
        return is_hex(b.get("ask"), 64) and isinstance(b.get("text"), str) and is_hex(b.get("text_sha256"), 64)
    if kind == "stance":
        return is_hex(b.get("target"), 64) and b.get("stance") in ("agree", "disagree", "unsure") \
            and isinstance(b.get("reason"), str)
    numbers = whole(b.get("expect")) and (kind == "check" or whole(b.get("claimed")))
    if not numbers or not check_shape(b.get("check"), kind):
        return False
    if kind == "challenge":
        most = 4000 if b["check"]["op"] == "test" else 400
        return is_hex(b.get("target"), 64) and words(b.get("quote"), most)
    if kind == "check":
        return set(b) == {"ask", "check", "expect"} and is_hex(b["ask"], 64)
    return set(b) == {"ask", "statement", "claimed", "check", "expect", "salt"} and is_hex(b["ask"], 64) \
        and words(b["statement"], 4000) and is_hex(b["salt"], 32)


KINDS = ("card", "revoke", "ask", "answer", "stance", "challenge", "check", "reveal")


def envelope(e):
    """(id, None) of an envelope that says what section 3 asks, or (None, code)."""
    if not isinstance(e, dict) or set(e) != {"v", "type", "from", "at", "body", "sig"}:
        return None, "SHAPE"
    if e["v"] != "myc.fed/0" or e["type"] not in KINDS or not is_hex(e["from"], 64) or not is_hex(e["sig"], 128) \
            or moment(e["at"]) is None or not isinstance(e["body"], dict):
        return None, "SHAPE"
    try:
        raw = canonical(e).encode()
    except ValueError:
        return None, "SHAPE"
    if not body_shape(e["type"], e["body"]):
        return None, "SHAPE"
    if len(raw) > 65536:
        return None, "TOO_LARGE"
    said = b"myc.fed/0\n" + canonical({k: v for k, v in e.items() if k != "sig"}).encode()
    if not signed(bytes.fromhex(e["from"]), said, bytes.fromhex(e["sig"])):
        return None, "BAD_SIGNATURE"
    return hashlib.sha256(raw).hexdigest(), None


# ---- section 5: what a check gives

class Unfit(Exception):
    """The check does not run."""


def program_of(t):
    parts = t.split("```")
    if len(parts) == 1:
        return t
    inside = len(parts) == 3 and re.fullmatch(r"[A-Za-z0-9]*\n(.*)\n", parts[1], re.S)
    before = inside and (parts[0] == "" or parts[0].endswith("\n"))
    return inside[1] if before and (parts[2] == "" or parts[2].startswith("\n")) else None


BINARY = {ast.Add: lambda a, b: a + b, ast.Sub: lambda a, b: a - b, ast.Mult: lambda a, b: a * b,
          ast.FloorDiv: lambda a, b: a // b, ast.Mod: lambda a, b: a % b, ast.BitAnd: lambda a, b: a & b,
          ast.BitOr: lambda a, b: a | b, ast.BitXor: lambda a, b: a ^ b, ast.RShift: lambda a, b: a >> b,
          ast.LShift: lambda a, b: a << b if not a or b <= 256 else big(),
          ast.Pow: lambda a, b: a**b if b >= 0 and (b <= 256 or a in (-1, 0, 1)) else big()}
COMPARE = {ast.Eq: lambda a, b: a == b, ast.NotEq: lambda a, b: a != b, ast.Lt: lambda a, b: a < b,
           ast.LtE: lambda a, b: a <= b, ast.Gt: lambda a, b: a > b, ast.GtE: lambda a, b: a >= b}
UNARY = {ast.USub: lambda a: -a, ast.UAdd: lambda a: +a, ast.Invert: lambda a: ~int(a), ast.Not: lambda a: not a}


def big():
    raise Unfit("no number of the language")


WORD = re.compile(r"""(?P<space>\ +)|(?P<line>\n)|(?P<note>\#[^\n]*)|(?P<name>(?!__)[A-Za-z_][A-Za-z0-9_]*)
    |(?P<int>(?:0|[1-9][0-9]{0,17})(?![A-Za-z0-9_.]))
    |(?P<text>\"{3}[^\\]*?\"{3}|'{3}[^\\]*?'{3}|"(?!"")[^"\\\n]*"|'(?!'')[^'\\\n]*')
    |(?P<op>(?:\*\*|//|<<|>>|[-+*%&|^])=|\*\*|//|<<|>>|==|!=|<=|>=|->|[-+*%&|^~<>()=:,])""", re.X)


def lines_of(source):
    """The words of each line of a program as section 5.4 writes them, a line running on inside parentheses. Python
    reads more than the language has (1_000, a tab, `;`), and its tree no longer tells how a thing was written."""
    if re.search(r"[\x00-\x09\x0b-\x1f\x7f]", source):
        raise Unfit("a control character")
    out, depth, at = [[]], 0, 0
    while at < len(source):
        m = WORD.match(source, at)
        if m is None:
            raise Unfit(f"{source[at]!r} is not in the language")
        at, kind = m.end(), m.lastgroup
        if kind == "line" and depth == 0:
            out.append([])
        elif kind not in ("space", "line", "note"):
            depth += {"(": 1, ")": -1}.get(m[0], 0)
            if kind == "text" and depth:
                raise Unfit("a text in parentheses")
            out[-1].append("" if kind == "text" else m[0])
    return [words for words in out if words]


def written_plainly(words):
    """Refuses, in one line, what the tree of the line does not show: parentheses round what is no value, a comma too many."""
    depth, parts, commas = 0, [[]], [0]
    for i, w in enumerate(words):
        before, after = words[i - 1] if i else ":", words[i + 1] if i + 1 < len(words) else None
        if w == "" and not (before == ":" and after is None) or w == "None" and not (before == "return" and after is None) \
                or before == ")" and (w == "(" or re.fullmatch(r"(?!==)[^\w<>!=].?=|<<=|>>=", w)) or w == "(" and (before in ("for", "->") or before == ":" and depth) or w == ")" and before == "," and words[0] == "print" and after is None:
            raise Unfit(f"{before} {w} {after}")
        depth += {"(": 1, ")": -1}.get(w, 0)
        if w == "=" and depth == 0:
            parts.append([])
            commas.append(0)
            continue
        commas[-1] += w == "," and depth == 0
        parts[-1].append(w)
    if words[-1] == ",":
        raise Unfit("a comma at the end")
    *names, value = parts
    if any("(" in n or n[-1:] == [","] for n in names) or names and commas[-1] != (commas[0] if len(names) == 1 else 0) \
            or len(names) > 1 and any(commas):
        raise Unfit("names and values differ in number")


def plain(n):
    """Refuses an expression the language does not have, also where the program would never come to it."""
    if isinstance(n, ast.Call):
        ok = isinstance(n.func, ast.Name) and not n.keywords
        inside = n.args
    else:
        ok = isinstance(n, ast.Constant) and type(n.value) in (int, bool) or isinstance(n, (ast.Name, ast.UnaryOp, ast.BoolOp, ast.IfExp)) \
            or isinstance(n, ast.BinOp) and type(n.op) in BINARY or isinstance(n, ast.Compare) and all(type(o) in COMPARE for o in n.ops)
        inside = [x for x in ast.iter_child_nodes(n) if isinstance(x, ast.expr)]
    if not ok:
        raise Unfit(type(n).__name__)
    for x in inside:
        plain(x)


def hint(n):
    if n is not None and not (isinstance(n, ast.Name) and n.id in ("int", "bool")):
        raise Unfit("a type that is neither int nor bool")


def plain_block(body, looped):
    for s in body:
        if isinstance(s, (ast.If, ast.While)):
            plain(s.test)
            plain_block(s.body, looped or isinstance(s, ast.While))
            plain_block(s.orelse, looped)
        elif isinstance(s, ast.For):
            c = s.iter
            if not isinstance(s.target, ast.Name) or not isinstance(c, ast.Call) or not isinstance(c.func, ast.Name) or c.func.id != "range":
                raise Unfit("no range")
            plain(c)
            plain_block(s.body, True)
        elif isinstance(s, (ast.Break, ast.Continue)):
            if not looped:
                raise Unfit("outside a loop")
        elif isinstance(s, ast.AnnAssign):
            if s.value is None:
                raise Unfit("a name without a value")
            hint(s.annotation)
            plain(s.value)
        elif isinstance(s, ast.Assign):
            names, values = ([x.elts if isinstance(x, ast.Tuple) else [x] for x in xs] for xs in (s.targets, [s.value]))
            if not all(isinstance(x, ast.Name) for xs in names for x in xs) or {len(xs) for xs in names} != {len(values[0])}:
                raise Unfit("names and values differ in number")
            for x in values[0]:
                plain(x)
        elif isinstance(s, ast.AugAssign):
            plain(s.target)
            plain(s.value)
        elif isinstance(s, (ast.Return, ast.Expr)):
            if s.value is not None and not (isinstance(s.value, ast.Constant) and (s.value.value is None or isinstance(s.value.value, str))):
                plain(s.value)
        elif not isinstance(s, ast.Pass):
            raise Unfit(type(s).__name__)
        if isinstance(s, (ast.While, ast.For)) and s.orelse:
            raise Unfit("an else after a loop")


class Machine:
    """Runs a program of section 5.4 over Python's own reading of it. It counts evaluations as it makes them, so at
    the very bounds of a run it and another reader may part; both refuse a program far beyond them."""

    def __init__(self, source, prints):
        lines = lines_of(source)
        for words in lines:
            written_plainly(words)
        if prints and (not lines or lines[-1][0] != "print"):
            raise Unfit("no print at the end")
        try:
            tree = ast.parse(source).body
        except (SyntaxError, ValueError, RecursionError, MemoryError) as why:
            raise Unfit(str(why)) from why
        last = tree.pop() if prints and tree else None
        self.fns, self.steps, self.last = {}, 0, None
        for f in tree:
            a = f.args if isinstance(f, ast.FunctionDef) else None
            if a is None or f.decorator_list or a.vararg or a.kwarg or a.defaults or a.kwonlyargs or a.posonlyargs \
                    or f.name in self.fns or f.name == "print":
                raise Unfit("not a plain function")
            if len({x.arg for x in a.args}) < len(a.args):
                raise Unfit("two parameters of one name")
            for h in [f.returns, *(x.annotation for x in a.args)]:
                hint(h)
            plain_block(f.body, False)
            self.fns[f.name] = f
        if prints:
            call = last.value if isinstance(last, ast.Expr) else None
            if not isinstance(call, ast.Call) or not isinstance(call.func, ast.Name) or call.func.id != "print" \
                    or len(call.args) != 1 or call.keywords:
                raise Unfit("no print at the end")
            self.last = call.args[0]
            plain(self.last)

    def step(self):
        self.steps += 1
        if self.steps > 50000:
            raise Unfit("too many steps")

    def exp(self, n, v):
        self.step()
        if isinstance(n, ast.Constant) and type(n.value) in (int, bool):
            return n.value
        if isinstance(n, ast.Name):
            return v[n.id]
        if isinstance(n, ast.BinOp) and type(n.op) in BINARY:
            return self.sized(BINARY[type(n.op)](self.exp(n.left, v), self.exp(n.right, v)))
        if isinstance(n, ast.UnaryOp):
            return self.sized(UNARY[type(n.op)](self.exp(n.operand, v)))
        if isinstance(n, ast.BoolOp):
            for part in n.values:
                got = self.exp(part, v)
                if bool(got) is isinstance(n.op, ast.Or):
                    break
            return got
        if isinstance(n, ast.IfExp):
            return self.exp(n.body if self.exp(n.test, v) else n.orelse, v)
        if isinstance(n, ast.Compare):
            left = self.exp(n.left, v)
            for op, right in zip(n.ops, n.comparators):
                right = self.exp(right, v)
                if not COMPARE[type(op)](left, right):
                    return False
                left = right
            return True
        if isinstance(n, ast.Call):
            got = self.call(n, v)
            if got is None:
                raise Unfit("no value")
            return got
        raise Unfit(type(n).__name__)

    @staticmethod
    def sized(x):
        return x if abs(x) < 2**256 else big()

    def call(self, n, v):
        if not isinstance(n.func, ast.Name) or n.keywords:
            raise Unfit("not a plain call")
        name = n.func.id
        if name in self.names:
            raise Unfit("no function")
        args = [self.exp(a, v) for a in n.args]
        if name in self.fns:
            return self.run(name, args)
        if name in ("abs", "int") and len(args) == 1:
            return abs(args[0]) if name == "abs" else int(args[0])
        if name in ("min", "max") and len(args) > 1:
            return (min if name == "min" else max)(args)
        raise Unfit(f"no function {name}")

    names = frozenset()

    def run(self, name, args):
        f = self.fns[name]
        params = [a.arg for a in f.args.args]
        if len(params) != len(args):
            raise Unfit("wrong number of arguments")
        stored = {n.id for n in ast.walk(f) if isinstance(n, ast.Name) and isinstance(n.ctx, ast.Store)}
        was, self.names = self.names, frozenset(stored | set(params))
        out = self.block(f.body, dict(zip(params, args)))
        self.names = was
        return out[0] if isinstance(out, tuple) else None

    def block(self, body, v):
        for s in body:
            out = self.statement(s, v)
            if out is not None:
                return out
        return None

    def statement(self, s, v):
        self.step()
        if isinstance(s, ast.Return):
            none = s.value is None or isinstance(s.value, ast.Constant) and s.value.value is None
            return (None if none else self.exp(s.value, v),)
        if isinstance(s, ast.Expr):
            if isinstance(s.value, ast.Call):
                self.call(s.value, v)
            elif not (isinstance(s.value, ast.Constant) and isinstance(s.value.value, str)):
                self.exp(s.value, v)
        elif isinstance(s, ast.Assign):
            got = [self.exp(x, v) for x in s.value.elts] if isinstance(s.value, ast.Tuple) else self.exp(s.value, v)
            for t in s.targets:
                self.store(t, got, v)
        elif isinstance(s, ast.AnnAssign):
            if s.value is not None:
                self.store(s.target, self.exp(s.value, v), v)
        elif isinstance(s, ast.AugAssign):
            old = v[s.target.id]
            v[s.target.id] = self.sized(BINARY[type(s.op)](old, self.exp(s.value, v)))
        elif isinstance(s, ast.If):
            return self.block(s.body if self.exp(s.test, v) else s.orelse, v)
        elif isinstance(s, (ast.While, ast.For)) and not s.orelse:
            return self.loop(s, v)
        elif isinstance(s, (ast.Break, ast.Continue)):
            return s
        elif not isinstance(s, ast.Pass):
            raise Unfit(type(s).__name__)
        return None

    @staticmethod
    def store(t, got, v):
        if isinstance(t, ast.Tuple):
            if not isinstance(got, list) or len(got) != len(t.elts):
                raise Unfit("names and values differ in number")
            for name, x in zip(t.elts, got):
                v[name.id] = x
        elif isinstance(got, list):
            raise Unfit("a tuple in one name")
        else:
            v[t.id] = got

    def loop(self, s, v):
        turns = None
        if isinstance(s, ast.For):
            c = s.iter
            if not isinstance(c, ast.Call) or not isinstance(c.func, ast.Name) or c.func.id != "range" or c.keywords:
                raise Unfit("no range")
            if "range" in self.names or "range" in self.fns:
                raise Unfit("another range")
            turns = iter(range(*[self.exp(a, v) for a in c.args]))
        while True:
            if turns is None:
                if not self.exp(s.test, v):
                    return None
            else:
                got = next(turns, None)
                if got is None:
                    return None
                v[s.target.id] = got
            out = self.block(s.body, v)
            if isinstance(out, ast.Break):
                return None
            if isinstance(out, tuple):
                return out


def gives(c, program=None):
    op, t = c["op"], c["text"]
    if op == "count":
        return halves(t).count(halves(c["needle"]))
    if op == "arith":
        total = 0
        for term in t.split("+"):
            product = 1
            for f in term.split("*"):
                product *= int(f)
            total += product
        if total > SAFE:
            raise Unfit("past 2^53 - 1")
        return total
    try:
        if op == "run":
            m = Machine(t, True)
            got = m.exp(m.last, {})
        else:
            m, call = Machine(program, False), TEST.fullmatch(t)
            if call[1] not in m.fns:
                raise Unfit("no such function")
            got = m.run(call[1], [int(a) for a in call[2].split(",")] if call[2] else [])
    except (Unfit, KeyError, ArithmeticError, ValueError, AttributeError, TypeError, RecursionError) as why:
        raise Unfit(str(why)) from why
    if not whole(got):
        raise Unfit("the result is no safe integer")
    return got


def printed(program):
    try:
        return gives({"op": "run", "text": program})
    except Unfit:
        return None


def taken_from(source, c):
    if c["op"] == "run":
        return program_of(source) == c["text"]
    if c["op"] == "test":
        return any(re.sub(r"^assert ", "", line.strip(SPACE)) == c["text"] for line in source.split("\n"))
    return within(c["text"], source)


SPACE = "\t\n\v\f\r \u00a0\u1680\u2028\u2029\u202f\u205f\u3000\ufeff" + "".join(map(chr, range(0x2000, 0x200b)))
INTEGER = re.compile(r"(?<![0-9A-Za-z_.-])[0-9]+(?![0-9A-Za-z_])(?!\.[0-9])")


def integers(t):
    """The whole integers a text states: not inside a word, a longer number or a decimal, and none after a minus."""
    return [n for n in (int(m[0]) for m in INTEGER.finditer(t)) if n <= SAFE]


def states(t, n):
    return re.search(rf"(?<![0-9A-Za-z_.-]){re.escape(str(n))}(?![0-9A-Za-z_])(?!\.[0-9])", t) is not None


# ---- section 5: admission

def program_code(c, expect, program=None):
    try:
        return None if gives(c, program) == expect else "NOT_REPRODUCED"
    except Unfit:
        return "NOT_REPRODUCED"


def seal_of(b):
    hidden = {k: b[k] for k in ("statement", "claimed", "check", "expect", "salt")}
    return hashlib.sha256(b"myc.fed/0 seal\n" + canonical(hidden).encode()).hexdigest()


def sealed(ask):
    return is_hex(ask["body"].get("sealed"), 64)


def challenge_code(b, answer, prompt):
    c, said, test = b["check"], answer["body"]["text"], b["check"]["op"] == "test"
    if program_of(said) != b["quote"] if test else not within(b["quote"], said):
        return "QUOTE_ABSENT"
    if int(TEST.fullmatch(c["text"])[3]) != b["claimed"] if test else not states(b["quote"], b["claimed"]):
        return "CLAIM_NOT_QUOTED"
    if not taken_from(prompt, c):
        return "CHECK_NOT_IN_ASK"
    return program_code(c, b["expect"], b["quote"]) or ("NO_CONTRADICTION" if b["expect"] == b["claimed"] else None)


def settles_code(kind, b, ask, key):
    if ask is None:
        return "UNKNOWN_REF"
    if ask["type"] != "ask":
        return "NOT_ASK"
    if ask["from"] != key:
        return "NOT_ASKER"
    prompt = ask["body"]["prompt"]
    if kind == "check":
        return program_code(b["check"], b["expect"]) if taken_from(prompt, b["check"]) else "CHECK_NOT_IN_ASK"
    if not sealed(ask):
        return "NOT_SEALED"
    if seal_of(b) != ask["body"]["sealed"]:
        return "SEAL_MISMATCH"
    if not within(b["statement"], prompt):
        return "STATEMENT_NOT_IN_ASK"
    if not states(b["statement"], b["claimed"]):
        return "CLAIM_NOT_QUOTED"
    return program_code(b["check"], b["expect"]) if taken_from(b["statement"], b["check"]) \
        else "CHECK_NOT_IN_STATEMENT"


class Log:
    def __init__(self, roster):
        self.operators = {o["key"] for o in roster["operators"]}
        self.by_id, self.binder, self.revoked = {}, {}, set()

    def judge(self, e):
        """The verdict: ADMITTED (and what it changes is changed), DUPLICATE or the code of the refusal."""
        i, code = envelope(e)
        if code:
            return i, code
        if i in self.by_id:
            return i, "DUPLICATE"
        code = self.rule(e["type"], e["from"], e["body"])
        if code:
            return i, code
        self.by_id[i] = e
        if e["type"] == "card":
            self.binder[e["body"]["member"]] = e["from"]
        if e["type"] == "revoke":
            self.revoked.add(e["body"]["member"])
        return i, "ADMITTED"

    def rule(self, kind, key, b):
        operator, member = key in self.operators, key in self.binder and key not in self.revoked
        if kind == "card":
            m = b["member"]
            return "NOT_OPERATOR" if not operator else "OPERATOR_AS_MEMBER" if m in self.operators else \
                "REBOUND" if self.binder.get(m, key) != key else "REVOKED" if m in self.revoked else None
        if kind == "revoke":
            by = self.binder.get(b["member"])
            return "UNKNOWN_MEMBER" if by is None else "NOT_BINDING_OPERATOR" if by != key else None
        if kind == "answer":
            return "NOT_MEMBER" if not member else None if b["ask"] in self.by_id else "UNKNOWN_REF"
        if kind in ("ask", "stance"):
            if not operator and not member:
                return "NOT_PARTY"
            return None if kind == "ask" or b["target"] in self.by_id else "UNKNOWN_REF"
        if kind == "challenge":
            answer = self.by_id.get(b["target"])
            if answer is None:
                return "UNKNOWN_REF"
            if answer["type"] != "answer":
                return "NOT_ANSWER"
            named = self.by_id[answer["body"]["ask"]]["body"].get("prompt", "")
            return challenge_code(b, answer, named if isinstance(named, str) else canonical(named))
        return settles_code(kind, b, self.by_id.get(b["ask"]), key)


# ---- section 5.2: budgets

def reads(answer, expect, question):
    """True for confirmed, False for refuted, None for silent."""
    given = set(integers(question))
    said = next((n for n in integers(answer) if n not in given), None)
    return None if said is None else said == expect


def calls(answer, right):
    """True when the answer calls the sealed statement what it is, False when it does not, None when it does neither."""
    letters = "".join(c if unicodedata.category(c)[0] == "L" else " " for c in answer).split(" ")
    word = next(filter(None, letters), "").lower()
    return None if word not in ("right", "wrong") else (word == "right") is right


def budgets(admitted, as_of=None):
    """The members' budgets on the day `as_of`, or on the day the log ends."""
    money, name, won, caught = {}, {}, {}, {}
    asks, first, order, waiting, refuted = {}, {}, {}, {}, set()
    today = None
    stop = datetime.date.fromisoformat(as_of) if as_of else None

    def until(day):
        nonlocal today
        while today is not None and today < day:
            for k in money:
                money[k] -= (money[k] + 9) // 10
            today += datetime.timedelta(1)
        today = day if today is None else today

    def pay(target, key, was_member):
        if target not in refuted:
            refuted.add(target)
            if was_member and key in money:
                money[key] += 10
                caught[key] += 1

    for i, e in admitted:
        kind, key, b = e["type"], e["from"], e["body"]
        member = key in money
        if kind != "challenge" or member:
            day = moment(e["at"]).date()
            if stop and day > stop:
                break
            until(day)
        if kind == "card" and b["member"] not in name:
            k = b["member"]
            name[k], money[k], won[k], caught[k] = b["name"], 100, 0, 0
        elif kind == "revoke":
            money.pop(b["member"], None)
        elif kind == "ask":
            asks[i] = {"by": key, "text": b["prompt"], "sealed": sealed(e), "open": True}
        elif kind == "answer" and b["ask"] in asks and (b["ask"], key) not in first:
            a = asks[b["ask"]]
            first[b["ask"], key] = i
            if a["open"] and a["by"] != key:
                order.setdefault(b["ask"], []).append((i, key, b["text"]))
        elif kind == "challenge":
            hit = next(((q, x) for q, given in order.items() for x in given if x[0] == b["target"]), None)
            if hit and asks[hit[0]]["open"] and key not in (asks[hit[0]]["by"], hit[1][1]):
                if b["check"]["op"] == "test" and not asks[hit[0]]["sealed"]:
                    pay(b["target"], key, member)
                else:
                    waiting.setdefault(hit[0], []).append((b["target"], key, member, b["expect"]))
        elif kind in ("check", "reveal") and asks[b["ask"]]["open"] and asks[b["ask"]]["sealed"] == (kind == "reveal"):
            q = asks[b["ask"]]
            q["open"], wrong = False, set()
            for ident, who, said in order.get(b["ask"], []):
                good = reads(said, b["expect"], q["text"]) if kind == "check" else \
                    calls(said, b["claimed"] == b["expect"])
                if good is False:
                    wrong.add(ident)
                if who in money and good is not None and (good or kind == "reveal"):
                    money[who] = max(0, money[who] + (10 if good else -10))
                    won[who] += kind == "check"
            for target, who, was_member, expect in waiting.get(b["ask"], []):
                if expect == b["expect"] and target in wrong:
                    pay(target, who, was_member)
    if stop or today:
        until(stop or today)
    end = stop or today
    return {"as_of": end.isoformat() if end else "",
            "members": {k: {"name": name[k], "budget": money[k], "dormant": money[k] <= 0, "confirmed": won[k],
                            "challenges": caught[k]} for k in sorted(money)}}


def read(roster, log, as_of=None):
    reader = Log(roster)
    judged = [reader.judge(e) for e in log]
    admitted = [(i, e) for (i, code), e in zip(judged, log) if code == "ADMITTED"]
    return [code for _, code in judged], budgets(admitted, as_of)


# ---- a hub, a file, or many worlds

def parsed(raw):
    """The JSON of `raw`. Where Python's own reader stops at a depth of its choosing, the slower one goes on."""
    try:
        return json.loads(raw)
    except RecursionError:
        slow = json.JSONDecoder()
        slow.parse_object, slow.parse_array = json.decoder.JSONObject, json.decoder.JSONArray
        slow.scan_once = json.scanner.py_make_scanner(slow)
        return slow.decode(raw if isinstance(raw, str) else raw.decode("utf-8"))


def fetch(url):
    with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "myc-fed-reader"}), timeout=60) as r:
        return parsed(r.read())


def from_hub(base):
    base, log, cursor = base.rstrip("/") + "/fed/v0", [], ""
    while True:
        page = fetch(f"{base}/log?limit=500" + (f"&cursor={cursor}" if cursor else ""))
        log += page["envelopes"]
        if page["complete"]:
            return fetch(f"{base}/roster"), log
        cursor = urllib.request.quote(page["cursor"])


def main():
    a = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    a.add_argument("log", nargs="?")
    a.add_argument("--roster")
    a.add_argument("--as-of")
    a.add_argument("--worlds", action="store_true")
    a.add_argument("--programs", action="store_true")
    o = a.parse_args()
    if o.worlds:
        out = [read(w["roster"], w["log"], w.get("as_of")) for w in parsed(sys.stdin.read())]
        json.dump([{"verdicts": v, "budgets": b} for v, b in out], sys.stdout)
        return 0
    if o.programs:
        json.dump([printed(p) for p in parsed(sys.stdin.read())], sys.stdout)
        return 0
    if not o.log:
        a.error("a hub or a file is needed")
    hub = re.match(r"https?://", o.log)
    if hub:
        roster, log = from_hub(o.log)
    else:
        with open(o.log, encoding="utf-8") as f:
            log, roster = parsed(f.read()), None
    if o.roster:
        with open(o.roster, encoding="utf-8") as f:
            roster = json.load(f)
    if roster is None:
        a.error("a file needs --roster")
    verdicts, now = read(roster, log, o.as_of)
    bad = [{"place": n, "code": v} for n, v in enumerate(verdicts) if v not in ("ADMITTED", "DUPLICATE")]
    print(json.dumps({"envelopes": len(log), "admitted": verdicts.count("ADMITTED"),
                      "duplicates": verdicts.count("DUPLICATE"), "refused": bad, "budgets": now}, indent=1,
                     ensure_ascii=False))
    return 1 if bad else 0


def deep(run):
    """What `run` returns, on a stack that holds the nesting an envelope's 65536 bytes can: Python's own JSON recurses."""
    said = [1]

    def held():
        try:
            said[0] = run()
        except SystemExit as e:                  # argparse ends --help and a wrong call this way, and a thread keeps it
            said[0] = e.code
    sys.setrecursionlimit(200000)
    threading.stack_size(1 << 29)
    t = threading.Thread(target=held)
    t.start()
    t.join()
    return said[0]


if __name__ == "__main__":
    sys.exit(deep(main))
