import type { CSSProperties } from 'react';
import { money } from '../../lib/tracker-client';
import './heat-meter.css';

type HeatMeterProps = {
  totalCents: number;
  goalCents: number;
  compact?: boolean;
};

export function HeatMeter({ totalCents, goalCents, compact = false }: HeatMeterProps) {
  const percent = goalCents > 0 ? (100 * totalCents) / goalCents : 0;
  const visiblePercent = Math.min(100, Math.max(0, percent));
  const style = { '--heat-level': `${visiblePercent}%` } as CSSProperties;

  return (
    <div
      className={`heat-meter${compact ? ' heat-meter--compact' : ''}`}
      role="meter"
      aria-label="Fundraising progress"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={visiblePercent}
      aria-valuetext={`${money(totalCents)} pledged toward ${money(goalCents)}`}
      style={style}
    >
      <div className="heat-meter__tube" aria-hidden="true">
        <div className="heat-meter__track">
          <div className="heat-meter__liquid" />
        </div>
        <div
          className={`heat-meter__bulb${visiblePercent > 0 ? ' heat-meter__bulb--filled' : ''}`}
        />
      </div>
      <div className="heat-meter__scale" aria-hidden="true">
        {[0, 25, 50, 75, 100].map(tick => <span key={tick}>{tick}%</span>)}
      </div>
    </div>
  );
}
