// myc/src/x7020_fed_node.ts — a myc.fed/0 node: an operator's machine that
// binds its local models as members and answers asks addressed to them.
//
// The node only ever talks outward (to a hub); the models' runtime is never
// exposed. Keys live outside the repository, in $MYC_FED_HOME (default
// ~/.myc/fed/keys.json, mode 0600).

import { dirname, fromFileUrl, join } from "jsr:@std/path@1.1.4";
import { budgets } from "./x7060_fed_budget.ts";
import {
  budgetByRule,
  type BudgetRule,
  parseBudgetRule,
} from "./x7070_fed_selection.ts";
import { revealBody, type Sealed, sealedQuestion } from "./x7055_fed_seal.ts";
import { isSeal } from "./x7050_fed_check.ts";
import {
  challengedOn,
  challengeFrom,
  DOOR_ANSWERS,
  doorAnswer,
  doorAsks,
  doorPrompt,
} from "./x7075_fed_door.ts";
import {
  type Envelope,
  envelopeId,
  generateKeyPair,
  type KeyPair,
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

export function loadRoster(path = ROSTER_PATH): Roster {
  return JSON.parse(Deno.readTextFileSync(path)) as Roster;
}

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

export function loadKeys(): Keys | null {
  try {
    return JSON.parse(Deno.readTextFileSync(join(fedHome(), "keys.json")));
  } catch {
    return null;
  }
}

export function saveKeys(k: Keys): void {
  Deno.mkdirSync(fedHome(), { recursive: true, mode: 0o700 });
  const p = join(fedHome(), "keys.json");
  Deno.writeTextFileSync(p, JSON.stringify(k, null, 2) + "\n", { mode: 0o600 });
  Deno.chmodSync(p, 0o600);
}

/** Secrets of sealed asks this node has posted and not opened yet, by ask id.
 * Written before the ask is posted: a round that dies loses no seal. */
export function loadSeals(): Record<string, Sealed> {
  try {
    return JSON.parse(Deno.readTextFileSync(join(fedHome(), "seals.json")));
  } catch (err) {
    if (err instanceof Deno.errors.NotFound) return {};
    throw err;
  }
}

export function saveSeals(s: Record<string, Sealed>): void {
  const p = join(fedHome(), "seals.json");
  Deno.writeTextFileSync(p + ".new", JSON.stringify(s, null, 2) + "\n", {
    mode: 0o600,
  });
  Deno.renameSync(p + ".new", p);
}

export async function initKeys(node: string): Promise<Keys> {
  const prior = loadKeys();
  if (prior) return prior;
  const k: Keys = { node, operator: await generateKeyPair(), members: {} };
  saveKeys(k);
  return k;
}

// ---- hubs ---------------------------------------------------------------

export interface Hub {
  post(env: Envelope): Promise<Judgement>;
  log(): Promise<Envelope[]>;
  label: string;
}

/** A JSON file holding a MemoryBackend map, under the same admission rule. */
export class FileBackend extends MemoryBackend {
  constructor(public path: string) {
    let entries: [string, string][] = [];
    try {
      entries = Object.entries(JSON.parse(Deno.readTextFileSync(path)));
    } catch { /* new hub */ }
    super(new Map(entries));
  }
  override async put(k: string, v: string) {
    await super.put(k, v);
    Deno.mkdirSync(dirname(this.path), { recursive: true });
    const tmp = this.path + ".tmp";
    Deno.writeTextFileSync(
      tmp,
      JSON.stringify(Object.fromEntries(this.map)) + "\n",
    );
    Deno.renameSync(tmp, this.path);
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
        body: JSON.stringify(env),
      });
      const body = await r.json();
      return {
        ok: !!body.ok,
        id: body.id,
        problems: body.problems ?? (body.error ? [body.error] : []),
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
        const page = await r.json();
        out.push(...page.envelopes);
        if (page.complete || !page.cursor) return out;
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

export function serveHub(
  roster: Roster,
  port: number,
  path?: string,
): Deno.HttpServer {
  const hub = localHub(roster, path);
  let spec: string | undefined;
  try {
    spec = Deno.readTextFileSync(SPEC_PATH);
  } catch { /* optional */ }
  return Deno.serve(
    { port, hostname: "127.0.0.1" },
    async (req) =>
      (await handleFed(req, hub.be, roster, spec)) ??
        new Response("myc.fed/0 hub: see /fed/v0\n", { status: 404 }),
  );
}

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
}

/** The second limit: some models (qwen3-vl:8b) think whatever `think` says,
 * and spend the first limit before they write a word. */
export const THINKING_PREDICT = 8192;

/** One reply of a local model. A reply cut at the limit with no text in it is
 * asked for once more under THINKING_PREDICT. */
export async function chat(
  model: string,
  prompt: string,
  seed: number,
  numPredict = 1024,
): Promise<ChatResult> {
  let limit = numPredict;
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
    let r = await call(false);
    if (r.status === 400) {
      await r.body?.cancel();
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
  return { ...got, eval_ms: Date.now() - t0, num_predict: limit };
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
  /** Answers shown to dormant members, by day and key: a caller that passes
   * more than once a day keeps one map for all its passes. */
  shown?: Map<string, number>;
}

/** Answer every pending ask addressed to a local member; optionally take
 *  stances on other members' answers. Returns envelopes posted. */
export async function nodeOnce(
  keys: Keys,
  roster: Roster,
  hub: Hub,
  opts: NodeOptions,
): Promise<number> {
  const say = opts.log ?? ((l: string) => console.error(l));
  const raw = opts.chatFn ?? chat;
  // One broken model must not silence the node: a failing member is skipped
  // for this pass (it posts nothing, so the ask stays pending for it).
  const broken = new Set<string>();
  const chatFn = async (m: string, p: string, seed: number, n?: number) => {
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
  const models = new Map<string, LocalModel>();
  for (const m of await localModels().catch(() => [])) models.set(m.name, m);
  let posted = 0;
  const v = await view(roster, await hub.log());
  // A member whose budget replays to zero under the selected rule is dormant:
  // what may still be put to it, and what must be, is §5.2.2 (x7075).
  const rule = parseBudgetRule(opts.rule ?? "default");
  const bud = rule === "default"
    ? budgets(v.admitted)
    : budgetByRule(v.admitted, rule);
  const dormant = (pub: string) => bud.members[pub]?.dormant === true;
  const day = (opts.now ?? new Date()).toISOString().slice(0, 10);
  for (const [modelName, kp] of Object.entries(keys.members)) {
    const me = v.members.get(kp.pub);
    if (!me || me.revoked) continue;
    const waiting = v.asks.filter((ask) => {
      const to = ask.env.body.to as string[];
      return (!to.length || to.includes(kp.pub)) &&
        !(v.answers.get(ask.id) ?? []).some((a) => a.env.from === kp.pub);
    });
    // A dormant member is put a day's share of sealed asks and nothing open.
    const put = dormant(kp.pub) ? doorAsks(v, waiting, kp.pub, day) : waiting;
    if (dormant(kp.pub)) {
      say(`${me.name}: dormant (budget 0), ${put.length} sealed ask(s) put`);
    }
    for (const ask of put) {
      const b = ask.env.body as { prompt: string; seed: number };
      say(`answer ${ask.id.slice(0, 12)} as ${me.name} (${modelName})`);
      const res = await chatFn(modelName, b.prompt, b.seed);
      if (!res) continue;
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
        },
        eval_ms: res.eval_ms,
        done_reason: res.done_reason,
      });
      const j = await hub.post(env);
      if (j.ok) posted++;
      else say(`  refused: ${j.problems.join("; ")}`);
    }
  }
  const asleep = Object.entries(keys.members).filter(([, kp]) =>
    dormant(kp.pub)
  );
  if (!opts.stances && !asleep.length) return posted;
  const v2 = await view(roster, await hub.log());
  // It is also shown another member's answer that can still be challenged. What
  // it called right leaves no trace in the log, so `shown` remembers the day.
  const shown = opts.shown ?? new Map<string, number>();
  for (const [modelName, kp] of asleep) {
    const me = v2.members.get(kp.pub);
    const key = `${day} ${kp.pub}`;
    const used = Math.max(
      shown.get(key) ?? 0,
      challengedOn(v2, kp.pub, day),
    );
    if (!me || me.revoked || used >= DOOR_ANSWERS) continue;
    const got = await doorAnswer(v2, kp.pub);
    if (!got) continue;
    const prompt = String(got.ask.env.body.prompt);
    const text = String(got.answer.env.body.text);
    say(`${me.name}: judges ${got.answer.id.slice(0, 12)}`);
    const res = await chatFn(modelName, doorPrompt(prompt, text), 0);
    if (!res) continue;
    shown.set(key, used + 1);
    const body = challengeFrom(got.answer.id, prompt, text, res.text);
    if (!body) continue;
    const j = await hub.post(await sign(kp, "challenge", body));
    if (j.ok) posted++;
    else say(`  refused: ${j.problems.join("; ")}`);
  }
  if (!opts.stances) return posted;
  for (const [modelName, kp] of Object.entries(keys.members)) {
    const me = v2.members.get(kp.pub);
    if (!me || me.revoked || dormant(kp.pub)) continue;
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

/** Post `n` sealed asks; each secret is saved before its ask is sent. */
export async function postSealed(
  operator: KeyPair,
  hub: Pick<Hub, "post">,
  n: number,
  say: (l: string) => void,
): Promise<string[]> {
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const q = await sealedQuestion(crypto.getRandomValues(new Uint8Array(32)));
    const env = await sign(operator, "ask", {
      prompt: q.prompt,
      to: [],
      seed: q.seed,
      sealed: q.sealed,
    });
    const id = await envelopeId(env);
    saveSeals({ ...loadSeals(), [id]: q.secret });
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
      const { [ask]: _, ...rest } = loadSeals();
      saveSeals(rest);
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
