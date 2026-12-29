import assert from "node:assert/strict";
import { test } from "node:test";

import type { AlertConfig } from "../src/alertConfig.js";
import { getActiveLastPrice, getOfferThreshold } from "../src/alertRules.js";
import type { FlightOffer } from "../src/duffel.js";
import { getTripDates } from "../src/schoolFlightSearch.js";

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

const schoolBreak = (tripWindowStart: string, tripWindowEnd: string) => ({
  name: "Break",
  startDate: tripWindowStart,
  endDate: tripWindowEnd,
  tripWindowStart,
  tripWindowEnd,
});

test("a 9-day break allows every trip of 7 or 8 days", () => {
  assert.deepEqual(
    getTripDates(schoolBreak("2027-02-13", "2027-02-21"), "2026-12-29"),
    {
      departureFrom: "2027-02-13",
      departureTo: "2027-02-14",
      returnFrom: "2027-02-20",
      returnTo: "2027-02-21",
      minTripDays: 7,
      maxTripDays: 8,
    }
  );
});

test("summer break is searched for 20-40 day trips", () => {
  assert.deepEqual(
    getTripDates(schoolBreak("2027-06-28", "2027-09-01"), "2027-07-10"),
    {
      departureFrom: "2027-07-11",
      departureTo: "2027-08-12",
      returnFrom: "2027-07-31",
      returnTo: "2027-09-01",
      minTripDays: 20,
      maxTripDays: 40,
    }
  );
});

test("breaks that are too short or nearly over are skipped", () => {
  assert.equal(getTripDates(schoolBreak("2027-02-13", "2027-02-20"), "2026-12-29"), undefined);
  assert.equal(getTripDates(schoolBreak("2026-12-19", "2027-01-03"), "2026-12-29"), undefined);
});
