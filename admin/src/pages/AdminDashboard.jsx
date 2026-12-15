import React, { useState, useEffect, useCallback } from 'react';
import { useAdminAuth } from '../context/AdminAuthContext';
import { acquireAdminSocket, releaseAdminSocket } from '../utils/socket';
import AnalyticsMap from '../components/AnalyticsMap';
import {
  ShieldAlert,
  LogOut,
  CheckCircle2,
  XCircle,
  ShieldCheck,
  Users,
  AlertCircle,
  RefreshCw,
  Check,
  X,
  History,
  Activity,
  BarChart3,
  Flag,
  MapPin,
  Wifi,
  WifiOff,
  UserX,
  Flame,
} from 'lucide-react';

export default function AdminDashboard() {
  const { adminUser, logout } = useAdminAuth();
  const [activeTab, setActiveTab] = useState('incidents');
  const [socketConnected, setSocketConnected] = useState(false);
  const [liveBanner, setLiveBanner] = useState('');

  // Responders Queue State
  const [responders, setResponders] = useState([]);
  const [statusFilter, setStatusFilter] = useState('pending');
  const [loadingResponders, setLoadingResponders] = useState(false);
  const [responderError, setResponderError] = useState('');
  const [responderSuccess, setResponderSuccess] = useState('');
  const [rejectingProfile, setRejectingProfile] = useState(null);
  const [rejectionReason, setRejectionReason] = useState('');
  const [verifyingId, setVerifyingId] = useState(null);

  // Live Incidents State
  const [incidents, setIncidents] = useState([]);
  const [incidentFilter, setIncidentFilter] = useState('');
  const [loadingIncidents, setLoadingIncidents] = useState(false);
  const [overrideTarget, setOverrideTarget] = useState(null);
  const [overrideStatus, setOverrideStatus] = useState('RESOLVED');
  const [overrideNote, setOverrideNote] = useState('');

  // Users & Abuse State
  const [users, setUsers] = useState([]);
  const [flaggedOnly, setFlaggedOnly] = useState(false);
  const [userQuery, setUserQuery] = useState('');
  const [loadingUsers, setLoadingUsers] = useState(false);

  // Reports State
  const [reports, setReports] = useState([]);
  const [reportFilter, setReportFilter] = useState('open');
  const [loadingReports, setLoadingReports] = useState(false);

  // Analytics State
  const [scorecards, setScorecards] = useState(null);
  const [heatmap, setHeatmap] = useState(null);
  const [hotspots, setHotspots] = useState(null);
  const [loadingAnalytics, setLoadingAnalytics] = useState(false);

  // Audit Logs State
  const [auditLogs, setAuditLogs] = useState([]);
  const [loadingLogs, setLoadingLogs] = useState(false);

  // Global feedback
  const [actionError, setActionError] = useState('');
  const [actionSuccess, setActionSuccess] = useState('');

  const fetchIncidents = useCallback(async () => {
    try {
      setLoadingIncidents(true);
      const q = incidentFilter ? `?status=${encodeURIComponent(incidentFilter)}` : '';
      const res = await fetch(`/api/admin/incidents${q}`);
      const data = await res.json();
      if (res.ok) setIncidents(data.incidents || []);
    } catch {
      // non-fatal
    } finally {
      setLoadingIncidents(false);
    }
  }, [incidentFilter]);

  const fetchResponders = useCallback(async () => {
    try {
      setLoadingResponders(true);
      const res = await fetch(`/api/admin/responders?status=${statusFilter}`);
      const data = await res.json();
      if (res.ok) {
        setResponders(data.responders || []);
        setResponderError('');
      } else {
        setResponderError(data.error?.message || 'Failed to fetch responders');
      }
    } catch {
      setResponderError('Network error loading responder applications');
    } finally {
      setLoadingResponders(false);
    }
  }, [statusFilter]);

  const fetchUsers = useCallback(async () => {
    try {
      setLoadingUsers(true);
      const params = new URLSearchParams();
      if (flaggedOnly) params.set('flaggedOnly', 'true');
      if (userQuery.trim()) params.set('q', userQuery.trim());
      const res = await fetch(`/api/admin/users?${params.toString()}`);
      const data = await res.json();
      if (res.ok) setUsers(data.users || []);
    } catch {
      // non-fatal
    } finally {
      setLoadingUsers(false);
    }
  }, [flaggedOnly, userQuery]);

  const fetchReports = useCallback(async () => {
    try {
      setLoadingReports(true);
      const q = reportFilter ? `?status=${encodeURIComponent(reportFilter)}` : '';
      const res = await fetch(`/api/admin/reports${q}`);
      const data = await res.json();
      if (res.ok) setReports(data.reports || []);
    } catch {
      // non-fatal
    } finally {
      setLoadingReports(false);
    }
  }, [reportFilter]);

  const fetchAnalytics = useCallback(async () => {
    try {
      setLoadingAnalytics(true);
      const [scRes, hmRes, hsRes] = await Promise.all([
        fetch('/api/admin/analytics/scorecards?days=30'),
        fetch('/api/admin/analytics/heatmap?days=30'),
        fetch('/api/admin/analytics/hotspots?days=30'),
      ]);
      const [scData, hmData, hsData] = await Promise.all([scRes.json(), hmRes.json(), hsRes.json()]);
      if (scRes.ok) setScorecards(scData);
      if (hmRes.ok) setHeatmap(hmData);
      if (hsRes.ok) setHotspots(hsData);
    } catch {
      // non-fatal
    } finally {
      setLoadingAnalytics(false);
    }
  }, []);

  const fetchAuditLogs = useCallback(async () => {
    try {
      setLoadingLogs(true);
      const res = await fetch('/api/admin/audit-logs');
      const data = await res.json();
      if (res.ok) setAuditLogs(data.auditLogs || []);
    } catch {
      // non-fatal
    } finally {
      setLoadingLogs(false);
    }
  }, []);

  useEffect(() => {
    if (activeTab === 'incidents') fetchIncidents();
    else if (activeTab === 'queue') fetchResponders();
    else if (activeTab === 'users') fetchUsers();
    else if (activeTab === 'reports') fetchReports();
    else if (activeTab === 'analytics') fetchAnalytics();
    else if (activeTab === 'audit') fetchAuditLogs();
  }, [activeTab, fetchIncidents, fetchResponders, fetchUsers, fetchReports, fetchAnalytics, fetchAuditLogs]);

  // Real-time Socket.io admin:join-live room
  useEffect(() => {
    const socket = acquireAdminSocket();

    const onConnect = () => {
      socket.emit('admin:join-live', (ack) => {
        setSocketConnected(Boolean(ack?.ok));
      });
    };
    const onDisconnect = () => setSocketConnected(false);
    const onIncidentUpdate = (payload) => {
      setLiveBanner(`Incident #${payload?.incidentId?.slice(-6).toUpperCase()} -> ${payload?.status}`);
      fetchIncidents();
    };
    const onAbuseAlert = (payload) => {
      setLiveBanner(`Abuse alert: ${payload?.pattern || payload?.action}`);
      if (activeTab === 'users') fetchUsers();
    };
    const onReportCreated = (payload) => {
      setLiveBanner(`New safety report (${payload?.reason})`);
      if (activeTab === 'reports') fetchReports();
    };

    if (socket.connected) onConnect();
    socket.on('connect', onConnect);
    socket.on('disconnect', onDisconnect);
    socket.on('admin:incident-update', onIncidentUpdate);
    socket.on('admin:abuse-alert', onAbuseAlert);
    socket.on('admin:report-created', onReportCreated);

    return () => {
      socket.off('connect', onConnect);
      socket.off('disconnect', onDisconnect);
      socket.off('admin:incident-update', onIncidentUpdate);
      socket.off('admin:abuse-alert', onAbuseAlert);
      socket.off('admin:report-created', onReportCreated);
      releaseAdminSocket();
    };
  }, [activeTab, fetchIncidents, fetchUsers, fetchReports]);

  const handleVerify = async (profileId, status, reason = '') => {
    try {
      setVerifyingId(profileId);
      setResponderError('');
      setResponderSuccess('');
      const res = await fetch(`/api/admin/responders/${profileId}/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status, rejectionReason: reason }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error?.message || 'Verification action failed');
      setResponderSuccess(
        status === 'verified' ? 'Responder application APPROVED successfully' : 'Responder application REJECTED'
      );
      setRejectingProfile(null);
      setRejectionReason('');
      fetchResponders();
    } catch (err) {
      setResponderError(err.message);
    } finally {
      setVerifyingId(null);
    }
  };

  const handleOverrideIncident = async (e) => {
    e.preventDefault();
    if (!overrideTarget) return;
    setActionError('');
    setActionSuccess('');
    try {
      const res = await fetch(`/api/admin/incidents/${overrideTarget._id}/override`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ toStatus: overrideStatus, note: overrideNote }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error?.message || 'Override failed');
      setActionSuccess(data.message);
      setOverrideTarget(null);
      setOverrideNote('');
      fetchIncidents();
    } catch (err) {
      setActionError(err.message);
    }
  };

  const handleModerateUser = async (userId, payload) => {
    setActionError('');
    setActionSuccess('');
    try {
      const res = await fetch(`/api/admin/users/${userId}/restriction`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error?.message || 'Moderation failed');
      setActionSuccess(data.message);
      fetchUsers();
    } catch (err) {
      setActionError(err.message);
    }
  };

  const handleReviewReport = async (reportId, status) => {
    setActionError('');
    setActionSuccess('');
    try {
      const res = await fetch(`/api/admin/reports/${reportId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status, resolutionNote: `Marked ${status} by Safety Authority` }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error?.message || 'Failed to update report');
      setActionSuccess(data.message);
      fetchReports();
    } catch (err) {
      setActionError(err.message);
    }
  };

  const tabs = [
    { id: 'incidents', label: 'Live Incidents', icon: Activity },
    { id: 'queue', label: 'Responder Queue', icon: Users },
    { id: 'users', label: 'Users & Abuse', icon: UserX },
    { id: 'reports', label: 'Safety Reports', icon: Flag },
    { id: 'analytics', label: 'Analytics & Hotspots', icon: BarChart3 },
    { id: 'audit', label: 'Audit Logs', icon: History },
  ];

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      {/* Admin Top Header */}
      <header className="border-b border-amber-500/20 bg-slate-900/80 backdrop-blur-md sticky top-0 z-50">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-amber-500/10 border border-amber-500/30 flex items-center justify-center text-amber-400">
              <ShieldAlert className="w-6 h-6" />
            </div>
            <div>
              <span className="font-bold text-lg text-slate-100 tracking-tight">Safety Authority Console</span>
              <span
                className={`ml-2 inline-flex items-center gap-1 text-xs font-semibold px-2 py-0.5 rounded-full border ${
                  socketConnected
                    ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-400'
                    : 'bg-amber-500/10 border-amber-500/30 text-amber-400'
                }`}
              >
                {socketConnected ? <Wifi className="w-3 h-3" /> : <WifiOff className="w-3 h-3" />}
                {socketConnected ? 'Live Sync' : 'Connecting'}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 sm:gap-4">
            <div className="flex items-center gap-2 px-2.5 sm:px-3 py-1.5 rounded-lg bg-slate-800/80 border border-amber-500/20 text-xs sm:text-sm text-slate-300 max-w-[140px] sm:max-w-none">
              <ShieldCheck className="w-4 h-4 text-amber-400 shrink-0" />
              <span className="truncate">{adminUser?.name}</span>
              <span className="hidden sm:inline text-xs px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 font-mono">ADMIN</span>
            </div>
            <button
              onClick={logout}
              aria-label="Logout"
              className="flex items-center gap-2 px-3 py-2 sm:px-3.5 sm:py-1.5 rounded-lg bg-red-500/10 hover:bg-red-500/20 border border-red-500/30 text-red-400 text-sm font-medium transition-colors"
            >
              <LogOut className="w-4 h-4" />
              <span className="hidden sm:inline">Logout</span>
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6">
        {liveBanner && (
          <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-300 text-xs flex items-center justify-between">
            <span>Live update: {liveBanner}</span>
            <button onClick={() => setLiveBanner('')} className="text-amber-400 hover:text-amber-200">
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {actionError && (
          <div className="p-4 rounded-xl bg-red-500/10 border border-red-500/30 flex items-center gap-3 text-red-400 text-sm">
            <AlertCircle className="w-5 h-5 shrink-0" />
            <span>{actionError}</span>
          </div>
        )}

        {actionSuccess && (
          <div className="p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/30 flex items-center gap-3 text-emerald-400 text-sm">
            <Check className="w-5 h-5 shrink-0" />
            <span>{actionSuccess}</span>
          </div>
        )}

        {/* Navigation Tabs */}
        <div className="flex overflow-x-auto border-b border-slate-800 gap-1 sm:gap-2 pb-1 md:pb-0">
          {tabs.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              onClick={() => setActiveTab(id)}
              className={`flex items-center gap-2 px-3.5 sm:px-4 py-3 font-semibold text-xs sm:text-sm border-b-2 transition-all whitespace-nowrap shrink-0 min-h-[44px] ${
                activeTab === id
                  ? 'border-amber-500 text-amber-400 bg-amber-500/5'
                  : 'border-transparent text-slate-400 hover:text-slate-200'
              }`}
            >
              <Icon className="w-4 h-4" />
              {label}
            </button>
          ))}
        </div>

        {/* 1. Live Incidents Tab */}
        {activeTab === 'incidents' && (
          <div className="space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-slate-900 border border-slate-800 p-6 rounded-2xl">
              <div>
                <h2 className="text-xl font-bold text-slate-100">Emergency Incidents Monitor</h2>
                <p className="text-sm text-slate-400 mt-1">Real-time incident status and Safety Authority override controls</p>
              </div>
              <div className="flex items-center gap-2">
                <select
                  value={incidentFilter}
                  onChange={(e) => setIncidentFilter(e.target.value)}
                  className="bg-slate-800 border border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-200"
                >
                  <option value="">All Statuses</option>
                  <option value="RESPONDER_SEARCHING">Searching</option>
                  <option value="ESCALATED">Escalated</option>
                  <option value="RESPONDER_ASSIGNED">Assigned</option>
                  <option value="EN_ROUTE">En Route</option>
                  <option value="RESPONDER_REACHED">Reached</option>
                  <option value="RESOLVED">Resolved</option>
                  <option value="CANCELLED">Cancelled</option>
                  <option value="EXPIRED">Expired</option>
                </select>
                <button
                  onClick={fetchIncidents}
                  className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300"
                >
                  <RefreshCw className={`w-4 h-4 ${loadingIncidents ? 'animate-spin' : ''}`} />
                </button>
              </div>
            </div>

            {loadingIncidents ? (
              <div className="text-center py-12 text-slate-500">Loading incidents...</div>
            ) : incidents.length === 0 ? (
              <div className="text-center py-12 bg-slate-900/50 border border-slate-800 rounded-2xl text-slate-400">
                No incidents found for the selected filter.
              </div>
            ) : (
              <div className="space-y-3">
                {incidents.map((inc) => (
                  <div
                    key={inc._id}
                    className="bg-slate-900 border border-slate-800 rounded-2xl p-5 flex flex-col md:flex-row md:items-center justify-between gap-4"
                  >
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs font-mono text-slate-500">#{inc._id.slice(-6).toUpperCase()}</span>
                        <span className="font-bold text-slate-100">{inc.category}</span>
                        <span className="text-xs px-2.5 py-0.5 rounded-full bg-amber-500/10 border border-amber-500/30 text-amber-300 font-semibold">
                          {inc.status}
                        </span>
                        {inc.escalationTier >= 2 && (
                          <span className="text-xs px-2 py-0.5 rounded-full bg-red-500/10 border border-red-500/30 text-red-300">
                            Tier {inc.escalationTier}
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-slate-400">
                        Citizen: <span className="text-slate-200">{inc.userId?.name || 'Unknown'}</span> ({inc.userId?.email})
                        {inc.primaryResponderId ? ` • Responder: ${inc.primaryResponderId.name}` : ' • Unassigned'}
                      </div>
                      <div className="text-[11px] text-slate-500 font-mono">
                        {new Date(inc.createdAt).toLocaleString()}
                      </div>
                    </div>

                    <button
                      onClick={() => {
                        setOverrideTarget(inc);
                        setOverrideStatus('RESOLVED');
                      }}
                      className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-amber-300 text-xs font-semibold shrink-0"
                    >
                      Override Status
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* 2. Verification Queue Tab */}
        {activeTab === 'queue' && (
          <div className="space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-slate-900 border border-slate-800 p-6 rounded-2xl">
              <div>
                <h2 className="text-xl font-bold text-slate-100 flex items-center gap-2">
                  <ShieldCheck className="w-5 h-5 text-amber-400" />
                  Responder Verification Queue
                </h2>
                <p className="text-sm text-slate-400 mt-1">
                  Review applicant credentials and approve or reject community responders (PRD W3)
                </p>
              </div>
              <div className="flex items-center gap-1 bg-slate-800/80 border border-slate-700 p-1 rounded-xl">
                {['pending', 'verified', 'rejected'].map((st) => (
                  <button
                    key={st}
                    onClick={() => setStatusFilter(st)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold capitalize transition-colors ${
                      statusFilter === st
                        ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {st}
                  </button>
                ))}
              </div>
            </div>

            {responderError && (
              <div className="p-4 rounded-xl bg-red-500/10 border border-red-500/30 flex items-center gap-3 text-red-400 text-sm">
                <AlertCircle className="w-5 h-5 shrink-0" />
                <span>{responderError}</span>
              </div>
            )}

            {responderSuccess && (
              <div className="p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/30 flex items-center gap-3 text-emerald-400 text-sm">
                <Check className="w-5 h-5 shrink-0" />
                <span>{responderSuccess}</span>
              </div>
            )}

            {loadingResponders ? (
              <div className="text-center py-12 text-slate-500">Loading responder applications...</div>
            ) : responders.length === 0 ? (
              <div className="text-center py-12 bg-slate-900/50 border border-slate-800 rounded-2xl p-8 text-slate-400">
                No responder applications found under filter: <strong className="text-slate-200 capitalize">{statusFilter}</strong>
              </div>
            ) : (
              <div className="space-y-4">
                {responders.map((profile) => (
                  <div
                    key={profile._id}
                    className="bg-slate-900 border border-slate-800 rounded-2xl p-6 shadow-lg flex flex-col md:flex-row md:items-center justify-between gap-6"
                  >
                    <div className="space-y-2">
                      <div className="flex items-center gap-3">
                        <span className="font-bold text-lg text-slate-100">{profile.userId?.name || 'Applicant'}</span>
                        <span className="text-xs px-2 py-0.5 rounded-full bg-slate-800 border border-slate-700 text-slate-300">
                          {profile.userId?.email}
                        </span>
                        <span className="text-xs font-semibold px-2.5 py-0.5 rounded-full capitalize border bg-slate-800 border-slate-700 text-amber-300">
                          {profile.verificationStatus}
                        </span>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-x-6 gap-y-1 text-xs text-slate-400 pt-1">
                        <div><strong className="text-slate-300">Phone:</strong> {profile.applicationDetails?.phone || 'N/A'}</div>
                        <div><strong className="text-slate-300">Organization:</strong> {profile.applicationDetails?.organization || 'Individual'}</div>
                        <div><strong className="text-slate-300">Reliability:</strong> {profile.reliabilityScore}/100</div>
                      </div>
                      {profile.rejectionReason && (
                        <div className="text-xs text-red-400 bg-red-500/10 p-2.5 rounded-xl border border-red-500/20 mt-2">
                          <strong>Rejection Reason:</strong> {profile.rejectionReason}
                        </div>
                      )}
                    </div>

                    <div className="flex items-center gap-3 shrink-0 self-end md:self-center">
                      {profile.verificationStatus !== 'verified' && (
                        <button
                          onClick={() => handleVerify(profile._id, 'verified')}
                          disabled={verifyingId === profile._id}
                          className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-medium text-xs disabled:opacity-50"
                        >
                          <CheckCircle2 className="w-4 h-4" /> Approve / Verify
                        </button>
                      )}
                      {profile.verificationStatus !== 'rejected' && (
                        <button
                          onClick={() => setRejectingProfile(profile)}
                          disabled={verifyingId === profile._id}
                          className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-red-500/10 hover:bg-red-500/20 text-red-400 border border-red-500/30 text-xs font-medium disabled:opacity-50"
                        >
                          <XCircle className="w-4 h-4" /> Reject
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* 3. Users & Abuse Review Tab */}
        {activeTab === 'users' && (
          <div className="space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-slate-900 border border-slate-800 p-6 rounded-2xl">
              <div>
                <h2 className="text-xl font-bold text-slate-100">Users & Abuse Review</h2>
                <p className="text-sm text-slate-400 mt-1">Inspect flagged accounts and apply temporary restrictions</p>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <input
                  type="text"
                  value={userQuery}
                  onChange={(e) => setUserQuery(e.target.value)}
                  placeholder="Search name or email..."
                  className="bg-slate-800 border border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-200"
                />
                <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={flaggedOnly}
                    onChange={(e) => setFlaggedOnly(e.target.checked)}
                    className="rounded border-slate-600"
                  />
                  Flagged Only
                </label>
                <button
                  onClick={fetchUsers}
                  className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300"
                >
                  <RefreshCw className={`w-4 h-4 ${loadingUsers ? 'animate-spin' : ''}`} />
                </button>
              </div>
            </div>

            {loadingUsers ? (
              <div className="text-center py-12 text-slate-500">Loading users...</div>
            ) : users.length === 0 ? (
              <div className="text-center py-12 bg-slate-900/50 border border-slate-800 rounded-2xl text-slate-400">
                No matching user accounts found.
              </div>
            ) : (
              <div className="space-y-3">
                {users.map((u) => {
                  const isRestricted = u.restrictedUntil && new Date(u.restrictedUntil) > new Date();
                  return (
                    <div
                      key={u._id}
                      className="bg-slate-900 border border-slate-800 rounded-2xl p-5 flex flex-col md:flex-row md:items-center justify-between gap-4"
                    >
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-bold text-slate-100">{u.name}</span>
                          <span className="text-xs text-slate-400">{u.email}</span>
                          <span className="text-xs px-2 py-0.5 rounded bg-slate-800 text-slate-300 font-mono">{u.role}</span>
                          {u.abuseFlag && (
                            <span className="text-xs px-2 py-0.5 rounded-full bg-red-500/20 text-red-300 border border-red-500/30 font-semibold">
                              Abuse Flagged
                            </span>
                          )}
                          {isRestricted && (
                            <span className="text-xs px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-300 border border-amber-500/30">
                              Restricted until {new Date(u.restrictedUntil).toLocaleString()}
                            </span>
                          )}
                        </div>
                      </div>

                      {u.role !== 'admin' && (
                        <div className="flex flex-wrap items-center gap-2">
                          {u.abuseFlag && (
                            <button
                              onClick={() => handleModerateUser(u._id, { clearAbuseFlag: true, reason: 'Cleared by admin' })}
                              className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-semibold"
                            >
                              Clear Flag
                            </button>
                          )}
                          {isRestricted ? (
                            <button
                              onClick={() => handleModerateUser(u._id, { clearRestriction: true, reason: 'Restriction lifted' })}
                              className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold"
                            >
                              Unrestrict
                            </button>
                          ) : (
                            <button
                              onClick={() => handleModerateUser(u._id, { restrictHours: 24, reason: '24h abuse restriction' })}
                              className="px-3 py-1.5 rounded-xl bg-red-500/10 hover:bg-red-500/20 border border-red-500/30 text-red-300 text-xs font-semibold"
                            >
                              Restrict 24h
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* 4. Safety Reports Tab */}
        {activeTab === 'reports' && (
          <div className="space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-slate-900 border border-slate-800 p-6 rounded-2xl">
              <div>
                <h2 className="text-xl font-bold text-slate-100">Incident Safety & Conduct Reports</h2>
                <p className="text-sm text-slate-400 mt-1">Review participant reports and trigger responder reputation updates</p>
              </div>
              <div className="flex items-center gap-2">
                {['open', 'under_review', 'resolved', 'dismissed'].map((st) => (
                  <button
                    key={st}
                    onClick={() => setReportFilter(st)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold capitalize ${
                      reportFilter === st
                        ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                        : 'bg-slate-800 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {st.replace('_', ' ')}
                  </button>
                ))}
              </div>
            </div>

            {loadingReports ? (
              <div className="text-center py-12 text-slate-500">Loading reports...</div>
            ) : reports.length === 0 ? (
              <div className="text-center py-12 bg-slate-900/50 border border-slate-800 rounded-2xl text-slate-400">
                No reports found under status: {reportFilter}.
              </div>
            ) : (
              <div className="space-y-3">
                {reports.map((rep) => (
                  <div
                    key={rep._id}
                    className="bg-slate-900 border border-slate-800 rounded-2xl p-5 flex flex-col md:flex-row md:items-center justify-between gap-4"
                  >
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="px-2 py-0.5 rounded bg-rose-500/20 text-rose-300 text-xs font-bold uppercase">
                          {rep.reason}
                        </span>
                        <span className="text-xs text-slate-400">
                          Incident #{rep.incidentId?._id?.slice(-6).toUpperCase()} ({rep.incidentId?.category})
                        </span>
                        <span className="text-xs px-2 py-0.5 rounded-full bg-slate-800 text-slate-300">{rep.status}</span>
                      </div>
                      <div className="text-xs text-slate-300">{rep.details || 'No additional details provided.'}</div>
                      <div className="text-[11px] text-slate-500">
                        Reporter: {rep.reporterId?.name} • Reported: {rep.reportedUserId?.name || 'N/A'}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      {rep.status === 'open' && (
                        <button
                          onClick={() => handleReviewReport(rep._id, 'under_review')}
                          className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-semibold"
                        >
                          Under Review
                        </button>
                      )}
                      {['open', 'under_review'].includes(rep.status) && (
                        <>
                          <button
                            onClick={() => handleReviewReport(rep._id, 'resolved')}
                            className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold"
                          >
                            Substantiate
                          </button>
                          <button
                            onClick={() => handleReviewReport(rep._id, 'dismissed')}
                            className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-400 text-xs font-semibold"
                          >
                            Dismiss
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* 5. Analytics, Heatmap & Statistical Hotspots Tab */}
        {activeTab === 'analytics' && (
          <div className="space-y-6">
            <div className="flex items-center justify-between bg-slate-900 border border-slate-800 p-6 rounded-2xl">
              <div>
                <h2 className="text-xl font-bold text-slate-100">Response Scorecards & Statistical Hotspots</h2>
                <p className="text-sm text-slate-400 mt-1">
                  30-day real database metrics, privacy-preserving grid heatmap (k &ge; 3), and statistical Z-score hotspots
                </p>
              </div>
              <button
                onClick={fetchAnalytics}
                className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300"
              >
                <RefreshCw className={`w-4 h-4 ${loadingAnalytics ? 'animate-spin' : ''}`} />
              </button>
            </div>

            {loadingAnalytics && !scorecards ? (
              <div className="text-center py-12 text-slate-500">Computing analytics...</div>
            ) : (
              <>
                {scorecards && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                    <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5">
                      <div className="text-xs text-slate-400 uppercase font-semibold">Total Incidents (30d)</div>
                      <div className="text-2xl font-black text-slate-100 mt-1">{scorecards.totalIncidents}</div>
                      <div className="text-xs text-slate-500 mt-1">{scorecards.activeCount} active</div>
                    </div>
                    <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5">
                      <div className="text-xs text-slate-400 uppercase font-semibold">Acceptance / Resolution</div>
                      <div className="text-2xl font-black text-emerald-400 mt-1">{scorecards.acceptanceRate}%</div>
                      <div className="text-xs text-slate-500 mt-1">{scorecards.resolutionRate}% resolved</div>
                    </div>
                    <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5">
                      <div className="text-xs text-slate-400 uppercase font-semibold">Avg Time to Accept</div>
                      <div className="text-2xl font-black text-cyan-400 mt-1">
                        {scorecards.avgTimeToAcceptSeconds !== null ? `${scorecards.avgTimeToAcceptSeconds}s` : '—'}
                      </div>
                      <div className="text-xs text-slate-500 mt-1">SOS → Accept</div>
                    </div>
                    <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5">
                      <div className="text-xs text-slate-400 uppercase font-semibold">Avg Time to Reach</div>
                      <div className="text-2xl font-black text-amber-400 mt-1">
                        {scorecards.avgTimeToReachSeconds !== null ? `${scorecards.avgTimeToReachSeconds}s` : '—'}
                      </div>
                      <div className="text-xs text-slate-500 mt-1">Accept → Reached</div>
                    </div>
                  </div>
                )}

                <AnalyticsMap heatmap={heatmap} hotspots={hotspots} />

                <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                  {/* Privacy-preserving Heatmap */}
                  <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6 space-y-4">
                    <div className="flex items-center justify-between">
                      <h3 className="text-base font-bold text-slate-100 flex items-center gap-2">
                        <MapPin className="w-4 h-4 text-cyan-400" />
                        Privacy-Preserving Grid Heatmap
                      </h3>
                      <span className="text-[11px] px-2 py-0.5 rounded-full bg-cyan-500/10 border border-cyan-500/30 text-cyan-300">
                        k &ge; {heatmap?.minCellCount || 3} threshold
                      </span>
                    </div>
                    <p className="text-xs text-slate-400">
                      {heatmap?.suppressedCellCount || 0} small cells ({heatmap?.suppressedIncidentCount || 0} incidents) suppressed to prevent re-identification.
                    </p>
                    {!heatmap?.cells?.length ? (
                      <div className="text-xs text-slate-500 py-6 text-center">No grid cells meet the k-anonymity threshold yet.</div>
                    ) : (
                      <div className="space-y-2">
                        {heatmap.cells.map((cell) => (
                          <div
                            key={cell.cellId}
                            className="p-3 rounded-xl bg-slate-800/60 border border-slate-700/60 flex items-center justify-between text-xs"
                          >
                            <div>
                              <div className="font-mono text-slate-200">
                                Cell ({cell.centerLat}, {cell.centerLng})
                              </div>
                              <div className="text-slate-400">
                                Top category: {cell.topCategory} • Peak UTC hour: {cell.peakHourUtc}:00
                              </div>
                            </div>
                            <span className="px-2.5 py-1 rounded-lg bg-cyan-500/20 text-cyan-300 font-bold">
                              {cell.count} incidents
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Statistical Hotspot Detection */}
                  <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6 space-y-4">
                    <div className="flex items-center justify-between">
                      <h3 className="text-base font-bold text-slate-100 flex items-center gap-2">
                        <Flame className="w-4 h-4 text-amber-400" />
                        Statistical Hotspot Detection
                      </h3>
                      <span className="text-[11px] px-2 py-0.5 rounded-full bg-amber-500/10 border border-amber-500/30 text-amber-300">
                        Z-score &ge; {hotspots?.zThreshold || 1.5}
                      </span>
                    </div>
                    <p className="text-xs text-slate-400">
                      Method: {hotspots?.methodology || 'statistical_zscore'} (mean={hotspots?.meanCellCount || 0}, sd={hotspots?.stdDevCellCount || 0}).
                    </p>
                    {!hotspots?.hotspots?.length ? (
                      <div className="text-xs text-slate-500 py-6 text-center">No statistical hotspots detected above threshold.</div>
                    ) : (
                      <div className="space-y-2">
                        {hotspots.hotspots.map((hs) => (
                          <div
                            key={hs.cellId}
                            className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 flex items-center justify-between text-xs"
                          >
                            <div>
                              <div className="font-mono text-amber-200">
                                Hotspot ({hs.centerLat}, {hs.centerLng})
                              </div>
                              <div className="text-amber-300/80">
                                {hs.topCategory} • {hs.count} incidents • Peak {hs.peakHourUtc}:00 UTC
                              </div>
                            </div>
                            <span className="px-2.5 py-1 rounded-lg bg-amber-500/20 text-amber-200 font-bold">
                              z = {hs.zScore}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </>
            )}
          </div>
        )}

        {/* 6. Audit Logs Tab */}
        {activeTab === 'audit' && (
          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6 shadow-lg space-y-6">
            <div className="flex items-center justify-between pb-4 border-b border-slate-800">
              <div>
                <h2 className="text-xl font-bold text-slate-100 flex items-center gap-2">
                  <History className="w-5 h-5 text-amber-400" />
                  System & Admin Audit Logs
                </h2>
                <p className="text-sm text-slate-400 mt-1">Full immutable audit trail of state changes and admin actions (§21.7)</p>
              </div>
              <button
                onClick={fetchAuditLogs}
                className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700"
              >
                <RefreshCw className="w-4 h-4" />
              </button>
            </div>

            {loadingLogs ? (
              <div className="text-center py-12 text-slate-500">Loading audit logs...</div>
            ) : auditLogs.length === 0 ? (
              <div className="text-center py-12 text-slate-400">No audit logs recorded yet.</div>
            ) : (
              <div className="space-y-3">
                {auditLogs.map((log) => (
                  <div
                    key={log._id}
                    className="p-4 rounded-xl bg-slate-800/60 border border-slate-700/60 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
                  >
                    <div className="space-y-1">
                      <div className="flex items-center gap-2 font-mono">
                        <span className="px-2 py-0.5 rounded bg-amber-500/20 text-amber-300 font-bold uppercase">
                          {log.action}
                        </span>
                        <span className="text-slate-400">by {log.actorId?.name || log.actorType}</span>
                      </div>
                      <div className="text-slate-400">
                        Target: {log.targetType} ({log.targetId})
                      </div>
                      {log.metadata && (
                        <div className="text-slate-500 font-mono text-[11px]">
                          Metadata: {JSON.stringify(log.metadata)}
                        </div>
                      )}
                    </div>
                    <div className="text-slate-500 font-mono shrink-0">
                      {new Date(log.createdAt).toLocaleString()}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </main>

      {/* Rejection Reason Modal */}
      {rejectingProfile && (
        <div className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-md p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-slate-100">Reject Responder Application</h3>
              <button onClick={() => setRejectingProfile(null)} className="p-1 text-slate-400 hover:bg-slate-800 rounded-lg">
                <X className="w-5 h-5" />
              </button>
            </div>
            <p className="text-sm text-slate-400">
              Specify the reason for rejecting <strong>{rejectingProfile.userId?.name}</strong>:
            </p>
            <textarea
              rows={3}
              value={rejectionReason}
              onChange={(e) => setRejectionReason(e.target.value)}
              placeholder="e.g. Identity document unreadable..."
              className="w-full bg-slate-800 border border-slate-700 rounded-xl p-3 text-sm text-slate-100 focus:outline-none focus:border-red-500 resize-none"
            />
            <div className="flex justify-end gap-3 pt-2">
              <button
                onClick={() => setRejectingProfile(null)}
                className="px-4 py-2 rounded-xl bg-slate-800 text-slate-300 text-sm font-medium"
              >
                Cancel
              </button>
              <button
                onClick={() => handleVerify(rejectingProfile._id, 'rejected', rejectionReason)}
                className="px-4 py-2 rounded-xl bg-red-600 hover:bg-red-500 text-white text-sm font-medium"
              >
                Confirm Rejection
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Incident Override Modal */}
      {overrideTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={handleOverrideIncident}
            className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-md p-6 shadow-2xl space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-slate-100">
                Override Incident #{overrideTarget._id.slice(-6).toUpperCase()}
              </h3>
              <button
                type="button"
                onClick={() => setOverrideTarget(null)}
                className="p-1 text-slate-400 hover:bg-slate-800 rounded-lg"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="space-y-2">
              <label className="text-xs font-semibold text-slate-400 uppercase">Target Status</label>
              <select
                value={overrideStatus}
                onChange={(e) => setOverrideStatus(e.target.value)}
                className="w-full bg-slate-800 border border-slate-700 rounded-xl px-3 py-2 text-sm text-slate-100"
              >
                <option value="RESOLVED">RESOLVED</option>
                <option value="CANCELLED">CANCELLED</option>
                <option value="EXPIRED">EXPIRED</option>
                <option value="ESCALATED">ESCALATED</option>
                <option value="RESPONDER_SEARCHING">RESPONDER_SEARCHING (Reopen)</option>
              </select>
            </div>
            <div className="space-y-2">
              <label className="text-xs font-semibold text-slate-400 uppercase">Audit Note (required)</label>
              <textarea
                rows={3}
                required
                minLength={3}
                value={overrideNote}
                onChange={(e) => setOverrideNote(e.target.value)}
                placeholder="Reason for Safety Authority state override..."
                className="w-full bg-slate-800 border border-slate-700 rounded-xl p-3 text-sm text-slate-100 resize-none"
              />
            </div>
            <div className="flex justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setOverrideTarget(null)}
                className="px-4 py-2 rounded-xl bg-slate-800 text-slate-300 text-sm"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-sm font-bold"
              >
                Apply Override
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
