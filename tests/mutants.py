#!/usr/bin/env python3
"""Mutants of myc.fed/0, in the form of s0fractal/warrant's tests/mutants.py: each is one exact find/replace in one
file and the cases it must fail. A mutant is KILLED only when its run prints `FAIL <case>` for one of those cases: a
type error, a crash before the case, or a FAIL of another case proves nothing. Each runs in a fresh copy of the tracked
tree under build/mutants/, never in the working tree.

    python3 tests/mutants.py [IDS ...] [--matrix OUT.json]
    python3 tests/mutants.py --list            # {id: [file, test, cases]} as JSON (warrant claims reads this)

The claims in .warrant/records.jsonl (claim@1) cite these ids; `warrant claims check` refuses a claim citing an id
that is not here, or one whose cases are not among the claim's witnesses."""
import hashlib
import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
COPY = ROOT / "build" / "mutants"
T = "tests/fed0_test.ts"
ENV, HUB, WAR = "src/x7000_fed_envelope.ts", "src/x7010_fed_hub.ts", "src/x7040_fed_warrant.ts"
RP = "src/x7040_fed_replayer.ts"
CK, BG = "src/x7050_fed_check.ts", "src/x7060_fed_budget.ts"
CR = "src/x7065_fed_credit.ts"
SL = "src/x7055_fed_seal.ts"
NODE = "src/x7020_fed_node.ts"
WEB = "sites/myc.md/worker.ts"

# (id, file, find, replace, test, cases)
NEED = "src/x7090_fed_need.ts"
CLI = "src/x7030_fed_cli.ts"
NEED_T = "tests/fed_need_test.ts"
FILE_T = "tests/fed_file_hub_test.ts"
MUTANTS = [
    # traces (deno task trace)
    ("TM01", 'src/x7080_fed_trace.ts', 'return a.startsWith(b) || b.startsWith(a);', 'return a.startsWith(b);',
     'tests/fed_trace_test.ts', ['TRACE-MEETS']),
    ("TM02", 'src/x7080_fed_trace.ts', 'return y.startsWith(x + "/");', 'return y.startsWith(x);',
     'tests/fed_trace_test.ts', ['TRACE-MEETS']),
    ("TM03", 'src/x7080_fed_trace.ts', 'y.startsWith(m[1] + "#")', 'false',
     'tests/fed_trace_test.ts', ['TRACE-MEETS']),
    ("TM04", 'src/x7080_fed_trace.ts', '.every((p) => !["", ".", ".."].includes(p))', '.length > 0',
     'tests/fed_trace_test.ts', ['TRACE-ABOUT']),
    ("TM05", 'src/x7080_fed_trace.ts', 'b.about.length > MAX_ABOUT ||', '',
     'tests/fed_trace_test.ts', ['TRACE-ABOUT']),
    ("TM06", 'src/x7080_fed_trace.ts', 'b.text.length > MAX_TEXT || UNSEEN.test(b.text)', 'b.text.length > MAX_TEXT',
     'tests/fed_trace_test.ts', ['TRACE-TEXT']),
    ("TM07", 'src/x7080_fed_trace.ts', '\\p{Cc}\\p{Cf}\\p{Cs}\\p{Zl}\\p{Zp}', '\\p{Cc}\\p{Cs}\\p{Zl}\\p{Zp}',
     'tests/fed_trace_test.ts', ['TRACE-TEXT']),
    ("TM08", 'src/x7080_fed_trace.ts', 'if (span <= 0 || span > MAX_HOURS * 3_600_000) {', 'if (span <= 0) {',
     'tests/fed_trace_test.ts', ['TRACE-DAY']),
    ("TM09", 'src/x7080_fed_trace.ts', 'if (span <= 0 || span', 'if (span < 0 || span',
     'tests/fed_trace_test.ts', ['TRACE-DAY']),
    ("TM10", 'src/x7080_fed_trace.ts', 'if (Date.parse(at) > now + AHEAD)', 'if (false)',
     'tests/fed_trace_test.ts', ['TRACE-AHEAD']),
    ("TM11", 'src/x7080_fed_trace.ts', 'if (pub(body.who) !== from)', 'if (pub(body.who) === null)',
     'tests/fed_trace_test.ts', ['TRACE-KEY']),
    ("TM12", 'src/x7080_fed_trace.ts', 'return good ? null :', 'return true ? null :',
     'tests/fed_trace_test.ts', ['TRACE-SIGNED']),
    ("TM13", 'src/x7080_fed_trace.ts', '(t as Trace).body.until) <= now', '(t as Trace).body.until) < now',
     'tests/fed_trace_test.ts', ['TRACE-EXPIRES']),
    ("TM14", 'src/x7080_fed_trace.ts', '      p.remove(file);\n', '',
     'tests/fed_trace_test.ts', ['TRACE-EXPIRES']),
    ("TM15", 'src/x7080_fed_trace.ts', 'file !== `${id}.json`', 'false',
     'tests/fed_trace_test.ts', ['TRACE-NAME']),
    ("TM17", 'src/x7080_fed_trace.ts', 'trace.body.who === who && (!about.length', '(!about.length',
     'tests/fed_trace_test.ts', ['TRACE-DONE']),
    ("TM18", 'src/x7080_fed_trace.ts', '(!about.length || touching(trace, about))', 'true',
     'tests/fed_trace_test.ts', ['TRACE-DONE']),
    ("TM19", 'src/x7080_fed_trace.ts', 'if (unknown.length) throw', 'if (false) throw',
     'tests/fed_trace_test.ts', ['TRACE-USAGE']),
    ("TM20", 'src/x7080_fed_trace.ts', '    for (const x of others) say(line(x));\n', '',
     'tests/fed_trace_test.ts', ['TRACE-LOOK']),
    ("TM21", 'src/x7080_fed_trace.ts', 'trace.body.who !== who && (!on.length', '(!on.length',
     'tests/fed_trace_test.ts', ['TRACE-OTHERS']),
    ("FM01", ENV, "const keys = Object.keys(value as object).sort();", "const keys = Object.keys(value as object);",
     T, ["CANON-ORDER", "VEC-BYTES"]),
    ("FM02", ENV, "if (!Number.isSafeInteger(value)) {", "if (!Number.isFinite(value)) {", T, ["CANON-FLOAT"]),
    ("FM03", ENV, 'return Object.is(value, -0) ? "0" : String(value);', 'return Object.is(value, -0) ? "-0" : String(value);',
     T, ["CANON-NEGZERO"]),
    ("FM04", ENV, "return DOMAIN + canonical({", "return canonical({", T, ["SIG-DOMAIN", "VEC-BYTES"]),
    ("FM05", ENV, "if (!good) {", "if (false) {", T, ["SIG-TAMPER", "SIG-DOMAIN"]),
    ("FM06", ENV, "return await sha256Hex(canonical(env));", 'return await sha256Hex(canonical({ ...env, sig: "" }));',
     T, ["ID-HASH"]),
    ("FM07", ENV, 'if (keys !== "at,body,from,sig,type,v") {', "if (false) {", T, ["SHAPE-KEYS"]),
    ("FM08", ENV, "if (canonical(env).length > MAX_ENVELOPE_BYTES) {", "if (false) {", T, ["SIZE-LIMIT"]),
    ("FM09", ENV, r"\d{2}:\d{2}Z$/;", r"\d{2}:\d{2}Z/;", T, ["AT-FORMAT"]),
    ("FM10", ENV, 'export const DOMAIN = "myc.fed/0\\n";', 'export const DOMAIN = "myc.fed/0\\r\\n";', T, ["VEC-BYTES"]),
    ("FM11", HUB, "      if (!isOperator) {", "      if (false) {", T, ["CARD-OPERATOR", "VEC-JUDGE"]),
    ("FM12", HUB, "if (roster.operators.some((o) => o.key === b.member)) {", "if (false) {", T,
     ["CARD-OPERATOR-MEMBER", "VEC-JUDGE"]),
    ("FM13", HUB, "if (prior && prior.operator !== env.from) {", "if (false) {", T, ["CARD-REBIND"]),
    ("FM14", HUB, "      if (prior.operator !== env.from) {", "      if (false) {", T, ["REVOKE-OPERATOR"]),
    ("FM15", HUB, "      if (prior?.revoked) {", "      if (false) {", T, ["REVOKED-STAYS", "VEC-JUDGE"]),
    ("FM16", HUB, "const activeMember = self !== null && !self.revoked;", "const activeMember = self !== null;", T,
     ["REVOKED-SILENT", "VEC-JUDGE"]),
    ("FM17", HUB, '    case "ask":\n      if (!isOperator && !activeMember) {', '    case "ask":\n      if (false) {', T,
     ["ASK-ROLE", "VEC-JUDGE"]),
    ("FM18", HUB, '    case "answer":\n      if (!activeMember) {', '    case "answer":\n      if (false) {', T,
     ["ANSWER-ROLE", "REPLAY-ORDER", "VEC-JUDGE"]),
    ("FM19", HUB, "if (!(await look.has(b.ask))) {", "if (false) {", T, ["ANSWER-REF", "VEC-JUDGE"]),
    ("FM20", HUB, "if (!(await look.has(b.target))) {", "if (false) {", T, ["STANCE-REF"]),
    ("FM21", HUB, '    case "stance":\n      if (!isOperator && !activeMember) {', '    case "stance":\n      if (false) {',
     T, ["STANCE-ROLE"]),
    ("FM22", HUB, "      duplicates++;\n      continue;", "      continue;", T, ["REPLAY-DUP"]),
    ("FM23", HUB, "      ? 409\n", "      ? 403\n", T, ["HTTP-CODES"]),
    ("FM24", HUB, "if (r.problem) {", "if (r.problem && r.problem.startsWith(\"NEVER\")) {", T, ["CHAL-REPRO"]),
    ("FM25", RP, ": !answerText.includes(body.quote)", ": false", T, ["CHAL-QUOTE"]),
    ("FM26", RP, "if (!test && !quotesInteger(body.quote, body.claimed)) {", "if (false) {", T, ["CHAL-CLAIM"]),
    ("FM27", RP, "if (!takenFrom(askPrompt, body.check)) {", "if (false) {", T, ["CHAL-ASK"]),
    ("FM28", RP, "if (got !== body.expect) {", "if (false) {", T, ["CHAL-REPRO"]),
    ("FM29", RP, "if (got === body.claimed) {", "if (false) {", T, ["CHAL-CONTRA"]),
    ("FM30", HUB, 'if (target.type !== "answer") {', "if (false) {", T, ["CHAL-TARGET"]),
    ("FM31", HUB, 'if (!target) return fail("UNKNOWN_REF", "the target is not admitted");',
     "if (!target) return { ok: true, id, problems: [] };", T, ["CHAL-REF"]),
    ("FM32", RP, "i = c.text.indexOf(needle, i + needle.length);", "i = c.text.indexOf(needle, i + 1);",
     T, ["CHAL-COUNT"]),
    ("FM33", RP, "const glued = /[0-9A-Za-z_.-]/.test(before) ||", "const glued = /[0-9A-Za-z_]/.test(before) ||",
     T, ["CHAL-TOKEN"]),
    ("FM34", RP, "if (!CHECK_OPS.includes(o.op as CheckOp)) {", "if (false) {", T, ["CHAL-OPS"]),
    ("FM35", HUB, "if (mine >= CHALLENGE_QUOTA.perKeyPerDay) {", "if (false) {", T, ["HTTP-QUOTA"]),
    ("FM36", HUB, "const refused = await last();", "const refused = null;", T, ["HTTP-QUOTA"]),
    ("FM37", HUB, "// No admission: any key may challenge. What counts is reproduction.",
     'if (!isOperator && !activeMember) return fail("NOT_PARTY", "members only");', T, ["CHAL-OPEN"]),
    ("FM38", HUB, "if (ask.from !== env.from) {", "if (false) {", T, ["CHECK-ASKER"]),
    ("FM39", HUB, 'if (ask.type !== "ask") return fail("NOT_ASK", "a check targets an ask");', "", T, ["CHECK-TARGET"]),
    ("FM40", HUB, "if (rc.problem) {", 'if (rc.problem && rc.problem.startsWith("NEVER")) {', T, ["CHECK-REPRO"]),
    ("FM41", CK, "if (!takenFrom(askPrompt, body.check)) {", "if (false) {", T, ["CHECK-ASK"]),
    ("FM42", CK, "if (got !== body.expect) {", "if (false) {", T, ["CHECK-REPRO"]),
    ("FM43", CK, "const glued = /[A-Za-z_.-]/.test(before)", "const glued = /[A-Za-z_]/.test(before)", T, ["CHECK-TOKEN"]),
    ("FM44", CK, 'return n === expect ? "confirmed" : "refuted";', 'return "confirmed";', T, ["CHECK-VERDICT"]),
    ("FM45", CK, 'if (verdict === "silent" || stance === "unsure") return "unscored";', "", T, ["CHECK-STANCE"]),
    ("FM46", BG, "for (const m of state.values()) m.budget = decay(m.budget);", "", T, ["BUDGET-DECAY", "BUDGET-VEC"]),
    ("FM47", BG, "m.budget += BUDGET.ANSWER;", "", T, ["BUDGET-GROW", "BUDGET-VEC"]),
    ("FM48", BG, "open.delete(String(b.ask));", "", T, ["BUDGET-FIRST-CHECK"]),
    ("FM49", BG, "dormant: m.budget <= 0 };", "dormant: false };", T, ["BUDGET-DORMANT"]),
    ("FM50", BG, "state.delete(String(b.member));", "", T, ["BUDGET-REVOKED"]),
    ("FM51", BG, "m.budget += BUDGET.CHALLENGE;", "", T, ["BUDGET-CHALLENGE"]),
    ("FM52", NODE, "if (dormant(kp.pub)) {", 'if (dormant(kp.pub) && modelName === "") {', T, ["BUDGET-NODE"]),
    ("FM62", NODE, "    limit = THINKING_PREDICT;\n", "", T, ["CHAT-THINKING"]),
    ("FM63", NODE, 'got.text === "" && got.done_reason === "length" && limit < THINKING_PREDICT', "limit < THINKING_PREDICT",
     T, ["CHAT-ONCE"]),
    ("FM53", BG, "Math.ceil((b * BUDGET.DECAY_NUM)", "Math.floor((b * BUDGET.DECAY_NUM)", T, ["BUDGET-DORMANT"]),
    ("FM55", CK, "const needle = letters[h[2] % letters.length];", 'const needle = "z";', T, ["ROUND-DAY"]),
    ("FM56", RP, "for (const f of term.split(\"*\")) prod *= Number(f.trim());",
     "for (const f of term.split(\"*\")) prod += Number(f.trim());", T, ["ARITH-RUN"]),
    ("FM57", RP, "if (!Number.isSafeInteger(prod) || !Number.isSafeInteger(sum)) {", "if (false) {", T, ["ARITH-RUN"]),
    ("FM58", RP, "if (keys !== want) {", "if (false) {", T, ["ARITH-SHAPE"]),
    ("FM59", RP, "export const ARITH = /^ *[0-9]{1,9}( *[+*] *[0-9]{1,9})* *$/;",
     "export const ARITH = /^[0-9 +*()-]+$/;", T, ["ARITH-SHAPE"]),
    ("FM60", CK, "if (day >= ROUND_MIX_FROM && h[5] % 2 === 0) {", "if (h[5] % 2 === 0) {", T, ["ROUND-MIX"]),
    ("FM61", CK, "return integerTokens(text).find((n) => !given.has(n)) ?? null;", "return integerTokens(text).at(-1) ?? null;", T, ["CHECK-TOKEN"]),
    ("FM64", SL, "if (await sealOf(body) !== ask.sealed) {", "if (false) {", T, ["SEAL-MATCH", "VEC-JUDGE"]),
    ("FM65", SL, 'if (!isSeal(ask.sealed)) return "NOT_SEALED the ask carries no seal";', "", T, ["SEAL-NONE"]),
    ("FM66", SL, 'if (!String(ask.prompt ?? "").includes(body.statement)) {', "if (false) {", T, ["SEAL-STATEMENT"]),
    ("FM67", SL, "if (!quotesInteger(body.statement, body.claimed)) {", "if (false) {", T, ["SEAL-CLAIM"]),
    ("FM68", SL, "if (!takenFrom(body.statement, body.check)) {", "if (false) {", T, ["SEAL-CHECK"]),
    ("FM69", SL, "if (got !== body.expect) {", "if (false) {", T, ["SEAL-REPRO"]),
    ("FM70", HUB, "if (sealed.from !== env.from) {", "if (false) {", T, ["SEAL-ASKER"]),
    ("FM71", HUB, 'if (sealed.type !== "ask") {', "if (false) {", T, ["SEAL-TARGET"]),
    ("FM72", ENV, "p.push(...revealShape(body));", "", T, ["SEAL-SHAPE"]),
    ("FM73", SL, r"const w = /\p{L}+/u.exec(text)?.[0].toLowerCase();",
     r"const w = /\b(right|wrong)\b/i.exec(text)?.[0].toLowerCase();", T, ["SEAL-CALL"]),
    ("FM74", SL, 'env.type === "answer" && env.from !== asker && !heard.has(env.from)', 'env.type === "answer" && env.from !== asker', T, ["SEAL-FIRST"]),
    ("FM75", SL, "    this.open.delete(ask);\n", "", T, ["SEAL-FIRST"]),
    ("FM76", SL, 'return call === "right" ? "kept" : "alarm";', 'return "kept";', T, ["SEAL-OUTCOME", "SEAL-BUDGET"]),
    ("FM77", BG, "m.budget = Math.max(0, m.budget + (won ? 1 : -1) * BUDGET.SEALED);",
     "m.budget += (won ? 1 : -1) * BUDGET.SEALED;", T, ["SEAL-FLOOR"]),
    ("FM78", BG, 'const won = outcome === "caught" || outcome === "kept";', 'const won = outcome === "caught";', T,
     ["SEAL-BUDGET"]),
    ("FM79", BG, "if (!isSeal(b.sealed)) {", "if (true) {", T,
     ["SEAL-ALONE"]),
    ("FM80", BG, 'if (env.type === "challenge" && !state.has(env.from)) {', "if (false) {", T, ["BUDGET-CLOCK"]),
    ("FM92", BG, 'if (env.type === "challenge" && !state.has(env.from)) {', 'if (!state.has(env.from) && !admitted.some((x) => x.env.type === "card" && x.env.from === env.from)) {', T,
     ["BUDGET-OPERATOR"]),
    ("FM81", NODE, "if (isSeal(ask.env.body.sealed)) continue;", "", T, ["SEAL-NODE"]),
    ("FM82", SL, "const claimed = r[8] % 2 === 0 ? expect : expect + (below ? -off : off);",
     "const claimed = expect + (below ? -off : off);", T, ["SEAL-DRAW"]),
    ("FM83b", SL, "days.add(env.at.slice(0, 10));", "", T, ["CATCHES"]),
    ("FM83c", SL, "days.add(env.at.slice(0, 10));", "days.add(env.at);", T, ["CATCHES"]),
    ("FM83", SL, "for (const { from } of reader.open.values()) {", "for (const { from } of [] as { from: string }[]) {", T, ["CATCHES"]),
    ("FM84", HUB, 'if (!sealed) return fail("UNKNOWN_REF", "the ask is not admitted");',
     "if (!sealed) return { ok: true, id, problems: [] };", T, ["SEAL-REF"]),
    ("FM85", BG, "if (q && q.from !== env.from && !q.heard.has(env.from)) {",
     "if (q && q.from !== env.from) {", T, ["BUDGET-FIRST-ANSWER"]),
    ("FM86", BG, "if (refuted.has(target)) return;", "", T,
     ["BUDGET-CHALLENGE"]),
    ("FM87", BG, "asker !== env.from && a.from !== env.from", "asker !== env.from", T, ["BUDGET-CHALLENGED-ANSWER"]),
    ("FM88", BG, "if (a && asker && asker", "if (a && asker", T, ["BUDGET-SEALED-CHALLENGE"]),
    ("FM89", BG, "asker !== env.from && a.from !== env.from", "a.from !== env.from", T, ["BUDGET-ASKER"]),
    ("FM90", BG, "if (q && q.from !== env.from && !q.heard.has(env.from)) {", "if (q && !q.heard.has(env.from)) {", T,
     ["BUDGET-ASKER"]),
    ("FM91", SL, 'env.type === "answer" && env.from !== asker && !heard.has(env.from)',
     'env.type === "answer" && !heard.has(env.from)', T, ["BUDGET-ASKER"]),
    ("FM54", ENV, "p.push(...checkShape(body));", "", T, ["CHECK-SHAPE"]),
    ("FM141", HUB, "if (key <= after) {", "if (false) {", T, ["HUB-ORDER", "HUB-ORDER-SHARED", "HUB-ORDER-WRAP"]),
    ("FM142", HUB, "be.newest?.() ?? \"\"", "\"\"", T, ["HUB-ORDER"]),
    ("FM143", HUB, "      if (log) past.saw.push(log);\n", "      if (log) void 0;\n", T, ["HUB-ORDER-SHARED"]),
    ("FM144", HUB, "    if (key) past.saw.push(key);\n", "", T, ["HUB-ORDER-SHARED"]),
    ("FM150", HUB, "{ ...j.member.state, log: key }", "{ ...j.member.state }", T, ["HUB-ORDER-BINDING"]),
    ("FM151", HUB, "  if (past.unplaced) {", "  if (false) {", T, ["HUB-ORDER-OLD-BINDING"]),
    ("FM152", HUB, "const mine = this.#turn.then(run);", "const mine = run();", T, ["HUB-ORDER-OVERLAP"]),
    ("FM145", NODE, "  await lock.lock(true);\n", "", FILE_T, ["FILE-HUB-SHARED", "FILE-CHANGE-SHARED"]),
    ("FM173", NODE, "join(dirname(to), `.new-${crypto.randomUUID()}`)", "to + \".new\"", FILE_T, ["FILE-BESIDE"]),
    ("FM174", NODE, "Deno.openSync(dir, { read: true })", "Deno.openSync(path + \".lock\", { write: true, create: true })", FILE_T, ["FILE-BESIDE"]),
    ("FM175", NODE, "return Deno.realPathSync(path);", "return path;", FILE_T, ["FILE-BESIDE"]),
    ("FM176", CLI, "(now) => has(now) ? now : [...now, ", "(now) => has(now) ? now : [...kept, ", NEED_T, ["NEED-DRAFT-OVERLAP"]),
    ("FM177", CLI, "(now) => has(now) ? now : [...now, ", "(now) => [...now, ", NEED_T, ["NEED-DRAFT-OVERLAP"]),
    ("FM146", NODE, "        this.#refresh();\n        const before", "        const before", FILE_T, ["FILE-HUB-SHARED"]),
    ("FM147", NODE, "        this.map = before;\n", "", FILE_T, ["FILE-HUB-WHOLE"]),
    ("FM153", NODE, 'new TextDecoder("utf-8", { fatal: true })', "new TextDecoder()", FILE_T, ["FILE-UNREADABLE"]),
    ("FM154", NODE, "if (!ours(x)) throw", "if (false) throw", FILE_T, ["FILE-UNREADABLE"]),
    ("FM155", NODE, "typeof x.pub === \"string\" && typeof x.priv === \"string\"", "typeof x.pub === \"string\"", FILE_T, ["FILE-UNREADABLE"]),
    ("FM148", NODE, "if (err instanceof Deno.errors.NotFound) return none;", "return none;", FILE_T, ["FILE-UNREADABLE"]),
    ("FM149", NODE, "    this.#refresh();\n    return super.list(", "    return super.list(", FILE_T, ["FILE-HUB-SHARED"]),
    ("FM93", HUB, "const raw = this.map.get(QUOTA);", "const raw = this.map.get(QUOTA);\n    await new Promise((r) => setTimeout(r, 1));",
     T, ["HTTP-QUOTA-BURST"]),
    ("FM94", HUB, "if (!look) await this.put(QUOTA, JSON.stringify(r.next));",
     "await this.put(QUOTA, JSON.stringify(r.next));", T, ["HTTP-QUOTA"]),
    ("FM95", HUB, "if (c.all >= CHALLENGE_QUOTA.allPerDay) {", "if (false) {", T, ["FED-QUOTA-DAY"]),
    ("FM96", HUB, "had && had.day >= day ? had :", "had && had.day === day ? had :", T, ["FED-QUOTA-DAY"]),
    ("FM97", WEB, "const turn = this.#last.then(async", "const turn = Promise.resolve().then(async",
     T, ["FED-QUOTA-OBJECT"]),
    ("FM98", WEB, "if (!look) await this.ctx.storage.put", "await this.ctx.storage.put", T, ["FED-QUOTA-OBJECT"]),
    ("FM99", WEB, 'if (!quota) return "RATE_LIMITED this hub cannot count challenges now";',
     "if (!quota) return null;", T, ["FED-QUOTA-ABSENT"]),
    ("FM100", WAR, 'const WARRANT_SIG_DOMAIN = new TextEncoder().encode("warrant-sig-v3:");',
     'const WARRANT_SIG_DOMAIN = new TextEncoder().encode("warrant-sig-v1:");', T, ["EXPORT-ROUND"]),
    ("FM101", WAR, "    prev = signed.id;\n    idToRecord.set(item.id, signed.id);",
     "    idToRecord.set(item.id, signed.id);", T, ["EXPORT-ROUND"]),
    ("FM102", WAR, '    case "answer": {\n      const askRec = idToRecord.get(String(b.ask ?? ""));',
     '    case "answer": {\n      const askRec = String(b.ask ?? "");', T, ["EXPORT-ROUND"]),
    ("FM103", WAR, '    (item.env.type === "card" || item.env.type === "revoke") &&\n      parties.has(String(b.member ?? ""))',
     "    false", T, ["EXPORT-ROUND"]),
    ("FM104", WAR, "  const onlyInTarget = [...dstSet].filter((id) => !srcSet.has(id)).sort();",
     "  const onlyInTarget: string[] = [];", T, ["MIRROR-DIFF"]),
    ("FM105", WAR, "  const pushed = dryRun\n    ? {}\n    : await postMissing(srcAdmitted, new Set(diff.only_in_source), dstHub);",
     "  const pushed = await postMissing(srcAdmitted, new Set(diff.only_in_source), dstHub);", T, ["MIRROR-DIFF"]),
    ("FM106", WAR, 'const text = String(value ?? "").toWellFormed();', 'const text = String(value ?? "");', T, ["EXPORT-TEXT"]),
    ("FM107", WAR, "const size = (s: string) => enc.encode(JSON.stringify(s)).length - 2;", "const size = (s: string) => s.length;",
     T, ["EXPORT-TEXT"]),
    ("FM108", WAR, "for (const ch of text) {", 'for (const ch of text.split("")) {', T, ["EXPORT-TEXT"]),
    ("FM109", WAR, "keep.has(String(b.ask)) || keep.has(String(b.target))", "keep.has(String(b.ask)) || b.target === askId", T, ["EXPORT-TYPES"]),
    ("FM112", WAR, "keep.has(String(b.ask)) || keep.has(String(b.target))", "keep.has(String(b.target))", T, ["EXPORT-TYPES"]),
    ("FM113", WAR, "      keep.add(item.id);\n      parties.add(item.env.from);", "      keep.add(item.id);", T, ["EXPORT-ROUND"]),
    ("FM110", WAR, "refs.add(askRec);\n      const body = { ...base, ask: askRec, ...settledBy(b) };",
     "const body = { ...base, ask: askRec, ...settledBy(b) };", T, ["EXPORT-TYPES"]),
    ("FM111", WAR, 'salt: String(b.salt ?? ""),', 'salt: "",', T, ["EXPORT-TYPES"]),
    ("FM114", RP, "return a % b !== 0n && (a < 0n) !== (b < 0n) ? q - 1n : q;", "return q;", T, ["RUN-LANGUAGE", "RUN-CPYTHON"]),
    ("FM115", RP, "return r !== 0n && (r < 0n) !== (b < 0n) ? r + b : r;", "return r;", T, ["RUN-LANGUAGE", "RUN-CPYTHON"]),
    ("FM116", RP, "        if (!op(left, right)) return false;\n        left = right;",
     "        if (!op(left, right)) return false;", T, ["RUN-LANGUAGE"]),
    ("FM117", RP, "if (++e.run.steps > RUN_LIMITS.steps)", "if (++e.run.steps > 2 * RUN_LIMITS.steps)", T, ["RUN-BOUNDS"]),
    ("FM118", RP, "if (++e.run.depth > RUN_LIMITS.depth)", "if (++e.run.depth > 2 * RUN_LIMITS.depth)", T, ["RUN-BOUNDS"]),
    ("FM119", RP, "if (v >= CAP || v <= -CAP)", "if (v > CAP || v < -CAP)", T, ["RUN-BOUNDS"]),
    ("FM120", RP, "if (++this.nest > RUN_LIMITS.nest)", "if (++this.nest > 2 * RUN_LIMITS.nest)", T, ["RUN-BOUNDS"]),
    ("FM121", RP, 'if (typeof v !== "bigint") throw new Error("the result is no integer");',
     'if (v === undefined) throw new Error("the result is no integer");', T, ["RUN-REFUSED"]),
    ("FM122", RP, "if (e.locals.has(name)) throw new Error(`${name} is no function`);", "", T, ["RUN-REFUSED"]),
    ("FM123", RP, "if (this.loops === 0) throw", "if (false) throw", T, ["RUN-REFUSED"]),
    ("FM124", RP, 'if (c.op === "run") return programOf(source) === c.text;', "", T, ["RUN-WHOLE", "VEC-JUDGE"]),
    ("FM125", RP, "if (parts.length !== 3) return null;", "if (parts.length < 3) return null;", T, ["RUN-WHOLE"]),
    ("FM126", RP, 'l.trim().replace(/^assert /, "") === c.text', 'l.trim().replace(/^assert /, "").includes(c.text)', T,
     ["TEST-LINE", "VEC-JUDGE"]),
    ("FM127", RP, "? programOf(answerText) !== body.quote", "? !answerText.includes(body.quote)", T, ["TEST-PART"]),
    ("FM128", RP, "if (test && testClaims(body.check.text) !== body.claimed) {", "if (false) {", T, ["TEST-WHOLE", "VEC-JUDGE"]),
    ("FM129", RP, 'if (what !== "challenge") {', "if (false) {", T, ["TEST-ONLY-CHALLENGE"]),
    ("FM130", RP, 'const most = op === "test" ? LIMITS.text : LIMITS.quote;', "const most = LIMITS.quote;", T, ["TEST-LONG"]),
    ("FM131", RP, 'return truths && "&|^".includes(op) ? v !== 0n : v;', "return v;", T, ["RUN-REFUSED"]),
    ("FM132", RP, 'if (b > BigInt(RUN_LIMITS.bits)) throw new Error("a number is too large");\n    return a << b;',
     "return a << (b & 255n);", T, ["RUN-REFUSED"]),
    ("FM133", BG, "if (c.expect === expect && wrong(answers.get(c.target)!.text)) {",
     "if (wrong(answers.get(c.target)!.text)) {", T, ["BUDGET-TRUE-CHALLENGE"]),
    ("FM134", BG, "if (c.expect === expect && wrong(answers.get(c.target)!.text)) {", "if (c.expect === expect) {", T,
     ["BUDGET-RIGHT-ANSWER", "BUDGET-SEALED-CHALLENGE"]),
    ("FM135", BG, "if (!m || !member) return;", "if (!m) return;", T, ["BUDGET-LATE-MEMBER"]),
    ("FM136", BG, "if (!spoke.has(turn) && askerOf(ask) !== env.from) {", "if (askerOf(ask) !== env.from) {", T,
     ["BUDGET-CHALLENGED-ANSWER"]),
    ("FM137", BG, "if (!spoke.has(turn) && askerOf(ask) !== env.from) {", "if (!spoke.has(turn)) {", T,
     ["BUDGET-CHALLENGED-ANSWER"]),
    ("FM138", BG, 'if (op === "test" && open.has(a.ask)) refute(target, env.from, member);', "if (false) {}", T, ["BUDGET-TEST"]),
    ("FM139", BG, '["missed", "alarm"].includes(outcomeOf(text, r))', 'outcomeOf(text, r) === "missed"', T,
     ["BUDGET-SEALED-CHALLENGE"]),
    ("FM140", BG, "      challenge(env);\n      continue;", "      continue;", T, ["BUDGET-CHALLENGE", "BUDGET-TEST"]),
    ("CR01", ENV, '      if (!str("prompt", 16000)) p.push("request.prompt required (≤16000)");', "", T, ["REQ-SHAPE"]),
    ("CR02", ENV,
     '      if (!str("prompt", 16000)) p.push("request.prompt required (≤16000)");\n'
     '      if (!Array.isArray(body.to) || !body.to.every(isHex64)) {',
     '      if (!str("prompt", 16000)) p.push("request.prompt required (≤16000)");\n'
     '      if (false) {', T, ["REQ-SHAPE"]),
    ("CR03", ENV, '      if (!Number.isSafeInteger(body.seed)) p.push("request.seed integer");', "", T, ["REQ-SHAPE"]),
    ("CR04", CR, "    this.state.earned[from] = (this.state.earned[from] ?? 0) + 1;", "", T, ["CREDIT-EARN", "CREDIT-VEC"]),
    ("CR05", CR, '    if (op === "test" && ask.prompt !== null) {', "    if (false) {", T, ["CREDIT-EARN"]),
    ("CR06", CR, "      if (c.expect === expect && wrong(a.text)) this.refute(a, c.from);",
     "      if (wrong(a.text)) this.refute(a, c.from);", T, ["CREDIT-EARN"]),
    ("CR07", CR, "      if (c.expect === expect && wrong(a.text)) this.refute(a, c.from);",
     "      if (c.expect === expect) this.refute(a, c.from);", T, ["CREDIT-EARN"]),
    ("CR08", CR, "    if (a.refuted) return;", "", T, ["CREDIT-LIMITS"]),
    ("CR09", CR, "    if (ask.from === env.from || a.from === env.from) return;",
     "", T, ["CREDIT-LIMITS"]),
    ("CR10", CR, "        if (Object.values(ask.answers).some((a) => a.from === env.from)) break;",
     "", T, ["CREDIT-LIMITS"]),
    ("CR11", CR, '      case "request":\n        // Do NOT add `request` to `open`: answers to a request earn no credit.\n        spent[env.from] = (spent[env.from] ?? 0) + 1;',
     '      case "request":\n        open[id] = { from: env.from, prompt: String(b.prompt), answers: {}, waiting: [] };\n        spent[env.from] = (spent[env.from] ?? 0) + 1;',
     T, ["CREDIT-LIMITS"]),
    ("CR12", HUB, "      if (avail < 1) {", "      if (false) {", T, ["REQ-ADMIT", "VEC-JUDGE"]),
    ("CR13", CR, "        spent[env.from] = (spent[env.from] ?? 0) + 1;", "", T, ["REQ-SPEND", "VEC-JUDGE"]),
    ("CR14", HUB, "  if (used >= earned) {", "  if (false) {", T, ["REQ-BURST", "REQ-QUOTA-OBJECT"]),
    ("CR15", HUB, "    // No await between the read and the write, which `put` does first thing.\n    const raw = this.map.get(CREDIT_SPENT);",
     "    const raw = this.map.get(CREDIT_SPENT);\n    await new Promise((r) => setTimeout(r, 1));", T, ["REQ-BURST"]),
    ("CR16", WEB, '      if (!quota) return "NO_CREDIT this hub cannot count request credit now";',
     "      if (!quota) return null;", T, ["REQ-QUOTA-ABSENT"]),
    ("CR17", BG, '    if (env.type === "request") continue;', "", T, ["REQ-CLOCK"]),
    ("CR18", NODE, "    for (const ask of [...v.asks, ...v.requests]) {", "    for (const ask of v.asks) {", T, ["REQ-NODE"]),
    ("CR19", HUB, "        if (name <= through) {", "        if (false) {", T, ["CREDIT-STORED", "CREDIT-READS"]),
    ("CR20", HUB, "        if (name.slice(0, until.length) > until) break days;", "", T, ["CREDIT-SETTLE"]),
    ("CR21", HUB, "        if (left-- <= 0) break days;\n        const env", "        const env", T, ["CREDIT-READS"]),
    ("CR22", HUB, "    through = LOG + next.slice(0, 10);", "    break;", T, ["CREDIT-STORED"]),
    ("CR23", HUB, "      credit = c;", "", T, ["REQ-BURST"]),
    ("CR24", HUB, "    await be.put(CREDIT, JSON.stringify(stored));", "", T, ["CREDIT-READS"]),
    ("CR25", CR, "    delete this.state.open[id];", "", T, ["CREDIT-LIMITS"]),
    # Codex's findings on #37 at dc145c87: a gap, a late name, two copies, a failed store.
    ("CR26", HUB, "        if (env === null) break days; // not readable yet: no step over it",
     "        if (env === null) {\n          through = name;\n          behind++;\n          day = { ...day, count: day.count + 1 };\n          continue;\n        }",
     T, ["CREDIT-GAP"]),
    ("CR27", HUB, "        if (behind !== day.count) {", "        if (false) {", T, ["CREDIT-LATE"]),
    ("CR28", HUB, "    } while (cursor);\n    if (behind !== day.count) {", "    } while (cursor);\n    if (false) {", T, ["CREDIT-LATE"]),
    ("CR29", HUB, "  if (prev.ids.includes(id)) {", "  if (false) {", T, ["REQ-TWICE", "REQ-QUOTA-OBJECT"]),
    ("CR30", HUB, "        await be.releaseCredit((e as Envelope).from, j.id!);", "", T, ["REQ-RETRY"]),
    ("CR31", HUB, "n: Math.max(0, prev.n - 1)", "n: prev.n", T, ["REQ-QUOTA-OBJECT"]),
    ("CR32", HUB, "  if (be.settle > 0 && Date.now() - started > be.settle / 2) {", "  if (false) {", T, ["REQ-SLOW"]),
    ("CR33", HUB, "        behind++;\n        day = { ...day, count: day.count + 1 };",
     "        behind++;", T, ["CREDIT-LATE", "CREDIT-STORED"]),
    # Codex's findings on #37 at b1236190: in-flight day bound, duplicate seen, uncertain put, safe ask, safe-int seed.
    ("CR34", CR, "    if (Object.hasOwn(seen, id)) return;", "    if (false) return;", T, ["CREDIT-DUP-ASK"]),
    ("CR35", HUB, "    if (request && be.settle === 0) {", "    if (request) {", T, ["REQ-UNCERTAIN-PUT"]),
    ("CR36", CR, '    const askOf = () => (typeof b.ask === "string" ? open[b.ask] : undefined);',
     '    const askOf = () => open[String(b.ask)];\n    askOf();', T, ["CREDIT-EXTRA-ASK"]),
    ("CR37", HUB, "    ...others.map((x) => x.stamp - 1),", "", T, ["CREDIT-INFLIGHT-DAY"]),
    ("CR38", CLI, '  if (!Number.isSafeInteger(seed)) {', "  if (false) {", T, ["REQ-SAFE-SEED"]),
    ("ND1", NEED, 'if (got !== testClaims(t)) return `the reference', 'if (false) return `the reference', NEED_T, ["NEED-QUESTION"]),
    ("ND2", NEED, 'if (none) return `the reference', 'if (none && size < 0) return `the reference', NEED_T, ["NEED-QUESTION"]),
    ("ND3", NEED, 'if (size > MAX_GRID)', 'if (size > 2 * MAX_GRID)', NEED_T, ["NEED-QUESTION"]),
    ("ND4", NEED, 'x.kind === "entity" && x.lineage === id', 'false', NEED_T, ["NEED-OPEN"]),
    ("ND5", NEED, 'x.body.verdict === "accept" && x.actor !== r.actor', 'x.body.verdict === "accept"', NEED_T, ["NEED-OPEN"]),
    ("ND6", NEED, 'return r.body.state === "open"', 'return r.body.state !== "x"', NEED_T, ["NEED-OPEN"]),
    ("ND7", NEED, 'credentials: "omit"', 'credentials: "include"', NEED_T, ["NEED-PUBLIC"]),
    ("ND8", NEED, 'if (!r.ok) {', 'if (r.status > 499) {', NEED_T, ["NEED-PUBLIC"]),
    ("ND9", NEED, "    ending,\n  ].join", "    q.expected + ending,\n  ].join", NEED_T, ["NEED-PROMPT"]),
    ("ND50", CLI, "named ? undefined : loadKeys()?.members", "loadKeys()?.members", NEED_T, ["NEED-DRAFT-RUN"]),
    ("ND51", CLI, "x.every((k) => words.every((w) => typeof k?.[w] === \"string\"))", "true", NEED_T, ["NEED-DRAFT-KEPT"]),
    ("ND29", CLI, "x.question === question && x.model === model", "false", NEED_T, ["NEED-DRAFT-RUN"]),
    ("ND30", CLI, "if (lost) die(`no local model ${lost}`);", "", NEED_T, ["NEED-DRAFT-RUN"]),
    ("ND31", CLI, "named ?? here.filter", "here.filter", NEED_T, ["NEED-DRAFT-RUN"]),
    ("ND32", CLI, "needPrompt(q, q.words), 42", "needPrompt(q, q.words + q.expected), 42", NEED_T, ["NEED-DRAFT-RUN"]),
    ("ND10", NEED, 'if (seen.has(a.member)) continue;', '', NEED_T, ["NEED-STATES"]),
    ("ND11", NEED, 'state: !runs ? "none" : fails ?', 'state: !runs ? "none" : false ?', NEED_T, ["NEED-STATES"]),
    ("ND12", NEED, 'const k = got.findIndex((g, i) => g !== truth[i]);', 'const k = got.findLastIndex((g, i) => g !== truth[i]);', NEED_T, ["NEED-FIRST-APART"]),
    ("ND13", NEED, 'gives: runs ? JSON.stringify(got) : `none ${a.id}`', 'gives: JSON.stringify(got)', NEED_T, ["NEED-ALIKE"]),
    ("ND14", NEED, 'is(ID, n.record) && ', '', NEED_T, ["NEED-LOG"]),
    ("ND36", NEED, 'typeof x === "string" && re.test(x)', 're.test(String(x))', NEED_T, ["NEED-TYPES"]),
    ("ND37", NEED, 'if (empty !== 0) return', 'if (false) return', NEED_T, ["NEED-HEADER"]),
    ("ND40", NEED, 'const found = await named(await store(), record);', 'const text = await store().catch(() => "");\n      const found = await named(text, record).catch(() => ({ words: null }));', NEED_T, ["NEED-STORES"]),
    # The references of the questions and the code they speak of: either one moved alone is seen.
    ("ND15", BG, "return b - Math.ceil(", "return b - Math.floor(", NEED_T, ["NEED-HELD"]),
    ("ND16", "protocols/fed/needs/05-challenge-counts.json", "whose == 0 and nth == 1", "whose != 1 and nth == 1", NEED_T, ["NEED-HELD"]),
    ("ND20", NEED, "      member: x.env.from,", "      member: v.members.get(x.env.from)?.name ?? x.env.from,", NEED_T, ["NEED-KEYS", "NEED-LOG"]),
    ("ND21", NEED, "q.record !== ask.need.record", "false", NEED_T, ["NEED-RECORD"]),
    ("ND22", NEED, "q.repository !== ask.need.repository || ", "", NEED_T, ["NEED-RECORD"]),
    ("ND23", NEED, "x.name === r.name && x.member !== r.member", "false", NEED_T, ["NEED-KEYS"]),
    ("ND28", NEED, "ENDINGS.some((x)", "ENDINGS.slice(0, 1).some((x)", NEED_T, ["NEED-PROMPT-HELD"]),
    ("ND24", NEED, "ask.prompt === needPrompt(q, words, x)", "ask.prompt.endsWith(needPrompt(q, words, x))", NEED_T, ["NEED-PROMPT-HELD"]),
    ("ND25", NEED, "ask.prompt === needPrompt(q, words, x)", "ask.prompt.startsWith(needPrompt(q, words, x))", NEED_T, ["NEED-PROMPT-HELD"]),
    ("ND26", NEED, """if (words === null) return "no store read here holds the record's words";""", "if (words === null) return null;", NEED_T, ["NEED-UNREAD"]),
    ("ND27", NEED, "if (unlike(ask, q, words)) return null;", "", NEED_T, ["NEED-RECORD", "NEED-UNREAD"]),
    ("ND33", NEED, "{ fatal: true, ignoreBOM: true }", "{ ignoreBOM: true }", NEED_T, ["NEED-DIGEST"]),
    ("ND34", NEED, "{ fatal: true, ignoreBOM: true }", "{ fatal: true }", NEED_T, ["NEED-DIGEST"]),
    ("ND35", NEED, "return { digest, q: why ? null : q, why };", "return { digest, q, why };", NEED_T, ["NEED-DIGEST"]),
    ("ND38", NEED, "is(/[\\p{L}\\p{N}]/u, own) ? own : null", 'typeof own === "string" ? own : ""', NEED_T, ["NEED-WORDLESS"]),
    ("ND39", NEED, "is(/[\\p{L}\\p{N}]/u, own) ? own : null", 'is(/\\S/, own) ? own : null', NEED_T, ["NEED-WORDLESS"]),
    ("ND17", NEED, 'programOf(a.text.replace(/\\n```\\s*$/, ""))', 'null', NEED_T, ["NEED-STRAY-FENCE"]),
    ("ND18", NEED, 'is(/\\S/, q.words) ? shapeProblem(q) : "words', 'q.words ? shapeProblem(q) : "words', NEED_T, ["NEED-DRAFT"]),
    ("ND19", NEED, 'return is(/\\S/, q.words) ? shapeProblem(q)', 'return is(/\\S/, q.words) ? null', NEED_T, ["NEED-DRAFT"]),
]


def table():
    return {m[0]: [m[1], m[4], m[5]] for m in MUTANTS}


def definition():
    return hashlib.sha256(json.dumps(MUTANTS, sort_keys=True).encode()).hexdigest()


def fresh_copy():
    """The working tree as Git sees it (tracked and untracked, not ignored): an uncommitted change is under test too."""
    if COPY.exists():
        shutil.rmtree(COPY)
    files = subprocess.run(["git", "ls-files", "-z", "-co", "--exclude-standard"], cwd=ROOT, capture_output=True,
                           check=True).stdout.split(b"\0")
    for f in filter(None, files):
        src, dst = ROOT / f.decode(), COPY / f.decode()
        if src.is_file():
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, dst)


def run(test):
    r = subprocess.run(["deno", "test", "--allow-read", "--allow-env", *({FILE_T: ["--allow-write"], NEED_T: [f"--allow-write={tempfile.gettempdir()},{Path(tempfile.gettempdir()).resolve()}"]}.get(test, [])), test], cwd=COPY, capture_output=True, text=True,
                       timeout=300, env={**__import__("os").environ, "NO_COLOR": "1"})
    return r.stdout + r.stderr


def run_mutants(ids):
    fresh_copy()
    base = {m[4] for m in MUTANTS if m[0] in ids}
    for test in base:
        out = run(test)
        if "FAIL " in out or "1 passed" not in out:
            print(f"BASELINE_RED {test}: the unmutated copy does not pass\n{out[-800:]}")
            return None
    rows = []
    for i, path, find, repl, test, cases in (m for m in MUTANTS if m[0] in ids):
        target = COPY / path
        text = target.read_text()
        if text.count(find) != 1:
            row = {"id": i, "outcome": "STALE", "detail": f"the find text does not occur once in {path}"}
        else:
            target.write_text(text.replace(find, repl))
            try:
                out = run(test)
                hit = [c for c in cases if f"FAIL {c}:" in out or f"FAIL {c}\n" in out]
                # A mutant that does not compile or load never ran a case: it is BROKEN, not SURVIVED,
                # and it does not count as killed.
                broken = not hit and ("Type checking failed" in out or "SyntaxError" in out)
                row = {"id": i, "outcome": "KILLED" if hit else ("BROKEN" if broken else "SURVIVED"), "failed": hit}
            except subprocess.TimeoutExpired:
                row = {"id": i, "outcome": "TIMEOUT"}
            finally:
                target.write_text(text)
        print(f"{i} {row['outcome']} {path} by {test} {cases}", flush=True)
        rows.append(row)
    return rows


def main(argv):
    ids_all = [m[0] for m in MUTANTS]
    if len(set(ids_all)) != len(ids_all):
        print("DUPLICATE mutant ids", file=sys.stderr)
        return 2
    if argv[:1] == ["--list"]:
        print(json.dumps(table(), indent=1, sort_keys=True))
        return 0
    matrix, ids = None, []
    it = iter(argv)
    for a in it:
        if a == "--matrix":
            matrix = next(it)
        else:
            ids.append(a)
    unknown = [i for i in ids if i not in ids_all]
    if unknown:
        print(f"UNKNOWN_MUTANT {unknown}")
        return 2
    rows = run_mutants(ids or ids_all)
    if rows is None:
        return 2
    if matrix:
        Path(matrix).write_text(json.dumps({"definition": definition(), "rows": rows}, indent=1))
    survived = [r["id"] for r in rows if r["outcome"] != "KILLED"]
    print(f"{len(rows) - len(survived)} of {len(rows)} killed" + (f"; not killed: {survived}" if survived else ""))
    return 1 if survived else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
