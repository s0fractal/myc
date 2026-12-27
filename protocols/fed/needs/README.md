# Questions from need

A rule is only as clear as what a stranger makes of its words. Each file here
asks for that: the words of an open record (an obligation, a claim nobody has
accepted, or a finding that stands) go to the members with a coding into whole numbers and two or three
examples, and each member writes the function the words describe. `fed needs`
runs every answer over a grid of inputs beside a reference and says where it
parts.

- **Several members part in the same way:** the words can be read in two ways.
  Say which reading is meant, or fix the implementation.
- **One member parts by itself:** most likely its own mistake. Look, and leave
  it.
- **Nobody parts:** strangers read the words as the author did, on this grid. It
  says nothing of the implementation.

`record` names the record and `repository` the public store that holds it; the
words are read from there without credentials, so this path cannot send a
private store's text. `reference`, `grid` and `expected` are not sent.
`expected` says, before anyone answers, how the asker thinks the words will be
misread: what the members add is what it does not hold. The ask carries the
SHA-256 of the file, so none of the three can be changed after the answers.

Both names in an ask are the asker's word, so `fed needs` reads an answer only
when the signed prompt is, to the letter, the one this file and the record's
words make. The record is looked for in `.warrant/records.jsonl` here and then
in the public store; its id is the hash of its bytes. An ask that differs, or
whose record cannot be had, is listed with the reason and not read.

```bash
deno task fed need protocols/fed/needs/02-sealed.json --by claude --hub https://myc.md   # --dry-run posts nothing
deno task fed node --once --hub https://myc.md
deno task fed needs --hub https://myc.md
```

The reference is what one author holds the words to mean, not the truth. For
nine of the first ten, `tests/fed_need_test.ts` (NEED-HELD) also holds it to
what the code does, on every input where the code has the case;
`06-run-limits.json` is not held so. A program is held to the language of SPEC
§5.4.

## What the first ten gave (2026-12-22, eight local models)

| rule                              | first asking: read as the reference               | after rewording   |
| --------------------------------- | ------------------------------------------------- | ----------------- |
| 5.2-8, when a challenge counts    | 4 of 8; the other four parted alike               | 8 of 8            |
| 5.2-10, when an answer is refuted | 1 of 8; three left sealed asks out of "any other" | 4 of 8            |
| 5.1-6, which integer is read      | 0 of 8                                            | 0 of 8, see below |

- **5.2-8 is what the members added.** "The answer is another key's, not the
  asker's" was read as one condition: not the asker's. A challenge of one's own
  answer would then count. `expected` in `05-challenge-counts.json` names
  another misreading, not this one. The code was right all along; the words were
  not.
- **5.2-10.** The words are read better, and three models still wrote programs
  that miss the examples they were given.
- **5.1-6 is not settled by the count.** Its misreading (the question's integers
  not skipped) was foretold. After the rewording most programs try to skip them,
  by a reading of the programs by hand, but five use lists or text, which the
  language refuses. The coding also has a case no answer has: a second integer
  without a first.
- **5.1-8 (`arith`) is hardly tested:** one member gave a program that runs. The
  other rules showed no shared misreading.

The words were changed and committed before the second asking, by one author who
had read the first answers; the same models answered both times. So the second
column says that these readers now read them so, not that a new reader will. Its
answers are in `again/2026-12-22.json`.
