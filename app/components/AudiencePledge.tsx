'use client';
import {useEffect, useRef, useState, type FormEvent} from 'react';
import {api, ApiError, dollars, money} from '../../lib/tracker-client';
import {Brand, Field} from './ui';
import './audience-pledge.css';

type Session = {
  event: {id: string; title: string; mode: 'live' | 'practice'; status: 'live' | 'closed'; onlinePledgesEnabled: boolean};
  accepting: boolean;
};
type Submission = {id: string; name: string; amountCents: number; email: string};
type Attempt = {submission: Submission; phase: 'pending' | 'confirmed' | 'removed'};

function savedAttempt(storageKey: string): Attempt | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(storageKey) || 'null') as Attempt | null;
    if (value && ['pending', 'confirmed', 'removed'].includes(value.phase) &&
      typeof value.submission?.id === 'string' && typeof value.submission.name === 'string' &&
      typeof value.submission.email === 'string' && Number.isSafeInteger(value.submission.amountCents) &&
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
    if (saved || !session?.accepting) return;
    const amountCents = dollars(amount);
    if (!name.trim() || !amountCents || amountCents > 100_000_000_000) {
      setError('Enter your name and a positive pledge amount.');
      return;
    }
    void send({id: crypto.randomUUID(), name: name.trim(), amountCents, email: email.trim()});
  }

  function anotherPledge() {
    remember(null);
    setAmount('');
    setError('');
    refresh.current();
  }

  const pending = attempt?.phase === 'pending';
  const finished = attempt && !pending;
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
          <Field label="Your name"><input name="name" autoComplete="name" value={name} onChange={event => setName(event.target.value)} maxLength={100} required/></Field>
          <Field label="Pledge amount ($)"><input name="amount" inputMode="decimal" value={amount} onChange={event => setAmount(event.target.value)} placeholder="0.00" required/></Field>
          <Field label="Email (optional)"><input type="email" name="email" autoComplete="email" value={email} onChange={event => setEmail(event.target.value)} maxLength={254}/></Field>
        </fieldset>
        <p className="hint">Your name and email are visible only to the organizers.</p>
        {pending && !busy && !error && <p className="notice" role="status">A pledge is awaiting confirmation. Retry to finish the same submission.</p>}
        {error && <p className="notice error" role="alert">{error}</p>}
        <button className="primary submit" disabled={busy}>
          {busy ? 'Recording pledge…' : pending ? 'Retry pledge' : 'Submit pledge'}
        </button>
      </form>}
      {error && !session?.accepting && !pending && <p className="notice error" role="alert">{error}</p>}
    </>}
  </main>;
}
