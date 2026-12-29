import type { VacationLeg, VacationOffer } from "./kiwi.js";
import type { NtfyViewAction } from "./ntfy.js";

export interface Candidate extends VacationOffer {
  /* Which school break (window) this offer was found for. */
  vacation: string;
}

export const CATEGORIES = [
  { stops: 0, label: "Nonstop" },
  { stops: 1, label: "1 stop" },
  { stops: 2, label: "2 stops" },
] as const;

export type BestByStops = Partial<Record<number, Candidate>>;

export interface LastSent {
  price: number;
  at: number;
}

export interface DigestPolicy {
  /* A category must be cheaper than last time by at least the larger of these. */
  minDropUsd: number;
  minDropPct: number;
  /* Never send two digests closer together than this. */
  cooldownMs: number;
  /* Send an "FYI, here's where things stand" digest at least this often. */
  refreshAfterMs: number;
}

/* A flight worth showing, with the price it was last reported at (if any). */
export interface Change {
  candidate: Candidate;
  previousPrice?: number;
}

export interface SendDecision {
  send: boolean;
  reason: string;
  /*
   * What this digest should show besides the overall cheapest: every
   * break/stop-count that dropped, is new, or hasn't been reported
   * for a while. Empty when nothing is sent.
   */
  changes: Change[];
}

/*
 * Prices are compared per break AND stop count. Comparing only the
 * overall cheapest would hide a big drop for one break whenever
 * another break is cheaper still.
 */
export function trackingKey({
  vacation,
  stops,
}: Pick<Candidate, "vacation" | "stops">): string {
  return `${vacation}::${stops}stops`;
}

/* The cheapest candidate (across origins) for each break + stop count. */
export function pickCheapestPerBreak(
  candidates: Candidate[]
): Candidate[] {
  const cheapest = new Map<string, Candidate>();

  for (const candidate of candidates) {
    if (
      !Number.isFinite(candidate.priceAmount) ||
      !CATEGORIES.some(({ stops }) => stops === candidate.stops)
    ) {
      continue;
    }

    const key = trackingKey(candidate);
    const current = cheapest.get(key);

    if (!current || candidate.priceAmount < current.priceAmount) {
      cheapest.set(key, candidate);
    }
  }

  return [...cheapest.values()];
}

/*
 * The single cheapest candidate for each tracked stop count, across everything searched (every origin and every break).
 */
export function pickBestByStops(
  candidates: Candidate[]
): BestByStops {
  const best: BestByStops = {};

  for (const { stops } of CATEGORIES) {
    for (const candidate of candidates) {
      if (candidate.stops !== stops) {
        continue;
      }

      if (!Number.isFinite(candidate.priceAmount)) {
        continue;
      }

      const current = best[stops];

      if (!current || candidate.priceAmount < current.priceAmount) {
        best[stops] = candidate;
      }
    }
  }

  return best;
}

/*
 * Deliberately conservative: a digest goes out only when something
 * actually changed in a way worth interrupting for (or as an
 * occasional status refresh), never just because a cycle ran.
 */
export function shouldSendDigest(
  perBreak: Candidate[],
  lastSent: Record<string, LastSent>,
  now: number,
  policy: DigestPolicy
): SendDecision {
  const skip = (reason: string): SendDecision => ({
    send: false,
    reason,
    changes: [],
  });

  if (perBreak.length === 0) {
    return skip("no flights found this cycle");
  }

  const sentTimes = Object.values(lastSent).map(({ at }) => at);

  if (sentTimes.length === 0) {
    return {
      send: true,
      reason: "first digest",
      changes: perBreak.map((candidate) => ({ candidate })),
    };
  }

  const lastSentAt = Math.max(...sentTimes);

  if (now - lastSentAt < policy.cooldownMs) {
    return skip("within cooldown of the last digest");
  }

  const drops: string[] = [];
  const changes: Change[] = [];

  for (const candidate of perBreak) {
    const previous = lastSent[trackingKey(candidate)];
    const name = `${candidate.vacation} ${stopsLabel(candidate.stops)}`;

    if (!previous) {
      drops.push(`${name} newly available`);
      changes.push({ candidate });
      continue;
    }

    const drop = previous.price - candidate.priceAmount;
    const needed = Math.max(
      policy.minDropUsd,
      previous.price * policy.minDropPct
    );

    if (drop >= needed) {
      drops.push(`${name} down $${Math.round(drop)}`);
    }

    /*
     * An old baseline isn't a reason to send by itself, but it is
     * brought up to date whenever a digest goes out anyway.
     */
    if (
      drop >= needed ||
      now - previous.at >= policy.refreshAfterMs
    ) {
      changes.push({ candidate, previousPrice: previous.price });
    }
  }

  if (drops.length > 0) {
    return { send: true, reason: drops.join(", "), changes };
  }

  if (now - lastSentAt >= policy.refreshAfterMs) {
    return { send: true, reason: "periodic status refresh", changes };
  }

  return skip("no meaningful change");
}

function stopsLabel(stops: number): string {
  return (
    CATEGORIES.find((category) => category.stops === stops)?.label ??
    `${stops} stops`
  );
}

const MONTHS = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

function shortDate(iso: string, withYear: boolean): string {
  const [year, month, day] = iso.split("-").map(Number);
  const base = `${MONTHS[month - 1]} ${day}`;
  return withYear ? `${base}, ${year}` : base;
}

export function formatDateRange(
  departure: string,
  ret: string
): string {
  const sameYear =
    departure.slice(0, 4) === ret.slice(0, 4);

  return sameYear
    ? `${shortDate(departure, false)} – ${shortDate(ret, true)}`
    : `${shortDate(departure, true)} – ${shortDate(ret, true)}`;
}

export function formatMoney(
  amount: number,
  currency: string
): string {
  const rounded = Math.round(amount).toLocaleString("en-US");
  return currency === "USD" ? `$${rounded}` : `${currency} ${rounded}`;
}

export interface FormattedDigest {
  title: string;
  message: string;
  click?: string;
  actions: NtfyViewAction[];
  /* Everything the message shows, i.e. what counts as reported. */
  shown: Candidate[];
}

/* "Out: LOT Polish Airlines via WAW, 22h" */
function legLine(label: string, leg: VacationLeg): string {
  const layovers = leg.route.slice(1, -1);

  return (
    `${label}: ${leg.airlines.join(" + ")}` +
    `${layovers.length > 0 ? ` via ${layovers.join(", ")}` : ""}` +
    `, ${leg.durationHours}h`
  );
}

function bagsLine({ bags }: Candidate): string {
  const included = [
    ...(bags.cabinBag > 0 ? ["cabin bag"] : []),
    ...(bags.checkedBag > 0 ? ["checked bag"] : []),
  ];

  return included.length > 0
    ? `Includes ${included.join(" + ")}`
    : "Personal item only, no cabin bag";
}

const MIXED_AIRLINES_WARNING =
  "⚠️ Mixed airlines, may be separate tickets";

/* ntfy turns longer messages into a file attachment. */
const MAX_MESSAGE_BYTES = 4096;

/*
 * The overall cheapest flights come first, with a button each (ntfy
 * allows three). Changes in other breaks follow as short entries
 * with their own link.
 */
export function formatDigest(
  best: BestByStops,
  changes: Change[],
  adults: number
): FormattedDigest {
  const shown: Candidate[] = [];
  const titleParts: string[] = [];
  const blocks: string[] = [];
  const actions: NtfyViewAction[] = [];
  let click: string | undefined;
  let destination = "";

  for (const { stops, label } of CATEGORIES) {
    const candidate = best[stops];

    if (!candidate) {
      continue;
    }

    destination = candidate.destination;

    const money = formatMoney(
      candidate.priceAmount,
      candidate.currency
    );

    const url = candidate.bookingLink;

    shown.push(candidate);
    titleParts.push(`${label} ${money}`);
    actions.push({ label: `${label} ${money}`, url });

    if (!click) {
      click = url;
    }

    const lines = [
      `${label.toUpperCase()}: ${money} round trip`,
      `${candidate.origin} ⇄ ${candidate.destination} · ${candidate.vacation}`,
      formatDateRange(candidate.departureDate, candidate.returnDate),
    ];

    lines.push(
      legLine("Out", candidate.outbound),
      legLine("Back", candidate.inbound),
      bagsLine(candidate)
    );

    if (candidate.mixedAirlines) {
      lines.push(MIXED_AIRLINES_WARNING);
    }

    blocks.push(lines.join("\n"));
  }

  const footer =
    `Kiwi.com prices for ${adults} adult${adults === 1 ? "" : "s"}. ` +
    `Stops are the most in either direction. Tap a button to open ` +
    `that flight.`;

  const compose = (entries: string[]): string =>
    [
      ...blocks,
      ...(entries.length > 0 ? ["OTHER BREAKS"] : []),
      ...entries,
      footer,
    ].join("\n\n");

  const alreadyShown = new Set(shown.map(trackingKey));
  const others: string[] = [];

  for (const { candidate, previousPrice } of changes) {
    if (alreadyShown.has(trackingKey(candidate))) {
      continue;
    }

    const money = formatMoney(
      candidate.priceAmount,
      candidate.currency
    );

    const was =
      previousPrice !== undefined
        ? ` (was ${formatMoney(previousPrice, candidate.currency)})`
        : "";

    const entry = [
      `${candidate.vacation} · ${stopsLabel(candidate.stops)}: ${money}${was}`,
      `${candidate.origin} ⇄ ${candidate.destination} · ` +
        formatDateRange(candidate.departureDate, candidate.returnDate),
      ...(candidate.mixedAirlines ? [MIXED_AIRLINES_WARNING] : []),
      candidate.bookingLink,
    ].join("\n");

    /* Left out of `shown` too, so it is reported next time instead. */
    if (
      Buffer.byteLength(compose([...others, entry])) >
      MAX_MESSAGE_BYTES
    ) {
      break;
    }

    others.push(entry);
    shown.push(candidate);
  }

  return {
    title: `Cheapest to ${destination}: ${titleParts.join(" · ")}`,
    message: compose(others),
    click,
    actions,
    shown,
  };
}
