// What myc.md answers at "/": the page, its styles and its script, one line each:
// status, headers, sha256 of the body, path. The deploy workflow compares them
// with .github/front-page.sha256 (an owner path): a merge that changes them is
// not deployed by the bot, so the front page stays the owner's.
//
// The lines are of the worker's own answers to a GET, not of its table of assets
// (/attestation): the handler builds the answer apart from the table and may
// change it on the way (Codex f981b1c5 on #50). The body's digest can be compared
// with the live site: curl -s https://myc.md/ | shasum -a 256.
//
// Not covered: an answer that differs by the asker (its headers, its host, the
// time), and the data the page's script asks for once it is open.
import worker from "../sites/myc.md/worker.ts";

for (const path of ["/", "/styles.css", "/app.js"]) {
  const r = await worker.fetch(new Request(`https://myc.md${path}`));
  const body = new Uint8Array(await r.arrayBuffer());
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", body));
  const hex = [...digest].map((b) => b.toString(16).padStart(2, "0")).join("");
  const headers = JSON.stringify(Object.fromEntries([...r.headers].sort()));
  console.log(`${r.status} ${headers} sha256:${hex}  ${path}`);
}
