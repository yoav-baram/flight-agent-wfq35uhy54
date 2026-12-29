import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { test } from "node:test";

test("the MCP server starts and keeps stdout to protocol messages", { timeout: 30_000 }, async () => {
  /* Preloaded into the server so its searches never reach Kiwi.com. */
  const offline =
    `data:text/javascript,globalThis.fetch=async()=>new Response("offline",{status:429})`;

  const server = spawn(
    process.execPath,
    ["--import", "tsx", "--import", offline, "src/index.ts"],
    { stdio: ["pipe", "pipe", "ignore"] }
  );

  try {
    const send = (message: object) =>
      server.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");

    send({
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "test", version: "1" },
      },
    });
    send({ method: "notifications/initialized" });
    send({
      id: 2,
      method: "tools/call",
      params: {
        name: "search_school_vacations",
        arguments: { origin: "BOS", destination: "TLV" },
      },
    });

    const replies: any[] = [];

    for await (const line of createInterface({ input: server.stdout })) {
      replies.push(JSON.parse(line)); // throws on anything but JSON
      if (replies.length === 2) break;
    }

    assert.equal(replies[0].result.serverInfo.name, "flight-price-tracker");
    assert.equal(replies[1].result.isError, true);
    assert.match(replies[1].result.content[0].text, /refusing requests/);
  } finally {
    server.kill();
  }
});
