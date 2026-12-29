import assert from "node:assert/strict";
import { test } from "node:test";

import {
  formatDigest,
  pickBestByStops,
  pickCheapestPerBreak,
  shouldSendDigest,
  type Candidate,
  type DigestPolicy,
  type LastSent,
} from "../src/digest.js";
import { candidate } from "./helpers.js";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = 1_800_000_000_000;

const POLICY: DigestPolicy = {
  minDropUsd: 25,
  minDropPct: 0.03,
  cooldownMs: 6 * HOUR,
  refreshAfterMs: 7 * DAY,
};

const decide = (
  found: Candidate[],
  lastSent: Record<string, LastSent>
) => shouldSendDigest(pickCheapestPerBreak(found), lastSent, NOW, POLICY);

const winter = candidate("Winter Recess", 1, 675);
const spring = candidate("Spring Recess", 1, 900);

const sent = (winterPrice: number, springPrice: number, at: number) => ({
  "Winter Recess::1stops": { price: winterPrice, at },
  "Spring Recess::1stops": { price: springPrice, at },
});

test("a drop in a break that isn't the cheapest is sent and shown", () => {
  const found = [winter, spring];
  const decision = decide(found, sent(675, 1500, NOW - DAY));

  assert.equal(decision.send, true);
  assert.equal(decision.reason, "Spring Recess 1 stop down $600");

  const digest = formatDigest(pickBestByStops(found), decision.changes, 1);

  assert.match(digest.message, /1 STOP: \$675/);
  assert.match(digest.message, /Spring Recess · 1 stop: \$900 \(was \$1,500\)/);
  assert.deepEqual(digest.shown, [winter, spring]);
});

test("stays quiet for small changes and during the cooldown", () => {
  assert.equal(decide([winter, spring], sent(690, 910, NOW - DAY)).send, false);
  assert.equal(decide([winter, spring], sent(675, 1500, NOW - HOUR)).send, false);
  assert.equal(decide([], {}).send, false);
});

test("the cooldown applies even if the last digest was about another break", () => {
  const { "Winter Recess::1stops": last } = sent(675, 0, NOW - HOUR);
  assert.equal(decide([spring], { "Winter Recess::1stops": last }).send, false);
});

test("a small unreported change is not recorded as reported", () => {
  const cheaperWinter = candidate("Winter Recess", 1, 600);
  const found = [cheaperWinter, candidate("Spring Recess", 1, 890)];
  const decision = decide(found, sent(675, 900, NOW - DAY));
  const digest = formatDigest(pickBestByStops(found), decision.changes, 1);

  assert.deepEqual(digest.shown, [cheaperWinter]);
});

test("refreshes weekly, showing every break", () => {
  const decision = decide([winter, spring], sent(675, 900, NOW - 7 * DAY));
  assert.equal(decision.reason, "periodic status refresh");
  assert.equal(decision.changes.length, 2);
});

test("picks the cheapest origin per break and ignores 3+ stops", () => {
  const jfk = candidate("Winter Recess", 1, 650, "JFK");
  assert.deepEqual(
    pickCheapestPerBreak([winter, jfk, candidate("Winter Recess", 3, 100)]),
    [jfk]
  );
});

test("shows the route, bags and link, and flags mixed airlines", () => {
  const mixed = {
    ...winter,
    outbound: {
      ...winter.outbound,
      airlines: ["TAP Portugal", "Wizz Air"],
    },
    mixedAirlines: true,
  };
  const digest = formatDigest(pickBestByStops([mixed]), [], 1);

  assert.match(digest.message, /Out: TAP Portugal \+ Wizz Air via WAW, 22h/);
  assert.match(digest.message, /Back: LOT Polish Airlines via WAW, 17h/);
  assert.match(digest.message, /Includes cabin bag/);
  assert.match(digest.message, /may be separate tickets/);
  assert.equal(digest.click, "https://kiwi.com/u/675");

  const plain = formatDigest(pickBestByStops([winter]), [], 1);
  assert.doesNotMatch(plain.message, /separate tickets/);
});

test("the largest possible digest fits in one ntfy message", () => {
  const long = ["TAP Portugal", "Wizz Air Malta", "Iberia Airlines"];
  const found = ["December Recess", "Winter Recess", "Spring Recess", "Summer Break"]
    .flatMap((name, i) =>
      [0, 1, 2].map((stops) => {
        const offer = candidate(name, stops, 1000 + i);
        return {
          ...offer,
          outbound: { ...offer.outbound, airlines: long },
          inbound: { ...offer.inbound, airlines: long },
          mixedAirlines: true,
        };
      })
    );
  const digest = formatDigest(
    pickBestByStops(found), decide(found, {}).changes, 1
  );

  assert.ok(Buffer.byteLength(digest.message) <= 4096);
  assert.equal(digest.actions.length, 3);
  assert.equal(digest.shown.length, 12);
});
