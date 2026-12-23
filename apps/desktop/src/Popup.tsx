import { copyText } from './Button';
import { useEffect, useRef, useState } from 'react';
import { prettyShortcut } from './api';
import { Markdown } from './Markdown';
import type { WalkStep } from './steps';
const hintFor = (shortcuts: Record<string, string>, mac: boolean) => { const key = (value: string) => prettyShortcut(value, mac).replaceAll(' ', ''); return `${key(shortcuts.capture)} listen · ${key(shortcuts.screenshot)} answer screen · ${key(shortcuts.collect)} add screen · ${key(shortcuts.hide)} hide`; };
import './popup.css';

// The pop-up only displays what the main window sends it and passes follow-up questions back.
type PopupState = { status: 'ready' | 'connecting' | 'listening' | 'thinking'; question: string; answer: string; heard: string; error: string; shots: number; mic: boolean; voice: number; history: { question: string; text: string }[]; walk: { step: WalkStep; index: number; total: number; more: boolean; explanation: string } | null };
const initial: PopupState = { status: 'ready', question: '', answer: '', heard: '', error: '', shots: 0, mic: false, voice: 0, history: [], walk: null };
const labels: Record<PopupState['status'], string> = { ready: 'Ready', connecting: 'Connecting…', listening: '● Listening', thinking: 'Thinking…' };

// The window is not natively resizable (macOS would swap the pointer for resize arrows at its edges), so a drag that
// starts within EDGE px of a side resizes it here instead. The top edge is the drag bar, which moves the window.
const EDGE = 6;
function resizeFromEdge(event: React.PointerEvent<HTMLElement>) {
  const el = event.currentTarget, box = el.getBoundingClientRect();
  const left = event.clientX - box.left < EDGE, right = box.right - event.clientX < EDGE, bottom = box.bottom - event.clientY < EDGE;
  if (!left && !right && !bottom) return;
  event.preventDefault();
  el.setPointerCapture(event.pointerId);
  const start = { sx: event.screenX, sy: event.screenY, x: window.screenX, y: window.screenY, w: window.outerWidth, h: window.outerHeight };
  const move = (e: PointerEvent) => {
    const width = Math.max(340, start.w + (right ? 1 : left ? -1 : 0) * (e.screenX - start.sx)), height = Math.max(300, start.h + (bottom ? e.screenY - start.sy : 0));
    void window.ctrue?.popupResize({ x: left ? start.x + start.w - width : start.x, y: start.y, width, height });
  };
  el.addEventListener('pointermove', move);
  el.addEventListener('pointerup', () => el.removeEventListener('pointermove', move), { once: true });
}

function releaseInput() {
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
}

export function Popup() {
  const [state, setState] = useState(initial);
  const [followUp, setFollowUp] = useState('');
  const [copyLabel, setCopyLabel] = useState('Copy');
  const [hint, setHint] = useState('');
  const [micKept, setMicKept] = useState(false);
  const body = useRef<HTMLDivElement>(null), current = useRef<HTMLElement>(null);
  useEffect(() => {
    let mac = true;
    void window.ctrue?.config().then(({ shortcuts, platform }) => { mac = platform !== 'win32' && platform !== 'linux'; setHint(hintFor(shortcuts, mac)); }).catch(() => {});
    return window.ctrue?.onEvent(event => {
      if (event.action === 'popup-state') { setState({ ...initial, ...(event.payload as Partial<PopupState>) }); }
      else if (event.action === 'release-input') releaseInput();
      else if (event.action === 'clear-draft') setFollowUp('');
      else if (event.action === 'shortcuts') setHint(hintFor(event.payload as Record<string, string>, mac));
    });
  }, []);
  // A new question starts at the top of the window, earlier answers above it and out of view (scroll up for them).
  // Its answer streaming in never moves the view.
  useEffect(() => { if (!state.walk && current.current) body.current?.scrollTo({ top: current.current.offsetTop }); }, [state.question, state.history.length, state.walk]);
  useEffect(() => { body.current?.scrollTo({ top: 0 }); }, [state.walk?.index]);
  useEffect(() => { if (!state.mic) setMicKept(false); }, [state.mic]);
  const walk = state.walk;
  const copyable = walk ? walk.explanation : state.answer;
  useEffect(() => setCopyLabel('Copy'), [copyable]);
  useEffect(() => {
    window.addEventListener('blur', releaseInput);
    return () => window.removeEventListener('blur', releaseInput);
  }, []);
  function ask(event: React.FormEvent) {
    event.preventDefault();
    const text = followUp.trim();
    if (!text || !document.hasFocus() || state.status === 'thinking') return;
    setFollowUp(''); void window.ctrue?.popupAsk(text);
  }
  return <section className="popup" aria-label="Ctrue answer" onPointerDown={resizeFromEdge}>
    <header className="popup-bar">
      {/* Says who is heard, so it is clear listening can stay on: without the microphone, Ctrue never hears the user. */}
      {/* While they talk (OpenAI heard speech start), bars follow their voice, so it is clear every word is being caught. */}
      {state.voice > 0 ? <span className="popup-status hearing">● Hearing them<span className="popup-bars" aria-hidden="true">{[0.6, 1, 0.75, 0.9, 0.5].map((shape, i) => <span key={i} style={{ transform: `scaleY(${Math.max(0.15, shape * state.voice / 5)})` }} />)}</span></span>
        : <span className={`popup-status ${state.status}`}>{state.status === 'listening' ? `● Listening to ${state.mic ? 'you both' : 'them'}` : labels[state.status]}</span>}
      <span className="popup-hint">{hint}</span>
      {copyable && <button type="button" onClick={event => void copyText(event, copyable).then(() => setCopyLabel('Copied'), () => setCopyLabel('Retry copy'))}>{copyLabel}</button>}
      {(state.answer || state.question || state.heard || state.shots > 0 || state.history.length > 0 || state.walk) && <button type="button" title="Clear this call's answers, transcript and screenshots" onClick={() => { setFollowUp(''); void window.ctrue?.popupClear(); }}>Clear</button>}
      <button type="button" aria-label="Hide pop-up" onClick={() => void window.ctrue?.popupHide()}>×</button>
    </header>
    <div className="popup-body" ref={body} aria-live="polite">
      {state.mic && !micKept && <div className="popup-mic" role="alert"><p>“Include microphone” is on, so Ctrue also hears you. Turn it off to listen only to the other person?</p><div><button type="button" onClick={() => void window.ctrue?.popupMicOff()}>Turn off mic</button><button type="button" onClick={() => setMicKept(true)}>Keep it on</button></div></div>}
      {state.error && <p className="popup-error" role="alert">{state.error}</p>}
      {state.shots > 0 && <p className="popup-shots" role="status">{state.shots} screenshot{state.shots > 1 ? 's' : ''} ready. Scroll and add more, or press the screenshot shortcut to answer with all of them.</p>}
      {!walk && state.history.map((item, i) => <article className="popup-past" key={i}><p className="popup-question">{item.question}</p><div className="popup-answer markdown"><Markdown text={item.text} /></div></article>)}
      <section className="popup-current" ref={current}>
      {walk ? <article className="popup-walk">
        <p className="popup-walk-meta">Step {walk.index + 1} of {walk.total}{walk.more ? ' · more coming…' : ''} · {walk.step.title}</p>
        <p className="popup-walk-say"><strong>Say:</strong> {walk.step.say}</p>
        {walk.step.action === 'replace' && walk.step.replaces && <><p className="popup-walk-label">Replace:</p><pre className="popup-walk-old"><code>{walk.step.replaces}</code></pre><p className="popup-walk-label">With:</p></>}
        {walk.step.code && <pre><code>{walk.step.code}</code></pre>}
        {walk.step.why && <p className="popup-walk-why"><strong>Why:</strong> {walk.step.why}</p>}
        {walk.step.breaks && <p className="popup-walk-why"><strong>Without it:</strong> {walk.step.breaks}</p>}
        {walk.step.details && <div className="markdown"><Markdown text={walk.step.details} /></div>}
        {walk.explanation && <div className="popup-answer markdown"><Markdown text={walk.explanation} /></div>}
      </article> : state.question && <p className="popup-question">{state.question}</p>}
      {/* During a walkthrough the answer is a step explanation, shown above with its own step only. */}
      {walk ? null : state.answer ? <div className="popup-answer markdown"><Markdown text={state.answer} /></div> : !state.error && !state.heard && <p className="popup-empty">{state.status === 'listening' ? state.mic ? 'Listening to the call. The answer appears here when a question is asked.' : 'Only the other person is heard, not you, so leave this on for the whole call. Each question is answered here about 2 seconds after they finish asking.' : state.status === 'thinking' ? 'Working on it…' : 'Listen to the call or take a screenshot to get an answer here.'}</p>}
      {!walk && state.heard && <p className="popup-heard" aria-live="off"><span>Hearing…</span> {state.heard}</p>}
      </section>
    </div>
    {walk && <nav className="popup-walk-nav" aria-label="Walkthrough steps"><button type="button" disabled={walk.index === 0} onClick={() => void window.ctrue?.popupStep(-1)}>← Prev</button><button type="button" disabled={walk.index >= walk.total - 1} onClick={() => void window.ctrue?.popupStep(1)}>Next →</button></nav>}
    <form className="popup-follow" onSubmit={ask}>
      <input aria-label="Follow-up question" placeholder="Ask a follow-up…" value={followUp} onChange={event => setFollowUp(event.target.value)} maxLength={12000} />
      <button disabled={!followUp.trim() || state.status === 'thinking'}>Ask</button>
    </form>
  </section>;
}
