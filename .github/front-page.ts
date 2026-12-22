// What myc.md shows at "/": the page, its styles and its script, as sha256 lines.
// The deploy workflow compares them with .github/front-page.sha256 (an owner path):
// a merge that changes them is not deployed by the bot, so the front page stays
// the owner's. The digests are the worker's own /attestation, so a reader can
// compare them with the live site.
import { attestation } from "../sites/myc.md/worker.ts";

const { assets } = await attestation();
for (const path of ["/", "/styles.css", "/app.js"]) {
  console.log(`${assets[path]}  ${path}`);
}
