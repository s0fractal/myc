// tests/front_page_test.ts — .github/front-page.ts tells the deploy workflow
// when what myc.md answers at "/" changed. Two ways to change the heading, in the
// template and while the answer is built, both have to show (Codex f981b1c5 on
// #50: the second did not).

import { assert, assertEquals, assertNotEquals } from "jsr:@std/assert@1";
import { copy } from "jsr:@std/fs@1/copy";
import { fromFileUrl, join } from "jsr:@std/path@1.1.4";

const ROOT = fromFileUrl(new URL("../", import.meta.url));

async function lines(root: string): Promise<string[]> {
  const r = await new Deno.Command(Deno.execPath(), {
    args: ["run", "--quiet", "--allow-read", ".github/front-page.ts"],
    cwd: root,
  }).output();
  assert(r.success, new TextDecoder().decode(r.stderr));
  return new TextDecoder().decode(r.stdout).trim().split("\n");
}

Deno.test("front page: a change in the template or in the answer shows", async () => {
  const root = await Deno.makeTempDir();
  try {
    for (const d of [".github", "sites/myc.md", "src", "protocols"]) {
      await copy(join(ROOT, d), join(root, d));
    }
    const worker = join(root, "sites", "myc.md", "worker.ts");
    const source = await Deno.readTextFile(worker);
    const before = await lines(root);
    assertEquals(before.length, 3);
    const changes = {
      template: ["<h1>myc.md</h1>", "<h1>MYC</h1>"],
      answer: [
        "return response(HTML,",
        'return response(HTML.replace("<h1>myc.md</h1>", "<h1>MYC</h1>"),',
      ],
      header: [
        '"content-type": contentType,',
        '"content-type": contentType, refresh: "0;url=/x",',
      ],
      status: [
        'return response(HTML, "text/html; charset=utf-8");',
        "return new Response(HTML, { status: 404 });",
      ],
    };
    for (const [what, [find, put]] of Object.entries(changes)) {
      assertEquals(source.split(find).length, 2, `${what}: found once`);
      await Deno.writeTextFile(worker, source.replace(find, () => put));
      assertNotEquals((await lines(root))[0], before[0], what);
    }
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});
