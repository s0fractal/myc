import { assert, assertEquals } from "jsr:@std/assert@1";
import {
  canonical,
  type Envelope,
  generateKeyPair,
  sign,
  verifyEnvelope,
} from "./x7000_fed_envelope.ts";
import {
  admit,
  handleFed,
  MemoryBackend,
  replay,
  type Roster,
} from "./x7010_fed_hub.ts";
import { parseStance } from "./x7020_fed_node.ts";
import { positionals } from "./x7030_fed_cli.ts";

Deno.test("cli: an id prefix that looks like a number stays text", () => {
  assertEquals(positionals(["show", "7e95"]), ["show", "7e95"]);
});

const model = { runtime: "ollama", name: "m:1", digest: "d" };

async function world() {
  const op = await generateKeyPair();
  const other = await generateKeyPair();
  const mem = await generateKeyPair();
  const roster: Roster = {
    v: "myc.fed/0",
    operators: [{ key: op.pub, name: "op", since: "2026-12-11" }],
  };
  return { op, other, mem, roster };
}

Deno.test("canonical: sorted keys, no floats, -0 is 0", () => {
  assertEquals(
    canonical({ b: 1, a: [true, null, "x"] }),
    '{"a":[true,null,"x"],"b":1}',
  );
  assertEquals(canonical(-0), "0");
  let threw = false;
  try {
    canonical({ x: 1.5 });
  } catch {
    threw = true;
  }
  assert(threw, "floats are refused");
});

Deno.test("envelope: sign/verify; any byte change breaks it", async () => {
  const { op } = await world();
  const e = await sign(op, "ask", { prompt: "hi", to: [], seed: 1 });
  assert((await verifyEnvelope(e)).ok);
  const t = { ...e, body: { ...e.body, prompt: "hj" } };
  assertEquals((await verifyEnvelope(t)).problems, [
    "BAD_SIGNATURE signature does not verify",
  ]);
  const extra = { ...e, note: "x" };
  assert(!(await verifyEnvelope(extra)).ok, "extra top-level keys refused");
});

Deno.test("admission: only roster operators bind members", async () => {
  const { op, other, mem, roster } = await world();
  const be = new MemoryBackend();
  const fake = await sign(other, "card", {
    member: mem.pub,
    name: "m",
    node: "n",
    model,
  });
  assert(!(await admit(be, roster, fake)).ok);
  const card = await sign(op, "card", {
    member: mem.pub,
    name: "m",
    node: "n",
    model,
  });
  assert((await admit(be, roster, card)).ok);
  // same bytes again: duplicate
  assertEquals((await admit(be, roster, card)).problems, [
    "DUPLICATE this envelope is already admitted",
  ]);
});

Deno.test("admission: answers need an active member and a known ask", async () => {
  const { op, other, mem, roster } = await world();
  const be = new MemoryBackend();
  const ask = await sign(op, "ask", { prompt: "2+2?", to: [], seed: 7 });
  const askJ = await admit(be, roster, ask);
  assert(askJ.ok);
  const body = {
    ask: askJ.id!,
    text: "4",
    text_sha256: "0".repeat(64),
  };
  const early = await sign(mem, "answer", body);
  assert(!(await admit(be, roster, early)).ok, "not yet a member");
  const strangerAsk = await sign(other, "ask", {
    prompt: "x",
    to: [],
    seed: 0,
  });
  assert(!(await admit(be, roster, strangerAsk)).ok, "strangers cannot ask");
  await admit(
    be,
    roster,
    await sign(op, "card", { member: mem.pub, name: "m", node: "n", model }),
  );
  const ans = await sign(mem, "answer", body);
  assert((await admit(be, roster, ans)).ok);
  const orphan = await sign(mem, "answer", { ...body, ask: "f".repeat(64) });
  assert(!(await admit(be, roster, orphan)).ok, "unknown ask");
  // revoke: only the binding operator; after it the member is silent
  const rv = await sign(op, "revoke", { member: mem.pub });
  assert((await admit(be, roster, rv)).ok);
  const late = await sign(mem, "answer", { ...body, text: "four" });
  assert(!(await admit(be, roster, late)).ok, "revoked member refused");
});

Deno.test("replay: a reader re-derives what the hub admitted", async () => {
  const { op, mem, roster } = await world();
  const card = await sign(op, "card", {
    member: mem.pub,
    name: "m",
    node: "n",
    model,
  });
  const ask = await sign(op, "ask", { prompt: "q", to: [], seed: 1 });
  const r1 = await replay(roster, [card, ask]);
  const askId = r1.admitted[1].id;
  const ans = await sign(mem, "answer", {
    ask: askId,
    text: "a",
    text_sha256: "0".repeat(64),
  });
  const r = await replay(roster, [card, ask, ans, ans]);
  assertEquals(r.admitted.length, 3);
  assertEquals(r.duplicates, 1);
  assertEquals(r.rejected.length, 0);
  // order matters: an answer before its member card is rejected on replay
  const bad = await replay(roster, [ask, ans, card]);
  assertEquals(bad.rejected.length, 1);
});

Deno.test("http: post, log, envelope, roster", async () => {
  const { op, roster } = await world();
  const be = new MemoryBackend();
  const base = "https://hub.test/fed/v0";
  const ask = await sign(op, "ask", { prompt: "q", to: [], seed: 1 });
  const post = await handleFed(
    new Request(`${base}/envelopes`, {
      method: "POST",
      body: JSON.stringify(ask),
    }),
    be,
    roster,
  );
  assertEquals(post!.status, 201);
  const { id } = await post!.json();
  const again = await handleFed(
    new Request(`${base}/envelopes`, {
      method: "POST",
      body: JSON.stringify(ask),
    }),
    be,
    roster,
  );
  assertEquals(again!.status, 409);
  const log = await (await handleFed(new Request(`${base}/log`), be, roster))!
    .json();
  assertEquals(log.envelopes.length, 1);
  assertEquals(log.complete, true);
  const one = await (await handleFed(
    new Request(`${base}/envelope/${id}`),
    be,
    roster,
  ))!.json() as Envelope;
  assertEquals(one.sig, ask.sig);
  assertEquals(
    await handleFed(new Request("https://hub.test/other"), be, roster),
    null,
  );
});

Deno.test("stance parsing is strict about the first line", () => {
  assertEquals(parseStance("**AGREE**\nfine").stance, "agree");
  assertEquals(parseStance("Disagree: wrong count").stance, "disagree");
  assertEquals(parseStance("I think it is right").stance, "unsure");
});
