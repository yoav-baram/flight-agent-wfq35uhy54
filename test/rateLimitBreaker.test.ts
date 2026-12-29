import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { RateLimitBreaker } from "../src/rateLimitBreaker.js";

const MINUTE = 60_000;

function newProcess(file: string): RateLimitBreaker {
  const breaker = new RateLimitBreaker();
  breaker.persistTo(file);
  return breaker;
}

test("a block is remembered, and doubled, across processes", () => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), "breaker-")), "s", "b.json");

  assert.equal(newProcess(file).trip(0), 30 * MINUTE);
  assert.equal(newProcess(file).openUntil(29 * MINUTE), 30 * MINUTE);
  assert.equal(newProcess(file).openUntil(30 * MINUTE), undefined);
  assert.equal(newProcess(file).trip(0), 60 * MINUTE);

  for (let i = 0; i < 6; i++) newProcess(file).trip(0);
  assert.equal(newProcess(file).trip(0), 360 * MINUTE);

  newProcess(file).reset();
  assert.equal(newProcess(file).trip(0), 30 * MINUTE);
});

test("a corrupt file is ignored", () => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), "breaker-")), "b.json");
  writeFileSync(file, "{oops");
  assert.equal(newProcess(file).openUntil(), undefined);
});
