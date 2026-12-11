'use client';
import {useRef, useState, type FormEvent} from 'react';
import {api, ApiError, clearSessionStorage, dollars, money, requestHeaders, shareLink, time, type Entry, type Route, type Snapshot} from '../../lib/tracker-client';
import {Brand, Connection, Field} from './ui';
import {HeatMeter} from './HeatMeter';

type Props = {s: Snapshot; route: Route; online: boolean; refresh: () => Promise<void>};

export default function Organizer({s, route, online, refresh}: Props) {
  const [message, setMessage] = useState('');
  const [manualLink, setManualLink] = useState('');
  const [working, setWorking] = useState(false);
  const [voidTarget, setVoidTarget] = useState<Entry | null>(null);
  const [closePrompt, setClosePrompt] = useState(false);
  const deleteDialog = useRef<HTMLDialogElement>(null);
  const [deleteError, setDeleteError] = useState('');
  const root = '/api/events/' + s.event.id;
  const token = s.adminToken || route.token;
  const projector = shareLink(s.event.id, 'display');
  const audienceLink = shareLink(s.event.id, 'audience');
  const onlinePledgesEnabled = !!s.event.onlinePledgesEnabled;
  const acceptingOnlinePledges = onlinePledgesEnabled && s.event.status === 'live';
  const status = s.event.status === 'closed' ? 'Closed' : s.event.mode === 'practice' ? 'Practice' : 'Live event';

  async function copy(link: string, label: string) {
    try {
      await navigator.clipboard.writeText(link);
      setManualLink('');
      setMessage(label + ' copied.');
    } catch {
      setManualLink(link);
      setMessage('Select and copy the link below.');
    }
  }

  async function changeSettings(data: object, success: string) {
    setWorking(true);
    try {
      await api(root, token, {method: 'PATCH', body: JSON.stringify(data)});
      await refresh();
      setClosePrompt(false);
      setMessage(success);
    } catch (err) {
      setMessage((err as Error).message);
    } finally { setWorking(false); }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const title = String(form.get('title') || '').trim();
    const startingCents = dollars(String(form.get('start')));
    const goalCents = dollars(String(form.get('goal')));
    if (!title || !goalCents || startingCents === null) {
      setMessage('Enter a session name, starting amount and positive goal.');
      return;
    }
    void changeSettings({title, startingCents, goalCents}, 'Settings saved.');
  }

  async function voidEntry() {
    if (!voidTarget || working) return;
    setWorking(true);
    try {
      await api(root + '/pledges/' + voidTarget.id + '/void', token, {method: 'POST'});
      await refresh();
      setVoidTarget(null);
      setMessage(voidTarget.sectionKind === 'audience' ? 'Pledge removed from the total.' : 'Batch voided.');
    } catch (err) { setMessage((err as Error).message); }
    finally { setWorking(false); }
  }

  async function exportCsv() {
    setWorking(true);
    try {
      const response = await fetch(root + '/export', {headers: requestHeaders(token), cache: 'no-store'});
      if (!response.ok) throw new Error('Could not export the ledger.');
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement('a');
      link.href = url;
      link.download = 'muslim-center-of-san-francisco-pledges.csv';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 3000);
    } catch (err) { setMessage((err as Error).message); }
    finally { setWorking(false); }
  }

  async function deleteSession() {
    if (working) return;
    setWorking(true);
    setDeleteError('');
    try {
      await api(root, token, {method: 'DELETE'});
    } catch (err) {
      if (!(err instanceof ApiError && err.code === 'event_not_found')) {
        setDeleteError((err as Error).message);
        setWorking(false);
        return;
      }
    }
    clearSessionStorage(s.event.id);
    window.location.replace('/?deleted=1');
  }

  return <main className="wrap organizer">
    <header className="small-head"><a href="/" aria-label="Muslim Center of San Francisco sessions"><Brand/></a><Connection online={online}/></header>
    <p className="event-name">{status} · Organizer</p>
    <div className="heading-row"><h1>{s.event.title}</h1>
      <div className="actions projector-actions">
        <a className="primary open-projector" href={projector} target="_blank" rel="noreferrer">Open projector</a>
        <button className="secondary" onClick={() => copy(projector, 'Projector link')}>Copy projector link</button>
      </div>
    </div>
    <section className="total-panel panel" aria-label="Pledge totals">
      <div className="total-head">
        <span>Total pledged</span>
        <strong>{money(s.totals.totalCents)}</strong>
        <span>of {money(s.event.goalCents)} goal</span>
      </div>
      <HeatMeter totalCents={s.totals.totalCents} goalCents={s.event.goalCents} compact/>
      <div className="subtotals"><div><span>Starting pledges</span><b>{money(s.event.startingCents)}</b></div>
        <div><span>Pledged tonight</span><b>{money(s.totals.newCents)}</b></div>
      </div>
    </section>
    {message && <p className="notice" role="status">{message}</p>}
    {manualLink && <input aria-label="Link to copy" readOnly value={manualLink} onFocus={event => event.target.select()}/>}
    <section className="panel section-list"><h2>Sections</h2>
      {(s.sections || []).map(section => {
        const isAudience = section.kind === 'audience';
        const link = isAudience ? audienceLink : shareLink(s.event.id, 'section', section.token || '', section.id);
        return <div className="section-row" key={section.id}>
          <div className="section-info">{isAudience ? <strong>{section.label}</strong> : <a href={link} target="_blank" rel="noreferrer">{section.label}</a>}
            <small>{isAudience ? (acceptingOnlinePledges ? 'Online pledges open' : 'Online pledges closed')
              : section.leaders?.length ? section.leaders.map(lead => lead.name).join(', ') : 'No leads checked in'}</small>
          </div>
          <strong>{money(section.totalCents)}</strong>
          <button className="secondary copy" disabled={isAudience && !acceptingOnlinePledges}
            onClick={() => copy(link, section.label + ' link')}>Copy link</button>
        </div>;
      })}
    </section>
    <details className="panel disclosure"><summary>Recent entries</summary>
      <div className="actions"><button className="secondary" onClick={exportCsv} disabled={working}>Export CSV</button></div>
      {!s.entries.length && <p className="hint">No entries yet.</p>}
      {s.entries.map(entry => <div key={entry.id} className="data-row">
        <div><strong>{money(entry.totalCents)}</strong>
          <small>{entry.sectionLabel}{(entry.donorName || entry.leaderName) && ' · ' + (entry.donorName || entry.leaderName)} · {time(entry.createdAt)}</small>
          {entry.donorEmail && <small>{entry.donorEmail}</small>}
          {entry.donorPhone && <small>{entry.donorPhone}</small>}
          {entry.sectionKind !== 'audience' && <small>{money(entry.unitAmountCents)} × {entry.quantity}</small>}
        </div>
        {entry.voidedAt ? <span>{entry.sectionKind === 'audience' ? 'Removed' : 'Voided'}</span>
          : <button className="link-btn" onClick={() => setVoidTarget(entry)}>{entry.sectionKind === 'audience' ? 'Remove pledge' : 'Void batch'}</button>}
      </div>)}
    </details>
    <details className="panel disclosure"><summary>Session settings</summary>
      <form className="form" onSubmit={save}>
        <Field label="Session name"><input name="title" defaultValue={s.event.title} maxLength={100} required/></Field>
        <div className="field-pair">
          <Field label="Starting pledges ($)"><input name="start" inputMode="decimal" defaultValue={s.event.startingCents / 100} required/></Field>
          <Field label="Goal ($)"><input name="goal" inputMode="decimal" defaultValue={s.event.goalCents / 100} required/></Field>
        </div>
        <button className="primary" disabled={working}>Save settings</button>
      </form>
      <section className="online-pledges" aria-label="Online pledges">
        <label className="online-pledges-switch">
          <input type="checkbox" role="switch" checked={onlinePledgesEnabled} disabled={working}
            onChange={event => changeSettings({onlinePledgesEnabled: event.target.checked},
              event.target.checked ? 'Online pledges enabled.' : 'Online pledges turned off.')}/>
          <span>Allow online pledges</span>
        </label>
        <p className="hint">{onlinePledgesEnabled
          ? 'Audience pledges count toward the total. Names, emails, and phone numbers are visible to organizers.'
          : 'Turn on a public pledge form and show its QR code on the projector.'}</p>
        {acceptingOnlinePledges && <div className="actions">
          <button className="secondary" onClick={() => copy(audienceLink, 'Pledge link')}>Copy pledge link</button>
          <a href={audienceLink} target="_blank" rel="noreferrer">Open pledge form</a>
        </div>}
      </section>
      <div className="actions">
        <button className="secondary" onClick={() => copy(shareLink(s.event.id, 'admin', token), 'Organizer link')}>Copy organizer link</button>
        <button className="link-btn" disabled={working} onClick={() => {
          if (s.event.status === 'closed') void changeSettings({status:'live'}, 'Session reopened.');
          else setClosePrompt(true);
        }}>{s.event.status === 'closed' ? 'Reopen session' : 'Close session'}</button>
      </div>
      {closePrompt && <div className="notice"><p>Close entry for every section?</p><div className="actions">
        <button className="secondary" onClick={() => setClosePrompt(false)}>Cancel</button>
        <button className="danger" disabled={working} onClick={() => changeSettings({status:'closed'}, 'Session closed.')}>Close entry</button>
      </div></div>}
      <button className="link-btn delete-session" aria-haspopup="dialog" disabled={working} onClick={() => {
        setDeleteError('');
        setClosePrompt(false);
        deleteDialog.current?.showModal();
      }}>Delete session</button>
    </details>
    <dialog ref={deleteDialog} className="panel delete-dialog" aria-labelledby="delete-session-title"
      aria-describedby="delete-session-description" onCancel={event => { if (working) event.preventDefault(); }}>
      <h2 id="delete-session-title">Delete “{s.event.title}”?</h2>
      <p id="delete-session-description">This permanently removes the session, its pledges, sections, and lead names. Its shared links will stop working.</p>
      {deleteError && <p role="alert" className="notice error">{deleteError}</p>}
      <div className="actions">
        <button className="secondary" autoFocus disabled={working} onClick={() => deleteDialog.current?.close()}>Cancel</button>
        <button className="danger" disabled={working} onClick={deleteSession}>{working ? 'Deleting…' : 'Delete permanently'}</button>
      </div>
    </dialog>
    {voidTarget && <div className="backdrop"><section className="dialog panel" role="alertdialog" aria-modal="true"
      aria-label={voidTarget.sectionKind === 'audience' ? 'Remove this pledge' : 'Void this batch'}>
      <h2>{voidTarget.sectionKind === 'audience' ? 'Remove this pledge?' : 'Void this batch?'}</h2>
      <p>Remove {money(voidTarget.totalCents)}{voidTarget.donorName && ' pledged by ' + voidTarget.donorName} from {voidTarget.sectionLabel} and the room total.</p>
      <div className="actions"><button className="secondary" autoFocus onClick={() => setVoidTarget(null)}>Cancel</button>
        <button className="danger" disabled={working} onClick={voidEntry}>{voidTarget.sectionKind === 'audience' ? 'Remove pledge' : 'Void batch'}</button></div>
    </section></div>}
  </main>;
}
