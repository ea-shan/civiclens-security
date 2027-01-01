const word = (value) => (typeof value === 'string' && /^\w{1,60}$/.test(value) ? value : '');

/**
 * Turns a failed stream start into something an operator can act on.
 * Roboflow's own message can carry the key or a camera address, so only its status, error type and step names get out.
 * retry: 'same' when trying again can work, 'lighter' when a smaller workflow can, null when neither can.
 */
export function startFailure(error) {
  const status = Number(error?.statusCode || String(error?.message || error).match(/\((\d{3})\)/)?.[1]) || 0;
  const steps = Array.isArray(error?.errorData?.blocks_errors) ? error.errorData.blocks_errors.map((item) => word(item?.block_id)).filter(Boolean).slice(0, 3) : [];
  const detail = [status && `error ${status}`, word(error?.errorData?.error_type), steps.length && `step ${steps.join(', ')}`].filter(Boolean).join(', ');
  const fail = (reason, retry) => ({ error: detail ? `${reason} (${detail})` : reason, retry });
  if (status === 401 || status === 403) return fail('Roboflow rejected the API key', null);
  if (status === 402) return fail('The Roboflow account is out of credits', null);
  if (status === 429) return fail('The Roboflow plan or rate limit was reached', null);
  if (status === 410 || status === 501) return fail('Roboflow no longer offers this streaming service', null);
  if (!status) return fail('The server could not reach Roboflow', 'same');
  if ([408, 503, 504].includes(status)) return fail('Roboflow was too slow to start the stream', 'same');
  return fail('Roboflow could not start the stream', 'lighter');
}
