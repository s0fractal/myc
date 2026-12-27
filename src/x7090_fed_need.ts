// myc/src/x7090_fed_need.ts — questions from need (MYC-14): an ask that names
// the record it serves, and its answers read back beside that record.
//
//   body.need = { repository, record, question, by? }
//
// The question puts the words of an open record to the members and asks each
// for the function those words describe, over whole numbers. Every answer that
// is a program is then run, by the replayer of SPEC §5.4, over a grid of
// inputs beside a reference. Where members part from it, and above all where
// several part in the same way, the words may be read in two ways.
//
// `question` is the SHA-256 of the question's file, which holds the reference
// and the grid: they were fixed before anyone answered, and the ask does not
// show them. The words come from the public store of the repository, read
// without credentials, so text of a private store cannot be sent by this path.
//
// `need` is an extra signed field (SPEC §4): no hub and no budget reads it.

import { canonical, type Json, sha256Hex } from "./x7000_fed_envelope.ts";
import type { View } from "./x7020_fed_node.ts";
import { programOf, runTest, TEST, testClaims } from "./x7040_fed_replayer.ts";

const REPOSITORY = /^[A-Za-z0-9_.-]{1,60}\/[A-Za-z0-9_.-]{1,60}$/;
const ID = /^[0-9a-f]{64}$/;
const NAME = /^[a-z][a-z0-9_]{0,30}$/;
/** Inputs a question may be read at. */
export const MAX_GRID = 4000;

/** A rule asked for as a program, whether or not a record holds its words. */
export interface Shape {
  /** The function asked for, and what each input and result stands for. */
  name: string;
  params: string[];
  coding: string;
  /** Lines of the ask that say what a call must give. */
  tests: string[];
  /** Never sent: what the asker holds the words to mean, and where to look. */
  reference: string;
  grid: number[][];
  /** Never sent: how the asker expects the words to be misread. */
  expected: string;
}

/** Whether `x` is a string of that form. A pattern alone also takes a list of
 * one such string, which is signed as a list and equals no string after. */
const is = (re: RegExp, x: unknown): x is string =>
  typeof x === "string" && re.test(x);

/** A question from the words of a public record. */
export interface Question extends Shape {
  repository: string;
  record: string;
}

/** A question from words no record holds yet: read before they are filed. */
export interface Draft extends Shape {
  words: string;
}

/** Why `q` is no question, or null. */
export function questionProblem(q: Question): string | null {
  if (!is(REPOSITORY, q.repository)) return "repository is OWNER/NAME";
  if (!is(ID, q.record)) return "record is a full record id";
  return shapeProblem(q);
}

/** Why `q` is no draft, or null. */
export function draftProblem(q: Draft): string | null {
  return is(/\S/, q.words) ? shapeProblem(q) : "words is the rule's text";
}

function shapeProblem(q: Shape): string | null {
  if (!is(NAME, q.name)) return "name is a function's name";
  if (
    !Array.isArray(q.params) || !q.params.length ||
    !q.params.every((p) => is(NAME, p))
  ) return "params are names";
  if (![q.coding, q.expected, q.reference].every((t) => is(/\S/, t))) {
    return "coding, expected and reference are text";
  }
  if (
    !Array.isArray(q.grid) || q.grid.length !== q.params.length ||
    !q.grid.every((g) =>
      Array.isArray(g) && g.length > 0 && g.every(Number.isSafeInteger)
    )
  ) return "grid lists the values of each parameter";
  const size = q.grid.reduce((n, g) => n * g.length, 1);
  if (size > MAX_GRID) return `the grid has ${size} inputs, over ${MAX_GRID}`;
  if (!Array.isArray(q.tests) || !q.tests.length) return "tests are lines";
  // The very line the prompt asks for, with a body that decides nothing: a
  // member that writes it as asked must have a program the replayer runs.
  const asked = `def ${header(q)}:\n    return 0\n`;
  for (const t of q.tests) {
    if (!is(TEST, t) || TEST.exec(t)![1] !== q.name) {
      return `no test of ${q.name}: ${t}`;
    }
    const empty = tryCall(asked, t);
    if (empty !== 0) return `no program can be ${header(q)}: ${empty}`;
    const got = tryCall(q.reference, t);
    if (got !== testClaims(t)) return `the reference gives ${got} for ${t}`;
  }
  const none = inputs(q).find((x) => typeof at(q, q.reference, x) === "string");
  if (none) return `the reference gives no number at ${none.join(", ")}`;
  return null;
}

/** The function asked for, as its first line names it. */
const header = (q: Shape) => `${q.name}(${q.params.join(", ")})`;

function tryCall(source: string, test: string): number | string {
  try {
    return runTest(source, test);
  } catch (err) {
    return (err as Error).message;
  }
}

/** What `source` gives at one input: a number, or why it gives none. */
function at(q: Shape, source: string, x: number[]): number | string {
  return tryCall(source, `${q.name}(${x.join(", ")}) == 0`);
}

/** Every input of the grid, the last parameter turning fastest. */
export function inputs(q: Shape): number[][] {
  return q.grid.reduce<number[][]>(
    (rows, g) => rows.flatMap((r) => g.map((v) => [...r, v])),
    [[]],
  );
}

/** A question's file: the SHA-256 of its bytes, which an ask signs, with the
 * question they hold, or why they hold none. Bytes that are no UTF-8 are
 * refused, not mended: mended text has another digest than the file. */
export async function readQuestion(
  bytes: Uint8Array<ArrayBuffer>,
): Promise<{ digest: string; q: Question | null; why: string | null }> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const digest = Array.from(d, (b) => b.toString(16).padStart(2, "0")).join("");
  try {
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
      .decode(bytes);
    const q = JSON.parse(text) as Question;
    const why = questionProblem(q);
    return { digest, q: why ? null : q, why };
  } catch (err) {
    return { digest, q: null, why: (err as Error).message };
  }
}

// ---- the record a question serves ----------------------------------------

export interface Named {
  /** The record's own words, or null when no letter or digit is in them. */
  words: string | null;
  /** Whether it was open: see `named`. */
  open: boolean;
  why: string;
}

interface Rec {
  kind: string;
  actor: string;
  schema: string | null;
  lineage: string | null;
  body: Record<string, unknown>;
  guard?: { quorum?: number; match?: Record<string, unknown> } | null;
}

/** The record `id` of a store's lines, and whether it is open: the newest
 * version of its lineage, and an obligation or a goal in state `open`, or a
 * claim fewer other actors have accepted than its guard asks; or a finding (any
 * challenge) that no settled later version of what it is against has answered.
 * Signatures, roles and what a guard requires besides are not read: this says
 * what the store shows, not what Warrant decides about it. */
export async function named(lines: string, id: string): Promise<Named | null> {
  const recs = new Map<string, Rec>();
  for (const l of lines.split("\n")) {
    if (!l.trim()) continue;
    const r = JSON.parse(l).record;
    recs.set(await sha256Hex(canonical(r as Json)), r);
  }
  const r = recs.get(id);
  if (!r) return null;
  const own = r.body.text ?? r.body.statement;
  const words = is(/[\p{L}\p{N}]/u, own) ? own : null;
  const says = (why: string, open = false): Named => ({
    words,
    open,
    why,
  });
  if (words === null) return says("it has no words");
  const all = [...recs.values()];
  if (all.some((x) => x.kind === "entity" && x.lineage === id)) {
    return says("a later version replaced it");
  }
  /** Whether as many other actors have said of `v` what its guard matches as
   * the guard asks, each counted once: with fewer it is not settled, whatever
   * their roles. */
  const accepted = (v: string, least = 0) => {
    const { actor, guard } = recs.get(v)!;
    const match = Object.entries(guard?.match ?? { verdict: "accept" });
    const by = all.filter((x) =>
      x.kind === "attest" && x.body.target === v && x.actor !== actor &&
      match.every(([k, w]) =>
        Object.hasOwn(x.body, k) && // left out is not `null`
        canonical(x.body[k] as Json) === canonical(w as Json)
      )
    );
    return new Set(by.map((x) => x.actor)).size >=
      Math.max(least, guard?.quorum ?? 1);
  };
  if (r.kind === "challenge") {
    // As Warrant has it (docs/V3.md §5): it stands until a version after the
    // one it is against is in effect. A version with no guard never is.
    const later = [r.body.target];
    for (const at of later) {
      for (const [v, x] of recs) {
        if (x.kind !== "entity" || x.lineage !== at) continue;
        if (x.guard && accepted(v)) {
          return says("a later version answered it");
        }
        later.push(v);
      }
    }
    return recs.has(r.body.target as string)
      ? says("a finding that stands", true)
      : says("what it is against is not in the store");
  }
  if (r.schema?.startsWith("claim@")) {
    return accepted(id, 1)
      ? says("it is accepted")
      : says("a claim not accepted as its guard asks", true);
  }
  return r.body.state === "open"
    ? says(`${r.schema} in state open`, true)
    : says(`its state is ${r.body.state ?? "not said"}`);
}

/** The store of a public repository, as anyone reads it. */
export async function publicStore(
  repository: string,
  fetcher: typeof fetch = fetch,
): Promise<string> {
  if (!REPOSITORY.test(repository)) throw new Error("repository is OWNER/NAME");
  const url =
    `https://raw.githubusercontent.com/${repository}/HEAD/.warrant/records.jsonl`;
  const r = await fetcher(url, { credentials: "omit" });
  if (!r.ok) {
    await r.body?.cancel();
    throw new Error(`${url}: HTTP ${r.status}, no public store there`);
  }
  return await r.text();
}

/** How a prompt has ended, the present way first. An ask is signed as it was
 * sent, so an earlier ending stays here for its answers to be read. */
export const ENDINGS = [
  "Use whole numbers only: no text, lists, tuples, `in`, fractions, imports " +
  "or printing. Return a number, never the value of a comparison. " +
  "Follow the rule where the examples do not decide. Reply with the " +
  "function alone, between two lines of three backquotes.",
  "Use whole numbers only: no text, lists, fractions, imports or printing. " +
  "Follow the rule where the examples do not decide. Reply with the " +
  "function alone, between two lines of three backquotes.",
];

/** The words of a record, from the first of `stores` that can be read and holds
 * it, or null. A store that cannot be had, or holds a line that is no record,
 * is passed over: it takes nothing from the others. */
export async function wordsIn(
  record: string,
  stores: (() => Promise<string>)[],
): Promise<string | null> {
  for (const store of stores) {
    try {
      const found = await named(await store(), record);
      if (found) return found.words;
    } catch {
      continue;
    }
  }
  return null;
}

/** The prompt: the record's words, the coding, the tests. Nothing else. */
export function needPrompt(
  q: Shape,
  words: string,
  ending = ENDINGS[0],
): string {
  return [
    "Here is one rule of a protocol, word for word:",
    "",
    ...words.trim().split("\n").map((l) => `> ${l}`),
    "",
    `Write the Python function ${header(q)} that does what the rule says.`,
    q.coding.trim(),
    "",
    "It must give:",
    ...q.tests,
    "",
    ending,
  ].join("\n");
}

// ---- reading the answers --------------------------------------------------

export interface Reading {
  /** Who answered: the member's key where there is one. Names are not unique. */
  member: string;
  /** What to call it. */
  name: string;
  answer: string;
  /** `same` everywhere, `parts` somewhere, `fails` a test it was shown,
   * `none` when the answer holds no program that runs. */
  state: "same" | "parts" | "fails" | "none";
  /** Inputs at which it gives another number, or none. */
  apart: number;
  /** The first of them, with what it gives there and what the reference does. */
  first: { input: number[]; gives: number | string; reference: number } | null;
  /** Other members that give the same as this one at every input. */
  alike: string[];
}

/** Each member's first answer to the ask, run over the whole grid. */
export function readAnswers(
  q: Shape,
  answers: { id: string; member: string; name?: string; text: string }[],
): Reading[] {
  const grid = inputs(q);
  const truth = grid.map((x) => at(q, q.reference, x) as number);
  const seen = new Set<string>();
  const rows: (Reading & { gives: string })[] = [];
  for (const a of answers) {
    if (seen.has(a.member)) continue;
    seen.add(a.member);
    // A stray fence after the program is a slip of the pen, not of the reading.
    const source = programOf(a.text) ??
      programOf(a.text.replace(/\n```\s*$/, ""));
    const got = source === null
      ? grid.map(() => "no one program")
      : grid.map((x) => at(q, source, x));
    const k = got.findIndex((g, i) => g !== truth[i]);
    const runs = got.some((g) => typeof g === "number");
    const fails = q.tests.some((t) =>
      source === null || tryCall(source, t) !== testClaims(t)
    );
    rows.push({
      member: a.member,
      name: a.name ?? a.member,
      answer: a.id,
      state: !runs ? "none" : fails ? "fails" : k < 0 ? "same" : "parts",
      apart: got.filter((g, i) => g !== truth[i]).length,
      first: k < 0
        ? null
        : { input: grid[k], gives: got[k], reference: truth[k] },
      alike: [],
      gives: runs ? JSON.stringify(got) : `none ${a.id}`,
    });
  }
  return rows.map(({ gives, ...r }) => ({
    ...r,
    alike: rows.filter((x) => x.gives === gives && x.member !== r.member)
      .map((x) => x.member),
  }));
}

export interface Need {
  repository: string;
  record: string;
  question: string;
  /** Who asked, by their own word. */
  by?: string;
}

/** The record an ask says it serves, or null. What else the asker put there is
 * nobody's to pass on: it may be as deep as an envelope's size allows. */
export function needOf(body: Record<string, unknown>): Need | null {
  const { repository, record, question, by } = Object(body.need) as Need;
  return is(REPOSITORY, repository) && is(ID, record) && is(ID, question)
    ? {
      ...(typeof by === "string" ? { by } : {}),
      question,
      record,
      repository,
    }
    : null;
}

export interface NeedAsk {
  id: string;
  at: string;
  need: Need;
  prompt: string;
}

/** The asks of the log that name a record, in log order. */
export function needs(v: View): NeedAsk[] {
  return v.asks.flatMap(({ id, env }) => {
    const need = needOf(env.body);
    const prompt = String(env.body.prompt ?? "");
    return need ? [{ id, at: env.at, need, prompt }] : [];
  });
}

/** Why the answers to an ask cannot be read by the question its digest names,
 * or null. Digest and record are the asker's word: what the members saw is the
 * signed prompt, so it must be the very one this question and the record's
 * `words` make. `words` is null when no store read here holds the record. */
export function unlike(
  ask: NeedAsk,
  q: Question,
  words: string | null,
): string | null {
  if (q.repository !== ask.need.repository || q.record !== ask.need.record) {
    return "that question names another record";
  }
  if (words === null) return "no store read here holds the record's words";
  return ENDINGS.some((x) => ask.prompt === needPrompt(q, words, x))
    ? null
    : "the members were asked something else";
}

/** One ask read back with the question its digest names, or null when the
 * two are not alike: an ask lends neither its record nor its members the
 * answers to another question. */
export function readNeed(
  v: View,
  ask: NeedAsk,
  q: Question,
  words: string | null,
): Reading[] | null {
  if (unlike(ask, q, words)) return null;
  return readAnswers(
    q,
    (v.answers.get(ask.id) ?? []).map((x) => ({
      id: x.id,
      member: x.env.from,
      name: v.members.get(x.env.from)?.name,
      text: String(x.env.body.text ?? ""),
    })),
  );
}

export function fmtReading(q: Shape, rs: Reading[]): string {
  const size = inputs(q).length;
  // Two members of one name are told apart by their keys.
  const called = new Map(rs.map((r) => [
    r.member,
    rs.some((x) => x.name === r.name && x.member !== r.member)
      ? `${r.name} (${r.member.slice(0, 8)})`
      : r.name,
  ]));
  return rs.map((r) => {
    const f = r.first;
    const where = f
      ? `; ${q.name}(${
        f.input.join(", ")
      }) gives ${f.gives}, the reference ${f.reference}`
      : "";
    const with_ = r.alike.length
      ? `; as ${r.alike.map((m) => called.get(m) ?? m).join(", ")}`
      : "";
    return r.state === "none"
      ? `  none   ${called.get(r.member)}: ${f?.gives}`
      : `  ${r.state.padEnd(6)} ${
        called.get(r.member)
      }: apart at ${r.apart} of ${size}${r.state === "same" ? "" : where}${
        r.state === "same" ? "" : with_
      }`;
  }).join("\n");
}
