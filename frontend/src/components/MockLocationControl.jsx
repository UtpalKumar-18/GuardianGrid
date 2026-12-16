import React, { useState, useEffect } from 'react';
import { MapPin, Navigation } from 'lucide-react';
import { MapContainer, TileLayer, Marker, useMapEvents, useMap } from 'react-leaflet';
import L from 'leaflet';
import {
  getMockLocation,
  setMockLocation,
  MOCK_LOCATION_PRESETS,
} from '../utils/mockLocation';

const mockPinIcon = L.divIcon({
  className: '',
  html: '<div style="width:16px;height:16px;border-radius:50%;background:#f59e0b;border:2px solid #fff;box-shadow:0 0 8px rgba(245,158,11,0.8);"></div>',
  iconSize: [16, 16],
  iconAnchor: [8, 8],
});

function MapClickHandler({ onSelect }) {
  useMapEvents({
    click(e) {
      onSelect(e.latlng.lat, e.latlng.lng);
    },
  });
  return null;
}

function MapRecenter({ lat, lng }) {
  const map = useMap();
  useEffect(() => {
    if (!Number.isNaN(lat) && !Number.isNaN(lng)) {
      map.setView([lat, lng], map.getZoom());
    }
  }, [lat, lng, map]);
  return null;
}

export default function MockLocationControl() {
  const [open, setOpen] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [lat, setLat] = useState('13.1220');
  const [lng, setLng] = useState('77.7220');

  useEffect(() => {
    const sync = () => {
      const current = getMockLocation();
      if (current) {
        setEnabled(true);
        setLat(String(current.lat));
        setLng(String(current.lng));
      } else {
        setEnabled(false);
      }
    };
    sync();
    const openPicker = () => setOpen(true);
    window.addEventListener('guardiangrid:mock-location-changed', sync);
    window.addEventListener('guardiangrid:open-mock-location', openPicker);
    return () => {
      window.removeEventListener('guardiangrid:mock-location-changed', sync);
      window.removeEventListener('guardiangrid:open-mock-location', openPicker);
    };
  }, []);

  const applyMock = (nextEnabled, nextLat = lat, nextLng = lng) => {
    const parsedLat = parseFloat(nextLat);
    const parsedLng = parseFloat(nextLng);
    if (nextEnabled && (Number.isNaN(parsedLat) || Number.isNaN(parsedLng))) return;
    setEnabled(nextEnabled);
    setMockLocation(
      nextEnabled ? { enabled: true, lat: parsedLat, lng: parsedLng } : { enabled: false }
    );
  };

  const numLat = parseFloat(lat) || 12.9718;
  const numLng = parseFloat(lng) || 77.5948;

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
          enabled
            ? 'border-amber-500/40 bg-amber-500/15 text-amber-300'
            : 'border-slate-700 bg-slate-800/80 text-slate-300 hover:bg-slate-800'
        }`}
        title="Mock GPS location for demo/testing"
      >
        <MapPin className="h-3.5 w-3.5" />
        <span>{enabled ? `Mock: ${numLat.toFixed(3)}, ${numLng.toFixed(3)}` : 'Mock GPS'}</span>
      </button>

      {open && (
        <div className="absolute right-0 z-50 mt-2 w-80 sm:w-96 rounded-xl border border-slate-700 bg-slate-900 p-3.5 shadow-2xl">
          <div className="mb-2.5 flex items-center justify-between">
            <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-100">
              <Navigation className="h-3.5 w-3.5 text-amber-400" />
              Mock Location (Click Map or Preset)
            </span>
            <label className="flex cursor-pointer items-center gap-1.5 text-xs text-slate-300">
              <input
                type="checkbox"
                checked={enabled}
                onChange={(e) => applyMock(e.target.checked)}
                className="h-3.5 w-3.5 accent-amber-500"
              />
              Active
            </label>
          </div>

          <div className="relative z-0 isolate mb-2.5 h-44 w-full overflow-hidden rounded-lg border border-slate-700">
            <MapContainer
              center={[numLat, numLng]}
              zoom={11}
              style={{ height: '100%', width: '100%' }}
            >
              <TileLayer
                url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
                attribution="&copy; OpenStreetMap"
              />
              <MapClickHandler
                onSelect={(clickedLat, clickedLng) => {
                  const fLat = clickedLat.toFixed(5);
                  const fLng = clickedLng.toFixed(5);
                  setLat(fLat);
                  setLng(fLng);
                  applyMock(true, fLat, fLng);
                }}
              />
              <MapRecenter lat={numLat} lng={numLng} />
              <Marker position={[numLat, numLng]} icon={mockPinIcon} />
            </MapContainer>
          </div>

          <div className="mb-2.5 space-y-1">
            <p className="text-[11px] font-medium text-slate-400">Quick Presets</p>
            <div className="flex flex-col gap-1">
              {MOCK_LOCATION_PRESETS.map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => {
                    setLat(String(preset.lat));
                    setLng(String(preset.lng));
                    applyMock(true, preset.lat, preset.lng);
                  }}
                  className="rounded-lg border border-slate-800 bg-slate-800/60 px-2.5 py-1.5 text-left text-xs text-slate-200 hover:border-amber-500/40 hover:bg-slate-800"
                >
                  {preset.label}
                  <span className="ml-1 text-[10px] text-slate-400">
                    ({preset.lat}, {preset.lng})
                  </span>
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="mb-1 block text-[10px] text-slate-400">Latitude</label>
              <input
                type="number"
                step="0.0001"
                value={lat}
                onChange={(e) => setLat(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100 focus:border-amber-500 focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-[10px] text-slate-400">Longitude</label>
              <input
                type="number"
                step="0.0001"
                value={lng}
                onChange={(e) => setLng(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100 focus:border-amber-500 focus:outline-none"
              />
            </div>
          </div>

          <div className="mt-2.5 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="rounded-lg px-2.5 py-1 text-xs text-slate-400 hover:text-slate-200"
            >
              Close
            </button>
            <button
              type="button"
              onClick={() => {
                applyMock(true);
                setOpen(false);
              }}
              className="rounded-lg bg-amber-500 px-3 py-1 text-xs font-semibold text-slate-950 hover:bg-amber-400"
            >
              Apply
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
