'use client';
import {useCallback, useEffect, useRef, useState} from 'react';
import {api, ApiError, clearSessionStorage, readRoute, type Route, type Snapshot} from '../lib/tracker-client';
import Workspace from './components/Workspace';
import Organizer from './components/Organizer';
import SectionDesk from './components/SectionDesk';
import Projector from './components/Projector';
import AudiencePledge from './components/AudiencePledge';
import {StatePanel} from './components/ui';

function Session({route}: {route: Route}) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [online, setOnline] = useState(true);
  const [error, setError] = useState('');
  const [locked, setLocked] = useState(false);
  const [missing, setMissing] = useState(false);
  const activeRequest = useRef<Promise<void> | null>(null);
  const mounted = useRef(true);

  const refresh = useCallback(() => {
    if (activeRequest.current) return activeRequest.current;
    const display = route.view === 'display';
    const path = '/api/events/' + encodeURIComponent(route.eventId) + (display ? '/projector' : '/state');
    const request = api<Snapshot>(path, display ? null : route.token)
      .then(data => {
        if (!mounted.current) return;
        if (data.role !== route.view) {
          throw new ApiError('Open the complete link provided by your organizer.', 403);
        }
        setSnapshot(data);
        setOnline(true);
        setError('');
        setLocked(false);
      })
      .catch(error => {
        if (!mounted.current) return;
        if (error instanceof ApiError && error.code === 'event_not_found') {
          clearSessionStorage(route.eventId);
          setSnapshot(null);
          setMissing(true);
          return;
        }
        const denied = error instanceof ApiError && [400,401,403,404].includes(error.status);
        setOnline(false);
        setLocked(denied);
        if (denied) setSnapshot(null);
        setError(denied ? 'Open the complete link provided by your organizer.' : 'Check your connection and try again.');
      })
      .finally(() => { activeRequest.current = null; });
    activeRequest.current = request;
    return request;
  }, [route]);

  useEffect(() => {
    mounted.current = true;
    if (missing) return;
    const update = () => { if (document.visibilityState === 'visible') void refresh(); };
    const offline = () => setOnline(false);
    void refresh();
    const timer = setInterval(update, 1100);
    window.addEventListener('online', update);
    window.addEventListener('offline', offline);
    window.addEventListener('focus', update);
    document.addEventListener('visibilitychange', update);
    return () => {
      mounted.current = false;
      clearInterval(timer);
      window.removeEventListener('online', update);
      window.removeEventListener('offline', offline);
      window.removeEventListener('focus', update);
      document.removeEventListener('visibilitychange', update);
    };
  }, [refresh, missing]);

  if (missing) return <StatePanel title="Session unavailable" detail="This session no longer exists.">
    {route.view !== 'display' && <a href="/">Organizer home</a>}
  </StatePanel>;
  if (!snapshot) return <StatePanel title={locked ? 'Session unavailable' : error ? 'Waiting for connection' : 'Opening session…'} detail={error}>
    {error && <div className="actions"><button className="primary" onClick={refresh}>Retry</button>
      {route.view !== 'display' && <a href="/">Organizer home</a>}</div>}
  </StatePanel>;
  if (snapshot.role === 'display') return <Projector snap={snapshot} online={online}/>;
  if (snapshot.role === 'section') return <SectionDesk key={snapshot.event.id + snapshot.section?.id} s={snapshot} route={route} online={online} refresh={refresh}/>;
  return <Organizer s={snapshot} route={route} online={online} refresh={refresh}/>;
}

export default function Home() {
  const [route, setRoute] = useState<Route | null | undefined>(undefined);
  useEffect(() => { setRoute(readRoute()); }, []);
  if (route === undefined) return <StatePanel title="Opening pledge tracker…"/>;
  if (route?.view === 'audience') {
    if (!route.eventId) return <StatePanel title="Pledge link needed" detail="Open the link shared by the organizers to pledge to their event."/>;
    return <AudiencePledge key={route.eventId} eventId={route.eventId}/>;
  }
  if (route?.view === 'display' && !route.eventId) {
    return <StatePanel title="Projector link needed" detail="Ask the organizer to open the session and choose Copy projector link."/>;
  }
  return route ? <Session route={route}/> : <Workspace/>;
}
