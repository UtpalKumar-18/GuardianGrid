import React, { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { AlertTriangle, X, ShieldAlert, MapPin, CheckCircle2 } from 'lucide-react';
import { getEffectivePosition } from '../utils/mockLocation';

export default function SOSTriggerOverlay({ isOpen, onClose }) {
  const { user } = useAuth();
  const navigate = useNavigate();

  const defaultSeconds = user?.emergencyPreferences?.sosConfirmSeconds || 4;
  const [countdown, setCountdown] = useState(defaultSeconds);
  const [isPaused, setIsPaused] = useState(false);
  const [category, setCategory] = useState('Personal Danger');
  const [description, setDescription] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [idempotencyKey, setIdempotencyKey] = useState('');
  const submittingRef = useRef(false);

  useEffect(() => {
    if (!isOpen) return;

    submittingRef.current = false;
    setCountdown(defaultSeconds);
    setIsPaused(false);
    setError('');
    setSubmitting(false);
    setIdempotencyKey(`sos_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`);
  }, [isOpen, defaultSeconds]);

  useEffect(() => {
    if (!isOpen || isPaused || countdown <= 0 || submitting) return;

    const timer = setInterval(() => {
      setCountdown((prev) => Math.max(0, prev - 1));
    }, 1000);

    return () => clearInterval(timer);
  }, [isOpen, isPaused, countdown, submitting]);

  useEffect(() => {
    if (isOpen && !isPaused && countdown === 0 && !submittingRef.current) {
      triggerSOS();
    }
  }, [isOpen, isPaused, countdown]);

  const triggerSOS = async () => {
    if (submittingRef.current || submitting) return;
    submittingRef.current = true;
    setSubmitting(true);
    setError('');

    // Capture Mock or Browser Geolocation (required)
    let locationPayload = null;
    try {
      const position = await getEffectivePosition({ timeout: 4000 });
      locationPayload = {
        latitude: position.coords.latitude,
        longitude: position.coords.longitude,
      };
    } catch (geoErr) {
      setError('Location is required to send an SOS. Please allow browser GPS or set your location using Mock GPS.');
      setSubmitting(false);
      window.dispatchEvent(new CustomEvent('guardiangrid:open-mock-location'));
      return;
    }

    try {
      const key = idempotencyKey || `sos_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;

      const res = await fetch('/api/incidents/sos', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          category,
          description,
          location: locationPayload,
          idempotencyKey: key,
        }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error?.message || 'Failed to trigger SOS');

      onClose();
      navigate(`/incident/${data.incident._id}`);
    } catch (err) {
      setError(`${err.message}. Retry now or call local emergency services (112 / 911) if unreachable.`);
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-[100] bg-slate-950/90 backdrop-blur-md flex items-center justify-center p-4">
      <div className="bg-slate-900 border-2 border-red-500/40 rounded-3xl w-full max-w-lg max-h-[90vh] overflow-y-auto p-5 sm:p-6 shadow-2xl space-y-5 sm:space-y-6 animate-in fade-in zoom-in duration-200">
        {/* Top Banner */}
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-12 h-12 rounded-2xl bg-red-500/20 border border-red-500/40 flex items-center justify-center text-red-500 animate-pulse">
              <AlertTriangle className="w-7 h-7" />
            </div>
            <div>
              <h2 className="text-xl font-black text-slate-100 uppercase tracking-wide">Emergency SOS Grace Window</h2>
              <p className="text-xs text-slate-400">Alert dispatch starting automatically</p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-2 rounded-full bg-slate-800 hover:bg-slate-700 text-slate-400 hover:text-slate-200"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Animated Countdown Display */}
        <div className="text-center py-4 bg-slate-950/60 rounded-2xl border border-red-500/20 relative overflow-hidden">
          <div className="text-5xl font-black font-mono text-red-500 tracking-tight mb-1">
            {countdown}s
          </div>
          <p className="text-xs font-semibold uppercase text-slate-400">
            {isPaused ? 'Countdown Paused (Form Editing)' : 'Tap Abort SOS to cancel accidental trigger'}
          </p>
        </div>

        {error && (
          <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/30 text-red-400 text-xs">
            {error}
          </div>
        )}

        {/* Category & Details Selection */}
        <div className="space-y-4">
          <div>
            <label className="block text-xs font-bold uppercase text-slate-400 mb-1.5">
              Emergency Category
            </label>
            <select
              value={category}
              onChange={(e) => {
                setCategory(e.target.value);
                setIsPaused(true);
              }}
              className="w-full bg-slate-800 border border-slate-700 rounded-xl px-4 py-2.5 text-sm text-slate-100 focus:outline-none focus:border-red-500"
            >
              <option value="Personal Danger">🚨 Personal Danger / Threat</option>
              <option value="Medical">Medical Emergency</option>
              <option value="Accident">Road / Traffic Accident</option>
              <option value="Harassment">Harassment / Stalking</option>
              <option value="Fire">Fire / Hazard</option>
              <option value="Theft">Theft / Robbery</option>
              <option value="Other">Other Emergency</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-bold uppercase text-slate-400 mb-1.5">
              Optional Situation Note
            </label>
            <input
              type="text"
              value={description}
              onChange={(e) => {
                setDescription(e.target.value);
                setIsPaused(true);
              }}
              placeholder="e.g. Near Library entrance, wearing blue jacket..."
              className="w-full bg-slate-800 border border-slate-700 rounded-xl px-4 py-2.5 text-sm text-slate-100 placeholder-slate-500 focus:outline-none focus:border-red-500"
            />
          </div>
        </div>

        {/* Action Controls */}
        <div className="grid grid-cols-2 gap-3 pt-2">
          <button
            type="button"
            onClick={onClose}
            className="py-3 px-4 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold text-sm border border-slate-700 transition-colors"
          >
            Abort SOS (Cancel)
          </button>

          <button
            type="button"
            onClick={triggerSOS}
            disabled={submitting}
            className="py-3 px-4 rounded-xl bg-gradient-to-r from-red-600 to-rose-700 hover:from-red-500 hover:to-rose-600 text-white font-black text-sm transition-all shadow-lg shadow-red-600/30 disabled:opacity-50"
          >
            {submitting ? 'Triggering SOS...' : 'CONFIRM NOW 🚨'}
          </button>
        </div>
      </div>
    </div>
  );
}
