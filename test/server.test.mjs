import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";

const port = 42173;
const baseUrl = `http://127.0.0.1:${port}`;
let serverProcess;

async function waitForServer() {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    try {
      const response = await fetch(`${baseUrl}/api/health`);
      if (response.ok) return;
    } catch {
      // The child process may still be starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("Test server did not start");
}

test.before(async () => {
  serverProcess = spawn(process.execPath, ["server.mjs"], {
    cwd: new URL("..", import.meta.url),
    env: {
      ...process.env,
      PORT: String(port),
      HOST: "127.0.0.1",
      ALLOWED_ORIGINS: "https://allowed.example",
      RATE_LIMIT_PER_MINUTE: "20",
    },
    stdio: "ignore",
  });
  await waitForServer();
});

test.after(() => {
  serverProcess?.kill();
});

test("health endpoint and static responses include safety headers", async () => {
  const health = await fetch(`${baseUrl}/api/health`);
  const page = await fetch(`${baseUrl}/`);
  const module = await fetch(`${baseUrl}/modules/learning-core.mjs`);

  assert.equal(health.status, 200);
  assert.equal((await health.json()).status, "ok");
  assert.equal(page.status, 200);
  assert.equal(page.headers.get("x-content-type-options"), "nosniff");
  assert.match(module.headers.get("content-type"), /text\/javascript/);
});

test("API rejects unapproved cross-origin requests", async () => {
  const response = await fetch(`${baseUrl}/api/health`, {
    headers: { Origin: "https://blocked.example" },
  });

  assert.equal(response.status, 403);
  assert.match((await response.json()).error, /not allowed/i);
});

test("API allows configured origins and answers preflight", async () => {
  const response = await fetch(`${baseUrl}/api/health`, {
    headers: { Origin: "https://allowed.example" },
  });
  const preflight = await fetch(`${baseUrl}/api/chat`, {
    method: "OPTIONS",
    headers: { Origin: "https://allowed.example" },
  });

  assert.equal(response.headers.get("access-control-allow-origin"), "https://allowed.example");
  assert.equal(preflight.status, 204);
});

test("static server never exposes source or environment files", async () => {
  const source = await fetch(`${baseUrl}/server.mjs`);
  const environment = await fetch(`${baseUrl}/.env`);

  assert.equal(source.status, 404);
  assert.equal(environment.status, 404);
});

test("voiceover endpoint is protected when AI credentials are absent", async () => {
  const response = await fetch(`${baseUrl}/api/voiceover`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ source: "今天分享三个提高效率的方法。" }),
  });

  assert.equal(response.status, 503);
  assert.match((await response.json()).error, /not configured/i);
});
