import { getBookingUrl } from "./bookingLink.js";
import {
  isBotCheckPage,
  readItineraries,
  type GoogleFlight,
  type GoogleItinerary,
} from "./googlePage.js";
import { RateLimitBreaker } from "./rateLimitBreaker.js";
import { buildTfs } from "./tfs.js";

export type CabinClass =
  | "economy"
  | "premium_economy"
  | "business"
  | "first";

export interface SearchFlightsInput {
  origin: string;
  destination: string;
  departureDate: string;
  returnDate?: string;
  adults: number;
  cabinClass: CabinClass;
  /*
   * ISO 4217 currency code (e.g. "EUR"). Google Flights can price
   * the same route differently by currency/point-of-sale - this
   * lets a caller compare. Google chooses when omitted.
   */
  currency?: string;
}

export interface FlightSegment {
  airline: string | null;
  flightNumber: string | null;
  departureAirport: string | null;
  departureTime: string | null;
  arrivalAirport: string | null;
  arrivalTime: string | null;
  duration: string | null;
}

export interface FlightSlice {
  origin: string | null;
  destination: string | null;
  duration: string | null;
  stops: number;
  segments: FlightSegment[];
  layovers: string[];
}

export interface FlightOffer {
  id: string;
  /*
   * The trip that was SEARCHED to produce this offer. Segment
   * timestamps from the scraper are frequently null, but these are
   * always known and are exactly the dates the price and booking
   * link correspond to.
   */
  origin: string;
  destination: string;
  departureDate: string;
  returnDate?: string;
  totalAmount: string;
  totalCurrency: string;
  bookingUrl: string;
  slices: FlightSlice[];
  /*
   * Google's page only describes the outbound leg of a round trip,
   * even though the total PRICE above is the correct full round-trip
   * fare.
   * True whenever a round-trip search came back with fewer than 2
   * slices. Every consumer of `slices` for stop-count/direct-vs-
   * connecting classification should treat this as "unverified",
   * not "confirmed single leg".
   */
  returnLegUnknown: boolean;
}

/*
 * Kept with the old name temporarily so the rest of the project
 * does not need to be changed yet.
 */
export class DuffelApiError extends Error {
  status?: number;

  constructor(message: string, status?: number) {
    super(message);
    this.name = "FlightSearchError";
    this.status = status;
  }
}

/*
 * Google is actively refusing us (HTTP 429, "unusual traffic" page
 * or bot check).
 * Distinct from an ordinary failed search so callers can stop
 * instead of retrying dozens more requests into the same wall.
 */
export class RateLimitedError extends DuffelApiError {
  constructor(message: string) {
    super(message, 429);
    this.name = "RateLimitedError";
  }
}

/*
 * The response was fine but had no flight data in it. Google does this
 * both for trips it fills in with JavaScript and when it is quietly
 * withholding results, and the two look identical - so this must
 * never be reported as "there are no flights".
 */
export class NoFlightDataError extends DuffelApiError {
  constructor() {
    super(
      "Google returned a page without any flight data - it may have " +
        "none for this trip, or may be withholding it."
    );
    this.name = "NoFlightDataError";
  }
}

/* Shared by every search in this process - see rateLimitBreaker.ts. */
export const breaker = new RateLimitBreaker();

const BOT_CHECK_MESSAGE = "bot check page";

/* What a browser that hasn't answered Google's cookie banner sends. */
const REQUEST_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
    "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
  Accept:
    "text/html,application/xhtml+xml,application/xml;q=0.9," +
    "image/avif,image/webp,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.5",
  Cookie:
    "CONSENT=PENDING+987; " +
    "SOCS=CAESHAgBEhJnd3NfMjAyMzA4MTAtMF9SQzIaAmRlIAEaBgiAo_CmBg",
};

/*
 * A plain request with no fallback. Retrying through a local browser
 * never recovered a single refused request (488 of 488 failed in an
 * overnight run) - it only doubled the traffic on every failure. So
 * when Google refuses us, we back off (see rateLimitBreaker.ts)
 * instead of escalating.
 */
async function fetchResultsPage(
  input: SearchFlightsInput
): Promise<string> {
  const query = new URLSearchParams({
    tfs: buildTfs(input),
    hl: "en",
    tfu: "EgQIABABIgA",
    curr: input.currency ?? "",
  });

  const response = await fetch(
    `https://www.google.com/travel/flights?${query}`,
    { headers: REQUEST_HEADERS }
  );

  const html = await response.text();

  if (response.status !== 200) {
    throw new Error(`${response.status} Result: ${html}`);
  }

  if (isBotCheckPage(html)) {
    throw new Error(BOT_CHECK_MESSAGE);
  }

  return html;
}

function isRateLimitMessage(message: string): boolean {
  return (
    message === BOT_CHECK_MESSAGE ||
    /^429\b/.test(message) ||
    /unusual traffic|\/sorry\//i.test(message)
  );
}

function formatDuration(minutes: number): string {
  if (!Number.isFinite(minutes) || minutes < 0) {
    return "unknown";
  }

  const rounded = Math.round(minutes);
  const hours = Math.floor(rounded / 60);
  const remainingMinutes = rounded % 60;

  if (hours === 0) {
    return `${remainingMinutes}m`;
  }

  if (remainingMinutes === 0) {
    return `${hours}h`;
  }

  return `${hours}h ${remainingMinutes}m`;
}

function formatDateTime(
  date: [number, number, number] | undefined,
  time: [number, number] | undefined
): string | null {
  if (!date || !time) {
    return null;
  }

  const [year, month, day] = date;
  const [hour, minute] = time;

  if (
    !Number.isFinite(year) ||
    !Number.isFinite(month) ||
    !Number.isFinite(day) ||
    !Number.isFinite(hour) ||
    !Number.isFinite(minute)
  ) {
    return null;
  }

  const pad = (value: number): string =>
    String(value).padStart(2, "0");

  /*
   * These are intentionally represented without a timezone.
   * Google Flights gives us local airport times, not UTC timestamps.
   */
  return (
    `${year}-${pad(month)}-${pad(day)}` +
    `T${pad(hour)}:${pad(minute)}`
  );
}

function mapSegment(
  flight: GoogleFlight
): FlightSegment {
  return {
    airline:
      flight.airlineName ??
      flight.airline ??
      null,

    flightNumber:
      flight.flightNumber ?? null,

    departureAirport:
      flight.departureAirport ?? null,

    departureTime:
      formatDateTime(
        flight.departureDate,
        flight.departureTime
      ),

    arrivalAirport:
      flight.arrivalAirport ?? null,

    arrivalTime:
      formatDateTime(
        flight.arrivalDate,
        flight.arrivalTime
      ),

    duration:
      typeof flight.minutes === "number"
        ? formatDuration(flight.minutes)
        : null,
  };
}

function calculateSliceDuration(
  flights: GoogleFlight[],
  layoverMinutes: GoogleItinerary["layoverMinutes"]
): string {
  let totalMinutes = 0;

  for (const flight of flights) {
    if (
      typeof flight.minutes === "number" &&
      Number.isFinite(flight.minutes)
    ) {
      totalMinutes += flight.minutes;
    }
  }

  for (const minutes of layoverMinutes) {
    if (typeof minutes === "number" && Number.isFinite(minutes)) {
      totalMinutes += minutes;
    }
  }

  return formatDuration(totalMinutes);
}

function mapSlice(
  flights: GoogleFlight[],
  layoverMinutes: GoogleItinerary["layoverMinutes"]
): FlightSlice {
  const segments = flights.map(mapSegment);

  const firstSegment = segments[0];
  const lastSegment =
    segments[segments.length - 1];

  const mappedLayovers = layoverMinutes.map((minutes) =>
    typeof minutes === "number" ? formatDuration(minutes) : "unknown"
  );

  return {
    origin:
      firstSegment?.departureAirport ?? null,

    destination:
      lastSegment?.arrivalAirport ?? null,

    duration: calculateSliceDuration(
      flights,
      layoverMinutes
    ),

    stops: Math.max(flights.length - 1, 0),

    segments,

    layovers: mappedLayovers,
  };
}

function splitItineraryIntoSlices(
  itinerary: GoogleItinerary,
  input: SearchFlightsInput
): FlightSlice[] {
  const { flights, layoverMinutes: allLayovers } = itinerary;

  /*
   * One-way search is simple.
   */
  if (!input.returnDate) {
    return [
      mapSlice(
        flights,
        allLayovers
      ),
    ];
  }

  /*
   * Round-trip:
   *
   * Example:
   * BOS -> LHR -> TLV
   * TLV -> FRA -> BOS
   *
   * The return journey starts at the requested destination.
   */
  let returnStartIndex = -1;

  for (let i = 1; i < flights.length; i++) {
    if (
      flights[i]?.departureAirport ===
      input.destination
    ) {
      returnStartIndex = i;
      break;
    }
  }

  /*
   * If we cannot identify the return leg,
   * return the itinerary as one slice rather than
   * producing incorrect data.
   */
  if (returnStartIndex === -1) {
    return [
      mapSlice(
        flights,
        allLayovers
      ),
    ];
  }

  const outboundFlights = flights.slice(
    0,
    returnStartIndex
  );

  const returnFlights = flights.slice(
    returnStartIndex
  );

  /*
   * Layovers belong between flights within each slice.
   *
   * Outbound with N flights has N-1 layovers.
   */
  const outboundLayoverCount = Math.max(
    outboundFlights.length - 1,
    0
  );

  const outboundLayovers =
    allLayovers.slice(
      0,
      outboundLayoverCount
    );

  const returnLayovers =
    allLayovers.slice(
      outboundLayoverCount
    );

  const slices: FlightSlice[] = [];

  if (outboundFlights.length > 0) {
    slices.push(
      mapSlice(
        outboundFlights,
        outboundLayovers
      )
    );
  }

  if (returnFlights.length > 0) {
    slices.push(
      mapSlice(
        returnFlights,
        returnLayovers
      )
    );
  }

  return slices;
}

function makeOffer(
  itinerary: GoogleItinerary,
  index: number,
  input: SearchFlightsInput
): FlightOffer {
  const slices =
    splitItineraryIntoSlices(
      itinerary,
      input
    );

  const offerId = [
    "google",
    input.origin,
    input.destination,
    input.departureDate,
    input.returnDate ?? "one-way",
    String(index),
  ].join("-");

  return {
    id: offerId,

    origin: input.origin,
    destination: input.destination,
    departureDate: input.departureDate,
    returnDate: input.returnDate,

    totalAmount: itinerary.price.toFixed(2),

    totalCurrency: itinerary.currency,

    /*
     * See bookingLink.ts for why a prefilled search page is the
     * most any link can do.
     */
    bookingUrl: getBookingUrl(input),

    slices,

    returnLegUnknown:
      Boolean(input.returnDate) &&
      slices.length < 2,
  };
}

export async function searchFlights(
  input: SearchFlightsInput
): Promise<FlightOffer[]> {
  if (!input.origin) {
    throw new DuffelApiError(
      "Origin is required."
    );
  }

  if (!input.destination) {
    throw new DuffelApiError(
      "Destination is required."
    );
  }

  if (!input.departureDate) {
    throw new DuffelApiError(
      "Departure date is required."
    );
  }

  const DATE_FORMAT = /^\d{4}-\d{2}-\d{2}$/;

  if (!DATE_FORMAT.test(input.departureDate)) {
    throw new DuffelApiError(
      "departureDate must be in YYYY-MM-DD format."
    );
  }

  if (
    input.returnDate &&
    !DATE_FORMAT.test(input.returnDate)
  ) {
    throw new DuffelApiError(
      "returnDate must be in YYYY-MM-DD format."
    );
  }

  /*
   * Compare as real dates, not strings - a plain string comparison
   * only happens to work for zero-padded YYYY-MM-DD input, which
   * isn't guaranteed for dates coming from an MCP client or the
   * results.ts HTTP query params (now validated above, but the
   * chronological check itself should not silently rely on string
   * ordering either).
   */
  if (
    input.returnDate &&
    new Date(input.returnDate).getTime() <
      new Date(input.departureDate).getTime()
  ) {
    throw new DuffelApiError(
      "Return date cannot be before departure date."
    );
  }

  /* Google Flights sells at most 9 seats at a time. */
  if (
    !Number.isInteger(input.adults) ||
    input.adults < 1 ||
    input.adults > 9
  ) {
    throw new DuffelApiError(
      "Adults must be between 1 and 9."
    );
  }

  const blockedUntil = breaker.openUntil();

  if (blockedUntil !== undefined) {
    throw new RateLimitedError(
      `Google rate-limited us; not sending requests until ` +
        `${new Date(blockedUntil).toISOString()}.`
    );
  }

  let itineraries: GoogleItinerary[] | undefined;

  try {
    itineraries = readItineraries(await fetchResultsPage(input));
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : String(error);

    if (isRateLimitMessage(message)) {
      const resumeAt = breaker.trip();

      throw new RateLimitedError(
        `Google rate-limited us (backing off until ` +
          `${new Date(resumeAt).toISOString()}): ` +
          message.slice(0, 120)
      );
    }

    throw new DuffelApiError(
      `Google Flights search failed: ${message}`
    );
  }

  if (!itineraries) {
    throw new NoFlightDataError();
  }

  const offers = itineraries.map((itinerary, index) =>
    makeOffer(itinerary, index, input)
  );

  if (offers.length > 0) {
    breaker.reset();
  }

  /*
   * Cheapest first. Deliberately NOT truncated here: nonstop
   * flights are usually the most expensive, so a "cheapest N" cut
   * silently drops exactly the offers a nonstop/1-stop/2-stop
   * comparison needs. Callers that want a short list (the MCP
   * tool, the results page) apply their own limit.
   */
  offers.sort(
    (a, b) =>
      parseFloat(a.totalAmount) -
      parseFloat(b.totalAmount)
  );

  return offers;
}