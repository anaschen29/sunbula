import type {ReactNode} from 'react';

export const organizationName = 'Muslim Center of San Francisco';

export function Brand({className = 'brand'}: {className?: string}) {
  return <span className={className}><img src="/mcsf-logo.svg" alt="" width="40" height="40"/><span>{organizationName}</span></span>;
}

export function Connection({online}: {online: boolean}) {
  return <span className={'connection' + (online ? '' : ' offline')}><i/>{online ? 'Live' : 'Reconnecting'}</span>;
}

export function Field({label, children}: {label: string; children: ReactNode}) {
  return <label className="field"><span>{label}</span>{children}</label>;
}

export function StatePanel({title, detail, children}: {title: string; detail?: string; children?: ReactNode}) {
  return <main className="wrap narrow">
    <Brand/>
    <h1>{title}</h1>
    {detail && <p className="muted">{detail}</p>}
    {children}
  </main>;
}
