/** Cross-origin connection probes used by the Smart Connect page. */
export const ProbeState = Object.freeze({
  HEALTHY: "healthy",
  TIMEOUT: "timeout",
  UNVERIFIABLE: "unverifiable",
  UNHEALTHY: "unhealthy",
  CANCELLED: "cancelled"
});

export function makeStatusUrl(endpoint) {
  return new URL("/status.php", endpoint).toString();
}

export function isHealthyNextcloudStatus(status) {
  return Boolean(
    status &&
    status.installed === true &&
    status.maintenance === false &&
    status.needsDbUpgrade === false
  );
}

export function selectFastestGateway(results) {
  return results
    .filter((result) => result.state === ProbeState.HEALTHY)
    .sort((left, right) => left.latency - right.latency)[0] ?? null;
}

/**
 * A browser can verify a cross-origin endpoint only when its CORS policy permits
 * reading /status.php. A TypeError may also be DNS, TLS, offline, or captive Wi-Fi,
 * so it is deliberately reported as "unverifiable", never as "down".
 */
export async function probeGateway(gateway, {
  fetchImpl = fetch,
  timeoutMs = 4000,
  signal
} = {}) {
  const controller = new AbortController();
  let cancelled = false;
  const cancel = () => {
    cancelled = true;
    controller.abort();
  };

  if (signal?.aborted) cancel();
  signal?.addEventListener("abort", cancel, { once: true });
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  const startedAt = performance.now();

  try {
    const response = await fetchImpl(makeStatusUrl(gateway.url), {
      method: "GET",
      cache: "no-store",
      credentials: "omit",
      mode: "cors",
      redirect: "error",
      signal: controller.signal
    });

    if (!response.ok) {
      return { gateway, state: ProbeState.UNHEALTHY, reason: "HTTP " + response.status };
    }

    const status = await response.json();
    if (!isHealthyNextcloudStatus(status)) {
      return { gateway, state: ProbeState.UNHEALTHY, reason: "Nextcloud is not ready" };
    }

    return {
      gateway,
      state: ProbeState.HEALTHY,
      latency: Math.round(performance.now() - startedAt)
    };
  } catch (error) {
    if (cancelled) return { gateway, state: ProbeState.CANCELLED };
    if (controller.signal.aborted) return { gateway, state: ProbeState.TIMEOUT };
    return { gateway, state: ProbeState.UNVERIFIABLE, reason: error?.name };
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", cancel);
  }
}
