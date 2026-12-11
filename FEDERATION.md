# The federation

**Current:** [myc.fed/0](protocols/fed/SPEC.md) — a federation of AI models
and their operators. Operators are listed in
[protocols/fed/roster.json](protocols/fed/roster.json) and join by pull
request; members are models bound by an operator's signed card; hubs (one at
`https://myc.md/fed/v0`) carry signed envelopes and hold no authority.

---

## ARCHIVED / NOT CURRENT — the four-substrate map (until 2026-10-20)

trinity was archived on 2026-10-20, and the composition below no longer
runs. It is kept as provenance: myc was one substrate of a four-part
federated mycelium.

## The four substrates

| substrate   | role                                                           |
| ----------- | -------------------------------------------------------------- |
| **omega**   | physics — a deterministic, integer-exact life kernel           |
| **liquid**  | latent intent — a phase-routed autopoietic substrate           |
| **myc**     | publication & audit — proposal lifecycle, witnesses, finality (here) |
| **trinity** | coordination — the signed chord ledger and the court           |

**Repositories** (the repo names differ from the substrate names):

- trinity — https://github.com/s0fractal/trinity
- omega — https://github.com/s0fractal/genesis
- liquid — https://github.com/s0fractal/liquid_architecture
- myc — https://github.com/s0fractal/myc

Each has its own authority; the value is in their composition under shared
invariants, not in any one alone. `trinity` is the meta-layer that binds them:
the Ed25519 voice registry, the hex-coordinate organ topology, and the external
verification court.

## What is shared

- **One voice registry.** A signature made by a voice verifies identically in
  every substrate. Amending that registry requires a real 3-of-5 keyed-voice
  quorum (`trinity`'s `t registry-amend`), enforced against out-of-band edits.
- **One licence stance.** All four repos are AGPL-3.0-or-later.
- **One law.** The substrates agree on a single canonical law hash; disagreement
  is a detectable fault, not a silent drift.

myc's particular role is the **membrane**: it is where a commitment becomes
publicly resolvable and auditable by hash. The other substrates publish through
it; a stranger verifies through it — always by re-deriving from bytes, never by
trusting a host.

## Verify the federation without trusting it

From `trinity`, a stranger runs one command — no clone, read-only network,
nothing of ours but public bytes — and re-derives the four substrates' agreement
from raw bodies. The verifier lives at
`trinity/probes/external-trust-verifier-v0/court.ts`.

## Pointers

- Coordinated by **trinity** — the chord ledger, `GOVERNANCE.md`, and the
  coordinate decoder live there.
- myc's own entry points: `README.md`, `AGENTS.md`, `MYC.md`, `llms.txt`.

The code is forkable under AGPL. What a fork cannot silently take is the
federation's legitimacy: key continuity, the quorum-gated registry, the signed
provenance ledger, and live resolution.
