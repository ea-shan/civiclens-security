export class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

let onSignedOut = () => {};
export const whenSignedOut = (handler) => { onSignedOut = handler; };

export async function api(path, { method = "GET", body, jpeg } = {}) {
  let response;
  try {
    response = await fetch(`/api${path}`, {
      method,
      headers: jpeg ? { "content-type": "image/jpeg" } : body ? { "content-type": "application/json" } : {},
      body: jpeg || (body ? JSON.stringify(body) : undefined)
    });
  } catch {
    throw new ApiError("Cannot reach the CivicLens server", 0);
  }
  const data = await response.json().catch(() => ({}));
  if (response.status === 401 && path !== "/login") onSignedOut();
  if (!response.ok) throw new ApiError(data.error || `The server answered ${response.status}`, response.status);
  return data;
}

export const settings = {
  read(key, fallback) {
    try {
      const saved = localStorage.getItem(`civiclens.${key}`);
      return saved === null ? fallback : JSON.parse(saved);
    } catch {
      return fallback;
    }
  },
  write(key, value) {
    try {
      localStorage.setItem(`civiclens.${key}`, JSON.stringify(value));
    } catch {
      // Private windows can refuse storage. The setting still holds until the page closes.
    }
  }
};
