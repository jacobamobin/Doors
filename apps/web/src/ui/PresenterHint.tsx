'use client';
import { usePresenter } from '@/state/presenter';

/** Presenter controls, said quietly: a small hint, or "Held · Space to continue" while held. */
export function PresenterHint() {
  const held = usePresenter((s) => s.held);
  return (
    <div className={`pr-hint ${held ? 'held' : ''}`} role="status" aria-live="polite">
      {held ? <><i aria-hidden />Held · <kbd>Space</kbd> to continue</> : <><kbd>Space</kbd> or <kbd>→</kbd> next · <kbd>←</kbd> back</>}
    </div>
  );
}
