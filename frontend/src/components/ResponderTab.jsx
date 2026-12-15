import React, { useState, useEffect, useCallback } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  Shield, ShieldAlert, CheckCircle2, Clock, AlertCircle, Phone,
  Building, Send, MapPin, Radio, Power, Navigation, UserCheck,
  Loader2, RefreshCw, Activity, ChevronRight, Bell, XCircle,
} from 'lucide-react';
import { acquireSocket, releaseSocket } from '../utils/socket';
import { getEffectivePosition } from '../utils/mockLocation';

// ─────────────────────────────────────────────────────────────────────────────
// Status badge helper
// ─────────────────────────────────────────────────────────────────────────────
const StatusBadge = ({ status }) => {
  const map = {
    RESPONDER_ASSIGNED: { label: 'ASSIGNED', cls: 'bg-cyan-500/20 text-cyan-300 border-cyan-500/40' },
    EN_ROUTE: { label: 'EN ROUTE 🚗', cls: 'bg-amber-500/20 text-amber-300 border-amber-500/40 animate-pulse' },
    RESPONDER_REACHED: { label: 'ON SCENE 📍', cls: 'bg-purple-500/20 text-purple-300 border-purple-500/40 animate-pulse' },
    RESOLVED: { label: 'RESOLVED ✓', cls: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40' },
  };
  const cfg = map[status] || { label: status, cls: 'bg-slate-700 text-slate-300 border-slate-600' };
  return (
    <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-bold border uppercase tracking-wider ${cfg.cls}`}>
      {cfg.label}
    </span>
  );
};

// ─────────────────────────────────────────────────────────────────────────────
// Active Assignment Card
// ─────────────────────────────────────────────────────────────────────────────
function AssignmentCard({ incident, onAction, actionLoading }) {
  const { _id, status, category, userId, locationAvailable, createdAt } = incident;
  const victimName = userId?.name || 'Unknown Victim';
  const shortId = _id.slice(-6).toUpperCase();

  const nextAction = {
    RESPONDER_ASSIGNED: { label: 'Mark EN ROUTE 🚗', action: 'en-route', color: 'from-amber-500 to-orange-600 hover:from-amber-400 hover:to-orange-500 shadow-amber-500/30' },
    EN_ROUTE: { label: 'Mark REACHED 📍', action: 'reached', color: 'from-purple-600 to-violet-700 hover:from-purple-500 hover:to-violet-600 shadow-purple-500/30' },
    RESPONDER_REACHED: { label: 'Resolve Incident ✓', action: 'resolve', color: 'from-emerald-600 to-teal-700 hover:from-emerald-500 hover:to-teal-600 shadow-emerald-500/30' },
  }[status];

  const [resolveNote, setResolveNote] = useState('');
  const [showNoteInput, setShowNoteInput] = useState(false);
  const isLoading = actionLoading === _id;

  const categoryColors = {
    Medical: 'text-red-400',
    Accident: 'text-orange-400',
    Fire: 'text-amber-400',
    Harassment: 'text-pink-400',
    Theft: 'text-purple-400',
    'Personal Danger': 'text-red-400',
    Other: 'text-slate-400',
  };

  const handleAction = () => {
    if (status === 'RESPONDER_REACHED') {
      if (!showNoteInput) { setShowNoteInput(true); return; }
      onAction(_id, 'resolve', resolveNote);
    } else {
      onAction(_id, nextAction.action);
    }
  };

  return (
    <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 shadow-lg space-y-4 hover:border-slate-700 transition-colors">
      {/* Header */}
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <span className="text-xs font-mono text-slate-500">#{shortId}</span>
            <span className={`text-sm font-bold ${categoryColors[category] || 'text-slate-300'}`}>
              {category}
            </span>
          </div>
          <div className="text-sm text-slate-300 flex items-center gap-1.5">
            <UserCheck className="w-3.5 h-3.5 text-slate-500" />
            {victimName}
          </div>
        </div>
        <StatusBadge status={status} />
      </div>

      {/* Meta */}
      <div className="flex flex-wrap gap-3 text-xs text-slate-500">
        <span className="flex items-center gap-1">
          <MapPin className="w-3 h-3" />
          {locationAvailable ? '📍 GPS Available' : '⚠️ No GPS'}
        </span>
        <span className="flex items-center gap-1">
          <Clock className="w-3 h-3" />
          {new Date(createdAt).toLocaleTimeString()}
        </span>
      </div>

      {/* Resolve note input */}
      {showNoteInput && status === 'RESPONDER_REACHED' && (
        <div className="space-y-2">
          <label className="text-xs font-semibold text-slate-400 uppercase">Resolution Note (optional)</label>
          <textarea
            rows={2}
            value={resolveNote}
            onChange={(e) => setResolveNote(e.target.value)}
            placeholder="e.g. Victim assisted and safe, police notified..."
            className="w-full bg-slate-800 border border-slate-700 rounded-xl p-3 text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-emerald-500 resize-none"
          />
        </div>
      )}

      {/* Action button */}
      {nextAction && status !== 'RESOLVED' && (
        <button
          onClick={handleAction}
          disabled={isLoading}
          className={`w-full flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl bg-gradient-to-r ${nextAction.color} text-white font-bold text-sm transition-all shadow-lg disabled:opacity-50`}
        >
          {isLoading ? (
            <><Loader2 className="w-4 h-4 animate-spin" /> Updating...</>
          ) : (
            <>{nextAction.label}</>
          )}
        </button>
      )}

      {['RESPONDER_ASSIGNED', 'EN_ROUTE'].includes(status) && (
        <button
          onClick={() => onAction(_id, 'abandon', 'Responder unable to continue')}
          disabled={isLoading}
          className="w-full flex items-center justify-center gap-1.5 py-2 px-3 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-amber-300 text-xs font-semibold disabled:opacity-50"
        >
          <XCircle className="w-3.5 h-3.5" />
          Cancel / Abandon Response
        </button>
      )}

      {status === 'RESOLVED' && (
        <div className="flex items-center gap-2 text-xs text-emerald-400 font-semibold bg-emerald-500/10 border border-emerald-500/20 rounded-xl px-3 py-2">
          <CheckCircle2 className="w-4 h-4" />
          Incident resolved successfully
        </div>
      )}

      {/* View full details link */}
      <Link
        to={`/incident/${_id}`}
        className="flex items-center justify-center gap-1 text-xs text-slate-500 hover:text-cyan-400 transition-colors pt-1"
      >
        View full incident timeline <ChevronRight className="w-3 h-3" />
      </Link>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Main ResponderTab Component
// ─────────────────────────────────────────────────────────────────────────────
export default function ResponderTab() {
  const navigate = useNavigate();
  const [profile, setProfile] = useState(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  // Availability & Location State
  const [updatingAvail, setUpdatingAvail] = useState(false);
  const [locationStatus, setLocationStatus] = useState('');
  const [lastCoords, setLastCoords] = useState(null);

  // Application Form State
  const [phone, setPhone] = useState('');
  const [organization, setOrganization] = useState('');
  const [idProofType, setIdProofType] = useState('Government ID');
  const [notes, setNotes] = useState('');

  // Phase 6/7 — Incoming Alerts & Active Assignments
  const [incomingAlerts, setIncomingAlerts] = useState([]);
  const [alertsLoading, setAlertsLoading] = useState(false);
  const [acceptingId, setAcceptingId] = useState(null);
  const [assignments, setAssignments] = useState([]);
  const [assignmentsLoading, setAssignmentsLoading] = useState(false);
  const [actionLoading, setActionLoading] = useState(null);
  const [showResolved, setShowResolved] = useState(false);

  const fetchResponderStatus = async () => {
    try {
      setLoading(true);
      const res = await fetch('/api/responders/me');
      const data = await res.json();
      if (res.ok) {
        setProfile(data.responderProfile);
        if (data.responderProfile?.lastKnownLocation?.coordinates) {
          const [lng, lat] = data.responderProfile.lastKnownLocation.coordinates;
          setLastCoords({ latitude: lat, longitude: lng });
        }
      } else {
        setError(data.error?.message || 'Failed to check responder status');
      }
    } catch (err) {
      setError('Network error checking responder status');
    } finally {
      setLoading(false);
    }
  };

  const fetchAssignments = useCallback(async () => {
    try {
      setAssignmentsLoading(true);
      const res = await fetch(`/api/incidents/my-assignments${showResolved ? '?includeResolved=true' : ''}`);
      const data = await res.json();
      if (res.ok) setAssignments(data.incidents || []);
    } catch {
      // Silently fail assignment fetch
    } finally {
      setAssignmentsLoading(false);
    }
  }, [showResolved]);

  const fetchIncomingAlerts = useCallback(async () => {
    try {
      setAlertsLoading(true);
      const res = await fetch('/api/incidents/incoming-alerts');
      const data = await res.json();
      if (res.ok) setIncomingAlerts(data.alerts || []);
    } catch {
      // Non-fatal
    } finally {
      setAlertsLoading(false);
    }
  }, []);

  useEffect(() => { fetchResponderStatus(); }, []);
  useEffect(() => {
    if (profile?.verificationStatus === 'verified') {
      fetchAssignments();
      if (profile.availability === 'available') {
        fetchIncomingAlerts();
      } else {
        setIncomingAlerts([]);
      }
    }
  }, [profile, fetchAssignments, fetchIncomingAlerts]);

  // Auto-refresh responder location & nearby SOS alerts every 5s when available
  useEffect(() => {
    if (profile?.verificationStatus !== 'verified' || profile?.availability !== 'available') return;

    const syncLocationAndAlerts = async () => {
      try {
        const pos = await getEffectivePosition({ timeout: 4000 });
        const coords = { latitude: pos.coords.latitude, longitude: pos.coords.longitude };
        await fetch('/api/responders/me/location', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(coords),
        });
        setLastCoords(coords);
      } catch {
        // Non-fatal if GPS temporarily unavailable
      }
      fetchIncomingAlerts();
    };

    const intervalId = setInterval(syncLocationAndAlerts, 5000);
    window.addEventListener('guardiangrid:mock-location-changed', syncLocationAndAlerts);
    return () => {
      clearInterval(intervalId);
      window.removeEventListener('guardiangrid:mock-location-changed', syncLocationAndAlerts);
    };
  }, [profile?.verificationStatus, profile?.availability, fetchIncomingAlerts]);

  // Scoped Socket.io listener ONLY when responder is verified & available (PRD NFR-5 / §23)
  useEffect(() => {
    if (profile?.verificationStatus !== 'verified' || profile?.availability !== 'available') {
      return;
    }

    const socket = acquireSocket();
    const onConnect = () => {
      socket.emit('responder:listen');
      fetchIncomingAlerts();
    };
    const onAlert = (payload) => {
      fetchIncomingAlerts();
      if (typeof Notification !== 'undefined' && Notification.permission === 'granted' && payload?.category) {
        new Notification('GuardianGrid SOS Alert', {
          body: `${payload.category} emergency nearby (${payload.distance ?? '?'}m)`,
        });
      }
    };
    const onAlertClosed = () => {
      fetchIncomingAlerts();
    };

    if (socket.connected) onConnect();
    socket.on('connect', onConnect);
    socket.on('sos:alert', onAlert);
    socket.on('sos:escalated', onAlert);
    socket.on('sos:responder-accepted', onAlertClosed);
    socket.on('sos:cancelled', onAlertClosed);
    socket.on('sos:expired', onAlertClosed);

    return () => {
      socket.emit('responder:unlisten');
      socket.off('connect', onConnect);
      socket.off('sos:alert', onAlert);
      socket.off('sos:escalated', onAlert);
      socket.off('sos:responder-accepted', onAlertClosed);
      socket.off('sos:cancelled', onAlertClosed);
      socket.off('sos:expired', onAlertClosed);
      releaseSocket();
    };
  }, [profile?.verificationStatus, profile?.availability, fetchIncomingAlerts]);

  // "I'm Responding" atomic acceptance handler
  const handleAcceptIncident = async (incidentId) => {
    setAcceptingId(incidentId);
    setError('');
    setSuccess('');
    try {
      const res = await fetch(`/api/incidents/${incidentId}/accept`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error?.message || 'Failed to accept incident');

      setSuccess(data.message || 'You are now the primary responder!');
      await Promise.all([fetchAssignments(), fetchIncomingAlerts(), fetchResponderStatus()]);
      navigate(`/incident/${incidentId}`);
    } catch (err) {
      setError(err.message);
      fetchIncomingAlerts();
    } finally {
      setAcceptingId(null);
    }
  };

  // ── Phase 7 lifecycle action handler ──────────────────────────────────────
  const handleLifecycleAction = async (incidentId, action, noteOrReason = '') => {
    setActionLoading(incidentId);
    setError('');
    setSuccess('');
    try {
      const body =
        action === 'resolve'
          ? { resolutionNote: noteOrReason }
          : action === 'abandon'
          ? { reason: noteOrReason }
          : {};
      const res = await fetch(`/api/incidents/${incidentId}/${action}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error?.message || `Action "${action}" failed`);

      setSuccess(data.message);
      // Refresh assignments + profile (availability may have changed)
      await Promise.all([fetchAssignments(), fetchIncomingAlerts(), fetchResponderStatus()]);
    } catch (err) {
      setError(err.message);
    } finally {
      setActionLoading(null);
    }
  };

  // ── Application submit ────────────────────────────────────────────────────
  const handleSubmit = async (e) => {
    e.preventDefault();
    setSubmitting(true);
    setError('');
    setSuccess('');
    try {
      const res = await fetch('/api/responders/apply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone, organization, idProofType, notes }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error?.message || 'Responder application failed');
      setSuccess('Responder application submitted successfully! Admin verification pending.');
      setProfile(data.responderProfile);
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  // ── Availability switch ──────────────────────────────────────────────────
  const handleSetAvailability = async (newAvailability) => {
    try {
      setUpdatingAvail(true);
      setError('');
      setSuccess('');
      let locationPayload = null;
      if (newAvailability === 'available') {
        try {
          const position = await getEffectivePosition({ timeout: 5000 });
          locationPayload = { latitude: position.coords.latitude, longitude: position.coords.longitude };
          setLastCoords(locationPayload);
        } catch {
          setError('Location is required to go available. Please allow browser GPS or set your location using Mock GPS.');
          setUpdatingAvail(false);
          window.dispatchEvent(new CustomEvent('guardiangrid:open-mock-location'));
          return;
        }
      }
      const res = await fetch('/api/responders/me/availability', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ availability: newAvailability, location: locationPayload }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error?.message || 'Failed to update availability');
      setProfile(data.responderProfile);
      setSuccess(`Availability set to "${newAvailability.toUpperCase()}"`);
    } catch (err) {
      setError(err.message);
    } finally {
      setUpdatingAvail(false);
    }
  };

  // ── GPS ping ──────────────────────────────────────────────────────────────
  const handlePingLocation = async () => {
    setLocationStatus('Acquiring GPS fix...');
    try {
      const pos = await getEffectivePosition({ timeout: 5000 });
      const coords = { latitude: pos.coords.latitude, longitude: pos.coords.longitude };
      const res = await fetch('/api/responders/me/location', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(coords),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error?.message);
      setLastCoords(coords);
      setLocationStatus(pos.isMocked ? 'Mock GPS location updated' : 'GPS location updated successfully');
      setTimeout(() => setLocationStatus(''), 4000);
    } catch (err) {
      setError(err.message || 'GPS error');
      setLocationStatus('');
    }
  };

  if (loading) return <div className="text-center py-12 text-slate-500">Checking responder status...</div>;

  const activeCount = assignments.filter(i => i.status !== 'RESOLVED').length;
  const resolvedCount = assignments.filter(i => i.status === 'RESOLVED').length;

  return (
    <div className="space-y-6">
      {/* Alerts */}
      {error && (
        <div className="p-4 rounded-xl bg-red-500/10 border border-red-500/30 flex items-center gap-3 text-red-400 text-sm">
          <AlertCircle className="w-5 h-5 shrink-0" /><span>{error}</span>
        </div>
      )}
      {success && (
        <div className="p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/30 flex items-center gap-3 text-emerald-400 text-sm">
          <CheckCircle2 className="w-5 h-5 shrink-0" /><span>{success}</span>
        </div>
      )}

      {profile ? (
        <>
          {/* ─── Profile Card ────────────────────────────────────────────────── */}
          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6 shadow-lg space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-6 border-b border-slate-800">
              <div className="flex items-center gap-3">
                <div className="w-12 h-12 rounded-2xl bg-amber-500/10 border border-amber-500/20 flex items-center justify-center text-amber-400">
                  <Shield className="w-6 h-6" />
                </div>
                <div>
                  <h2 className="text-xl font-bold text-slate-100">Responder Profile & Controls</h2>
                  <p className="text-sm text-slate-400">GuardianGrid Community Responder Network</p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                {profile.verificationStatus === 'pending' && (
                  <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-amber-500/10 text-amber-400 border border-amber-500/30">
                    <Clock className="w-3.5 h-3.5" /> Pending Verification
                  </span>
                )}
                {profile.verificationStatus === 'verified' && (
                  <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-emerald-500/10 text-emerald-400 border border-emerald-500/30">
                    <CheckCircle2 className="w-3.5 h-3.5" /> Verified Responder
                  </span>
                )}
                {profile.verificationStatus === 'rejected' && (
                  <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-red-500/10 text-red-400 border border-red-500/30">
                    <AlertCircle className="w-3.5 h-3.5" /> Application Rejected
                  </span>
                )}
              </div>
            </div>

            {/* Stats grid */}
            <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
              <div className="p-4 rounded-xl bg-slate-800/60 border border-slate-700/60">
                <div className="text-xs uppercase font-semibold text-slate-400">Verification</div>
                <div className="text-lg font-bold text-slate-100 capitalize mt-1">{profile.verificationStatus}</div>
              </div>
              <div className="p-4 rounded-xl bg-slate-800/60 border border-slate-700/60">
                <div className="text-xs uppercase font-semibold text-slate-400">Availability</div>
                <div className={`text-lg font-bold capitalize mt-1 ${
                  profile.availability === 'available' ? 'text-emerald-400' :
                  profile.availability === 'responding' ? 'text-cyan-400' : 'text-slate-400'
                }`}>{profile.availability}</div>
              </div>
              <div className="p-4 rounded-xl bg-slate-800/60 border border-slate-700/60">
                <div className="text-xs uppercase font-semibold text-slate-400">Reliability Score</div>
                <div className="text-lg font-bold text-amber-400 mt-1">
                  {profile.totalResponses < 3 ? 'New' : `${profile.reliabilityScore}/100`}
                </div>
                <div className="text-[11px] text-slate-400 mt-0.5">
                  {profile.avgRating ? `Avg Rating: ${profile.avgRating}/5 ★` : 'No ratings yet'}
                </div>
              </div>
              <div className="p-4 rounded-xl bg-slate-800/60 border border-slate-700/60">
                <div className="text-xs uppercase font-semibold text-slate-400">Total Responses</div>
                <div className="text-lg font-bold text-cyan-400 mt-1">
                  {profile.successfulResponses}/{profile.totalResponses}
                  <span className="text-xs text-slate-500 ml-1">completed</span>
                </div>
                <div className="text-[11px] text-slate-400 mt-0.5">
                  {profile.avgResponseTimeSeconds !== null && profile.avgResponseTimeSeconds !== undefined
                    ? `Avg arrival: ${profile.avgResponseTimeSeconds}s`
                    : 'Avg arrival: —'}
                </div>
              </div>
            </div>

            {/* Availability switch — verified only */}
            {profile.verificationStatus === 'verified' && (
              <div className="p-6 rounded-2xl bg-slate-800/40 border border-slate-700/60 space-y-6">
                <div>
                  <h3 className="text-base font-bold text-slate-100 flex items-center gap-2">
                    <Power className="w-5 h-5 text-emerald-400" />
                    Availability State Switch
                  </h3>
                  <p className="text-xs text-slate-400 mt-1">
                    Only <strong>available</strong> verified responders are included in geospatial discovery (§14).
                  </p>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  {[
                    { key: 'available', label: '🟢 AVAILABLE', active: 'bg-emerald-500/20 border-emerald-500 text-emerald-300 shadow-lg shadow-emerald-500/20' },
                    { key: 'responding', label: '🔵 RESPONDING', active: 'bg-cyan-500/20 border-cyan-500 text-cyan-300 shadow-lg shadow-cyan-500/20' },
                    { key: 'temporarily_unavailable', label: '🟡 BUSY / AWAY', active: 'bg-amber-500/20 border-amber-500 text-amber-300 shadow-lg shadow-amber-500/20' },
                    { key: 'offline', label: '🔴 OFFLINE', active: 'bg-red-500/20 border-red-500 text-red-300 shadow-lg shadow-red-500/20' },
                  ].map(({ key, label, active }) => (
                    <button
                      key={key}
                      onClick={() => handleSetAvailability(key)}
                      disabled={updatingAvail}
                      className={`p-3.5 rounded-xl text-xs font-bold border transition-all text-center ${
                        profile.availability === key ? active : 'bg-slate-800 border-slate-700 text-slate-400 hover:border-slate-600'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                {/* GPS Ping */}
                <div className="pt-4 border-t border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div>
                    <div className="text-xs font-semibold text-slate-300 flex items-center gap-1.5">
                      <MapPin className="w-4 h-4 text-cyan-400" />
                      Geospatial Location Heartbeat
                    </div>
                    {lastCoords ? (
                      <div className="text-xs font-mono text-cyan-400/90 mt-0.5">
                        Lat: {lastCoords.latitude.toFixed(4)}, Lng: {lastCoords.longitude.toFixed(4)}
                      </div>
                    ) : (
                      <div className="text-xs text-slate-500 mt-0.5">No GPS location recorded yet</div>
                    )}
                    {locationStatus && <div className="text-xs text-emerald-400 mt-0.5">{locationStatus}</div>}
                  </div>
                  <button
                    onClick={handlePingLocation}
                    className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-cyan-400 text-xs font-medium transition-colors shrink-0"
                  >
                    Update GPS Fix
                  </button>
                </div>
              </div>
            )}

            {profile.verificationStatus === 'pending' && (
              <div className="p-4 rounded-xl bg-amber-500/10 border border-amber-500/20 text-sm text-amber-300">
                <p className="font-semibold mb-1">Application Submitted & Under Review</p>
                <p className="text-xs text-amber-400/80">An Admin will review your credentials. Once approved, you can toggle availability and start responding to incidents.</p>
              </div>
            )}

            {profile.verificationStatus === 'rejected' && (
              <div className="p-4 rounded-xl bg-red-500/10 border border-red-500/20 text-sm text-red-300">
                <p className="font-semibold mb-1">Reason: {profile.rejectionReason || 'Details incomplete'}</p>
                <p className="text-xs text-red-400/80">Re-submit your application below with updated information.</p>
              </div>
            )}
          </div>

          {/* ─── Incoming SOS Alerts (when Available) ───────────────────────── */}
          {profile.verificationStatus === 'verified' && profile.availability === 'available' && (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div className="w-9 h-9 rounded-xl bg-red-500/10 border border-red-500/30 flex items-center justify-center text-red-400">
                    <Bell className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="text-base font-bold text-slate-100">Incoming Nearby SOS Alerts</h3>
                    <p className="text-xs text-slate-400">Live ranked alerts pushed via Socket.io (§14 & §23)</p>
                  </div>
                  {incomingAlerts.length > 0 && (
                    <span className="px-2 py-0.5 rounded-full bg-red-500/20 text-red-400 border border-red-500/30 text-xs font-bold animate-pulse">
                      {incomingAlerts.length} OPEN
                    </span>
                  )}
                </div>

                <button
                  onClick={fetchIncomingAlerts}
                  disabled={alertsLoading}
                  className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300 transition-colors"
                >
                  <RefreshCw className={`w-4 h-4 ${alertsLoading ? 'animate-spin' : ''}`} />
                </button>
              </div>

              {incomingAlerts.length === 0 ? (
                <div className="text-center py-8 bg-slate-900/50 border border-slate-800 rounded-2xl text-slate-500 text-sm">
                  <Radio className="w-7 h-7 mx-auto mb-2 text-emerald-500/60 animate-pulse" />
                  Listening for nearby SOS alerts...
                </div>
              ) : (
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                  {incomingAlerts.map((alert) => (
                    <div
                      key={alert._id}
                      className="bg-slate-900 border-2 border-red-500/30 rounded-2xl p-5 shadow-lg space-y-3"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div>
                          <span className="text-xs font-mono text-slate-500 mr-2">
                            #{alert._id.slice(-6).toUpperCase()}
                          </span>
                          <span className="text-base font-bold text-red-400">{alert.category}</span>
                        </div>
                        <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-amber-500/10 text-amber-300 border border-amber-500/30">
                          Score {(alert.priorityScore * 100).toFixed(0)}
                        </span>
                      </div>

                      <div className="flex flex-wrap gap-3 text-xs text-slate-400">
                        <span>
                          📍{' '}
                          {alert.distanceMeters !== null
                            ? `${(alert.distanceMeters / 1000).toFixed(2)} km away`
                            : 'Distance unavailable'}
                        </span>
                        <span>🕒 {new Date(alert.createdAt).toLocaleTimeString()}</span>
                        {alert.escalationTier > 0 && (
                          <span className="text-amber-400 font-semibold">Tier {alert.escalationTier} Escalated</span>
                        )}
                      </div>

                      {alert.explanation && (
                        <pre className="text-[11px] text-slate-300 bg-slate-800/70 border border-slate-700/60 rounded-xl p-2.5 whitespace-pre-wrap font-sans">
                          {alert.explanation}
                        </pre>
                      )}

                      <button
                        onClick={() => handleAcceptIncident(alert._id)}
                        disabled={acceptingId === alert._id}
                        className="w-full py-2.5 px-4 rounded-xl bg-gradient-to-r from-red-600 to-rose-700 hover:from-red-500 hover:to-rose-600 text-white font-bold text-sm transition-all shadow-lg shadow-red-600/20 disabled:opacity-50"
                      >
                        {acceptingId === alert._id ? 'Accepting...' : "I'm Responding 🤝"}
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* ─── Phase 7: Active Assignments Feed ──────────────────────────── */}
          {profile.verificationStatus === 'verified' && (
            <div className="space-y-4">
              {/* Header */}
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div className="w-9 h-9 rounded-xl bg-cyan-500/10 border border-cyan-500/30 flex items-center justify-center text-cyan-400">
                    <Activity className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="text-base font-bold text-slate-100">My Active Assignments</h3>
                    <p className="text-xs text-slate-400">Incidents you are currently responding to</p>
                  </div>
                  {activeCount > 0 && (
                    <span className="px-2 py-0.5 rounded-full bg-red-500/20 text-red-400 border border-red-500/30 text-xs font-bold animate-pulse">
                      {activeCount} ACTIVE
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <button
                    onClick={() => setShowResolved(v => !v)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors border ${
                      showResolved
                        ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30'
                        : 'bg-slate-800 text-slate-400 border-slate-700'
                    }`}
                  >
                    {showResolved ? 'Hide Resolved' : `Show Resolved (${resolvedCount})`}
                  </button>
                  <button
                    onClick={fetchAssignments}
                    disabled={assignmentsLoading}
                    className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300 transition-colors"
                  >
                    <RefreshCw className={`w-4 h-4 ${assignmentsLoading ? 'animate-spin' : ''}`} />
                  </button>
                </div>
              </div>

              {/* Assignment cards */}
              {assignmentsLoading ? (
                <div className="flex items-center justify-center py-10 text-slate-500 gap-2">
                  <Loader2 className="w-5 h-5 animate-spin" />
                  Loading assignments...
                </div>
              ) : assignments.length === 0 ? (
                <div className="text-center py-10 bg-slate-900/50 border border-slate-800 rounded-2xl text-slate-500 space-y-2">
                  <Navigation className="w-8 h-8 mx-auto text-slate-600" />
                  <p className="text-sm">No active assignments</p>
                  <p className="text-xs text-slate-600">Set your status to <strong>Available</strong> to appear in responder discovery.</p>
                </div>
              ) : (
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                  {assignments.map(incident => (
                    <AssignmentCard
                      key={incident._id}
                      incident={incident}
                      onAction={handleLifecycleAction}
                      actionLoading={actionLoading}
                    />
                  ))}
                </div>
              )}
            </div>
          )}
        </>
      ) : (
        /* ─── Application Form ───────────────────────────────────────────── */
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6 shadow-lg">
          <div className="flex items-center gap-3 mb-6 pb-4 border-b border-slate-800">
            <div className="w-10 h-10 rounded-xl bg-amber-500/10 border border-amber-500/20 flex items-center justify-center text-amber-400">
              <ShieldAlert className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-xl font-bold text-slate-100">Apply to Become a Verified Responder</h2>
              <p className="text-sm text-slate-400">Volunteer to receive and respond to nearby SOS alerts (PRD W3)</p>
            </div>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4 max-w-xl">
            <div>
              <label className="block text-xs font-semibold text-slate-400 uppercase mb-1">Contact Phone Number</label>
              <div className="relative">
                <Phone className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-500" />
                <input
                  type="tel" required value={phone} onChange={(e) => setPhone(e.target.value)}
                  placeholder="+1987654321"
                  className="w-full bg-slate-800 border border-slate-700 rounded-xl py-2 pl-10 pr-3.5 text-sm text-slate-100 placeholder-slate-500 focus:outline-none focus:border-amber-500"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-400 uppercase mb-1">Organization / Affiliation</label>
              <div className="relative">
                <Building className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-500" />
                <input
                  type="text" required value={organization} onChange={(e) => setOrganization(e.target.value)}
                  placeholder="e.g. Campus Security, Medical Volunteer, Resident Association"
                  className="w-full bg-slate-800 border border-slate-700 rounded-xl py-2 pl-10 pr-3.5 text-sm text-slate-100 placeholder-slate-500 focus:outline-none focus:border-amber-500"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-400 uppercase mb-1">Identity Proof Type</label>
              <select
                value={idProofType} onChange={(e) => setIdProofType(e.target.value)}
                className="w-full bg-slate-800 border border-slate-700 rounded-xl px-3.5 py-2 text-sm text-slate-100 focus:outline-none focus:border-amber-500"
              >
                <option value="Government ID">Government Issued ID</option>
                <option value="Student / Staff ID">Student / Campus ID</option>
                <option value="Security Officer License">Security Officer License</option>
                <option value="First Aid Certification">First Aid / Medical Certification</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-400 uppercase mb-1">Qualifications / Notes</label>
              <textarea
                rows={3} value={notes} onChange={(e) => setNotes(e.target.value)}
                placeholder="Mention any CPR certification, medical training, or safety experience..."
                className="w-full bg-slate-800 border border-slate-700 rounded-xl p-3 text-sm text-slate-100 placeholder-slate-500 focus:outline-none focus:border-amber-500 resize-none"
              />
            </div>

            <button
              type="submit" disabled={submitting}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-gradient-to-r from-amber-500 to-orange-600 hover:from-amber-400 hover:to-orange-500 text-white font-medium text-sm transition-all shadow-lg shadow-amber-500/20 disabled:opacity-50"
            >
              <Send className="w-4 h-4" />
              {submitting ? 'Submitting Application...' : 'Submit Responder Application'}
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
