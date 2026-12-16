import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';

const STATUS_BADGE = {
  ALERTS_SENT: 'bg-amber-500/20 text-amber-300 border-amber-500/40',
  RESPONDER_SEARCHING: 'bg-orange-500/20 text-orange-300 border-orange-500/40',
  ESCALATED: 'bg-red-500/20 text-red-300 border-red-500/40',
  RESPONDER_ASSIGNED: 'bg-blue-500/20 text-blue-300 border-blue-500/40',
  EN_ROUTE: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/40',
  RESPONDER_REACHED: 'bg-cyan-500/20 text-cyan-300 border-cyan-500/40',
  RESOLVED: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40',
  CANCELLED: 'bg-slate-600/30 text-slate-300 border-slate-500/40',
  EXPIRED: 'bg-slate-600/30 text-slate-300 border-slate-500/40',
};

export default function MagicRespond() {
  const { token } = useParams();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [actionBusy, setActionBusy] = useState(false);
  const [sharingLocation, setSharingLocation] = useState(false);
  const [locationMsg, setLocationMsg] = useState('');
  const watchIdRef = useRef(null);

  const fetchIncident = useCallback(async () => {
    try {
      const res = await fetch(`/api/incidents/magic/${token}`);
      const json = await res.json();
      if (!res.ok) {
        setError(json.error?.message || 'Unable to load magic link.');
        setData(null);
      } else {
        setData(json);
        setError('');
      }
    } catch {
      setError('Network error while loading incident.');
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    fetchIncident();
    const timer = setInterval(fetchIncident, 5000);
    return () => clearInterval(timer);
  }, [fetchIncident]);

  useEffect(() => {
    return () => {
      if (watchIdRef.current !== null && navigator.geolocation) {
        navigator.geolocation.clearWatch(watchIdRef.current);
      }
    };
  }, []);

  const handleAccept = async () => {
    setActionBusy(true);
    setError('');
    try {
      const res = await fetch(`/api/incidents/magic/${token}/accept`, {
        method: 'POST',
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error?.message || 'Failed to accept incident.');
      } else {
        setData(json);
      }
    } catch {
      setError('Network error while accepting incident.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleStatusUpdate = async (action) => {
    setActionBusy(true);
    setError('');
    try {
      const res = await fetch(`/api/incidents/magic/${token}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error?.message || 'Failed to update status.');
      } else {
        setData(json);
      }
    } catch {
      setError('Network error while updating status.');
    } finally {
      setActionBusy(false);
    }
  };

  const toggleLocationSharing = () => {
    if (sharingLocation) {
      if (watchIdRef.current !== null && navigator.geolocation) {
        navigator.geolocation.clearWatch(watchIdRef.current);
        watchIdRef.current = null;
      }
      setSharingLocation(false);
      setLocationMsg('Live location sharing stopped.');
      return;
    }

    if (!navigator.geolocation) {
      setLocationMsg('Geolocation is not supported by your browser.');
      return;
    }

    setSharingLocation(true);
    setLocationMsg('Sharing live location...');
    watchIdRef.current = navigator.geolocation.watchPosition(
      async (pos) => {
        try {
          await fetch(`/api/incidents/magic/${token}/location`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              latitude: pos.coords.latitude,
              longitude: pos.coords.longitude,
            }),
          });
          setLocationMsg(
            `Last sent: ${pos.coords.latitude.toFixed(5)}, ${pos.coords.longitude.toFixed(5)}`
          );
        } catch {
          setLocationMsg('Failed to send location update.');
        }
      },
      () => {
        setLocationMsg('Location permission denied.');
        setSharingLocation(false);
      },
      { enableHighAccuracy: true, maximumAge: 5000 }
    );
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-950 text-slate-200 flex items-center justify-center p-6">
        <p className="text-slate-400">Loading emergency alert...</p>
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="min-h-screen bg-slate-950 text-slate-200 flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-slate-900 border border-red-500/30 rounded-xl p-6 text-center space-y-3">
          <h1 className="text-xl font-bold text-red-400">Magic Link Unavailable</h1>
          <p className="text-sm text-slate-300">{error}</p>
        </div>
      </div>
    );
  }

  const { incident, contact, permissions } = data;
  const coords = incident.location?.coordinates;
  const hasCoords = incident.locationAvailable && Array.isArray(coords) && coords.length === 2;
  const mapUrl = hasCoords
    ? `https://www.openstreetmap.org/?mlat=${coords[1]}&mlon=${coords[0]}#map=16/${coords[1]}/${coords[0]}`
    : null;

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 p-4 md:p-8 flex justify-center">
      <div className="max-w-xl w-full space-y-6">
        <div className="bg-slate-900 border border-slate-800 rounded-xl p-6 space-y-4">
          <div className="flex items-start justify-between gap-4">
            <div>
              <p className="text-xs uppercase tracking-wider text-slate-400">
                GuardianGrid Trusted Contact Link
              </p>
              <h1 className="text-2xl font-bold mt-1">
                SOS from {incident.victimName}
              </h1>
              <p className="text-sm text-slate-400 mt-1">
                Responding as <span className="text-slate-200 font-medium">{contact.name}</span>
                {contact.relationship ? ` (${contact.relationship})` : ''} — incident-scoped access only (not a verified responder).
              </p>
            </div>
            <span
              className={`px-3 py-1 rounded-full text-xs font-semibold border whitespace-nowrap ${
                STATUS_BADGE[incident.status] || 'bg-slate-800 text-slate-300 border-slate-700'
              }`}
            >
              {incident.status}
            </span>
          </div>

          {error && (
            <div className="bg-red-500/10 border border-red-500/30 text-red-300 text-sm rounded-lg p-3">
              {error}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm bg-slate-950/60 p-4 rounded-lg border border-slate-800/80">
            <div>
              <span className="text-slate-400 block text-xs">Category</span>
              <span className="font-medium">{incident.category}</span>
            </div>
            <div>
              <span className="text-slate-400 block text-xs">Triggered</span>
              <span className="font-medium">
                {new Date(incident.createdAt).toLocaleString()}
              </span>
            </div>
            {incident.description && (
              <div className="sm:col-span-2">
                <span className="text-slate-400 block text-xs">Details</span>
                <span>{incident.description}</span>
              </div>
            )}
            <div className="sm:col-span-2">
              <span className="text-slate-400 block text-xs">Location</span>
              {hasCoords ? (
                <a
                  href={mapUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="text-blue-400 hover:underline font-medium"
                >
                  {coords[1].toFixed(5)}, {coords[0].toFixed(5)} (Open in OpenStreetMap)
                </a>
              ) : (
                <span className="text-slate-400">Location unavailable</span>
              )}
            </div>
          </div>

          {permissions.isTerminal && (
            <div className="bg-slate-800/70 border border-slate-700 rounded-lg p-4 text-sm text-slate-300">
              This incident is closed (<strong>{incident.status}</strong>).
            </div>
          )}

          {permissions.claimedByOther && !permissions.isTerminal && (
            <div className="bg-blue-500/10 border border-blue-500/30 rounded-lg p-4 text-sm text-blue-200">
              Already claimed by <strong>{incident.claimedByName}</strong>. This view is read-only.
            </div>
          )}

          {permissions.canAccept && (
            <button
              onClick={handleAccept}
              disabled={actionBusy}
              className="w-full py-3 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 font-semibold text-white transition"
            >
              {actionBusy ? 'Claiming...' : "I'm Responding"}
            </button>
          )}

          {permissions.claimedByThisContact && !permissions.isTerminal && (
            <div className="space-y-3 pt-2">
              <div className="flex flex-wrap gap-2">
                {incident.status === 'RESPONDER_ASSIGNED' && (
                  <>
                    <button
                      onClick={() => handleStatusUpdate('en_route')}
                      disabled={actionBusy}
                      className="flex-1 py-2.5 px-4 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 font-medium text-white"
                    >
                      Mark En Route
                    </button>
                    <button
                      onClick={() => handleStatusUpdate('abandon')}
                      disabled={actionBusy}
                      className="py-2.5 px-4 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-slate-300 text-sm"
                    >
                      Release Incident
                    </button>
                  </>
                )}
                {incident.status === 'EN_ROUTE' && (
                  <button
                    onClick={() => handleStatusUpdate('reached')}
                    disabled={actionBusy}
                    className="flex-1 py-2.5 px-4 rounded-lg bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 font-medium text-white"
                  >
                    Mark Arrived
                  </button>
                )}
                {incident.status === 'RESPONDER_REACHED' && (
                  <button
                    onClick={() => handleStatusUpdate('resolve')}
                    disabled={actionBusy}
                    className="flex-1 py-2.5 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 font-medium text-white"
                  >
                    Mark Resolved
                  </button>
                )}
              </div>

              <div className="flex items-center justify-between gap-3 pt-2 border-t border-slate-800">
                <span className="text-xs text-slate-400">
                  {locationMsg || 'Optionally share your live location with the victim'}
                </span>
                <button
                  onClick={toggleLocationSharing}
                  className={`py-1.5 px-3 rounded-lg text-xs font-medium ${
                    sharingLocation
                      ? 'bg-red-600/80 hover:bg-red-500 text-white'
                      : 'bg-slate-800 hover:bg-slate-700 text-slate-200'
                  }`}
                >
                  {sharingLocation ? 'Stop Sharing' : 'Share Live Location'}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
