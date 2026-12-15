import React from 'react';
import { MapContainer, TileLayer, CircleMarker, Popup } from 'react-leaflet';
import 'leaflet/dist/leaflet.css';

export default function AnalyticsMap({ heatmap, hotspots }) {
  const cells = heatmap?.cells || [];
  const hotspotIds = new Set((hotspots?.hotspots || []).map((h) => h.cellId));
  const hotspotMap = new Map((hotspots?.hotspots || []).map((h) => [h.cellId, h]));

  const defaultCenter = cells.length > 0 ? [cells[0].centerLat, cells[0].centerLng] : [12.9716, 77.5946];

  return (
    <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-base font-bold text-slate-100">
          Geospatial Privacy-Preserving Heatmap &amp; Hotspots
        </h3>
        <div className="flex items-center gap-4 text-xs text-slate-400">
          <span className="flex items-center gap-1.5">
            <span className="w-3 h-3 rounded-full bg-cyan-400 inline-block" />
            Qualifying Cell (k &ge; {heatmap?.minCellCount || 3})
          </span>
          <span className="flex items-center gap-1.5">
            <span className="w-3 h-3 rounded-full bg-amber-500 inline-block" />
            Statistical Hotspot (z &ge; {hotspots?.zThreshold || 1.5})
          </span>
        </div>
      </div>

      <div className="rounded-2xl overflow-hidden border border-slate-800 h-[260px] sm:h-[360px]">
        <MapContainer
          center={defaultCenter}
          zoom={12}
          scrollWheelZoom={false}
          style={{ height: '100%', width: '100%', background: '#090d16' }}
        >
          <TileLayer
            attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
            url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
          />

          {cells.map((cell) => {
            const isHotspot = hotspotIds.has(cell.cellId);
            const hs = hotspotMap.get(cell.cellId);
            const radius = Math.min(30, 10 + cell.count * 2);

            return (
              <CircleMarker
                key={cell.cellId}
                center={[cell.centerLat, cell.centerLng]}
                radius={radius}
                pathOptions={{
                  color: isHotspot ? '#f59e0b' : '#22d3ee',
                  fillColor: isHotspot ? '#ef4444' : '#06b6d4',
                  fillOpacity: isHotspot ? 0.55 : 0.35,
                  weight: isHotspot ? 3 : 2,
                }}
              >
                <Popup>
                  <div className="text-xs text-slate-900 space-y-1">
                    <div className="font-bold">
                      {isHotspot ? '🔥 Statistical Hotspot' : '📍 Aggregated Grid Cell'}
                    </div>
                    <div>
                      <strong>{cell.count}</strong> incidents • Top: {cell.topCategory}
                    </div>
                    <div>Peak UTC hour: {cell.peakHourUtc}:00</div>
                    {isHotspot && hs && <div>Z-score: {hs.zScore}</div>}
                    <div className="font-mono text-[10px] text-slate-600">
                      Quantized: ({cell.centerLat}, {cell.centerLng})
                    </div>
                  </div>
                </Popup>
              </CircleMarker>
            );
          })}
        </MapContainer>
      </div>
    </div>
  );
}
