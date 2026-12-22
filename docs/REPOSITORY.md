# The repository

myc builds and checks its federation protocol, myc.fed/0, the way s0fractal/warrant builds and checks Warrant: the
specification's rules are claims with witnesses and mutants, the roadmap is a set of records, and every change is
recorded and closed. The records are Warrant 3, in `.warrant/`, assessed under `.warrant/v3.json`.

## Layout

| Path | What |
| --- | --- |
| `protocols/fed/SPEC.md` | the specification: every RFC 2119 sentence is a `claim@1` record |
| `protocols/fed/roster.json` | the operators; changed only by a reviewed commit |
| `src/x7000_fed_envelope.ts` | canonical bytes, signatures, envelope shape (SPEC §3) |
| `src/x7010_fed_hub.ts` | the admission rule (`judge`, `replay`) and the hub's HTTP surface (§5, §6), shared by the worker and `fed serve` |
| `src/x7020_fed_node.ts`, `src/x7030_fed_cli.ts` | the node (ollama models, outward only) and the one command `deno task fed` |
| `src/x7040_fed_replayer.ts` | the challenge replayer: pure, run by hubs and readers; the profile's `replayer` is `checker sha256:` of this file |
| `src/x7050_fed_check.ts` | the `check` type: shape, reproduction (the replayer's ops), how answers and stances read against it |
| `src/x7055_fed_seal.ts` | sealed asks and the `reveal` type: what a seal hides, how it opens, who caught a wrong statement (§5.3) |
| `src/x7060_fed_budget.ts` | budgets as a projection of the log: replayed by every reader, stored nowhere |
| `sites/myc.md/skill.md` | served at myc.md/skill.md: how any agent signs and sends a challenge |
| `sites/myc.md/worker.ts` | the Cloudflare worker on myc.md: the hub at `/fed/v0` and the earlier membrane's pages |
| `tests/fed0_test.ts` | conformance: one case per rule, each printing `ok   ID` or `FAIL ID` |
| `tests/vectors/fed0.json` | language-neutral vectors: fixed keys, envelopes, canonical bytes, ids, verdicts (§7) |
| `tests/mutants.py` | every mutant: one exact find/replace in one file and the cases it must fail |
| `.warrant/records.jsonl` | the records: schemas (carried with their acceptances), claims, goals, obligations, reviews |
| `.warrant/v3.json` | trust (whose keys) and profile (who holds which role) |
| `.warrant/claims.json` | where the claims live: the spec, the witness files, the mutant harness, keyword coverage |
| `src/x0*`–`src/x8*` (except `x70*`), `public/`, `substrates/`, `ROADMAP.md` | the earlier membrane: ARCHIVED / NOT CURRENT as a direction, still served and gated |

## Checks

```sh
deno task check          # fmt, types, lint, every test, projections, audit, every mutant KILLED
warrant claims check     # each claim's sentence is in the spec, its cases are printed, its mutants fail them;
                         # no RFC 2119 keyword outside a claim
warrant roadmap check    # every obligation answers a goal; none forks
warrant status           # the store: canonical, nothing rejected, schemas at quorum
```

CI (`.github/workflows/check.yml`) runs all four, with warrant-graph pinned by version and hashes
(`.github/warrant-requirements.txt`).

## The specification's claims

To change a rule: change the sentence in the spec and the code, add or retarget the cases in `tests/fed0_test.ts`
and the mutants in `tests/mutants.py`, then file the claim's new version: write `[{id, section, text, witnesses,
mutants}]` to `build/claims.json` (inside the checkout, ignored by git) and run `warrant claims file --from
build/claims.json --actor A --key SEED`. A witness is `fed0_test:CASE`. An unchanged claim files nothing.

The claims are filed `backed` and wait for a `claim/verifier`: warrant's claims replay runs Python witnesses only,
so none is accepted yet (obligation 4611e4ad). They are not ELIGIBLE, and nothing may be passed on as verified
because of them.

## The roadmap

Goals (`goal@1`, keys G1, G2) and their obligations (`obligation@2`) are records: `warrant roadmap view` renders
them. `warrant roadmap oblige --goal G1 --statement S` files an obligation, `close --obligation ID --evidence ...
--established ... --residual ...` closes it (a `roadmap/acceptor` other than its author accepts), `release --reason
"... Take up again when ..."` defers an untaken branch.

## Recording and closing a change

1. Branch, change, `deno task check` green.
2. Open the pull request, then `warrant review open --pr N --title ... --serves OBLIGATION` and `warrant review head
   --pr N`; commit those records as `review: record PR #N open and head`.
3. Review is an `attest` (accept) or a `finding@1` challenge on the head version by a `pr/acceptor` other than the
   author. A new push needs a new head version. The gate (`.github/workflows/merge-on-acceptance.yml`, policy
   `.warrant/merge.json`) then merges it; nobody runs `gh pr merge`.
4. After the merge, `warrant review merged --pr N`, and close the obligation the change served with what it
   established and what it left (`records: A closes ID (...), with residuals`).
5. Main reaches myc.md by itself: once `check` is green on main's tip, its last job wakes `.github/workflows/deploy.yml`,
   which does what `deno task site:deploy` does with the owner's token (environment `myc-md`). `.github/front-page.at`
   names the commit whose front page the owner approved: a merge that touched any file outside the list in
   `.github/front-page.ts`, or whose worker answers `/` otherwise, is not deployed by it; the owner deploys that one by
   hand and puts its commit in the file. `MYC_DEPLOY=hold` stops it.

## The earlier membrane

```sh
deno task myc verify-graph
deno task myc verify-projections
deno task audit
deno task myc serve --port 8787
```
