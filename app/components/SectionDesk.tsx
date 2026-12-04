'use client';
import {useEffect, useRef, useState, type FormEvent} from 'react';
import {api, ApiError, dollars, money, time, type Entry, type Pending, type Route, type Snapshot} from '../../lib/tracker-client';
import {Brand, Connection, Field} from './ui';

type Props = {s: Snapshot; route: Route; online: boolean; refresh: () => Promise<void>};
type Lead = {id: string; name: string};
const presets = [50000, 10000, 5000, 2500, 1000, 500];

export default function SectionDesk({s, route, online, refresh}: Props) {
  const section = s.section!;
  const root = '/api/events/' + s.event.id;
  const scope = s.event.id + ':' + section.id;
  const leadKey = 'sunbula:lead:' + scope;
  const draftKey = leadKey + ':joining';
  const legacyQueue = 'mcsf:pending:' + scope;
  const queuePrefix = 'sunbula:outbox:' + scope + ':';

  const [lead, setLead] = useState<Lead | null>(null);
  const [switching, setSwitching] = useState(false);
  const [name, setName] = useState('');
  const [joining, setJoining] = useState(false);
  const [ready, setReady] = useState(false);
  const [amount, setAmount] = useState<number | 'custom' | null>(null);
  const [custom, setCustom] = useState('');
  const [multiplier, setMultiplier] = useState('1');
  const [pending, setPending] = useState<Pending[]>([]);
  const [saving, setSaving] = useState(false);
  const [undoBusy, setUndoBusy] = useState('');
  const [feedback, setFeedback] = useState('');
  const [error, setError] = useState('');
  const sending = useRef(false);
  const mounted = useRef(true);
  const submitting = useRef(false);
  const flushRef = useRef<() => Promise<void>>(async () => {});
  const latestSubmission = useRef('');
  const multiplierRef = useRef(multiplier);
  multiplierRef.current = multiplier;

  function readQueue(): Pending[] {
    // Each entry has its own key so another open tab cannot overwrite a pending pledge.
    return Object.keys(localStorage).filter(key => key.startsWith(queuePrefix))
      .map(key => JSON.parse(localStorage.getItem(key)!) as Pending)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  function showPending() {
    if (mounted.current) setPending(readQueue());
  }

  flushRef.current = async () => {
    if (sending.current || !mounted.current || !navigator.onLine) return;
    sending.current = true;
    try {
      for (const item of readQueue()) {
        if (item.error) continue;
        try {
          await api(root + '/pledges', route.token, {
            method: 'POST',
            body: JSON.stringify({
              id: item.id, unitAmountCents: item.unitAmountCents,
              quantity: item.quantity, leaderId: item.leaderId
            })
          });
          localStorage.removeItem(queuePrefix + item.id);
          if (mounted.current) {
            setFeedback(money(item.unitAmountCents * item.quantity) + ' recorded.');
            if (item.id === latestSubmission.current && multiplierRef.current === String(item.quantity)) {
              setMultiplier('1');
            }
          }
        } catch (err) {
          if (err instanceof ApiError && err.code === 'event_not_found') {
            if (mounted.current) void refresh();
            return;
          }
          if (err instanceof ApiError && err.status >= 400 && err.status < 500 && err.status !== 429) {
            localStorage.setItem(queuePrefix + item.id, JSON.stringify({...item, error: err.message}));
          } else {
            if (mounted.current) setFeedback('Saved on this device. Waiting to sync.');
            break;
          }
        }
      }
      showPending();
      if (mounted.current) void refresh();
    } catch {
      if (mounted.current) setError('Device storage is unavailable. Reopen this section before entering more pledges.');
    } finally {
      sending.current = false;
      submitting.current = false;
      if (mounted.current) setSaving(false);
    }
  };

  useEffect(() => {
    mounted.current = true;
    function sync() {
      if (document.visibilityState !== 'visible') return;
      try {
        const queued = readQueue();
        setPending(queued);
        if (queued.some(item => !item.error)) void flushRef.current();
      } catch { setError('Could not read the pledges saved on this device.'); }
    }
    try {
      const previous: Pending[] = JSON.parse(localStorage.getItem(legacyQueue) || '[]');
      for (const entry of previous) {
        if (!localStorage.getItem(queuePrefix + entry.id)) {
          localStorage.setItem(queuePrefix + entry.id, JSON.stringify(entry));
        }
      }
      localStorage.removeItem(legacyQueue);
      const savedLead = JSON.parse(localStorage.getItem(leadKey) || 'null') as Lead | null;
      const draft = JSON.parse(localStorage.getItem(draftKey) || 'null') as Lead | null;
      setLead(savedLead);
      if (draft) {
        setSwitching(Boolean(savedLead));
        setName(draft.name);
      }
      setReady(true);
      sync();
    } catch {
      setError('Allow device storage in your browser, then reopen your section link.');
    }
    const timer = setInterval(sync, 3500);
    window.addEventListener('online', sync);
    window.addEventListener('storage', sync);
    document.addEventListener('visibilitychange', sync);
    return () => {
      mounted.current = false;
      clearInterval(timer);
      window.removeEventListener('online', sync);
      window.removeEventListener('storage', sync);
      document.removeEventListener('visibilitychange', sync);
    };
  }, [scope]);

  async function join(event: FormEvent) {
    event.preventDefault();
    const displayName = name.trim();
    if (!displayName || joining || !ready) return;
    setJoining(true);
    setError('');
    try {
      const old = JSON.parse(localStorage.getItem(draftKey) || 'null') as Lead | null;
      const draft = old?.name === displayName ? old : {id: crypto.randomUUID(), name: displayName};
      localStorage.setItem(draftKey, JSON.stringify(draft));
      await api(root + '/join', route.token, {
        method: 'POST', body: JSON.stringify({leaderId: draft.id, name: draft.name})
      });
      localStorage.setItem(leadKey, JSON.stringify(draft));
      localStorage.removeItem(draftKey);
      setLead(draft);
      setSwitching(false);
      setFeedback('');
      setName('');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save your check-in on this device.');
    } finally {
      setJoining(false);
    }
  }

  const cents = amount === 'custom' ? dollars(custom) : amount === null ? 0 : amount * 100;
  const quantity = Number(multiplier);
  const total = (cents || 0) * quantity;
  const valid = !!cents && Number.isInteger(quantity) && quantity >= 1 && quantity <= 1000 && total <= 100000000000;
  const closed = s.event.status === 'closed';

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!lead || !ready || !valid || closed || submitting.current || saving || sending.current) return;
    submitting.current = true;
    setError('');
    const item: Pending = {
      id: crypto.randomUUID(), unitAmountCents: cents!, quantity,
      leaderId: lead.id, createdAt: new Date().toISOString()
    };
    try {
      localStorage.setItem(queuePrefix + item.id, JSON.stringify(item));
      showPending();
      latestSubmission.current = item.id;
    } catch {
      submitting.current = false;
      setError('Could not save this pledge on your device. Please try again.');
      return;
    }
    if (!navigator.onLine) {
      setFeedback('Saved on this device. Waiting to sync.');
      submitting.current = false;
      return;
    }
    setSaving(true);
    await flushRef.current();
  }

  async function undo(entry: Entry) {
    if (undoBusy) return;
    setUndoBusy(entry.id);
    setError('');
    try {
      await api(root + '/pledges/' + entry.id + '/void', route.token, {method: 'POST'});
      setFeedback(money(entry.totalCents) + ' undone.');
      await refresh();
    } catch {
      setError('Check the recent entries and retry Undo if the batch is still recorded.');
    } finally { setUndoBusy(''); }
  }

  return <main className="wrap narrow">
    <header className="small-head"><Brand/><Connection online={online}/></header>
    <p className="event-name">{s.event.title}{s.event.mode === 'practice' && ' · Practice'}</p>
    <div className="heading-row"><h1>{section.label}</h1>
      {lead && !switching && <button className="link-btn" onClick={() => {setSwitching(true); setFeedback(''); setError('');}}>Switch lead</button>}
    </div>
    {error && <p className="notice error" role="alert">{error}</p>}
    {closed && <p className="notice">This session is closed.</p>}
    {ready && (!lead || switching) && <form className="panel form" onSubmit={join}>
      <Field label="Your name"><input aria-label="Section lead name" autoComplete="given-name" maxLength={60} value={name} onChange={e => setName(e.target.value)} required/></Field>
      <p className="hint">Visible to the organizers.</p>
      <button className="primary" disabled={joining || closed || !name.trim()}>{joining ? 'Joining…' : 'Join section'}</button>
      {switching && <button type="button" className="secondary" disabled={joining} onClick={() => {
        localStorage.removeItem(draftKey); setSwitching(false); setName(''); setError('');
      }}>Cancel</button>}
    </form>}
    {lead && !switching && <>
      <form className="panel form pledge-form" onSubmit={submit}>
        <fieldset disabled={closed}><legend>Pledge amount</legend>
          <div className="presets">{presets.map(value => <button key={value} type="button" aria-pressed={amount === value}
            onClick={() => setAmount(value)}>{money(value * 100)}</button>)}</div>
          <button type="button" className="custom-choice" aria-pressed={amount === 'custom'} onClick={() => setAmount('custom')}>Custom amount</button>
          {amount === 'custom' && <input aria-label="Custom amount in dollars" inputMode="decimal" placeholder="Amount in dollars"
            value={custom} onChange={e => setCustom(e.target.value)} autoFocus/>}
        </fieldset>
        <div className="multiplier"><label htmlFor="quantity">Multiplier</label><div className="stepper">
          <button aria-label="Decrease multiplier" type="button" disabled={closed || quantity <= 1} onClick={() => setMultiplier(String(Math.max(1, (quantity || 1) - 1)))}>−</button>
          <input id="quantity" inputMode="numeric" pattern="[0-9]*" value={multiplier} onChange={e => setMultiplier(e.target.value.replace(/\D/g,'').slice(0,4))}/>
          <button aria-label="Increase multiplier" type="button" disabled={closed || quantity >= 1000} onClick={() => setMultiplier(String(Math.min(1000, (quantity || 0) + 1)))}>+</button>
        </div></div>
        <button type="submit" className="primary submit" disabled={!valid || closed || saving}>
          {saving ? 'Recording…' : valid ? 'Add ' + money(total) + ' · ' + quantity + (quantity === 1 ? ' pledge' : ' pledges') : 'Select an amount'}
        </button>
        {feedback && <p aria-live="polite" className="receipt">{feedback}</p>}
      </form>
      <details className="panel disclosure"><summary>Recent entries</summary>
        {s.entries.length === 0 && <p className="hint">No entries yet.</p>}
        {s.entries.slice(0,8).map(entry => <div className="data-row" key={entry.id}>
          <div><strong>{money(entry.totalCents)}</strong><small>{money(entry.unitAmountCents)} × {entry.quantity} · {time(entry.createdAt)}</small></div>
          {entry.voidedAt ? <span>Voided</span> : <button className="link-btn" disabled={!!undoBusy || closed} onClick={() => undo(entry)}>
            {undoBusy === entry.id ? 'Undoing…' : 'Undo batch'}
          </button>}
        </div>)}
      </details>
    </>}
    {pending.length > 0 && <section className="panel"><h2>On this device</h2>{pending.map(item => <div className="data-row" key={item.id}>
      <div><strong>{money(item.unitAmountCents * item.quantity)}</strong><small>{item.error || 'Pending confirmation'}</small></div>
      {item.error && <button className="link-btn" onClick={() => {localStorage.removeItem(queuePrefix + item.id); showPending();}}>Dismiss</button>}
    </div>)}</section>}
  </main>;
}
