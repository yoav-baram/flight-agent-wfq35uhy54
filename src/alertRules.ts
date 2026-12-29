import type { AlertConfig } from "./alertConfig.js";
import type { FlightOffer } from "./duffel.js";

const DIRECT_THRESHOLD_USD = 1300;
const CONNECTING_THRESHOLD_USD = 1000;

/*
 * How long an alert suppresses further alerts at the same or a
 * higher price. Without an expiry, one unusually cheap day would
 * silence a route permanently.
 */
const LAST_ALERT_VALID_MS = 7 * 24 * 60 * 60 * 1000;

/*
 * Judged on every leg we can see. Google usually omits the return
 * leg from round-trip results, so requiring it to be known would
 * mean no round trip ever counts as direct; the alert itself says
 * when the return leg is unverified.
 */
function isDirect(offer: FlightOffer): boolean {
  return offer.slices.every((slice) => slice.stops === 0);
}

export function getOfferThreshold(
  offer: FlightOffer,
  alert: AlertConfig
): number {
  return (
    alert.thresholdUsd ??
    (isDirect(offer)
      ? DIRECT_THRESHOLD_USD
      : CONNECTING_THRESHOLD_USD)
  );
}

/* The last alerted price, or undefined once it is too old to count. */
export function getActiveLastPrice(
  price: number | undefined,
  notifiedAt: number | undefined,
  now: number
): number | undefined {
  return notifiedAt !== undefined &&
    now - notifiedAt < LAST_ALERT_VALID_MS
    ? price
    : undefined;
}
