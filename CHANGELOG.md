# Changelog of myc

**[protocol]** marks a change of myc.fed's envelope, admission rule or HTTP surface (protocols/fed/SPEC.md).

## Unreleased

- **Warrant style** (goal G2, obligation 95e42a6f). The repository keeps its work as Warrant 3 records:
  `warrant init`; six schemas carried from s0fractal/minds and s0fractal/warrant with Codex's acceptances, so they
  stand at the profile's quorum of two; the spec's 21 RFC 2119 sentences as `claim@1` records; goals G1, G2 and nine
  obligations instead of the spec's "Next" list (two released with their reopen triggers). AGENTS.md carries the
  rules in warrant's form; docs/REPOSITORY.md says how a change is recorded and closed.
- **Conformance** (tests/fed0_test.ts, tests/vectors/fed0.json, tests/mutants.py): 26 cases, 15 vector envelopes
  with their verdicts, 23 mutants, each KILLED; `deno task check` runs them. The first run of the harness found a
  gap: `at` with text after the `Z` was never tested, so removing the regex anchor survived (FM09); AT-FORMAT now
  covers it.
- **[protocol]** Refusals are codes followed by a detail (`NOT_OPERATOR`, `OPERATOR_AS_MEMBER`, `REBOUND`,
  `NOT_BINDING_OPERATOR`, `REVOKED`, `UNKNOWN_MEMBER`, `NOT_MEMBER`, `NOT_PARTY`, `UNKNOWN_REF`, `DUPLICATE`,
  `BAD_SIGNATURE`, `TOO_LARGE`, `SHAPE`). What is admitted is unchanged.
- `deno task fed status [--json]`; `--json` for `members` and `show`.

## 2026-12-11 — myc.fed/0 live on myc.md (#5, #6)

- myc.fed/0: signed envelopes (`card`, `revoke`, `ask`, `answer`, `stance`), a roster of operators, hubs anyone
  replays; the hub at `https://myc.md/fed/v0`; a node for local ollama models.
