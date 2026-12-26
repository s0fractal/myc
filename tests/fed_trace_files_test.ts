// tests/fed_trace_files_test.ts — `deno task trace` over real files: sessions
// that write at once, and one address for a path from every worktree.

import { assert, assertEquals, assertThrows } from "jsr:@std/assert@1";
import { fromFileUrl, join } from "jsr:@std/path@1.1.4";
import {
  addressOf,
  endTraces,
  leaveTrace,
  localPlace,
  readTraces,
} from "../src/x7080_fed_trace.ts";

const CLI = fromFileUrl(new URL("../src/x7080_fed_trace.ts", import.meta.url));

async function sh(cwd: string, ...cmd: string[]): Promise<void> {
  const r = await new Deno.Command(cmd[0], { args: cmd.slice(1), cwd })
    .output();
  assert(r.success, new TextDecoder().decode(r.stderr));
}

Deno.test("traces: eight sessions at once, two of one name, lose nothing", async () => {
  const home = await Deno.makeTempDir();
  try {
    const run = (n: number) =>
      new Deno.Command(Deno.execPath(), {
        args: [
          "run",
          "--quiet",
          "--allow-all",
          CLI,
          "doing",
          `job ${n}`,
          "--on",
          "o/r:src",
          "--as",
          `s${n % 4}`,
        ],
        env: { MYC_FED_HOME: home, NO_COLOR: "1" },
      }).output();
    const out = await Promise.all([...Array(8).keys()].map(run));
    for (const r of out) {
      assert(r.success, new TextDecoder().decode(r.stderr));
    }
    const place = localPlace(home);
    const { live, left_out } = await readTraces(place);
    // Two sessions may make the key of one name at once: both sign with the one kept.
    assertEquals(left_out, []);
    assertEquals(
      live.map((x) => x.trace.body.text).sort(),
      [...Array(8).keys()].map((n) => `job ${n}`),
    );
    assertEquals([...Deno.readDirSync(join(home, "traces"))].length, 8);
    assertEquals([...Deno.readDirSync(join(home, "trace-keys"))].length, 4);
    for (const d of ["traces", "trace-keys"]) {
      for (const f of Deno.readDirSync(join(home, d))) {
        assertEquals(Deno.statSync(join(home, d, f.name)).mode! & 0o077, 0);
      }
    }
  } finally {
    await Deno.remove(home, { recursive: true });
  }
});

Deno.test("traces: what is ended is off the disk, what cannot be written is said", async () => {
  const home = await Deno.makeTempDir();
  try {
    const place = localPlace(home);
    const body = {
      who: "a",
      kind: "doing" as const,
      about: ["o/r:"],
      text: "x",
    };
    await leaveTrace(place, body, 1);
    assertEquals((await endTraces(place, "a", [])).length, 1);
    assertEquals(place.names(), []);
    // A folder has the name: the trace is not there, and nobody is told it is.
    await Deno.mkdir(join(home, "traces", "x.json", "in"), { recursive: true });
    assertThrows(() => place.write("x.json", "{}"));
    assertEquals([...Deno.readDirSync(join(home, "traces"))].length, 1);
  } finally {
    await Deno.remove(home, { recursive: true });
  }
});

Deno.test("traces: a path has one address from every worktree", async () => {
  const dir = await Deno.makeTempDir();
  try {
    const repo = join(dir, "repo");
    await sh(dir, "git", "init", "-q", "repo");
    await sh(repo, "git", "remote", "add", "origin", "git@github.com:o/r.git");
    await Deno.mkdir(join(repo, "src"));
    await Deno.writeTextFile(join(repo, "src", "a.ts"), "");
    await sh(repo, "git", "add", ".");
    await sh(
      repo,
      "git",
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@t",
      "commit",
      "-qm",
      "a",
    );
    await sh(repo, "git", "worktree", "add", "-q", join(dir, "other"));
    const other = join(dir, "other");
    assertEquals(addressOf("src/a.ts", repo), "o/r:src/a.ts");
    assertEquals(addressOf("a.ts", join(other, "src")), "o/r:src/a.ts");
    assertEquals(addressOf("src/not/yet.ts", other), "o/r:src/not/yet.ts");
    assertEquals(addressOf(".", other), "o/r:");
    assertEquals(addressOf("#7", join(other, "src")), "o/r#7");
    assertEquals(addressOf("deadbeef", dir), "deadbeef");
    let why = "";
    try {
      addressOf("x", dir);
    } catch (e) {
      why = (e as Error).message;
    }
    assert(why.includes("OWNER/REPO:PATH"), why);
    assertThrows(() => addressOf("a\nb", repo), Error, "not a path");
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});
