import { useEffect, useRef, useState } from 'react';

// How long "✓ Saved" or "✕ Failed" stays on the button before its own label returns.
const RESULT_MS = 1800;
type Props = Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'onClick'> & {
  // Resolves false when it failed (the reason shows in the banner), a string to show as the result, null for no result.
  onClick: (event: React.MouseEvent<HTMLButtonElement>) => unknown;
  done?: string;
  // Work this button started that is tracked elsewhere, such as an answer being written.
  working?: boolean;
};
// A button that answers the click where it was made: a spinner while it works, then what happened.
export function Button({ onClick, done, working = false, className = '', children, ...rest }: Props) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  async function click(event: React.MouseEvent<HTMLButtonElement>) {
    if (busy) return;
    clearTimeout(timer.current); setResult(null); setBusy(true);
    let outcome: unknown;
    try { outcome = await onClick(event); } catch { outcome = false; }
    setBusy(false);
    const text = outcome === false ? 'Failed' : typeof outcome === 'string' ? outcome : outcome === null ? '' : done;
    if (!text) return;
    setResult({ ok: outcome !== false, text });
    timer.current = setTimeout(() => setResult(null), RESULT_MS);
  }
  const spinning = busy || working;
  const icon = className.includes('icon-button');
  return <button {...rest} className={`${className}${spinning ? ' is-busy' : result ? result.ok ? ' is-done' : ' is-failed' : ''}`} aria-busy={spinning || undefined} onClick={click}>{result && !spinning ? `${result.ok ? '✓' : '✕'}${icon ? '' : ` ${result.text}`}` : children}</button>;
}

// Never read, restore or clear the system clipboard. Native keyboard activation also produces a trusted click.
export async function copyText(event: React.MouseEvent, text: string) {
  if (!event.isTrusted || !document.hasFocus() || !navigator.userActivation.isActive || !text.trim())
    throw new Error('Focus Ctrue and choose Copy.');
  try { await navigator.clipboard.writeText(text); }
  catch { throw new Error('Could not copy. Check clipboard permissions.'); }
}
