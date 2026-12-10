'use client';

import { useEffect, useState, type CSSProperties } from 'react';
import { money, shareLink, type Snapshot } from '../../lib/tracker-client';
import { QRCodeSVG } from 'qrcode.react';
import { HeatMeter } from './HeatMeter';
import { Brand } from './ui';
import './projector.css';

function amountStyle(cents: number) {
  // Size long amounts to the available width, including on a narrow phone.
  return { '--amount-chars': money(cents).length } as CSSProperties;
}

export default function Projector({ snap, online }: { snap: Snapshot; online: boolean }) {
  const { event, totals } = snap;
  const [fullScreen, setFullScreen] = useState(false);
  const [screenHint, setScreenHint] = useState('');
  const percent = event.goalCents > 0 ? Math.floor((100 * totals.totalCents) / event.goalCents) : 0;
  const sessionLabel = event.status === 'closed' ? 'Final total' : 'Live total';
  const fullScreenLabel = fullScreen ? 'Exit full screen' : 'Enter full screen';
  const acceptingPledges = event.onlinePledgesEnabled && event.status === 'live';

  useEffect(() => {
    function update() {
      setFullScreen(Boolean(document.fullscreenElement));
    }
    update();
    document.addEventListener('fullscreenchange', update);
    return () => document.removeEventListener('fullscreenchange', update);
  }, []);

  async function toggleFullScreen() {
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else {
        await document.documentElement.requestFullscreen();
      }
      setScreenHint('');
    } catch {
      setScreenHint('Use your browser’s full-screen option.');
    }
  }

  return (
    <main className="projector">
      <img className="projector__bayline" src="/bayline.svg" alt="" />
      <header className="projector__header">
        <Brand className="projector__brand" />
        <div className="projector__controls">
          {event.mode === 'practice' && <span className="projector__practice">Practice</span>}
          <span className={`projector__status${online ? '' : ' projector__status--stale'}`}>
            {online ? sessionLabel : 'Reconnecting'}
          </span>
          <button
            className="projector__fullscreen"
            aria-label={fullScreenLabel}
            title={fullScreenLabel}
            onClick={toggleFullScreen}
          >
            <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
              <path d="M4 9V4h5m6 0h5v5m0 6v5h-5M9 20H4v-5" />
            </svg>
          </button>
        </div>
      </header>

      <section className="projector__body" aria-label="Fundraiser progress">
        <div className={'projector__intro' + (acceptingPledges ? ' projector__intro--audience' : '')}>
          <div className="projector__heading">
            <p className="projector__event">{event.title}</p>
            <h1>Total pledged</h1>
            <p className="projector__total" style={amountStyle(totals.totalCents)}>
              {money(totals.totalCents)}
            </p>
          </div>
          {acceptingPledges && <a className="projector__pledge" href={shareLink(event.id, 'audience')}
            target="_blank" rel="noreferrer" aria-label="Open the online pledge form">
            <QRCodeSVG value={shareLink(event.id, 'audience')} size={256} marginSize={4} level="M"
              fgColor="#12352c" bgColor="#ffffff" title="Scan to pledge"/>
            <span>Scan to pledge</span>
          </a>}
        </div>

        <div className="projector__meter">
          <div className="projector__caption">
            <strong>{percent.toLocaleString('en-US')}% of goal</strong>
            <span>Goal <b>{money(event.goalCents)}</b></span>
          </div>
          <HeatMeter totalCents={totals.totalCents} goalCents={event.goalCents} />
        </div>

        <dl className="projector__details">
          <div>
            <dt>Pledged tonight</dt>
            <dd style={amountStyle(totals.newCents)}>{money(totals.newCents)}</dd>
          </div>
          <div>
            <dt>Starting pledges</dt>
            <dd style={amountStyle(event.startingCents)}>{money(event.startingCents)}</dd>
          </div>
        </dl>
      </section>

      {!online && <p className="projector__notice" role="status">Showing the last confirmed total while reconnecting.</p>}
      {screenHint && <p className="projector__notice" role="status">{screenHint}</p>}
    </main>
  );
}
