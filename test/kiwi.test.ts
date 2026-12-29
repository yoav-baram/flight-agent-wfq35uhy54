import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";

import {
  KiwiBlockedError,
  kiwiBreaker,
  KiwiError,
  searchKiwi,
  type KiwiSearch,
} from "../src/kiwi.js";
import { kiwiItinerary, kiwiReply } from "./helpers.js";

const SEARCH: KiwiSearch = {
  origin: "JFK",
  destination: "TLV",
  departureFrom: "2027-02-13",
  departureTo: "2027-02-14",
  returnFrom: "2027-02-20",
  returnTo: "2027-02-21",
  minTripDays: 7,
  maxTripDays: 8,
  maxStops: 1,
  adults: 1,
  cabinClass: "economy",
};

const realFetch = globalThis.fetch;
let requests: any[] = [];

function kiwiAnswers(body: string, status = 200): void {
  globalThis.fetch = async (_url, init) => {
    requests.push(JSON.parse(String(init?.body)));
    return new Response(body, { status });
  };
}

beforeEach(() => {
  requests = [];
  kiwiBreaker.reset();
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

test("asks for the whole date range at once, in Kiwi's date format", async () => {
  kiwiAnswers(kiwiReply([]));
  assert.deepEqual(await searchKiwi(SEARCH), []);
  assert.deepEqual(requests[0].params.arguments, {
    flyFrom: "JFK",
    flyTo: "TLV",
    departureDate: "13/02/2027",
    departureDateTo: "14/02/2027",
    returnDate: "20/02/2027",
    returnDateTo: "21/02/2027",
    nights_in_dst_from: 5,
    nights_in_dst_to: 8,
    max_sector_stopovers: 1,
    adults: 1,
    cabinClass: "M",
    currency: "USD",
  });
});

test("reads a trip, counting the worse direction's stops", async () => {
  kiwiAnswers(
    kiwiReply([kiwiItinerary(913.4, ["JFK-TLV 6H"], ["TLV-FCO W4", "FCO-JFK FI"])])
  );
  const [offer] = await searchKiwi(SEARCH);

  assert.deepEqual(offer, {
    origin: "JFK",
    destination: "TLV",
    departureDate: "2027-02-13",
    returnDate: "2027-02-20",
    priceAmount: 913.4,
    currency: "USD",
    price: "USD 913.40",
    stops: 1,
    outbound: { route: ["JFK", "TLV"], airlines: ["Airline 6H"], durationHours: 22 },
    inbound: {
      route: ["TLV", "FCO", "JFK"],
      airlines: ["Airline W4", "Airline FI"],
      durationHours: 22,
    },
    mixedAirlines: true,
    bags: { cabinBag: 1, checkedBag: 0 },
    bookingLink: "https://kiwi.com/u/913.4",
  });
});

test("different airlines out and back is not 'mixed airlines'", async () => {
  kiwiAnswers(kiwiReply([kiwiItinerary(1175, ["JFK-TLV 6H"], ["TLV-JFK IZ"])]));
  const [offer] = await searchKiwi(SEARCH);
  assert.equal(offer.stops, 0);
  assert.equal(offer.mixedAirlines, false);
});

test("leaves out airport changes and wrong trip lengths", async () => {
  const back = ["TLV-JFK LY"];
  kiwiAnswers(
    kiwiReply([
      kiwiItinerary(1, ["JFK-ORY BF", "BVA-TLV W4"], back),
      kiwiItinerary(2, ["JFK-TLV LY"], ["TLV-EWR LY"]),
      kiwiItinerary(3, ["JFK-TLV LY"], back, { back: "2027-02-19" }),
      kiwiItinerary(4, ["JFK-TLV LY"], back, { back: "2027-02-22" }),
      kiwiItinerary(5, ["JFK-TLV LY"], back),
    ])
  );
  assert.deepEqual((await searchKiwi(SEARCH)).map((o) => o.priceAmount), [5]);
});

test("being refused stops further requests", async () => {
  for (const status of [403, 429, 503]) {
    kiwiBreaker.reset();
    requests = [];
    kiwiAnswers("no", status);
    await assert.rejects(searchKiwi(SEARCH), KiwiBlockedError);
    await assert.rejects(searchKiwi(SEARCH), KiwiBlockedError);
    assert.equal(requests.length, 1);
  }
});

test("anything unreadable is an error, never 'no flights'", async () => {
  const rpc = (reply: object) => JSON.stringify({ jsonrpc: "2.0", id: 1, ...reply });

  for (const [body, status] of [
    ["oops", 500],
    ["<html>", 200],
    [rpc({ error: { code: -32000, message: "bad" } }), 200],
    [rpc({ result: { isError: true, content: [{ text: "bad" }] } }), 200],
    [rpc({ result: { content: [{ text: "no data" }] } }), 200],
    [kiwiReply([], { error: "search failed" }), 200],
    [kiwiReply([], { currency: "EUR" }), 200],
    [kiwiReply([{ price: 5 }]), 200],
  ] as const) {
    kiwiAnswers(body, status);
    await assert.rejects(searchKiwi(SEARCH), KiwiError, body);
  }
  assert.equal(kiwiBreaker.openUntil(), undefined);
});
