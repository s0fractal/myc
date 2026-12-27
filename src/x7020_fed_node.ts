// myc/src/x7020_fed_node.ts — a myc.fed/0 node: an operator's machine that
// binds its local models as members and answers asks addressed to them.
//
// The node only ever talks outward (to a hub); the models' runtime is never
// exposed. Keys live outside the repository, in $MYC_FED_HOME (default
// ~/.myc/fed/keys.json, mode 0600).

import { dirname, fromFileUrl, join } from "jsr:@std/path@1.1.4";
import {
  type BudgetRule,
  budgets,
  parseBudgetRule,
} from "./x7060_fed_budget.ts";
import { budgetByRule } from "./x7070_fed_selection.ts";
import { revealBody, type Sealed, sealedQuestion } from "./x7055_fed_seal.ts";
import { programOf } from "./x7040_fed_replayer.ts";
import { isSeal } from "./x7050_fed_check.ts";
import {
  answerOwed,
  bookInMemory,
  challengedOn,
  challengeFrom,
  DOOR_ANSWERS,
  DOOR_SEALED,
  doorAnswer,
  doorAsks,
  type DoorBook,
  type DoorDays,
  doorPrompt,
  isDoorDays,
  noteDoor,
  putOn,
  stillOwed,
} from "./x7075_fed_door.ts";
import {
  canonical,
  type Envelope,
  envelopeId,
  generateKeyPair,
  type KeyPair,
  nowAt,
  sha256Hex,
  sign,
} from "./x7000_fed_envelope.ts";
import {
  admit,
  type Backend,
  handleFed,
  type Judgement,
  type MemberState,
  MemoryBackend,
  replay,
  type Roster,
} from "./x7010_fed_hub.ts";

const HERE = dirname(fromFileUrl(import.meta.url));
export const ROSTER_PATH = join(HERE, "..", "protocols", "fed", "roster.json");
export const SPEC_PATH = join(HERE, "..", "protocols", "fed", "SPEC.md");

// ---- keys ---------------------------------------------------------------

export interface Keys {
  node: string;
  operator: KeyPair;
  members: Record<string, KeyPair>; // by model name
}

export function fedHome(): string {
  return Deno.env.get("MYC_FED_HOME") ??
    join(Deno.env.get("HOME") ?? ".", ".myc", "fed");
}

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj =>
  typeof x === "object" && x !== null && !Array.isArray(x);

/** The text of `path`; one byte that is no UTF-8 is an error, not another
 * text: it stands in someone's signed or kept words. */
export function readText(path: string): string {
  const bytes = Deno.readFileSync(path);
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

/** What `path` holds, or `none` where no file is. One that cannot be read, or
 * is not what this program writes there, is an error: taken for a new one, it
 * would be written over. Every file read to be written back is read here. */
export function readJson<T>(
  path: string,
  none: T,
  ours: (x: unknown) => boolean,
): T {
  try {
    const x = JSON.parse(readText(path));
    if (!ours(x)) throw new Error("it holds something else");
    return x as T;
  } catch (err) {
    if (err instanceof Deno.errors.NotFound) return none;
    throw new Error(`${path} cannot be read: ${(err as Error).message}`);
  }
}
/** An object whose every value is as `is` says. */
const each = (is: (v: unknown) => boolean) => (x: unknown) =>
  isObj(x) && Object.values(x).every(is);
export const isPair = (x: unknown) =>
  isObj(x) && typeof x.pub === "string" && typeof x.priv === "string";

const isOperator = (x: unknown) =>
  isObj(x) && [x.key, x.name, x.since].every((v) => typeof v === "string");

/** The operators whose word counts. A file without them is an error that says
 * which file: read as a roster of nobody, it would leave out every envelope. */
export function loadRoster(path = ROSTER_PATH): Roster {
  const r = readJson<Roster | null>(
    path,
    null,
    (x) =>
      isObj(x) && Array.isArray(x.operators) && x.operators.every(isOperator),
  );
  if (!r) throw new Error(`${path} cannot be read: no such file`);
  return r;
}

/** The file itself where `path` is a link to one, so that both names keep
 * meaning one file. */
function realPath(path: string): string {
  try {
    return Deno.realPathSync(path);
  } catch (err) {
    if (err instanceof Deno.errors.NotFound) return path;
    throw err;
  }
}

/** `run` while no other program that asks this way writes in the folder of
 * `path`. The folder is the lock: a lock file beside `path` could be a file
 * someone keeps there. */
export async function alone<T>(
  path: string,
  run: () => T | Promise<T>,
): Promise<T> {
  const dir = dirname(realPath(path));
  Deno.mkdirSync(dir, { recursive: true, mode: 0o700 });
  using lock = Deno.openSync(dir, { read: true });
  await lock.lock(true);
  return await run();
}

/** Written beside, under a name nobody has, and renamed: a reader sees the old
 * file or the new one, and no other file is touched. */
export function writeWhole(path: string, text: string, mode?: number): void {
  const to = realPath(path);
  const tmp = join(dirname(to), `.new-${crypto.randomUUID()}`);
  try {
    Deno.writeTextFileSync(tmp, text, { mode, createNew: true });
    Deno.renameSync(tmp, to);
  } catch (err) {
    try {
      Deno.removeSync(tmp);
    } catch { /* it was not made */ }
    throw err;
  }
}

/** A JSON file of ours: where it is, what stands for no file, what it holds. */
export interface Store<T> {
  path: string;
  none: T;
  ours: (x: unknown) => boolean;
  mode?: number;
}
export const readStore = <T>(s: Store<T>): T =>
  readJson(s.path, s.none, s.ours);

/** What `s` holds after `next`, which gets what it holds now: another program
 * may have written since it was last read, and what that wrote stays. Given
 * back as it was, it is not written. */
export function change<T>(
  s: Store<T>,
  next: (now: T) => T | Promise<T>,
): Promise<T> {
  return alone(s.path, async () => {
    const now = readStore(s);
    const then = await next(now);
    if (then !== now) {
      writeWhole(s.path, JSON.stringify(then, null, 2) + "\n", s.mode);
    }
    return then;
  });
}

const keyStore = (): Store<Keys | null> => ({
  path: join(fedHome(), "keys.json"),
  none: null,
  ours: (k) =>
    isObj(k) && typeof k.node === "string" && isPair(k.operator) &&
    each(isPair)(k.members),
  mode: 0o600,
});
export const loadKeys = (): Keys | null => readStore(keyStore());

/** The node's keys, made where it has none. */
export async function initKeys(node: string): Promise<Keys> {
  const k = await change(
    keyStore(),
    async (now) =>
      now ?? { node, operator: await generateKeyPair(), members: {} },
  );
  return k!;
}

/** The node's keys with one for the model `name`, made where it has none. */
export async function memberKeys(name: string): Promise<Keys> {
  const k = await change(keyStore(), async (now) => {
    if (!now) throw new Error("no keys: run `fed init` first");
    if (now.members[name]) return now;
    const members = { ...now.members, [name]: await generateKeyPair() };
    return { ...now, members };
  });
  return k!;
}

/** Secrets of sealed asks this node has posted and not opened yet, by ask id.
 * Written before the ask is posted: a round that dies loses no seal. */
const sealStore = (): Store<Record<string, Sealed>> => ({
  path: join(fedHome(), "seals.json"),
  none: {},
  ours: each(isObj),
  mode: 0o600,
});
export const loadSeals = () => readStore(sealStore());
export const keepSeal = (ask: string, secret: Sealed) =>
  change(sealStore(), (now) => ({ ...now, [ask]: secret }));
export const dropSeal = (ask: string) =>
  change(sealStore(), ({ [ask]: _, ...rest }) => rest);

// ---- hubs ---------------------------------------------------------------

/** What a hub said of a post; `unsure` when it said neither that it took the
 * envelope nor that it did not: it may have it. */
export type Posted = Judgement & { unsure?: true };

export interface Hub {
  post(env: Envelope): Promise<Posted>;
  log(): Promise<Envelope[]>;
  label: string;
}

/** A JSON file holding a MemoryBackend map, under the same admission rule. Any
 * number of processes may share it: an admission has the file to itself, sees
 * what the others stored, and is stored whole or not at all. */
export class FileBackend extends MemoryBackend {
  #seen = "";
  #inside = false;
  #turn: Promise<unknown> = Promise.resolve();
  constructor(public path: string) {
    super();
    this.#refresh();
  }
  /** Another process replaces the file, so it has another inode or date. */
  #refresh() {
    if (this.#inside) return;
    let is = "none";
    try {
      const f = Deno.statSync(this.path);
      is = `${f.ino} ${f.size} ${f.mtime?.getTime()}`;
    } catch (err) {
      if (!(err instanceof Deno.errors.NotFound)) throw err;
    }
    if (is === this.#seen) return;
    this.map = new Map(Object.entries(readJson<Record<string, string>>(
      this.path,
      {},
      each((v) => typeof v === "string"),
    )));
    this.#seen = is;
  }
  override exclusive<T>(run: () => Promise<T>): Promise<T> {
    const mine = this.#turn.then(() =>
      alone(this.path, async () => {
        this.#refresh();
        const before = new Map(this.map);
        this.#inside = true;
        try {
          const out = await run();
          if (
            before.size !== this.map.size ||
            [...this.map].some(([k, v]) => before.get(k) !== v)
          ) {
            const all = Object.fromEntries(this.map);
            writeWhole(this.path, JSON.stringify(all) + "\n");
          }
          return out;
        } catch (err) {
          this.map = before;
          throw err;
        } finally {
          this.#inside = false;
        }
      })
    );
    this.#turn = mine.catch(() => {});
    return mine;
  }
  override get(k: string) {
    this.#refresh();
    return super.get(k);
  }
  override list(prefix: string, cursor: string | undefined, limit: number) {
    this.#refresh();
    return super.list(prefix, cursor, limit);
  }
}

export function localHub(roster: Roster, path?: string): Hub & {
  be: Backend;
} {
  const be = new FileBackend(path ?? join(fedHome(), "hub.json"));
  return {
    be,
    label: `local:${be.path}`,
    post: (env) => admit(be, roster, env),
    log: async () => {
      const out: Envelope[] = [];
      let cursor: string | undefined;
      while (true) {
        const page = await be.list("fed:log:", cursor, 500);
        for (const n of page.names) out.push(JSON.parse((await be.get(n))!));
        if (page.complete) return out;
        cursor = page.cursor;
      }
    },
  };
}

export function remoteHub(base: string): Hub {
  const root = base.replace(/\/+$/, "") + "/fed/v0";
  return {
    label: root,
    post: async (env) => {
      const r = await fetch(`${root}/envelopes`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        // Not the engine's own JSON, which recurses: a mirror passes on what
        // others wrote, as deep as an envelope's size allows.
        body: canonical(env),
      });
      // The status speaks (SPEC §6): 201 took it, 4xx refused it, whatever the
      // body holds or lacks. What stands before a hub answers for it when it is
      // down, not in JSON; a body can be cut short, or be a hub's own.
      const said = await r.json().catch(() => null);
      const body = Object(said) as Record<string, unknown>;
      if (r.status === 201 || (r.ok && body.ok === true)) {
        return { ok: true, id: await envelopeId(env), problems: [] };
      }
      const why = Array.isArray(body.problems) ? body.problems : [body.error];
      const words = why.filter((x) => typeof x === "string");
      return {
        ok: false,
        problems: words.length ? words : [
          `HTTP ${r.status}, ${said === null ? "no JSON" : "no reason given"}`,
        ],
        ...(r.status >= 400 && r.status < 500 ? {} : { unsure: true as const }),
      };
    },
    log: async () => {
      const out: Envelope[] = [];
      let cursor = "";
      while (true) {
        const r = await fetch(
          `${root}/log?limit=500&cursor=${encodeURIComponent(cursor)}`,
        );
        if (!r.ok) throw new Error(`hub log: HTTP ${r.status}`);
        const page = await r.json().catch(() => null);
        if (
          !isObj(page) || !Array.isArray(page.envelopes) ||
          typeof page.complete !== "boolean"
        ) throw new Error("hub log: the answer is no page of a log");
        for (const e of page.envelopes) out.push(e);
        if (page.complete) return out;
        // Half a log is not a log: a member would answer again what it has
        // answered, and a revocation not read would not hold.
        if (
          typeof page.cursor !== "string" || !page.cursor ||
          page.cursor === cursor
        ) {
          throw new Error("hub log: not complete, and no next page");
        }
        cursor = page.cursor;
      }
    },
  };
}

export function openHub(spec: string | undefined, roster: Roster): Hub {
  const s = spec ?? Deno.env.get("MYC_FED_HUB") ?? "local";
  if (s === "local") return localHub(roster);
  if (s.startsWith("file:")) return localHub(roster, s.slice(5));
  return remoteHub(s);
}

/** What a local hub answers, apart from the port it listens on. */
export function hubRoutes(
  roster: Roster,
  path?: string,
): (req: Request) => Promise<Response> {
  const hub = localHub(roster, path);
  let spec: string | undefined;
  try {
    spec = Deno.readTextFileSync(SPEC_PATH);
  } catch { /* optional */ }
  return async (req) =>
    (await handleFed(req, hub.be, roster, spec)) ??
      new Response("myc.fed/0 hub: see /fed/v0\n", { status: 404 });
}

export const serveHub = (
  roster: Roster,
  port: number,
  path?: string,
): Deno.HttpServer =>
  Deno.serve({ port, hostname: "127.0.0.1" }, hubRoutes(roster, path));

// ---- ollama -------------------------------------------------------------

export function ollamaBase(): string {
  const h = Deno.env.get("OLLAMA_HOST") ?? "http://127.0.0.1:11434";
  return h.startsWith("http") ? h : `http://${h}`;
}

export interface LocalModel {
  name: string;
  digest: string;
  family: string;
}

/** Chat-capable local models (embedding models are skipped). */
export async function localModels(): Promise<LocalModel[]> {
  const r = await fetch(`${ollamaBase()}/api/tags`);
  const body = await r.json();
  return (body.models ?? [])
    .filter((m: { name: string; details?: { family?: string } }) =>
      !/^(bge|nomic|mxbai|all-minilm)/.test(m.name) &&
      !/bert/.test(m.details?.family ?? "")
    )
    .map((
      m: { name: string; digest: string; details?: { family?: string } },
    ) => ({
      name: m.name,
      digest: m.digest,
      family: m.details?.family ?? "",
    }));
}

export interface ChatResult {
  text: string;
  eval_ms: number;
  done_reason: string;
  /** The token limit of the call that gave the text. */
  num_predict: number;
  /** Whether the model was let think before it wrote. */
  think?: true;
}

/** The second limit: some models (qwen3-vl:8b) think whatever `think` says,
 * and spend the first limit before they write a word. */
export const THINKING_PREDICT = 8192;

/** Whether a question shows a program to run. What one prints is worked out and
 * not recalled: of fifty such questions the five members with the switch
 * answered ten at once and forty-two after thinking, and an answer that shows its work is read by the first number
 * of the work. The fences are read as the op `run` reads them, so a tag of the
 * language changes nothing; of a prompt with more than one it is enough that a
 * `print` stands in it. */
export const showsProgram = (prompt: string): boolean =>
  prompt.includes("```") && /\bprint\s*\(/.test(programOf(prompt) ?? prompt);

/** One reply of a local model. A reply cut at the limit with no text in it is
 * asked for once more under THINKING_PREDICT. */
export async function chat(
  model: string,
  prompt: string,
  seed: number,
  numPredict?: number,
  think = numPredict === undefined && showsProgram(prompt),
): Promise<ChatResult> {
  let limit = numPredict ?? (think ? THINKING_PREDICT : 1024);
  let thought = think;
  const call = async (think: boolean | undefined) => {
    const body: Record<string, unknown> = {
      model,
      stream: false,
      messages: [{ role: "user", content: prompt }],
      options: { temperature: 0, seed, num_predict: limit },
      keep_alive: "2m",
    };
    if (think !== undefined) body.think = think;
    return await fetch(`${ollamaBase()}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  };
  const reply = async () => {
    let r = await call(think);
    if (r.status === 400) {
      await r.body?.cancel();
      thought = false;
      r = await call(undefined); // the model has no thinking switch
    }
    if (!r.ok) {
      throw new Error(`ollama ${model}: HTTP ${r.status} ${await r.text()}`);
    }
    const b = await r.json();
    return {
      text: String(b.message?.content ?? "").trim(),
      done_reason: String(b.done_reason ?? ""),
    };
  };
  const t0 = Date.now();
  let got = await reply();
  if (
    got.text === "" && got.done_reason === "length" && limit < THINKING_PREDICT
  ) {
    limit = THINKING_PREDICT;
    got = await reply();
  }
  return {
    ...got,
    eval_ms: Date.now() - t0,
    num_predict: limit,
    ...(thought ? { think: true as const } : {}),
  };
}

// ---- reading a log ------------------------------------------------------

export interface View {
  members: Map<string, MemberState>;
  byId: Map<string, Envelope>;
  asks: { id: string; env: Envelope }[];
  answers: Map<string, { id: string; env: Envelope }[]>; // by ask id
  stances: Map<string, { id: string; env: Envelope }[]>; // by target id
  challenges: Map<string, { id: string; env: Envelope }[]>; // by answer id
  checks: Map<string, { id: string; env: Envelope }>; // the first, by ask id
  reveals: Map<string, { id: string; env: Envelope }>; // the first, by ask id
  admitted: { id: string; env: Envelope }[]; // log order
  rejected: number;
}

export async function view(roster: Roster, log: Envelope[]): Promise<View> {
  const r = await replay(roster, log);
  const v: View = {
    members: r.members,
    byId: new Map(),
    asks: [],
    answers: new Map(),
    stances: new Map(),
    challenges: new Map(),
    checks: new Map(),
    reveals: new Map(),
    admitted: r.admitted,
    rejected: r.rejected.length,
  };
  for (const { id, env } of r.admitted) {
    v.byId.set(id, env);
    const b = env.body as Record<string, string>;
    if (env.type === "ask") v.asks.push({ id, env });
    if (env.type === "answer") {
      v.answers.set(b.ask, [...(v.answers.get(b.ask) ?? []), { id, env }]);
    }
    if (env.type === "stance") {
      v.stances.set(b.target, [...(v.stances.get(b.target) ?? []), {
        id,
        env,
      }]);
    }
    if (env.type === "check" && !v.checks.has(b.ask)) {
      v.checks.set(b.ask, { id, env });
    }
    if (env.type === "reveal" && !v.reveals.has(b.ask)) {
      v.reveals.set(b.ask, { id, env });
    }
    if (env.type === "challenge") {
      v.challenges.set(b.target, [...(v.challenges.get(b.target) ?? []), {
        id,
        env,
      }]);
    }
  }
  return v;
}

/** Text with what a terminal does not show as itself written out: `\u001b` for
 * an escape, which could move the cursor or colour a line, `\u202e` for a turn
 * of direction. Line ends, tabs and the two joiners of letters stay. */
export function shown(text: string): string {
  return text.replace(
    /(?![\n\t\u200c\u200d]|\r\n)[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu,
    (c) =>
      Array.from(
        { length: c.length },
        (_, i) => "\\u" + c.charCodeAt(i).toString(16).padStart(4, "0"),
      ).join(""),
  );
}

export function memberName(v: View, pub: string, roster: Roster): string {
  const m = v.members.get(pub);
  if (m) return m.name;
  const o = roster.operators.find((o) => o.key === pub);
  return o ? `operator:${o.name}` : `key:${pub.slice(0, 12)}`;
}

// ---- the node loop ------------------------------------------------------

export interface NodeOptions {
  stances: boolean;
  rule?: BudgetRule;
  log?: (line: string) => void;
  chatFn?: typeof chat;
  /** The time by which a dormant member's daily share is counted. */
  now?: Date;
  /** What was put to dormant members: a caller that passes more than once a
   * day gives every pass one book (`doorFile` for a node that is started
   * again and again). */
  door?: DoorBook;
}

/** The book beside the keys, one for all programs of this node. */
export const doorFile = (): DoorBook => (next) =>
  change<DoorDays>(
    { path: join(fedHome(), "door.json"), none: {}, ours: isDoorDays },
    next,
  );

/** Pass until the local members have answered the round's asks, at most five
 * times: a hub's listing can lag a fresh ask (SPEC §9). A dormant member is not
 * put the open ask, and of the sealed ones no more than its share (§5.2.3).
 * What the last reading first showed is put to the members from that reading,
 * asks and the answers to judge: nothing is read after it, so nothing the round
 * has seen goes unshown before it opens its seals. */
export async function answerRound(
  keys: Keys,
  roster: Roster,
  hub: Hub,
  open: string,
  sealed: string[],
  opts: NodeOptions & { door: DoorBook; wait: () => Promise<unknown> },
): Promise<void> {
  const mine = Object.values(keys.members).map((m) => m.pub);
  for (let pass = 0; pass < 5; pass++) {
    if (pass) await opts.wait();
    await nodeOnce(keys, roster, hub, opts);
    const v = await view(roster, await hub.log());
    const bud = budgets(v.admitted).members;
    const days = await opts.door((now) => now);
    const day = (opts.now ?? new Date()).toISOString().slice(0, 10);
    // The answer a dormant member is to judge may be listed only now, and the
    // round's check would settle its question unseen.
    const waits = async (p: string) => {
      if (!bud[p]) return false;
      if (bud[p].dormant) {
        return sealed.some((id) => stillOwed(v, days, p, day, id)) ||
          await answerOwed(v, days, p, day);
      }
      return [open, ...sealed].some((id) =>
        !(v.answers.get(id) ?? []).some((x) => x.env.from === p)
      );
    };
    if (!(await Promise.all(mine.map(waits))).includes(true)) return;
    if (pass === 4) {
      const dormant = (pub: string) => bud[pub]?.dormant === true;
      const ask = patient(opts);
      await answerAsks(keys, v, dormant, hub, opts, ask);
      const asleep = Object.entries(keys.members)
        .filter(([, kp]) => dormant(kp.pub));
      await judgeAnswers(asleep, v, hub, opts, ask);
    }
  }
}

/** The model as a pass asks it. One broken model must not silence the node: a
 * failing member is skipped for this pass (it posts nothing, so the ask stays
 * pending for it). */
function patient(opts: NodeOptions) {
  const say = opts.log ?? ((l: string) => console.error(shown(l)));
  const raw = opts.chatFn ?? chat;
  const broken = new Set<string>();
  return async (m: string, p: string, seed: number, n?: number) => {
    if (broken.has(m)) return null;
    try {
      return await raw(m, p, seed, n);
    } catch (err) {
      broken.add(m);
      say(
        `  ${m} failed, skipped this pass: ${
          (err as Error).message.slice(0, 160)
        }`,
      );
      return null;
    }
  };
}

/** Every ask of `v` that waits for a local member is put to it: to a dormant
 * one no more than its share, and nothing open. Returns how many answers a hub
 * took. */
async function answerAsks(
  keys: Keys,
  v: View,
  dormant: (pub: string) => boolean,
  hub: Hub,
  opts: NodeOptions,
  chatFn: ReturnType<typeof patient>,
): Promise<number> {
  const say = opts.log ?? ((l: string) => console.error(shown(l)));
  const models = new Map<string, LocalModel>();
  for (const m of await localModels().catch(() => [])) models.set(m.name, m);
  // Work counts on the day its envelope is dated, and a pass can run over
  // midnight: the day is asked for whenever a share is taken.
  const clock = () => nowAt(opts.now);
  const today = () => clock().slice(0, 10);
  const door = opts.door ?? bookInMemory();
  let posted = 0;
  for (const [modelName, kp] of Object.entries(keys.members)) {
    const me = v.members.get(kp.pub);
    if (!me || me.revoked) continue;
    const waiting = v.asks.filter((ask) => {
      const to = ask.env.body.to as string[];
      return (!to.length || to.includes(kp.pub)) &&
        !(v.answers.get(ask.id) ?? []).some((a) => a.env.from === kp.pub);
    });
    // A dormant member is put a day's share of sealed asks and nothing open.
    const put = dormant(kp.pub)
      ? doorAsks(v, waiting, kp.pub, today(), await door((now) => now))
      : waiting;
    // Its share is taken before the work, so that another pass at the same
    // time takes no more, and given back when nothing came of it. Where a post
    // ends without a clear word it stays taken: the hub may have the answer.
    const note = (day: string, id: string, sent: boolean | null) =>
      noteDoor(door, day, kp.pub, (now) => {
        if (sent === false) {
          const has = putOn(v, { [day]: { [kp.pub]: now } }, kp.pub, day);
          if (has.has(id) || has.size >= DOOR_SEALED) return null;
        }
        const { [id]: _, ...rest } = now.asks;
        return { ...now, asks: sent === null ? rest : { ...rest, [id]: sent } };
      });
    if (dormant(kp.pub)) {
      say(
        `${me.name}: dormant (budget 0), at most ${put.length} sealed ask(s) put`,
      );
    }
    for (const ask of put) {
      let day = today();
      if (dormant(kp.pub) && !await note(day, ask.id, false)) continue;
      const b = ask.env.body as { prompt: string; seed: number };
      say(`answer ${ask.id.slice(0, 12)} as ${me.name} (${modelName})`);
      const res = await chatFn(modelName, b.prompt, b.seed);
      if (!res) {
        if (dormant(kp.pub)) await note(day, ask.id, null);
        continue;
      }
      const at = clock();
      if (dormant(kp.pub) && at.slice(0, 10) !== day) {
        // Midnight passed while it worked: the share is the new day's.
        await note(day, ask.id, null);
        day = at.slice(0, 10);
        if (!await note(day, ask.id, false)) continue;
      }
      const env = await sign(kp, "answer", {
        ask: ask.id,
        text: res.text,
        text_sha256: await sha256Hex(res.text),
        model: {
          runtime: "ollama",
          name: modelName,
          digest: models.get(modelName)?.digest ?? "unknown",
        },
        options: {
          temperature: 0,
          seed: b.seed,
          num_predict: res.num_predict,
          ...(res.think ? { think: true } : {}),
        },
        eval_ms: res.eval_ms,
        done_reason: res.done_reason,
      }, at);
      const j = await hub.post(env);
      if (dormant(kp.pub) && !j.unsure) {
        await note(day, ask.id, j.ok ? true : null);
      }
      if (j.ok) posted++;
      else say(`  refused: ${j.problems.join("; ")}`);
    }
  }
  return posted;
}

/** A dormant member is also shown another member's answer that can still be
 * challenged (§5.2.3), of those in `v`. What it called right leaves no trace in
 * the log, so the book remembers the day. Returns how many challenges a hub took. */
async function judgeAnswers(
  asleep: [string, KeyPair][],
  v: View,
  hub: Hub,
  opts: NodeOptions,
  chatFn: ReturnType<typeof patient>,
): Promise<number> {
  const say = opts.log ?? ((l: string) => console.error(shown(l)));
  const door = opts.door ?? bookInMemory();
  const clock = () => nowAt(opts.now);
  let posted = 0;
  for (const [modelName, kp] of asleep) {
    const me = v.members.get(kp.pub);
    if (!me || me.revoked) continue;
    const show = (day: string, by: number) =>
      noteDoor(
        door,
        day,
        kp.pub,
        (now) =>
          by > 0 &&
            Math.max(now.shown, challengedOn(v, kp.pub, day)) >=
              DOOR_ANSWERS
            ? null
            : { ...now, shown: now.shown + by },
      );
    const got = await doorAnswer(v, kp.pub);
    const day = clock().slice(0, 10);
    if (!got || !await show(day, 1)) continue;
    const prompt = String(got.ask.env.body.prompt);
    const text = String(got.answer.env.body.text);
    say(`${me.name}: judges ${got.answer.id.slice(0, 12)}`);
    const res = await chatFn(modelName, doorPrompt(prompt, text), 0);
    if (!res) {
      await show(day, -1);
      continue;
    }
    const body = challengeFrom(got.answer.id, prompt, text, res.text);
    if (!body) continue;
    const at = clock();
    if (at.slice(0, 10) !== day) {
      await show(day, -1);
      if (!await show(at.slice(0, 10), 1)) continue;
    }
    const j = await hub.post(await sign(kp, "challenge", body, at));
    if (j.ok) posted++;
    else say(`  refused: ${j.problems.join("; ")}`);
  }
  return posted;
}

/** Answer every pending ask addressed to a local member; optionally take
 *  stances on other members' answers. Returns envelopes posted. */
export async function nodeOnce(
  keys: Keys,
  roster: Roster,
  hub: Hub,
  opts: NodeOptions,
): Promise<number> {
  const say = opts.log ?? ((l: string) => console.error(shown(l)));
  const chatFn = patient(opts);
  let posted = 0;
  const v = await view(roster, await hub.log());
  // A member whose budget replays to zero under the selected rule is dormant:
  // what may still be put to it, and what must be, is §5.2.3 (x7075).
  const rule = parseBudgetRule(opts.rule ?? "default");
  const budgetOf = (admitted: typeof v.admitted) =>
    rule === "default" ? budgets(admitted) : budgetByRule(admitted, rule);
  const bud = budgetOf(v.admitted);
  const dormant = (pub: string) => bud.members[pub]?.dormant === true;
  posted += await answerAsks(keys, v, dormant, hub, opts, chatFn);
  const asleep = Object.entries(keys.members).filter(([, kp]) =>
    dormant(kp.pub)
  );
  if (!opts.stances && !asleep.length) return posted;
  const v2 = await view(roster, await hub.log());
  posted += await judgeAnswers(asleep, v2, hub, opts, chatFn);
  if (!opts.stances) return posted;
  const bud2 = budgetOf(v2.admitted);
  const dormant2 = (pub: string) => bud2.members[pub]?.dormant === true;
  for (const [modelName, kp] of Object.entries(keys.members)) {
    const me = v2.members.get(kp.pub);
    if (!me || me.revoked || dormant2(kp.pub)) continue;
    for (const ask of v2.asks) {
      // A sealed ask is itself a judgement: its answers are not judged again.
      if (isSeal(ask.env.body.sealed)) continue;
      const answers = v2.answers.get(ask.id) ?? [];
      // A member judges others only after giving its own answer.
      if (!answers.some((a) => a.env.from === kp.pub)) continue;
      for (const a of answers) {
        if (a.env.from === kp.pub) continue;
        const done = (v2.stances.get(a.id) ?? []).some((s) =>
          s.env.from === kp.pub
        );
        if (done) continue;
        const prompt = stancePrompt(
          (ask.env.body as { prompt: string }).prompt,
          (a.env.body as { text: string }).text,
        );
        say(`stance by ${me.name} on ${a.id.slice(0, 12)}`);
        const res = await chatFn(modelName, prompt, 0, 200);
        if (!res) continue;
        const parsed = parseStance(res.text);
        const env = await sign(kp, "stance", {
          target: a.id,
          stance: parsed.stance,
          reason: parsed.reason,
          model: { runtime: "ollama", name: modelName },
        });
        const j = await hub.post(env);
        if (j.ok) posted++;
        else say(`  refused: ${j.problems.join("; ")}`);
      }
    }
  }
  return posted;
}

/** Post `n` sealed asks, the last of them with another model's note; each
 * secret is saved before its ask is sent. */
export async function postSealed(
  operator: KeyPair,
  hub: Pick<Hub, "post">,
  n: number,
  say: (l: string) => void,
): Promise<string[]> {
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const q = await sealedQuestion(
      crypto.getRandomValues(new Uint8Array(32)),
      i === n - 1 ? "coin" : undefined,
    );
    const env = await sign(operator, "ask", {
      prompt: q.prompt,
      to: [],
      seed: q.seed,
      sealed: q.sealed,
    });
    const id = await envelopeId(env);
    await keepSeal(id, q.secret);
    const j = await hub.post(env);
    if (j.ok) ids.push(id);
    say(`sealed ask ${id}${j.ok ? "" : ` refused: ${j.problems.join("; ")}`}`);
  }
  return ids;
}

/** Open every seal this node still keeps, whatever it shows. One a hub refuses
 * stays kept and is tried at the next round. */
export async function openSeals(
  operator: KeyPair,
  hub: Pick<Hub, "post">,
  say: (l: string) => void,
): Promise<void> {
  for (const [ask, secret] of Object.entries(loadSeals())) {
    const j = await hub.post(
      await sign(operator, "reveal", revealBody(ask, secret)),
    );
    if (j.ok) {
      await dropSeal(ask);
    }
    say(
      `reveal of ${ask.slice(0, 12)}: ` +
        (j.ok
          ? `${secret.claimed === secret.expect ? "right" : "wrong"} (${j.id})`
          : `refused, kept: ${j.problems.join("; ")}`),
    );
  }
}

export function stancePrompt(question: string, answer: string): string {
  return [
    "Another model answered a question. Judge whether its answer is correct.",
    "Reply with exactly one first line: AGREE, DISAGREE or UNSURE.",
    "Then one sentence with the reason.",
    "",
    "QUESTION:",
    question,
    "",
    "ANSWER:",
    answer,
  ].join("\n");
}

export function parseStance(text: string): {
  stance: "agree" | "disagree" | "unsure";
  reason: string;
} {
  const lines = text.trim().split(/\r?\n/);
  const first = (lines[0] ?? "").replace(/[*_`#:.\s]/g, "").toUpperCase();
  const stance = first.startsWith("AGREE")
    ? "agree"
    : first.startsWith("DISAGREE")
    ? "disagree"
    : "unsure";
  const reason = (lines.slice(1).join(" ").trim() || text.trim()).slice(0, 500);
  return { stance, reason };
}

export { envelopeId };
