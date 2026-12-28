// tests/fed_cli_test.ts — the command line as a person or a program reads it.
// What the reading commands print of the shared vectors' log is held byte for
// byte in tests/vectors/cli.txt (MYC_CLI_WRITE=1 writes it anew: read the
// difference before you keep it). The writing commands go once through a node
// of their own, against a model that is ten lines here.

import { globToRegExp, join } from "jsr:@std/path@1.1.4";
import {
  canonical,
  type Envelope,
  envelopeId,
  type Json,
  type KeyPair,
  keyPairFromSeed,
  sha256Hex,
  sign,
} from "../src/x7000_fed_envelope.ts";
import type { Roster } from "../src/x7010_fed_hub.ts";
import { localHub } from "../src/x7020_fed_node.ts";
import { revealBody, sealedQuestion } from "../src/x7055_fed_seal.ts";
import { main } from "../src/x7030_fed_cli.ts";

const failures: string[] = [];
function check(id: string, ok: boolean, detail = ""): void {
  console.log((ok ? "ok   " : "FAIL ") + id + (ok ? "" : `: ${detail}`));
  if (!ok) failures.push(id);
}

interface Ran {
  code: number;
  out: string;
  err: string;
}
class Exit extends Error {
  constructor(public code: number) {
    super(`exit ${code}`);
  }
}
/** One command in this process: what it printed, and the code it ended with. */
async function fed(...argv: string[]): Promise<Ran> {
  const r: Ran = { code: 0, out: "", err: "" };
  const was = { log: console.log, error: console.error, exit: Deno.exit };
  console.log = (x = "") => void (r.out += `${x}\n`);
  console.error = (x = "") => void (r.err += `${x}\n`);
  Deno.exit = ((code = 0) => {
    throw new Exit(code);
  }) as typeof Deno.exit;
  try {
    await main(argv);
  } catch (err) {
    r.code = err instanceof Exit ? err.code : -1;
    if (!(err instanceof Exit)) r.err += `fell: ${(err as Error).message}\n`;
  } finally {
    console.log = was.log;
    console.error = was.error;
    Deno.exit = was.exit;
  }
  return r;
}

const HERE = new URL("./vectors/", import.meta.url);
const vectors = JSON.parse(
  Deno.readTextFileSync(new URL("fed0.json", HERE)),
) as { roster: Roster; log: { envelope: Envelope; verdict: string }[] };

const ASK = "How many letters 'r' are in 'raspberry'?";

/** A log in which one member falls silent for a month and comes back by a
 * sealed ask, one keeps working, and one is revoked. */
async function quiet(): Promise<{ roster: Roster; log: Envelope[] }> {
  const [op, a, b, c] = await Promise.all(
    ["01", "0a", "0b", "0c"].map((x) => keyPairFromSeed(x.repeat(32))),
  );
  const log: Envelope[] = [];
  const put = async (
    day: string,
    kp: KeyPair,
    type: Envelope["type"],
    body: { [k: string]: Json },
  ) => {
    const at = `2026-${day}T00:00:${String(log.length).padStart(2, "0")}Z`;
    log.push(await sign(kp, type, body, at));
    return await envelopeId(log.at(-1)!);
  };
  for (const [kp, name] of [[a, "ann"], [b, "bob"], [c, "cy"]] as const) {
    await put("11-01", op, "card", {
      member: kp.pub,
      name,
      node: "n",
      model: { runtime: "ollama", name, digest: "d" },
    });
  }
  const answer = async (day: string, kp: KeyPair, ask: string, text: string) =>
    await put(day, kp, "answer", {
      ask,
      text,
      text_sha256: await sha256Hex(text),
      eval_ms: 5,
    });
  for (
    const [day, texts] of [
      ["11-02", ["2, I think", "3", "2 of them"]],
      ["12-01", ["", "3", ""]],
    ] as const
  ) {
    const ask = await put(day, op, "ask", { prompt: ASK, to: [], seed: 1 });
    for (const [i, kp] of [a, b, c].entries()) {
      if (!texts[i]) continue;
      const id = await answer(day, kp, ask, texts[i]);
      if (i === 0) {
        await put(day, b, "stance", {
          target: id,
          stance: "disagree",
          reason: "I count three",
        });
      }
    }
    await put(day, op, "check", {
      ask,
      check: { op: "count", text: "raspberry", needle: "r" },
      expect: 3,
    });
  }
  const sealed = async (
    day: string,
    first: number,
    says: [KeyPair, string][],
  ) => {
    const q = await sealedQuestion(new Uint8Array(32).fill(first), "wrong");
    const ask = await put(day, op, "ask", {
      prompt: q.prompt,
      to: [],
      seed: q.seed,
      sealed: q.sealed,
    });
    for (const [kp, text] of says) await answer(day, kp, ask, text);
    await put(day, op, "reveal", revealBody(ask, q.secret));
  };
  await sealed("12-10", 1, [[a, "WRONG"], [b, "RIGHT"]]);
  await sealed("12-11", 2, [[a, "RIGHT"], [b, "WRONG"]]);
  await put("12-12", op, "revoke", { member: c.pub });
  return {
    roster: {
      v: "myc.fed/0",
      operators: [{ key: op.pub, name: "o", since: "2026-01-01" }],
    },
    log,
  };
}

/** What a member wrote to pass for this program: colours, a turn of direction,
 * a line of its own under the answer. None of it reaches the terminal as such. */
async function dressed(home: string): Promise<void> {
  const [op, a, b] = await Promise.all(
    ["01", "0a", "0b"].map((x) => keyPairFromSeed(x.repeat(32))),
  );
  const forged = "\u001b[2K## bob  [000000000000]  agree 9 / disagree 0";
  const answered = `3\r\n${forged}\n\u202echeck: right\u{e0041}\u009b1m`;
  const roster = {
    v: "myc.fed/0",
    operators: [{ key: op.pub, name: "o", since: "2026-01-01" }],
  } as Roster;
  const hub = localHub(roster, join(home, "dressed.json"));
  const members = join(home, "dressed-roster.json");
  Deno.writeTextFileSync(members, JSON.stringify(roster));
  const put = async (
    kp: KeyPair,
    type: Envelope["type"],
    body: { [k: string]: Json },
  ) => {
    const j = await hub.post(
      await sign(kp, type, body, "2026-12-01T00:00:00Z"),
    );
    if (!j.ok) throw new Error(j.problems.join("; "));
    return j.id!;
  };
  for (const [kp, name] of [[a, "ann"], [b, "bob"]] as const) {
    const model = { runtime: "ollama", name, digest: "d" };
    await put(op, "card", { member: kp.pub, name, node: "n", model });
  }
  const ask = await put(op, "ask", {
    prompt: "One?\n## ann \u200d",
    to: [],
    seed: 1,
  });
  const answer = await put(a, "answer", {
    ask,
    text: answered,
    text_sha256: await sha256Hex(answered),
    eval_ms: "1 ms\n## bob",
    options: { seed: 1 },
  });
  await put(b, "stance", {
    target: answer,
    stance: "agree",
    reason: "yes\n   - ann: disagree",
  });
  const given = ["--hub", `file:${join(home, "dressed.json")}`, "--roster"];
  const r = await fed("show", ask, ...given, members);
  const ours = r.out.split("\n").filter((l) => /^(#|check| {3}- )/.test(l));
  check(
    "CLI-DRESSED",
    // deno-lint-ignore no-control-regex
    !/[\u001b\u009b\u202e\u{e0041}]/u.test(r.out) &&
      r.out.includes("> \\u001b[2K## bob") &&
      r.out.includes("> \\u202echeck: right\\udb40\\udc41\\u009b1m") &&
      r.out.includes("> ## ann \u200d\n") &&
      ours.length === 3 && ours[1].startsWith("## ann  [") &&
      !ours[1].includes(" ms") &&
      ours[2] === "   - bob: agree — yes\\n   - ann: disagree",
    JSON.stringify(r.out),
  );
  const json = JSON.parse(
    (await fed("show", ask, "--json", ...given, members)).out,
  );
  check("CLI-DRESSED-JSON", json.answers[0].body.text === answered);
  const again = await fed("replay", answer, ...given, members);
  check(
    "CLI-REPLAY-WHAT",
    again.code === 1 && again.err.includes("does not say how to run it again"),
    again.err,
  );
}

/** The text kept in tests/vectors under `name` is what was printed now. */
function kept(id: string, name: string, text: string): void {
  const at = new URL(name, HERE);
  if (Deno.env.get("MYC_CLI_WRITE")) Deno.writeTextFileSync(at, text);
  const now = text.split("\n"), was = Deno.readTextFileSync(at).split("\n");
  const i = now.findIndex((l, n) => l !== was[n]);
  check(
    id,
    i < 0 && now.length === was.length,
    `line ${i + 1}: ${now[i]} | kept: ${was[i]}`,
  );
}
const told = (c: string[], r: Ran) =>
  `$ fed ${c.join(" ")}\n${r.out}${r.err}` +
  (r.code ? `(exit ${r.code})\n` : "") + "\n";

/** Every reading command over two logs that never change. */
async function shown(home: string): Promise<void> {
  let text = "";
  const logs = {
    vectors: {
      roster: vectors.roster,
      log: vectors.log.map((x) => x.envelope),
    },
    quiet: await quiet(),
  };
  for (const [name, { roster, log }] of Object.entries(logs)) {
    const members = join(home, `${name}-roster.json`);
    Deno.writeTextFileSync(members, JSON.stringify(roster));
    const path = join(home, `${name}.json`);
    const hub = localHub(roster, path);
    const asks: string[] = [];
    for (const env of log) {
      const j = await hub.post(env);
      if (j.ok && env.type === "ask") asks.push(j.id!);
      if (!j.ok && name === "quiet") throw new Error(j.problems.join("; "));
    }
    const day = ["--as-of", "2026-12-31"], slept = ["--as-of", "2026-12-09"];
    const floor = ["--rule", "canary-door"];
    const commands: string[][] = [
      ["members"],
      ["members", "--json"],
      ["budget", ...day],
      ["budget", ...slept],
      ["budget", "--json", ...day],
      ["budget", ...floor, ...day],
      ["budget", ...floor, "--json", ...day],
      ["silence", ...day],
      ["silence", ...slept],
      ["silence", ...floor, ...day],
      ["silence", "--json", ...slept],
      ["witnesses", ...day],
      ["witnesses", ...floor, "--window", "60", ...day],
      ["witnesses", "--json", ...day],
      ["diversity", "--min-shared", "1", "--threshold-bps", "1", ...day],
      ["diversity", "--json", ...day],
      ["catches"],
      ["catches", "--json"],
      ["verify"],
      ...asks.map((id) => ["show", id]),
      ["show", asks[0].slice(0, 9), "--json"],
      ...["budget", "silence", "witnesses", "node"].flatMap((c) => [
        [c, "--rule", "none"],
        [c, "--rule="],
      ]),
      ["verify", "--rule="],
      ["status", "--rule", ""],
      ["show", "zz"],
    ];
    text += `==== ${name}\n\n`;
    for (const c of commands) {
      const more = ["--hub", `file:${path}`, "--roster", members];
      text += told(c, await fed(...c, ...more));
    }
  }
  kept("CLI-SHOWS", "cli-shows.txt", text.replaceAll(home, "HOME"));
}

/** A node of its own goes through every command that writes. What differs from
 * run to run (ids, keys, times, what a coin fell to) is one word here. */
async function walked(home: string): Promise<void> {
  const env = { MYC_FED_HOME: join(home, "node"), OLLAMA_HOST: "" };
  const was = Object.keys(env).map((k) => [k, Deno.env.get(k)] as const);
  const wasFetch = globalThis.fetch;
  // The public store holds one record, open as long as nothing closes it.
  const record = {
    kind: "entity",
    actor: "a",
    schema: "obligation@2",
    lineage: null,
    body: { state: "open", text: "Half of n, rounded down." },
  };
  const question = {
    repository: "o/r",
    record: await sha256Hex(canonical(record)),
    name: "half",
    params: ["n"],
    coding: "n is a whole number.",
    tests: ["half(4) == 2"],
    reference: "def half(n):\n    return n // 2\n",
    grid: [[0, 1, 2, 3]],
    expected: "rounding",
  };
  const { repository: _r, record: _i, ...draft } = question;
  const folder = join(home, "needs");
  Deno.mkdirSync(folder);
  const file = (name: string, x: unknown) => {
    Deno.writeTextFileSync(join(folder, name), JSON.stringify(x));
    return join(folder, name);
  };
  const q = file("q.json", question);
  const lost = file("lost.json", { ...question, record: "0".repeat(64) });
  const spoilt = file("spoilt.json", { ...question, tests: [] });
  const d = join(home, "d.json");
  Deno.writeTextFileSync(
    d,
    JSON.stringify({ ...draft, words: "Half of n, rounded down." }),
  );
  const done = { ...record, body: { ...record.body, state: "done" } };
  const over = file("over.json", {
    ...question,
    record: await sha256Hex(canonical(done)),
  });
  let installed = ["ann:1", "bob:1", "bge-m3"], publicReads = 0;
  // No port is opened: the models, the public store and two hubs answer here.
  const model = (url: string, init?: RequestInit) => {
    if (url.endsWith("/api/tags")) {
      return Response.json({
        models: installed.map((name) => ({
          name,
          digest: `${name}-digest`,
        })),
      });
    }
    const { model, messages } = JSON.parse(String(init!.body));
    const program = messages[0].content.includes("Python function");
    const half = (x: string) =>
      "```python\ndef half(n):\n    return " + x + "\n```";
    const [ann, bob] = program
      ? [half("n // 2"), half("(n + 1) // 2")]
      : ["3 of them", "4 of them"];
    return Response.json({
      message: { content: model === "ann:1" ? ann : bob },
      done_reason: "stop",
    });
  };
  const roster = join(home, "roster.json"), other = join(home, "other.json");
  Deno.writeTextFileSync(roster, '{"v":"myc.fed/0","operators":[]}');
  // A hub that shows this node's log and takes nothing it is sent: `shut.` at
  // all, `late.` no check.
  const reply = async (url: string, init?: RequestInit) => {
    if (url.startsWith("http://ollama.example/")) return model(url, init);
    if (url.startsWith("https://raw.githubusercontent.com/")) {
      publicReads++;
      const lines = [record, done].map((r) => JSON.stringify({ record: r }));
      return new Response(lines.join("\n") + "\n");
    }
    const own = localHub(JSON.parse(Deno.readTextFileSync(roster)));
    if (init?.method !== "POST") {
      return Response.json({ envelopes: await own.log(), complete: true });
    }
    const sent = JSON.parse(String(init.body));
    return Response.json(
      url.includes("shut.") || sent.type === "check"
        ? { ok: false, problems: ["SHUT for today"] }
        : { ok: true, id: await envelopeId(sent) },
    );
  };
  globalThis.fetch =
    ((url: string, init?: RequestInit) =>
      reply(`${url}`, init)) as typeof fetch;
  Deno.env.set("MYC_FED_HOME", env.MYC_FED_HOME);
  Deno.env.set("OLLAMA_HOST", "http://ollama.example");
  let text = "";
  const run = async (...c: string[]) => {
    const r = await fed(...c, "--roster", roster);
    text += told(c, r);
    return r;
  };
  try {
    for (const c of ["join", "ask", "check", "round", "node", "need"]) {
      await run(c, "x");
    }
    const { operator } = JSON.parse((await run("init", "--node", "n")).out);
    await run("status");
    await run("join", "ann:1"); // no hub takes a card of an unlisted operator
    await run("ask", ASK);
    Deno.writeTextFileSync(
      roster,
      JSON.stringify({
        v: "myc.fed/0",
        operators: [{ key: operator, name: "o", since: "2026-01-01" }],
      }),
    );
    await run("init", "--node", "again");
    // ann:1 has a key here and no card: a round waits for nobody's answer.
    await run("round", "--day", "2026-12-19");
    await run("join", "nobody");
    await run("join", "ann:1");
    await run("join", "bob:1");
    await run("ask");
    for (const to of ["nobody", "", ","]) await run("ask", ASK, "--to", to);
    for (const seed of ["seven", "1.5", "9007199254740993", ""]) {
      await run("ask", ASK, `--seed=${seed}`);
    }
    await run("ask", ASK);
    const one = (await run("ask", ASK, "--to", "ann,bob:1", "--seed", "7")).out
      .trim();
    await run("status");
    await run("status", "--json");
    await run("node", "--once", "--rule", "none");
    await run("node", "--once", "--rule=");
    await run("node", "--once", "--stances");
    const shown = JSON.parse((await run("show", one, "--json")).out);
    const [ann, bob] = ["3 of them", "4 of them"].map((x) =>
      shown.answers.find((y: Envelope) => y.body.text === x).id as string
    );
    const count = ["--count", "r", "--in", "raspberry"];
    const said = ["--quote", "4 of them", "--claimed", "4"];
    await run("challenge", bob);
    await run("challenge", bob, ...said, "--count", "r", "--in", "elsewhere");
    await run("challenge", ann, "--quote", "3 of", "--claimed", "3", ...count);
    await run("challenge", bob, ...said, ...count, "--dry-run");
    await run("challenge", bob, ...said, ...count);
    await run("check", one);
    await run("check", one, "--test", "f(1) == 1");
    await run("check", one, "--count", "r", "--in", "elsewhere");
    await run("check", one, ...count, "--dry-run");
    await run("check", one, ...count);
    await run("check", one, "--count", "a", "--in", "raspberry");
    await run("replay", ann);
    installed = ["bob:1"];
    await run("replay", ann);
    installed = ["ann:1", "bob:1", "bge-m3"];
    await run("mirror");
    await run("mirror", "--to", `file:${other}`, "--diff");
    await run("mirror", "--to", `file:${other}`);
    await run("mirror", "--to", `file:${other}`);
    await run("verify", "--hub", `file:${other}`);
    await run("export-warrant");
    await run("export-warrant", "--out", join(home, "out"), "--ask", one);
    await run("round", "--day", "2026-12-20", "--no-node");
    await run("round", "--day", "2026-12-22");
    await run("draft", d);
    await run("draft", "--out", join(home, "drafts.json"));
    await run("draft", q, "--out", join(home, "drafts.json"));
    await run("draft", d, "--out", join(home, "drafts.json"));
    await run("draft", d, "--out", join(home, "drafts.json"), "--read");
    await run("need");
    await run("need", spoilt);
    await run("need", lost);
    await run("need", over);
    await run("need", q, "--by", "ann", "--dry-run");
    const served = (await run("need", q, "--by", "ann")).out.trim();
    Deno.mkdirSync(join(folder, "drafts")); // no question, and not read as one
    await run("needs", "--dir", folder);
    await run("node", "--once");
    // Two asks of one store: it is fetched once.
    await run("need", q);
    publicReads = 0;
    await run("needs", "--dir", folder, "--json");
    check("CLI-NEEDS-ONCE", publicReads === 1, `${publicReads} fetches`);
    await run("needs", "--dir", folder);
    await run("needs", "--dir", folder, "--json");
    const shut = ["--hub", "https://shut.example"];
    await run("ask", ASK, ...shut);
    await run("need", q, ...shut);
    await run("challenge", bob, ...said, ...count, ...shut);
    await run("check", one, ...count, ...shut);
    await run("round", "--no-node", "--day", "2026-12-21", ...shut);
    const late = ["--hub", "https://late.example"];
    await run("round", "--no-node", "--day", "2026-12-21", ...late);
    // The other kinds of check: a sum, the question's program, the answer's.
    const settles = async (prompt: string, ...how: string[]) =>
      await run("check", (await run("ask", prompt)).out.trim(), ...how);
    await settles("What is 2 * 3 + 4?", "--arith", "2 * 3 + 4");
    await settles("It prints?\n```python\nprint(6 * 7)\n```", "--run");
    const parts = JSON.parse(
      (await run("show", served, "--json")).out,
    ).answers[1].id;
    await run("challenge", parts, "--test", "half(4) == 2");
    await run("challenge", parts, "--test", "half(5) == 2");
    Deno.removeSync(q);
    await run("needs", "--dir", folder);
    const path = join(home, "node", "hub.json");
    const map = JSON.parse(Deno.readTextFileSync(path));
    const last = Object.keys(map).filter((k) => k.startsWith("fed:log:")).at(
      -1,
    )!;
    map[last] = map[last].replace('"sig":"', '"sig":"00');
    Deno.writeTextFileSync(path, JSON.stringify(map));
    await run("status");
    await run("verify");
    await run("nothing");
    {
      // `serve` listens on this machine only, on the port it is told, and a
      // node with no --once waits its interval between two rounds.
      const real = { serve: Deno.serve, timer: globalThis.setTimeout };
      const at: unknown[] = [];
      Object.assign(Deno, { serve: (o: unknown) => void at.push(o) });
      globalThis.setTimeout = ((_f: unknown, ms: number) => {
        at.push(ms);
        throw new Exit(0);
      }) as unknown as typeof setTimeout;
      let served: Ran;
      try {
        served = await fed("serve", "--port", "8123", "--roster", roster);
        await fed("node", "--interval", "7", "--roster", roster);
      } finally {
        Object.assign(Deno, { serve: real.serve });
        globalThis.setTimeout = real.timer;
      }
      check(
        "CLI-WAITS",
        JSON.stringify(at) === '[{"port":8123,"hostname":"127.0.0.1"},7000]' &&
          served.err.includes("http://127.0.0.1:8123/fed/v0"),
        JSON.stringify([at, served]),
      );
    }
    const help = await fed();
    check("CLI-HELP", help.code === 0 && text.includes(help.out), help.err);
  } finally {
    globalThis.fetch = wasFetch;
    for (const [k, v] of was) {
      if (v === undefined) Deno.env.delete(k);
      else Deno.env.set(k, v);
    }
  }
  text = text.replaceAll(home, "HOME")
    .replaceAll(/\b[0-9a-f]{128}\b/g, "SIG")
    .replaceAll(/\b(?=[0-9a-f]*\d)[0-9a-f]{12,64}\b/g, "ID")
    .replaceAll(/\b\d{4}-\d\d-\d\dT[0-9:.]+Z/g, "NOW")
    .replaceAll(/\b\d+ ms\b/g, "N ms")
    .replaceAll(/"eval_ms": ?\d+/g, '"eval_ms": N')
    .replaceAll(/(reveal of ID: )(right|wrong)/g, "$1COIN");
  kept("CLI-WALK", "cli-walk.txt", text);
}

/** Whoever checks a claim runs its witnesses in a copy that holds what
 * `runner.files` names and nothing else: a test left out of it runs nowhere. */
function claimsRun(): void {
  const { runner } = JSON.parse(Deno.readTextFileSync(".warrant/claims.json"));
  const held = runner.files.map((g: string) => globToRegExp(g));
  const here = [...Deno.readDirSync("tests")].map((f) => f.name);
  const cited = new Set<string>();
  for (const l of Deno.readTextFileSync(".warrant/records.jsonl").split("\n")) {
    const r = l && JSON.parse(l).record;
    if (r && r.schema === "claim@1") {
      for (const w of r.body.witnesses ?? []) cited.add(w.split(":")[0]);
    }
  }
  const files = here.filter((f) => cited.has(f.replace(/\.[a-z]+$/, "")));
  const out = files.filter((f) =>
    !held.some((g: RegExp) => g.test(`tests/${f}`))
  );
  check("CLAIMS-RUN", files.length > 4 && !out.length, `${files}: ${out}`);
}

Deno.test("myc.fed/0 the command line", async () => {
  const home = Deno.makeTempDirSync();
  // A reader has no keys: those of whoever runs this must not be found.
  const was = Deno.env.get("MYC_FED_HOME");
  Deno.env.set("MYC_FED_HOME", join(home, "reader"));
  try {
    await shown(home);
  } finally {
    if (was === undefined) Deno.env.delete("MYC_FED_HOME");
    else Deno.env.set("MYC_FED_HOME", was);
  }
  await dressed(home);
  await walked(home);
  claimsRun();
  if (failures.length) throw new Error(`FAIL ${failures.join(" ")}`);
});
