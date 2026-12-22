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
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
COPY = ROOT / "build" / "mutants"
T = "tests/fed0_test.ts"
ENV, HUB, WAR = "src/x7000_fed_envelope.ts", "src/x7010_fed_hub.ts", "src/x7040_fed_warrant.ts"
RP = "src/x7040_fed_replayer.ts"
CK, BG = "src/x7050_fed_check.ts", "src/x7060_fed_budget.ts"
SEL = "src/x7070_fed_selection.ts"
TS = "tests/fed_selection_test.ts"
DOOR, TD = "src/x7075_fed_door.ts", "tests/fed_door_test.ts"
SL = "src/x7055_fed_seal.ts"
NODE = "src/x7020_fed_node.ts"
CLI = "src/x7030_fed_cli.ts"
WEB = "sites/myc.md/worker.ts"

# (id, file, find, replace, test, cases)
MUTANTS = [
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
    ("FM52", NODE, "const put = dormant(kp.pub)", 'const put = dormant(kp.pub) && modelName === ""', T, ["BUDGET-NODE"]),
    ("DM01", DOOR, "isSeal(x.env.body.sealed) && !v.reveals", "!v.reveals", TD, ["DOOR-SEALED"]),
    ("DM02", DOOR, " && !v.reveals.has(x.id)", "", TD, ["DOOR-SEALED"]),
    ("DM03", DOOR, " && x.env.from !== pub\n", "\n", TD, ["DOOR-SEALED"]),
    ("DM04", DOOR, ").reverse().slice(", ").slice(", TD, ["DOOR-SEALED"]),
    ("DM05", DOOR, "Math.max(0, left)", "Math.max(0, DOOR_SEALED)", TD, ["DOOR-DAY"]),
    ("DM06", DOOR, "a.env.from === pub && dayOf(a.env.at) === day", "a.env.from === pub", TD, ["DOOR-DAY"]),
    ("DM07", DOOR, "export const DOOR_SEALED = 2;", "export const DOOR_SEALED = 3;", TD, ["DOOR-SEALED"]),
    ("DM08", DOOR, "if (expect !== Number(said[1])) return null;", "", TD, ["DOOR-OWN-WORK"]),
    ("DM09", DOOR, "(?![\\w.,]\\d|\\w)/i", "/i", TD, ["DOOR-OWN-WORK"]),
    ("DM10", DOOR, "/^[^A-Za-z0-9]*WRONG", "/WRONG", TD, ["DOOR-OWN-WORK"]),
    ("DM29", DOOR, '.split("\\n").at(-1)!', '.split("\\n")[0]', TD, ["DOOR-OWN-WORK"]),
    ("DM11", DOOR, "|| v.checks.has(ask.id)", "", TD, ["DOOR-WORTH"]),
    ("DM12", DOOR, "if (ask.env.from === pub || !checkIn(prompt)) continue;", "if (!checkIn(prompt)) continue;", TD, ["DOOR-WORTH"]),
    ("DM13", DOOR, "if (ask.env.from === pub || !checkIn(prompt)) continue;", "if (ask.env.from === pub) continue;", TD, ["DOOR-WORTH"]),
    ("DM14", DOOR, "new Set<string>([pub, ask.env.from])", "new Set<string>([pub])", TD, ["DOOR-WORTH"]),
    ("DM15", DOOR, "      spoke.add(answer.env.from);\n", "", TD, ["DOOR-WORTH"]),
    ("DM16", DOOR, "const key = await sha256Hex(`${pub} ${answer.id}`);", 'const key = "";', TD, ["DOOR-PICK"]),
    ("DM17", DOOR, "[...v.asks].reverse()", "[...v.asks]", TD, ["DOOR-NEWEST"]),
    ("DM18", DOOR, "|[-+*/^%()]\\s*)", ")", TD, ["DOOR-PROGRAM"]),
    ("DM19", DOOR, "|\\s*[-+*/^%()])", ")", TD, ["DOOR-PROGRAM"]),
    ("DM20", DOOR, "sums.length === 1", "sums.length > 0", TD, ["DOOR-PROGRAM"]),
    ("DM21", DOOR, "if (count.length === 1) {", "if (count.length > 0) {", TD, ["DOOR-PROGRAM"]),
    ("DM22", NODE, "|| used >= DOOR_ANSWERS) continue;", ") continue;", TD, ["DOOR-ANSWER-DAY"]),
    ("DM23", NODE, "    shown.set(key, used + 1);\n", "", TD, ["DOOR-ANSWER-DAY"]),
    ("DM24", NODE, "      challengedOn(v2, kp.pub, day),\n", "      0,\n", TD, ["DOOR-ANSWER-DAY"]),
    ("DM25", NODE, "  if (!opts.stances && !asleep.length) return posted;", "  if (!opts.stances) return posted;", TD, ["DOOR-CHALLENGE"]),
    ("DM26", NODE, "Object.entries(keys.members).filter(([, kp]) =>\n    dormant(kp.pub)\n  );", "Object.entries(keys.members);", TD, ["DOOR-ONLY-DORMANT"]),
    ("DM27", SEL, "return { ...w, alarm, right: alarm + kept };", "return { ...w, alarm: 0, right: alarm + kept };", TD, ["DOOR-ALARMS"]),
    ("DM28", SEL, "return budgetByRule(admitted).wakes.map(", "return budgetByRule(admitted).wakes.slice(1).map(", TD, ["DOOR-BACK"]),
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
     '  const bud = rule === "default"\n    ? budgets(v.admitted)\n    : budgetByRule(v.admitted, rule);',
     '  const bud = budgets(v.admitted);', TS, ["RULE-NODE-DOOR"]),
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
    ("SM21", SEL, '              recordHit(op, from, ansDay);',
     '              recordHit(op, from, d);', TS, ["WITNESS-ANSWER-DAY-WINDOW"]),
    ("SM22", SEL, '        const hitDay = ansDays?.get(from) ?? d;',
     '        const hitDay = d;', TS, ["WITNESS-ANSWER-DAY-WINDOW"]),
    ("SM23", SEL, '          day: cDay,',
     '          day: cDay + 60,', TS, ["WITNESS-ANSWER-DAY-WINDOW"]),
    ("SM24", SEL,
     '        if (!revoked.has(pub)) {\n          const modelObj = (b.model ?? {}) as Record<string, unknown>;\n          members.set(pub, {',
     '        if (!members.has(pub) && !revoked.has(pub)) {\n          const modelObj = (b.model ?? {}) as Record<string, unknown>;\n          members.set(pub, {',
     TS, ["WITNESS-RECARD-MODEL"]),
    ("SM25", CLI, '  return Object.hasOwn(budAtAsOf, pub) ? "active  " : "revoked ";',
     '  return "active  ";', TS, ["SILENCE-REVOKED-LABEL"]),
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
    r = subprocess.run(["deno", "test", "--allow-read", "--allow-env", test], cwd=COPY, capture_output=True, text=True,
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
