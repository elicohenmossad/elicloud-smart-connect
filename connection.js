/** Cross-origin health probes used by the Smart Connect page. */
export const ProbeState = Object.freeze({
  HEALTHY: "healthy",
  TIMEOUT: "timeout",
  UNVERIFIABLE: "unverifiable",
  UNHEALTHY: "unhealthy",
  MAINTENANCE: "maintenance",
  UPGRADE_REQUIRED: "upgrade-required",
  HTTP_ERROR: "http-error",
  INVALID_RESPONSE: "invalid-response",
  CANCELLED: "cancelled",
  SKIPPED: "skipped"
});

/** Largest status.php body we are willing to read. A real one is ~150 bytes. */
export const MAX_STATUS_BYTES = 4096;

export function makeStatusUrl(endpoint) {
  return new URL("/status.php", endpoint).toString();
}

/** Automatic routing only accepts plain HTTPS origins, never credentials or paths. */
export function isTrustedGatewayUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password &&
      url.pathname === "/" && !url.search && !url.hash;
  } catch {
    return false;
  }
}

/**
 * Maps a parsed status.php document to a probe state. Anything that is not the
 * documented shape is INVALID_RESPONSE rather than silently "unhealthy".
 */
export function classifyStatus(status) {
  if (!status || typeof status !== "object" || Array.isArray(status)) return ProbeState.INVALID_RESPONSE;
  const { installed, maintenance, needsDbUpgrade } = status;
  if ([installed, maintenance, needsDbUpgrade].some((value) => typeof value !== "boolean")) {
    return ProbeState.INVALID_RESPONSE;
  }
  if (maintenance) return ProbeState.MAINTENANCE;
  if (needsDbUpgrade) return ProbeState.UPGRADE_REQUIRED;
  if (!installed) return ProbeState.UNHEALTHY;
  return ProbeState.HEALTHY;
}

export function isHealthyNextcloudStatus(status) {
  return classifyStatus(status) === ProbeState.HEALTHY;
}

/** Healthy only. Lower latency wins; ties keep registry order. */
export function selectFastestGateway(results) {
  return results
    .map((result, index) => ({ result, index }))
    .filter(({ result }) => result.state === ProbeState.HEALTHY)
    .sort((left, right) => left.result.latency - right.result.latency || left.index - right.index)[0]?.result ?? null;
}

async function readBoundedText(response, maxBytes) {
  const declared = Number(response.headers?.get?.("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) throw new RangeError("response too large");

  if (!response.body?.getReader) {
    const text = await response.text();
    if (text.length > maxBytes) throw new RangeError("response too large");
    return text;
  }

  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      reader.cancel().catch(() => {});
      throw new RangeError("response too large");
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return new TextDecoder().decode(bytes);
}

/**
 * Detailed phases are exposed cross-origin only when the gateway sends
 * Timing-Allow-Origin. Without it requestStart is 0, and the zeros are
 * "restricted", not "instant", so we report null instead of fake numbers.
 */
export function readResourceTiming(statusUrl, since) {
  try {
    const entries = performance.getEntriesByName(statusUrl, "resource");
    const entry = entries.filter((candidate) => candidate.startTime >= since - 1).pop();
    if (!entry || !(entry.requestStart > 0)) return null;
    const span = (from, to) => (from >= 0 && to >= from ? Math.round(to - from) : 0);
    return {
      dns: span(entry.domainLookupStart, entry.domainLookupEnd),
      connect: span(entry.connectStart, entry.connectEnd),
      tls: entry.secureConnectionStart > 0 ? span(entry.secureConnectionStart, entry.connectEnd) : 0,
      wait: span(entry.requestStart, entry.responseStart),
      transfer: span(entry.responseStart, entry.responseEnd)
    };
  } catch {
    return null;
  }
}

/**
 * A browser can verify a cross-origin endpoint only when its CORS policy permits
 * reading /status.php. A TypeError may also be DNS, TLS, offline, or captive Wi-Fi,
 * so it is deliberately reported as "unverifiable", never as "down".
 * Cancelled probes are never failures.
 */
export async function probeGateway(gateway, {
  fetchImpl = fetch,
  timeoutMs = 4000,
  maxBytes = MAX_STATUS_BYTES,
  signal
} = {}) {
  if (signal?.aborted) return { gateway, state: ProbeState.CANCELLED };

  const controller = new AbortController();
  let cancelled = false;
  const cancel = () => {
    cancelled = true;
    controller.abort();
  };
  signal?.addEventListener("abort", cancel, { once: true });
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  const statusUrl = makeStatusUrl(gateway.url);
  const startedAt = performance.now();

  try {
    const response = await fetchImpl(statusUrl, {
      method: "GET",
      cache: "no-store",
      credentials: "omit",
      mode: "cors",
      redirect: "error",
      referrerPolicy: "no-referrer",
      signal: controller.signal
    });

    if (response.url && new URL(response.url).origin !== new URL(statusUrl).origin) {
      return { gateway, state: ProbeState.INVALID_RESPONSE, reason: "Unexpected origin" };
    }
    if (!response.ok) {
      return { gateway, state: ProbeState.HTTP_ERROR, reason: "HTTP " + response.status };
    }
    const type = response.headers?.get?.("content-type");
    if (type && !/json|text\/plain/i.test(type)) {
      return { gateway, state: ProbeState.INVALID_RESPONSE, reason: "Unexpected content type" };
    }

    // Race the read against our own abort so a stalled or non-conforming body
    // stream can never leave the probe pending past its deadline.
    const aborted = new Promise((_, reject) => {
      controller.signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
    });
    aborted.catch(() => {});
    const text = await Promise.race([readBoundedText(response, maxBytes), aborted]);
    const status = JSON.parse(text);
    const state = classifyStatus(status);
    if (state !== ProbeState.HEALTHY) {
      return { gateway, state, reason: state === ProbeState.UNHEALTHY ? "Nextcloud is not installed" : undefined };
    }

    return {
      gateway,
      state,
      latency: Math.round(performance.now() - startedAt),
      timing: readResourceTiming(statusUrl, startedAt)
    };
  } catch (error) {
    if (cancelled) return { gateway, state: ProbeState.CANCELLED };
    if (controller.signal.aborted) return { gateway, state: ProbeState.TIMEOUT };
    if (error instanceof SyntaxError || error instanceof RangeError) {
      return { gateway, state: ProbeState.INVALID_RESPONSE, reason: "Unreadable status" };
    }
    return { gateway, state: ProbeState.UNVERIFIABLE, reason: error?.name };
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", cancel);
  }
}
