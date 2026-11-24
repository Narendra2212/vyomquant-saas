/**
 * AUTH-TIMEOUT-01: a request that never reached Supabase (no network, a stalled proxy, the
 * 30-second deadline in `supabase.js`) is not a wrong password and must not read like one.
 * auth-js reports these as `AuthRetryableFetchError` with status 0.
 */
export const NETWORK_FAILURE_MESSAGE =
  "Could not reach VyomQuant. Check your internet connection and try again.";

export function isNetworkFailure(err) {
  if (!err) return false;
  if (["AuthRetryableFetchError", "TimeoutError", "AbortError"].includes(err.name)) return true;
  if (err.status === 0) return true;
  return /failed to fetch|timed out|networkerror|load failed|network request failed/i.test(
    err.message || "",
  );
}
