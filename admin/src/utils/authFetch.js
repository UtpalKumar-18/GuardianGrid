let refreshPromise = null;

const refreshSession = async () => {
  if (!refreshPromise) {
    refreshPromise = fetch('/api/auth/refresh', {
      method: 'POST',
      credentials: 'include',
    })
      .then((res) => res.ok)
      .catch(() => false)
      .finally(() => {
        refreshPromise = null;
      });
  }
  return refreshPromise;
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const TRANSIENT_STATUSES = new Set([502, 503, 504]);

export const authFetch = async (url, options = {}) => {
  const reqOpts = { credentials: 'include', ...options };
  let res = await fetch(url, reqOpts);

  if (res.status === 401 && !String(url).includes('/api/auth/')) {
    const refreshed = await refreshSession();
    if (refreshed) {
      res = await fetch(url, reqOpts);
    }
  }

  return res;
};

export const fetchMeWithRetry = async () => {
  const delays = [0, 500, 1500];
  let lastError = null;

  for (let i = 0; i < delays.length; i++) {
    if (delays[i] > 0) await sleep(delays[i]);
    try {
      const res = await authFetch('/api/users/me', {
        headers: { 'Content-Type': 'application/json' },
      });
      if (!TRANSIENT_STATUSES.has(res.status)) {
        return res;
      }
    } catch (err) {
      lastError = err;
    }
  }

  if (lastError) throw lastError;
  return new Response(null, { status: 503 });
};
