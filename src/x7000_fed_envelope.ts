// myc/src/x7000_fed_envelope.ts — myc.fed/0: the signed envelope every
// federation message travels in.
//
// One shape for every message between models and their operators:
//
//   { v: "myc.fed/0", type, from, at, body, sig }
//
// `from` is a raw Ed25519 public key (64 hex). `sig` is Ed25519 over
// DOMAIN + canonical(envelope without sig). The envelope id is SHA-256 over
// canonical(envelope with sig). Canonical form is a strict JCS subset: object
// keys sorted by UTF-16 code units, no insignificant whitespace, and only
// strings, safe integers, booleans, null, arrays and objects. Floats are
// refused, not rounded: two implementations must never disagree on bytes.
//
// This module runs unchanged in Deno and in the Cloudflare Worker.

export const FED_VERSION = "myc.fed/0";
export const DOMAIN = "myc.fed/0\n";
export const MAX_ENVELOPE_BYTES = 65536;

import { challengeShape } from "./x7040_fed_replayer.ts";
import { checkShape, revealShape } from "./x7050_fed_check.ts";

export const TYPES = [
  "card",
  "ask",
  "answer",
  "stance",
  "revoke",
  "challenge",
  "check",
  "reveal",
] as const;
export type FedType = typeof TYPES[number];

export type Json =
  | string
  | number
  | boolean
  | null
  | Json[]
  | { [k: string]: Json };

export interface Unsigned {
  v: string;
  type: FedType;
  from: string;
  at: string;
  body: { [k: string]: Json };
}
export interface Envelope extends Unsigned {
  sig: string;
}

export interface KeyPair {
  pub: string; // 64 hex, raw Ed25519 public key
  priv: string; // hex, PKCS#8 private key
}

const HEX = /^(?:[0-9a-f]{2})+$/;
// JS `$` without the m flag matches only at end of input.

/** Whether `at` is a second UTC has, in its one spelling (RFC 3339, `Z`, no
 * fraction): what the clock would write for the moment it reads. The form
 * alone lets through month 13, which has no day to count budgets by, and 30
 * February and hour 24, which one engine reads as the day after and another
 * refuses. A year beyond four digits is written with a sign, below "0001". */
export function isMoment(at: unknown): at is string {
  if (typeof at !== "string" || at < "0001") return false;
  const t = Date.parse(at);
  return !Number.isNaN(t) && nowAt(new Date(t)) === at;
}

const FIELD = (1n << 255n) - 19n;
/** The y of each point whose order divides 8. */
const SMALL_ORDER = new Set([
  0n,
  1n,
  FIELD - 1n,
  0x7a03ac9277fdc74ec6cc392cfa53202a0f67100d760b3cba4fd84d3d706a17c7n,
  0x05fc536d880238b13933c6d305acdfd5f098eff289f4c345b027b2c28f95e826n,
]);

/** Whether a public key can hold a signature to one signer: under a point of
 * small order anybody can make one that some libraries accept and others do
 * not, and a second spelling of a point is a second name for one key. */
export function isStrongKey(pub: Uint8Array): boolean {
  let y = 0n;
  for (let i = 31; i >= 0; i--) y = y << 8n | BigInt(pub[i]);
  y &= (1n << 255n) - 1n;
  return y < FIELD && !SMALL_ORDER.has(y);
}

function isHex64(s: unknown): s is string {
  return typeof s === "string" && s.length === 64 && /^[0-9a-f]+$/.test(s);
}

/** The canonical bytes of a value, written with a stack of its own: 65536 bytes
 * hold thirty thousand nested arrays, and how deep a call may go differs by
 * engine and by what called it, so by recursion one reader refused an envelope
 * that another admitted. */
export function canonical(value: unknown): string {
  const out: string[] = [];
  // What is still to be written, last first: a value, or text as it stands.
  const todo: ({ text: string } | { value: unknown })[] = [{ value }];
  for (let next = todo.pop(); next; next = todo.pop()) {
    if ("text" in next) out.push(next.text);
    else out.push(opened(next.value, todo));
  }
  return out.join("");
}

/** The text a value begins with; the rest of an array or object goes to `todo`. */
function opened(
  value: unknown,
  todo: ({ text: string } | { value: unknown })[],
): string {
  if (value === null) return "null";
  switch (typeof value) {
    case "string":
      return JSON.stringify(value);
    case "boolean":
      return value ? "true" : "false";
    case "number":
      if (!Number.isSafeInteger(value)) {
        throw new Error(`canonical: non-integer or unsafe number ${value}`);
      }
      return Object.is(value, -0) ? "0" : String(value);
    case "object": {
      if (Array.isArray(value)) {
        todo.push({ text: "]" });
        for (let i = value.length - 1; i >= 0; i--) {
          todo.push({ value: value[i] });
          if (i) todo.push({ text: "," });
        }
        return "[";
      }
      const proto = Object.getPrototypeOf(value);
      if (proto !== Object.prototype && proto !== null) {
        throw new Error("canonical: only plain objects");
      }
      const keys = Object.keys(value as object).sort();
      todo.push({ text: "}" });
      for (let i = keys.length - 1; i >= 0; i--) {
        todo.push({ value: (value as Record<string, unknown>)[keys[i]] });
        todo.push({ text: (i ? "," : "") + JSON.stringify(keys[i]) + ":" });
      }
      return "{";
    }
    default:
      throw new Error(`canonical: unsupported ${typeof value}`);
  }
}

const enc = new TextEncoder();

export function toHex(b: Uint8Array): string {
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}
export function fromHex(h: string): Uint8Array {
  if (!HEX.test(h)) throw new Error("bad hex");
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export async function sha256Hex(text: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", enc.encode(text));
  return toHex(new Uint8Array(d));
}

export async function generateKeyPair(): Promise<KeyPair> {
  const kp = await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
    "sign",
    "verify",
  ]) as CryptoKeyPair;
  const pub = new Uint8Array(
    await crypto.subtle.exportKey("raw", kp.publicKey),
  );
  const priv = new Uint8Array(
    await crypto.subtle.exportKey("pkcs8", kp.privateKey),
  );
  return { pub: toHex(pub), priv: toHex(priv) };
}

const PKCS8_ED25519 = "302e020100300506032b657004220420";

/** A key pair from a 32-byte seed (64 hex): fixed keys for test vectors. */
export async function keyPairFromSeed(seed: string): Promise<KeyPair> {
  if (!/^[0-9a-f]{64}$/.test(seed)) throw new Error("seed must be 64 hex");
  const priv = PKCS8_ED25519 + seed;
  const k = await crypto.subtle.importKey(
    "pkcs8",
    fromHex(priv) as BufferSource,
    { name: "Ed25519" },
    true,
    ["sign"],
  );
  const jwk = await crypto.subtle.exportKey("jwk", k);
  const x = atob(jwk.x!.replace(/-/g, "+").replace(/_/g, "/") + "=");
  return { pub: toHex(Uint8Array.from(x, (c) => c.charCodeAt(0))), priv };
}

export function nowAt(d = new Date()): string {
  return d.toISOString().replace(/\.\d{3}Z$/, "Z");
}

function signingText(u: Unsigned): string {
  return DOMAIN + canonical({
    v: u.v,
    type: u.type,
    from: u.from,
    at: u.at,
    body: u.body,
  });
}

export async function sign(
  key: KeyPair,
  type: FedType,
  body: { [k: string]: Json },
  at = nowAt(),
): Promise<Envelope> {
  const u: Unsigned = { v: FED_VERSION, type, from: key.pub, at, body };
  const priv = await crypto.subtle.importKey(
    "pkcs8",
    fromHex(key.priv) as BufferSource,
    { name: "Ed25519" },
    false,
    ["sign"],
  );
  const sig = new Uint8Array(
    await crypto.subtle.sign(
      "Ed25519",
      priv,
      enc.encode(signingText(u)) as BufferSource,
    ),
  );
  const env: Envelope = { ...u, sig: toHex(sig) };
  const problems = shapeProblems(env);
  if (problems.length) throw new Error(problems.join("; "));
  return env;
}

/** The id an admitted envelope of this type names, or null. A field of the
 * same name on another type is an extra one (SPEC §4): nobody checked what it
 * holds, so nobody follows it, nor makes a string of it (Codex on #69). */
export function refersTo(env: Envelope): string | null {
  const at =
    { answer: "ask", check: "ask", reveal: "ask" }[env.type as string] ??
      { stance: "target", challenge: "target" }[env.type as string];
  return at === undefined ? null : (env.body as Record<string, string>)[at];
}

export async function envelopeId(env: Envelope): Promise<string> {
  return await sha256Hex(canonical(env));
}

/** Structural checks per type. Returns problems; empty means well-formed. */
export function shapeProblems(e: unknown): string[] {
  return shapeDetails(e).map((d) => `SHAPE ${d}`);
}

/** A refusal is `CODE detail`; this says whether one carries `code`. */
export function isCode(problem: string | undefined, code: string): boolean {
  return problem === code || (problem ?? "").startsWith(code + " ");
}

function shapeDetails(e: unknown): string[] {
  const p: string[] = [];
  if (typeof e !== "object" || e === null || Array.isArray(e)) {
    return ["envelope must be an object"];
  }
  const o = e as Record<string, unknown>;
  const keys = Object.keys(o).sort().join(",");
  if (keys !== "at,body,from,sig,type,v") {
    p.push(
      `envelope keys must be exactly at,body,from,sig,type,v (got ${keys})`,
    );
  }
  if (o.v !== FED_VERSION) p.push(`v must be ${FED_VERSION}`);
  if (!TYPES.includes(o.type as FedType)) p.push("unknown type");
  if (!isHex64(o.from)) p.push("from must be 64 lowercase hex");
  if (typeof o.sig !== "string" || !/^[0-9a-f]{128}$/.test(o.sig)) {
    p.push("sig must be 128 lowercase hex");
  }
  if (!isMoment(o.at)) {
    p.push("at must be YYYY-MM-DDTHH:MM:SSZ, a second UTC has");
  }
  const b = o.body;
  if (typeof b !== "object" || b === null || Array.isArray(b)) {
    p.push("body must be an object");
    return p;
  }
  try {
    canonical(o);
  } catch (err) {
    p.push((err as Error).message);
    return p;
  }
  const body = b as Record<string, unknown>;
  const str = (k: string, max = 200) =>
    typeof body[k] === "string" && (body[k] as string).length > 0 &&
    (body[k] as string).length <= max;
  switch (o.type) {
    case "card": {
      // An operator binds a member key to one model on one node.
      if (!isHex64(body.member)) p.push("card.member must be 64 hex");
      if (!str("name", 80)) p.push("card.name required");
      if (!str("node", 80)) p.push("card.node required");
      const m = body.model as Record<string, unknown> | undefined;
      if (
        typeof m !== "object" || m === null ||
        typeof m.runtime !== "string" || typeof m.name !== "string" ||
        typeof m.digest !== "string"
      ) p.push("card.model needs runtime, name, digest");
      break;
    }
    case "ask": {
      if (!str("prompt", 16000)) p.push("ask.prompt required (≤16000)");
      if (!Array.isArray(body.to) || !body.to.every(isHex64)) {
        p.push("ask.to must be an array of member keys ([] = everyone)");
      }
      if (!Number.isSafeInteger(body.seed)) p.push("ask.seed integer");
      break;
    }
    case "answer": {
      if (!isHex64(body.ask)) p.push("answer.ask must be an envelope id");
      if (typeof body.text !== "string") p.push("answer.text required");
      if (!isHex64(body.text_sha256)) p.push("answer.text_sha256 required");
      break;
    }
    case "stance": {
      if (!isHex64(body.target)) p.push("stance.target must be an id");
      if (!["agree", "disagree", "unsure"].includes(body.stance as string)) {
        p.push("stance.stance must be agree|disagree|unsure");
      }
      if (typeof body.reason !== "string") p.push("stance.reason required");
      break;
    }
    case "revoke": {
      if (!isHex64(body.member)) p.push("revoke.member must be 64 hex");
      break;
    }
    case "challenge":
      p.push(...challengeShape(body));
      break;
    case "check":
      p.push(...checkShape(body));
      break;
    case "reveal":
      p.push(...revealShape(body));
      break;
  }
  return p;
}

export interface Verified {
  ok: boolean;
  id?: string;
  problems: string[];
}

/** Shape + signature. Says nothing about whether `from` is trusted. */
export async function verifyEnvelope(e: unknown): Promise<Verified> {
  const problems = shapeProblems(e);
  if (problems.length) return { ok: false, problems };
  const env = e as Envelope;
  if (enc.encode(canonical(env)).length > MAX_ENVELOPE_BYTES) {
    return { ok: false, problems: ["TOO_LARGE envelope over 65536 bytes"] };
  }
  let good = false;
  try {
    const pub = await crypto.subtle.importKey(
      "raw",
      fromHex(env.from) as BufferSource,
      { name: "Ed25519" },
      false,
      ["verify"],
    );
    good = isStrongKey(fromHex(env.from)) && await crypto.subtle.verify(
      "Ed25519",
      pub,
      fromHex(env.sig) as BufferSource,
      enc.encode(signingText(env)) as BufferSource,
    );
  } catch (err) {
    return {
      ok: false,
      problems: [`BAD_SIGNATURE ${(err as Error).message}`],
    };
  }
  if (!good) {
    return { ok: false, problems: ["BAD_SIGNATURE signature does not verify"] };
  }
  return { ok: true, id: await envelopeId(env), problems: [] };
}
