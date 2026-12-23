// myc/src/x7040_fed_warrant.ts — Export admitted myc.fed/0 envelopes to a
// self-contained Warrant 3 store (obligation 06d72ce4) and compute
// bidirectional hub mirror diffs (obligation 93bfaca7).

import { existsSync } from "node:fs";
import { join } from "jsr:@std/path@1.1.4";
import {
  canonical,
  type Envelope,
  envelopeId,
  fromHex,
  type Json,
  type KeyPair,
  sha256Hex,
  toHex,
} from "./x7000_fed_envelope.ts";
import { replay, type Roster } from "./x7010_fed_hub.ts";
import { type Hub } from "./x7020_fed_node.ts";
import { isSeal } from "./x7050_fed_check.ts";

const WARRANT_SIG_DOMAIN = new TextEncoder().encode("warrant-sig-v3:");

// A Warrant record's body is at most 16384 bytes of canonical JSON. One long
// text and the names beside it stay under that, whatever characters they hold.
const LONG_TEXT = 8192;
const SHORT_TEXT = 512;

/** `text` for a record: no lone surrogate (Warrant refuses a record with
 * one), and at most `max` bytes of canonical JSON, cut between characters and
 * ended with an ellipsis. The exact text is in the envelope's blob. */
export function recordText(value: unknown, max = LONG_TEXT): string {
  const text = String(value ?? "").toWellFormed();
  const size = (s: string) => enc.encode(JSON.stringify(s)).length - 2;
  if (size(text) <= max) return text;
  let room = max - size("…");
  let out = "";
  for (const ch of text) {
    room -= size(ch);
    if (room < 0) break;
    out += ch;
  }
  return out + "…";
}

export interface WarrantRecord {
  warrant: "3";
  kind: "schema" | "entity" | "attest" | "challenge";
  actor: string;
  at: number;
  prev: string | null;
  schema: string | null;
  lineage: string | null;
  refs: string[];
  guard: null | {
    quorum: number;
    roles: string[];
    match: Record<string, Json>;
    requires: string[];
  };
  body: Record<string, Json>;
}

export interface WarrantExportBundle {
  v3Json: string;
  blobs: Map<string, Uint8Array>;
  lines: string[];
  summary: {
    exported: number;
    skipped_rejected: number;
    duplicates_ignored: number;
    schemas: number;
    entities: number;
    blobs: number;
    ask_id: string | null;
    root_ids: string[];
    actor: string;
    key_id: string;
  };
}

export interface ExportOptions {
  exporterKey: KeyPair;
  actorName: string;
  askId?: string;
  repository?: string;
}

export interface MirrorDiffResult {
  only_in_source: string[];
  only_in_target: string[];
  shared: string[];
  source_admitted: number;
  target_admitted: number;
  source_rejected: number;
  target_rejected: number;
}

export interface MirrorSyncResult extends MirrorDiffResult {
  dry_run: boolean;
  both: boolean;
  pushed_to_target: Record<string, number>;
  pulled_to_source: Record<string, number>;
}

const enc = new TextEncoder();

export async function warrantKeyId(pubHex: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    fromHex(pubHex) as BufferSource,
  );
  return toHex(new Uint8Array(digest));
}

export async function warrantRecordId(rec: WarrantRecord): Promise<string> {
  return await sha256Hex(canonical(rec));
}

export async function warrantSignLine(
  rec: WarrantRecord,
  keyPair: KeyPair,
): Promise<{ id: string; line: string }> {
  const id = await warrantRecordId(rec);
  const idBytes = fromHex(id);
  const msg = new Uint8Array(WARRANT_SIG_DOMAIN.length + idBytes.length);
  msg.set(WARRANT_SIG_DOMAIN, 0);
  msg.set(idBytes, WARRANT_SIG_DOMAIN.length);

  const priv = await crypto.subtle.importKey(
    "pkcs8",
    fromHex(keyPair.priv) as BufferSource,
    { name: "Ed25519" },
    false,
    ["sign"],
  );
  const sigRaw = new Uint8Array(
    await crypto.subtle.sign("Ed25519", priv, msg as BufferSource),
  );
  const sig = {
    ed25519: toHex(sigRaw),
    key: await warrantKeyId(keyPair.pub),
  };
  return { id, line: canonical({ record: rec, sig }) + "\n" };
}

function schemaDefinitions(): {
  name: string;
  fields: Record<string, string>;
}[] {
  const common = {
    state: "str",
    envelope_id: "str",
    fed_type: "str",
    from: "str",
    at: "str",
    blob: "ref",
  };
  // The program that settles it, and the number it gives.
  const settled = { op: "str", text: "str", needle: "str?", expect: "int" };
  return [
    {
      name: "fed-card@1",
      fields: {
        ...common,
        member: "str",
        name: "str",
        node: "str",
        model: "str",
      },
    },
    {
      name: "fed-revoke@1",
      fields: { ...common, member: "str", card: "ref?" },
    },
    {
      name: "fed-ask@1",
      fields: { ...common, prompt: "str", seed: "int", sealed: "str?" },
    },
    {
      name: "fed-request@1",
      fields: { ...common, prompt: "str", seed: "int" },
    },
    {
      name: "fed-answer@1",
      fields: {
        ...common,
        ask: "ref",
        text_sha256: "str",
        preview: "str",
        model: "str",
        eval_ms: "int",
      },
    },
    {
      name: "fed-stance@1",
      fields: {
        ...common,
        target: "ref",
        stance: "str",
        reason: "str",
      },
    },
    {
      name: "fed-challenge@1",
      fields: {
        ...common,
        target: "ref",
        quote: "str",
        claimed: "int",
        ...settled,
      },
    },
    { name: "fed-check@1", fields: { ...common, ask: "ref", ...settled } },
    {
      name: "fed-reveal@1",
      fields: {
        ...common,
        ask: "ref",
        statement: "str",
        claimed: "int",
        salt: "str",
        ...settled,
      },
    },
  ];
}

function selectRoundEnvelopes(
  admitted: { id: string; env: Envelope }[],
  askId: string,
): { id: string; env: Envelope }[] {
  const byId = new Map(admitted.map((x) => [x.id, x]));
  if (!byId.has(askId)) {
    throw new Error(`UNKNOWN_ASK ask ${askId.slice(0, 12)} is not admitted`);
  }
  // The round is what refers to the ask, or to what refers to it: an answer,
  // the check or the reveal, a stance on any of these or on another stance, a
  // challenge. The log admits nothing before what it refers to, so one pass
  // reaches all of it.
  const keep = new Set<string>([askId]);
  const parties = new Set<string>([byId.get(askId)!.env.from]);
  for (const item of admitted) {
    const b = item.env.body as Record<string, unknown>;
    if (keep.has(String(b.ask)) || keep.has(String(b.target))) {
      keep.add(item.id);
      parties.add(item.env.from);
    }
  }
  for (const item of admitted) {
    const b = item.env.body as Record<string, unknown>;
    if (
      (item.env.type === "card" || item.env.type === "revoke") &&
      parties.has(String(b.member ?? ""))
    ) {
      keep.add(item.id);
    }
  }
  return admitted.filter((item) => keep.has(item.id));
}

/** The fields of a body's check and the number it gives. */
function settledBy(b: Record<string, Json>): Record<string, Json> {
  const c = (b.check ?? {}) as Record<string, Json>;
  return {
    op: String(c.op ?? ""),
    text: recordText(c.text, LONG_TEXT / 2),
    needle: c.needle === undefined ? null : recordText(c.needle, SHORT_TEXT),
    expect: typeof b.expect === "number" ? b.expect : 0,
  };
}

function entityPayload(
  item: { id: string; env: Envelope },
  idToRecord: Map<string, string>,
  cardByMember: Map<string, string>,
): { schema: string; refs: string[]; body: Record<string, Json> } {
  const { id, env } = item;
  const b = env.body as Record<string, Json>;
  const base: Record<string, Json> = {
    state: "admitted",
    envelope_id: id,
    fed_type: env.type,
    from: env.from,
    at: env.at,
    blob: id,
  };
  const refs = new Set<string>([id]);
  switch (env.type) {
    case "card": {
      const m = (b.model ?? {}) as Record<string, Json>;
      return {
        schema: "fed-card@1",
        refs: [...refs].sort(),
        body: {
          ...base,
          member: String(b.member ?? ""),
          name: recordText(b.name, SHORT_TEXT),
          node: recordText(b.node, SHORT_TEXT),
          model: recordText(m.name, SHORT_TEXT),
        },
      };
    }
    case "revoke": {
      const member = String(b.member ?? "");
      const cardRec = cardByMember.get(member) ?? null;
      if (cardRec) refs.add(cardRec);
      return {
        schema: "fed-revoke@1",
        refs: [...refs].sort(),
        body: { ...base, member, card: cardRec },
      };
    }
    case "ask":
      return {
        schema: "fed-ask@1",
        refs: [...refs].sort(),
        body: {
          ...base,
          prompt: recordText(b.prompt),
          seed: typeof b.seed === "number" ? b.seed : 0,
          sealed: isSeal(b.sealed) ? b.sealed : null,
        },
      };
    case "request":
      return {
        schema: "fed-request@1",
        refs: [...refs].sort(),
        body: {
          ...base,
          prompt: recordText(b.prompt),
          seed: typeof b.seed === "number" ? b.seed : 0,
        },
      };
    case "answer": {
      const askRec = idToRecord.get(String(b.ask ?? ""));
      if (!askRec) {
        throw new Error(`MISSING_REF answer ${id.slice(0, 12)} missing ask`);
      }
      refs.add(askRec);
      const m = (b.model ?? {}) as Record<string, Json>;
      return {
        schema: "fed-answer@1",
        refs: [...refs].sort(),
        body: {
          ...base,
          ask: askRec,
          text_sha256: String(b.text_sha256 ?? ""),
          preview: recordText(b.text),
          model: recordText(m.name, SHORT_TEXT),
          eval_ms: typeof b.eval_ms === "number" ? b.eval_ms : 0,
        },
      };
    }
    case "stance": {
      const targetRec = idToRecord.get(String(b.target ?? ""));
      if (!targetRec) {
        throw new Error(
          `MISSING_REF stance ${id.slice(0, 12)} missing target`,
        );
      }
      refs.add(targetRec);
      return {
        schema: "fed-stance@1",
        refs: [...refs].sort(),
        body: {
          ...base,
          target: targetRec,
          stance: String(b.stance ?? "unsure"),
          reason: recordText(b.reason),
        },
      };
    }
    case "challenge": {
      const targetRec = idToRecord.get(String(b.target ?? ""));
      if (!targetRec) {
        throw new Error(
          `MISSING_REF challenge ${id.slice(0, 12)} missing target`,
        );
      }
      refs.add(targetRec);
      return {
        schema: "fed-challenge@1",
        refs: [...refs].sort(),
        body: {
          ...base,
          target: targetRec,
          quote: recordText(b.quote, 2 * SHORT_TEXT),
          claimed: typeof b.claimed === "number" ? b.claimed : 0,
          ...settledBy(b),
        },
      };
    }
    case "check":
    case "reveal": {
      const askRec = idToRecord.get(String(b.ask ?? ""));
      if (!askRec) {
        throw new Error(
          `MISSING_REF ${env.type} ${id.slice(0, 12)} missing ask`,
        );
      }
      refs.add(askRec);
      const body = { ...base, ask: askRec, ...settledBy(b) };
      return {
        schema: `fed-${env.type}@1`,
        refs: [...refs].sort(),
        body: env.type === "check" ? body : {
          ...body,
          statement: recordText(b.statement, LONG_TEXT / 2),
          claimed: typeof b.claimed === "number" ? b.claimed : 0,
          salt: String(b.salt ?? ""),
        },
      };
    }
  }
}

export async function buildWarrantExport(
  roster: Roster,
  log: Envelope[],
  opts: ExportOptions,
): Promise<WarrantExportBundle> {
  const replayed = await replay(roster, log);
  const selected = opts.askId
    ? selectRoundEnvelopes(replayed.admitted, opts.askId)
    : replayed.admitted;

  const keyId = await warrantKeyId(opts.exporterKey.pub);
  const v3Doc = {
    warrant: "repository/3",
    repository: opts.repository ?? "s0fractal/myc-fed-export",
    trust: {
      warrant: "trust/3",
      keys: { [opts.actorName]: [opts.exporterKey.pub] },
    },
    profile: {
      warrant: "profile/3",
      roles: { "schema/author": [opts.actorName] },
      quorum: { "schema/author": 1 },
    },
  };

  let atCursor = Math.floor(Date.now() / 1000);
  if (selected.length > 0) {
    const firstMs = Date.parse(selected[0].env.at);
    // A record's time is not negative; an envelope may say any year.
    if (!Number.isNaN(firstMs)) {
      atCursor = Math.max(0, Math.floor(firstMs / 1000));
    }
  }
  const nextAt = (iso?: string): number => {
    const parsed = iso ? Math.floor(Date.parse(iso) / 1000) : atCursor;
    atCursor = Number.isFinite(parsed) && parsed >= atCursor
      ? parsed
      : atCursor;
    return atCursor;
  };

  const lines: string[] = [];
  const blobs = new Map<string, Uint8Array>();
  let prev: string | null = null;

  const defs = schemaDefinitions();
  for (const def of defs) {
    const rec: WarrantRecord = {
      warrant: "3",
      kind: "schema",
      actor: opts.actorName,
      at: nextAt(),
      prev,
      schema: null,
      lineage: null,
      refs: [],
      guard: null,
      body: {
        name: def.name,
        fields: def.fields,
        states: { admitted: null },
        closed: [],
        successors: {},
      },
    };
    const signed = await warrantSignLine(rec, opts.exporterKey);
    lines.push(signed.line);
    prev = signed.id;
  }

  const idToRecord = new Map<string, string>();
  const cardByMember = new Map<string, string>();
  const rootIds: string[] = [];

  for (const item of selected) {
    blobs.set(item.id, enc.encode(canonical(item.env)));
    const payload = entityPayload(item, idToRecord, cardByMember);
    const rec: WarrantRecord = {
      warrant: "3",
      kind: "entity",
      actor: opts.actorName,
      at: nextAt(item.env.at),
      prev,
      schema: payload.schema,
      lineage: null,
      refs: payload.refs,
      guard: null,
      body: payload.body,
    };
    const signed = await warrantSignLine(rec, opts.exporterKey);
    lines.push(signed.line);
    prev = signed.id;
    idToRecord.set(item.id, signed.id);
    if (item.env.type === "card") {
      const m = String((item.env.body as Record<string, Json>).member ?? "");
      if (m && !cardByMember.has(m)) cardByMember.set(m, signed.id);
    }
    rootIds.push(signed.id);
  }

  return {
    v3Json: JSON.stringify(v3Doc, null, 1) + "\n",
    blobs,
    lines,
    summary: {
      exported: selected.length,
      skipped_rejected: replayed.rejected.length,
      duplicates_ignored: replayed.duplicates,
      schemas: defs.length,
      entities: selected.length,
      blobs: blobs.size,
      ask_id: opts.askId ?? null,
      root_ids: rootIds,
      actor: opts.actorName,
      key_id: keyId,
    },
  };
}

export async function exportRoundToWarrant(
  outDir: string,
  roster: Roster,
  log: Envelope[],
  opts: ExportOptions,
): Promise<WarrantExportBundle["summary"] & { out: string }> {
  const wdir = join(outDir, ".warrant");
  // A store already there is somebody's records: never written over.
  if (existsSync(wdir)) {
    throw new Error(`EXISTS ${wdir} is there already; export into a new one`);
  }
  const bundle = await buildWarrantExport(roster, log, opts);
  const bdir = join(wdir, "blobs");
  Deno.mkdirSync(bdir, { recursive: true });
  Deno.writeTextFileSync(join(wdir, "v3.json"), bundle.v3Json);
  for (const [id, bytes] of bundle.blobs) {
    Deno.writeFileSync(join(bdir, id), bytes);
  }
  // Sort lines in canonical Warrant order (by sha256(canon(record)) id hex)
  const keyed: { id: string; line: string }[] = [];
  for (const l of bundle.lines) {
    const obj = JSON.parse(l) as { record: WarrantRecord };
    keyed.push({ id: await warrantRecordId(obj.record), line: l });
  }
  keyed.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  Deno.writeTextFileSync(
    join(wdir, "records.jsonl"),
    keyed.map((k) => k.line).join(""),
  );
  return { out: outDir, ...bundle.summary };
}

export async function mirrorDiff(
  srcLog: Envelope[],
  dstLog: Envelope[],
  roster: Roster,
): Promise<{
  diff: MirrorDiffResult;
  srcAdmitted: { id: string; env: Envelope }[];
  dstAdmitted: { id: string; env: Envelope }[];
}> {
  const [srcRep, dstRep] = await Promise.all([
    replay(roster, srcLog),
    replay(roster, dstLog),
  ]);
  const srcSet = new Set(srcRep.admitted.map((x) => x.id));
  const dstSet = new Set(dstRep.admitted.map((x) => x.id));
  const onlyInSource = [...srcSet].filter((id) => !dstSet.has(id)).sort();
  const onlyInTarget = [...dstSet].filter((id) => !srcSet.has(id)).sort();
  const shared = [...srcSet].filter((id) => dstSet.has(id)).sort();
  return {
    diff: {
      only_in_source: onlyInSource,
      only_in_target: onlyInTarget,
      shared,
      source_admitted: srcRep.admitted.length,
      target_admitted: dstRep.admitted.length,
      source_rejected: srcRep.rejected.length,
      target_rejected: dstRep.rejected.length,
    },
    srcAdmitted: srcRep.admitted,
    dstAdmitted: dstRep.admitted,
  };
}

async function postMissing(
  items: { id: string; env: Envelope }[],
  missingSet: Set<string>,
  dest: Hub,
): Promise<Record<string, number>> {
  const tally: Record<string, number> = {};
  for (const item of items) {
    if (!missingSet.has(item.id)) continue;
    const j = await dest.post(item.env);
    const k = j.ok ? "ADMITTED" : (j.problems[0] ?? "REFUSED").split(" ")[0];
    tally[k] = (tally[k] ?? 0) + 1;
  }
  return tally;
}

export async function mirrorSync(
  srcHub: Hub,
  dstHub: Hub,
  roster: Roster,
  opts: { both?: boolean; dryRun?: boolean } = {},
): Promise<MirrorSyncResult> {
  const dryRun = !!opts.dryRun;
  const both = !!opts.both;
  const [srcLog, dstLog] = await Promise.all([srcHub.log(), dstHub.log()]);
  const { diff, srcAdmitted, dstAdmitted } = await mirrorDiff(
    srcLog,
    dstLog,
    roster,
  );
  const pushed = dryRun
    ? {}
    : await postMissing(srcAdmitted, new Set(diff.only_in_source), dstHub);
  const pulled = both && !dryRun
    ? await postMissing(dstAdmitted, new Set(diff.only_in_target), srcHub)
    : {};
  return {
    ...diff,
    dry_run: dryRun,
    both,
    pushed_to_target: pushed,
    pulled_to_source: pulled,
  };
}

export { envelopeId };
