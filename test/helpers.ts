import type { Candidate } from "../src/digest.js";
import type { SearchFlightsInput } from "../src/duffel.js";

export const SEARCH: SearchFlightsInput = {
  origin: "BOS",
  destination: "TLV",
  departureDate: "2027-02-13",
  returnDate: "2027-02-21",
  adults: 1,
  cabinClass: "economy",
};

export function resultsPage(data: unknown): string {
  return (
    `<html><head><title>Google Flights</title></head><body>` +
    `<script class="ds:1" nonce="x">AF_initDataCallback({key: 'ds:1', hash: '4', ` +
    `data:${JSON.stringify(data)}, sideChannel: {}});</script></body></html>`
  );
}

/* What Google really sent on 2026-12-29 while withholding results. */
export const WITHHELD_PAGE = resultsPage([
  [null, null, 0, "id"],
  [[8, null, null, null, null, null, null, null, [null, [8, 9, 10]]]],
]);

export const BOT_CHECK_PAGE =
  `<html><head><title>Verifying...</title></head><body>` +
  `<p>Please wait while we verify your session.</p></body></html>`;

function varint(value: number): number[] {
  const bytes: number[] = [];
  while (value > 127) {
    bytes.push((value & 127) | 128);
    value = Math.floor(value / 128);
  }
  return [...bytes, value];
}

/* One itinerary in the positions google-flights-ts reads (decoder.js). */
export function itinerary(airports: string[], priceUsd: number): unknown[] {
  const flights = airports.slice(1).map((to, i) => {
    const flight: unknown[] = new Array(23).fill(null);
    flight[3] = airports[i];
    flight[5] = to;
    flight[8] = [10, 0];
    flight[10] = [20, 0];
    flight[11] = 600;
    flight[20] = [2027, 2, 13];
    flight[21] = [2027, 2, 13];
    flight[22] = ["LY", "1", null, "El <Al>"];
    return flight;
  });

  const info: unknown[] = new Array(14).fill(null);
  info[0] = "LY";
  info[1] = ["El Al"];
  info[2] = flights;
  info[13] = airports.slice(1, -1).map(() => new Array(8).fill(90));

  /* Price protobuf: field 3 { 1: cents, 3: currency }. */
  const price = [
    8, ...varint(priceUsd * 100), 26, 3, ...Buffer.from("USD"),
  ];
  const summary = Buffer.from([26, price.length, ...price]);

  return [info, [null, summary.toString("base64")]];
}

/* Shaped like a real mcp.kiwi.com reply (2026-12-29), unused fields left out. */
export function kiwiItinerary(
  price: number,
  outbound: string[],
  inbound: string[],
  { depart = "2027-02-13", back = "2027-02-20" } = {}
) {
  /* Segments are written "JFK-FRA DE": from, to, airline code. */
  const leg = (date: string, segments: string[]) => ({
    departureTime: `${date}T22:35:00`,
    durationSeconds: 79_800,
    stops: segments.length - 1,
    segments: segments.map((segment) => {
      const [from, to, carrier] = segment.split(/[- ]/);
      return { from, to, carrier, carrierName: `Airline ${carrier}` };
    }),
  });

  return {
    price,
    bookingUrl: `https://kiwi.com/u/${price}`,
    baggage: { personalItem: 1, cabinBag: 1, checkedBag: 0 },
    outbound: leg(depart, outbound),
    inbound: leg(back, inbound),
  };
}

export function kiwiReply(itineraries: unknown[], extra: object = {}): string {
  const result = {
    isError: false,
    content: [],
    structuredContent: { currency: "USD", error: null, itineraries, ...extra },
  };
  return `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: 1, result })}\n\n`;
}

export function candidate(
  vacation: string,
  stops: number,
  priceAmount: number,
  origin = "EWR"
): Candidate {
  const layovers = ["WAW", "FCO", "LIS"].slice(0, stops);

  return {
    vacation,
    stops,
    priceAmount,
    origin,
    destination: "TLV",
    departureDate: "2027-04-17",
    returnDate: "2027-04-25",
    currency: "USD",
    price: `USD ${priceAmount}`,
    outbound: {
      route: [origin, ...layovers, "TLV"],
      airlines: ["LOT Polish Airlines"],
      durationHours: 22,
    },
    inbound: {
      route: ["TLV", ...layovers, origin],
      airlines: ["LOT Polish Airlines"],
      durationHours: 17,
    },
    mixedAirlines: false,
    bags: { cabinBag: 1, checkedBag: 0 },
    bookingLink: `https://kiwi.com/u/${priceAmount}`,
  };
}
