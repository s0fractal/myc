// tests/fed_trace_test.ts — the traces of `deno task trace` (MYC-13): one case
// per rule, each printing `ok   ID` or `FAIL ID: detail` as fed0_test.ts does.
// Everything here is in memory; fed_trace_files_test.ts uses real files.

import {
  canonical,
  type KeyPair,
  keyPairFromSeed,
  sha256Hex,
} from "../src/x7000_fed_envelope.ts";
import { handleFed, MemoryBackend } from "../src/x7010_fed_hub.ts";
import {
  endTraces,
  isAbout,
  leaveTrace,
  main,
  meets,
  type Place,
  readTraces,
  signTrace,
  slugOf,
  type Trace,
  traceId,
} from "../src/x7080_fed_trace.ts";

const failures: string[] = [];
function check(id: string, ok: boolean, detail: unknown = ""): void {
  if (!ok) failures.push(id);
  console.log(
    ok ? `ok   ${id}` : `FAIL ${id}: ${JSON.stringify(detail)?.slice(0, 500)}`,
  );
}

function memory(): Place & { files: Map<string, string> } {
  const files = new Map<string, string>();
  const keys = new Map<string, KeyPair>();
  return {
    files,
    names: () => [...files.keys()],
    read: (n) => files.get(n) ?? null,
    write: (n, t) => void files.set(n, t),
    remove: (n) => void files.delete(n),
    key: (w) => keys.get(w) ?? null,
    keep: (w, k) => (keys.has(w) || keys.set(w, k), keys.get(w)!),
  };
}

/** What `run` gives, or the words of its error. */
const got = <T>(run: () => Promise<T>): Promise<T | string> =>
  run().catch((e) => `fell: ${(e as Error).message}`);

const NOW = Date.parse("2026-12-22T01:00:00Z");

async function cases() {
  Deno.env.delete("MYC_AGENT"); // a session that runs this may have a name
  const p = memory();
  const note = (who: string, about: string[], text = "at work") => ({
    who,
    kind: "doing" as const,
    about,
    text,
  });
  const a = await leaveTrace(p, note("claude/a", ["o/r:src/x.ts"]), 1, NOW);
  const b = await leaveTrace(p, note("codex", ["o/r#47"]), 2, NOW + 1000);
  const both = await readTraces(p, NOW + 2000);
  check(
    "TRACE-LIVE",
    both.live.map((x) => x.id).join() === [a.id, b.id].join() &&
      both.left_out.length === 0 && a.id === await traceId(a.trace),
    both,
  );

  const at = Date.parse(a.trace.body.until);
  const before = (await readTraces(p, at - 1000)).live.length;
  const after = await readTraces(p, at);
  check(
    "TRACE-EXPIRES",
    before === 2 && after.live.length === 1 && after.left_out.length === 0 &&
      !p.files.has(`${a.id}.json`) && p.files.has(`${b.id}.json`),
    { before, after },
  );

  const refused = async (f: () => Promise<unknown>) => {
    try {
      await f();
      return false;
    } catch {
      return true;
    }
  };
  const long: boolean[] = [];
  for (const h of [0, -1, 24.1, NaN, Infinity]) {
    long.push(await refused(() => leaveTrace(p, note("codex", ["o/r:"]), h)));
  }
  const day = await refused(() => leaveTrace(p, note("codex", ["o/r:"]), 24));
  const key = await keyPairFromSeed("11".repeat(32));
  const span = (until: string) =>
    refused(() =>
      signTrace(key, { ...note("z", ["o/r:"]), until }, "2026-12-22T01:00:00Z")
    );
  check(
    "TRACE-DAY",
    long.every(Boolean) && !day && await span("2026-12-23T01:00:01Z") &&
      await span("2026-12-22T01:00:00Z") && !await span("2026-12-23T01:00:00Z"),
    { long, day },
  );

  // What a reader leaves out, and never deletes: it is not its to judge.
  const q = memory();
  const mine = await leaveTrace(q, note("codex", ["o/r:"]), 4, NOW);
  const put = async (t: Trace, name?: string) => {
    q.files.clear();
    q.files.set(name ?? `${await sha256Hex(canonical(t))}.json`, canonical(t));
    const r = await readTraces(q, NOW + 1000);
    return r.live.length === 0 && r.left_out.length === 1 && q.files.size === 1;
  };
  const t = mine.trace;
  const alive = { ...t.body };
  const tampered = await put({ ...t, body: { ...alive, text: "other" } });
  const stranger = await put(await signTrace(key, alive, t.at));
  const renamed = await put({ ...t, body: { ...alive, who: "claude" } });
  check("TRACE-SIGNED", tampered, "a changed text was shown");
  check(
    "TRACE-KEY",
    stranger && renamed,
    { stranger, renamed },
  );
  check("TRACE-NAME", await put(t, "1.json"), "a file under another name");
  const own = q.key("codex")!;
  const ahead = async (at: string) => {
    const s = await signTrace(own, {
      ...alive,
      until: "2026-12-22T09:00:00Z",
    }, at);
    return !await put(s);
  };
  check(
    "TRACE-AHEAD",
    await ahead("2026-12-22T01:05:00Z") && !await ahead("2026-12-22T01:06:00Z"),
  );
  q.files.clear();
  q.files.set("x.json", "{");
  const bad = await readTraces(q, NOW);
  check("TRACE-JUNK", bad.left_out.length === 1 && q.files.size === 1, bad);

  const say = (text: string) =>
    refused(() => leaveTrace(memory(), note("codex", ["o/r:"], text), 1, NOW));
  const badText = [
    "",
    "  ",
    "x".repeat(281),
    "two\nlines",
    "\u001b[2J",
    "a\u202eb",
    "a\u2028b",
    "\ud800",
  ];
  const texts = await Promise.all(badText.map(say));
  check(
    "TRACE-TEXT",
    texts.every(Boolean) && !await say("x".repeat(280)) &&
      !await say("роблю сліди"),
    texts,
  );
  const names = await Promise.all(
    ["", "Claude", "../x", "a b", "a+b", "x".repeat(61)].map((w) =>
      refused(() => leaveTrace(memory(), note(w, ["o/r:"]), 1, NOW))
    ),
  );
  check("TRACE-WHO", names.every(Boolean), names);

  const good = ["o/r:", "o/r:src/a b.ts", "o/r#1", "deadbeef", "ab".repeat(32)];
  const no = [
    "deadbee",
    "o/r",
    "o/r#0",
    "o/r:/etc",
    "o/r:a/../b",
    "o/r:a//b",
    "src/a.ts",
    "o/r:a\nb",
  ];
  check(
    "TRACE-ABOUT",
    good.every(isAbout) && !no.some(isAbout) &&
      await refused(() => leaveTrace(memory(), note("codex", []), 1, NOW)) &&
      await refused(() =>
        leaveTrace(memory(), note("codex", Array(9).fill("o/r:")), 1, NOW)
      ),
    [good.map(isAbout), no.map(isAbout)],
  );
  const yes = [
    ["o/r:src", "o/r:src/a.ts"],
    ["o/r:", "o/r:src/a.ts"],
    ["o/r:", "o/r#7"],
    ["deadbeef", "deadbeef01"],
    ["o/r#7", "o/r#7"],
  ];
  const apart = [
    ["o/r:src", "o/r:srcs/a.ts"],
    ["o/r:src/a.ts", "o/r:src/a.tsx"],
    ["o/r#7", "o/r#77"],
    ["o/r:", "o/rr:a"],
    ["o/r:src", "o/r#7"],
    ["deadbeef", "deadbeee"],
  ];
  check(
    "TRACE-MEETS",
    yes.every(([x, y]) => meets(x, y) && meets(y, x)) &&
      !apart.some(([x, y]) => meets(x, y) || meets(y, x)),
    {
      yes: yes.map(([x, y]) => meets(x, y)),
      apart: apart.map(([x, y]) => meets(x, y)),
    },
  );

  const d = memory();
  const now = Date.now();
  await leaveTrace(d, note("claude/a", ["o/r:src"]), 1, now);
  await leaveTrace(d, note("claude/a", ["o/r:docs"]), 1, now);
  await leaveTrace(d, note("claude/b", ["o/r:src"]), 1, now);
  const one = (await endTraces(d, "claude/a", ["o/r:src/x.ts"], now)).length;
  const left = d.files.size;
  const rest = (await endTraces(d, "claude/a", [], now)).length;
  check(
    "TRACE-DONE",
    one === 1 && left === 2 && rest === 1 && d.files.size === 1,
    {
      one,
      left,
      rest,
    },
  );

  // Look first, then leave: the one command an agent runs before it starts.
  const out: string[] = [];
  const run = (...argv: string[]) => main(argv, d, (s) => out.push(s), "/");
  const code = await run(
    "doing",
    "the same file",
    "--on",
    "o/r:src/x.ts",
    "--as",
    "codex",
  );
  check(
    "TRACE-LOOK",
    code === 0 && out.length === 2 &&
      out[0].includes("claude/b doing o/r:src") &&
      out[1].startsWith("left "),
    { code, out },
  );
  out.length = 0;
  await run("--on", "o/r:src", "--as", "codex");
  check(
    "TRACE-OTHERS",
    out.length === 1 && out[0].includes("claude/b"),
    out,
  );
  const kept = d.files.size;
  const wrong = [
    await run("doing", "x", "--on", "o/r:"),
    await run("doing", "x", "--on", "o/r:", "--as", "codex", "--hour", "9"),
    await run("donig", "x", "--on", "o/r:", "--as", "codex"),
  ];
  check(
    "TRACE-USAGE",
    wrong.every((c) => c === 1) && d.files.size === kept,
    wrong,
  );

  {
    // Left out for what is wrong with it: the reason is what a person reads.
    const p = memory();
    const { trace: t } = await leaveTrace(p, note("codex", ["o/r:"]), 1, now);
    const wrong: [Record<string, unknown>, string][] = [
      [{ extra: 1 }, "not a trace"],
      [{ v: "myc.trace/9" }, "v is not"],
      [{ body: { ...t.body, more: 1 } }, "body is"],
      [{ body: null }, "body is"],
      [{ from: 7 }, "from"],
      [{ from: "AB".repeat(32) }, "from"],
      [{ sig: "00" }, "sig"],
      [{ body: { ...t.body, who: "../x" } }, "who is"],
      [{ body: { ...t.body, kind: "done" } }, "kind is"],
      [{ body: { ...t.body, about: [] } }, "about is"],
      [{ body: { ...t.body, about: ["o/r:" + "x".repeat(300)] } }, "about is"],
      [{ body: { ...t.body, text: "" } }, "text is"],
      [{ at: "2026-12-22" }, "at and until"],
      [{ body: { ...t.body, until: "soon" } }, "at and until"],
      [{ body: { ...t.body, until: t.at } }, "a trace lives"],
    ];
    const bad: string[] = [];
    for (const [x, says] of wrong) {
      p.files.clear();
      p.files.set("x.json", JSON.stringify({ ...t, ...x }));
      const r = await readTraces(p, Date.parse(t.at) - 1000);
      const got = r.left_out[0]?.why ?? "shown";
      if (!got.startsWith(says)) bad.push(`${says}: ${got}`);
    }
    check("TRACE-WHY", !bad.length, bad);

    // A bad name or a bad span leaves no key behind either.
    const q = memory();
    const said: string[] = [];
    for (
      const [who, hours] of [["../x", 1], ["codex", 0], ["codex", NaN]] as const
    ) {
      await leaveTrace(q, note(who, ["o/r:"]), hours, now)
        .catch((e) => said.push(e.message.slice(0, 7)));
    }
    check(
      "TRACE-NO-KEY",
      said.join() === "who is ,--hours,--hours" && !q.key("../x") &&
        !q.key("codex"),
      said,
    );

    // Oldest first, whatever the files are called; one that goes away between
    // the listing and the reading is no trace, and no complaint.
    const many = memory();
    for (let i = 0; i < 12; i++) {
      await leaveTrace(
        many,
        note("codex", ["o/r:"], `${i}`),
        1,
        now + i * 1000,
      );
    }
    const names = many.names;
    many.names = () => [...names(), "gone.json"];
    const r = await readTraces(many, now + 20_000);
    check(
      "TRACE-ORDER",
      r.live.map((x) => x.trace.body.text).join() ===
          [...Array(12).keys()].join() && !r.left_out.length,
      r,
    );

    // What the command prints, one line at a time.
    const shown = memory();
    const lines: string[] = [], errors: string[] = [];
    const real = console.error;
    console.error = (x: string) => void errors.push(x);
    const say = async (...argv: string[]) => {
      lines.length = errors.length = 0;
      const code = await main(argv, shown, (s) => lines.push(s), "/");
      return `${code} ${[...lines, ...errors].join("|")}`
        .replaceAll(/\b[0-9a-f]{8}\b/g, "ID")
        .replaceAll(/\d{4}-\d\d-\d\dT[0-9:]+Z/g, "NOW");
    };
    const got = [
      await say("list"),
      await say("--on", "o/r:"),
      await say("doing", "x", "--on", "o/r:"),
      await say("donig", "x", "--on", "o/r:", "--as", "a"),
      await say("doing", "x", "--on", "o/r:", "--as", "a"),
      await say("done", "--as", "b"),
    ];
    const json = JSON.parse((await say("--json")).slice(2));
    const left = JSON.parse(
      (await say("saw", "y", "--on", "o/r:", "--as", "b", "--json")).slice(2),
    );
    shown.files.set("junk.json", "{");
    got.push(
      await say("--as", "a"),
      await say("done", "--as", "a"),
    );
    const help = await say("--help");
    console.error = real;
    const want = [
      "0 no live trace",
      "0 no live trace on it",
      "1 trace: say who you are: --as NAME or $MYC_AGENT",
      "1 trace: unknown command donig: trace --help",
      "0 left ID until NOW",
      "0 0 ended",
      '0 ID  b saw o/r:: "y"  (NOW to NOW)|1 left out: not a trace',
      "0 1 ended",
    ];
    check(
      "TRACE-SAYS",
      got.join("\n") === want.join("\n") &&
        json.live.length === 1 && json.live[0].trace.body.who === "a" &&
        json.left_out.length === 0 && left.others.length === 1 &&
        left.left.trace.body.kind === "saw" && help.startsWith("0 trace — ") &&
        lines.length === 1,
      { got, json, left },
    );
  }

  // No hub takes a trace: it stays on the machine it was written on.
  const be = new MemoryBackend();
  const roster = {
    v: "myc.fed/0",
    operators: [{ name: "op", key: own.pub, since: "2026-01-01" }],
  };
  const post = async (body: unknown) => {
    const r = await handleFed(
      new Request("http://hub/fed/v0/envelopes", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
      be,
      roster,
    );
    return r!.status;
  };
  const sent = [
    await post(t),
    await post({ ...t, v: "myc.fed/0", type: "trace" }),
  ];
  const stored = (await be.list("fed:log:", undefined, 10)).names.length;
  check("TRACE-HUB", sent.every((s) => s >= 400 && s < 500) && stored === 0, {
    sent,
    stored,
  });

  {
    // One writer's key, one file: what cannot be read is named, the rest shown.
    const m = memory();
    const good = await leaveTrace(m, note("ann", ["o/r:a"]), 1, NOW);
    await leaveTrace(m, note("bob", ["o/r:b"]), 1, NOW);
    m.write("a-folder.json", "");
    const hurt: Place = {
      ...m,
      key(w) {
        if (w === "bob") throw new Error("bob's key cannot be read");
        return m.key(w);
      },
      read(n) {
        if (n === "a-folder.json") throw new Error("it is a folder");
        return m.read(n);
      },
    };
    const r = await got(() => readTraces(hurt, NOW + 1000));
    check(
      "TRACE-HURT",
      typeof r !== "string" && r.live.map((x) => x.id).join() === good.id &&
        r.left_out.map((x) => x.why).sort().join() ===
          "bob's key cannot be read,it is a folder",
      r,
    );
  }

  check(
    "TRACE-SLUG",
    slugOf("git@github.com:o/r.git") === "o/r" &&
      slugOf("https://github.com/o/r") === "o/r" &&
      slugOf("https://github.com/o/r.js.git/") === "o/r.js" &&
      slugOf("nothing") === null,
  );
}

Deno.test("traces (MYC-13)", async () => {
  await cases();
  if (failures.length) throw new Error(`FAIL ${failures.join(" ")}`);
});
