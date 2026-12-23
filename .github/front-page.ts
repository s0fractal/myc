// Is what myc.md shows at "/" still what the owner approved? The deploy workflow
// asks before it deploys (MYC-15): exit 0, it is; exit 3, the owner deploys this
// one by hand, and the lines printed say why; anything else is a failure.
//
//   deno run --allow-read --allow-write --allow-env=PATH,HOME --allow-run=git,tar,deno .github/front-page.ts
//
// .github/front-page.at (an owner path) names the commit whose front page the
// owner approved. Two questions, both against that commit:
//
// 1. Did only files change that have no part in the front page? MAY names them,
//    and every other path is the owner's, one nobody thought of included. What
//    wrangler builds follows from its configuration, the entry it names, what
//    that imports and the bindings; reading the page from one guessed entry
//    without its bindings missed three such ways in turn (Codex on #50).
// 2. MAY has the hub's modules, which the page's own worker imports. A module can
//    change the page only while it is loaded: the handler reaches them, and hands
//    them the bindings, under /fed/v0 alone. So the worker of both commits is
//    loaded, and its answers at "/", "/styles.css" and "/app.js" have to be the
//    same.
//
// Not covered: a module that waits for something other than being loaded (the
// time, the platform), and the data the page's script asks for once it is open.

/** Paths a merge may change without the owner deploying by hand. */
const MAY = [
  /^src\/x70\d\d_fed_\w+\.ts$/, // the hub's rules and the command line
  /^protocols\/fed\/[\w-]+\.md$/,
  /^protocols\/fed\/needs\//, // the questions' files, read by the command line alone
  /^sites\/myc\.md\/snapshot\.gen\.json$/, // the deploy writes it anew
  /^sites\/myc\.md\/skill\.md$/, // served at its own path
  /^(tests|docs|\.warrant|\.github)\//,
  /^[A-Z][A-Z-]*\.md$/,
  /^(deno\.lock|llms\.txt)$/,
];

const PAGE = `
const { default: worker } = await import("file://" + Deno.args[0]);
for (const path of ["/", "/styles.css", "/app.js"]) {
  const r = await worker.fetch(new Request("https://myc.md" + path));
  const sum = await crypto.subtle.digest("SHA-256", await r.arrayBuffer());
  const hex = [...new Uint8Array(sum)].map((b) => b.toString(16).padStart(2, "0"));
  console.log(path, r.status, JSON.stringify([...r.headers].sort()), hex.join(""));
}`;

async function run(cmd: string, args: string[]): Promise<string> {
  // Nothing of the caller's environment but these: Deno starts no process under
  // a loader variable such as LD_LIBRARY_PATH, which a runner's Python sets.
  const env = { PATH: Deno.env.get("PATH")!, HOME: Deno.env.get("HOME")! };
  const r = await new Deno.Command(cmd, { args, env, clearEnv: true }).output();
  if (!r.success) {
    throw new Error(`${cmd} ${args[0]}: ${new TextDecoder().decode(r.stderr)}`);
  }
  return new TextDecoder().decode(r.stdout);
}

/** What the worker of `commit` answers, from a copy of that commit alone. */
async function page(commit: string): Promise<string> {
  const dir = await Deno.realPath(await Deno.makeTempDir());
  try {
    await run("git", ["archive", "-o", `${dir}/tree.tar`, commit]);
    await run("tar", ["-xf", `${dir}/tree.tar`, "-C", dir]);
    await Deno.writeTextFile(`${dir}/page.ts`, PAGE);
    return await run("deno", [
      "run",
      "--quiet",
      "--no-config",
      "--unstable-raw-imports",
      `--allow-read=${dir}`,
      `${dir}/page.ts`,
      `${dir}/sites/myc.md/worker.ts`,
    ]);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
}

const at = (await Deno.readTextFile(".github/front-page.at")).trim();
if (!/^[0-9a-f]{40}$/.test(at)) {
  throw new Error("front-page.at names no commit");
}
const changed = (await run("git", [
  "diff",
  "--no-renames",
  "--name-only",
  "-z",
  at,
  "HEAD",
])).split("\0").filter(Boolean);
const owners = changed.filter((p) => !MAY.some((m) => m.test(p)));
if (owners.length) {
  console.log(`Changed since ${at}, and may be part of the front page:`);
  for (const p of owners) console.log(`- ${JSON.stringify(p)}`);
  Deno.exit(3);
}
const [was, is] = [await page(at), await page("HEAD")];
if (was !== is) {
  console.log(`The worker answers otherwise than at ${at}:\n${was}now:\n${is}`);
  Deno.exit(3);
}
