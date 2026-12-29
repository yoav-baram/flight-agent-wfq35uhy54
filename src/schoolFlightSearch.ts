import { setTimeout as delay } from "node:timers/promises";
import type { CabinClass } from "./duffel.js";
import {
  KiwiBlockedError,
  searchKiwi,
  type VacationOffer,
} from "./kiwi.js";
import { getSchoolBreaks, type SchoolBreak } from "./schoolCalendar.js";
import {
  getTripWindowDays,
  isTripWindowLongEnough,
} from "./tripWindows.js";

export interface SchoolVacationFlightSearch {
  origin: string;
  destination: string;
  adults: number;
  cabinClass: CabinClass;
}

/*
 * Stop counts (in either direction) we report the cheapest flight for.
 */
export const TRACKED_STOP_COUNTS = [0, 1, 2] as const;

export interface VacationFlightResult {
  vacation: string;
  windowStart: string;
  windowEnd: string;
  days: number;
  /*
   * The cheapest offers overall (top 10) - for browsing/ranking.
   */
  offers: VacationOffer[];
  /*
   * The cheapest offer for each tracked stop count, kept separately
   * because nonstops are usually pricier and would otherwise be cut
   * off by the "cheapest 10" above.
   */
  cheapestByStops: Partial<Record<number, VacationOffer>>;
}

/*
 * Flight length used for the minimum-window rule (tripWindows.ts).
 * Deliberately a constant: measuring it took a live search on the
 * first calendar break, and once that trip passed, the failed probe
 * silently stopped every other search.
 */
const LONG_HAUL_FLIGHT_HOURS = 11;

/* In a short break any trip of at least a week that fits will do. */
const MIN_TRIP_DAYS = 7;

/* Summer break is far longer than a trip: look for 20-40 days in it. */
const LONG_WINDOW_THRESHOLD_DAYS = 20;
const LONG_WINDOW_TRIP_DAYS = { min: 20, max: 40 };

export interface TripDates {
  departureFrom: string;
  departureTo: string;
  returnFrom: string;
  returnTo: string;
  minTripDays: number;
  maxTripDays: number;
}

function addDays(dateString: string, days: number): string {
  const date = new Date(`${dateString}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/*
 * The departure and return dates to search for a break, from tomorrow
 * on - or undefined if the break is too short or (nearly) over.
 */
export function getTripDates(
  schoolBreak: SchoolBreak,
  today: string
): TripDates | undefined {
  if (!isTripWindowLongEnough(schoolBreak, LONG_HAUL_FLIGHT_HOURS)) {
    return undefined;
  }

  const windowDays = getTripWindowDays(schoolBreak);

  const { min, max } =
    windowDays > LONG_WINDOW_THRESHOLD_DAYS
      ? LONG_WINDOW_TRIP_DAYS
      : { min: MIN_TRIP_DAYS, max: windowDays - 1 };

  const tomorrow = addDays(today, 1);
  const departureFrom =
    schoolBreak.tripWindowStart > tomorrow
      ? schoolBreak.tripWindowStart
      : tomorrow;
  const departureTo = addDays(schoolBreak.tripWindowEnd, -min);

  if (departureFrom > departureTo) {
    return undefined;
  }

  return {
    departureFrom,
    departureTo,
    returnFrom: addDays(departureFrom, min),
    returnTo: schoolBreak.tripWindowEnd,
    minTripDays: min,
    maxTripDays: max,
  };
}

export async function searchSchoolVacationFlights(
  input: SchoolVacationFlightSearch
): Promise<VacationFlightResult[]> {
  const today = new Date().toISOString().slice(0, 10);

  const results: VacationFlightResult[] = [];

  let searches = 0;
  let failures = 0;

  for (const schoolBreak of getSchoolBreaks()) {
    const dates = getTripDates(schoolBreak, today);

    if (!dates) {
      continue;
    }

    const found = new Map<string, VacationOffer>();

    /*
     * One search per stop limit: each returns only the 15 cheapest,
     * so a single search would rarely include the nonstops. The
     * limits overlap, hence the de-duplication.
     */
    for (const maxStops of TRACKED_STOP_COUNTS) {
      /* stderr, not stdout: the MCP server's stdout is its protocol channel. */
      console.error(
        `[vacation-search] ${schoolBreak.name}: ` +
          `leaving ${dates.departureFrom} to ${dates.departureTo}, ` +
          `max ${maxStops} stop(s)`
      );

      searches++;

      try {
        const offers = await searchKiwi({
          ...input,
          ...dates,
          maxStops,
        });

        for (const offer of offers) {
          const { bookingLink, ...flight } = offer;
          const key = JSON.stringify(flight);

          if (!found.has(key)) {
            found.set(key, offer);
          }
        }
      } catch (error) {
        /*
         * A real block ends this origin's search immediately - the
         * remaining searches would only be more requests into a
         * service that is refusing us.
         */
        if (error instanceof KiwiBlockedError) {
          throw error;
        }

        failures++;

        console.error(
          `[vacation-search] Search failed: ` +
            `${error instanceof Error ? error.message : String(error)}`
        );
      }

      // Small gap between requests so we don't hammer Kiwi.com.
      await delay(500);
    }

    const offers = [...found.values()].sort(
      (a, b) => a.priceAmount - b.priceAmount
    );

    const cheapestByStops: Partial<Record<number, VacationOffer>> = {};

    for (const stops of TRACKED_STOP_COUNTS) {
      const cheapest = offers.find((offer) => offer.stops === stops);

      if (cheapest) {
        cheapestByStops[stops] = cheapest;
      }
    }

    results.push({
      vacation: schoolBreak.name,
      windowStart: schoolBreak.tripWindowStart,
      windowEnd: schoolBreak.tripWindowEnd,
      days: getTripWindowDays(schoolBreak),
      offers: offers.slice(0, 10),
      cheapestByStops,
    });
  }

  if (searches === 0) {
    throw new Error(
      "No upcoming school breaks left to search - add the next school " +
        "year's dates to src/schoolCalendar.ts."
    );
  }

  /*
   * If every search failed, that's a broken source or no network -
   * not "no flights exist", and callers must be able to tell.
   */
  if (failures === searches) {
    throw new Error(
      `All ${searches} flight searches failed for ` +
        `${input.origin} -> ${input.destination}.`
    );
  }

  return results;
}
