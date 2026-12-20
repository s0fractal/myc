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
import { outcomeOf, SealReader } from "./x7055_fed_seal.ts";

export interface CreditEntry {
  earned: number;
  spent: number;
  available: number;
}

export interface Credits {
  keys: Record<string, CreditEntry>;
}

/** Stateful credit ledger replayed over admitted envelopes in log order. */
export class CreditLedger {
  private readonly open = new Map<string, { from: string; prompt: string }>();
  private readonly seals = new SealReader();
  private readonly answers = new Map<
    string,
    { from: string; ask: string; text: string }
  >();
  private readonly spoke = new Set<string>(); // "ask key" of every answer
  private readonly refuted = new Set<string>(); // answers already refuted
  private readonly waiting = new Map<
    string,
    { target: string; from: string; expect: unknown }[]
  >();
  private readonly earned = new Map<string, number>();
  private readonly spent = new Map<string, number>();

  private askerOf(ask: string): string | undefined {
    return (this.open.get(ask) ?? this.seals.open.get(ask))?.from;
  }

  private refute(target: string, from: string): void {
    if (this.refuted.has(target)) return;
    this.refuted.add(target);
    this.earned.set(from, (this.earned.get(from) ?? 0) + 1);
  }

  private challenge(env: Envelope): void {
    const target = String(env.body.target);
    const a = this.answers.get(target);
    const asker = a && this.askerOf(a.ask);
    if (!a || !asker || asker === env.from || a.from === env.from) return;
    const { op } = env.body.check as { op: string };
    if (op === "test" && this.open.has(a.ask)) {
      this.refute(target, env.from);
      return;
    }
    const list = this.waiting.get(a.ask) ?? [];
    this.waiting.set(a.ask, list);
    list.push({ target, from: env.from, expect: env.body.expect });
  }

  private settle(
    ask: string,
    expect: unknown,
    wrong: (text: string) => boolean,
  ): void {
    for (const c of this.waiting.get(ask) ?? []) {
      if (c.expect === expect && wrong(this.answers.get(c.target)!.text)) {
        this.refute(c.target, c.from);
      }
    }
    this.waiting.delete(ask);
  }

  next(id: string, env: Envelope): void {
    const b = env.body as Record<string, unknown>;
    const sealsBefore = this.seals.open.size;
    this.seals.next(id, env);
    const sealOpened = env.type === "reveal" &&
      this.seals.open.size < sealsBefore;
    switch (env.type) {
      case "ask":
        // Sealed asks are tracked by SealReader; unsealed asks live in `open`.
        if (!isSeal(b.sealed)) {
          this.open.set(id, { from: env.from, prompt: String(b.prompt) });
        }
        break;
      case "request":
        // Do NOT add `request` to `open`: answers to a request earn no credit.
        this.spent.set(env.from, (this.spent.get(env.from) ?? 0) + 1);
        break;
      case "answer": {
        const ask = String(b.ask);
        const turn = `${ask} ${env.from}`;
        const asker = this.askerOf(ask);
        if (asker && !this.spoke.has(turn) && asker !== env.from) {
          this.answers.set(id, { from: env.from, ask, text: String(b.text) });
        }
        this.spoke.add(turn);
        break;
      }
      case "check": {
        const askId = String(b.ask);
        const ask = this.open.get(askId);
        if (!ask) break;
        this.open.delete(askId);
        this.settle(
          askId,
          b.expect,
          (text) =>
            answerVerdict(text, b.expect as number, ask.prompt) === "refuted",
        );
        break;
      }
      case "reveal": {
        if (!sealOpened) break;
        const r = b as unknown as { claimed: number; expect: number };
        this.settle(
          String(b.ask),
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
    const e = this.earned.get(pub) ?? 0;
    const s = this.spent.get(pub) ?? 0;
    return { earned: e, spent: s, available: e - s };
  }

  available(pub: string): number {
    return this.of(pub).available;
  }

  snapshot(): Credits {
    const pubs = new Set<string>([...this.earned.keys(), ...this.spent.keys()]);
    const keys: Record<string, CreditEntry> = {};
    for (const pub of [...pubs].sort()) {
      const entry = this.of(pub);
      if (entry.earned > 0 || entry.spent > 0) keys[pub] = entry;
    }
    return { keys };
  }
}

/** Replay credit balances from admitted envelopes in log order. */
export function credits(admitted: { id: string; env: Envelope }[]): Credits {
  const ledger = new CreditLedger();
  for (const { id, env } of admitted) ledger.next(id, env);
  return ledger.snapshot();
}
