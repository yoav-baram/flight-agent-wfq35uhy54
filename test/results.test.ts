import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { networkInterfaces } from "node:os";
import { createInterface } from "node:readline";
import { test } from "node:test";

test("the results page opens on this computer only", { timeout: 30_000 }, async (t) => {
  const server = spawn(
    process.execPath,
    ["--import", "tsx", "src/results.ts"],
    { env: { ...process.env, PORT: "0" }, stdio: ["ignore", "ignore", "pipe"] }
  );

  try {
    let port: string | undefined;

    for await (const line of createInterface({ input: server.stderr })) {
      port = /localhost:(\d+)/.exec(line)?.[1];
      if (port) break;
    }

    assert.ok(port);
    assert.equal((await fetch(`http://127.0.0.1:${port}/`)).status, 200);

    const network = Object.values(networkInterfaces())
      .flat()
      .find((address) => address?.family === "IPv4" && !address.internal);

    if (!network) {
      t.diagnostic("no network address to try from");
      return;
    }

    await assert.rejects(fetch(`http://${network.address}:${port}/`));
  } finally {
    server.kill();
  }
});
