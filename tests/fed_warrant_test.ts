// tests/fed_warrant_test.ts — Integration tests writing a Warrant 3 store from
// myc.fed/0 envelopes and verifying it with the real `warrant status` engine,
// plus `fed` CLI export-warrant and mirror --diff/--both end-to-end.

import { assertEquals, assertRejects } from "jsr:@std/assert@1";
import { join } from "jsr:@std/path@1.1.4";
import {
  type Envelope,
  envelopeId,
  keyPairFromSeed,
  sha256Hex,
  sign,
} from "../src/x7000_fed_envelope.ts";
import { replay, type Roster } from "../src/x7010_fed_hub.ts";
import { localHub } from "../src/x7020_fed_node.ts";
import { exportRoundToWarrant } from "../src/x7040_fed_warrant.ts";
import { main as cliMain } from "../src/x7030_fed_cli.ts";

const AT = "2026-12-11T00:00:00Z";

type Runner = { cmd: string[]; env?: Record<string, string> };

/** What `warrant status --json` says of the store in `dir`. */
async function warrantStatus(runner: Runner, dir: string) {
  const pyPath = runner.env?.PYTHONPATH
    ? Deno.realPathSync(runner.env.PYTHONPATH)
    : undefined;
  const proc = await new Deno.Command(runner.cmd[0], {
    args: [...runner.cmd.slice(1), "status", "--store", ".warrant", "--json"],
    cwd: dir,
    env: pyPath ? { PYTHONPATH: pyPath } : undefined,
    stdout: "piped",
    stderr: "piped",
  }).output();
  const stdout = new TextDecoder().decode(proc.stdout);
  const stderr = new TextDecoder().decode(proc.stderr);
  assertEquals(proc.code, 0, `warrant status failed: ${stderr}\n${stdout}`);
  return JSON.parse(stdout);
}

async function findWarrantRunner(): Promise<Runner | null> {
  try {
    const r = await new Deno.Command("warrant", {
      args: ["--help"],
      stdout: "null",
      stderr: "null",
    }).output();
    if (r.code === 0) return { cmd: ["warrant"] };
  } catch { /* not on PATH */ }
  for (const pyPath of ["../warrant", "../../warrant"]) {
    try {
      const check = await new Deno.Command("python3", {
        args: ["-m", "warrant", "--help"],
        env: { PYTHONPATH: pyPath },
        stdout: "null",
        stderr: "null",
      }).output();
      if (check.code === 0) {
        return {
          cmd: ["python3", "-m", "warrant"],
          env: { PYTHONPATH: pyPath },
        };
      }
    } catch { /* missing */ }
  }
  return null;
}

Deno.test("exportRoundToWarrant verifies cleanly under `warrant status` and CLI mirror --both syncs hubs", async () => {
  const op = await keyPairFromSeed(await sha256Hex("fed-warrant op"));
  const m1 = await keyPairFromSeed(await sha256Hex("fed-warrant m1"));
  const roster: Roster = {
    v: "myc.fed/0",
    operators: [{ key: op.pub, name: "op", since: "2026-12-11" }],
  };
  const model = { runtime: "ollama", name: "m:1", digest: "d" };
  const card = await sign(
    op,
    "card",
    { member: m1.pub, name: "m1", node: "n", model },
    AT,
  );
  const ask = await sign(op, "ask", { prompt: "2+2?", to: [], seed: 1 }, AT);
  const askId = await envelopeId(ask);
  const ans = await sign(
    m1,
    "answer",
    {
      ask: askId,
      text: "4",
      text_sha256: await sha256Hex("4"),
      model,
      eval_ms: 5,
    },
    AT,
  );
  const ansId = await envelopeId(ans);
  const stance = await sign(
    op,
    "stance",
    { target: ansId, stance: "agree", reason: "math" },
    AT,
  );

  const tmp = Deno.makeTempDirSync({ prefix: "myc-warrant-int-" });
  try {
    const outDir = join(tmp, "exported");
    const summary = await exportRoundToWarrant(
      outDir,
      roster,
      [card, ask, ans, stance],
      { exporterKey: op, actorName: "op", askId },
    );
    assertEquals(summary.exported, 4);
    assertEquals(summary.schemas, 9);
    assertEquals(summary.blobs, 4);

    const runner = await findWarrantRunner();
    if (runner) {
      const statusDoc = await warrantStatus(runner, outDir);
      assertEquals(statusDoc.rejected, 0);
      assertEquals(statusDoc.problems, []);
      assertEquals(statusDoc.reliance.ELIGIBLE, 4);
      assertEquals(statusDoc.blobs, 4);
    }

    // Exercise local FileBackend hubs + CLI mirror --diff and --both
    const rosterPath = join(tmp, "roster.json");
    Deno.writeTextFileSync(rosterPath, JSON.stringify(roster));
    const hubA = join(tmp, "hubA.json");
    const hubB = join(tmp, "hubB.json");
    const extraAsk = await sign(
      op,
      "ask",
      { prompt: "5+5?", to: [], seed: 2 },
      AT,
    );
    const ha = localHub(roster, hubA);
    const hb = localHub(roster, hubB);
    await ha.post(card);
    await ha.post(ask);
    await ha.post(extraAsk);
    await hb.post(card);
    await hb.post(ask);
    await cliMain([
      "mirror",
      "--hub",
      `file:${hubA}`,
      "--to",
      `file:${hubB}`,
      "--roster",
      rosterPath,
      "--diff",
    ]);
    assertEquals((await localHub(roster, hubB).log()).length, 2);
    await cliMain([
      "mirror",
      "--hub",
      `file:${hubA}`,
      "--to",
      `file:${hubB}`,
      "--roster",
      rosterPath,
      "--both",
    ]);
    assertEquals((await localHub(roster, hubB).log()).length, 3);
    assertEquals((await localHub(roster, hubA).log()).length, 3);
  } finally {
    Deno.removeSync(tmp, { recursive: true });
  }
});

Deno.test("an export of every type, with the texts a member may send, is a store Warrant takes whole", async () => {
  // The vectors' log holds every type; to it, texts at the limits.
  const doc = JSON.parse(
    Deno.readTextFileSync(new URL("./vectors/fed0.json", import.meta.url)),
  );
  const roster = doc.roster as Roster;
  const log: Envelope[] = doc.log.map((x: { envelope: Envelope }) =>
    x.envelope
  );
  const seeded = (name: string) =>
    sha256Hex(`myc.fed/0 vector key ${name}`).then(keyPairFromSeed);
  const op = await seeded("op");
  const before = (await replay(roster, log)).admitted.length;
  const member = await keyPairFromSeed(await sha256Hex("fed-warrant hostile"));
  const texts = [
    "a".repeat(4095) + "\u{1F600}",
    "漢".repeat(16000),
    "\u0001".repeat(9000),
    "lone \ud800 surrogate",
  ];
  const model = (name: string) => ({ runtime: "ollama", name, digest: "d" });
  log.push(
    await sign(op, "card", {
      member: member.pub,
      name: "\u0001".repeat(80),
      node: "\ud800".repeat(80),
      model: model("漢".repeat(15000)),
    }, AT),
  );
  for (const [seed, text] of texts.entries()) {
    // The first year a timestamp can say is long before a record's time 0.
    const ask = await sign(
      op,
      "ask",
      { prompt: text, to: [], seed },
      "0001-01-01T00:00:00Z",
    );
    const ans = await sign(member, "answer", {
      ask: await envelopeId(ask),
      text,
      text_sha256: await sha256Hex(text),
      model: model(text.slice(0, 500)),
      eval_ms: 1,
    }, AT);
    const stance = await sign(op, "stance", {
      target: await envelopeId(ans),
      stance: "unsure",
      reason: text,
    }, AT);
    log.push(ask, ans, stance);
  }
  const tmp = Deno.makeTempDirSync({ prefix: "myc-warrant-all-" });
  try {
    const opts = { exporterKey: op, actorName: "op" };
    const early = log.slice(-3); // a store whose first record says year 1
    const runner = await findWarrantRunner();
    for (
      const [name, some, want] of [
        ["all", log, before + 1 + 3 * texts.length],
        ["early", [early[0]], 1],
      ] as const
    ) {
      const out = join(tmp, name);
      const summary = await exportRoundToWarrant(out, roster, [...some], opts);
      assertEquals(summary.exported, want);
      if (!runner) continue;
      const status = await warrantStatus(runner, out);
      assertEquals(status.rejected, 0);
      assertEquals(status.problems, []);
      assertEquals(status.reliance.ELIGIBLE, want);
      assertEquals(status.blobs, want);
    }

    // A store that is there already is not written over.
    const held = join(tmp, "all", ".warrant", "records.jsonl");
    const bytes = Deno.readTextFileSync(held);
    await assertRejects(
      () => exportRoundToWarrant(join(tmp, "all"), roster, [early[0]], opts),
      Error,
      "EXISTS",
    );
    assertEquals(Deno.readTextFileSync(held), bytes);
  } finally {
    Deno.removeSync(tmp, { recursive: true });
  }
});

Deno.test("an export of a request round carries fed-request@1 and verifies cleanly", async () => {
  const op = await keyPairFromSeed(await sha256Hex("fed-warrant-req op"));
  const m1 = await keyPairFromSeed(await sha256Hex("fed-warrant-req m1"));
  const stranger = await keyPairFromSeed(
    await sha256Hex("fed-warrant-req stranger"),
  );
  const roster: Roster = {
    v: "myc.fed/0",
    operators: [{ key: op.pub, name: "op", since: "2026-12-11" }],
  };
  const model = { runtime: "ollama", name: "qwen3:8b", digest: "d1" };
  const card = await sign(
    op,
    "card",
    { member: m1.pub, name: "m1", node: "n", model },
    AT,
  );
  const ask = await sign(
    op,
    "ask",
    { prompt: "Write f:\nf(3) == 6", to: [], seed: 1 },
    AT,
  );
  const prog = "def f(n):\n    return n + 2";
  const ans = await sign(
    m1,
    "answer",
    {
      ask: await envelopeId(ask),
      text: prog,
      text_sha256: await sha256Hex(prog),
      model,
      eval_ms: 5,
    },
    AT,
  );
  const chal = await sign(
    stranger,
    "challenge",
    {
      target: await envelopeId(ans),
      quote: prog,
      claimed: 6,
      check: { op: "test", text: "f(3) == 6" },
      expect: 5,
    },
    AT,
  );
  const req = await sign(
    stranger,
    "request",
    { prompt: "Check this claim", to: [], seed: 2 },
    AT,
  );
  const reqId = await envelopeId(req);
  const reqAns = await sign(
    m1,
    "answer",
    {
      ask: reqId,
      text: "ok",
      text_sha256: await sha256Hex("ok"),
      model,
      eval_ms: 3,
    },
    AT,
  );
  const tmp = Deno.makeTempDirSync({ prefix: "myc-warrant-req-" });
  try {
    const outDir = join(tmp, "exported");
    const summary = await exportRoundToWarrant(
      outDir,
      roster,
      [card, ask, ans, chal, req, reqAns],
      { exporterKey: op, actorName: "op", askId: reqId },
    );
    assertEquals(summary.exported, 3);
    assertEquals(summary.schemas, 9);
    const runner = await findWarrantRunner();
    if (runner) {
      const statusDoc = await warrantStatus(runner, outDir);
      assertEquals(statusDoc.rejected, 0);
      assertEquals(statusDoc.problems, []);
      assertEquals(statusDoc.reliance.ELIGIBLE, 3);
      assertEquals(statusDoc.blobs, 3);
    }
  } finally {
    Deno.removeSync(tmp, { recursive: true });
  }
});
