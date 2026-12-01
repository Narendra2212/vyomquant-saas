/**
 * AUTH-TIMEOUT-01: a request that never reached Supabase (no network, a stalled proxy, the
 * 30-second deadline in `supabase.js`) is not a wrong password and must not read like one.
 * auth-js reports these as `AuthRetryableFetchError` with status 0.
 *
 * AUTH-OUTAGE-01: a request that DID reach the network but whose answer was a gateway
 * error (Cloudflare 520-530 in front of Supabase, or 502/503/504) is our outage, not the
 * trader's connection. 2026-11-30/12-01 the auth service answered "522 Connection timed
 * out" for hours and the sign-in page told people to check their internet. auth-js reports
 * these as `AuthRetryableFetchError` with the HTTP status; a raw HTML error page must
 * never reach the screen either.
 */
export const NETWORK_FAILURE_MESSAGE =
  "Could not reach VyomQuant. Check your internet connection and try again.";

export const SERVICE_UNAVAILABLE_MESSAGE =
  "VyomQuant sign-in is temporarily unavailable on our side. Your account is safe — " +
  "please try again in a few minutes.";

const GATEWAY_STATUSES = new Set([500, 502, 503, 504, 520, 521, 522, 523, 524, 525, 526, 530]);

export function isServiceUnavailable(err) {
  if (!err) return false;
  if (GATEWAY_STATUSES.has(Number(err.status))) return true;
  const msg = String(err.message || "");
  return /<!doctype html|<html|error code 52\d|connection timed out|bad gateway|service unavailable|gateway time-?out/i.test(
    msg,
  );
}

export function isNetworkFailure(err) {
  if (!err) return false;
  if (isServiceUnavailable(err)) return true;
  if (["AuthRetryableFetchError", "TimeoutError", "AbortError"].includes(err.name)) return true;
  if (err.status === 0) return true;
  return /failed to fetch|timed out|networkerror|load failed|network request failed/i.test(
    err.message || "",
  );
}

/** The message for a failure that is not the trader's fault, or null for any other. */
export function outageMessage(err) {
  if (isServiceUnavailable(err)) return SERVICE_UNAVAILABLE_MESSAGE;
  if (isNetworkFailure(err)) return NETWORK_FAILURE_MESSAGE;
  return null;
}
