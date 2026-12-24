// tests/fed_file_hub_test.ts — the hub, the keys and the seals in files: shared
// by several processes, cut short, or not there.

import { join } from "jsr:@std/path@1.1.4";
import { keyPairFromSeed, sign } from "../src/x7000_fed_envelope.ts";
import {
  type FileBackend,
  initKeys,
  keepSeal,
  loadKeys,
  loadSeals,
  localHub,
  memberKeys,
} from "../src/x7020_fed_node.ts";

const failures: string[] = [];

function check(id: string, ok: boolean, detail = ""): void {
  console.log((ok ? "ok   " : "FAIL ") + id + (ok ? "" : `: ${detail}`));
  if (!ok) failures.push(id);
}

async function cases() {
  {
    // One file, several processes: three hubs over it, each opened before the
    // others wrote, admit side by side. All stays that was answered as stored,
    // and a hub opened before all of it, which wrote nothing itself, shows it.
    const home = Deno.makeTempDirSync();
    const path = join(home, "deep", "hub.json");
    const op = await keyPairFromSeed("1".repeat(64));
    const roster = {
      v: "myc.fed/0",
      operators: [{ key: op.pub, name: "op", since: "2026-12-11" }],
    };
    const idle = localHub(roster, path);
    const hubs = [0, 1, 2].map(() => localHub(roster, path));
    const told = await Promise.all(
      hubs.flatMap((h, i) =>
        Array.from({ length: 6 }, async (_, k) => {
          const body = { prompt: `${i} ${k}`, to: [], seed: 1 };
          return (await h.post(await sign(op, "ask", body))).ok;
        })
      ),
    );
    const kept = (await idle.log()).length;
    check(
      "FILE-HUB-SHARED",
      told.length === 18 && told.every(Boolean) && kept === 18,
      `${told.filter(Boolean).length} told stored, ${kept} kept`,
    );
    // An admission that dies half way is in no file and in no memory.
    const be = hubs[0].be as FileBackend;
    const bytes = Deno.readTextFileSync(path);
    const died = await be.exclusive(async () => {
      await be.put("fed:id:x", "half");
      throw new Error("died");
    }).catch((err) => err.message);
    check(
      "FILE-HUB-WHOLE",
      died === "died" && Deno.readTextFileSync(path) === bytes &&
        !be.map.has("fed:id:x"),
      died,
    );
    // Saving one file touches no other, whatever it is called: a hub may be at
    // any path (Codex on #58). A link to a hub is that hub.
    const ask = (prompt: string) =>
      sign(op, "ask", { prompt, to: [], seed: 1 });
    const one = join(home, "one");
    const near = ["", ".new", ".lock", ".tmp", "~"].map((end) => one + end);
    Deno.writeTextFileSync(one, "{}");
    Deno.symlinkSync(one, join(home, "link"));
    const on = async (p: string, prompt?: string) => {
      try {
        const h = localHub(roster, p);
        if (prompt) await h.post(await ask(prompt));
        return (await h.log()).length;
      } catch (err) {
        return (err as Error).message;
      }
    };
    for (const p of [...near, join(home, "link")]) await on(p, p);
    const held = await Promise.all(near.map((p) => on(p)));
    const left = [...Deno.readDirSync(home)].map((e) => e.name).sort();
    check(
      "FILE-BESIDE",
      held.join() === "2,1,1,1,1" &&
        left.join() === "deep,link,one,one.lock,one.new,one.tmp,one~",
      `${held} in ${left}`,
    );
    // A file that cannot be read is no new one: nothing is written over it. Cut,
    // with a byte that is no text (Codex on #58), or holding another thing.
    const was = Deno.env.get("MYC_FED_HOME");
    Deno.env.set("MYC_FED_HOME", home);
    const spoilt: string[] = [];
    for (
      const [name, open] of Object.entries({
        "hub.json": () => localHub(roster),
        "keys.json": () => initKeys("n"),
        "seals.json": () => loadSeals(),
      })
    ) {
      const p = join(home, name);
      const ours = name === "hub.json"
        ? { "fed:x": "?" }
        : name === "keys.json"
        ? { node: "?", operator: { pub: "a", priv: "b" }, members: {} }
        : { x: { statement: "?" } };
      const good = new TextEncoder().encode(JSON.stringify(ours));
      Deno.writeFileSync(p, good);
      await open(); // it differs from a good one in the damage alone
      const byte = good.map((b) => b === 63 ? 255 : b);
      const others = ["null", "false", "0", '""', "[]", '{"x": 1}'];
      if (name === "keys.json") {
        others.push(
          JSON.stringify({ ...ours, operator: { pub: "a" } }),
          JSON.stringify({ ...ours, members: { m: 1 } }),
          JSON.stringify({ ...ours, members: null }),
          "{}",
        );
      }
      for (
        const bad of [
          byte,
          ...['{"cut": ', ...others].map((x) => new TextEncoder().encode(x)),
        ]
      ) {
        Deno.writeFileSync(p, bad);
        let why = "opened as new";
        try {
          await open();
        } catch (err) {
          why = (err as Error).message;
        }
        if (
          !why.includes(`${name} cannot be read`) ||
          `${Deno.readFileSync(p)}` !== `${bad}`
        ) spoilt.push(`${name} ${new TextDecoder().decode(bad)}: ${why}`);
      }
      Deno.removeSync(p);
    }
    // Two rounds of one node side by side: neither's keys or seals are lost.
    await initKeys("n");
    const names = ["a", "b", "c", "a"];
    await Promise.all(names.map(memberKeys));
    const secret = { statement: "?" } as unknown as Parameters<
      typeof keepSeal
    >[1];
    await Promise.all(names.map((n) => keepSeal(n, secret)));
    const both = [loadKeys()?.members ?? {}, loadSeals()].map((x) =>
      Object.keys(x).sort().join("")
    );
    const modes = ["keys.json", "seals.json"].map((n) =>
      (Deno.statSync(join(home, n)).mode! & 0o777).toString(8)
    );
    check(
      "FILE-CHANGE-SHARED",
      `${both} ${modes}` === "abc,abc 600,600",
      `${both} ${modes}`,
    );
    for (const n of ["keys.json", "seals.json"]) Deno.removeSync(join(home, n));
    const none = loadKeys() === null && Object.keys(loadSeals()).length === 0;
    if (was === undefined) Deno.env.delete("MYC_FED_HOME");
    else Deno.env.set("MYC_FED_HOME", was);
    Deno.removeSync(home, { recursive: true });
    check("FILE-UNREADABLE", !spoilt.length && none, spoilt.join("; "));
  }
}

Deno.test("a hub in a file", async () => {
  await cases();
  if (failures.length) throw new Error("FAIL " + failures.join(" "));
});
