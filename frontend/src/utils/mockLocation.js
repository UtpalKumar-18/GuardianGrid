const STORAGE_KEY = 'guardiangrid_mock_location';

export const MOCK_LOCATION_PRESETS = [
  { label: 'Central Hub (Responders)', lat: 12.9718, lng: 77.5948 },
  { label: 'North Cluster (Far Away)', lat: 13.122, lng: 77.722 },
  { label: 'South-East Cluster (Far Away)', lat: 12.84, lng: 77.78 },
];

export const getMockLocation = () => {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      parsed.enabled &&
      typeof parsed.lat === 'number' &&
      typeof parsed.lng === 'number' &&
      !Number.isNaN(parsed.lat) &&
      !Number.isNaN(parsed.lng)
    ) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
};

export const setMockLocation = (config) => {
  try {
    if (!config || !config.enabled) {
      localStorage.removeItem(STORAGE_KEY);
    } else {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
    }
    window.dispatchEvent(new CustomEvent('guardiangrid:mock-location-changed'));
  } catch {
    // ignore storage errors
  }
};

/**
 * Returns { lat, lng } from mock location if enabled, otherwise from browser geolocation.
 */
export const getEffectivePosition = (options = { timeout: 4000 }) => {
  const mock = getMockLocation();
  if (mock) {
    return Promise.resolve({
      coords: { latitude: mock.lat, longitude: mock.lng },
      isMocked: true,
    });
  }
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(new Error('Geolocation not supported'));
      return;
    }
    navigator.geolocation.getCurrentPosition(resolve, reject, options);
  });
};
