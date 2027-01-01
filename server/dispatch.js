import { createHmac, randomUUID } from 'node:crypto';

/**
 * Hands an incident to an agency. A person always starts this; detections never do.
 *
 * A message leaves CivicLens only when DISPATCH_MODE=live and that agency has a webhook.
 * In every other case the dispatch is written to the incident log and marked as not sent.
 */
export async function dispatchIncident({ incident, agency, by, note, config, fetcher = fetch }) {
  const base = {
    id: randomUUID(),
    at: new Date().toISOString(),
    by,
    agency: agency.id,
    agencyName: agency.name,
    ...(note ? { note } : {})
  };
  if (!config.dispatchLive || !agency.webhook) {
    return { ...base, state: 'logged', detail: 'recorded in CivicLens only, no message sent' };
  }
  const body = JSON.stringify({
    id: base.id,
    sentAt: base.at,
    product: 'CivicLens by AgentiQ Technologies',
    agency: agency.id,
    requestedBy: by,
    note: note || '',
    incident: {
      ref: incident.ref,
      type: incident.type,
      title: incident.title,
      severity: incident.severity,
      confidence: incident.confidence,
      evidence: incident.evidence,
      // Only plates a person has checked leave CivicLens. A machine reading could name the wrong vehicle.
      vehicles: (incident.vehicles || []).filter((item) => item.status === 'checked').map(({ kind, plate, checkedBy }) => ({ kind, plate, checkedBy })),
      site: incident.siteName,
      position: incident.position,
      positionSource: incident.positionSource,
      mapUrl: `https://www.google.com/maps/search/?api=1&query=${incident.position.lat},${incident.position.lng}`,
      openedAt: incident.createdAt
    }
  });
  const headers = { 'content-type': 'application/json' };
  if (config.dispatchSecret) headers['x-civiclens-signature'] = `sha256=${createHmac('sha256', config.dispatchSecret).update(body).digest('hex')}`;
  try {
    const response = await fetcher(agency.webhook, { method: 'POST', headers, body, redirect: 'error', signal: AbortSignal.timeout(10000) });
    if (!response.ok) return { ...base, state: 'failed', detail: `the receiving system answered ${response.status}` };
    return { ...base, state: 'delivered', detail: 'accepted by the receiving system' };
  } catch (error) {
    console.error(`[Dispatch] ${agency.id} webhook failed:`, error.message);
    return { ...base, state: 'failed', detail: 'the receiving system could not be reached' };
  }
}
