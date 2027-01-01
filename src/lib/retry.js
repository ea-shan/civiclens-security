/** What the CivicLens server said about a failed start. The SDK puts the reply's text at the end of its message. */
export function serverReply(error) {
  const [, status, body] = String(error?.message || error).match(/Proxy request failed \((\d{3})\): ([\s\S]*)$/) || [];
  if (!status) return null;
  try {
    return JSON.parse(body);
  } catch {
    // Not from CivicLens: the host in front of it gave up waiting.
    return { retry: [502, 503, 504].includes(Number(status)) ? "same" : null };
  }
}

/**
 * Starts a stream. A slow Roboflow gets a second try, then number plates and the zoom are dropped:
 * a camera without plates is better than no camera.
 */
export async function startWithRetries(request, connect, { current = () => true, onRetry } = {}) {
  const canShrink = !request.custom && request.mode === "traffic" && request.zoom !== false && (request.readPlates || request.profile !== "fast");
  const light = { ...request, readPlates: false, zoom: false };
  let next = request;
  for (let tries = 1; ; tries += 1) {
    try {
      return await connect(next);
    } catch (error) {
      const retry = serverReply(error)?.retry;
      if (!retry || !current() || next === light) throw error;
      if (retry === "same" && tries === 1) next = request;
      else if (canShrink) next = light;
      else throw error;
      onRetry?.(next, error);
    }
  }
}
