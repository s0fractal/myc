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
import argparse
import datetime
import hashlib
import json
import re
import sys
import threading
import urllib.request
from pathlib import Path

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


def big():
    raise Unfit("no number of the language")


BINARY = {"+": lambda a, b: a + b, "-": lambda a, b: a - b, "*": lambda a, b: a * b, "//": lambda a, b: a // b,
          "%": lambda a, b: a % b, "&": lambda a, b: a & b, "|": lambda a, b: a | b, "^": lambda a, b: a ^ b,
          ">>": lambda a, b: a >> b, "<<": lambda a, b: a << b if not a or b <= 256 else big(),
          "**": lambda a, b: a**b if b >= 0 and (b <= 256 or a in (-1, 0, 1)) else big()}
COMPARE = {"==": lambda a, b: a == b, "!=": lambda a, b: a != b, "<": lambda a, b: a < b,
           "<=": lambda a, b: a <= b, ">": lambda a, b: a > b, ">=": lambda a, b: a >= b}
SIGN = {"-": lambda a: -a, "+": lambda a: +a, "~": lambda a: ~int(a)}
BINDS = (("|",), ("^",), ("&",), ("<<", ">>"), ("+", "-"), ("*", "//", "%"))       # those that bind least first
MOST_NESTED = 20
KEYWORDS = frozenset("""False None True and as assert async await break class continue def del elif else except finally for from global if
    import in is lambda nonlocal not or pass raise return try while with yield""".split())
WORD = re.compile(r"""(?P<space>\ +)|(?P<line>\n)|(?P<note>\#[^\n]*)|(?P<name>(?!__)[A-Za-z_][A-Za-z0-9_]*)
    |(?P<int>(?:0|[1-9][0-9]{0,17})(?![A-Za-z0-9_.]))
    |(?P<text>\"{3}[^\\]*?\"{3}|'{3}[^\\]*?'{3}|"(?!"")[^"\\\n]*"|'(?!'')[^'\\\n]*')
    |(?P<op>(?:\*\*|//|<<|>>|[-+*%&|^])=|\*\*|//|<<|>>|==|!=|<=|>=|->|[-+*%&|^~<>()=:,])""", re.X)
MARGIN = re.compile(r"( *)((?:\#[^\n]*)?(?:\n|\Z))?")


def words_of(source):
    """The words of a program as section 5.4 writes them, [(kind, word)]: a line ends with `line`, unless parentheses are
    open, and a block stands between `in` and `out`."""
    if re.search(r"[\x00-\x09\x0b-\x1f\x7f]", source):
        raise Unfit("a control character")
    out, margins, depth, at, fresh = [], [0], 0, 0, True
    while at < len(source):
        if fresh:
            m = MARGIN.match(source, at)
            at = m.end()
            if m[2] is not None:                                # nothing on the line but a comment
                continue
            if len(m[1]) > margins[-1]:
                margins.append(len(m[1]))
                out.append(("in", ""))
            while len(m[1]) < margins[-1]:
                margins.pop()
                out.append(("out", ""))
            if len(m[1]) != margins[-1]:
                raise Unfit("a margin of no block")
            fresh = False
        m = WORD.match(source, at)
        if m is None:
            raise Unfit(f"{source[at]!r} is not in the language")
        at, kind = m.end(), m.lastgroup
        if kind == "line":
            fresh = depth == 0
            if fresh:
                out.append(("line", ""))
        elif kind not in ("space", "note"):
            out.append(("word" if m[0] in KEYWORDS else kind, m[0]))
            depth += {"(": 1, ")": -1}.get(m[0], 0) if kind == "op" else 0
            if depth < 0:
                raise Unfit("a ) too many")
    if depth:
        raise Unfit("a ( that is not closed")
    return out + ([] if fresh else [("line", "")]) + [("out", "")] * (len(margins) - 1) + [("end", "")]


class Reading:
    """A program's own grammar, section 5.4 rule by rule. Python's parser is not asked: it reads more than the language
    has, and its tree no longer tells how a thing was written or how deep it stood."""

    def __init__(self, source, prints):
        self.words, self.at, self.nested, self.looped, self.stored = words_of(source), 0, 0, False, set()
        self.fns, self.last = {}, None                          # name: (parameters, names that are its own, statements)
        while self.took("def"):
            name = self.name()
            if name in self.fns or name == "print":
                raise Unfit(f"a second {name}")
            self.fns[name] = self.function()
        if prints:
            self.need("print")
            self.need("(")
            self.last = self.value()
            self.need(")")
            self.ends("line")
        self.ends("end")

    def sees(self, *these):
        kind, word = self.words[self.at]
        return kind in ("name", "word", "op") and word in these

    def took(self, *these):
        if not self.sees(*these):
            return None
        self.at += 1
        return self.words[self.at - 1][1]

    def need(self, word):
        if not self.took(word):
            raise Unfit(f"{word} is wanted, not {self.words[self.at]}")

    def ends(self, kind):
        if self.words[self.at][0] != kind:
            raise Unfit(f"{kind} is wanted, not {self.words[self.at]}")
        self.at += 1

    def name(self):
        self.ends("name")
        return self.words[self.at - 1][1]

    def inside(self, part):
        self.nested += 1
        if self.nested > MOST_NESTED:
            raise Unfit("nested too deep")
        got = part()
        self.nested -= 1
        return got

    def listed(self, part):
        """`(`, parts with commas between them and perhaps one after the last, `)`."""
        self.need("(")
        out = []
        while not self.sees(")"):
            out.append(part())
            if not self.took(","):
                break
        self.need(")")
        return out

    # ---- statements

    def hint(self):
        if self.name() not in ("int", "bool"):
            raise Unfit("a type that is neither int nor bool")

    def parameter(self):
        name = self.name()
        if self.took(":"):
            self.hint()
        return name

    def function(self):
        params = self.listed(self.parameter)
        if len(set(params)) < len(params):
            raise Unfit("two parameters of one name")
        self.stored = set(params)
        if self.took("->"):
            self.hint()
        return params, self.stored, self.body()

    def body(self, looped=None):
        """What stands after a `:`, one simple statement on the line or a block. `looped`: it is a loop's."""
        was, self.looped = self.looped, self.looped or bool(looped)
        self.need(":")
        if self.words[self.at][0] == "line":
            self.at += 1
            self.ends("in")
            out = self.inside(self.block)
        else:
            out = [self.simple()]
        self.looped = was
        return out

    def block(self):
        out = []
        while self.words[self.at][0] != "out":
            out.append(self.statement())
        self.at += 1
        return out

    def statement(self):
        if self.took("if"):
            arms = [(self.value(), self.body())]
            while self.took("elif"):
                arms.append((self.value(), self.body()))
            return "if", arms, self.body() if self.took("else") else []
        if self.took("while"):
            return "while", self.value(), self.body(True)
        if self.took("for"):
            name = self.name()
            self.stored.add(name)
            self.need("in")
            self.need("range")
            return "for", name, self.listed(self.value), self.body(True)
        return self.simple()

    def simple(self):
        if self.words[self.at][0] == "text":                    # a docstring
            self.at += 1
            out = ("pass",)
        elif self.took("pass"):
            out = ("pass",)
        elif self.sees("break", "continue"):
            if not self.looped:
                raise Unfit("outside a loop")
            out = (self.took("break", "continue"),)
        elif self.took("return"):
            out = "return", None if self.took("None") or self.words[self.at][0] == "line" else self.value()
        else:
            out = self.assigned() if self.words[self.at][0] == "name" else None
            out = out or ("do", self.value())
        self.ends("line")
        return out

    def assigned(self):
        """`x = v`, `x = y = v`, `x, y = v, w`, `x: int = v` or `x += v`; None when the line is none of them."""
        op = self.words[self.at + 1][1]
        changes = op.endswith("=") and op[:-1] in BINARY
        if not changes and op not in ("=", ",", ":"):
            return None
        names = [self.name()]
        self.stored.add(names[0])
        if changes:
            self.at += 1
            return "change", names[0], op[:-1], self.value()
        if self.took(":"):
            self.hint()
            self.need("=")
            return "set", names, [self.value()]
        while self.took(","):
            names.append(self.name())
        self.need("=")
        many = len(names)
        while many == 1 and self.words[self.at + 1] == ("op", "="):
            names.append(self.name())
            self.at += 1
        values = [self.value()]
        while self.took(","):
            values.append(self.value())
        if len(values) != many:
            raise Unfit("names and values differ in number")
        self.stored.update(names)
        return "set", names, values

    # ---- values

    def value(self):
        return self.inside(self.choice)

    def choice(self):
        yes = self.either()
        if not self.took("if"):
            return yes
        test = self.either()
        self.need("else")
        return "choice", test, yes, self.value()

    def joined(self, tag, ops, part):
        """`part`, or (tag, first, [(operator, part)…]) of parts with one of `ops` between them."""
        first, rest = part(), []
        while op := self.took(*ops):
            rest.append((op, part()))
        return (tag, first, rest) if rest else first

    def either(self):
        return self.joined("logic", ("or",), lambda: self.joined("logic", ("and",), self.negated))

    def negated(self):
        if self.took("not"):
            return "not", self.inside(self.negated)
        return self.joined("compare", COMPARE, self.binary)

    def binary(self, level=0):
        if level == len(BINDS):
            return self.signed()
        return self.joined("binary", BINDS[level], lambda: self.binary(level + 1))

    def signed(self):
        if op := self.took(*SIGN):
            return "sign", op, self.inside(self.signed)
        base = self.single()
        return ("binary", base, [("**", self.inside(self.signed))]) if self.took("**") else base

    def single(self):
        if self.took("("):
            out = self.value()
            self.need(")")
            return out
        if self.sees("True", "False"):
            return "number", self.took("True", "False") == "True"
        if self.words[self.at][0] == "int":
            self.at += 1
            return "number", int(self.words[self.at - 1][1])
        name = self.name()
        return ("call", name, self.listed(self.value)) if self.sees("(") else ("name", name)


class Machine(Reading):
    """Runs a program of section 5.4."""

    def __init__(self, source, prints):
        super().__init__(source, prints)
        self.steps, self.deep, self.names = 0, 0, frozenset()   # names: those of the function that runs now

    def evaluation(self, of, n, v):
        self.steps += 1
        self.deep += 1
        if self.steps > 50000 or self.deep > 1500:
            raise Unfit("too many evaluations")
        got = of(n, v)
        self.deep -= 1
        return got

    def exp(self, n, v):
        got = self.evaluation(self.maybe, n, v)
        if got is None:
            raise Unfit("no value")
        return got

    def maybe(self, n, v):
        """The value of `n` under the names `v`; None of a call that returns none."""
        tag = n[0]
        if tag == "number":
            return n[1]
        if tag == "name":
            return v[n[1]]
        if tag == "call":
            return self.call(n[1], n[2], v)
        if tag == "sign":
            return self.sized(SIGN[n[1]](self.exp(n[2], v)))
        if tag == "not":
            return not self.exp(n[1], v)
        if tag == "choice":
            return self.exp(n[2] if self.exp(n[1], v) else n[3], v)
        got = self.exp(n[1], v)
        for op, part in n[2]:
            if tag == "logic":
                if bool(got) is (op == "or"):
                    break
                got = self.exp(part, v)
                continue
            right = self.exp(part, v)
            if tag == "binary":
                got = self.sized(BINARY[op](got, right))
            elif COMPARE[op](got, right):
                got = right
            else:
                return False
        return True if tag == "compare" else got

    @staticmethod
    def sized(x):
        return x if abs(x) < 2**256 else big()

    def call(self, name, given, v):
        if name in self.names:
            raise Unfit("no function")
        args = [self.exp(a, v) for a in given]
        if name in self.fns:
            return self.run(name, args)
        if name in ("abs", "int") and len(args) == 1:
            return abs(args[0]) if name == "abs" else int(args[0])
        if name in ("min", "max") and len(args) > 1:
            return (min if name == "min" else max)(args)
        raise Unfit(f"no function {name}")

    def run(self, name, args):
        params, own, body = self.fns[name]
        if len(params) != len(args):
            raise Unfit("wrong number of arguments")
        was, self.names = self.names, own
        out = self.through(body, dict(zip(params, args)))
        self.names = was
        return out[1] if out and out[0] == "return" else None

    def through(self, body, v):
        """Runs the statements in order: None at their end, or what left them, ("break",), ("continue",) or ("return", value)."""
        for s in body:
            out = self.evaluation(self.does, s, v)
            if out is not None:
                return out
        return None

    def does(self, s, v):
        tag = s[0]
        if tag in ("break", "continue"):
            return s
        if tag == "return":
            return "return", None if s[1] is None else self.exp(s[1], v)
        if tag == "do":
            self.evaluation(self.maybe, s[1], v)
        elif tag == "set":
            got = [self.exp(x, v) for x in s[2]]
            v.update(zip(s[1], got if len(got) > 1 else got * len(s[1])))
        elif tag == "change":
            old = v[s[1]]
            v[s[1]] = self.sized(BINARY[s[2]](old, self.exp(s[3], v)))
        elif tag == "if":
            return self.through(next((body for test, body in s[1] if self.exp(test, v)), s[2]), v)
        elif tag == "while":
            return self.loop(iter(lambda: bool(self.exp(s[1], v)), False), None, s[2], v)
        elif tag == "for":
            if "range" in self.names or "range" in self.fns:
                raise Unfit("another range")
            return self.loop(iter(range(*[self.exp(a, v) for a in s[2]])), s[1], s[3], v)
        return None

    def loop(self, turns, name, body, v):
        for turn in turns:
            if name is not None:
                v[name] = turn
            out = self.through(body, v)
            if out == ("break",):
                return None
            if out and out[0] == "return":
                return out
        return None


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
    digits = (m[0].lstrip("0") or "0" for m in INTEGER.finditer(t))
    return [int(d) for d in digits if len(d) <= 16 and int(d) <= SAFE]       # Python reads no number of over 4300 digits (Codex on 5a112131f930)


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
            return "NOT_MEMBER" if not member else None if self.by_id.get(b["ask"], {}).get("type") == "ask" else "UNKNOWN_REF"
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


def listed_letters():
    """The letters of section 5.3, which a Python's own Unicode may have more or fewer of."""
    out = set()
    for row in json.loads((Path(__file__).parent.parent / "protocols/fed/letters.json").read_text())["letters"]:
        for part in row.split():
            first, _, last = part.partition("-")
            out.update(range(int(first, 16), int(last or first, 16) + 1))
    return out


LISTED = listed_letters()


def calls(answer, right):
    """True when the answer calls the sealed statement what it is, False when it does not, None when it does neither."""
    letters = "".join(c if ord(c) in LISTED else " " for c in answer).split(" ")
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

def number(written):
    """The double nearest to what is written (section 3), as an int when it is a whole one that is safe: `3.0` is 3."""
    v = float(written)
    return int(v) if -SAFE <= v <= SAFE and v == int(v) else v


def none_such(word):
    raise ValueError(f"{word} is no JSON")


AS_READ = {"parse_float": number, "parse_int": number, "parse_constant": none_such}


def parsed(raw):
    """The JSON of `raw`. Where Python's own reader stops at a depth of its choosing, the slower one goes on."""
    try:
        return json.loads(raw, **AS_READ)
    except RecursionError:
        slow = json.JSONDecoder(**AS_READ)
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
