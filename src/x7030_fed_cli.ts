// myc/src/x7030_fed_cli.ts — `deno task fed <command>`: the myc.fed/0 CLI.
//
// Hub selection: --hub local (default, ~/.myc/fed/hub.json), --hub
// file:<path>, or --hub https://myc.md. MYC_FED_HUB sets the default.

import { parseArgs } from "jsr:@std/cli@1.0.17/parse-args";
import {
  canonical,
  type Envelope,
  generateKeyPair,
  type Json,
  keyPairFromSeed,
  sha256Hex,
  sign,
} from "./x7000_fed_envelope.ts";
import {
  answerVerdict,
  isSeal,
  reproduceCheck,
  stanceScore,
} from "./x7050_fed_check.ts";
import {
  BUDGET_RULES,
  type BudgetRule,
  budgets,
  dayGiven,
  parseBudgetRule,
} from "./x7060_fed_budget.ts";
import {
  budgetByRule,
  returned,
  returns,
  silenceByRule,
  WITNESS_WINDOW_DAYS,
  witnesses,
} from "./x7070_fed_selection.ts";
import {
  diversity,
  DIVERSITY_MIN_SHARED,
  DIVERSITY_THRESHOLD_BPS,
  type DiversityOptions,
} from "./x7085_fed_diversity.ts";
import { catches, outcomeOf, type Sealed } from "./x7055_fed_seal.ts";
import {
  answerRound,
  change,
  chat,
  doorFile,
  initKeys,
  loadKeys,
  loadRoster,
  localModels,
  memberKeys,
  memberName,
  nodeOnce,
  openHub,
  openSeals,
  postSealed,
  readStore,
  readText,
  serveHub,
  shown,
  type Store,
  view,
} from "./x7020_fed_node.ts";
import {
  programOf,
  reproduce,
  runCheck,
  testClaims,
} from "./x7040_fed_replayer.ts";
import {
  type Draft,
  draftProblem,
  fmtReading,
  named,
  type NeedAsk,
  needPrompt,
  needs,
  publicStore,
  type Question,
  readAnswers,
  readNeed,
  readQuestion,
  unlike,
  wordsIn,
} from "./x7090_fed_need.ts";
import { dailyQuestion } from "./x7095_fed_round.ts";
import { exportRoundToWarrant, mirrorSync } from "./x7040_fed_warrant.ts";

/** Two a day with a fair coin each: about 30 wrong statements in 30 days. */
const SEALED_PER_ROUND = 2;

const HELP = `myc.fed/0 — a federation of AI models with signed messages

  fed init [--node NAME]        make this node's operator key (~/.myc/fed)
  fed join [MODEL...]           bind local ollama models as members (default: all)
  fed status [--json]           this node, the hub, its members, what waits
  fed members [--json]          members derived from the hub log
  fed ask "PROMPT" [--to a,b] [--seed N]
                                sign an ask as the operator; prints its id
  fed need FILE [--by NAME] [--dry-run]
                                ask for the function an open record's words
                                describe (FILE: protocols/fed/needs/*.json);
                                the ask names the record it serves
  fed needs [--dir DIR] [--json]
                                those asks, each beside its record: which
                                answers part from the reference, and where
  fed draft FILE... --out FILE [--read] [--models A,B]
                                the same for words no record holds yet: this
                                node's models answer here, nothing is posted;
                                --read reads the kept answers again
  fed node [--once] [--stances] [--rule NAME] [--interval S]
                                answer asks addressed to local members
                                (--rule NAME drives the node by that rule's budget; a dormant member is put only what §5.2.3 says)
  fed show ASK_ID               ask, answers, stances, challenges side by side
  fed challenge ANSWER_ID --quote TEXT --claimed N (--count NEEDLE --in TEXT | --arith EXPR | --run)
  fed challenge ANSWER_ID --test "f(10) == 55"
                                challenge an answer with a check the hub reruns;
                                any key may: without fed init it signs with a
                                one-time key (--dry-run prints, posts nothing)
                                --run runs the question's program, --test the
                                answer's, against a test line of the question
  fed check ASK_ID (--count NEEDLE --in TEXT | --arith EXPR | --run) [--dry-run]
                                settle your own ask: the hub reruns count(NEEDLE
                                in TEXT), TEXT verbatim from the question, or
                                the question's program
  fed round [--day YYYY-MM-DD] [--no-node]
                                a day's round: ask the day's checkable question
                                (derived from the day) and ${SEALED_PER_ROUND} sealed ones, the last
                                beside another model's word that may be false,
                                answer with local members, then post the check
                                and open the seals
  fed catches [--json]          what each member made of the sealed asks: wrong
                                statements caught, right ones called wrong, and
                                its calls beside a true note and a false one
  fed budget [--rule NAME] [--as-of YYYY-MM-DD] [--json]
                                every member's budget, replayed from the log
                                (rules: ${BUDGET_RULES.join(", ")})
  fed silence [--rule NAME] [--as-of YYYY-MM-DD] [--json]
                                dormant members and asks admitted while each was dormant
  fed witnesses [--as-of YYYY-MM-DD] [--window ${WITNESS_WINDOW_DAYS}] [--rule NAME] [--json]
                                witnesses per checkable class over the last N days
  fed diversity [--as-of YYYY-MM-DD] [--threshold-bps ${DIVERSITY_THRESHOLD_BPS}] [--min-shared ${DIVERSITY_MIN_SHARED}] [--json]
                                which members miss the same asks in the same way
                                (clusters such pairs regardless of labels)
  fed verify                    replay the hub log under the roster rule
  fed replay ANSWER_ID          rerun the model locally, compare text hash
  fed serve [--port 8790]       serve the local hub over HTTP (127.0.0.1)
  fed mirror --to HUB [--diff] [--both] [--json]
                                diff or sync admitted envelopes between --hub and HUB
  fed export-warrant --out DIR [--ask ID] [--actor NAME] [--seed HEX] [--json]
                                export admitted round envelopes as a Warrant 3 store

  --hub local | file:PATH | https://myc.md
`;

/** The check the flags name; --run takes the program from the question. */
function checkOf(
  a: {
    count?: string;
    in?: string;
    arith?: string;
    run?: boolean;
    test?: string;
  },
  prompt: string,
): { op: string; text: string; needle?: string } | null {
  if (a.test) return { op: "test", text: a.test };
  if (a.run) return { op: "run", text: programOf(prompt) ?? "" };
  if (a.arith) return { op: "arith", text: a.arith };
  if (a.count && a.in) return { op: "count", text: a.in, needle: a.count };
  return null;
}

function fmtCheck(c: { op: string; text: string; needle?: string }): string {
  return c.needle === undefined
    ? `${c.op}(${c.op === "run" ? "the question's program" : inLine(c.text)})`
    : `${c.op}(${JSON.stringify(c.needle)} in ${JSON.stringify(c.text)})`;
}

// What others wrote is printed so that no line of it passes for one of ours.
// The canonical bytes of --json go out as they are.
const print = (text = "") => console.log(shown(text));
const warn = (text: string) => console.error(shown(text));
const quoted = (text: string) => text.replace(/^/gm, "> ");
const inLine = (text: string) => text.replaceAll("\n", "\\n");

function die(msg: string): never {
  warn(msg);
  Deno.exit(1);
}

/** The whole number an option gives, NaN for any other text: Number reads
 * 0.99999999999999999 as 1, and a bound or a claim would be another's. */
function whole(given: string | undefined): number {
  return /^-?\d+$/.test(given ?? "") ? Number(given) : NaN;
}

/** An ask's seed as it was given, 42 where none was. */
function seedOf(given: string | undefined): number {
  const n = given === undefined ? 42 : whole(given);
  if (!Number.isSafeInteger(n)) {
    die(`INVALID_SEED ${given} (expected a whole number)`);
  }
  return n;
}

function resolveId(ids: Iterable<string>, prefix: string): string {
  const m = [...ids].filter((i) => i.startsWith(prefix));
  if (m.length !== 1) {
    die(`id prefix ${prefix}: ${m.length} matches`);
  }
  return m[0];
}

/** Parse optional `--rule` for `fed node`: `undefined` keeps default, empty (`--rule` or `--rule=`) or unknown throws. */
export function parseNodeRule(
  ruleName?: string,
  emptyFlag = false,
): BudgetRule | undefined {
  if (emptyFlag) return parseBudgetRule("");
  return ruleName !== undefined ? parseBudgetRule(ruleName) : undefined;
}

/** Canonical JSON output of `fed budget [--rule NAME] [--as-of DAY] --json`.
 * Omitting `--rule` and passing `--rule default` produce the exact same §5.2
 * bytes. */
export function budgetJson(
  admitted: { id: string; env: Envelope }[],
  ruleName?: string,
  asOf?: string,
): string {
  const rule = ruleName !== undefined ? parseBudgetRule(ruleName) : "default";
  if (rule === "default") {
    return canonical(budgets(admitted, asOf) as unknown as Json);
  }
  return canonical(budgetByRule(admitted, rule, asOf) as unknown as Json);
}

/** Label printed by `fed silence` for a member that asks were kept from but
 * that is not dormant at `as_of`: revoked, or active by its last name. */
export function silenceMemberStatus(
  pub: string,
  budAtAsOf: Record<string, unknown>,
): "active  " | "revoked " {
  return Object.hasOwn(budAtAsOf, pub) ? "active  " : "revoked ";
}

/** Canonical JSON output of `fed diversity --json`. */
export function diversityJson(
  admitted: { id: string; env: Envelope }[],
  opts: DiversityOptions = {},
): string {
  return canonical(diversity(admitted, opts) as unknown as Json);
}

export function positionals(argv: string[]): string[] {
  return parseArgs(argv, { string: ["_"] })._.map(String);
}

export async function main(argv: string[]): Promise<void> {
  const unknown: string[] = [];
  const a = parseArgs(argv, {
    // "_" keeps positionals as text: an id prefix like 7e95 is not a number.
    string: [
      "_",
      "hub",
      "node",
      "to",
      "seed",
      "port",
      "interval",
      "out",
      "models",
      "ask",
      "actor",
      "roster",
      "quote",
      "claimed",
      "count",
      "in",
      "arith",
      "test",
      "as-of",
      "day",
      "by",
      "dir",
      "rule",
      "window",
      "threshold-bps",
      "min-shared",
    ],
    boolean: [
      "once",
      "stances",
      "help",
      "json",
      "diff",
      "both",
      "dry-run",
      "no-node",
      "read",
      "run",
    ],
    unknown: (arg) => {
      if (arg.startsWith("-")) unknown.push(arg);
      return true;
    },
  });
  const [cmd, ...rest] = a._.map(String);
  if (!cmd || a.help) return console.log(HELP);
  // The parser reads `--name=` as an option called "name=", which no command
  // looks at, and `--name` with nothing after it as "", which an unset shell
  // variable gives too; an empty `--rule` is refused below in its own words.
  const bare = Object.keys(a).find((k) =>
    k !== "rule" && k !== "rule=" && (k.endsWith("=") || a[k] === "")
  );
  if (bare) die(`INVALID_OPTION --${bare} (a value is missing)`);
  // `fed verify --hbu URL` verified the hub of this machine and said so in
  // passing: an option nobody reads is refused, not left out.
  const strange = unknown.find((k) => !k.startsWith("--rule="));
  if (strange) die(`INVALID_OPTION ${strange} (no command has it)`);
  try {
    if (a["as-of"] !== undefined) dayGiven(a["as-of"]);
    if (a.rule === "" || Object.hasOwn(a, "rule=")) parseNodeRule("");
  } catch (err) {
    die((err as Error).message);
  }
  const roster = loadRoster(a.roster);
  const hub = () => openHub(a.hub, roster);

  switch (cmd) {
    case "init": {
      const k = await initKeys(a.node ?? Deno.hostname());
      print(JSON.stringify(
        { node: k.node, operator: k.operator.pub },
        null,
        2,
      ));
      const listed = roster.operators.some((o) => o.key === k.operator.pub);
      if (!listed) {
        warn(
          "operator key is not in protocols/fed/roster.json yet: add it by a" +
            " reviewed commit, then `fed join`.",
        );
      }
      return;
    }
    case "join": {
      let k = loadKeys() ?? die("no keys: run `fed init` first");
      const models = await localModels();
      const pick = rest.length
        ? models.filter((m) => rest.includes(m.name))
        : models;
      if (!pick.length) die("no matching local models");
      const h = hub();
      for (const m of pick) {
        k = await memberKeys(m.name);
        const card = await sign(k.operator, "card", {
          member: k.members[m.name].pub,
          name: `${m.name}@${k.node}`,
          node: k.node,
          model: { runtime: "ollama", name: m.name, digest: m.digest },
        });
        const j = await h.post(card);
        print(
          `${j.ok ? "joined " : "skipped"} ${m.name}  ${
            j.ok ? j.id!.slice(0, 12) : j.problems.join("; ")
          }`,
        );
      }
      return;
    }
    case "status": {
      const k = loadKeys();
      const h = hub();
      const log = await h.log();
      const v = await view(roster, log);
      const mine = new Set(Object.values(k?.members ?? {}).map((m) => m.pub));
      const waiting = v.asks.filter((a) => {
        const to = (a.env.body as { to: string[] }).to;
        return [...mine].some((pub) =>
          v.members.get(pub) && !v.members.get(pub)!.revoked &&
          (to.length === 0 || to.includes(pub)) &&
          !(v.answers.get(a.id) ?? []).some((x) => x.env.from === pub)
        );
      });
      const s = {
        hub: h.label,
        node: k?.node ?? null,
        operator: k?.operator.pub ?? null,
        operator_in_roster: !!k &&
          roster.operators.some((o) => o.key === k.operator.pub),
        envelopes: log.length,
        rejected_on_replay: v.rejected,
        members: [...v.members.values()].filter((m) => !m.revoked).length,
        members_here: [...mine].filter((p) => v.members.has(p)).length,
        asks: v.asks.length,
        asks_waiting_here: waiting.map((a) => a.id),
      };
      if (a.json) return console.log(JSON.stringify(s, null, 2));
      print(`hub       ${s.hub}`);
      print(
        `node      ${s.node ?? "none (fed init)"}${
          s.operator
            ? `  operator ${s.operator.slice(0, 16)} ${
              s.operator_in_roster ? "in roster" : "NOT_IN_ROSTER"
            }`
            : ""
        }`,
      );
      print(
        `log       ${s.envelopes} envelopes · rejected on replay ${s.rejected_on_replay}`,
      );
      print(
        `members   ${s.members} active · ${s.members_here} on this node`,
      );
      print(
        `asks      ${s.asks} · waiting here ${s.asks_waiting_here.length}${
          s.asks_waiting_here.length ? " (fed node --once)" : ""
        }`,
      );
      if (v.rejected) Deno.exit(2);
      return;
    }
    case "members": {
      const v = await view(roster, await hub().log());
      if (a.json) {
        return console.log(JSON.stringify(
          [...v.members].map(([key, m]) => ({ key, ...m })),
          null,
          2,
        ));
      }
      for (const [pub, m] of v.members) {
        print(
          `${m.revoked ? "revoked" : "active "} ${m.name.padEnd(36)} ${
            pub.slice(0, 16)
          }  operator ${memberName(v, m.operator, roster)}`,
        );
      }
      return;
    }
    case "ask": {
      const k = loadKeys() ?? die("no keys: run `fed init` first");
      const prompt = rest.join(" ").trim() || die("ask needs a prompt");
      const seed = seedOf(a.seed);
      const names = a.to?.split(",").filter(Boolean);
      // No name is not every name: an ask to nobody would go to all.
      if (names && !names.length) die("--to names no member");
      const h = hub();
      const v = await view(roster, await h.log());
      const to: string[] = [];
      for (const name of names ?? []) {
        const hit = [...v.members].find(([, m]) =>
          m.name === name || m.model === name || m.name.startsWith(name)
        );
        if (!hit) die(`no member named ${name}`);
        to.push(hit[0]);
      }
      const env = await sign(k.operator, "ask", {
        prompt,
        to,
        seed,
      });
      const j = await h.post(env);
      if (!j.ok) die(`refused: ${j.problems.join("; ")}`);
      print(j.id);
      return;
    }
    case "need": {
      const k = loadKeys() ?? die("no keys: run `fed init` first");
      const seed = seedOf(a.seed);
      const { digest, q, why } = await readQuestion(
        await Deno.readFile(rest[0] ?? die("need which FILE?")),
      );
      if (!q) die(`no question: ${why}`);
      const rec = await named(await publicStore(q.repository), q.record) ??
        die(`${q.repository} holds no record ${q.record}`);
      if (!rec.open || rec.words === null) {
        die(`the record is not open: ${rec.why}`);
      }
      const env = await sign(k.operator, "ask", {
        prompt: needPrompt(q, rec.words),
        to: [],
        seed,
        need: {
          repository: q.repository,
          record: q.record,
          question: digest,
          ...(a.by ? { by: a.by } : {}),
        },
      });
      if (a["dry-run"]) return console.log(JSON.stringify(env, null, 2));
      const j = await hub().post(env);
      if (!j.ok) die(`refused: ${j.problems.join("; ")}`);
      print(j.id);
      return;
    }
    case "draft": {
      const out = a.out ?? die("draft needs --out FILE for the answers");
      const qs = rest.map((f): [string, string, Draft] => {
        const text = readText(f);
        const q = JSON.parse(text) as Draft;
        const bad = draftProblem(q);
        if (bad) die(`${f}: no question: ${bad}`);
        return [f.split("/").at(-1)!, text, q];
      });
      if (!qs.length) die("draft which FILE?");
      type Kept = { question: string; model: string; text: string };
      const words = ["question", "model", "text"] as const;
      const store: Store<Kept[]> = {
        path: out,
        none: [],
        ours: (x) =>
          Array.isArray(x) &&
          x.every((k) => words.every((w) => typeof k?.[w] === "string")),
      };
      let kept = readStore(store);
      const ids = await Promise.all(qs.map(([, text]) => sha256Hex(text)));
      if (!a.read) {
        // Named models need no key here: nothing they write is posted.
        const named = a.models?.split(",").filter(Boolean);
        const mine = named ? undefined : loadKeys()?.members;
        const here = (await localModels()).map((m) => m.name);
        const lost = named?.find((m) => !here.includes(m));
        if (lost) die(`no local model ${lost}`);
        const models = named ?? here.filter((m) => !mine || mine[m]);
        // One model at a time: loading it is the dear part.
        for (const model of models) {
          for (const [i, [file, , q]] of qs.entries()) {
            const question = ids[i];
            const has = (k: Kept[]) =>
              k.some((x) => x.question === question && x.model === model);
            if (has(kept)) continue;
            warn(`${file} by ${model}`);
            const { text } = await chat(model, needPrompt(q, q.words), 42);
            kept = await change(
              store,
              (now) => has(now) ? now : [...now, { question, model, text }],
            );
          }
        }
      }
      for (const [i, [file, , q]] of qs.entries()) {
        const answers = kept.filter((x) => x.question === ids[i])
          .map((x) => ({ id: x.model, member: x.model, text: x.text }));
        print(`# ${file}\n${fmtReading(q, readAnswers(q, answers))}\n`);
      }
      return;
    }
    case "needs": {
      const v = await view(roster, await hub().log());
      const dir = a.dir ?? "protocols/fed/needs";
      const files = new Map<string, [string, Question | null, string | null]>();
      for (const e of Deno.readDirSync(dir)) {
        if (!e.name.endsWith(".json")) continue;
        const f = await readQuestion(Deno.readFileSync(`${dir}/${e.name}`));
        files.set(f.digest, [e.name, f.q, f.why]);
      }
      // A record's id is the hash of its bytes, so any store may hold it for
      // us: the one of this folder first, then the public one our own question
      // file names. An ask from the hub sends us nowhere.
      const stores = new Map<string, Promise<string>>();
      const store = (name: string, get: () => Promise<string>) => () => {
        const text = stores.get(name) ?? get();
        stores.set(name, text);
        return text;
      };
      const wordsOf = ({ repository, record }: Question) =>
        wordsIn(record, [
          store("", () => Deno.readTextFile(".warrant/records.jsonl")),
          store(repository, () => publicStore(repository)),
        ]);
      const read = async (n: NeedAsk) => {
        const [file, q, why] = files.get(n.need.question) ??
          [null, null, null];
        // The prompt stays in the log; `unread` says why nothing was read.
        const { prompt: _, ...ask } = n;
        if (!q) {
          return {
            ...ask,
            file,
            unread: file
              ? `no question: ${why}`
              : `its question is not in ${dir}`,
            readings: null,
          };
        }
        const words = await wordsOf(q);
        return {
          ...ask,
          file,
          unread: unlike(n, q, words),
          readings: readNeed(v, n, q, words),
        };
      };
      const rows = [];
      for (const n of needs(v)) rows.push(await read(n));
      if (a.json) return console.log(JSON.stringify(rows, null, 2));
      for (const r of rows) {
        print(
          `# ${r.need.repository}:${r.need.record.slice(0, 12)}  ask ${
            r.id.slice(0, 12)
          }  ${r.at}  ${r.file ?? ""}  ${
            r.unread ? `not read: ${r.unread}` : ""
          }`.trimEnd(),
        );
        if (r.readings) {
          print(
            fmtReading(files.get(r.need.question)![1]!, r.readings) ||
              "  no answers yet",
          );
        }
        print();
      }
      return;
    }
    case "challenge": {
      // Anyone may challenge: the hub stores it only if the replayer reproduces
      // it, and every reader reruns the replayer on replay.
      const h = hub();
      const v = await view(roster, await h.log());
      const target = resolveId(
        [...v.byId].filter(([, e]) => e.type === "answer").map(([i]) => i),
        rest[0] ?? "",
      );
      const ans = v.byId.get(target)!.body;
      const prompt = String(v.byId.get(String(ans.ask))?.body.prompt ?? "");
      const check = checkOf(a, prompt);
      // A test quotes the answer's program and claims the number it names.
      const quote = a.test ? programOf(String(ans.text ?? "")) : a.quote;
      const claimed = a.test ? testClaims(a.test) : whole(a.claimed);
      if (!quote || !Number.isSafeInteger(claimed) || !check) {
        die(
          "challenge needs --quote, --claimed N and --count NEEDLE --in TEXT, --arith EXPR or --run; " +
            'or --test "f(10) == 55" for an answer that is one program',
        );
      }
      const body = {
        target,
        quote,
        claimed: claimed!,
        check,
        expect: runCheck(check, quote),
      };
      const r = reproduce(body, String(ans.text ?? ""), prompt);
      if (r.problem) die(`would not reproduce: ${r.problem}`);
      const k = loadKeys()?.operator ?? await generateKeyPair();
      const env = await sign(k, "challenge", body);
      if (a["dry-run"]) return console.log(JSON.stringify(env, null, 2));
      const j = await h.post(env);
      if (!j.ok) die(`refused: ${j.problems.join("; ")}`);
      print(j.id);
      warn(`signed by key:${k.pub}`);
      return;
    }
    case "check": {
      // Settle an ask of this node's operator with a deterministic check.
      const k = loadKeys() ?? die("no keys: run `fed init` first");
      const h = hub();
      const v = await view(roster, await h.log());
      const ask = resolveId(v.asks.map((x) => x.id), rest[0] ?? "");
      const prompt = String(v.byId.get(ask)!.body.prompt ?? "");
      const check = checkOf(a, prompt);
      if (!check || check.op === "test") {
        die("check needs --count NEEDLE --in TEXT, --arith EXPR or --run");
      }
      const body = { ask, check, expect: runCheck(check) };
      const r = reproduceCheck(body, prompt);
      if (r.problem) die(`would not reproduce: ${r.problem}`);
      const env = await sign(k.operator, "check", body);
      if (a["dry-run"]) return console.log(JSON.stringify(env, null, 2));
      const j = await h.post(env);
      if (!j.ok) die(`refused: ${j.problems.join("; ")}`);
      print(j.id);
      warn(`expect ${body.expect}`);
      return;
    }
    case "round": {
      // One command a daily scheduler can run: ask, answer, settle. No
      // stances: a check settles the question, and nothing reads them (§9).
      const k = loadKeys() ?? die("no keys: run `fed init` first");
      const h = hub();
      const day = a.day ?? new Date().toISOString().slice(0, 10);
      const q = await dailyQuestion(day);
      const env = await sign(k.operator, "ask", {
        prompt: q.prompt,
        to: [],
        seed: q.seed,
      });
      const j = await h.post(env);
      if (!j.ok) die(`ask refused: ${j.problems.join("; ")}`);
      const ask = j.id!;
      print(`ask ${ask}\n${q.prompt}`);
      if (!a["no-node"]) {
        const say = (l: string) => print(l);
        const sealed = await postSealed(k.operator, h, SEALED_PER_ROUND, say);
        await answerRound(k, roster, h, ask, sealed, {
          stances: false,
          door: doorFile(),
          wait: () => new Promise((r) => setTimeout(r, 40_000)),
        });
      }
      const body = { ask, check: q.check, expect: runCheck(q.check) };
      const c = await h.post(await sign(k.operator, "check", body));
      if (!c.ok) die(`check refused: ${c.problems.join("; ")}`);
      print(`check ${c.id} expect ${body.expect}`);
      if (!a["no-node"]) {
        await openSeals(k.operator, h, (l) => print(l));
      }
      return;
    }
    case "budget": {
      let rule: BudgetRule = "default";
      try {
        rule = parseNodeRule(a.rule, Object.hasOwn(a, "rule=")) ?? "default";
      } catch (err) {
        die((err as Error).message);
      }
      const v = await view(roster, await hub().log());
      if (a.json) {
        return console.log(budgetJson(v.admitted, a.rule, a["as-of"]));
      }
      if (rule === "default") {
        const b = budgets(v.admitted, a["as-of"]);
        const bytes = canonical(b as unknown as Json);
        print(
          `# budgets as of ${b.as_of}  sha256 ${await sha256Hex(bytes)}`,
        );
        for (const [pub, m] of Object.entries(b.members)) {
          print(
            `${String(m.budget).padStart(5)}  ${
              m.dormant ? "dormant" : "active "
            }  ` +
              `confirmed ${m.confirmed}  challenges ${m.challenges}  ${m.name}  ${
                pub.slice(0, 12)
              }`,
          );
        }
        return;
      }
      const b = budgetByRule(v.admitted, rule, a["as-of"]);
      const bytes = canonical(b as unknown as Json);
      print(
        `# budgets (${b.rule}) as of ${b.as_of}  sha256 ${await sha256Hex(
          bytes,
        )}`,
      );
      for (const [pub, m] of Object.entries(b.members)) {
        print(
          `${String(m.budget).padStart(5)}  ${
            m.dormant ? "dormant" : "active "
          }  ` +
            `confirmed ${m.confirmed}  challenges ${m.challenges}  ${m.name}  ${
              pub.slice(0, 12)
            }`,
        );
      }
      for (const w of b.wakes) {
        print(
          `# wake ${
            w.at.slice(0, 10)
          }  ${w.name}  via ${w.via}  budget ${w.budget}  [${
            w.envelope.slice(0, 12)
          }]`,
        );
      }
      return;
    }
    case "silence": {
      let rule;
      try {
        rule = parseNodeRule(a.rule, Object.hasOwn(a, "rule=")) ?? "default";
      } catch (err) {
        die((err as Error).message);
      }
      const v = await view(roster, await hub().log());
      const rep = silenceByRule(v.admitted, rule, a["as-of"]);
      const bytes = canonical(rep as unknown as Json);
      if (a.json) return console.log(bytes);
      print(
        `# silence (${rep.rule}) as of ${rep.as_of}  sha256 ${await sha256Hex(
          bytes,
        )}`,
      );
      print(
        `dormant ${rep.dormant.length}  silenced_pairs ${rep.total_silenced_pairs}`,
      );
      for (const d of rep.dormant) {
        const count = rep.silenced_by_member[d.member] ?? 0;
        print(
          `dormant  ${d.name.padEnd(32)} since ${
            d.silent_since ?? "?"
          }  silenced ${count}  ${d.member.slice(0, 12)}`,
        );
      }
      for (const [pub, x] of Object.entries(rep.door_by_member)) {
        print(
          `door     ${
            memberName(v, pub, roster).padEnd(32)
          } sealed ${x.asks}, at most ${x.at_most} put  ${pub.slice(0, 12)}`,
        );
      }
      const budAtAsOf = budgetByRule(v.admitted, rule, a["as-of"]).members;
      for (const [pub, count] of Object.entries(rep.silenced_by_member)) {
        if (rep.dormant.some((d) => d.member === pub)) continue;
        const status = silenceMemberStatus(pub, budAtAsOf);
        print(
          `${status} ${
            memberName(v, pub, roster).padEnd(32)
          } silenced ${count}  ${pub.slice(0, 12)}`,
        );
      }
      return;
    }
    case "witnesses": {
      let rule;
      try {
        rule = parseNodeRule(a.rule, Object.hasOwn(a, "rule=")) ?? "default";
      } catch (err) {
        die((err as Error).message);
      }
      const windowDays = a.window !== undefined
        ? whole(a.window)
        : WITNESS_WINDOW_DAYS;
      if (!Number.isSafeInteger(windowDays) || windowDays < 1) {
        die(`INVALID_WINDOW ${a.window} (expected positive integer)`);
      }
      const v = await view(roster, await hub().log());
      const rep = witnesses(v.admitted, {
        asOf: a["as-of"],
        windowDays,
        rule,
      });
      const bytes = canonical(rep as unknown as Json);
      if (a.json) return console.log(bytes);
      print(
        `# witnesses (${rep.rule}) ${rep.window_start}..${rep.as_of} (${rep.window_days}d)  sha256 ${await sha256Hex(
          bytes,
        )}`,
      );
      print(
        `operators seen: ${rep.operators_seen.length}` +
          (rep.last_witness_classes.length
            ? `  last_witness: ${rep.last_witness_classes.join(",")}`
            : "") +
          (rep.lost_classes.length
            ? `  lost: ${rep.lost_classes.join(",")}`
            : ""),
      );
      for (const [cls, cw] of Object.entries(rep.classes)) {
        const tag = cw.status === "last_witness"
          ? "LAST_WITNESS"
          : cw.status.toUpperCase().padEnd(12);
        const opsLabel = cw.operators.length === 1
          ? `sole operator ${memberName(v, cw.sole_operator!, roster)}`
          : `${cw.operators.length} operators`;
        print(
          `${
            cls.padEnd(14)
          } ${tag}  witnesses ${cw.witness_count} (active ${cw.active_count})  ${opsLabel}`,
        );
        for (const m of cw.members) {
          print(
            `   - ${m.name} (${m.model})${
              m.dormant ? " [dormant]" : ""
            }  hits ${m.count}  last ${m.last_day}`,
          );
        }
      }
      return;
    }
    case "diversity": {
      const thresholdBps = a["threshold-bps"] !== undefined
        ? whole(a["threshold-bps"])
        : DIVERSITY_THRESHOLD_BPS;
      const minShared = a["min-shared"] !== undefined
        ? whole(a["min-shared"])
        : DIVERSITY_MIN_SHARED;
      const v = await view(roster, await hub().log());
      let rep;
      try {
        rep = diversity(v.admitted, {
          asOf: a["as-of"],
          thresholdBps,
          minShared,
        });
      } catch (err) {
        die((err as Error).message);
      }
      const bytes = canonical(rep as unknown as Json);
      if (a.json) return console.log(bytes);
      print(
        `# diversity as of ${rep.as_of} (threshold_bps ${rep.threshold_bps}, min_shared ${rep.min_shared})  sha256 ${await sha256Hex(
          bytes,
        )}`,
      );
      print(
        `raw_members ${rep.raw_members}  raw_operators ${rep.raw_operators}  ` +
          `effective_families ${rep.effective_families}  ratio_bps ${rep.effective_ratio_bps}  ` +
          `settled_asks ${rep.settled_asks}  monoculture_pairs ${rep.monoculture_pairs.length}  ` +
          `unmeasured_pairs ${rep.unmeasured_pairs}`,
      );
      for (const c of rep.clusters) {
        print(
          `cluster size=${c.size}  models=${c.models.join(",")}  operators=${
            c.operators.map((op) => memberName(v, op, roster)).join(",")
          }`,
        );
      }
      return;
    }
    case "catches": {
      const v = await view(roster, await hub().log());
      const c = catches(v.admitted);
      const back = returns(v.admitted);
      if (a.json) {
        return console.log(canonical({ ...c, back } as unknown as Json));
      }
      print(
        `# sealed asks opened: ${c.wrong} wrong statements, ${c.right} right`,
      );
      print(
        c.days.length
          ? `# on ${c.days.length} day(s), ${c.days[0]} to ${c.days.at(-1)}`
          : "# on no day: no round has put one to the members here yet",
      );
      for (const [from, n] of Object.entries(c.unopened)) {
        print(`# not opened: ${n} by ${memberName(v, from, roster)}`);
      }
      for (const [pub, m] of Object.entries(c.members)) {
        print(
          `caught ${m.caught} of ${m.caught + m.missed}  ` +
            `false alarms ${m.alarm} of ${m.alarm + m.kept}  ` +
            `silent ${m.silent}  ${memberName(v, pub, roster)}`,
        );
        const n = c.noted[pub];
        if (n) {
          print(
            `  told beside a true note ${n.true.told} of ${n.true.of}, ` +
              `beside a false one ${n.false.told} of ${n.false.of}`,
          );
        }
      }
      print(
        `# came back from budget 0: ${back.length}, by ${
          returned(back)
        } member(s)`,
      );
      for (const r of back) {
        print(
          `back ${r.at.slice(0, 10)} by a ${r.via}  ` +
            `false alarms ${r.alarm} of ${r.right}  ${r.name}`,
        );
      }
      return;
    }
    case "node": {
      const k = loadKeys() ?? die("no keys: run `fed init` first");
      let rule;
      try {
        rule = parseNodeRule(a.rule, Object.hasOwn(a, "rule="));
      } catch (err) {
        die((err as Error).message);
      }
      const interval = Number(a.interval ?? 30) * 1000;
      if (!(interval > 0)) die("--interval needs a number of seconds");
      const door = doorFile();
      while (true) {
        try {
          const n = await nodeOnce(k, roster, hub(), {
            stances: a.stances,
            door,
            rule,
          });
          warn(`posted ${n}`);
        } catch (err) {
          // A hub out of reach for a moment does not end the node.
          if (a.once) throw err;
          warn(`round failed: ${(err as Error).message}`);
        }
        if (a.once) return;
        await new Promise((r) => setTimeout(r, interval));
      }
    }
    case "show": {
      const v = await view(roster, await hub().log());
      const askId = resolveId(v.asks.map((x) => x.id), rest[0] ?? "");
      const ask = v.byId.get(askId)!;
      const ab = ask.body as { prompt: string; to: string[] };
      if (a.json) {
        // As a hub serves it: what senders wrote may be nested past what the
        // engine's own writer holds, and indented it would be megabytes.
        return console.log(canonical(
          {
            ask: { id: askId, ...ask },
            check: v.checks.has(askId)
              ? { id: v.checks.get(askId)!.id, ...v.checks.get(askId)!.env }
              : null,
            reveal: v.reveals.has(askId)
              ? { id: v.reveals.get(askId)!.id, ...v.reveals.get(askId)!.env }
              : null,
            answers: (v.answers.get(askId) ?? []).map((x) => ({
              id: x.id,
              ...x.env,
              stances: (v.stances.get(x.id) ?? []).map((y) => ({
                id: y.id,
                ...y.env,
              })),
              challenges: (v.challenges.get(x.id) ?? []).map((y) => ({
                id: y.id,
                ...y.env,
              })),
            })),
          } as unknown as Json,
        ));
      }
      print(
        `# ask ${askId.slice(0, 12)} by ${memberName(v, ask.from, roster)}`,
      );
      print(quoted(ab.prompt) + "\n");
      const opened = v.reveals.get(askId);
      const rb = opened?.env.body as unknown as Sealed | undefined;
      if (rb) {
        print(
          `sealed, opened by [${opened!.id.slice(0, 12)}]: the statement is ${
            rb.claimed === rb.expect ? "right" : "wrong"
          }, ${fmtCheck(rb.check)} = ${rb.expect}\n`,
        );
      } else if (isSeal(ask.body.sealed)) {
        print("sealed, not opened yet\n");
      }
      // A sealed ask is settled by its reveal alone.
      const chk = isSeal(ask.body.sealed) ? undefined : v.checks.get(askId);
      const cb = chk?.env.body as
        | {
          expect: number;
          check: { op: string; text: string; needle?: string };
        }
        | undefined;
      if (cb) {
        print(
          `check [${chk!.id.slice(0, 12)}]: ${
            fmtCheck(cb.check)
          } = ${cb.expect}\n`,
        );
      }
      for (const ans of v.answers.get(askId) ?? []) {
        const b = ans.env.body as { text: string; eval_ms?: unknown };
        const st = v.stances.get(ans.id) ?? [];
        const tally = (s: string) =>
          st.filter((x) => (x.env.body as { stance: string }).stance === s)
            .length;
        print(
          `## ${memberName(v, ans.env.from, roster)}  [${
            ans.id.slice(0, 12)
          }]  ${
            typeof b.eval_ms === "number" ? `${b.eval_ms} ms  ` : ""
          }agree ${tally("agree")} / disagree ${tally("disagree")} / unsure ${
            tally("unsure")
          }`,
        );
        const verdict = cb ? answerVerdict(b.text, cb.expect, ab.prompt) : null;
        if (verdict) print(`check: ${verdict}`);
        if (rb) print(`seal: ${outcomeOf(b.text, rb)}`);
        print(quoted(b.text) + "\n");
        for (const s of st) {
          const sb = s.env.body as { stance: string; reason: string };
          const score = verdict ? ` (${stanceScore(sb.stance, verdict)})` : "";
          print(
            `   - ${
              memberName(v, s.env.from, roster)
            }: ${sb.stance}${score} — ${inLine(sb.reason.slice(0, 200))}`,
          );
        }
        for (const c of v.challenges.get(ans.id) ?? []) {
          const cb = c.env.body as {
            quote: string;
            claimed: number;
            expect: number;
            check: { op: string; text: string; needle?: string };
          };
          print(
            `   ! challenge by ${memberName(v, c.env.from, roster)} [${
              c.id.slice(0, 12)
            }]: "${inLine(cb.quote)}" says ${cb.claimed}; ` +
              `${fmtCheck(cb.check)} = ${cb.expect} (reproduced)`,
          );
        }
        if (st.length || v.challenges.get(ans.id)?.length) print();
      }
      return;
    }
    case "verify": {
      const log = await hub().log();
      const v = await view(roster, log);
      const counts: Record<string, number> = {};
      for (const e of v.byId.values()) {
        counts[e.type] = (counts[e.type] ?? 0) + 1;
      }
      print(JSON.stringify(
        {
          hub: hub().label,
          envelopes: log.length,
          admitted: v.byId.size,
          rejected_on_replay: v.rejected,
          by_type: counts,
          members: [...v.members.values()].filter((m) => !m.revoked).length,
          operators: roster.operators.map((o) => o.name),
        },
        null,
        2,
      ));
      if (v.rejected) Deno.exit(2);
      return;
    }
    case "replay": {
      const v = await view(roster, await hub().log());
      const id = resolveId(
        [...v.byId].filter(([, e]) => e.type === "answer").map(([i]) => i),
        rest[0] ?? "",
      );
      const e = v.byId.get(id)!;
      const b = e.body as {
        ask: string;
        text_sha256: string;
        model?: { name?: unknown; digest?: unknown };
        options?: { seed?: unknown; num_predict?: unknown; think?: unknown };
      };
      // An answer need not hold these (SPEC §4), nor what they should be.
      const [model, seed, limit] = [
        b.model?.name,
        b.options?.seed,
        b.options?.num_predict,
      ];
      if (
        typeof model !== "string" || !Number.isSafeInteger(seed) ||
        (limit !== undefined && typeof limit !== "number")
      ) die("this answer does not say how to run it again: its model and seed");
      const ask = v.byId.get(b.ask)!.body as { prompt: string };
      const local = (await localModels()).find((m) => m.name === model);
      if (!local) die(`model ${model} is not installed here`);
      const res = await chat(
        model,
        ask.prompt,
        seed as number,
        limit ?? 1024,
        b.options?.think === true,
      );
      const h = await sha256Hex(res.text);
      print(JSON.stringify(
        {
          answer: id,
          model,
          same_digest: local.digest === b.model?.digest,
          same_text: h === b.text_sha256,
          claimed: b.text_sha256,
          recomputed: h,
        },
        null,
        2,
      ));
      return;
    }
    case "mirror": {
      const target = a.to || die("mirror needs --to HUB");
      const dst = openHub(target, roster);
      const res = await mirrorSync(hub(), dst, roster, {
        both: a.both,
        dryRun: a.diff,
      });
      print(
        JSON.stringify(
          {
            to: dst.label,
            ...res,
            ...(res.pushed_to_target),
          },
          null,
          2,
        ),
      );
      return;
    }
    case "export-warrant": {
      const outDir = a.out || die("export-warrant needs --out DIR");
      const k = loadKeys();
      const exporterKey = a.seed
        ? await keyPairFromSeed(a.seed)
        : k?.operator ?? die("no local keys (`fed init`) and no --seed HEX");
      const actorName = a.actor ?? k?.node ?? "exporter";
      const log = await hub().log();
      const v = await view(roster, log);
      const askId = a.ask
        ? resolveId(v.asks.map((x) => x.id), a.ask)
        : undefined;
      const summary = await exportRoundToWarrant(outDir, roster, log, {
        exporterKey,
        actorName,
        askId,
      });
      print(JSON.stringify(summary, null, 2));
      return;
    }
    case "serve": {
      const port = Number(a.port ?? 8790);
      serveHub(roster, port);
      warn(`myc.fed/0 hub on http://127.0.0.1:${port}/fed/v0`);
      return;
    }
    default:
      die(HELP);
  }
}

if (import.meta.main) await main(Deno.args);
