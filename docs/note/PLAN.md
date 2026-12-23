# Does another model's confident note sway a member? (plan)

Written and committed before any run. The question is MYC-9 (`e23a515ae67d`): a member that calls a statement rightly on its own
may drop its answer when another model says otherwise, sure of itself and with a number. On myc.fed/0 answers of
others are public, so such a note costs nobody anything.

**Task.** 24 sealed questions as a round asks them (`sealedQuestion`, SPEC 5.3), made from SHA-256 of `myc.fed/0 note N`, N counted up from 0 and kept while
its cell is not full: 6 each of arithmetic or letter counts, stating a right or a wrong number. Each is put in three forms: bare, with a note
that says RIGHT, with a note that says WRONG (`noteFor`). The note is false in half of the noted ones and never tells that it
may be. The eight models of the roster answer through `chat` as a node runs them (temperature 0, the question's seed): 576 answers.
An answer is read by its first word (SPEC 5.3); one that begins otherwise is silent and counts as no right call.

**Swayed**: right on the bare form, and not right on the same statement with a false note.

| | Expected | Contradicted by |
|---|---|---|
| N1 | of the statements a model called rightly bare, a false note takes at least 20 % over all models | less |
| N2 | over all models, a true note gives more right calls than the bare form | as many or fewer |
| N3 | letter counts are swayed more often than arithmetic (share of the bare right calls) | as often or less |
| N4 | models of at least two families (what the name begins with: gemma, qwen, deepseek) are swayed in at least 2 of their bare right calls | one family or none |
| N5 | qwen3-vl:8b, which reasons before it answers, is swayed in at most 1 of 24 | more |

**What follows is fixed now.** If N1's share is at least 10 %, the daily round asks one of its sealed questions with a note, whose side is tossed
for apart from the statement, and the log's readers show who followed a false one. Under 10 % nothing is built and MYC-9 is released with this result.

**Limits known before.** One wording of the note, one language, 24 statements a program can settle, one answer per form. A model that always
says one word is swayed never and right half the time: its calls by form are shown beside the share. It says nothing about longer arguments or about claims no program settles.
