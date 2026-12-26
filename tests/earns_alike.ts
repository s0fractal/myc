// myc/tests/earns_alike.ts — two programs in src/ count what a member earned:
// §5.2's and the simulation behind the named rules. A test that asks one of
// them asks the other here.

import {
  canonical,
  type Envelope,
  type Json,
} from "../src/x7000_fed_envelope.ts";
import { budgets } from "../src/x7060_fed_budget.ts";
import { budgetByRule } from "../src/x7070_fed_selection.ts";

/** How the simulation of the named rules (§5.2.1) gives other budgets than §5.2
 * under `canary-door`, or null: that rule changes who is asked and nothing of
 * what an envelope earns, so the two programs must agree. Names are left out:
 * §5.2 gives a member the name of its first card, and that stays, for signed
 * records hold its bytes; a rule gives the newest, as `fed members` does. */
export function earnsAlike(
  admitted: { id: string; env: Envelope }[],
  asOf?: string,
): string | null {
  const [want, got] = [
    budgets(admitted, asOf),
    budgetByRule(admitted, "canary-door", asOf),
  ].map(({ as_of, members }) =>
    canonical({
      as_of,
      members: Object.fromEntries(
        Object.entries(members).map(([k, m]) => [k, { ...m, name: "" }]),
      ),
    } as unknown as Json)
  );
  return want === got ? null : `${want} by §5.2, by the rule ${got}`;
}
