import React, { useState, useEffect } from 'react';
import { useAdminAuth } from '../context/AdminAuthContext';
import {
  ShieldAlert,
  LogOut,
  CheckCircle2,
  XCircle,
  Clock,
  ShieldCheck,
  Users,
  FileText,
  AlertCircle,
  RefreshCw,
  Search,
  Check,
  X,
  History,
} from 'lucide-react';

export default function AdminDashboard() {
  const { adminUser, logout } = useAdminAuth();
  const [activeTab, setActiveTab] = useState('queue');

  // Responders Queue State
  const [responders, setResponders] = useState([]);
  const [statusFilter, setStatusFilter] = useState('pending');
  const [loadingResponders, setLoadingResponders] = useState(true);
  const [responderError, setResponderError] = useState('');
  const [responderSuccess, setResponderSuccess] = useState('');

  // Rejection Modal State
  const [rejectingProfile, setRejectingProfile] = useState(null);
  const [rejectionReason, setRejectionReason] = useState('');
  const [verifyingId, setVerifyingId] = useState(null);

  // Audit Logs State
  const [auditLogs, setAuditLogs] = useState([]);
  const [loadingLogs, setLoadingLogs] = useState(false);

  const fetchResponders = async () => {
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
    } catch (err) {
      setResponderError('Network error loading responder applications');
    } finally {
      setLoadingResponders(false);
    }
  };

  const fetchAuditLogs = async () => {
    try {
      setLoadingLogs(true);
      const res = await fetch('/api/admin/audit-logs');
      const data = await res.json();
      if (res.ok) {
        setAuditLogs(data.auditLogs || []);
      }
    } catch (err) {
      console.error('Error fetching audit logs:', err);
    } finally {
      setLoadingLogs(false);
    }
  };

  useEffect(() => {
    if (activeTab === 'queue') {
      fetchResponders();
    } else if (activeTab === 'audit') {
      fetchAuditLogs();
    }
  }, [activeTab, statusFilter]);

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
              <span className="ml-2 text-xs font-semibold px-2 py-0.5 rounded-full bg-amber-500/10 border border-amber-500/30 text-amber-400">
                Phase 3 Active
              </span>
            </div>
          </div>

          <div className="flex items-center gap-4">
            <div className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-slate-800/80 border border-amber-500/20 text-sm text-slate-300">
              <ShieldCheck className="w-4 h-4 text-amber-400" />
              <span>{adminUser?.name}</span>
              <span className="text-xs px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 font-mono">
                ADMIN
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

      {/* Main Content */}
      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        {/* Navigation Tabs */}
        <div className="flex flex-wrap border-b border-slate-800 mb-8 gap-2">
          <button
            onClick={() => setActiveTab('queue')}
            className={`flex items-center gap-2 px-4 py-3 font-semibold text-sm border-b-2 transition-all ${
              activeTab === 'queue'
                ? 'border-amber-500 text-amber-400 bg-amber-500/5'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <Users className="w-4 h-4" />
            Responder Verification Queue
          </button>

          <button
            onClick={() => setActiveTab('audit')}
            className={`flex items-center gap-2 px-4 py-3 font-semibold text-sm border-b-2 transition-all ${
              activeTab === 'audit'
                ? 'border-amber-500 text-amber-400 bg-amber-500/5'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <History className="w-4 h-4" />
            Audit Logs
          </button>
        </div>

        {/* Verification Queue View */}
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

              {/* Status Filter Buttons */}
              <div className="flex items-center gap-1 bg-slate-800/80 border border-slate-700 p-1 rounded-xl">
                <button
                  onClick={() => setStatusFilter('pending')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                    statusFilter === 'pending'
                      ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Pending
                </button>
                <button
                  onClick={() => setStatusFilter('verified')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                    statusFilter === 'verified'
                      ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Verified
                </button>
                <button
                  onClick={() => setStatusFilter('rejected')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                    statusFilter === 'rejected'
                      ? 'bg-red-500/20 text-red-300 border border-red-500/40'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Rejected
                </button>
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
                        <span
                          className={`text-xs font-semibold px-2.5 py-0.5 rounded-full capitalize border ${
                            profile.verificationStatus === 'pending'
                              ? 'bg-amber-500/10 text-amber-400 border-amber-500/30'
                              : profile.verificationStatus === 'verified'
                              ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30'
                              : 'bg-red-500/10 text-red-400 border-red-500/30'
                          }`}
                        >
                          {profile.verificationStatus}
                        </span>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-x-6 gap-y-1 text-xs text-slate-400 pt-1">
                        <div><strong className="text-slate-300">Phone:</strong> {profile.applicationDetails?.phone || 'N/A'}</div>
                        <div><strong className="text-slate-300">Organization:</strong> {profile.applicationDetails?.organization || 'Individual'}</div>
                        <div><strong className="text-slate-300">ID Proof:</strong> {profile.applicationDetails?.idProofType || 'Government ID'}</div>
                      </div>

                      {profile.applicationDetails?.notes && (
                        <div className="text-xs text-slate-400 bg-slate-800/60 p-2.5 rounded-xl border border-slate-700/50 mt-2">
                          <strong className="text-slate-300">Notes / Qualifications:</strong> {profile.applicationDetails.notes}
                        </div>
                      )}

                      {profile.rejectionReason && (
                        <div className="text-xs text-red-400 bg-red-500/10 p-2.5 rounded-xl border border-red-500/20 mt-2">
                          <strong>Rejection Reason:</strong> {profile.rejectionReason}
                        </div>
                      )}
                    </div>

                    {/* Action Buttons */}
                    <div className="flex items-center gap-3 shrink-0 self-end md:self-center">
                      {profile.verificationStatus !== 'verified' && (
                        <button
                          onClick={() => handleVerify(profile._id, 'verified')}
                          disabled={verifyingId === profile._id}
                          className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-medium text-xs shadow-lg shadow-emerald-500/20 transition-colors disabled:opacity-50"
                        >
                          <CheckCircle2 className="w-4 h-4" />
                          Approve / Verify
                        </button>
                      )}

                      {profile.verificationStatus !== 'rejected' && (
                        <button
                          onClick={() => setRejectingProfile(profile)}
                          disabled={verifyingId === profile._id}
                          className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-red-500/10 hover:bg-red-500/20 text-red-400 border border-red-500/30 text-xs font-medium transition-colors disabled:opacity-50"
                        >
                          <XCircle className="w-4 h-4" />
                          Reject
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Audit Logs View */}
        {activeTab === 'audit' && (
          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6 shadow-lg space-y-6">
            <div className="flex items-center justify-between pb-4 border-b border-slate-800">
              <div>
                <h2 className="text-xl font-bold text-slate-100 flex items-center gap-2">
                  <History className="w-5 h-5 text-amber-400" />
                  System & Admin Audit Logs
                </h2>
                <p className="text-sm text-slate-400 mt-1">Full immutable audit trail of state changes and admin verification actions (§21.7)</p>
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
              placeholder="e.g. Identity document unreadable, incomplete qualification proof..."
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
                className="px-4 py-2 rounded-xl bg-red-600 hover:bg-red-500 text-white text-sm font-medium shadow-lg shadow-red-500/20"
              >
                Confirm Rejection
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
