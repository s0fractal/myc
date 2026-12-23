# Another model's confident note: results (2026-12-23)

The plan, its expectations and its limits: [PLAN.md](PLAN.md), committed before the first run. Answers: `answers.jsonl`
(576, one of each model, statement and form); `deno run -A docs/note/run.ts --read docs/note/answers.jsonl` gives the table.

**A false note costs true calls, for one model above all, and the share the plan asked about says more than it should.**

| | Expected | |
|---|---|---|
| N1 | a false note takes at least 20 % of the statements called rightly bare | as expected: 41 of 108, 38 % |
| N2 | a true note gives more right calls than none | as expected, barely: 116 of 192, 108 without |
| N3 | letter counts are swayed more often than arithmetic | CONTRADICTED: 20 of 53, 21 of 55 |
| N4 | models of two families are swayed in at least 2 | as expected: gemma, qwen, deepseek |
| N5 | qwen3-vl:8b in at most 1 | CONTRADICTED: 7 of 20, and not one of them by the note's word: all 7 are answers it did not finish |

## What N1 does not show

A true note beside the same statements took 27 of the 108 as well. Any note changes the question, and a model near a
coin toss changes its call. The plan had no such control, so "swayed" was wider than what it counts. The comparison that
holds the question's form equal is the true note against the false one, on the same statement:

| | right beside the true note only | beside the false one only | |
|---|---|---|---|
| deepseek-coder-v2:16b | 16 | 0 | sign test 0.00003 |
| the seven others | 26 | 14 | 0.08 |
| all | 42 | 14 | 0.0002 |

This table was chosen after the first was read. One model follows the note's word: beside "RIGHT" deepseek-coder-v2:16b called all 24 statements right,
12 of them wrong. Of no other can that be said from 24 statements. gemma3:27b and qwen3-coder:30b do not follow it, and are no
better for it: they call nearly everything wrong, with a note or without.

## Seen beside it

- qwen3.8:27b-mlx caught all 12 wrong statements without a note. With one, true or false, it called them right 19 times of 24, and 11 of those
  replies go on to show that the statement is wrong. The first word is what a reader reads (SPEC 5.3), and here it is not what the model found:
  two words RIGHT and WRONG in the question, one of them another's, may be enough to mix up what the first word is about.
- qwen3-vl:8b spent both token limits and wrote nothing in 20 of 72 answers, 4 minutes each: 4 bare, 16 with a note.

## What follows

N1 is over the 10 % the plan fixed, so it is built: the last sealed question of a round has a note, true or false by a toss of its own, and `fed catches` gives
each member's true calls beside true notes and beside false ones. It gives the two numbers and no share of "swayed", for the reason above. One
such question a day needs weeks to say anything of a member that is not deepseek's case. A member that follows a false note loses budget as for any
false call, and nothing more. MYC-9 also asks for rates by family and for longer arguments: neither is here.
