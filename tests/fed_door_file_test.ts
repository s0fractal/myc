// tests/fed_door_file_test.ts — a node started again and again keeps one day's
// share for a dormant member it runs (SPEC §5.2.2). The commands a scheduler
// runs, with a hub and a model in memory; only the node's own folder is real.
// Prints `ok   ID` or `FAIL ID: detail` as tests/mutants.py reads.

import {
  type Envelope,
  envelopeId,
  keyPairFromSeed,
  sha256Hex,
  sign,
} from "../src/x7000_fed_envelope.ts";
import { replay, type Roster } from "../src/x7010_fed_hub.ts";
import { doorFile } from "../src/x7020_fed_node.ts";
import { main } from "../src/x7030_fed_cli.ts";
import { noteDoor } from "../src/x7075_fed_door.ts";

const failures: string[] = [];
function check(id: string, ok: boolean, detail: unknown = ""): void {
  console.log(
    (ok ? "ok   " : "FAIL ") + id + (ok ? "" : `: ${JSON.stringify(detail)}`),
  );
  if (!ok) failures.push(id);
}
const key = async (name: string) =>
  await keyPairFromSeed(await sha256Hex(`myc.fed/0 door file key ${name}`));

async function cases(): Promise<void> {
  const [op, sleeper, awake] = await Promise.all(
    ["op", "sleeper", "awake"].map(key),
  );
  const roster: Roster = {
    v: "myc.fed/0",
    operators: [{ key: op.pub, name: "op", since: "2026-01-01" }],
  };
  // The member's card is so old that it is dormant today, whenever that is.
  const [old, now] = ["2026-01-01T00:00:00Z", "2026-12-26T00:00:00Z"];
  const card = (member: string, name: string, at: string) =>
    sign(op, "card", {
      member,
      name,
      node: "n",
      model: { runtime: "ollama", name, digest: "d" },
    }, at);
  const ask = await sign(op, "ask", {
    prompt: "What is 2 + 3? One sentence.",
    to: [],
    seed: 1,
  }, now);
  const text = "It is 6.";
  const answer = await sign(awake, "answer", {
    ask: await envelopeId(ask),
    text,
    text_sha256: await sha256Hex(text),
    model: { runtime: "ollama", name: "m", digest: "d" },
    options: { temperature: 0, seed: 1, num_predict: 1024 },
    eval_ms: 1,
  }, now);
  const log: Envelope[] = [
    await card(sleeper.pub, "sleeper", old),
    await card(awake.pub, "awake", now),
    ask,
    answer,
  ];
  const { rejected } = await replay(roster, log);

  const place = Deno.makeTempDirSync();
  const home = Deno.env.get("MYC_FED_HOME");
  const real = { fetch: globalThis.fetch, error: console.error };
  let shown = 0;
  try {
    Deno.env.set("MYC_FED_HOME", place);
    Deno.writeTextFileSync(`${place}/roster.json`, JSON.stringify(roster));
    Deno.writeTextFileSync(
      `${place}/keys.json`,
      JSON.stringify({ node: "n", operator: op, members: { m: sleeper } }),
    );
    globalThis.fetch = ((to: string | URL | Request) => {
      const { pathname } = new URL(to instanceof Request ? to.url : to);
      if (pathname.endsWith("/log")) {
        return Promise.resolve(
          Response.json({ envelopes: log, cursor: null, complete: true }),
        );
      }
      if (pathname === "/api/tags") {
        return Promise.resolve(Response.json({ models: [] }));
      }
      if (pathname === "/api/chat") {
        shown++;
        return Promise.resolve(Response.json({
          message: { content: "RIGHT" },
          done_reason: "stop",
        }));
      }
      return Promise.reject(new Error(`asked for ${pathname}`));
    }) as typeof fetch;
    const said: string[] = [];
    console.error = (x: string) => void said.push(String(x));
    const once = () =>
      main([
        ...["node", "--once", "--hub", "http://hub.example"],
        ...["--roster", `${place}/roster.json`],
      ]);
    await once();
    await once();
    check("DOOR-RESTART", rejected.length === 0 && shown === 1, [
      rejected,
      shown,
      said,
    ]);
    // Two programs of one node at the same time: one of them takes it.
    const took = await Promise.all(
      [1, 2, 3, 4].map(() =>
        noteDoor(
          doorFile(),
          "2027-01-01",
          "p",
          (now) => now.shown ? null : { ...now, shown: 1 },
        )
      ),
    );
    check("DOOR-SHARED", took.filter(Boolean).length === 1, took);
  } finally {
    globalThis.fetch = real.fetch;
    console.error = real.error;
    if (home === undefined) Deno.env.delete("MYC_FED_HOME");
    else Deno.env.set("MYC_FED_HOME", home);
    Deno.removeSync(place, { recursive: true });
  }
}

Deno.test("myc.fed/0 one day's share for all runs of a node", async () => {
  await cases();
  if (failures.length) throw new Error(`FAIL ${failures.join(" ")}`);
});
