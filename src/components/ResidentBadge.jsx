import React from 'react';
import { residentBadge, BADGE_LEGEND } from '../lib/residentBadge.js';

// Solid colours in inline styles: legible on every area colour and unaffected by the .dark sheet.
// (#1f2937 on #fff = 14.7:1; #fff on #1f2937 = 14.7:1.)
const STYLE = {
  emHome:     { background: '#ffffff', color: '#1f2937', border: '1px solid #1f2937' },
  bamc:       { background: '#1f2937', color: '#ffffff', border: '1px solid #1f2937' },
  offService: { background: '#ffffff', color: '#1f2937', border: '1px dashed #1f2937', fontStyle: 'italic' },
};
const KIND_TITLE = { emHome: 'EM Home', bamc: 'BAMC', offService: 'Off-service' };

export function ResidentBadge({ resident }) {
  const { text, kind } = residentBadge(resident);
  if (!text) return null;
  return (
    <span data-testid="resident-badge" data-kind={kind} title={`${KIND_TITLE[kind]} PGY-${resident.pgy}`}
      className="inline-block align-baseline ml-1 px-1 rounded text-[8px] leading-[11px] font-bold"
      style={STYLE[kind]}>{text}</span>
  );
}

export function ResidentBadgeLegend() {
  return <p data-testid="resident-badge-legend" className="no-print text-[11px] text-gray-500 mb-2">{BADGE_LEGEND}</p>;
}
