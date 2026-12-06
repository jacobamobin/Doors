'use client';
import { useEffect, useState } from 'react';
import { loadImage } from './images';

/** a portrait or icon through the shared image queue; null until it has loaded (or when there is none) */
export function useImg(src: string | null): string | null {
  const [ok, setOk] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setOk(null);
    if (src) loadImage(src, true).then((img) => live && setOk(img ? src : null));
    return () => { live = false; };
  }, [src]);
  return ok;
}
