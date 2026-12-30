import type {
  CabinClass,
  SearchFlightsInput,
} from "./duffel.js";
import { bytesField, numberField } from "./protobuf.js";

const SEAT_CODES: Record<CabinClass, number> = {
  economy: 1,
  premium_economy: 2,
  business: 3,
  first: 4,
};

const ROUND_TRIP = 1;
const ONE_WAY = 2;
const ADULT = 1;

function encodeLeg(date: string, from: string, to: string): number[] {
  return [
    ...bytesField(2, date),
    ...bytesField(13, bytesField(2, from)),
    ...bytesField(14, bytesField(2, to)),
  ];
}

/*
 * Single place that turns a search into Google Flights' encoded
 * filter (its "tfs" URL parameter), used by BOTH the actual search
 * (duffel.ts) and the booking link (bookingLink.ts) so the two can
 * never describe different trips.
 *
 * Field numbers are from google-flights-ts (MIT, (c) 2026 wooldox).
 */
export function buildTfs(input: SearchFlightsInput): string {
  const { origin, destination, departureDate, returnDate } = input;

  const legs = [encodeLeg(departureDate, origin, destination)];

  if (returnDate) {
    legs.push(encodeLeg(returnDate, destination, origin));
  }

  return Buffer.from([
    ...legs.flatMap((leg) => bytesField(3, leg)),
    ...Array.from({ length: input.adults }, () =>
      numberField(8, ADULT)
    ).flat(),
    ...numberField(9, SEAT_CODES[input.cabinClass] ?? SEAT_CODES.economy),
    ...numberField(19, returnDate ? ROUND_TRIP : ONE_WAY),
  ]).toString("base64");
}
