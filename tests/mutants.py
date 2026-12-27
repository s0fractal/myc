#!/usr/bin/env python3
"""Mutants of myc.fed/0, in the form of s0fractal/warrant's tests/mutants.py: each is one exact find/replace in one
file and the cases it must fail. A mutant is KILLED only when its run prints `FAIL <case>` for one of those cases: a
type error, a crash before the case, or a FAIL of another case proves nothing. Each runs in a copy of the tracked tree
under build/mutants/, never in the working tree; WORKERS run side by side, each in a copy of its own.

    python3 tests/mutants.py [IDS ...] [--matrix OUT.json]
    python3 tests/mutants.py --list            # {id: [file, test, cases]} as JSON (warrant claims reads this)

The claims in .warrant/records.jsonl (claim@1) cite these ids; `warrant claims check` refuses a claim citing an id
that is not here, or one whose cases are not among the claim's witnesses."""
import hashlib
import json
import os
import queue
import shutil
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
COPIES = ROOT / "build" / "mutants"
WORKERS = min(4, os.cpu_count() or 1)     # what a hosted runner has; one by one, 249 mutants outgrew its 15 minutes
T = "tests/fed0_test.ts"
ENV, HUB, WAR = "src/x7000_fed_envelope.ts", "src/x7010_fed_hub.ts", "src/x7040_fed_warrant.ts"
RP = "src/x7040_fed_replayer.ts"
CK, BG = "src/x7050_fed_check.ts", "src/x7060_fed_budget.ts"
SEL = "src/x7070_fed_selection.ts"
TS = "tests/fed_selection_test.ts"
DOOR, TD = "src/x7075_fed_door.ts", "tests/fed_door_test.ts"
DOOR_FILE_T = "tests/fed_door_file_test.ts"
SL = "src/x7055_fed_seal.ts"
NODE = "src/x7020_fed_node.ts"
WORLDS = "tests/fed0_worlds_test.ts"
WEB = "sites/myc.md/worker.ts"

# (id, file, find, replace, test, cases)
NEED = "src/x7090_fed_need.ts"
CLI = "src/x7030_fed_cli.ts"
NEED_T = "tests/fed_need_test.ts"
FILE_T = "tests/fed_file_hub_test.ts"
NOTE_T = "tests/fed_note_test.ts"
NODE_T = "tests/fed_node_test.ts"
SHAPE_T, RD = "tests/fed_shape_test.ts", "tests/fed0_reader.py"
CLI_T = "tests/fed_cli_test.ts"
MUTANTS = [
    # the command line: what it prints, and what it refuses before it signs
    ("CL1", CLI, 'if (names && !names.length) die("--to names no member");', "", CLI_T, ["CLI-WALK"]),
    ("CL2", CLI, "  if (!Number.isSafeInteger(n)) {\n    die(`INVALID_SEED", "  if (false) {\n    die(`INVALID_SEED", CLI_T, ["CLI-WALK"]),
    ("CL3", CLI, 'typeof b.eval_ms === "number" ?', "true ?", CLI_T, ["CLI-SHOWS"]),
    ("CL4", CLI, "if (v.rejected) Deno.exit(2);\n      return;\n    }\n    case \"members\"", "return;\n    }\n    case \"members\"", CLI_T, ["CLI-WALK"]),
    ("CL5", CLI, "if (!cmd || a.help) return console.log(HELP);", "if (!cmd || a.help) die(HELP);", CLI_T, ["CLI-HELP"]),
    # the hub in a file, and served
    ("FP1", NODE, "if (page.complete) return out;\n        cursor = page.cursor;", "if (page.complete) return out;", NODE_T, ["FILE-HUB-PAGES"]),
    ("FP2", NODE, "override get(k: string) {\n    this.#refresh();", "override get(k: string) {", NODE_T, ["FILE-HUB-ONE-KEY"]),
    ("FP3", NODE, "      Deno.removeSync(tmp);\n", "", NODE_T, ["WRITE-LEAVES-NOTHING"]),
    ("FP4", NODE, "    spec = Deno.readTextFileSync(SPEC_PATH);\n", "", NODE_T, ["SERVE-ROUTES"]),
    ("FP5", HUB, "if (!url.pathname.startsWith(FED_PREFIX)) return null;", "", NODE_T, ["SERVE-ROUTES"]),
    ("NR33", CLI, 'if (!(interval > 0)) die("--interval', 'if (false) die("--interval', NODE_T, ["NODE-INTERVAL"]),
    # the round's program: from its day, one day in three, its number not shown
    ("RR01", CK, "day >= ROUND_RUN_FROM && ", "", T, ["ROUND-RUN"]),
    ("RR02", CK, "h[15] % 3 === 0", "h[15] % 1 === 0", T, ["ROUND-RUN"]),
    ("RR03", CK, "!integerTokens(text).includes(gives) && ", "", T, ["ROUND-RUN"]),
    # a node's round, its hub over HTTP, its models, its files
    ("NR01", NODE, 'if (now.members[name])',
     'if (now.members[name] === null)', NODE_T, ["KEYS-STAY"]),
    ("NR02", NODE, 'before.get(k) !== v)',
     'false)', NODE_T, ["FILE-HUB-WRITES-CHANGE"]),
    ("NR03", NODE, 'if (page.complete) return out;\n        // Half',
     'if (page.complete || !page.cursor) return out;\n        // Half', NODE_T, ["HUB-LOG-WHOLE"]),
    ("NR04", NODE, ' || page.cursor === cursor',
     '', NODE_T, ["HUB-LOG-WHOLE"]),
    ("NR05", NODE, 'if (!r.ok) throw new Error(`hub log',
     'if (false) throw new Error(`hub log', NODE_T, ["HUB-LOG-WHOLE"]),
    ("NR06", NODE, 'await r.json().catch(() => null)', 'await r.json()', NODE_T, ["HUB-POST-TOLD"]),
    ("NR07", NODE, 'if (s === "local")',
     'if (false && (s === "local"))', NODE_T, ["HUB-BY-NAME"]),
    ("NR08", NODE, 'if (think !== undefined)',
     'if (false && (think !== undefined))', NODE_T, ["CHAT-CALLS"]),
    ("NR09", NODE, 'if (r.status === 400)',
     'if (false && (r.status === 400))', NODE_T, ["CHAT-CALLS"]),
    ("NR10", NODE, 'got.text === "" && ',
     '', NODE_T, ["CHAT-CALLS"]),
    ("NR11", NODE, 'got.done_reason === "length" && ',
     '', NODE_T, ["CHAT-CALLS"]),
    ("NR12", NODE, ' && limit < THINKING_PREDICT',
     '', NODE_T, ["CHAT-CALLS"]),
    ("NR13", NODE, 'if (env.type === "stance")',
     'if (false && (env.type === "stance"))', NODE_T, ["NODE-JUDGES"]),
    ("NR14", NODE, ' && !v.checks.has(b.ask)',
     '', NODE_T, ["VIEW-BY-TYPE"]),
    ("NR15", NODE, ' && !v.reveals.has(b.ask)',
     '', NODE_T, ["SEALS-KEPT"]),
    ("NR16", NODE, 'if (env.type === "challenge")',
     'if (false && (env.type === "challenge"))', NODE_T, ["VIEW-BY-TYPE"]),
    ("NR17", NODE, 'if (broken.has(m))',
     'if (false && (broken.has(m)))', NODE_T, ["NODE-GOES-ON"]),
    ("NR19", NODE, 'if (!me || me.revoked) continue;\n    const waiting',
     'if (!me) continue;\n    const waiting', NODE_T, ["NODE-ASKS"]),
    ("NR20", NODE, '(!to.length || to.includes(kp.pub)) &&',
     'true &&', NODE_T, ["NODE-ASKS"]),
    ("NR21", NODE, '(v.answers.get(ask.id) ?? []).some((a) => a.env.from === kp.pub)',
     'false', NODE_T, ["NODE-ASKS"]),
    ("NR22", NODE, 'if (!opts.stances)',
     'if (false && (!opts.stances))', NODE_T, ["NODE-JUDGES"]),
    ("NR23", NODE, 'if (!me || me.revoked || dormant',
     'if (!me || dormant', NODE_T, ["NODE-JUDGES"]),
    ("NR24", NODE, 'if (!answers.some((a) => a.env.from === kp.pub))',
     'if (false && (!answers.some((a) => a.env.from === kp.pub)))', NODE_T, ["NODE-JUDGES"]),
    ("NR25", NODE, 'if (a.env.from === kp.pub)',
     'if (false && (a.env.from === kp.pub))', NODE_T, ["NODE-JUDGES"]),
    ("NR26", NODE, 'if (done)',
     'if (false && (done))', NODE_T, ["NODE-JUDGES"]),
    ("NR27", NODE, 'if (j.ok) ids.push(id)',
     'ids.push(id)', NODE_T, ["SEALS-KEPT"]),
    ("NR28", NODE, 'if (j.ok) {\n      await dropSeal(ask);',
     'if (true) {\n      await dropSeal(ask);', NODE_T, ["SEALS-KEPT"]),
    ("NR29", CLI, '          if (a.once) throw err;\n          console',
     '          throw err;\n          console', NODE_T, ["NODE-STAYS-UP"]),
    ("NR30", CLI, 'if (a.once) throw err;\n',
     '', NODE_T, ["NODE-STAYS-UP"]),
    # an envelope's shape, its depth, and a hub's address
    ("SH01", ENV, '    else out.push(opened(next.value, todo));',
     '    else if (todo.length > 6000) throw new Error("too deep");\n    else out.push(opened(next.value, todo));', SHAPE_T, ["NEST-ONE-READING"]),
    ("SH02", RD, '        plain, v = todo.pop()\n',
     '        plain, v = todo.pop()\n        if len(todo) > 3000:\n            raise ValueError("too deep")\n', WORLDS, ["READERS-DEEP"]),
    ("SH90", NODE, 'body: canonical(env),', 'body: JSON.stringify(env),', SHAPE_T, ["MIRROR-DEEP"]),
    ("SH91", CLI, """return console.log(canonical(
          {
            ask:""", """return console.log(JSON.stringify(
          {
            ask:""", SHAPE_T, ["SHOW-DEEP"]),
    ("SH92", RD, "            said[0] = e.code\n", "            pass\n", WORLDS, ["READER-ENDS"]),
    ("SH03", HUB, 'if (raw) envelopes.push(raw);',
     'if (raw) envelopes.push(JSON.stringify(JSON.parse(raw), null, 2));', SHAPE_T, ["LOG-AS-STORED"]),
    ("SH04", HUB, 'return raw ? written(raw)',
     'return raw ? json(JSON.parse(raw))', SHAPE_T, ["LOG-AS-STORED"]),
    ("SH05", ENV, 'if (o.v !== FED_VERSION)',
     'if (false && (o.v !== FED_VERSION))', SHAPE_T, ["SHAPE-ENVELOPE"]),
    ("SH06", ENV, 'if (!TYPES.includes(o.type as FedType))',
     'if (false && (!TYPES.includes(o.type as FedType)))', SHAPE_T, ["SHAPE-ENVELOPE"]),
    ("SH07", ENV, 'if (!str("node", 80))',
     'if (false && (!str("node", 80)))', SHAPE_T, ["SHAPE-FIELDS"]),
    ("SH08", ENV, 'if (typeof body.reason !== "string")',
     'if (false && (typeof body.reason !== "string"))', SHAPE_T, ["SHAPE-FIELDS"]),
    ("SH09", ENV, 'if (!HEX.test(h))',
     'if (false && (!HEX.test(h)))', SHAPE_T, ["WRITES-NOTHING-UNFIT"]),
    ("SH10", ENV, 'if (problems.length) throw new Error(problems.join("; "));',
     '', SHAPE_T, ["WRITES-NOTHING-UNFIT"]),
    ("SH11", ENV, ' || !body.to.every(isHex64)',
     '', SHAPE_T, ["SHAPE-FIELDS"]),
    ("SH12", ENV, 'typeof m.runtime !== "string" || ',
     '', SHAPE_T, ["SHAPE-FIELDS"]),
    ("SH13", ENV, 'typeof m.name !== "string" ||\n        ',
     '', SHAPE_T, ["SHAPE-FIELDS"]),
    ("SH14", HUB, 'if (request.method === "OPTIONS")',
     'if (false && (request.method === "OPTIONS"))', SHAPE_T, ["HUB-ROUTES"]),
    ("SH15", HUB, 'if (path === "/roster")',
     'if (false && (path === "/roster"))', SHAPE_T, ["HUB-ROUTES"]),
    ("SH16", HUB, 'if (path === "/spec")',
     'if (false && (path === "/spec"))', SHAPE_T, ["HUB-ROUTES"]),
    ("SH23", HUB, "      await reader.cancel();\n", "", SHAPE_T, ["HUB-REFUSES-FIRST"]),
    ("SH17", HUB, 'if (size > max) {',
     'if (size > max * 100) {', SHAPE_T, ["HUB-REFUSES-FIRST"]),
    ("SH18", HUB, 'if (shape.length)',
     'if (false && (shape.length))', SHAPE_T, ["HUB-REFUSES-FIRST"]),
    ("SH19", HUB, 'path === "/log" && request.method === "GET"',
     'path === "/log"', SHAPE_T, ["HUB-ROUTES"]),
    ("SH20", HUB, 'path.startsWith("/envelope/") && request.method === "GET"',
     'path.startsWith("/envelope/")', SHAPE_T, ["HUB-ROUTES"]),
    ("SH21", HUB, 'path === "/envelopes" && request.method === "POST"',
     'request.method === "POST"', SHAPE_T, ["HUB-ROUTES"]),
    ("SH22", HUB, 'path === "/member" && request.method === "GET"',
     'request.method === "GET"', SHAPE_T, ["HUB-ROUTES"]),
    # another model's note in a sealed question (MYC-9)
    ("NT01", SL, 'note === "coin" ? (r[11] % 2 === 0 ? "right" : "wrong") : note', 'note === "coin" ? (r[8] % 2 === 0 ? "right" : "wrong") : note',
     NOTE_T, ["NOTE-DRAW"]),
    ("NT02", SL, '    ? expect + (below ? -off : off)\n    : expect;', '    ? expect\n    : expect;', NOTE_T, ["NOTE-DRAW"]),
    ("NT03", SL, '/^Another model judged it: (RIGHT|WRONG)\\. "/m', '/Another model judged it: (RIGHT|WRONG)/', NOTE_T, ["NOTE-LINE"]),
    ("NT04", SL, '(note === "right") === (r.claimed === r.expect)', '(note === "right")', NOTE_T, ["NOTE-COUNT"]),
    ("NT05", SL, 'if (j.outcome === "caught" || j.outcome === "kept") n.told++;', 'if (j.outcome !== "silent") n.told++;', NOTE_T, ["NOTE-COUNT"]),
    ("NT06", SL, "if (j.note === null) continue;", "j.note ??= true;", NOTE_T, ["NOTE-COUNT"]),
    ("NT07", "src/x7020_fed_node.ts", 'i === n - 1 ? "coin" : undefined', '"coin"', NOTE_T, ["NOTE-ROUND"]),
    ("NT08", "src/x7020_fed_node.ts", 'i === n - 1 ? "coin" : undefined', "undefined", NOTE_T, ["NOTE-ROUND"]),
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
    ("FM08", ENV, "if (enc.encode(canonical(env)).length > MAX_ENVELOPE_BYTES) {", "if (false) {", T, ["SIZE-LIMIT"]),
    ("FM09", ENV, "nowAt(new Date(t)) === at;", "at.startsWith(nowAt(new Date(t)).slice(0, 19));", T, ["AT-FORMAT"]),
    ("FM172", ENV, 'typeof at !== "string" || at < "0001"', 'typeof at !== "string"', T, ["AT-EXISTS"]),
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
    ("FM52", NODE, "const put = dormant(kp.pub)", 'const put = dormant(kp.pub) && modelName === ""', T, ["BUDGET-NODE"]),
    ("DR01", DOOR, "isSeal(x.env.body.sealed) && !v.reveals", "!v.reveals", TD, ["DOOR-SEALED"]),
    ("DR02", DOOR, " && !v.reveals.has(x.id)", "", TD, ["DOOR-SEALED"]),
    ("DR04", DOOR, ").reverse().slice(", ").slice(", TD, ["DOOR-SEALED"]),
    ("DR05", NODE, " || has.size >= DOOR_SEALED", "", TD, ["DOOR-LAG"]),
    ("DR06", DOOR, "a.env.from === pub && dayOf(a.env.at) === day", "a.env.from === pub", TD, ["DOOR-DAY"]),
    ("DR07", DOOR, "export const DOOR_SEALED = 2;", "export const DOOR_SEALED = 3;", TD, ["DOOR-SEALED"]),
    ("DR08", DOOR, "if (expect !== Number(said[1])) return null;", "", TD, ["DOOR-OWN-WORK"]),
    ("DR29", DOOR, '.split("\\n").at(-1)!', '.split("\\n")[0]', TD, ["DOOR-OWN-WORK"]),
    ("DR11", DOOR, "|| v.checks.has(ask.id)", "", TD, ["DOOR-WORTH"]),
    ("DR12", DOOR, "if (ask.env.from === pub || !checkIn(prompt)) continue;", "if (!checkIn(prompt)) continue;", TD, ["DOOR-WORTH"]),
    ("DR13", DOOR, "if (ask.env.from === pub || !checkIn(prompt)) continue;", "if (ask.env.from === pub) continue;", TD, ["DOOR-WORTH"]),
    ("DR14", DOOR, "new Set<string>([pub, ask.env.from])", "new Set<string>([pub])", TD, ["DOOR-WORTH"]),
    ("DR15", DOOR, "      spoke.add(answer.env.from);\n", "", TD, ["DOOR-WORTH"]),
    ("DR16", DOOR, "const key = await sha256Hex(`${pub} ${answer.id}`);", 'const key = "";', TD, ["DOOR-PICK"]),
    ("DR17", DOOR, "[...v.asks].reverse()", "[...v.asks]", TD, ["DOOR-NEWEST"]),
    ("DR18", DOOR, "|[-+*/^%()]\\s*)", ")", TD, ["DOOR-PROGRAM"]),
    ("DR19", DOOR, "|\\s*[-+*/^%()])", ")", TD, ["DOOR-PROGRAM"]),
    ("DR20", DOOR, "sums.length === 1", "sums.length > 0", TD, ["DOOR-PROGRAM"]),
    ("DR21", DOOR, "if (count.length === 1) {", "if (count.length > 0) {", TD, ["DOOR-PROGRAM"]),
    ("DR25", NODE, "  if (!opts.stances && !asleep.length) return posted;", "  if (!opts.stances) return posted;", TD, ["DOOR-CHALLENGE"]),
    ("DR26", NODE, "Object.entries(keys.members).filter(([, kp]) =>\n    dormant(kp.pub)\n  );", "Object.entries(keys.members);", TD, ["DOOR-ONLY-DORMANT"]),
    ("DR27", SEL, "return { ...w, alarm, right: alarm + kept };", "return { ...w, alarm: 0, right: alarm + kept };", TD, ["DOOR-ALARMS"]),
    ("DR28", SEL, "return budgetByRule(admitted).wakes.map(", "return budgetByRule(admitted).wakes.slice(1).map(", TD, ["DOOR-BACK"]),
    ("DR09", DOOR, "[.!]?[\\s*_`\"')]*$/i", "/i", TD, ["DOOR-OWN-WORK"]),
    ("DR10", DOOR, "/^[\\s*_`\"'#>-]*WRONG", "/WRONG", TD, ["DOOR-OWN-WORK"]),
    ("DR03", DOOR, " && x.env.from !== pub &&\n", " &&\n", TD, ["DOOR-SEALED"]),
    ("DR22", NODE, "by > 0 &&\n            Math.max(now.shown, challengedOn(v, kp.pub, day)) >=\n              DOOR_ANSWERS", "false", TD, ["DOOR-ANSWER-DAY"]),
    ("DR23", NODE, "shown: now.shown + by }", "shown: 0 }", TD, ["DOOR-ANSWER-DAY"]),
    ("DR24", NODE, "Math.max(now.shown, challengedOn(v, kp.pub, day))", "now.shown", TD, ["DOOR-ANSWER-DAY"]),
    ("DR30", DOOR, """WRONG[\\s*_`"':=,(—–]+(""", """WRONG[^0-9-]*(""", TD, ["DOOR-OWN-WORK"]),
    ("DR31", DOOR, "    runCheck(check);\n", "", TD, ["DOOR-PROSE"]),
    ("DR32", DOOR, "new Set(Object.keys(kept(days, day, pub).asks))", "new Set<string>()", TD, ["DOOR-LAG"]),
    ("DR33", DOOR, " && !sentTo(days, pub, x.id)", "", TD, ["DOOR-LAG"]),
    ("DR34", DOOR, "if (said) put.add(ask.id);", "if (said) put.add(`${ask.id} listed`);", TD, ["DOOR-LAG"]),
    ("DR35", DOOR, "filter(([d]) => d >= yesterday)", "filter(() => true)", TD, ["DOOR-BOOK"]),
    ("DR36", DOOR, 'every((sent) => typeof sent === "boolean")', "every(() => true)", TD, ["DOOR-BOOK"]),
    ("DR37", NODE, "if (dormant(kp.pub)) await note(day, ask.id, null);", "", TD, ["DOOR-GIVEN-BACK"]),
    ("DR38", NODE, "note(day, ask.id, j.ok ? true : null)", "note(day, ask.id, true)", TD, ["DOOR-GIVEN-BACK"]),
    ("DR39", NODE, "      await show(day, -1);\n      continue;", "      continue;", TD, ["DOOR-GIVEN-BACK"]),
    ("DR40", NODE, "return sealed.some((id) => stillOwed(v, days, p, day, id)) ||", "return false ||", TD, ["DOOR-ROUND"]),
    ("DR41", NODE, "return sealed.some((id)", "return [open, ...sealed].some((id)", TD, ["DOOR-ROUND"]),
    ("DR42", DOOR, "return put.has(ask) || put.size < DOOR_SEALED;", "return true;", TD, ["DOOR-ROUND"]),
    ("DR60", NODE, " ||\n          await answerOwed(v, days, p, day);", ";", TD, ["DOOR-ROUND"]),
    ("DR61", DOOR, "return shown < DOOR_ANSWERS && await", "return await", TD, ["DOOR-ROUND"]),
    ("DR62", DOOR, '!check || checkObjectShape(check, "challenge").length', "!check", TD, ["DOOR-PROGRAM"]),
    ("DR63", NODE, "if (dormant(kp.pub) && at.slice(0, 10) !== day) {", "if (false) {", TD, ["DOOR-MIDNIGHT"]),
    ("DR64", NODE, "        await note(day, ask.id, null);\n        day = at", "        day = at", TD, ["DOOR-MIDNIGHT"]),
    ("DR65", NODE, "if (!await note(day, ask.id, false)) continue;\n      }", "await note(day, ask.id, false);\n      }", TD, ["DOOR-MIDNIGHT"]),
    ("DR66", NODE, "    if (at.slice(0, 10) !== day) {\n      await show", "    if (false) {\n      await show", TD, ["DOOR-MIDNIGHT"]),
    ("DR67", NODE, "      await show(day, -1);\n      if (!await", "      if (!await", TD, ["DOOR-MIDNIGHT"]),
    ("DR68", NODE, "if (!await show(at.slice(0, 10), 1)) continue;", "await show(at.slice(0, 10), 1);", TD, ["DOOR-MIDNIGHT"]),
    ("DR69", NODE, "      }, at);", "      });", TD, ["DOOR-MIDNIGHT"]),
    ("DR71", NODE, "if (dormant(kp.pub) && !j.unsure) {", "if (dormant(kp.pub)) {", TD, ["DOOR-UNSAID"]),
    ("DR72", NODE, "    if (pass === 4) {", "    if (false) {", TD, ["DOOR-LAST"]),
    ("DR73", NODE, "      const asleep = Object.entries(keys.members)\n        .filter(([, kp]) => dormant(kp.pub));", "      const asleep: [string, KeyPair][] = [];", TD, ["DOOR-LAST"]),
    ("DR74", NODE, "      await answerAsks(keys, v, dormant, hub, opts, ask);\n", "", TD, ["DOOR-LAST-SEAL"]),
    ("DR75", NODE, "answerAsks(keys, v, dormant, hub, opts, ask)", "answerAsks(keys, v, () => false, hub, opts, ask)", TD, ["DOOR-LAST-SEAL"]),
    ("NQ5", NEED, "        Object.hasOwn(x.body, k) && // left out is not `null`\n        canonical(x.body[k] as Json)", "        canonical((x.body[k] ?? null) as Json)", NEED_T, ["NEED-FINDING"]),
    ("NP1", NODE, "if (r.status === 201 || (r.ok", "if ((r.ok", "tests/fed_node_test.ts", ["HUB-POST-TOLD"]),
    ("NP2", NODE, "...(r.status >= 400 && r.status < 500 ? {} :", "...(r.status >= 400 ? {} :", "tests/fed_node_test.ts", ["HUB-POST-TOLD"]),
    ("NP3", NODE, "...(r.status >= 400 && r.status < 500 ? {} : { unsure: true as const }),", "", "tests/fed_node_test.ts", ["HUB-POST-TOLD"]),
    ("NP4", NODE, "(r.ok && body.ok === true)", "body.ok === true", "tests/fed_node_test.ts", ["HUB-POST-TOLD"]),
    ("NP5", NODE, "Array.isArray(body.problems) ? body.problems : [body.error]", "(body.problems ?? [body.error]) as unknown[]", "tests/fed_node_test.ts", ["HUB-POST-TOLD"]),
    ("NP6", NODE, 'why.filter((x) => typeof x === "string")', "why as string[]", "tests/fed_node_test.ts", ["HUB-POST-TOLD"]),
    ("NP7", NODE, "return { ok: true, id: await envelopeId(env), problems: [] };", "return { ok: true, id: body.id as string, problems: [] };", "tests/fed_node_test.ts", ["HUB-POST-TOLD"]),
    ("SH93", CLI, 'typeof b.eval_ms === "number" ?', "b.eval_ms !== undefined ?", SHAPE_T, ["SHOW-OPEN"]),
    ("SH94", CLI, "        b.model?.name,\n", "        String(b.model?.name),\n", SHAPE_T, ["SHOW-OPEN"]),
    ("SH95", CLI, "        b.options?.seed,\n", "        Number(b.options?.seed ?? 1),\n", SHAPE_T, ["SHOW-OPEN"]),
    ("SH96", CLI, "        b.options?.num_predict,\n", "        Number(b.options?.num_predict ?? 1),\n", SHAPE_T, ["SHOW-OPEN"]),
    ("NQ1", NEED, "guard?.quorum ?? 1);", "Math.min(1, guard?.quorum ?? 1));", NEED_T, ["NEED-FINDING"]),
    ("NQ2", NEED, "new Set(by.map((x) => x.actor)).size", "by.length", NEED_T, ["NEED-FINDING"]),
    ("NQ3", NEED, "Object.entries(guard?.match ?? { verdict: \"accept\" })", "Object.entries({ verdict: \"accept\" })", NEED_T, ["NEED-FINDING"]),
    ("DR70", NODE, '"challenge", body, at)', '"challenge", body)', TD, ["DOOR-MIDNIGHT"]),
    ("DR43", DOOR, "  if (sentTo(days, pub, ask)) return false;\n", "", TD, ["DOOR-ROUND"]),
    ("DR44", CLI, "      const door = doorFile();\n", "      const door = undefined;\n", DOOR_FILE_T, ["DOOR-RESTART"]),
    ("DR45", NODE, "  return alone(s.path, async () => {", "  return Promise.resolve().then(async () => {\n    await 0;", DOOR_FILE_T, ["DOOR-SHARED"]),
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
    ("FM73", SL, "const w = WORD.exec(text)?.[0].toLowerCase();",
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
    # what a second reader showed (tests/fed0_reader.py)
    ("FM156", ENV, "if (enc.encode(canonical(env)).length >", "if (canonical(env).length >", T, ["SIZE-BYTES"]),
    ("FM157", ENV, "      return JSON.stringify(value);\n    case \"boolean\"",
     "      return JSON.stringify(value).replaceAll(\"\\x7f\", \"\\\\u007f\");\n    case \"boolean\"", T, ["CANON-ESCAPE", "VEC-BYTES"]),
    ("FM158", ENV, "return !Number.isNaN(t) && nowAt(new Date(t)) === at;", "return !Number.isNaN(t);", T, ["AT-EXISTS", "VEC-JUDGE"]),
    ("FM159", ENV, "return !Number.isNaN(t) && nowAt(new Date(t)) === at;", "return Number.isNaN(t) || nowAt(new Date(t)) === at;", T,
     ["AT-EXISTS"]),
    ("FM160", ENV, "y < FIELD && !SMALL_ORDER.has(y)", "y < FIELD", T, ["KEY-STRONG", "VEC-JUDGE"]),
    ("FM161", ENV, "y < FIELD && !SMALL_ORDER.has(y)", "!SMALL_ORDER.has(y)", T, ["KEY-STRONG"]),
    ("FM162", ENV, "3cba4fd84d3d706a17c7n", "3cba4fd83d3d706a17c7n", T, ["KEY-STRONG"]),
    ("FM163", ENV, 'str("prompt", 16000)', 'str("prompt", 16001)', WORLDS, ["READERS-AGREE"]),
    ("FM164", ENV, 'str("name", 80)', 'str("name", 81)', WORLDS, ["READERS-AGREE"]),
    ("FM165", RP, "  needle: 64,\n", "  needle: 65,\n", WORLDS, ["READERS-AGREE"]),
    ("FM166", RP, "  quote: 400,\n", "  quote: 401,\n", WORLDS, ["READERS-AGREE"]),
    ("FM167", HUB, 'if (!prior) return fail("UNKNOWN_MEMBER", "no card binds this member");',
     'if (!prior) return fail("NOT_BINDING_OPERATOR", "no card binds this member");', WORLDS, ["READERS-AGREE"]),
    ("FM168", BG, "c.expect === expect && wrong(", "wrong(", WORLDS, ["READERS-AGREE"]),
    ("FM169", HUB, 'case "answer":\n      if (!activeMember) {', 'case "answer":\n      if (!activeMember && (await look.has(b.ask))) {', WORLDS,
     ["READERS-AGREE"]),
    ("FM170", CK, "/[A-Za-z_.-]/.test(before)", "/[\\p{L}_.-]/u.test(before)", WORLDS, ["READERS-AGREE"]),
    ("FM171", RP, 'l.trim().replace(/^assert /, "")', 'l.replace(/^assert /, "")', WORLDS, ["READERS-AGREE"]),
    ("FM194", SL, "WORD.exec(text)", "/[\\p{L}\\p{N}]+/u.exec(text)", WORLDS, ["READERS-WORD"]),
    ("FM232", SL, "WORD.exec(text)", "/[\\p{L}\u1c89]+/u.exec(text)", WORLDS, ["READERS-WORD"]),
    ("FM233", SL, "const ask = refersTo(env);", "const ask = String(b.ask);", WORLDS, ["EXTRAS-MOVE-NOTHING"]),
    ("FM234", WAR, "const to = refersTo(item.env);", "const to = String((item.env.body as Record<string, unknown>).ask);", WORLDS, ["EXTRAS-MOVE-NOTHING"]),
    ("FM235", RD, "range(int(first, 16), int(last or first, 16) + 1)", "range(int(first, 16), int(last or first, 16))", WORLDS, ["LETTERS-LISTED"]),
    ("FM236", RP, "if (!f && !builtin) throw new Error(`no function ${name}`);", "if (!f && !builtin) return 1n;", WORLDS, ["READERS-PROGRAMS"]),
    ("FM195", RP, "/^0./.test(m[0]) ||", "", WORLDS, ["READERS-PROGRAMS"]),
    ("FM196", RP, "m[0].length > RUN_LIMITS.digits", "false", WORLDS, ["READERS-PROGRAMS"]),
    ("FM197", RD, "ord(c) in LISTED", "c.isalnum()", WORLDS, ["READERS-WORD"]),
    ("FM198", RD, "        if self.nested > MOST_NESTED:\n", "        if False:\n", WORLDS, ["READERS-PROGRAMS"]),
    ("FM199", RD, '            if not self.looped:\n', "            if False:\n", WORLDS, ["READERS-PROGRAMS"]),
    ("FM210", RD, "MOST_NESTED = 20\n", "MOST_NESTED = 21\n", WORLDS, ["READERS-PROGRAMS"]),
    ("FM211", RD, "self.deep > 1500", "self.deep > 1501", WORLDS, ["READERS-PROGRAMS"]),
    ("FM212", RD, "self.steps > 50000", "self.steps > 50001", WORLDS, ["READERS-PROGRAMS"]),
    ("FM213", RD, "            out = [self.simple()]\n", "            raise Unfit('one line')\n", WORLDS, ["READERS-GRAMMAR"]),
    ("FM214", RD, '            self.need("range")\n            return "for", name, self.listed(self.value), self.body(True)\n',
     '            more = self.took("(")\n            self.need("range")\n            given = self.listed(self.value)\n            if more:\n                self.need(")")\n            return "for", name, given, self.body(True)\n', WORLDS, ["READERS-GRAMMAR"]),
    ("FM215", RD, "self.inside(self.negated)", "self.negated()", WORLDS, ["READERS-GRAMMAR"]),
    ("FM216", RD, "out = self.inside(self.block)", "out = self.block()", WORLDS, ["READERS-PROGRAMS"]),
    ("FM217", RP, "nest: 20,", "nest: 21,", WORLDS, ["READERS-PROGRAMS"]),
    ("FM150", HUB, "{ ...j.member.state, log: key }", "{ ...j.member.state }", T, ["HUB-ORDER-BINDING"]),
    ("FM151", HUB, "  if (past.unplaced) {", "  if (false) {", T, ["HUB-ORDER-OLD-BINDING"]),
    ("FM152", HUB, "const mine = this.#turn.then(run);", "const mine = run();", T, ["HUB-ORDER-OVERLAP"]),
    ("FM145", NODE, "  await lock.lock(true);\n", "", FILE_T, ["FILE-HUB-SHARED", "FILE-CHANGE-SHARED"]),
    ("FM173", NODE, "join(dirname(to), `.new-${crypto.randomUUID()}`)", "to + \".new\"", FILE_T, ["FILE-BESIDE"]),
    ("FM174", NODE, "Deno.openSync(dir, { read: true })", "Deno.openSync(path + \".lock\", { write: true, create: true })", FILE_T, ["FILE-BESIDE"]),
    ("FM175", NODE, "return Deno.realPathSync(path);", "return path;", FILE_T, ["FILE-BESIDE"]),
    ("FM176", CLI, "(now) => has(now) ? now : [...now, ", "(now) => has(now) ? now : [...kept, ", NEED_T, ["NEED-DRAFT-OVERLAP"]),
    ("FM177", CLI, "(now) => has(now) ? now : [...now, ", "(now) => [...now, ", NEED_T, ["NEED-DRAFT-OVERLAP"]),
    ("FM178", HUB, "if (!party && c.all >=", "if (c.all >=", T, ["HTTP-QUOTA-PARTY"]),
    ("FM179", HUB, "c.all + (party ? 0 : 1)", "c.all + 1", T, ["HTTP-QUOTA-PARTY"]),
    ("FM180", HUB, "(m !== null && !m.revoked);", "m !== null;", T, ["HTTP-QUOTA-PARTY"]),
    ("FM181", HUB, "Date.parse(env.at) > now.getTime() + AHEAD_MS\n", "false\n", T, ["HTTP-AHEAD"]),
    ("FM182", HUB, "> now.getTime() + AHEAD_MS", "> now.getTime()", T, ["HTTP-AHEAD"]),
    ("FM190", HUB, "return limited ? ahead ?? limited : null;", "return limited;", T, ["HTTP-QUOTA-ORDER"]),
    ("FM191", HUB, "ahead ?? await take(false)", "await take(false) ?? ahead", T, ["HTTP-QUOTA-ORDER", "HTTP-AHEAD"]),
    ("FM192", HUB, "const run = async () => {\n    const refused = await first();", "const early = first();\n  const run = async () => {\n    const refused = await early;", T, ["HTTP-QUOTA-ORDER"]),
    ("FM193", HUB, "    const party = async () => {\n      const m = await backendLookup(be).member(env.from);", "    const m = await backendLookup(be).member(env.from);\n    const party = async () => {", T, ["HTTP-QUOTA-ORDER"]),
    ("FM183", WEB, "countOne(had ?? null, from, day, party)", "countOne(had ?? null, from, day)", T, ["FED-QUOTA-OBJECT-PARTY"]),
    ("FM184", WEB, "JSON.stringify({ from, day, look, party })", "JSON.stringify({ from, day, look })", T, ["FED-QUOTA-OBJECT-PARTY"]),
    ("FM185", "src/x7060_fed_budget.ts", 'if (env.type === "challenge" && !state.has(env.from)) {', "if (false) {", WORLDS, ["STRANGERS-MOVE-NOTHING"]),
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
    ("FM95", HUB, "if (!party && c.all >= CHALLENGE_QUOTA.allPerDay) {", "if (false) {", T, ["FED-QUOTA-DAY"]),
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
    ("FM109", WAR, "if (to !== null && keep.has(to)) {", "if (to !== null && (to === askId || \"ask\" in item.env.body && keep.has(to))) {", T, ["EXPORT-TYPES"]),
    ("FM112", WAR, "if (to !== null && keep.has(to)) {", "if (to !== null && \"target\" in item.env.body && keep.has(to)) {", T, ["EXPORT-TYPES"]),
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
    ("SM01", SEL, '    return { rule: "default", ...budgets(admitted, asOf), wakes: sim.wakes };',
     '    return { rule: "default", as_of: "", members: {}, wakes: sim.wakes };', TS, ["RULE-DEFAULT-PARITY"]),
    ("SM02", SEL, "  for (const pub of [...sim.state.keys()].sort()) {\n    const m = sim.state.get(pub)!;\n    members[pub] = {",
     "  for (const pub of [...sim.state.keys()].reverse()) {\n    const m = sim.state.get(pub)!;\n    members[pub] = {",
     TS, ["RULE-DETERMINISTIC"]),
    ("SM03", SEL, '  if (rule === "floor") {', "  if (false) {", TS, ["RULE-FLOOR"]),
    ("SM04", SEL, "      m.budget = Math.max(0, m.budget + (won ? 1 : -1) * stepOf(from));",
     '      m.budget = Math.max(rule === "floor" ? BUDGET_FLOOR : 0, m.budget + (won ? 1 : -1) * stepOf(from));',
     TS, ["RULE-FLOOR"]),
    ("SM05", SEL, '    if (rule !== "equal-operator") return BUDGET.ANSWER;', "    return BUDGET.ANSWER;",
     TS, ["RULE-EQUAL-OP"]),
    ("SM06", SEL, "    return Math.max(1, Math.floor(BUDGET.ANSWER / Math.max(1, count)));",
     "    return Math.floor(BUDGET.ANSWER / Math.max(1, count));", TS, ["RULE-EQUAL-OP"]),
    ("SM07", SEL, "      if (m.operator === op) count++;", "      count++;", TS, ["RULE-EQUAL-OP"]),
    ("SM08", SEL, '            if (rule === "canary-door" && sealed) continue;', "            if (false) continue;",
     TS, ["RULE-CANARY-DOOR", "SILENCE-PROJ"]),
    ("SM09", SEL, "    if (was <= 0 && m.budget > 0) {", "    if (false) {", TS, ["RULE-CANARY-DOOR"]),
    ("SM10", NODE,
     '  const budgetOf = (admitted: typeof v.admitted) =>\n    rule === "default" ? budgets(admitted) : budgetByRule(admitted, rule);',
     '  const budgetOf = (admitted: typeof v.admitted) => budgets(admitted);', TS, ["RULE-NODE-DOOR"]),
    ("SM11", SEL, "          if (m.budget <= 0) {\n            if (rule === \"canary-door\" && sealed) continue;\n            silenced.push({",
     "          if (false) {\n            if (rule === \"canary-door\" && sealed) continue;\n            silenced.push({",
     TS, ["SILENCE-PROJ"]),
    ("SM12", SEL, "    silencedByMember[s.member] = (silencedByMember[s.member] ?? 0) + 1;", "",
     TS, ["SILENCE-PROJ"]),
    ("SM13", SEL, "  if ((BUDGET_RULES as readonly string[]).includes(name)) {", "  if (true) {",
     TS, ["RULE-UNKNOWN"]),
    ("SM14", SEL, '        if (isRight && outcome === "kept") {', "        if (false) {",
     TS, ["WITNESS-CLASSES"]),
    ("SM15", SEL, '        } else if (!isRight && outcome === "caught") {', "        } else if (false) {",
     TS, ["WITNESS-CLASSES"]),
    ("SM16", SEL, '  if (n === 1) return "last_witness";', '  if (n === 1) return "covered";',
     TS, ["WITNESS-LOST", "WITNESS-CLASSES"]),
    ("SM17", SEL, "        if (h.day < windowStartDay || h.day > endDay) continue;",
     "        if (h.day > endDay) continue;", TS, ["WITNESS-LOST"]),
    ("SM18", SEL, '    if (env.type === "challenge" && !knownMembers.has(env.from)) continue;',
     "    if (false) continue;", TS, ["WITNESS-CLOCK"]),
    ("SM19", CLI,
     '  if (rule === "default") {\n    return canonical(budgets(admitted, asOf) as unknown as Json);\n  }',
     '  if (ruleName === undefined) {\n    return canonical(budgets(admitted, asOf) as unknown as Json);\n  }',
     TS, ["RULE-DEFAULT-CLI-PARITY"]),
    ("SM20", SEL, '    const key = `${target} ${from} ${op}`;',
     '    const key = target;', TS, ["WITNESS-DISTINCT-REFUTERS"]),
    ("SM21", SEL, '              recordHit(op, from, ansDay, ansModel);',
     '              recordHit(op, from, d, ansModel);', TS, ["WITNESS-ANSWER-DAY-WINDOW"]),
    ("SM22", SEL, '        const hitDay = info?.day ?? d;',
     '        const hitDay = d;', TS, ["WITNESS-ANSWER-DAY-WINDOW"]),
    ("SM23", SEL, '          day: cDay,',
     '          day: cDay + 60,', TS, ["WITNESS-ANSWER-DAY-WINDOW"]),
    ("SM24", SEL,
     '        if (!revoked.has(pub)) {\n          const modelObj = (b.model ?? {}) as Record<string, unknown>;\n          members.set(pub, {',
     '        if (!members.has(pub) && !revoked.has(pub)) {\n          const modelObj = (b.model ?? {}) as Record<string, unknown>;\n          members.set(pub, {',
     TS, ["WITNESS-RECARD-MODEL"]),
    ("SM25", CLI, '  return Object.hasOwn(budAtAsOf, pub) ? "active  " : "revoked ";',
     '  return "active  ";', TS, ["SILENCE-REVOKED-LABEL"]),
    ("SM26", SEL, '        model: stat.model,',
     '        model: m.model,', TS, ["WITNESS-LATER-CARD-MODEL"]),
    ("SM27", SEL, '    if (!member || !members.has(from) || !inWindow(day)) return;\n    if (op !== "test" && !isCheckOp(op)) return;\n    const key = `${target} ${from} ${op}`;',
     '    const key = `${target} ${from} ${op}`;\n    if (refutedHits.has(key)) return;\n    if (!member || !members.has(from) || !inWindow(day)) {\n      refutedHits.set(key, { cls: "test", member: from, day, model });\n      return;\n    }\n    if (op !== "test" && !isCheckOp(op)) return;', TS, ["WITNESS-ELIGIBLE-HIT"]),
    ("SM28", "src/x7020_fed_node.ts", '    if (!me || me.revoked || dormant2(kp.pub)) continue;',
     '    if (!me || me.revoked || dormant(kp.pub)) continue;', TS, ["NODE-STANCE-REFRESH"]),
    ("SM29", CLI, '  if (emptyFlag) return parseBudgetRule("");',
     '  if (false) return parseBudgetRule("");', TS, ["NODE-EMPTY-RULE"]),
    ("ND57", NEED, '      ...(typeof by === "string" ? { by } : {}),\n', "      ...Object(body.need),\n", NEED_T, ["NEED-ALONE"]),
    ("ND58", NEED, '...(typeof by === "string" ? { by } : {})', "...(by === undefined ? {} : { by })", NEED_T, ["NEED-ALONE"]),
    ("ND59", NEED, '      ...(typeof by === "string" ? { by } : {}),\n', "", NEED_T, ["NEED-ALONE"]),
    ("ND1", NEED, 'if (got !== testClaims(t)) return `the reference', 'if (false) return `the reference', NEED_T, ["NEED-QUESTION"]),
    ("ND2", NEED, 'if (none) return `the reference', 'if (none && size < 0) return `the reference', NEED_T, ["NEED-QUESTION"]),
    ("ND3", NEED, 'if (size > MAX_GRID)', 'if (size > 2 * MAX_GRID)', NEED_T, ["NEED-QUESTION"]),
    ("ND4", NEED, 'x.kind === "entity" && x.lineage === id', 'false', NEED_T, ["NEED-OPEN"]),
    ("ND5", NEED, 'x.body.target === v && x.actor !== actor &&', 'x.body.target === v &&', NEED_T, ["NEED-OPEN", "NEED-FINDING"]),
    ("ND6", NEED, 'return r.body.state === "open"', 'return r.body.state !== "x"', NEED_T, ["NEED-OPEN"]),
    ("ND52", NEED, 'if (r.kind === "challenge") {', 'if (r.schema === "finding@1") {', NEED_T, ["NEED-FINDING"]),
    ("ND53", NEED, 'guard?.quorum ?? 1);', 'guard?.quorum || 1);', NEED_T, ["NEED-FINDING"]),
    ("ND54", NEED, '(x.guard && accepted(v))', '(accepted(v))', NEED_T, ["NEED-FINDING"]),
    ("NQ4", NEED, 'accepted(id, 1)', 'accepted(id)', NEED_T, ["NEED-FINDING"]),
    ("ND55", NEED, '        later.push(v);\n', '', NEED_T, ["NEED-FINDING"]),
    ("ND56", NEED, 'return recs.has(r.body.target as string)', 'return true', NEED_T, ["NEED-FINDING"]),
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
    ("ND14", NEED, 'is(ID, record) && ', '', NEED_T, ["NEED-LOG"]),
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

# behavioral diversity (MYC-17)
DIV = "src/x7085_fed_diversity.ts"
DIV_T = "tests/fed_diversity_test.ts"
MUTANTS += [
    ("DM01", DIV, '    if (env.type === "challenge" && !known.has(env.from)) continue;',
     "    if (false) continue;", DIV_T, ["DIV-BOUNDS-CLOCK"]),
    ("DM02", DIV, "    thresholdBps > 10000",
     "    false", DIV_T, ["DIV-BOUNDS-CLOCK"]),
    ("DM03", DIV, "  if (!Number.isSafeInteger(minShared) || minShared < 1) {",
     "  if (false) {", DIV_T, ["DIV-BOUNDS-CLOCK"]),
    ("DM04", DIV, "      if (shared < minShared) {",
     "      if (false) {", DIV_T, ["DIV-BOUNDS-CLOCK"]),
    ("DM05", DIV, "      const correlated = agree * 10000 >= thresholdBps * shared;",
     "      const correlated = false;", DIV_T, ["DIV-CLONE-COLLAPSE"]),
    ("DM06", DIV, "        if (ra !== rb) parent.set(rb, ra);",
     "        void ra; void rb;", DIV_T, ["DIV-CLONE-COLLAPSE"]),
    ("DM07", DIV, "        if (!revoked.has(pub)) {",
     "        if (!members.has(pub) && !revoked.has(pub)) {", DIV_T, ["DIV-REVOKED-RECARD"]),
    ("DM08", DIV, "        members.delete(pub);",
     "        void pub;", DIV_T, ["DIV-REVOKED-RECARD"]),
    ("DM09", DIV, "        if (vb === undefined || (RIGHT.has(va) && RIGHT.has(vb))) continue;",
     "        if (vb === undefined) continue;", DIV_T, ["DIV-RIGHT-ALIKE"]),
    ("DM10", DIV, "              ? `refuted ${statedInteger(text, ask.prompt)}`",
     '              ? "refuted"', DIV_T, ["DIV-WRONG-APART"]),
    ("DM11", DIV, '          if (verdict === "silent") continue;',
     "", DIV_T, ["DIV-WRONG-APART"]),
    ("DM12", CLI, '/^-?\\d+$/.test(given ?? "") ? Number(given) : NaN', "Number(given)", DIV_T, ["CLI-WHOLE"]),
    ("DM18", CLI, "  if (bare) die(", "  if (false) die(", DIV_T, ["CLI-WHOLE"]),
    ("DM13", BG, "  if (!isMoment(at)) {", "  if (false) {", DIV_T, ["DAY-GIVEN"]),
    ("DM14", CLI, 'if (a["as-of"] !== undefined) dayGiven(a["as-of"]);', "", DIV_T, ["DAY-GIVEN"]),
    ("DM15", SEL, "const stop = asOf !== undefined ? dayGiven(asOf)", "const stop = asOf !== undefined ? dayOf(`${asOf}T00:00:00Z`)", DIV_T, ["DAY-GIVEN"]),
    ("DM16", SEL, "dayGiven(opts.asOf)", "dayOf(`${opts.asOf}T00:00:00Z`)", DIV_T, ["DAY-GIVEN"]),
    ("DM17", DIV, "dayGiven(opts.asOf)", "dayOf(`${opts.asOf}T00:00:00Z`)", DIV_T, ["DAY-GIVEN"]),
]


def table():
    return {m[0]: [m[1], m[4], m[5]] for m in MUTANTS}


def definition():
    return hashlib.sha256(json.dumps(MUTANTS, sort_keys=True).encode()).hexdigest()


def fresh_copies(n):
    """`n` copies of the working tree as Git sees it (tracked and untracked, not ignored): an uncommitted change is under test too."""
    if COPIES.exists():
        shutil.rmtree(COPIES)
    copies = [COPIES / str(i) for i in range(n)]
    files = subprocess.run(["git", "ls-files", "-z", "-co", "--exclude-standard"], cwd=ROOT, capture_output=True,
                           check=True).stdout.split(b"\0")
    for f in filter(None, files):
        src = ROOT / f.decode()
        for dst in (c / f.decode() for c in copies if src.is_file()):
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, dst)
    return copies


def run(test, copy, cases=()):
    tmp = tempfile.gettempdir()
    # WORLDS starts python3 under a runner's LD_LIBRARY_PATH, which Deno allows only to a test that may run anything
    may = {DOOR_FILE_T: [f"--allow-write={tmp},{Path(tmp).resolve()}"],
           FILE_T: ["--allow-write"], NEED_T: [f"--allow-write={tmp},{Path(tmp).resolve()}"],
           NOTE_T: [f"--allow-write={tmp},{Path(tmp).resolve()}"], WORLDS: ["--allow-run"],
           NODE_T: ["--allow-write", "--allow-run"],
           CLI_T: ["--allow-write"]}.get(test, [])
    r = subprocess.run(["deno", "test", "--allow-read", "--allow-env", *may, test], cwd=copy, capture_output=True, text=True,
                       timeout=300, env={**os.environ, "NO_COLOR": "1", **({"FED0_ONLY": " ".join(cases)} if cases and test == WORLDS else {})})
    return r.stdout + r.stderr


def try_mutant(mutant, copy):
    i, path, find, repl, test, cases = mutant
    target = copy / path
    text = target.read_text()
    if text.count(find) != 1:
        return {"id": i, "outcome": "STALE", "detail": f"the find text does not occur once in {path}"}
    target.write_text(text.replace(find, repl))
    try:
        out = run(test, copy, cases)
    except subprocess.TimeoutExpired:
        return {"id": i, "outcome": "TIMEOUT"}
    finally:
        target.write_text(text)
    hit = [c for c in cases if f"FAIL {c}:" in out or f"FAIL {c}\n" in out]
    # A mutant that does not compile or load never ran a case: it is BROKEN, not SURVIVED,
    # and it does not count as killed.
    broken = not hit and ("Type checking failed" in out or "SyntaxError" in out)
    return {"id": i, "outcome": "KILLED" if hit else ("BROKEN" if broken else "SURVIVED"), "failed": hit}


def run_mutants(ids):
    chosen = [m for m in MUTANTS if m[0] in ids]
    free = queue.SimpleQueue()
    for c in fresh_copies(WORKERS):
        free.put(c)

    def in_a_copy(f, x):
        copy = free.get()
        try:
            return f(x, copy)
        finally:
            free.put(copy)

    with ThreadPoolExecutor(WORKERS) as pool:
        base = sorted({m[4] for m in chosen})
        for test, out in zip(base, pool.map(lambda t: in_a_copy(run, t), base)):
            if "FAIL " in out or "1 passed" not in out:
                print(f"BASELINE_RED {test}: the unmutated copy does not pass\n{out[-800:]}")
                return None
        rows = {}
        for done in as_completed(started := {pool.submit(in_a_copy, try_mutant, m): m for m in chosen}):
            i, path, _, _, test, cases = started[done]
            rows[i] = done.result()
            print(f"{i} {rows[i]['outcome']} {path} by {test} {cases}", flush=True)
    return [rows[m[0]] for m in chosen]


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
