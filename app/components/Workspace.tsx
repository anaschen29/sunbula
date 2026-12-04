'use client';
import {useEffect, useState, type FormEvent} from 'react';
import {api, ApiError, dollars, saveOrganizerKey, shareLink, type TrackerEvent} from '../../lib/tracker-client';
import {Brand, Field, organizationName} from './ui';

type Access = 'loading' | 'ready' | 'access-key';
type SessionList = {events: TrackerEvent[]};

export default function Workspace() {
  const [access, setAccess] = useState<Access>('loading');
  const [sessions, setSessions] = useState<TrackerEvent[]>([]);
  const [showCreate, setShowCreate] = useState(false);
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [sessionDeleted] = useState(() => new URLSearchParams(window.location.search).get('deleted') === '1');

  useEffect(() => {
    if (sessionDeleted) window.history.replaceState(null, '', '/');
  }, [sessionDeleted]);

  function showSessions(data: SessionList) {
    setSessions(data.events);
    setAccess('ready');
    setShowCreate(data.events.length === 0);
    setError('');
  }

  useEffect(() => {
    let mounted = true;
    api<SessionList>('/api/events').then(result => {
      if (mounted) showSessions(result);
    }).catch(error => {
      if (!mounted) return;
      if (error instanceof ApiError && error.status === 401) {
        setAccess('access-key');
        setError('');
      } else {
        setError('Could not load your sessions.');
      }
    });
    return () => { mounted = false; };
  }, [retry]);

  async function unlock(event: FormEvent) {
    event.preventDefault();
    if (!key || busy) return;
    setBusy(true);
    setError('');
    try {
      const result = await api<SessionList>('/api/events', '', {headers: {'X-Organizer-Key': key}});
      saveOrganizerKey(key);
      setKey('');
      showSessions(result);
    } catch (err) {
      setError(err instanceof ApiError && err.status === 401 ? 'Check your organizer key and try again.' : (err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const data = new FormData(event.currentTarget);
    const title = String(data.get('name') || '').trim();
    const startingCents = dollars(String(data.get('start')));
    const goalCents = dollars(String(data.get('goal')));
    const sectionCount = Number(data.get('sections'));
    if (!title || startingCents === null || !goalCents || !Number.isInteger(sectionCount) || sectionCount < 1 || sectionCount > 100) {
      setError('Enter a name, amounts in dollars, and 1–100 sections.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const result = await api<{eventId: string; adminToken: string}>('/api/events', '', {
        method: 'POST',
        body: JSON.stringify({title, startingCents, goalCents, sectionCount, mode: data.get('mode')})
      });
      window.location.assign(shareLink(result.eventId, 'admin', result.adminToken));
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return <main className="wrap workspace">
    <img className="workspace-bayline" src="/bayline.svg" alt=""/>
    <header className="small-head"><Brand/><span>Organizer</span></header>
    <div className="heading-row">
      <h1>Fundraiser sessions</h1>
      {access === 'ready' && sessions.length > 0 && <button className="secondary" onClick={() => setShowCreate(value => !value)}>
        {showCreate ? 'Cancel' : 'New session'}
      </button>}
    </div>
    {sessionDeleted && <p className="notice" role="status">Session deleted.</p>}
    {access === 'loading' && !error && <p>Loading…</p>}
    {access === 'access-key' && <form className="panel form" onSubmit={unlock}>
      <Field label="Organizer key"><input type="password" value={key} autoComplete="current-password" onChange={e => setKey(e.target.value)} required/></Field>
      <button className="primary" disabled={busy}>{busy ? 'Checking…' : 'Open workspace'}</button>
    </form>}
    {error && <p role="alert" className="notice error">{error} {access === 'loading' && <button onClick={() => setRetry(n => n + 1)}>Retry</button>}</p>}
    {access === 'ready' && <>
      {showCreate && <form className="panel form" onSubmit={create}>
        <h2>New session</h2>
        <Field label="Session name"><input name="name" defaultValue={organizationName + ' Fundraiser'} maxLength={100} required/></Field>
        <div className="field-pair">
          <Field label="Starting pledges ($)"><input name="start" inputMode="decimal" defaultValue="0" required/></Field>
          <Field label="Goal ($)"><input name="goal" inputMode="decimal" placeholder="1,000,000" required/></Field>
        </div>
        <div className="field-pair">
          <Field label="Sections"><input type="number" name="sections" inputMode="numeric" defaultValue={6} min={1} max={100} required/></Field>
          <Field label="Session type"><select name="mode"><option value="live">Live event</option><option value="practice">Practice</option></select></Field>
        </div>
        <button type="submit" className="primary" disabled={busy}>{busy ? 'Creating…' : 'Create session'}</button>
      </form>}
      {sessions.length > 0 && <div className="panel list">
        {sessions.map(session => <a key={session.id} className="session-row" href={'/?view=admin&event=' + encodeURIComponent(session.id)}>
          <span><strong>{session.title}</strong><small>{new Date(session.createdAt).toLocaleDateString('en-US', {month:'short', day:'numeric', year:'numeric'})}</small></span>
          <span>{session.status === 'closed' ? 'Closed' : session.mode === 'practice' ? 'Practice' : 'Live event'}</span>
        </a>)}
      </div>}
    </>}
  </main>;
}
