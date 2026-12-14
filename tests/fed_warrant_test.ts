// tests/fed_warrant_test.ts — Integration tests writing a Warrant 3 store from
// myc.fed/0 envelopes and verifying it with the real `warrant status` engine,
// plus `fed` CLI export-warrant and mirror --diff/--both end-to-end.

import { assertEquals } from "jsr:@std/assert@1.0.13";
import { join } from "jsr:@std/path@1.1.4";
import {
  envelopeId,
  keyPairFromSeed,
  sha256Hex,
  sign,
} from "../src/x7000_fed_envelope.ts";
import { type Roster } from "../src/x7010_fed_hub.ts";
import { localHub } from "../src/x7020_fed_node.ts";
import { exportRoundToWarrant } from "../src/x7040_fed_warrant.ts";
import { main as cliMain } from "../src/x7030_fed_cli.ts";

const AT = "2026-12-11T00:00:00Z";

async function findWarrantRunner(): Promise<
  { cmd: string[]; env?: Record<string, string> } | null
> {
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
    assertEquals(summary.schemas, 5);
    assertEquals(summary.blobs, 4);

    const runner = await findWarrantRunner();
    if (runner) {
      const pyPath = runner.env?.PYTHONPATH
        ? Deno.realPathSync(runner.env.PYTHONPATH)
        : undefined;
      const proc = await new Deno.Command(runner.cmd[0], {
        args: [
          ...runner.cmd.slice(1),
          "status",
          "--store",
          ".warrant",
          "--json",
        ],
        cwd: outDir,
        env: pyPath ? { PYTHONPATH: pyPath } : undefined,
        stdout: "piped",
        stderr: "piped",
      }).output();
      const stderr = new TextDecoder().decode(proc.stderr);
      const stdout = new TextDecoder().decode(proc.stdout);
      assertEquals(proc.code, 0, `warrant status failed: ${stderr}\n${stdout}`);
      const statusDoc = JSON.parse(stdout);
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
