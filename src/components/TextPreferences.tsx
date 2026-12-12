'use client';

import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { supabase } from '@/services/supabase';
import { apiFetch } from '@/utils/api';

type Challenge = { verified: false; text: string; to: string; expiresAt: string };
type Proof = Challenge | { verified: true };

function smsLink(proof: Challenge) {
  return 'sms:' + proof.to + '?body=' + encodeURIComponent(proof.text);
}

export default function TextPreferences({ userId }: { userId: string }) {
  const [loadError, setLoadError] = useState(false);
  const [proof, setProof] = useState<Proof | null>(null);
  const [checking, setChecking] = useState(false);
  const [notice, setNotice] = useState('');
  const [suppressed, setSuppressed] = useState(false);
  const clearProof = () => { setProof(null); setNotice(''); };

  const check = useCallback(async (number: string) => {
    setChecking(true);
    clearProof();
    try {
      const response = await apiFetch('/api/sms/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ expectedUserId: userId, phoneNumber: number }),
        signal: AbortSignal.timeout(12000),
      });
      const data = await response.json();
      if (!response.ok) {
        setNotice(typeof data.error === 'string' ? data.error : 'Could not confirm this number. Please try again.');
        return;
      }
      if (data.verified === true) setProof({ verified: true });
      else if (data.verified === false && /^\+1\d{10}$/.test(data.to) &&
          /^VERIFY \d{10}-[A-F0-9]{16}$/.test(data.text) && Date.parse(data.expiresAt) > Date.now()) {
        setProof(data);
      } else throw new Error('Unrecognized response');
    } catch {
      setNotice('Could not verify your preferences. Refresh and try again.');
    } finally {
      setChecking(false);
    }
  }, [userId]);

  // Reminder preferences
  const [phoneNumber, setPhoneNumber] = useState('');
  const [smsOptIn, setSmsOptIn] = useState(false);
  const [timezone, setTimezone] = useState('America/New_York');
  const [isSavingSms, setIsSavingSms] = useState(false);
  const [smsLoaded, setSmsLoaded] = useState(false);

  // Load existing SMS preferences
  useEffect(() => {
    let active = true;
    const loadSmsPrefs = async () => {
      try {
        const { data, error } = await supabase
          .from('sms_preferences')
          .select('phone_number, sms_opt_in, timezone, sms_unsubscribed_at, sms_consent_at')
          .eq('user_id', userId)
          .maybeSingle(); // maybeSingle() returns null (not error) when no row exists
        if (!active) return;
        if (error) throw error;
        if (data) {
          setPhoneNumber(data.phone_number || '');
          setSmsOptIn(!!data.sms_consent_at && !data.sms_unsubscribed_at);
          setSuppressed(!!data.sms_unsubscribed_at);
          if (data.sms_consent_at && !data.sms_unsubscribed_at && data.phone_number) {
            void check(data.phone_number);
          }
          setTimezone(data.timezone || 'America/New_York');
        }
      } catch {
        if (active) setLoadError(true);
      } finally {
        if (active) setSmsLoaded(true);
      }
    };
    loadSmsPrefs();
    return () => { active = false; };
  }, [userId, check]);

  const handleSaveSms = async () => {
    if (isSavingSms || checking || loadError) return;

    // Strict E.164 US phone validation
    const cleaned = phoneNumber.replace(/\D/g, '');
    if (phoneNumber) {
      // Accept exactly 10 digits (US local) or 11 digits starting with 1 (US with country code)
      const isValid10 = cleaned.length === 10;
      const isValid11 = cleaned.length === 11 && cleaned.startsWith('1');
      if ((!isValid10 && !isValid11) || !/^[2-9]\d{9}$/.test(cleaned.slice(-10))) {
        toast.error('Please enter a valid 10-digit US phone number (e.g. 555-123-4567).');
        return;
      }
    }
    if (smsOptIn && !phoneNumber) {
      toast.error('Please enter a phone number to enable text reminders.');
      return;
    }

    // Build E.164 from the last 10 digits (works for both 10- and 11-digit inputs)
    const e164 = phoneNumber ? `+1${cleaned.slice(-10)}` : '';

    setIsSavingSms(true);
    try {
      const { data, error } = await supabase
        .from('sms_preferences')
        .upsert({
          user_id: userId,
          phone_number: e164 || null,
          // Only the signed inbound verification may activate reminders.
          sms_opt_in: false,
          sms_consent_at: smsOptIn ? new Date().toISOString() : null,
          timezone,
          updated_at: new Date().toISOString(),
        }, { onConflict: 'user_id' }).select('phone_number,sms_opt_in,user_id,sms_consent_at').single();

      if (error || data?.user_id !== userId || data.sms_opt_in !== false || !!data.sms_consent_at !== smsOptIn || data.phone_number !== (e164 || null)) {
        toast.error('Could not confirm your saved preferences. Refresh and try again.');
        return;
      }
      if (smsOptIn) {
        await check(e164);
      } else {
        setProof(null);
        setNotice('');
        toast.success('Text reminders are off.');
      }
    } catch {
      toast.error('Network error. Check your connection and try again.');
    } finally {
      setIsSavingSms(false);
    }
  };

  return (
    <div className="bg-white/5 backdrop-blur-xl border border-white/10 rounded-3xl p-8 mb-6">
          <div className="flex items-start justify-between mb-2">
            <h2 className="text-2xl font-bold text-white">Text reminders</h2>
          </div>
          <p className="text-white/70 text-sm mb-6">
            Get occasional practice reminders. Save your consent and confirm your number by text.
            Changing saved preferences requires a new confirmation.
          </p>
          {loadError ? (
            <p role="alert">Could not load your preferences. Refresh to try again.</p>
          ) : !smsLoaded ? (
            <p>Loading preferences…</p>
          ) : (
            <fieldset disabled={isSavingSms || checking} className="space-y-5 min-w-0">
              {suppressed && <p role="status">You opted out by text. Reply START to your previous Pitcht message, then refresh this page to opt in again.</p>}
              {/* Phone number */}
              <div>
                <label className="block text-white/70 text-sm font-medium mb-2">
                  Phone Number <span className="text-white/40 font-normal">(US numbers only)</span>
                </label>
                <input
                  type="tel"
                  value={phoneNumber}
                  onChange={(e) => { clearProof(); setPhoneNumber(e.target.value); setSmsOptIn(false); }}
                  placeholder="(555) 123-4567"
                  className="w-full max-w-xs px-4 py-3 bg-white/10 border border-white/20 rounded-xl text-white placeholder-white/30 focus:outline-none focus:border-purple-500/50 transition-colors"
                />
              </div>

              {/* Timezone */}
              <div>
                <label className="block text-white/70 text-sm font-medium mb-2">
                  Your Timezone
                </label>
                <select
                  value={timezone}
                  onChange={(e) => { clearProof(); setTimezone(e.target.value); }}
                  className="w-full max-w-xs px-4 py-3 bg-white/10 border border-white/20 rounded-xl text-white focus:outline-none focus:border-purple-500/50 transition-colors appearance-none"
                >
                  <option value="America/New_York">Eastern (ET)</option>
                  <option value="America/Chicago">Central (CT)</option>
                  <option value="America/Denver">Mountain (MT)</option>
                  <option value="America/Los_Angeles">Pacific (PT)</option>
                  <option value="America/Anchorage">Alaska (AKT)</option>
                  <option value="Pacific/Honolulu">Hawaii (HT)</option>
                </select>
              </div>

              <p className="text-white/60 text-sm">
                We send reminders between 9 AM and 8 PM in your time zone. After confirmation you can text us for a general AI coaching tip. Avoid sending sensitive information. Sign in to see private feedback.
              </p>
              {/* Opt-in consent checkbox */}
              <label className="flex items-start gap-3 cursor-pointer group">
                <div className="relative mt-0.5 flex-shrink-0">
                  <input
                    type="checkbox"
                    disabled={suppressed && !smsOptIn}
                    checked={smsOptIn}
                    onChange={(e) => { clearProof(); setSmsOptIn(e.target.checked); }}
                    className="sr-only"
                  />
                  <div className={`w-5 h-5 rounded border-2 transition-all flex items-center justify-center ${smsOptIn ? 'bg-purple-500 border-purple-500' : 'border-white/30 group-hover:border-white/50'}`}>
                    {smsOptIn && (
                      <svg className="w-3 h-3 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={3}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                      </svg>
                    )}
                  </div>
                </div>
                <span className="text-white/60 text-xs leading-relaxed">
                  I agree to receive automated text reminders from Pitcht at the number above.
                  Message frequency varies (max 3/week). Message and data rates may apply.
                  Reply STOP to unsubscribe at any time. Consent is not required to use Pitcht.
                </span>
              </label>

              <div role="status" aria-live="polite" className="text-sm text-white/80 space-y-3">
                {checking && <p>Checking number…</p>}
                {notice && <p>{notice}</p>}
                {proof?.verified && <p>Number confirmed. Text reminders are on.</p>}
                {proof && !proof.verified && (
                  <div className="space-y-3 rounded-2xl border border-white/20 p-4">
                    <p>To turn on reminders, text this code from your saved number to <strong>{proof.to}</strong> before {new Date(proof.expiresAt).toLocaleTimeString()}.</p>
                    <code className="block break-all select-all">{proof.text}</code>
                    <a className="underline inline-block mr-4" href={smsLink(proof)}>Open Messages</a>
                    <button type="button" className="underline" onClick={() => void check('+1' + phoneNumber.replace(/\D/g, '').slice(-10))}>Check confirmation or refresh code</button>
                  </div>
                )}
              </div>
              <button
                onClick={handleSaveSms}
                disabled={isSavingSms || checking || !!proof}
                className="px-6 py-3 bg-purple-500/20 hover:bg-purple-500/30 border border-purple-500/40 transition-all duration-200 rounded-full font-semibold text-sm disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {isSavingSms ? 'Saving...' : proof ? 'Preferences saved' : 'Save Text Reminders'}
              </button>
            </fieldset>
          )}
        </div>
  );
}
