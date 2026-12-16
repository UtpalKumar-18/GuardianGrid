import React, { useEffect } from 'react';
import { MapContainer, TileLayer, Marker, Popup, useMap } from 'react-leaflet';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';

// Fix Leaflet default marker icon paths in Vite
delete L.Icon.Default.prototype._getIconUrl;
L.Icon.Default.mergeOptions({
  iconRetinaUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png',
  iconUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png',
  shadowUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png',
});

// Custom Emergency Red Icon
const emergencyIcon = new L.Icon({
  iconUrl: 'https://raw.githubusercontent.com/pointhi/leaflet-color-markers/master/img/marker-icon-red.png',
  shadowUrl: 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.7.1/images/marker-shadow.png',
  iconSize: [25, 41],
  iconAnchor: [12, 41],
  popupAnchor: [1, -34],
  shadowSize: [41, 41],
});

// Custom Responder Blue/Green Icon
const responderIcon = new L.Icon({
  iconUrl: 'https://raw.githubusercontent.com/pointhi/leaflet-color-markers/master/img/marker-icon-green.png',
  shadowUrl: 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.7.1/images/marker-shadow.png',
  iconSize: [25, 41],
  iconAnchor: [12, 41],
  popupAnchor: [1, -34],
  shadowSize: [41, 41],
});

function MapUpdater({ center }) {
  const map = useMap();
  useEffect(() => {
    if (center && center.length === 2) {
      map.setView(center, map.getZoom(), { animate: true });
    }
  }, [center, map]);
  return null;
}

export default function LeafletMap({
  location,
  responderLocation = null,
  title = 'Emergency Location',
  height = '350px',
  locationExpired = false,
}) {
  // Default coordinates (Bangalore / fallback) if location not available
  const hasCoordinates = location && location.coordinates && location.coordinates.length === 2;
  const hasResponderCoords =
    responderLocation && responderLocation.coordinates && responderLocation.coordinates.length === 2;

  const latitude = hasCoordinates ? location.coordinates[1] : hasResponderCoords ? responderLocation.coordinates[1] : 12.9716;
  const longitude = hasCoordinates ? location.coordinates[0] : hasResponderCoords ? responderLocation.coordinates[0] : 77.5946;

  const position = [latitude, longitude];
  const responderPos = hasResponderCoords
    ? [responderLocation.coordinates[1], responderLocation.coordinates[0]]
    : null;

  return (
    <div className="relative z-0 isolate rounded-2xl overflow-hidden border border-slate-800 shadow-xl" style={{ height }}>
      <MapContainer
        center={position}
        zoom={15}
        scrollWheelZoom={false}
        style={{ height: '100%', width: '100%', background: '#090d16' }}
      >
        <MapUpdater center={position} />
        <TileLayer
          attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
          url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
        />

        {hasCoordinates && (
          <Marker position={position} icon={emergencyIcon}>
            <Popup>
              <div className="text-xs font-semibold text-slate-900">
                🚨 {title} <br />
                <span className="font-mono text-[10px]">
                  {latitude.toFixed(4)}, {longitude.toFixed(4)}
                </span>
              </div>
            </Popup>
          </Marker>
        )}

        {responderPos && (
          <Marker position={responderPos} icon={responderIcon}>
            <Popup>
              <div className="text-xs font-semibold text-slate-900">
                🚗 Assigned Responder <br />
                <span className="font-mono text-[10px]">
                  {responderPos[0].toFixed(4)}, {responderPos[1].toFixed(4)}
                </span>
              </div>
            </Popup>
          </Marker>
        )}
      </MapContainer>

      {!hasCoordinates && !hasResponderCoords && (
        <div className="absolute inset-0 bg-slate-950/70 backdrop-blur-sm z-[1000] flex items-center justify-center p-4 text-center">
          <div className="bg-slate-900 border border-slate-800 p-4 rounded-xl text-slate-300 text-xs">
            {locationExpired ? (
              <>
                🔒 Live Location Access Expired <br />
                <span className="text-slate-500 mt-1 block">
                  Per the Privacy Model (§18), live location sharing ended when this incident closed.
                </span>
              </>
            ) : (
              <>
                ⚠️ Geolocation Unavailable or Permission Denied <br />
                <span className="text-slate-500 mt-1 block">
                  The emergency incident was created cleanly without precise map coordinates (AC-SOS-02).
                </span>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
