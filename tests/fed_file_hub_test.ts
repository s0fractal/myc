// tests/fed_file_hub_test.ts — the hub, the keys and the seals in files: shared
// by several processes, cut short, or not there.

import { join } from "jsr:@std/path@1.1.4";
import { keyPairFromSeed, sign } from "../src/x7000_fed_envelope.ts";
import {
  type FileBackend,
  initKeys,
  loadKeys,
  loadSeals,
  localHub,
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
    // and a hub opened long ago shows it.
    const home = Deno.makeTempDirSync();
    const path = join(home, "deep", "hub.json");
    const op = await keyPairFromSeed("1".repeat(64));
    const roster = {
      v: "myc.fed/0",
      operators: [{ key: op.pub, name: "op", since: "2026-12-11" }],
    };
    const hubs = [0, 1, 2].map(() => localHub(roster, path));
    const told = await Promise.all(
      hubs.flatMap((h, i) =>
        Array.from({ length: 6 }, async (_, k) => {
          const body = { prompt: `${i} ${k}`, to: [], seed: 1 };
          return (await h.post(await sign(op, "ask", body))).ok;
        })
      ),
    );
    const kept = (await hubs[0].log()).length;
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
    // A file that cannot be read is no new one: nothing is written over it.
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
      Deno.writeTextFileSync(p, '{"cut": ');
      let why = "opened as new";
      try {
        await open();
      } catch (err) {
        why = (err as Error).message;
      }
      if (
        !why.includes(`${name} cannot be read`) ||
        Deno.readTextFileSync(p) !== '{"cut": '
      ) spoilt.push(`${name}: ${why}`);
      Deno.removeSync(p);
    }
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
