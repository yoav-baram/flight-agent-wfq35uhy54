import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";

import {
  breaker,
  NoFlightDataError,
  RateLimitedError,
  searchFlights,
} from "../src/duffel.js";
import { buildTfs } from "../src/tfs.js";
import {
  BOT_CHECK_PAGE,
  itinerary,
  resultsPage,
  SEARCH,
  WITHHELD_PAGE,
} from "./helpers.js";

const realFetch = globalThis.fetch;
let requests = 0;

function googleAnswers(html: string, status = 200): void {
  globalThis.fetch = async () => {
    requests++;
    return new Response(html, { status });
  };
}

beforeEach(() => {
  requests = 0;
  breaker.reset();
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

const nonstop = itinerary(["BOS", "TLV"], 1088);
const oneStop = itinerary(["BOS", "LHR", "TLV"], 676);

test("reads both flight lists, cheapest first", async () => {
  googleAnswers(resultsPage([0, 0, [[nonstop]], [[oneStop]]]));
  const offers = await searchFlights(SEARCH);

  assert.deepEqual(
    offers.map((o) => [o.totalAmount, o.totalCurrency, o.slices[0].stops]),
    [["676.00", "USD", 1], ["1088.00", "USD", 0]]
  );
});

for (const [name, data] of [
  ["best is null", [0, 0, null, [[oneStop]]]],
  ["other is null", [0, 0, [[oneStop]], null]],
  ["other is absent", [0, 0, [[oneStop]]]],
] as const) {
  test(`keeps the flights when ${name}`, async () => {
    googleAnswers(resultsPage(data));
    const offers = await searchFlights(SEARCH);

    assert.equal(offers.length, 1);
    assert.equal(offers[0].totalAmount, "676.00");
    assert.equal(offers[0].slices[0].segments[0].airline, "El <Al>");
  });
}

test("a page without flight data is an error, not 'no flights'", async () => {
  for (const page of [WITHHELD_PAGE, resultsPage([0, 0, null, null])]) {
    googleAnswers(page);
    await assert.rejects(searchFlights(SEARCH), NoFlightDataError);
  }
  assert.equal(breaker.openUntil(), undefined);
});

test("a layout we can't read is an error, not 'no flights'", async () => {
  googleAnswers(resultsPage([0, 0, [[["changed"], ["changed"]]]]));
  await assert.rejects(searchFlights(SEARCH), NoFlightDataError);
});

test("the search filter matches what google-flights-ts 1.0.0 produced", () => {
  const { returnDate, ...oneWay } = SEARCH;

  assert.equal(buildTfs(SEARCH), "GhoSCjIwMjctMDItMTNqBRIDQk9TcgUSA1RMVhoaEgoyMDI3LTAyLTIxagUSA1RMVnIFEgNCT1NAAUgBmAEB");
  assert.equal(
    buildTfs({ ...oneWay, adults: 2, cabinClass: "business" }),
    "GhoSCjIwMjctMDItMTNqBRIDQk9TcgUSA1RMVkABQAFIA5gBAg=="
  );
});

test("a bot check served as HTTP 200 stops further requests", async () => {
  googleAnswers(BOT_CHECK_PAGE);
  await assert.rejects(searchFlights(SEARCH), RateLimitedError);
  await assert.rejects(searchFlights(SEARCH), RateLimitedError);
  assert.equal(requests, 1);
});

test("HTTP 429 still counts as a block", async () => {
  googleAnswers("slow down", 429);
  await assert.rejects(searchFlights(SEARCH), RateLimitedError);
});
