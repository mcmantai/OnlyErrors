// Writes latest.json, which tells installed copies where the update is.
// Usage: node .github/latest.mjs FOLDER [DOWNLOAD_URL]
import { readFileSync, writeFileSync } from "node:fs";

const { version } = JSON.parse(readFileSync("package.json", "utf8"));
const folder = process.argv[2];
const file = "OnlyErrors.app.tar.gz";
const url = process.argv[3] ?? `https://github.com/mcmantai/OnlyErrors/releases/download/v${version}/${file}`;
const build = { url, signature: readFileSync(`${folder}/${file}.sig`, "utf8") };

writeFileSync(`${folder}/latest.json`, JSON.stringify({
  version,
  pub_date: new Date().toISOString(),
  // One build runs on both kinds of Mac.
  platforms: { "darwin-aarch64": build, "darwin-x86_64": build },
}, null, 2));
