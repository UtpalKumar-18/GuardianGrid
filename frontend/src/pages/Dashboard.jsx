import React, { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { Shield, LogOut, User, Users, Settings, ShieldAlert, CheckCircle, Clock, AlertTriangle, History, ChevronRight } from 'lucide-react';
import TrustedContactsTab from '../components/TrustedContactsTab';
import ProfileTab from '../components/ProfileTab';
import ResponderTab from '../components/ResponderTab';
import SOSTriggerOverlay from '../components/SOSTriggerOverlay';

export default function Dashboard() {
  const { user, logout } = useAuth();
  const [activeTab, setActiveTab] = useState('overview');
  const [isSOSOverlayOpen, setIsSOSOverlayOpen] = useState(false);
  const [historyIncidents, setHistoryIncidents] = useState([]);
  const [historyLoading, setHistoryLoading] = useState(false);

  useEffect(() => {
    if (activeTab !== 'history') return;
    const loadHistory = async () => {
      try {
        setHistoryLoading(true);
        const res = await fetch('/api/incidents/history');
        const data = await res.json();
        if (res.ok) setHistoryIncidents(data.incidents || []);
      } catch {
        // Non-fatal
      } finally {
        setHistoryLoading(false);
      }
    };
    loadHistory();
  }, [activeTab]);

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      {/* Header Bar */}
      <header className="border-b border-slate-800 bg-slate-900/60 backdrop-blur-md sticky top-0 z-50">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-cyan-500/10 border border-cyan-500/30 flex items-center justify-center text-cyan-400">
              <Shield className="w-6 h-6" />
            </div>
            <div>
              <span className="font-bold text-lg text-slate-100 tracking-tight">GuardianGrid</span>
              <span className="ml-2 text-xs font-semibold px-2 py-0.5 rounded-full bg-cyan-500/10 border border-cyan-500/30 text-cyan-400">
                Real-Time Active
              </span>
            </div>
          </div>

          <div className="flex items-center gap-4">
            <div className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-slate-800/80 border border-slate-700/60 text-sm text-slate-300">
              <User className="w-4 h-4 text-cyan-400" />
              <span>{user?.name}</span>
              <span className="text-xs px-1.5 py-0.5 rounded bg-slate-700 text-slate-300 font-mono">
                {user?.role}
              </span>
            </div>
            <button
              onClick={logout}
              className="flex items-center gap-2 px-3.5 py-1.5 rounded-lg bg-red-500/10 hover:bg-red-500/20 border border-red-500/30 text-red-400 text-sm font-medium transition-colors"
            >
              <LogOut className="w-4 h-4" />
              <span>Logout</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Container */}
      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        {/* Prominent SOS Emergency Trigger Banner */}
        <div className="mb-8 p-6 rounded-3xl bg-gradient-to-r from-red-950/80 via-slate-900 to-rose-950/80 border-2 border-red-500/40 shadow-2xl flex flex-col sm:flex-row items-center justify-between gap-6">
          <div className="flex items-center gap-4">
            <div className="w-16 h-16 rounded-2xl bg-red-500/20 border border-red-500/40 flex items-center justify-center text-red-500 shrink-0">
              <AlertTriangle className="w-9 h-9 animate-pulse" />
            </div>
            <div>
              <h2 className="text-2xl font-black text-slate-100 uppercase tracking-tight">Emergency Response Alarm</h2>
              <p className="text-sm text-slate-400 mt-0.5">
                One-tap SOS capture location, notify contacts, and initiate accountable incident tracking
              </p>
            </div>
          </div>

          <button
            onClick={() => setIsSOSOverlayOpen(true)}
            className="w-full sm:w-auto px-8 py-4 rounded-2xl bg-gradient-to-r from-red-600 to-rose-700 hover:from-red-500 hover:to-rose-600 text-white font-black text-lg tracking-wider uppercase transition-all shadow-xl shadow-red-600/30 hover:scale-105 active:scale-95 shrink-0"
          >
            TRIGGER SOS 🚨
          </button>
        </div>

        {/* Navigation Tabs */}
        <div className="flex flex-wrap border-b border-slate-800 mb-8 gap-2">
          <button
            onClick={() => setActiveTab('overview')}
            className={`flex items-center gap-2 px-4 py-3 font-semibold text-sm border-b-2 transition-all ${
              activeTab === 'overview'
                ? 'border-cyan-500 text-cyan-400 bg-cyan-500/5'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <Shield className="w-4 h-4" />
            Overview
          </button>

          <button
            onClick={() => setActiveTab('contacts')}
            className={`flex items-center gap-2 px-4 py-3 font-semibold text-sm border-b-2 transition-all ${
              activeTab === 'contacts'
                ? 'border-cyan-500 text-cyan-400 bg-cyan-500/5'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <Users className="w-4 h-4" />
            Trusted Contacts
          </button>

          <button
            onClick={() => setActiveTab('profile')}
            className={`flex items-center gap-2 px-4 py-3 font-semibold text-sm border-b-2 transition-all ${
              activeTab === 'profile'
                ? 'border-cyan-500 text-cyan-400 bg-cyan-500/5'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <Settings className="w-4 h-4" />
            Profile & Settings
          </button>

          <button
            onClick={() => setActiveTab('responder')}
            className={`flex items-center gap-2 px-4 py-3 font-semibold text-sm border-b-2 transition-all ${
              activeTab === 'responder'
                ? 'border-amber-500 text-amber-400 bg-amber-500/5'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <ShieldAlert className="w-4 h-4" />
            Responder Hub
          </button>

          <button
            onClick={() => setActiveTab('history')}
            className={`flex items-center gap-2 px-4 py-3 font-semibold text-sm border-b-2 transition-all ${
              activeTab === 'history'
                ? 'border-cyan-500 text-cyan-400 bg-cyan-500/5'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <History className="w-4 h-4" />
            Incident History
          </button>
        </div>

        {/* Tab Contents */}
        {activeTab === 'overview' && (
          <div className="space-y-8">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
              <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6 shadow-lg">
                <div className="flex items-center justify-between mb-4">
                  <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">Auth Status</span>
                  <CheckCircle className="w-5 h-5 text-emerald-400" />
                </div>
                <div className="text-2xl font-bold text-emerald-400">Authenticated</div>
                <p className="text-xs text-slate-400 mt-2">HTTP-only JWT Cookies active</p>
              </div>

              <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6 shadow-lg">
                <div className="flex items-center justify-between mb-4">
                  <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">SOS Engine</span>
                  <AlertTriangle className="w-5 h-5 text-red-400" />
                </div>
                <div className="text-2xl font-bold text-red-400">Live Coordination</div>
                <p className="text-xs text-slate-400 mt-2">Real-time SOS lifecycle, escalation &amp; privacy controls</p>
              </div>

              <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6 shadow-lg">
                <div className="flex items-center justify-between mb-4">
                  <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">Emergency Settings</span>
                  <Clock className="w-5 h-5 text-amber-400" />
                </div>
                <div className="text-2xl font-bold text-slate-100">
                  {user?.emergencyPreferences?.sosConfirmSeconds || 4}s Countdown
                </div>
                <p className="text-xs text-slate-400 mt-2">Escalation Tiers: {user?.emergencyPreferences?.escalationTiersEnabled?.join(', ') || '1, 2, 3'}</p>
              </div>
            </div>

            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6 shadow-lg">
              <h2 className="text-xl font-bold text-slate-100 mb-4 flex items-center gap-2">
                <Shield className="w-5 h-5 text-cyan-400" />
                Platform Capabilities
              </h2>

              <div className="space-y-3 text-sm">
                {[
                  { label: 'SOS Trigger — GPS + Idempotency + Multi-Signal Abuse Detection', badge: 'SOS' },
                  { label: 'Trusted Contacts Management (Add / Remove / Priority Order)', badge: 'Contacts' },
                  { label: 'Responder Profiles — Admin Verification + Availability + GPS', badge: 'Responders' },
                  { label: 'Geospatial Discovery, Ranking & Tiered Escalation Worker', badge: 'Dispatch' },
                  { label: 'Atomic "I\'m Responding" Acceptance & Live Socket.io Rooms', badge: 'Real-Time' },
                  { label: 'EN_ROUTE → RESPONDER_REACHED → RESOLVED Lifecycle & Privacy Expiry', badge: 'Lifecycle' },
                  { label: 'Post-Resolution Ratings, Safety Reports & Bayesian Reputation', badge: 'Reputation' },
                  { label: 'Safety Authority Console — Scorecards, Heatmap & Statistical Hotspots', badge: 'Admin' },
                ].map(({ label, badge }) => (
                  <div key={label} className="p-3 rounded-xl bg-slate-800/50 border border-slate-700/50 flex items-center justify-between gap-3">
                    <span className="text-slate-300 text-xs">{label}</span>
                    <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-emerald-500/10 text-emerald-400 border border-emerald-500/30 shrink-0">{badge} ✓</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {activeTab === 'contacts' && <TrustedContactsTab />}
        {activeTab === 'profile' && <ProfileTab />}
        {activeTab === 'responder' && <ResponderTab />}
        {activeTab === 'history' && (
          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6 shadow-lg space-y-4">
            <h2 className="text-xl font-bold text-slate-100 flex items-center gap-2">
              <History className="w-5 h-5 text-cyan-400" />
              Incident History
            </h2>
            {historyLoading ? (
              <div className="text-sm text-slate-500 py-8 text-center">Loading incident history...</div>
            ) : historyIncidents.length === 0 ? (
              <div className="text-sm text-slate-500 py-8 text-center">No incidents recorded yet.</div>
            ) : (
              <div className="space-y-3">
                {historyIncidents.map((inc) => (
                  <Link
                    key={inc._id}
                    to={`/incident/${inc._id}`}
                    className="block p-4 rounded-xl bg-slate-800/60 hover:bg-slate-800 border border-slate-700/60 transition-colors"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div className="space-y-1">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-mono text-slate-400">#{inc._id.slice(-6).toUpperCase()}</span>
                          <span className="font-bold text-sm text-slate-100">{inc.category}</span>
                          <span className="text-xs px-2 py-0.5 rounded-full bg-slate-700 text-slate-200 font-semibold">
                            {inc.status}
                          </span>
                        </div>
                        <div className="text-xs text-slate-400">
                          {new Date(inc.createdAt).toLocaleString()}
                          {inc.primaryResponderId?.name ? ` • Responder: ${inc.primaryResponderId.name}` : ''}
                        </div>
                      </div>
                      <ChevronRight className="w-4 h-4 text-slate-400" />
                    </div>
                  </Link>
                ))}
              </div>
            )}
          </div>
        )}
      </main>

      {/* SOS Trigger Countdown Overlay Modal */}
      <SOSTriggerOverlay
        isOpen={isSOSOverlayOpen}
        onClose={() => setIsSOSOverlayOpen(false)}
      />
    </div>
  );
}
