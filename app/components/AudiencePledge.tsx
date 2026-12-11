'use client';
import {useEffect, useRef, useState, type FormEvent} from 'react';
import {api, ApiError, dollars, money} from '../../lib/tracker-client';
import {Brand, Field} from './ui';
import './audience-pledge.css';

type Session = {
  event: {id: string; title: string; mode: 'live' | 'practice'; status: 'live' | 'closed'; onlinePledgesEnabled: boolean};
  accepting: boolean;
};
// Older saved attempts have no phone number. Keep their ID when confirming or completing them.
type Submission = {id: string; name: string; amountCents: number; email: string; phone?: string};
type Attempt = {submission: Submission; phase: 'pending' | 'incomplete' | 'confirmed' | 'removed'};
const pledgeReminder = 'Pledging online? Please do not raise your hand or submit a written pledge for the same donation.';

function savedAttempt(storageKey: string): Attempt | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(storageKey) || 'null') as Attempt | null;
    if (value && ['pending', 'incomplete', 'confirmed', 'removed'].includes(value.phase) &&
      typeof value.submission?.id === 'string' && typeof value.submission.name === 'string' &&
      typeof value.submission.email === 'string' &&
      (value.submission.phone === undefined || typeof value.submission.phone === 'string') &&
      Number.isSafeInteger(value.submission.amountCents) &&
      value.submission.amountCents > 0) return value;
  } catch { /* The form can also keep the current attempt in memory. */ }
  return null;
}

export default function AudiencePledge({eventId}: {eventId: string}) {
  const endpoint = '/api/events/' + encodeURIComponent(eventId) + '/audience';
  const storageKey = 'mcsf:audience:' + eventId;
  const [session, setSession] = useState<Session | null>(null);
  const [loadError, setLoadError] = useState('');
  const [missing, setMissing] = useState(false);
  const [attempt, setAttempt] = useState<Attempt | null>(() => savedAttempt(storageKey));
  const [name, setName] = useState(attempt?.submission.name || '');
  const [amount, setAmount] = useState(attempt ? String(attempt.submission.amountCents / 100) : '');
  const [email, setEmail] = useState(attempt?.submission.email || '');
  const [phone, setPhone] = useState(attempt?.submission.phone || '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const currentAttempt = useRef(attempt);
  const sending = useRef(false);
  const refresh = useRef(() => {});

  useEffect(() => {
    let active = true;
    function load() {
      void api<Session>(endpoint, null).then(data => {
        if (!active) return;
        setSession(data);
        setLoadError('');
      }).catch(err => {
        if (!active) return;
        if (err instanceof ApiError && err.code === 'event_not_found') {
          setMissing(true);
          try { sessionStorage.removeItem(storageKey); } catch { /* Storage may be disabled. */ }
        } else setLoadError('Could not check whether pledging is open. Check your connection and retry.');
      });
    }
    const visible = () => { if (document.visibilityState === 'visible') load(); };
    refresh.current = load;
    load();
    window.addEventListener('online', load);
    window.addEventListener('focus', load);
    document.addEventListener('visibilitychange', visible);
    return () => {
      active = false;
      window.removeEventListener('online', load);
      window.removeEventListener('focus', load);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [endpoint, storageKey]);

  function remember(value: Attempt | null) {
    currentAttempt.current = value;
    setAttempt(value);
    try {
      if (value) sessionStorage.setItem(storageKey, JSON.stringify(value));
      else sessionStorage.removeItem(storageKey);
    } catch { /* Retry continues with the same submission ID in memory. */ }
  }

  async function send(submission: Submission) {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setError('');
    remember({submission, phase: 'pending'});
    try {
      await api<{id: string; amountCents: number; duplicate: boolean}>(endpoint, null, {
        method: 'POST', body: JSON.stringify(submission),
      });
      remember({submission, phase: 'confirmed'});
    } catch (err) {
      if (err instanceof ApiError && err.code === 'pledge_removed') {
        remember({submission, phase: 'removed'});
      } else if (err instanceof ApiError && err.status === 400) {
        // Validation rejected this write. Let the donor complete it using the same submission ID.
        remember({submission, phase: 'incomplete'});
        setError(err.message);
        refresh.current();
      } else if (err instanceof ApiError && err.code === 'submission_conflict') {
        // The ID may already be counted. Never silently replace it with a fresh pledge.
        setError('This pledge may already be recorded. Please ask an organizer to check it before submitting again.');
      } else if (err instanceof ApiError && err.status >= 400 && err.status < 500 && err.status !== 429) {
        remember(null);
        setError(err.message);
        refresh.current();
      } else {
        setError('Your pledge is awaiting confirmation. Retry to finish the same submission.');
      }
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending.current) return;
    const saved = currentAttempt.current;
    if (saved?.phase === 'pending') {
      void send(saved.submission);
      return;
    }
    if ((saved && saved.phase !== 'incomplete') || !session?.accepting) return;
    const amountCents = dollars(amount);
    const fullName = name.trim();
    const emailAddress = email.trim();
    const phoneNumber = phone.trim();
    if (!fullName || /[\x00-\x1f\x7f]/.test(fullName)) {
      setError('Enter your full name on one line.');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailAddress) || /[\x00-\x1f\x7f]/.test(emailAddress)) {
      setError('Enter a valid email address.');
      return;
    }
    const phoneDigits = phoneNumber.replace(/\D/g, '');
    if (!/^\+?[0-9 ().-]+$/.test(phoneNumber) || /[\x00-\x1f\x7f]/.test(phoneNumber) ||
      phoneNumber.length > 40 || phoneDigits.length < 7 || phoneDigits.length > 15) {
      setError('Enter a valid phone number with 7–15 digits, including your country code if needed.');
      return;
    }
    if (!amountCents || amountCents > 100_000_000_000) {
      setError('Enter a positive pledge amount.');
      return;
    }
    void send({id: saved?.submission.id || crypto.randomUUID(), name: fullName, amountCents, email: emailAddress, phone: phoneNumber});
  }

  function anotherPledge() {
    remember(null);
    setAmount('');
    setError('');
    refresh.current();
  }

  const pending = attempt?.phase === 'pending';
  const finished = attempt && (attempt.phase === 'confirmed' || attempt.phase === 'removed');
  return <main className="wrap narrow audience-pledge">
    <header className="small-head"><Brand/></header>
    {session && <p className="event-name">{session.event.title}{session.event.mode === 'practice' && ' · Practice session'}</p>}
    {missing ? <section className="panel form">
      <h1>Session unavailable</h1><p>This fundraiser session no longer exists.</p>
    </section> : finished ? <section className="panel form audience-receipt" role="status">
      <h1>{attempt.phase === 'confirmed' ? 'Pledge recorded' : 'Pledge removed'}</h1>
      <p className="audience-amount">{money(attempt.submission.amountCents)}</p>
      <p>{attempt.phase === 'confirmed'
        ? 'Thank you, ' + attempt.submission.name + '. Your pledge has been added to the fundraiser.'
        : 'An organizer removed this pledge from the fundraiser total.'}</p>
      {attempt.phase === 'confirmed' && <p className="audience-pledge-note">{pledgeReminder}</p>}
      {session?.accepting && <button className="secondary" onClick={anotherPledge}>Make another pledge</button>}
    </section> : <>
      <h1>Make a pledge</h1>
      {!session && !loadError && !pending && <p className="hint">Loading fundraiser…</p>}
      {session && !session.accepting && !pending && <p className="notice" role="status">
        {session.event.status === 'closed' ? 'This fundraiser has closed.' : 'Online pledging is currently paused.'}
      </p>}
      {loadError && <p className="notice error" role="alert">{loadError} <button className="link-btn" onClick={() => refresh.current()}>Retry</button></p>}
      {(session?.accepting || pending) && <form className="panel form" onSubmit={submit}>
        <fieldset className="audience-fields" disabled={busy || pending}>
          <legend className="audience-field-legend">Your pledge</legend>
          <Field label="Full name"><input name="name" autoComplete="name" value={name} onChange={event => setName(event.target.value)} maxLength={100} required/></Field>
          <Field label="Email"><input type="email" name="email" autoComplete="email" autoCapitalize="none" spellCheck={false} value={email} onChange={event => setEmail(event.target.value)} maxLength={254} required/></Field>
          <Field label="Phone number"><input type="tel" name="phone" inputMode="tel" autoComplete="tel" value={phone} onChange={event => setPhone(event.target.value)} maxLength={40} required/></Field>
          <Field label="Pledge amount ($)"><input name="amount" inputMode="decimal" value={amount} onChange={event => setAmount(event.target.value)} placeholder="0.00" required/></Field>
        </fieldset>
        <p className="hint">All fields are required. Your name and contact information are visible only to the organizers.</p>
        {pending && !busy && !error && <p className="notice" role="status">A pledge is awaiting confirmation. Retry to finish the same submission.</p>}
        {error && <p className="notice error" role="alert">{error}</p>}
        <p className="audience-pledge-note">{pledgeReminder}</p>
        <button className="primary submit" disabled={busy}>
          {busy ? 'Recording pledge…' : pending ? 'Retry pledge' : 'Submit pledge'}
        </button>
      </form>}
      {error && !session?.accepting && !pending && <p className="notice error" role="alert">{error}</p>}
    </>}
  </main>;
}
