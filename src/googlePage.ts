import { readFields } from "./protobuf.js";

/*
 * Google serves its bot check ("Verifying your request...") with a
 * normal HTTP 200, so the status code alone can't tell a refusal
 * from a results page.
 */
export function isBotCheckPage(html: string): boolean {
  return (
    /<title[^>]*>\s*Verifying\b/i.test(html) ||
    /Please wait while we verify your session/i.test(html)
  );
}

export interface GoogleFlight {
  airline?: string;
  airlineName?: string;
  flightNumber?: string;

  departureAirport?: string;
  arrivalAirport?: string;

  /* [year, month, day] and [hour, minute], local to the airport. */
  departureDate?: [number, number, number];
  departureTime?: [number, number];
  arrivalDate?: [number, number, number];
  arrivalTime?: [number, number];

  minutes?: number;
}

export interface GoogleItinerary {
  flights: GoogleFlight[];
  layoverMinutes: (number | undefined)[];
  price: number;
  currency: string;
}

const FLIGHT_SCRIPT =
  /<script class="ds:1"[^>]*>([\s\S]*?)<\/script>/;

const FLIGHT_DATA = /^.*?\{.*?data:(\[.*\]).*}/;

/*
 * Google's data is nested arrays without names; what each position
 * means is from google-flights-ts (MIT, (c) 2026 wooldox).
 */
const BEST_FLIGHTS = 2;
const OTHER_FLIGHTS = 3;

/* Google leaves out or nulls whatever it doesn't know. */
function readFlight(flight: any): GoogleFlight {
  const at = (index: number) => flight?.[index] ?? undefined;
  const airline = at(22);

  return {
    airline: airline?.[0] ?? undefined,
    airlineName: airline?.[3] ?? undefined,
    flightNumber: airline?.[1] ?? undefined,
    departureAirport: at(3),
    arrivalAirport: at(5),
    departureDate: at(20),
    departureTime: at(8),
    arrivalDate: at(21),
    arrivalTime: at(10),
    minutes: at(11),
  };
}

/* The price is in the itinerary's second part, as base64 protobuf. */
function readPrice(
  encoded: unknown
): { price: number; currency: string } | undefined {
  if (typeof encoded !== "string") {
    return undefined;
  }

  const total = readFields(Buffer.from(encoded, "base64")).get(3);

  if (!Buffer.isBuffer(total)) {
    return undefined;
  }

  const fields = readFields(total);
  const cents = fields.get(1);
  const currency = fields.get(3);

  return typeof cents === "number" && cents > 0
    ? {
        price: cents / 100,
        currency: Buffer.isBuffer(currency) ? currency.toString() : "USD",
      }
    : undefined;
}

function readItinerary(item: any): GoogleItinerary | undefined {
  const flights = item?.[0]?.[2];
  const price = readPrice(item?.[1]?.[1]);

  if (!Array.isArray(flights) || flights.length === 0 || !price) {
    return undefined;
  }

  const layovers = item[0][13];

  return {
    flights: flights.map(readFlight),
    layoverMinutes: Array.isArray(layovers)
      ? layovers.map((layover) => layover?.[0] ?? undefined)
      : [],
    ...price,
  };
}

/*
 * The flights in a results page, or undefined if it has none that can
 * be read. Google often sends only one of its two lists ("best" and
 * "other"), which is fine; without either, the page says nothing
 * about which flights exist.
 */
export function readItineraries(
  html: string
): GoogleItinerary[] | undefined {
  const script = FLIGHT_SCRIPT.exec(html)?.[1];
  const json = script && FLIGHT_DATA.exec(script)?.[1];

  if (!json) {
    throw new Error("the page has no results section");
  }

  const data = JSON.parse(json);

  const lists = [data[BEST_FLIGHTS]?.[0], data[OTHER_FLIGHTS]?.[0]].filter(
    Array.isArray
  );

  const items = lists.flat();
  const itineraries = items
    .map(readItinerary)
    .filter((itinerary) => itinerary !== undefined);

  if (lists.length === 0 || (items.length > 0 && itineraries.length === 0)) {
    return undefined;
  }

  return itineraries;
}
