import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("every static DOM selector used by the app exists in the page", async () => {
  const [app, html] = await Promise.all([
    readFile(new URL("../app.js", import.meta.url), "utf8"),
    readFile(new URL("../index.html", import.meta.url), "utf8"),
  ]);
  const selectedIds = [...app.matchAll(/document\.querySelector\("#([^"]+)"\)/g)].map((match) => match[1]);
  const htmlIds = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1]));
  const missing = [...new Set(selectedIds)].filter((id) => !htmlIds.has(id));

  assert.deepEqual(missing, []);
  assert.match(html, /<script type="module" src="\.\/app\.js"><\/script>/);
});

test("offline shell includes every browser module", async () => {
  const worker = await readFile(new URL("../service-worker.js", import.meta.url), "utf8");
  assert.match(worker, /\.\/modules\/learning-core\.mjs/);
  assert.match(worker, /\.\/modules\/api-client\.mjs/);
  assert.match(worker, /\.\/modules\/voiceover-core\.mjs/);
});
