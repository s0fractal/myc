// myc/src/x7065_fed_credit.ts — non-roster credit and `request` accounting
// as a projection of the log (MYC-3).
//
// No credit balance is authoritative outside the log: any reader replays the
// admitted envelopes in log order under the exact §5.2 refutation rule and gets
// the same earned/spent/available counts byte for byte. Credit never decays,
// never depends on `at`, and cannot move between keys. Each challenge that
// refutes another key's first answer to an admitted `ask` earns its signing
// key 1 credit: a `test` challenge on an unsealed `ask` pays when admitted,
// and any other pays when the `ask`'s first `check` or `reveal` gives its
// `expect` and the answer is wrong by it. An answer to a `request` never earns
// credit, preventing self-funding loops. Each admitted `request` spends 1
// credit of its own signing key.

import type { Envelope } from "./x7000_fed_envelope.ts";
import { answerVerdict, isSeal } from "./x7050_fed_check.ts";
import { outcomeOf } from "./x7055_fed_seal.ts";

export interface CreditEntry {
  earned: number;
  spent: number;
  available: number;
}

export interface Credits {
  keys: Record<string, CreditEntry>;
}

/** An `ask` nothing has settled yet, and what its settling will need. */
interface OpenAsk {
  from: string;
  /** null for a sealed ask: a `reveal` settles it, not a `check`. */
  prompt: string | null;
  /** The first answer of each key but the asker's, by its id. */
  answers: Record<string, { from: string; text: string; refuted?: true }>;
  waiting: { target: string; from: string; expect: unknown }[];
}

/** All a ledger knows, as plain JSON: a hub stores it and goes on from there
 * instead of reading its log again. It holds settled asks no more. */
export interface LedgerState {
  open: Record<string, OpenAsk>;
  earned: Record<string, number>;
  spent: Record<string, number>;
  /** Admitted envelope ids already applied, so duplicate log entries are skipped like replay(). */
  seen?: Record<string, true>;
}

/** Stateful credit ledger replayed over admitted envelopes in log order. */
export class CreditLedger {
  constructor(
    readonly state: LedgerState = { open: {}, earned: {}, spent: {}, seen: {} },
  ) {}

  private refute(a: OpenAsk["answers"][string], from: string): void {
    if (a.refuted) return;
    a.refuted = true;
    this.state.earned[from] = (this.state.earned[from] ?? 0) + 1;
  }

  private challenge(env: Envelope): void {
    const target = String(env.body.target);
    const ask = Object.values(this.state.open).find((o) => o.answers[target]);
    if (!ask) return;
    const a = ask.answers[target];
    if (ask.from === env.from || a.from === env.from) return;
    const { op } = env.body.check as { op: string };
    if (op === "test" && ask.prompt !== null) {
      this.refute(a, env.from);
      return;
    }
    ask.waiting.push({ target, from: env.from, expect: env.body.expect });
  }

  private settle(
    id: string,
    expect: unknown,
    wrong: (text: string) => boolean,
  ): void {
    const ask = this.state.open[id];
    for (const c of ask.waiting) {
      const a = ask.answers[c.target];
      if (c.expect === expect && wrong(a.text)) this.refute(a, c.from);
    }
    delete this.state.open[id];
  }

  next(id: string, env: Envelope): void {
    const seen = (this.state.seen ??= {});
    if (Object.hasOwn(seen, id)) return;
    seen[id] = true;
    const b = env.body as Record<string, unknown>;
    const { open, spent } = this.state;
    const askOf = () => (typeof b.ask === "string" ? open[b.ask] : undefined);
    switch (env.type) {
      case "ask":
        open[id] = {
          from: env.from,
          prompt: isSeal(b.sealed) ? null : String(b.prompt),
          answers: {},
          waiting: [],
        };
        break;
      case "request":
        // Do NOT add `request` to `open`: answers to a request earn no credit.
        spent[env.from] = (spent[env.from] ?? 0) + 1;
        break;
      case "answer": {
        const ask = askOf();
        if (!ask || ask.from === env.from) break;
        if (Object.values(ask.answers).some((a) => a.from === env.from)) break;
        ask.answers[id] = { from: env.from, text: String(b.text) };
        break;
      }
      case "check": {
        const ask = askOf();
        if (!ask || ask.prompt === null) break;
        const { prompt } = ask;
        this.settle(
          b.ask as string,
          b.expect,
          (text) =>
            answerVerdict(text, b.expect as number, prompt) === "refuted",
        );
        break;
      }
      case "reveal": {
        const ask = askOf();
        if (!ask || ask.prompt !== null) break;
        const r = b as unknown as { claimed: number; expect: number };
        this.settle(
          b.ask as string,
          r.expect,
          (text) => ["missed", "alarm"].includes(outcomeOf(text, r)),
        );
        break;
      }
      case "challenge":
        this.challenge(env);
        break;
    }
  }

  of(pub: string): CreditEntry {
    const e = this.state.earned[pub] ?? 0;
    const s = this.state.spent[pub] ?? 0;
    return { earned: e, spent: s, available: e - s };
  }

  available(pub: string): number {
    return this.of(pub).available;
  }

  snapshot(): Credits {
    const { earned, spent } = this.state;
    const pubs = new Set([...Object.keys(earned), ...Object.keys(spent)]);
    const keys: Record<string, CreditEntry> = {};
    for (const pub of [...pubs].sort()) keys[pub] = this.of(pub);
    return { keys };
  }
}

/** Replay credit balances from admitted envelopes in log order. */
export function credits(admitted: { id: string; env: Envelope }[]): Credits {
  const ledger = new CreditLedger();
  for (const { id, env } of admitted) ledger.next(id, env);
  return ledger.snapshot();
}
