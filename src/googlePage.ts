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

const FLIGHT_SCRIPT =
  /<script class="ds:1"[^>]*>([\s\S]*?)<\/script>/;

/* Same shape google-flights-ts looks for inside that script. */
const FLIGHT_DATA = /^.*?\{.*?data:(\[.*\]).*}/;

/* Positions of the "best" and "other" flight lists in the data. */
const BEST = 2;
const OTHER = 3;

function hasList(data: unknown[], section: number): boolean {
  const value = data[section];
  return Array.isArray(value) && Array.isArray(value[0]);
}

/*
 * google-flights-ts throws away the whole response when either the
 * "best" or the "other" list is missing, even if the other one is
 * full of flights. When exactly one is missing, fill it in as an
 * empty list so the flights that ARE there get decoded.
 *
 * Anything else (both present, both missing, not a results page) is
 * returned untouched.
 */
export function fillMissingFlightList(html: string): string {
  const script = FLIGHT_SCRIPT.exec(html)?.[1];
  const json = script && FLIGHT_DATA.exec(script)?.[1];

  if (!json) {
    return html;
  }

  let data: unknown;

  try {
    data = JSON.parse(json);
  } catch {
    return html;
  }

  if (
    !Array.isArray(data) ||
    hasList(data, BEST) === hasList(data, OTHER)
  ) {
    return html;
  }

  data[hasList(data, BEST) ? OTHER : BEST] = [[]];

  /* "<" is escaped so the JSON can never close the script tag early. */
  const repaired = JSON.stringify(data).replace(/</g, "\\u003c");

  return (
    `<script class="ds:1">AF_initDataCallback({key: 'ds:1', ` +
    `data:${repaired}, sideChannel: {}});</script>`
  );
}
