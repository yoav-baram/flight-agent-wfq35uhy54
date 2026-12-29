import * as z from "zod/v4";
import type { CabinClass } from "./duffel.js";
import { RateLimitBreaker } from "./rateLimitBreaker.js";

/*
 * Kiwi.com's official, keyless flight search server:
 * https://www.kiwi.com/en/pages/mcp/
 * It speaks MCP, but is stateless, so one plain JSON-RPC call per
 * search is all that's needed.
 */
const KIWI_URL = "https://mcp.kiwi.com";
const TIMEOUT_MS = 45_000;
const CURRENCY = "USD";

const CABIN_CODES: Record<CabinClass, string> = {
  economy: "M",
  premium_economy: "W",
  business: "C",
  first: "F",
};

export interface KiwiSearch {
  origin: string;
  destination: string;
  /* Dates are YYYY-MM-DD; both ends of each range are included. */
  departureFrom: string;
  departureTo: string;
  returnFrom: string;
  returnTo: string;
  /* Days between the outbound and return departure dates. */
  minTripDays: number;
  maxTripDays: number;
  /* Per direction. */
  maxStops: number;
  adults: number;
  cabinClass: CabinClass;
}

export interface VacationLeg {
  /* Airport codes in order, layovers included. */
  route: string[];
  airlines: string[];
  durationHours: number;
}

export interface VacationOffer {
  origin: string;
  destination: string;
  departureDate: string;
  returnDate: string;
  /* Total for everyone travelling. */
  priceAmount: number;
  currency: string;
  price: string;
  /* The larger of the two directions, so 0 means nonstop both ways. */
  stops: number;
  outbound: VacationLeg;
  inbound: VacationLeg;
  /*
   * Different airlines within one direction. Kiwi.com combines
   * airlines that don't cooperate, so these may be separate tickets,
   * where a missed connection is the traveller's problem.
   */
  mixedAirlines: boolean;
  bags: { cabinBag: number; checkedBag: number };
  bookingLink: string;
}

export class KiwiError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "KiwiError";
  }
}

/* Kiwi.com is refusing us: stop, rather than keep asking. */
export class KiwiBlockedError extends KiwiError {
  constructor(message: string) {
    super(message);
    this.name = "KiwiBlockedError";
  }
}

/* Shared by every Kiwi search in this process. */
export const kiwiBreaker = new RateLimitBreaker();

const legSchema = z.object({
  departureTime: z.string(),
  durationSeconds: z.number(),
  stops: z.number().int().min(0),
  segments: z
    .array(
      z.object({
        from: z.string(),
        to: z.string(),
        carrier: z.string(),
        carrierName: z.string().nullish(),
      })
    )
    .min(1),
});

const itinerarySchema = z.object({
  price: z.number().positive(),
  bookingUrl: z.url({ protocol: /^https$/ }),
  baggage: z
    .object({ cabinBag: z.number(), checkedBag: z.number() })
    .nullish(),
  outbound: legSchema,
  inbound: legSchema,
});

const resultSchema = z.object({
  currency: z.string(),
  error: z.unknown(),
  itineraries: z.array(itinerarySchema),
});

type Leg = z.infer<typeof legSchema>;
type Itinerary = z.infer<typeof itinerarySchema>;

function toKiwiDate(iso: string): string {
  const [year, month, day] = iso.split("-");
  return `${day}/${month}/${year}`;
}

function tripDays(itinerary: Itinerary): number {
  const day = (leg: Leg) => Date.parse(leg.departureTime.slice(0, 10));
  return (day(itinerary.inbound) - day(itinerary.outbound)) / 86_400_000;
}

function changesAirport({ segments }: Leg): boolean {
  return segments.some(
    (segment, i) => i > 0 && segment.from !== segments[i - 1].to
  );
}

/*
 * Leaves out trips that switch airports mid-journey (e.g. landing at
 * Paris Orly and continuing from Beauvais) or that end at a different
 * airport than they started from.
 */
function isWanted(itinerary: Itinerary, search: KiwiSearch): boolean {
  const { outbound, inbound } = itinerary;
  const days = tripDays(itinerary);

  return (
    days >= search.minTripDays &&
    days <= search.maxTripDays &&
    !changesAirport(outbound) &&
    !changesAirport(inbound) &&
    outbound.segments[0].from === inbound.segments.at(-1)!.to &&
    outbound.segments.at(-1)!.to === inbound.segments[0].from
  );
}

function toLeg({ segments, durationSeconds }: Leg): VacationLeg {
  return {
    route: [segments[0].from, ...segments.map(({ to }) => to)],
    airlines: [
      ...new Set(
        segments.map(({ carrier, carrierName }) => carrierName || carrier)
      ),
    ],
    durationHours: Math.round(durationSeconds / 3600),
  };
}

function hasMixedAirlines({ segments }: Leg): boolean {
  return new Set(segments.map(({ carrier }) => carrier)).size > 1;
}

function toOffer(itinerary: Itinerary): VacationOffer {
  const { price, outbound, inbound, baggage, bookingUrl } = itinerary;

  return {
    origin: outbound.segments[0].from,
    destination: outbound.segments.at(-1)!.to,
    departureDate: outbound.departureTime.slice(0, 10),
    returnDate: inbound.departureTime.slice(0, 10),
    priceAmount: price,
    currency: CURRENCY,
    price: `${CURRENCY} ${price.toFixed(2)}`,
    stops: Math.max(outbound.stops, inbound.stops),
    outbound: toLeg(outbound),
    inbound: toLeg(inbound),
    mixedAirlines: hasMixedAirlines(outbound) || hasMixedAirlines(inbound),
    bags: {
      cabinBag: baggage?.cabinBag ?? 0,
      checkedBag: baggage?.checkedBag ?? 0,
    },
    bookingLink: bookingUrl,
  };
}

/* Replies come as plain JSON or as a one-message event stream. */
function parseReply(body: string): unknown {
  const events = body
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data: "));

  return JSON.parse(events.at(-1)?.slice("data: ".length) ?? body);
}

function blockedMessage(until: number): string {
  return (
    `Kiwi.com is refusing requests; not searching again until ` +
    `${new Date(until).toISOString()}.`
  );
}

/*
 * Round trips matching the search, cheapest first (Kiwi.com returns
 * its 15 cheapest). An empty list really does mean none were found:
 * anything unreadable is thrown as an error instead.
 */
export async function searchKiwi(
  search: KiwiSearch
): Promise<VacationOffer[]> {
  const blockedUntil = kiwiBreaker.openUntil();

  if (blockedUntil !== undefined) {
    throw new KiwiBlockedError(blockedMessage(blockedUntil));
  }

  const response = await fetch(KIWI_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "User-Agent": "personal-fare-check/1.0",
    },
    signal: AbortSignal.timeout(TIMEOUT_MS),
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "search-flight",
        arguments: {
          flyFrom: search.origin,
          flyTo: search.destination,
          departureDate: toKiwiDate(search.departureFrom),
          departureDateTo: toKiwiDate(search.departureTo),
          returnDate: toKiwiDate(search.returnFrom),
          returnDateTo: toKiwiDate(search.returnTo),
          /*
           * Kiwi.com counts nights from arrival, up to two days after
           * departure, so this is a little looser than the trip
           * length; isWanted() applies the exact rule.
           */
          nights_in_dst_from: Math.max(search.minTripDays - 2, 0),
          nights_in_dst_to: search.maxTripDays,
          max_sector_stopovers: search.maxStops,
          adults: search.adults,
          cabinClass: CABIN_CODES[search.cabinClass],
          currency: CURRENCY,
        },
      },
    }),
  });

  if ([403, 429, 503].includes(response.status)) {
    throw new KiwiBlockedError(
      `HTTP ${response.status}: ${blockedMessage(kiwiBreaker.trip())}`
    );
  }

  const body = await response.text();

  if (!response.ok) {
    throw new KiwiError(
      `Kiwi.com returned HTTP ${response.status}: ${body.slice(0, 200)}`
    );
  }

  let reply: any;

  try {
    reply = parseReply(body);
  } catch {
    throw new KiwiError(
      `Kiwi.com sent an unreadable reply: ${body.slice(0, 200)}`
    );
  }

  if (reply?.error || reply?.result?.isError) {
    throw new KiwiError(
      `Kiwi.com search failed: ` +
        (
          reply.error?.message ??
          reply.result.content?.[0]?.text ??
          "no details"
        ).slice(0, 200)
    );
  }

  const parsed = resultSchema.safeParse(reply?.result?.structuredContent);

  if (!parsed.success) {
    throw new KiwiError(
      `Kiwi.com's reply has an unexpected format: ` +
        z.prettifyError(parsed.error).slice(0, 300)
    );
  }

  const { currency, error, itineraries } = parsed.data;

  if (error) {
    throw new KiwiError(
      `Kiwi.com search failed: ${JSON.stringify(error).slice(0, 200)}`
    );
  }

  if (currency !== CURRENCY) {
    throw new KiwiError(`Kiwi.com priced in ${currency}, not ${CURRENCY}.`);
  }

  kiwiBreaker.reset();

  return itineraries
    .filter((itinerary) => isWanted(itinerary, search))
    .map(toOffer)
    .sort((a, b) => a.priceAmount - b.priceAmount);
}
