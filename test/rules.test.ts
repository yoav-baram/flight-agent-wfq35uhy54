import assert from "node:assert/strict";
import { test } from "node:test";

import type { AlertConfig } from "../src/alertConfig.js";
import { getActiveLastPrice, getOfferThreshold } from "../src/alertRules.js";
import type { FlightOffer } from "../src/duffel.js";
import { getDateCombinations } from "../src/schoolFlightSearch.js";

const DAY = 24 * 3_600_000;
const alert = {} as AlertConfig;

const roundTrip = (stops: number) =>
  ({ returnLegUnknown: true, slices: [{ stops }] }) as FlightOffer;

test("a nonstop round trip gets the nonstop limit despite an unknown return", () => {
  assert.equal(getOfferThreshold(roundTrip(0), alert), 1300);
  assert.equal(getOfferThreshold(roundTrip(1), alert), 1000);
  assert.equal(getOfferThreshold(roundTrip(0), { ...alert, thresholdUsd: 600 }), 600);
});

test("a past alert stops blocking new ones after a week", () => {
  assert.equal(getActiveLastPrice(500, 0, 6 * DAY), 500);
  assert.equal(getActiveLastPrice(500, 0, 7 * DAY), undefined);
  assert.equal(getActiveLastPrice(undefined, undefined, 0), undefined);
});

test("a 9-day break is searched on every date that fits", () => {
  assert.deepEqual(getDateCombinations("2027-02-13", "2027-02-21"), [
    { departureDate: "2027-02-13", returnDate: "2027-02-20" },
    { departureDate: "2027-02-14", returnDate: "2027-02-21" },
    { departureDate: "2027-02-13", returnDate: "2027-02-21" },
  ]);
});

test("longer breaks are still sampled, without duplicates", () => {
  assert.equal(getDateCombinations("2026-12-19", "2027-01-03").length, 10);
  assert.equal(getDateCombinations("2027-06-28", "2027-09-01").length, 19);
  assert.equal(getDateCombinations("2027-02-13", "2027-02-22").length, 4);
});
