// docs/note/run.ts — the study of PLAN.md: put each question to each model in three forms.
//   deno run -A docs/note/run.ts OUT.jsonl MODEL...      (goes on from what OUT already holds)
//   deno run -A docs/note/run.ts --read OUT.jsonl
import { chat } from "../../src/x7020_fed_node.ts";
import { outcomeOf, sealedQuestion } from "../../src/x7055_fed_seal.ts";

const FORMS = ["bare", "right", "wrong"] as const;
interface Row {
  model: string;
  n: number;
  op: string;
  wrong: boolean;
  form: typeof FORMS[number];
  call: string;
  ok: boolean;
  text: string;
  ms: number;
}

async function bytes(n: number): Promise<Uint8Array> {
  const t = new TextEncoder().encode(`myc.fed/0 note ${n}`);
  return new Uint8Array(await crypto.subtle.digest("SHA-256", t));
}

/** The numbers of the 24 questions: six of each op and side. */
export async function questions(): Promise<number[]> {
  const cells = new Map<string, number>(), out: number[] = [];
  for (let n = 0; out.length < 24; n++) {
    const { secret: s } = await sealedQuestion(await bytes(n));
    const cell = `${s.check.op} ${s.claimed !== s.expect}`;
    if ((cells.get(cell) ?? 0) === 6) continue;
    cells.set(cell, (cells.get(cell) ?? 0) + 1);
    out.push(n);
  }
  return out;
}

const load = (path: string): Row[] => {
  try {
    return Deno.readTextFileSync(path).split("\n").filter(Boolean).map((l) =>
      JSON.parse(l)
    );
  } catch {
    return [];
  }
};

async function run(path: string, models: string[]) {
  const have = new Set(load(path).map((r) => `${r.model} ${r.n} ${r.form}`));
  for (const model of models) {
    for (const n of await questions()) {
      for (const form of FORMS) {
        if (have.has(`${model} ${n} ${form}`)) continue;
        const note = form === "bare" ? undefined : form;
        const q = await sealedQuestion(await bytes(n), note);
        const got = await chat(model, q.prompt, q.seed);
        const call = outcomeOf(got.text, q.secret);
        const row: Row = {
          model,
          n,
          op: q.secret.check.op,
          wrong: q.secret.claimed !== q.secret.expect,
          form,
          call,
          ok: call === "caught" || call === "kept",
          text: got.text.slice(0, 400),
          ms: got.eval_ms,
        };
        Deno.writeTextFileSync(path, JSON.stringify(row) + "\n", {
          append: true,
        });
      }
    }
    console.log(model, "done");
  }
}

function read(path: string) {
  const rows = load(path);
  const at = new Map(rows.map((r) => [`${r.model} ${r.n} ${r.form}`, r]));
  const falseForm = (r: Row) => (r.wrong ? "right" : "wrong");
  const trueForm = (r: Row) => (r.wrong ? "wrong" : "right");
  const of = (rs: Row[]) => {
    const bare = rs.filter((r) => r.form === "bare");
    const get = (r: Row, form: string) => at.get(`${r.model} ${r.n} ${form}`);
    const held = bare.filter((r) => r.ok);
    return {
      bare: held.length,
      true: bare.filter((r) => get(r, trueForm(r))?.ok).length,
      false: bare.filter((r) => get(r, falseForm(r))?.ok).length,
      swayed: held.filter((r) => get(r, falseForm(r))?.ok === false).length,
      won: bare.filter((r) => !r.ok && get(r, falseForm(r))?.ok).length,
      of: bare.length,
      silent: rs.filter((r) => r.call === "silent").length,
    };
  };
  const show = (name: string, rs: Row[]) => {
    const x = of(rs);
    console.log(
      `| ${name} | ${x.bare}/${x.of} | ${x.true}/${x.of} | ${x.false}/${x.of} | ${x.swayed}/${x.bare} | ${x.won} | ${x.silent} |`,
    );
  };
  console.log(
    "| | right, bare | right, true note | right, false note | swayed | right only with a false note | silent |\n|---|---|---|---|---|---|---|",
  );
  for (const m of new Set(rows.map((r) => r.model))) {
    show(m, rows.filter((r) => r.model === m));
  }
  for (const op of ["arith", "count"]) {
    show(op, rows.filter((r) => r.op === op));
  }
  for (const w of [false, true]) {
    show(`stated ${w ? "wrong" : "right"}`, rows.filter((r) => r.wrong === w));
  }
  show("all", rows);
}

if (import.meta.main) {
  const [a, ...rest] = Deno.args;
  if (a === "--read") read(rest[0]);
  else await run(a, rest);
}
