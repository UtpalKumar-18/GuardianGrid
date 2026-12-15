import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useParams, Link } from 'react-router-dom';
import {
  Shield, AlertTriangle, MapPin, History, ArrowLeft, ShieldAlert,
  Navigation, UserCheck, Activity, PhoneCall, Loader2, CheckSquare,
  XCircle, CheckCircle2, Wifi, WifiOff, Star, Flag,
} from 'lucide-react';
import LeafletMap from '../components/LeafletMap';
import { useAuth } from '../context/AuthContext';
import { acquireSocket, releaseSocket } from '../utils/socket';
import { getMockLocation } from '../utils/mockLocation';

const STEPS = [
  { key: 'SOS_TRIGGERED', label: 'SOS Triggered', icon: '🆘' },
  { key: 'ALERTS_SENT', label: 'Alerts Sent', icon: '📢' },
  { key: 'RESPONDER_SEARCHING', label: 'Searching', icon: '🔍' },
  { key: 'RESPONDER_ASSIGNED', label: 'Responder Assigned', icon: '🤝' },
  { key: 'EN_ROUTE', label: 'En Route', icon: '🚗' },
  { key: 'RESPONDER_REACHED', label: 'On Scene', icon: '📍' },
  { key: 'RESOLVED', label: 'Resolved', icon: '✅' },
];

const TERMINAL_STATES = ['RESOLVED', 'CANCELLED', 'EXPIRED'];

const STATUS_DESCRIPTIONS = {
  SOS_TRIGGERED: 'Your SOS has been sent. Hold tight — alerts are being dispatched.',
  ALERTS_SENT: 'Tier 1: Emergency alerts & emails sent to your trusted contacts. Waiting before escalating to nearby verified responders.',
  RESPONDER_SEARCHING: 'Searching for nearby verified responders in your area...',
  RESPONDER_ASSIGNED: 'A responder has accepted your emergency. They are preparing to help.',
  EN_ROUTE: '🚗 Your responder is on the way. Stay where you are if safe to do so.',
  RESPONDER_REACHED: '📍 Your responder has arrived on scene. Help is here!',
  RESOLVED: '✅ Incident resolved. Live location sharing has stopped automatically.',
  ESCALATED: '⚠️ Incident escalated for wider responder & Safety Authority support.',
  CANCELLED: 'Incident cancelled. Live location sharing has stopped automatically.',
  EXPIRED: 'Incident expired after escalation tiers were exhausted.',
};

const CATEGORY_COLORS = {
  Medical: 'text-red-400 border-red-500/40 bg-red-500/10',
  Accident: 'text-orange-400 border-orange-500/40 bg-orange-500/10',
  Fire: 'text-amber-400 border-amber-500/40 bg-amber-500/10',
  Harassment: 'text-pink-400 border-pink-500/40 bg-pink-500/10',
  Theft: 'text-purple-400 border-purple-500/40 bg-purple-500/10',
  'Personal Danger': 'text-red-400 border-red-500/40 bg-red-500/10',
  Other: 'text-slate-400 border-slate-500/40 bg-slate-500/10',
};

const EVENT_ICONS = {
  sos_triggered: '🆘',
  alerts_sent: '📢',
  responder_notified: '📡',
  responder_search_started: '🔍',
  responder_accepted: '🤝',
  responder_en_route: '🚗',
  responder_reached: '📍',
  responder_abandoned: '↩️',
  incident_escalated: '⚠️',
  incident_resolved: '✅',
  incident_cancelled: '🚫',
  incident_expired: '⏱️',
  sos_rate_limit_flagged: '⚠️',
};

function ResponderInfoCard({ responder, status }) {
  if (!responder) return null;
  const isEnRoute = status === 'EN_ROUTE';
  const isOnScene = status === 'RESPONDER_REACHED';
  const isResolved = status === 'RESOLVED';

  return (
    <div
      className={`p-5 rounded-2xl border ${
        isOnScene || isResolved
          ? 'bg-emerald-500/10 border-emerald-500/30'
          : isEnRoute
          ? 'bg-amber-500/10 border-amber-500/30'
          : 'bg-cyan-500/10 border-cyan-500/30'
      } space-y-3`}
    >
      <h3
        className={`text-sm font-bold flex items-center gap-2 ${
          isOnScene || isResolved
            ? 'text-emerald-300'
            : isEnRoute
            ? 'text-amber-300'
            : 'text-cyan-300'
        }`}
      >
        {isOnScene ? (
          <PhoneCall className="w-4 h-4" />
        ) : isEnRoute ? (
          <Navigation className="w-4 h-4 animate-bounce" />
        ) : (
          <UserCheck className="w-4 h-4" />
        )}
        {isResolved
          ? 'Responded By'
          : isOnScene
          ? 'Responder On Scene!'
          : isEnRoute
          ? 'Responder En Route'
          : 'Your Responder'}
      </h3>

      <div className="flex items-center gap-3">
        <div
          className={`w-10 h-10 rounded-xl flex items-center justify-center font-bold text-lg ${
            isOnScene || isResolved
              ? 'bg-emerald-500/20 text-emerald-300'
              : isEnRoute
              ? 'bg-amber-500/20 text-amber-300'
              : 'bg-cyan-500/20 text-cyan-300'
          }`}
        >
          {(responder.name || 'R')[0].toUpperCase()}
        </div>
        <div>
          <div className="text-sm font-bold text-slate-100">{responder.name || 'Responder'}</div>
          <div className="text-xs text-slate-400">{responder.email}</div>
        </div>
      </div>
    </div>
  );
}

function TimelineEvent({ evt }) {
  return (
    <div className="flex gap-3 p-3 rounded-xl bg-slate-800/60 border border-slate-700/60 hover:border-slate-600 transition-colors">
      <div className="text-lg shrink-0 w-7 text-center">{EVENT_ICONS[evt.eventType] || '📋'}</div>
      <div className="flex-1 min-w-0 space-y-0.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-bold uppercase font-mono text-cyan-400">{evt.eventType}</span>
          <span className="text-[10px] text-slate-500 font-mono shrink-0">
            {new Date(evt.timestamp).toLocaleTimeString()}
          </span>
        </div>
        <div className="text-xs text-slate-400">
          Actor: <span className="text-slate-300">{evt.actorId?.name || evt.actorType}</span>
        </div>
        {evt.metadata?.explanation && (
          <pre className="text-[11px] text-cyan-300/80 bg-cyan-500/5 rounded-lg px-2 py-1 mt-1 whitespace-pre-wrap font-sans">
            {evt.metadata.explanation}
          </pre>
        )}
        {evt.metadata?.resolutionNote && (
          <div className="text-xs text-emerald-400/80 bg-emerald-500/10 rounded-lg px-2 py-1 mt-1">
            Note: {evt.metadata.resolutionNote}
          </div>
        )}
        {evt.metadata?.reason && (
          <div className="text-xs text-amber-300/80 bg-amber-500/10 rounded-lg px-2 py-1 mt-1">
            Reason: {evt.metadata.reason}
          </div>
        )}
      </div>
    </div>
  );
}

export default function ActiveIncident() {
  const { id } = useParams();
  const { user } = useAuth();

  const [incident, setIncident] = useState(null);
  const [timeline, setTimeline] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [actionError, setActionError] = useState('');
  const [actionLoading, setActionLoading] = useState(false);
  const [socketConnected, setSocketConnected] = useState(false);

  // Cancel & Resolve modals
  const [showCancelModal, setShowCancelModal] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [resolutionNote, setResolutionNote] = useState('');
  const [showResolveBox, setShowResolveBox] = useState(false);

  // Step 5 — Rating & Report state
  const [feedbackStatus, setFeedbackStatus] = useState({ hasRated: false, myRating: null, hasReported: false, myReport: null });
  const [ratingScore, setRatingScore] = useState(5);
  const [ratingComment, setRatingComment] = useState('');
  const [showReportModal, setShowReportModal] = useState(false);
  const [reportReason, setReportReason] = useState('misconduct');
  const [reportDetails, setReportDetails] = useState('');
  const [feedbackMessage, setFeedbackMessage] = useState('');

  const lastLocPushRef = useRef(0);
  const socketRef = useRef(null);

  const fetchIncident = useCallback(async (silent = false) => {
    try {
      if (!silent) setLoading(true);
      const res = await fetch(`/api/incidents/${id}`);
      const data = await res.json();
      if (res.ok) {
        setIncident(data.incident);
        setTimeline(data.timeline || []);
        setError('');
      } else {
        setError(data.error?.message || 'Failed to fetch incident details');
      }
    } catch {
      if (!silent) setError('Network error loading incident details');
    } finally {
      if (!silent) setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    fetchIncident(false);
  }, [fetchIncident]);

  // If incident is still in pre-dispatch state, re-validate tier/status from backend
  useEffect(() => {
    if (!incident || !['SOS_TRIGGERED', 'ALERTS_SENT'].includes(incident.status)) return;
    const t = setTimeout(() => fetchIncident(true), 600);
    return () => clearTimeout(t);
  }, [incident?.status, fetchIncident]);

  const fetchFeedback = useCallback(async () => {
    try {
      const res = await fetch(`/api/incidents/${id}/feedback`);
      const data = await res.json();
      if (res.ok) setFeedbackStatus(data);
    } catch {
      // Non-fatal
    }
  }, [id]);

  useEffect(() => {
    if (incident && user) {
      fetchFeedback();
    }
  }, [incident?.status, user?._id, fetchFeedback]);

  const status = incident?.status;
  const isActive = Boolean(status && !TERMINAL_STATES.includes(status));

  // Scoped Socket.io connection while incident is active (PRD NFR-5 / §23)
  useEffect(() => {
    if (!incident || !isActive) {
      socketRef.current = null;
      setSocketConnected(false);
      return;
    }

    const socket = acquireSocket();
    socketRef.current = socket;

    const joinRoom = () => {
      socket.emit('incident:join', { incidentId: id }, (ack) => {
        if (ack && !ack.ok) {
          setSocketConnected(false);
          if (ack.code === 'INCIDENT_CLOSED') {
            fetchIncident(true);
          }
          return;
        }
        setSocketConnected(true);
        // Re-fetch full REST state on reconnect so no updates were missed (PRD §31)
        fetchIncident(true);
      });
    };

    const onDisconnect = () => setSocketConnected(false);

    const onRefreshEvent = () => {
      fetchIncident(true);
    };

    const onLocationUpdate = (payload) => {
      if (!payload || payload.incidentId !== id || !payload.point) return;
      const geoPoint = {
        type: 'Point',
        coordinates: [payload.point.longitude, payload.point.latitude],
      };
      setIncident((prev) => {
        if (!prev) return prev;
        if (payload.source === 'responder') {
          return { ...prev, responderLiveLocation: geoPoint };
        }
        return { ...prev, location: geoPoint, locationAvailable: true };
      });
    };

    if (socket.connected) {
      joinRoom();
    }

    socket.on('connect', joinRoom);
    socket.on('disconnect', onDisconnect);
    socket.on('sos:status-update', onRefreshEvent);
    socket.on('sos:responder-accepted', onRefreshEvent);
    socket.on('sos:escalated', onRefreshEvent);
    socket.on('sos:resolved', onRefreshEvent);
    socket.on('sos:cancelled', onRefreshEvent);
    socket.on('sos:expired', onRefreshEvent);
    socket.on('sos:location-update', onLocationUpdate);

    return () => {
      socket.emit('incident:leave', { incidentId: id });
      socket.off('connect', joinRoom);
      socket.off('disconnect', onDisconnect);
      socket.off('sos:status-update', onRefreshEvent);
      socket.off('sos:responder-accepted', onRefreshEvent);
      socket.off('sos:escalated', onRefreshEvent);
      socket.off('sos:resolved', onRefreshEvent);
      socket.off('sos:cancelled', onRefreshEvent);
      socket.off('sos:expired', onRefreshEvent);
      socket.off('sos:location-update', onLocationUpdate);
      socketRef.current = null;
      releaseSocket();
      setSocketConnected(false);
    };
  }, [id, isActive, Boolean(incident), fetchIncident]);

  // Live Geolocation sharing for owner (if enabled) or assigned responder while active
  useEffect(() => {
    if (!incident || !isActive || !navigator.geolocation || !user) return;
    const isOwner = incident.userId?._id === user._id;
    const isAssignedResponder = incident.primaryResponderId?._id === user._id;

    if (!isOwner && !isAssignedResponder) return;
    if (isOwner && user.privacySettings?.shareLiveLocationDuringIncident === false) return;

    const pushPoint = async (latitude, longitude) => {
      const point = { latitude, longitude };
      if (socketRef.current?.connected) {
        socketRef.current.emit('sos:location-update', { incidentId: id, point });
        return;
      }
      try {
        await fetch(`/api/incidents/${id}/location`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(point),
        });
      } catch {
        // Non-fatal
      }
    };

    const mock = getMockLocation();
    if (mock) {
      pushPoint(mock.lat, mock.lng);
      const intervalId = setInterval(() => {
        const currentMock = getMockLocation();
        if (currentMock) pushPoint(currentMock.lat, currentMock.lng);
      }, 5000);
      return () => clearInterval(intervalId);
    }

    const watchId = navigator.geolocation.watchPosition(
      async (pos) => {
        const now = Date.now();
        if (now - lastLocPushRef.current < 5000) return;
        lastLocPushRef.current = now;
        await pushPoint(pos.coords.latitude, pos.coords.longitude);
      },
      () => {},
      { enableHighAccuracy: true, maximumAge: 5000 }
    );

    return () => navigator.geolocation.clearWatch(watchId);
  }, [id, incident?.status, incident?.userId?._id, incident?.primaryResponderId?._id, isActive, user]);

  const handleCancelSOS = async (e) => {
    e.preventDefault();
    setActionError('');
    setActionLoading(true);
    try {
      const res = await fetch(`/api/incidents/${id}/cancel`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: cancelReason }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error?.message || 'Failed to cancel incident');
      setShowCancelModal(false);
      setCancelReason('');
      await fetchIncident(true);
    } catch (err) {
      setActionError(err.message);
    } finally {
      setActionLoading(false);
    }
  };

  const handleVictimResolve = async () => {
    setActionError('');
    setActionLoading(true);
    try {
      const res = await fetch(`/api/incidents/${id}/victim-resolve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ resolutionNote }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error?.message || 'Failed to resolve incident');
      setShowResolveBox(false);
      await fetchIncident(true);
    } catch (err) {
      setActionError(err.message);
    } finally {
      setActionLoading(false);
    }
  };

  const handleResponderAction = async (endpoint, body = {}) => {
    setActionError('');
    setActionLoading(true);
    try {
      const res = await fetch(`/api/incidents/${id}/${endpoint}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error?.message || `Action ${endpoint} failed`);
      setShowResolveBox(false);
      await fetchIncident(true);
    } catch (err) {
      setActionError(err.message);
    } finally {
      setActionLoading(false);
    }
  };

  const handleSubmitRating = async (e) => {
    e.preventDefault();
    setActionError('');
    setFeedbackMessage('');
    setActionLoading(true);
    try {
      const res = await fetch(`/api/incidents/${id}/rate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ score: ratingScore, comment: ratingComment }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error?.message || 'Failed to submit rating');
      setFeedbackMessage('Thank you! Your responder rating has been recorded.');
      await Promise.all([fetchFeedback(), fetchIncident(true)]);
    } catch (err) {
      setActionError(err.message);
    } finally {
      setActionLoading(false);
    }
  };

  const handleSubmitReport = async (e) => {
    e.preventDefault();
    setActionError('');
    setFeedbackMessage('');
    setActionLoading(true);
    try {
      const res = await fetch(`/api/incidents/${id}/report`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: reportReason, details: reportDetails }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error?.message || 'Failed to submit report');
      setShowReportModal(false);
      setReportDetails('');
      setFeedbackMessage('Safety report submitted for Safety Authority review.');
      await fetchFeedback();
    } catch (err) {
      setActionError(err.message);
    } finally {
      setActionLoading(false);
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-950 flex items-center justify-center">
        <div className="flex items-center gap-3 text-slate-400">
          <Loader2 className="w-6 h-6 animate-spin text-cyan-400" />
          Loading incident details...
        </div>
      </div>
    );
  }

  if (error || !incident) {
    return (
      <div className="min-h-screen bg-slate-950 text-slate-100 p-8">
        <div className="max-w-2xl mx-auto bg-slate-900 border border-slate-800 rounded-2xl p-8 text-center space-y-4">
          <AlertTriangle className="w-12 h-12 text-red-400 mx-auto" />
          <h2 className="text-xl font-bold text-slate-100">Incident Access Restricted or Not Found</h2>
          <p className="text-sm text-slate-400">{error || 'Incident details could not be retrieved.'}</p>
          <Link
            to="/"
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-cyan-400 text-sm font-medium"
          >
            <ArrowLeft className="w-4 h-4" /> Return to Dashboard
          </Link>
        </div>
      </div>
    );
  }

  const currentStepIndex = STEPS.findIndex((s) => s.key === incident.status);
  const responder = incident.primaryResponderId;
  const isOwner = user?._id && incident.userId?._id === user._id;
  const isAssignedResponder = user?._id && incident.primaryResponderId?._id === user._id;
  const reasonRequired = incident.status !== 'SOS_TRIGGERED';
  const categoryStyle =
    CATEGORY_COLORS[incident.category] || 'text-slate-400 border-slate-500/40 bg-slate-500/10';

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 pb-16">
      {/* Sticky header */}
      <header className="border-b border-slate-800 bg-slate-900/60 backdrop-blur-md sticky top-0 z-50">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Link to="/" className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 transition-colors">
              <ArrowLeft className="w-4 h-4" />
            </Link>
            <div className="flex items-center gap-2">
              <Shield className="w-5 h-5 text-cyan-400" />
              <span className="font-bold text-lg text-slate-100">Active Incident</span>
              <span className="text-xs font-mono text-slate-400">#{incident._id.slice(-6).toUpperCase()}</span>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {isActive && (
              <span className="px-2.5 py-1 rounded-full text-[11px] font-bold bg-amber-500/15 text-amber-300 border border-amber-500/30">
                {incident.escalationTier > 0 ? `Tier ${incident.escalationTier}` : 'Validating Tier...'}
              </span>
            )}
            {isActive && (
              <span
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold border ${
                  socketConnected
                    ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30'
                    : 'bg-slate-800 text-slate-400 border-slate-700'
                }`}
              >
                {socketConnected ? <Wifi className="w-3 h-3" /> : <WifiOff className="w-3 h-3" />}
                {socketConnected ? 'Live Socket' : 'Connecting...'}
              </span>
            )}
            <span
              className={`px-3 py-1 rounded-full text-xs font-bold uppercase border ${
                incident.status === 'RESOLVED'
                  ? 'bg-emerald-500/20 text-emerald-400 border-emerald-500/40'
                  : incident.status === 'CANCELLED' || incident.status === 'EXPIRED'
                  ? 'bg-slate-700 text-slate-300 border-slate-600'
                  : incident.status === 'EN_ROUTE' || incident.status === 'RESPONDER_REACHED'
                  ? 'bg-amber-500/20 text-amber-400 border-amber-500/40 animate-pulse'
                  : 'bg-red-500/20 text-red-400 border-red-500/40 animate-pulse'
              }`}
            >
              {incident.status.replace(/_/g, ' ')}
            </span>
          </div>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-8">
        {actionError && (
          <div className="p-4 rounded-xl bg-red-500/10 border border-red-500/30 text-red-400 text-sm flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{actionError}</span>
          </div>
        )}

        {feedbackMessage && (
          <div className="p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-sm flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{feedbackMessage}</span>
          </div>
        )}

        {/* Status description banner */}
        {STATUS_DESCRIPTIONS[incident.status] && (
          <div
            className={`p-4 rounded-2xl border text-sm font-medium flex items-start gap-3 ${
              incident.status === 'RESOLVED'
                ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                : incident.status === 'EN_ROUTE' || incident.status === 'RESPONDER_REACHED'
                ? 'bg-amber-500/10 border-amber-500/30 text-amber-300'
                : 'bg-slate-900 border-slate-700 text-slate-300'
            }`}
          >
            <ShieldAlert className="w-5 h-5 shrink-0 mt-0.5" />
            {STATUS_DESCRIPTIONS[incident.status]}
          </div>
        )}

        {/* Interactive Action Bar for Owner or Assigned Responder */}
        {isActive && (isOwner || isAssignedResponder) && (
          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 flex flex-wrap items-center justify-between gap-4">
            <div className="text-sm text-slate-300 font-medium">
              {isAssignedResponder ? 'Responder Incident Controls' : 'Emergency Incident Controls'}
            </div>

            <div className="flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-center gap-2.5 sm:gap-3 w-full sm:w-auto">
              {isAssignedResponder && incident.status === 'RESPONDER_ASSIGNED' && (
                <button
                  onClick={() => handleResponderAction('en-route')}
                  disabled={actionLoading}
                  className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold disabled:opacity-50"
                >
                  Mark EN ROUTE 🚗
                </button>
              )}

              {isAssignedResponder && incident.status === 'EN_ROUTE' && (
                <button
                  onClick={() => handleResponderAction('reached')}
                  disabled={actionLoading}
                  className="px-4 py-2 rounded-xl bg-purple-600 hover:bg-purple-500 text-white text-xs font-bold disabled:opacity-50"
                >
                  Mark REACHED 📍
                </button>
              )}

              {isAssignedResponder && incident.status === 'RESPONDER_REACHED' && (
                <button
                  onClick={() => setShowResolveBox((v) => !v)}
                  disabled={actionLoading}
                  className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold disabled:opacity-50"
                >
                  Resolve Incident ✓
                </button>
              )}

              {isAssignedResponder && ['RESPONDER_ASSIGNED', 'EN_ROUTE'].includes(incident.status) && (
                <button
                  onClick={() => handleResponderAction('abandon', { reason: 'Responder unable to continue' })}
                  disabled={actionLoading}
                  className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-amber-300 text-xs font-semibold disabled:opacity-50"
                >
                  Cancel My Response
                </button>
              )}

              {isOwner && ['RESPONDER_ASSIGNED', 'EN_ROUTE', 'RESPONDER_REACHED'].includes(incident.status) && (
                <button
                  onClick={() => setShowResolveBox((v) => !v)}
                  disabled={actionLoading}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold disabled:opacity-50"
                >
                  <CheckCircle2 className="w-4 h-4" /> Mark Resolved
                </button>
              )}

              {isOwner && (
                <button
                  onClick={() => setShowCancelModal(true)}
                  disabled={actionLoading}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-red-500/10 hover:bg-red-500/20 border border-red-500/30 text-red-400 text-xs font-bold disabled:opacity-50"
                >
                  <XCircle className="w-4 h-4" /> Cancel SOS
                </button>
              )}
            </div>

            {showResolveBox && (
              <div className="w-full pt-3 border-t border-slate-800 flex flex-col sm:flex-row gap-3">
                <input
                  type="text"
                  value={resolutionNote}
                  onChange={(e) => setResolutionNote(e.target.value)}
                  placeholder="Optional resolution note (e.g., Safe now, medical aid received)..."
                  className="flex-1 bg-slate-800 border border-slate-700 rounded-xl px-3.5 py-2 text-xs text-slate-100 focus:outline-none focus:border-emerald-500"
                />
                <button
                  onClick={() =>
                    isAssignedResponder
                      ? handleResponderAction('resolve', { resolutionNote })
                      : handleVictimResolve()
                  }
                  disabled={actionLoading}
                  className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold shrink-0"
                >
                  Confirm Resolution
                </button>
              </div>
            )}
          </div>
        )}

        {/* Status stepper */}
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6 shadow-lg">
          <h3 className="text-xs font-semibold uppercase text-slate-400 mb-4 tracking-wider flex items-center gap-2">
            <CheckSquare className="w-4 h-4" />
            Incident Lifecycle Status (§13.1)
          </h3>
          <div className="flex overflow-x-auto snap-x gap-2 pb-2 md:pb-0 md:grid md:grid-cols-7">
            {STEPS.map((step, idx) => {
              const isPast = currentStepIndex >= idx;
              const isCurrent = currentStepIndex === idx;
              return (
                <div
                  key={step.key}
                  className={`min-w-[96px] md:min-w-0 snap-start p-3 rounded-xl border text-center transition-all shrink-0 ${
                    isCurrent
                      ? 'bg-cyan-500/20 border-cyan-500 text-cyan-300 font-bold shadow-lg shadow-cyan-500/10'
                      : isPast
                      ? 'bg-slate-800/80 border-slate-700 text-slate-200'
                      : 'bg-slate-950 border-slate-800 text-slate-600'
                  }`}
                >
                  <div className="text-base mb-0.5">{step.icon}</div>
                  <div className="text-[10px] leading-tight">{step.label}</div>
                </div>
              );
            })}
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
          <div className="lg:col-span-2 space-y-6">
            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6 shadow-lg space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-lg font-bold text-slate-100 flex items-center gap-2">
                  <MapPin className="w-5 h-5 text-red-500" />
                  Emergency Location Map
                </h3>
                <span className="text-xs text-slate-400">
                  {incident.locationExpired
                    ? '🔒 Location Expired'
                    : incident.locationAvailable
                    ? '📍 GPS Fixed'
                    : '⚠️ No GPS Data'}
                </span>
              </div>
              <LeafletMap
                location={incident.location}
                responderLocation={incident.responderLiveLocation}
                title={`Emergency: ${incident.category}`}
                height="380px"
                locationExpired={Boolean(incident.locationExpired)}
              />
            </div>

            {responder &&
              ['RESPONDER_ASSIGNED', 'EN_ROUTE', 'RESPONDER_REACHED', 'RESOLVED'].includes(incident.status) && (
                <ResponderInfoCard responder={responder} status={incident.status} />
              )}

            {/* Step 5 — Post-Resolution Rating & Safety Report */}
            {incident.status === 'RESOLVED' && isOwner && responder && (
              <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6 shadow-lg space-y-4">
                <h3 className="text-base font-bold text-slate-100 flex items-center gap-2">
                  <Star className="w-5 h-5 text-amber-400" />
                  Rate Responder Performance
                </h3>
                {feedbackStatus.hasRated ? (
                  <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/20 text-xs text-amber-200 space-y-1">
                    <div className="font-bold">You rated this response {feedbackStatus.myRating?.score}/5 ★</div>
                    {feedbackStatus.myRating?.comment && (
                      <div className="text-slate-300">"{feedbackStatus.myRating.comment}"</div>
                    )}
                  </div>
                ) : (
                  <form onSubmit={handleSubmitRating} className="space-y-3">
                    <div className="flex items-center gap-2">
                      {[1, 2, 3, 4, 5].map((star) => (
                        <button
                          key={star}
                          type="button"
                          onClick={() => setRatingScore(star)}
                          className={`p-2 rounded-lg border transition-colors ${
                            ratingScore >= star
                              ? 'bg-amber-500/20 border-amber-500/50 text-amber-300'
                              : 'bg-slate-800 border-slate-700 text-slate-500'
                          }`}
                        >
                          <Star className="w-4 h-4 fill-current" />
                        </button>
                      ))}
                      <span className="text-xs text-slate-400 ml-2">{ratingScore}/5</span>
                    </div>
                    <textarea
                      rows={2}
                      maxLength={500}
                      value={ratingComment}
                      onChange={(e) => setRatingComment(e.target.value)}
                      placeholder="Optional feedback on response timeliness and conduct..."
                      className="w-full bg-slate-800 border border-slate-700 rounded-xl p-3 text-xs text-slate-100 focus:outline-none focus:border-amber-500 resize-none"
                    />
                    <button
                      type="submit"
                      disabled={actionLoading}
                      className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold disabled:opacity-50"
                    >
                      Submit Rating
                    </button>
                  </form>
                )}
              </div>
            )}

            {(isOwner || isAssignedResponder) && (
              <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 flex items-center justify-between gap-4">
                <div>
                  <div className="text-sm font-bold text-slate-200 flex items-center gap-2">
                    <Flag className="w-4 h-4 text-rose-400" />
                    Safety & Conduct Reporting
                  </div>
                  <div className="text-xs text-slate-400 mt-0.5">
                    {feedbackStatus.hasReported
                      ? `Report submitted (status: ${feedbackStatus.myReport?.status})`
                      : 'Report misconduct, no-show, or false SOS for Safety Authority review.'}
                  </div>
                </div>
                {!feedbackStatus.hasReported && (
                  <button
                    onClick={() => setShowReportModal(true)}
                    className="px-4 py-2 rounded-xl bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/30 text-rose-300 text-xs font-bold shrink-0"
                  >
                    Report Issue
                  </button>
                )}
              </div>
            )}
          </div>

          <div className="space-y-6">
            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6 shadow-lg space-y-4">
              <h3 className="text-base font-bold text-slate-100 border-b border-slate-800 pb-3 flex items-center gap-2">
                <ShieldAlert className="w-5 h-5 text-cyan-400" />
                Emergency Details
              </h3>

              <div className="space-y-3 text-sm">
                <div>
                  <span className="text-xs text-slate-400 uppercase font-semibold">Category</span>
                  <div className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-sm font-bold border mt-1 ${categoryStyle}`}>
                    {incident.category}
                  </div>
                </div>

                <div>
                  <span className="text-xs text-slate-400 uppercase font-semibold">Triggered By</span>
                  <div className="font-medium text-slate-200 mt-0.5">{incident.userId?.name || 'User'}</div>
                </div>

                {incident.description && (
                  <div>
                    <span className="text-xs text-slate-400 uppercase font-semibold">Situation Note</span>
                    <p className="text-xs text-slate-300 bg-slate-800 p-2.5 rounded-xl mt-1 border border-slate-700">
                      "{incident.description}"
                    </p>
                  </div>
                )}

                <div>
                  <span className="text-xs text-slate-400 uppercase font-semibold">Escalation Tier</span>
                  <div className="font-semibold text-xs text-amber-300 mt-0.5">
                    {incident.escalationTier === 1
                      ? 'Tier 1 — Trusted Contacts'
                      : incident.escalationTier === 2
                      ? 'Tier 2 — Nearby Responders'
                      : incident.escalationTier >= 3
                      ? `Tier ${incident.escalationTier} — Safety Authority`
                      : 'Validating with backend...'}
                  </div>
                </div>

                <div>
                  <span className="text-xs text-slate-400 uppercase font-semibold">Trigger Time</span>
                  <div className="font-mono text-xs text-slate-300 mt-0.5">
                    {new Date(incident.createdAt).toLocaleString()}
                  </div>
                </div>

                {incident.resolvedAt && (
                  <div>
                    <span className="text-xs text-slate-400 uppercase font-semibold">Resolved At</span>
                    <div className="font-mono text-xs text-emerald-400 mt-0.5">
                      {new Date(incident.resolvedAt).toLocaleString()}
                    </div>
                  </div>
                )}

                {incident.cancellationReason && (
                  <div>
                    <span className="text-xs text-slate-400 uppercase font-semibold">Cancellation Reason</span>
                    <p className="text-xs text-amber-300/80 bg-amber-500/10 p-2.5 rounded-xl mt-1 border border-amber-500/20">
                      {incident.cancellationReason}
                    </p>
                  </div>
                )}

                {incident.resolutionNote && (
                  <div>
                    <span className="text-xs text-slate-400 uppercase font-semibold">Resolution Note</span>
                    <p className="text-xs text-emerald-300/80 bg-emerald-500/10 p-2.5 rounded-xl mt-1 border border-emerald-500/20">
                      {incident.resolutionNote}
                    </p>
                  </div>
                )}
              </div>
            </div>

            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6 shadow-lg space-y-4">
              <h3 className="text-base font-bold text-slate-100 border-b border-slate-800 pb-3 flex items-center gap-2">
                <History className="w-5 h-5 text-amber-400" />
                Incident Timeline (§21.5)
              </h3>

              <div className="space-y-2 max-h-96 overflow-y-auto pr-1">
                {timeline.length === 0 ? (
                  <div className="text-xs text-slate-500 text-center py-4">No events recorded yet.</div>
                ) : (
                  timeline.map((evt) => <TimelineEvent key={evt._id} evt={evt} />)
                )}
              </div>

              {isActive && (
              <span className="px-2.5 py-1 rounded-full text-[11px] font-bold bg-amber-500/15 text-amber-300 border border-amber-500/30">
                {incident.escalationTier > 0 ? `Tier ${incident.escalationTier}` : 'Validating Tier...'}
              </span>
            )}
            {isActive && (
                <p className="text-[10px] text-slate-500 text-center flex items-center justify-center gap-1">
                  <Activity className="w-3 h-3 text-emerald-400" />
                  {socketConnected ? 'Real-time updates active via Socket.io' : 'Connecting real-time channel...'}
                </p>
              )}
            </div>
          </div>
        </div>
      </main>

      {/* Report Issue Modal */}
      {showReportModal && (
        <div className="fixed inset-0 z-[100] bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={handleSubmitReport}
            className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-md max-h-[90vh] overflow-y-auto p-6 shadow-2xl space-y-4"
          >
            <h3 className="text-lg font-bold text-slate-100">Submit Safety Report</h3>
            <div className="space-y-2">
              <label className="text-xs font-semibold text-slate-400 uppercase">Reason</label>
              <select
                value={reportReason}
                onChange={(e) => setReportReason(e.target.value)}
                className="w-full bg-slate-800 border border-slate-700 rounded-xl px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-rose-500"
              >
                <option value="misconduct">Misconduct</option>
                <option value="no_show">Responder No-Show</option>
                <option value="false_sos">False / Prank SOS</option>
                <option value="harassment">Harassment</option>
                <option value="other">Other</option>
              </select>
            </div>
            <div className="space-y-2">
              <label className="text-xs font-semibold text-slate-400 uppercase">Details</label>
              <textarea
                rows={3}
                maxLength={1000}
                value={reportDetails}
                onChange={(e) => setReportDetails(e.target.value)}
                placeholder="Describe what happened..."
                className="w-full bg-slate-800 border border-slate-700 rounded-xl p-3 text-sm text-slate-100 focus:outline-none focus:border-rose-500 resize-none"
              />
            </div>
            <div className="flex justify-end gap-3">
              <button
                type="button"
                onClick={() => setShowReportModal(false)}
                className="px-4 py-2 rounded-xl bg-slate-800 text-slate-300 text-sm"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={actionLoading}
                className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-sm font-bold disabled:opacity-50"
              >
                {actionLoading ? 'Submitting...' : 'Submit Report'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Cancel SOS Modal */}
      {showCancelModal && (
        <div className="fixed inset-0 z-[100] bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={handleCancelSOS}
            className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-md max-h-[90vh] overflow-y-auto p-6 shadow-2xl space-y-4"
          >
            <h3 className="text-lg font-bold text-slate-100">Cancel Emergency SOS</h3>
            <p className="text-xs text-slate-400">
              {reasonRequired
                ? 'Alerts have already been dispatched. Please provide a brief reason so contacts/responders are informed.'
                : 'Alerts have not been dispatched yet. You may cancel immediately.'}
            </p>
            <textarea
              rows={3}
              required={reasonRequired}
              value={cancelReason}
              onChange={(e) => setCancelReason(e.target.value)}
              placeholder="e.g., Accidental trigger / reached safe location..."
              className="w-full bg-slate-800 border border-slate-700 rounded-xl p-3 text-sm text-slate-100 focus:outline-none focus:border-red-500 resize-none"
            />
            <div className="flex justify-end gap-3">
              <button
                type="button"
                onClick={() => setShowCancelModal(false)}
                className="px-4 py-2 rounded-xl bg-slate-800 text-slate-300 text-sm"
              >
                Keep Active
              </button>
              <button
                type="submit"
                disabled={actionLoading}
                className="px-4 py-2 rounded-xl bg-red-600 hover:bg-red-500 text-white text-sm font-bold disabled:opacity-50"
              >
                {actionLoading ? 'Cancelling...' : 'Confirm Cancel'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
