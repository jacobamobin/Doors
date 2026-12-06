'use client';
import { useEffect, useState } from 'react';
import { loadImage } from './images';
import type { NodeRef } from '@rooms/core';
import { initials, portraitSrc, tint } from '@/world/atlas';
import { grabbable } from './drag';
import { hostname } from './url';
import { SiteLogo } from './SiteLogo';

export function Avatar({ name, photoUrl, size = 32, refNode, kind, onClick }: {
  name: string;
  photoUrl: string | null;
  size?: number;
  refNode?: NodeRef;
  kind?: 'known' | 'me' | 'outside';
  onClick?: () => void;
}) {
  const [a, b] = tint(name);
  const want = portraitSrc(photoUrl, size >= 60 ? 192 : 128);
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setSrc(null);
    if (want) loadImage(want, true).then((img) => live && setSrc(img ? want : null));
    return () => { live = false; };
  }, [want]);
  return (
    <div
      className={`av ${kind ?? ''} ${refNode ? 'grab' : ''}`}
      style={{ width: size, height: size, fontSize: Math.max(10, size * 0.34), background: `linear-gradient(135deg, ${a}, ${b})` }}
      onPointerDown={refNode ? grabbable(refNode, onClick) : undefined}
      onClick={refNode ? undefined : onClick}
      title={name}
    >
      {initials(name)}
      {src && <img src={src} alt="" draggable={false} />}
    </div>
  );
}

export function hostOf(url: string): string {
  return hostname(url) ?? url;
}

export function SourceLink({ url, label }: { url: string; label?: string }) {
  if (!url) return null;
  return (
    <a className="src" href={url} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()} title={url}>
      <SiteLogo site={hostOf(url)} host={hostOf(url)} size={12} className="src-ic" />
      {label ?? hostOf(url)}
    </a>
  );
}
