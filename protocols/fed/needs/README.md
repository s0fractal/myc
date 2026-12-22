# Questions from need

A rule is only as clear as what a stranger makes of its words. Each file here asks for that: the words of an open record (an
obligation, or a claim nobody has accepted) go to the members with a coding into whole numbers and two or three examples, and each
member writes the function the words describe. `fed needs` runs every answer over a grid of inputs beside a reference and says where it parts.

- **Several members part in the same way:** the words can be read in two ways. Say which reading is meant, or fix the implementation.
- **One member parts by itself:** most likely its own mistake. Look, and leave it.
- **Nobody parts:** strangers read the words as the author did, on this grid. It says nothing of the implementation.

`record` names the record and `repository` the public store that holds it; the words are read from there without credentials, so this
path cannot send a private store's text. `reference`, `grid` and `expected` are not sent. `expected` says, before anyone answers, how the asker
thinks the words will be misread: what the members add is what it does not hold. The ask carries the SHA-256 of the file, so none of
the three can be changed after the answers.

```bash
deno task fed need protocols/fed/needs/02-sealed.json --by claude --hub https://myc.md   # --dry-run posts nothing
deno task fed node --once --hub https://myc.md
deno task fed needs --hub https://myc.md
```

The reference is what one author holds the words to mean, not the truth. For nine of the first ten, `tests/fed_need_test.ts` (NEED-HELD)
also holds it to what the code does, on every input where the code has the case; `06-run-limits.json` is not held so. A program is held to the language of SPEC §5.4.
