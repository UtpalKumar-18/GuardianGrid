import React, { useState, useEffect } from 'react';
import { useAuth } from '../context/AuthContext';
import { User, Settings, ShieldCheck, Eye, Save, Check, AlertCircle } from 'lucide-react';

export default function ProfileTab() {
  const { user, fetchMe } = useAuth();

  const [name, setName] = useState(user?.name || '');
  const [sosConfirmSeconds, setSosConfirmSeconds] = useState(user?.emergencyPreferences?.sosConfirmSeconds || 4);
  const [escalationTiersEnabled, setEscalationTiersEnabled] = useState(
    user?.emergencyPreferences?.escalationTiersEnabled || [1, 2, 3]
  );
  const [preferredCategories, setPreferredCategories] = useState(
    user?.emergencyPreferences?.preferredCategories || []
  );

  const [shareLocation, setShareLocation] = useState(
    user?.privacySettings?.shareLiveLocationDuringIncident ?? true
  );

  useEffect(() => {
    if (!user) return;
    setName(user.name || '');
    setSosConfirmSeconds(user.emergencyPreferences?.sosConfirmSeconds || 4);
    setEscalationTiersEnabled(user.emergencyPreferences?.escalationTiersEnabled || [1, 2, 3]);
    setPreferredCategories(user.emergencyPreferences?.preferredCategories || []);
    setShareLocation(user.privacySettings?.shareLiveLocationDuringIncident ?? true);
  }, [user]);

  const [savingProfile, setSavingProfile] = useState(false);
  const [savingPrivacy, setSavingPrivacy] = useState(false);
  const [profileSuccess, setProfileSuccess] = useState('');
  const [privacySuccess, setPrivacySuccess] = useState('');
  const [error, setError] = useState('');

  const allCategories = ['Medical', 'Accident', 'Fire', 'Harassment', 'Theft', 'Personal Danger', 'Other'];

  const toggleTier = (tier) => {
    if (escalationTiersEnabled.includes(tier)) {
      // Don't allow disabling tier 1
      if (tier === 1) return;
      setEscalationTiersEnabled(escalationTiersEnabled.filter((t) => t !== tier));
    } else {
      setEscalationTiersEnabled([...escalationTiersEnabled, tier].sort());
    }
  };

  const toggleCategory = (cat) => {
    if (preferredCategories.includes(cat)) {
      setPreferredCategories(preferredCategories.filter((c) => c !== cat));
    } else {
      setPreferredCategories([...preferredCategories, cat]);
    }
  };

  const handleSaveProfile = async (e) => {
    e.preventDefault();
    setSavingProfile(true);
    setProfileSuccess('');
    setError('');

    try {
      const res = await fetch('/api/users/me', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name,
          emergencyPreferences: {
            escalationTiersEnabled,
            sosConfirmSeconds: Number(sosConfirmSeconds),
            preferredCategories,
          },
        }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error?.message || 'Failed to update profile');

      setProfileSuccess('Emergency preferences updated successfully');
      fetchMe();
    } catch (err) {
      setError(err.message);
    } finally {
      setSavingProfile(false);
    }
  };

  const handleSavePrivacy = async (e) => {
    e.preventDefault();
    setSavingPrivacy(true);
    setPrivacySuccess('');
    setError('');

    try {
      const res = await fetch('/api/users/me/privacy-settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          privacySettings: {
            shareLiveLocationDuringIncident: shareLocation,
          },
        }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error?.message || 'Failed to update privacy settings');

      setPrivacySuccess('Privacy settings updated successfully');
      fetchMe();
    } catch (err) {
      setError(err.message);
    } finally {
      setSavingPrivacy(false);
    }
  };

  return (
    <div className="space-y-8">
      {error && (
        <div className="p-4 rounded-xl bg-red-500/10 border border-red-500/30 flex items-center gap-3 text-red-400 text-sm">
          <AlertCircle className="w-5 h-5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Emergency Preferences Card */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6 shadow-lg">
        <div className="flex items-center gap-3 mb-6 pb-4 border-b border-slate-800">
          <div className="w-10 h-10 rounded-xl bg-cyan-500/10 border border-cyan-500/20 flex items-center justify-center text-cyan-400">
            <Settings className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-xl font-bold text-slate-100">Emergency & Account Preferences</h2>
            <p className="text-sm text-slate-400">Configure countdown timing, escalation tiers, and primary categories</p>
          </div>
        </div>

        {profileSuccess && (
          <div className="mb-6 p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/30 flex items-center gap-3 text-emerald-400 text-sm">
            <Check className="w-5 h-5 shrink-0" />
            <span>{profileSuccess}</span>
          </div>
        )}

        <form onSubmit={handleSaveProfile} className="space-y-6">
          <div>
            <label className="block text-xs font-semibold text-slate-400 uppercase mb-2">Display Name</label>
            <input
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full max-w-md bg-slate-800 border border-slate-700 rounded-xl px-4 py-2.5 text-sm text-slate-100 focus:outline-none focus:border-cyan-500"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-400 uppercase mb-2">
              SOS Confirmation Countdown Window ({sosConfirmSeconds} seconds)
            </label>
            <div className="flex items-center gap-4 max-w-md">
              <input
                type="range"
                min="1"
                max="10"
                value={sosConfirmSeconds}
                onChange={(e) => setSosConfirmSeconds(e.target.value)}
                className="w-full accent-cyan-500"
              />
              <span className="font-mono text-cyan-400 font-bold text-lg w-8">{sosConfirmSeconds}s</span>
            </div>
            <p className="text-xs text-slate-500 mt-1">Grace duration to cancel an accidental SOS trigger before notifications dispatch.</p>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-400 uppercase mb-2">Active Escalation Tiers</label>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 max-w-xl">
              <div
                className={`p-3 rounded-xl border flex items-center justify-between cursor-not-allowed ${
                  escalationTiersEnabled.includes(1)
                    ? 'bg-cyan-500/10 border-cyan-500/40 text-cyan-300'
                    : 'bg-slate-800 border-slate-700 text-slate-500'
                }`}
              >
                <div className="text-xs font-medium">Tier 1: Trusted Contacts</div>
                <span className="text-[10px] px-1.5 py-0.5 rounded bg-cyan-500/20 text-cyan-300">Always Active</span>
              </div>

              <div
                onClick={() => toggleTier(2)}
                className={`p-3 rounded-xl border flex items-center justify-between cursor-pointer transition-colors ${
                  escalationTiersEnabled.includes(2)
                    ? 'bg-cyan-500/10 border-cyan-500/40 text-cyan-300'
                    : 'bg-slate-800 border-slate-700 text-slate-400 hover:border-slate-600'
                }`}
              >
                <div className="text-xs font-medium">Tier 2: Nearby Responders (5 km)</div>
                <input type="checkbox" checked={escalationTiersEnabled.includes(2)} readOnly className="accent-cyan-500" />
              </div>

              <div
                onClick={() => toggleTier(3)}
                className={`p-3 rounded-xl border flex items-center justify-between cursor-pointer transition-colors ${
                  escalationTiersEnabled.includes(3)
                    ? 'bg-cyan-500/10 border-cyan-500/40 text-cyan-300'
                    : 'bg-slate-800 border-slate-700 text-slate-400 hover:border-slate-600'
                }`}
              >
                <div className="text-xs font-medium">Tier 3: Extended Responders (10 km)</div>
                <input type="checkbox" checked={escalationTiersEnabled.includes(3)} readOnly className="accent-cyan-500" />
              </div>
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-400 uppercase mb-2">Preferred Emergency Categories</label>
            <div className="flex flex-wrap gap-2">
              {allCategories.map((cat) => {
                const isSelected = preferredCategories.includes(cat);
                return (
                  <button
                    type="button"
                    key={cat}
                    onClick={() => toggleCategory(cat)}
                    className={`px-3 py-1.5 rounded-xl text-xs font-medium border transition-colors ${
                      isSelected
                        ? 'bg-cyan-500/20 border-cyan-500/50 text-cyan-300'
                        : 'bg-slate-800 border-slate-700 text-slate-400 hover:bg-slate-700'
                    }`}
                  >
                    {isSelected ? `✓ ${cat}` : `+ ${cat}`}
                  </button>
                );
              })}
            </div>
          </div>

          <button
            type="submit"
            disabled={savingProfile}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-gradient-to-r from-cyan-500 to-blue-600 hover:from-cyan-400 hover:to-blue-500 text-white font-medium text-sm transition-all shadow-lg shadow-cyan-500/20 disabled:opacity-50"
          >
            <Save className="w-4 h-4" />
            {savingProfile ? 'Saving Preferences...' : 'Save Emergency Preferences'}
          </button>
        </form>
      </div>

      {/* Privacy Settings Card */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6 shadow-lg">
        <div className="flex items-center gap-3 mb-6 pb-4 border-b border-slate-800">
          <div className="w-10 h-10 rounded-xl bg-purple-500/10 border border-purple-500/20 flex items-center justify-center text-purple-400">
            <Eye className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-xl font-bold text-slate-100">Privacy & Location Model Controls</h2>
            <p className="text-sm text-slate-400">Manage real-time location sharing rules (§18 Privacy Model)</p>
          </div>
        </div>

        {privacySuccess && (
          <div className="mb-6 p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/30 flex items-center gap-3 text-emerald-400 text-sm">
            <Check className="w-5 h-5 shrink-0" />
            <span>{privacySuccess}</span>
          </div>
        )}

        <form onSubmit={handleSavePrivacy} className="space-y-6">
          <div className="p-4 rounded-xl bg-slate-800/60 border border-slate-700/60 flex items-center justify-between gap-4 max-w-xl">
            <div>
              <div className="font-semibold text-slate-100 text-sm">Share Live Location During Active Incident</div>
              <p className="text-xs text-slate-400 mt-0.5">
                Automatically expires immediately when incident is RESOLVED or CANCELLED (§18).
              </p>
            </div>
            <label className="relative inline-flex items-center cursor-pointer">
              <input
                type="checkbox"
                checked={shareLocation}
                onChange={(e) => setShareLocation(e.target.checked)}
                className="sr-only peer"
              />
              <div className="w-11 h-6 bg-slate-700 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-purple-600"></div>
            </label>
          </div>

          <button
            type="submit"
            disabled={savingPrivacy}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-purple-600 hover:bg-purple-500 text-white font-medium text-sm transition-all shadow-lg shadow-purple-500/20 disabled:opacity-50"
          >
            <ShieldCheck className="w-4 h-4" />
            {savingPrivacy ? 'Saving Privacy...' : 'Save Privacy Controls'}
          </button>
        </form>
      </div>
    </div>
  );
}
