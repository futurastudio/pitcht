'use client';

import { useState, useEffect } from 'react';
import { ArrowRight, ArrowUpRight, Briefcase, CalendarDays, GraduationCap, Mic, RotateCcw } from 'lucide-react';
import Link from 'next/link';
import { useAuth } from '@/context/AuthContext';
import SessionSetupModal from '@/components/SessionSetupModal';
import PaywallModal from '@/components/PaywallModal';
import { takeDraft, type PracticeDraft } from '@/utils/practiceDraft';
import { nextPractice, type PracticeSummary, localDay, daysToGo } from '@/utils/dashboard';
import { TRIAL_SESSION_LIMIT } from '@/utils/practiceLimits';
import { supabase } from '@/services/supabase';
import Header from '@/components/Header';

const paths = [
  { id: 'internship-interview', title: 'Internship Interview', Icon: GraduationCap, color: 'text-sky-200 bg-sky-300/10',
    description: 'Turn a class project, club or first job into a specific answer.' },
  { id: 'job-interview', title: 'Job Interview', Icon: Briefcase, color: 'text-violet-200 bg-violet-300/10',
    description: 'Practice behavioral and technical questions for a real role.' },
  { id: 'presentation', title: 'Presentation', Icon: Mic, color: 'text-amber-200 bg-amber-300/10',
    description: 'Rehearse your opening, explain a tough idea and make your ask.' },
] as const;

function Upcoming({ owner }: { owner: string }) {
  const key = 'pitcht_date_' + owner;
  const [{ initialDate, disabled }] = useState(() => {
    try {
      const stored = localStorage.getItem(key);
      return { initialDate: stored && daysToGo(localDay(), stored) != null ? stored : '', disabled: false };
    } catch { return { initialDate: '', disabled: true }; }
  });
  const [date, setDate] = useState(initialDate);
  const [localOnly, setLocalOnly] = useState(disabled);
  const [today, setToday] = useState(localDay);
  useEffect(() => {
    const refresh = () => setToday(localDay());
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, [key]);
  const days = daysToGo(today, date);
  const change = (value: string) => {
    setDate(value);
    try {
      if (value && daysToGo(today, value) != null) localStorage.setItem(key, value);
      else localStorage.removeItem(key);
    } catch { setLocalOnly(true); }
  };
  return (
    <div className="flex flex-wrap items-center gap-4 rounded-3xl border border-white/15 bg-white/[0.055] px-5 py-4">
      <CalendarDays size={22} className="text-sky-200" />
      <div className="min-w-40 flex-1">
        <label htmlFor="next-date" className="font-medium">{days == null ? 'Your next interview' :
          days === 0 ? 'Interview today' : days === 1 ? 'Interview tomorrow' : days + ' days until your interview'}</label>
        <p className="mt-1 text-xs text-white/65">{date && days == null ? 'Choose today or a future date.' :
          localOnly ? 'Available until you leave this page.' : 'Date saved on this device only. No reminders sent.'}</p>
      </div>
      <input type="date" min={today} id="next-date" value={date} onChange={e => change(e.target.value)}
        className="min-h-11 max-w-full rounded-xl border border-white/20 bg-white/5 px-3 text-sm [color-scheme:dark]" />
      {date && <button onClick={() => change('')} className="min-h-11 text-xs text-white/75 underline">Clear</button>}
    </div>
  );
}

function PracticeCard({ owner }: { owner?: string }) {
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [summary, setSummary] = useState<PracticeSummary>({});
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!owner) return;
    let cancelled = false;
    async function load() {
      try {
        const { data, error } = await supabase.from('sessions').select(
          'id,status,questions(count),recordings(created_at,analyses(improvements))'
        ).eq('user_id', owner!).order('created_at', { ascending: false }).limit(12);
        if (error) throw error;
        if (!cancelled) {
          setSummary(nextPractice(data));
          setStatus('ready');
        }
      } catch {
        if (!cancelled) setStatus('failed');
      }
    }
    void load();
    return () => { cancelled = true; };
  }, [owner, retry]);

  const sample = <>
    <p className="text-xs font-semibold uppercase tracking-[0.16em] text-sky-200">Sample question</p>
    <p className="mt-4 text-xl font-medium leading-snug tracking-tight sm:text-2xl">“Tell me about a time you helped a group get unstuck.”</p>
    <div className="mt-5 border-t border-white/15 pt-4 text-sm leading-6 text-white/80">
      <p className="text-white/65">“We figured it out.”</p>
      <p className="mt-1"><span className="font-semibold text-sky-200">Coach</span> · What did you personally try, and what changed?</p>
    </div>
  </>;

  return (
    <aside className="relative overflow-hidden rounded-[1.75rem] border border-white/20 bg-white/[0.075] p-6 shadow-2xl backdrop-blur-xl sm:p-8">
      <div aria-hidden="true" className="mb-6 flex h-9 items-center gap-[4px]">
        {[8,12,23,16,9,20,34,22,16,11,8,15,25,14,9,12,25,36,29,12,8,15,11,6,12,19,10,5].map((n,i) =>
          <span key={i} className="w-[3px] rounded-full bg-sky-200" style={{ height: n, opacity: 1 - i * 0.026 }} />)}
      </div>
      {!owner ? sample : status === 'loading' ? <p role="status">Loading recent practice…</p> :
        status === 'failed' ? <div role="alert">Couldn’t load recent practice. <button className="underline" onClick={() => { setStatus('loading'); setRetry(n => n + 1); }}>Try again</button></div> :
        !summary.tip && !summary.resume && !summary.review ? sample :
        <>
          <h2 className="text-xs font-semibold uppercase tracking-widest text-sky-200">Your next practice</h2>
          <p className="mt-4 text-xl font-medium leading-snug [overflow-wrap:anywhere]">{summary.tip || (summary.resume ? 'Pick up where you left off.' : 'Listen back to your last answer.')}</p>
          <div className="mt-6 flex flex-wrap gap-5 border-t border-white/15 pt-5 text-sm">
            {summary.resume && <a className="flex items-center gap-2 font-medium text-sky-200" href={'/interview?resume=' + encodeURIComponent(summary.resume)}>
              <RotateCcw size={16} /> Resume practice
            </a>}
            {summary.review && <Link className="underline underline-offset-4" href={'/session/' + summary.review}>Review last answer</Link>}
            <Link href="/history" className="underline underline-offset-4">All history</Link>
          </div>
        </>}
    </aside>
  );
}

export default function Dashboard() {
  const { user, subscriptionStatus: plan, refreshSubscriptionStatus } = useAuth();
  const [draft, setDraft] = useState<PracticeDraft>();
  const [paywall, setPaywall] = useState(false);
  const [role, setRole] = useState<PracticeDraft['type']>('internship-interview');
  useEffect(() => {
    if (!user) return;
    void refreshSubscriptionStatus();
    const saved = takeDraft(user.id);
    if (saved) void Promise.resolve().then(() => setDraft(saved));
  }, [user, refreshSubscriptionStatus]);

  const blocked = Boolean(user && !plan.isPremium && !plan.isTrialing && !plan.canStartSession);
  const start = (type: PracticeDraft['type'], single: boolean) => {
    if (blocked) setPaywall(true);
    else setDraft({ type, single, context: '', experience: '' });
  };
  const active = paths.find(p => p.id === draft?.type);
  const remaining = Math.max(0, TRIAL_SESSION_LIMIT - plan.sessionsThisMonth);
  return (
    <main className="relative min-h-dvh overflow-hidden bg-[#070a12] px-5 pb-8 pt-24 text-white sm:px-10 sm:pt-28">
      <Header />
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_72%_12%,#233853_0%,transparent_52%),radial-gradient(ellipse_at_18%_52%,#171930_0%,transparent_50%)]" />
      <div className="relative mx-auto max-w-5xl">
        {user && <Upcoming key={user.id} owner={user.id} />}
        <div className="grid items-center gap-8 py-7 sm:py-12 md:grid-cols-[1.18fr_1fr] md:gap-14">
          <div>
            <h1 className="text-[2.55rem] font-semibold leading-[1.05] tracking-[-0.05em] sm:text-6xl">Practice one answer.<br /><span className="text-sky-200">Make it clearer.</span></h1>
            <p className="mt-5 max-w-md text-base leading-relaxed text-white/75">Record a short answer, get one specific tip and compare your next take. Use a posting or try a sample.</p>
            <div className="mt-6 flex flex-wrap gap-2" role="group" aria-label="Question type">
              {paths.map(path => <button key={path.id} aria-pressed={role === path.id} onClick={() => setRole(path.id)}
                className="min-h-10 rounded-full border border-white/20 px-4 text-sm text-white/75 aria-pressed:border-sky-200/70 aria-pressed:bg-sky-200/15 aria-pressed:text-sky-100">
                {path.id === 'job-interview' ? 'Job' : path.id === 'internship-interview' ? 'Internship' : 'Talk'}
              </button>)}
            </div>
            <button onClick={() => start(role, true)} className="mt-4 flex min-h-13 w-full items-center justify-center gap-4 rounded-full bg-white px-6 py-4 font-semibold text-black hover:bg-sky-100 sm:w-fit">
              {blocked ? 'See practice plans' : 'Practice one question'} <ArrowRight size={19} />
            </button>
            <p className="mt-3 text-sm text-white/65">{!user ? '3 free sessions in total · No card required' : plan.isPremium ? 'Pro · Unlimited sessions' :
              plan.isTrialing ? 'Trial active' : remaining + (remaining === 1 ? ' free session left' : ' free sessions left')}</p>
          </div>
          <PracticeCard key={user?.id ?? 'guest'} owner={user?.id} />
        </div>
        <section className="border-t border-white/15 pt-7">
          <h2 className="text-xl font-semibold tracking-tight">Full practice sessions</h2>
          <div className="mt-4 grid gap-3 md:grid-cols-3">
            {paths.map(({ id, title, Icon, color, description }) => (
              <button key={id} onClick={() => start(id, false)}
                className="group rounded-3xl border border-white/15 bg-white/[0.055] p-5 text-left transition-colors hover:bg-white/10 focus-visible:outline-sky-200">
                <div className="flex items-center justify-between">
                  <span className={'rounded-xl p-2.5 ' + color}><Icon size={23} strokeWidth={1.6} /></span>
                  <ArrowUpRight size={19} className="text-white/60 transition-transform group-hover:-translate-y-1" />
                </div>
                <h3 className="mt-4 text-lg font-semibold">{title}</h3>
                <p className="mt-1 text-sm leading-relaxed text-white/70">{description}</p>
              </button>
            ))}
          </div>
        </section>
        <footer className="mt-9 flex flex-wrap justify-center gap-6 text-sm text-white/60">
          <Link href="/privacy">Privacy</Link><Link href="/terms">Terms</Link><Link href="/pricing">Pricing</Link>
        </footer>
      </div>
      {draft && active && <SessionSetupModal isOpen draft={draft} onClose={() => setDraft(undefined)} sessionType={active.id} sessionTitle={active.title} />}
      <PaywallModal isOpen={paywall} onClose={() => setPaywall(false)} />
    </main>
  );
}
