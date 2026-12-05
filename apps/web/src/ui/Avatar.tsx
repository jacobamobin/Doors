'use client';
import { useState } from 'react';
import type { NodeRef } from '@rooms/core';
import { initials, portraitSrc, tint } from '@/world/atlas';
import { grabbable } from './drag';

export function Avatar({ name, photoUrl, size = 32, refNode, kind, onClick }: {
  name: string;
  photoUrl: string | null;
  size?: number;
  refNode?: NodeRef;
  kind?: 'known' | 'me' | 'outside';
  onClick?: () => void;
}) {
  const [bad, setBad] = useState(false);
  const [a, b] = tint(name);
  const src = bad ? null : portraitSrc(photoUrl, size * 2 > 96 ? 192 : 128);
  return (
    <div
      className={`av ${kind ?? ''} ${refNode ? 'grab' : ''}`}
      style={{ width: size, height: size, fontSize: Math.max(10, size * 0.34), background: `linear-gradient(135deg, ${a}, ${b})` }}
      onPointerDown={refNode ? grabbable(refNode, onClick) : undefined}
      onClick={refNode ? undefined : onClick}
      title={name}
    >
      {initials(name)}
      {src && <img src={src} alt="" draggable={false} onError={() => setBad(true)} onLoad={(e) => { if (e.currentTarget.naturalWidth <= 1) setBad(true); }} />}
    </div>
  );
}

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

export function SourceLink({ url, label }: { url: string; label?: string }) {
  if (!url) return null;
  return (
    <a className="src" href={url} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()} title={url}>
      <svg width="9" height="9" viewBox="0 0 10 10" fill="none"><path d="M3.5 1.5h5v5M8.5 1.5 2 8" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></svg>
      {label ?? hostOf(url)}
    </a>
  );
}
