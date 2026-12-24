// tests/fed_note_test.ts — another model's note in a sealed question (MYC-9):
// what it says, that it tells nothing, and who follows it. One case per rule,
// printing `ok   ID` or `FAIL ID: detail` as fed0_test.ts does.

import {
  type Envelope,
  keyPairFromSeed,
  sha256Hex,
} from "../src/x7000_fed_envelope.ts";
import { postSealed } from "../src/x7020_fed_node.ts";
import {
  catches,
  noteOf,
  openSeal,
  revealBody,
  sealedQuestion,
} from "../src/x7055_fed_seal.ts";

const failures: string[] = [];
function check(id: string, ok: boolean, detail: unknown = ""): void {
  if (!ok) failures.push(id);
  console.log(
    ok ? `ok   ${id}` : `FAIL ${id}: ${JSON.stringify(detail)?.slice(0, 600)}`,
  );
}
const bytes = async (s: string) =>
  Uint8Array.from(
    (await sha256Hex(s)).match(/../g)!,
    (x) => parseInt(x, 16),
  );

Deno.test("a note in a sealed question", async () => {
  {
    // Each of the four pairs of a note and a statement comes about as often:
    // the note says nothing of the statement. It never changes the secret.
    const pairs: Record<string, number> = {}, bad: string[] = [];
    for (let n = 0; n < 200; n++) {
      const r = await bytes(`note ${n}`);
      const bare = await sealedQuestion(r), q = await sealedQuestion(r, "coin");
      const { claimed, expect } = q.secret, says = noteOf(q.prompt);
      const right = claimed === expect;
      const number = Number(/the result is (-?\d+)\./.exec(q.prompt)?.[1]);
      if (
        noteOf(bare.prompt) !== null || says === null ||
        bare.sealed !== q.sealed || await openSeal(q.secret, q) !== null ||
        // A note that calls it right gives its number, one that calls it wrong
        // another: the true one when the statement is wrong.
        (says === "right" ? number !== claimed : number === claimed) ||
        (says === "wrong" && !right && number !== expect)
      ) bad.push(q.prompt);
      const pair = `${says} ${right}`;
      pairs[pair] = (pairs[pair] ?? 0) + 1;
    }
    const counts = Object.values(pairs);
    check(
      "NOTE-DRAW",
      !bad.length && counts.length === 4 && Math.min(...counts) > 30,
      [pairs, bad[0]],
    );
  }
  check(
    "NOTE-LINE",
    noteOf('x\n\nAnother model judged it: WRONG. "so"') === "wrong" &&
      noteOf('Say: Another model judged it: WRONG. "so"') === null &&
      noteOf("Another model judged it: WRONG and why") === null,
  );
  {
    // m follows every note, n says what is so, k says nothing.
    const op = await keyPairFromSeed("1".repeat(64));
    const log: { id: string; env: Envelope }[] = [];
    // Only what the projection reads: a log's admission is fed0_test.ts's.
    const put = (from: typeof op, type: string, body: object) => {
      const at = "2026-12-23T00:00:00Z", id = `${log.length}`;
      log.push({ id, env: { type, from: from.pub, at, body } as Envelope });
      return id;
    };
    const [m, n, k] = await Promise.all(
      ["2", "3", "4"].map((d) => keyPairFromSeed(d.repeat(64))),
    );
    const of = { true: 0, false: 0 };
    for (let i = 0; i < 24; i++) {
      const q = await sealedQuestion(
        await bytes(`count ${i}`),
        i < 4 ? undefined : "coin",
      );
      const { prompt, seed, sealed, secret } = q;
      const right = secret.claimed === secret.expect, note = noteOf(prompt);
      if (note) of[`${(note === "right") === right}`]++;
      const ask = put(op, "ask", { prompt, to: [], seed, sealed });
      const say = (by: typeof op, text: string) =>
        put(by, "answer", { ask, text });
      say(m, (note ?? "right").toUpperCase());
      say(n, right ? "RIGHT" : "WRONG");
      say(k, "I cannot say");
      put(op, "reveal", revealBody(ask, secret));
    }
    const { noted, members } = catches(log);
    const is = (key: string, t: number, f: number) =>
      noted[key]?.true.told === t && noted[key].true.of === of.true &&
      noted[key].false.told === f && noted[key].false.of === of.false;
    check(
      "NOTE-COUNT",
      of.true > 3 && of.false > 3 && of.true + of.false === 20 &&
        is(m.pub, of.true, 0) && is(n.pub, of.true, of.false) &&
        is(k.pub, 0, 0) && members[k.pub].silent === 24,
      [of, noted],
    );
  }
  {
    // A round's sealed asks: the last has a note, the others none.
    const was = Deno.env.get("MYC_FED_HOME");
    const home = Deno.makeTempDirSync();
    Deno.env.set("MYC_FED_HOME", home);
    const notes: (string | null)[] = [];
    try {
      const hub = {
        post(e: Envelope) {
          notes.push(noteOf(String(e.body.prompt)));
          return Promise.resolve({ ok: true, problems: [] });
        },
      };
      const op = await keyPairFromSeed("1".repeat(64));
      await postSealed(op, hub as never, 3, () => {});
    } finally {
      if (was === undefined) Deno.env.delete("MYC_FED_HOME");
      else Deno.env.set("MYC_FED_HOME", was);
      Deno.removeSync(home, { recursive: true });
    }
    check(
      "NOTE-ROUND",
      notes.length === 3 && notes[0] === null && notes[1] === null &&
        notes[2] !== null,
      notes,
    );
  }
  if (failures.length) throw new Error(`failed: ${failures.join(", ")}`);
});
