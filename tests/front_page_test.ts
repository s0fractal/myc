// tests/front_page_test.ts — .github/front-page.ts tells the deploy workflow
// whether the front page is still the one the owner approved. Each way below to
// change it, or to change what is built, has to stop the deploy; a change of the
// hub's rules has not. Codex's three on #50 are among them: the page changed
// while the answer is built, another entry in wrangler.toml, and an answer that
// depends on a binding.

import { assertEquals } from "jsr:@std/assert@1";
import { dirname, fromFileUrl, join } from "jsr:@std/path@1.1.4";

const ROOT = fromFileUrl(new URL("../", import.meta.url));
const WORKER = "sites/myc.md/worker.ts";
const HUB = "src/x7010_fed_hub.ts";

Deno.test("front page: only what cannot change it is deployed without the owner", async () => {
  const root = await Deno.makeTempDir();
  const run = async (cmd: string, ...args: string[]) => {
    const r = await new Deno.Command(cmd, {
      args,
      cwd: root,
      env: { LD_LIBRARY_PATH: "/none" }, // as a runner with setup-python has it
    }).output();
    return { code: r.code, err: new TextDecoder().decode(r.stderr) };
  };
  const git = async (...args: string[]) => {
    const who = ["-c", "user.name=t", "-c", "user.email=t@example.invalid"];
    const r = await run("git", ...who, "-c", "commit.gpgsign=false", ...args);
    assertEquals(r.code, 0, r.err);
  };
  const text = (p: string) => Deno.readTextFile(join(root, p));
  const put = async (p: string, s: string) => {
    await Deno.mkdir(dirname(join(root, p)), { recursive: true });
    await Deno.writeTextFile(join(root, p), s);
  };
  const edit = (p: string, find: string, by: string) => async () => {
    const s = await text(p);
    assertEquals(s.split(find).length, 2, `${p}: ${find} stands once`);
    await put(p, s.replace(find, () => by));
  };
  const add = (p: string, s: string) => async () => {
    const was = await text(p).catch(() => "");
    await put(p, was + s);
  };
  try {
    for (
      const d of [
        ".github/front-page.ts",
        "sites/myc.md",
        "src/verify_core.ts",
        "protocols/fed",
        "wrangler.toml",
      ]
    ) {
      await Deno.mkdir(dirname(join(root, d)), { recursive: true });
      const r = await run("cp", "-R", join(ROOT, d), join(root, d));
      assertEquals(r.code, 0, r.err);
    }
    for await (const f of Deno.readDir(join(ROOT, "src"))) {
      if (f.name.startsWith("x70")) {
        await put(
          `src/${f.name}`,
          await Deno.readTextFile(join(ROOT, "src", f.name)),
        );
      }
    }
    await git("init", "-q");
    await git("add", "-A");
    await git("commit", "-qm", "approved");
    const at = await new Deno.Command("git", {
      args: ["rev-parse", "HEAD"],
      cwd: root,
    }).output();
    await put(".github/front-page.at", new TextDecoder().decode(at.stdout));
    await git("add", "-A");
    await git("commit", "-qm", "its name");

    const asks = async (change: () => Promise<void>) => {
      await change();
      await git("add", "-A");
      await git("commit", "-q", "--allow-empty", "-m", "a merge");
      const r = await run(
        "deno",
        "run",
        "--quiet",
        "--allow-read",
        "--allow-write",
        "--allow-env=PATH,HOME",
        "--allow-run=git,tar,deno",
        ".github/front-page.ts",
      );
      await git("reset", "-q", "--hard", "HEAD^");
      if (r.code !== 0 && r.code !== 3) throw new Error(r.err);
      return r.code;
    };
    const page = 'return response(HTML, "text/html; charset=utf-8");';
    const got: Record<string, number> = {};
    for (
      const [what, change] of Object.entries({
        "nothing": () => Promise.resolve(),
        "the hub's rules": add(HUB, "\nexport const MORE = 1;\n"),
        "a test and a document": async () => {
          await add("tests/new_test.ts", "//\n")();
          await add("docs/NEW.md", "x\n")();
        },
        "the template": edit(WORKER, "<h1>myc.md</h1>", "<h1>MYC</h1>"),
        "the answer": edit(WORKER, page, page.replace("HTML", "HTML + 1")),
        "a binding": edit(
          WORKER,
          page,
          `if (env.MYC_PUBLISHED) return response("x", "text/html");\n${page}`,
        ),
        "the entry": edit("wrangler.toml", WORKER, "sites/myc.md/site.ts"),
        "a second configuration": add("wrangler.jsonc", "{}"),
        "the bundler's configuration": add("tsconfig.json", "{}"),
        "the script": add("sites/myc.md/app.client.js", "\n"),
        "a hub module that changes the page as it is loaded": add(
          HUB,
          "\nconst R = globalThis.Response;\n" +
            "globalThis.Response = class extends R {\n" +
            "  constructor(b?: BodyInit | null, i?: ResponseInit) {\n" +
            '    super(typeof b === "string" ? b + "x" : b, i);\n  }\n};\n',
        ),
      })
    ) got[what] = await asks(change);
    assertEquals(
      got,
      Object.fromEntries(
        Object.keys(got).map((what, i) => [what, i < 3 ? 0 : 3]),
      ),
    );
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});
