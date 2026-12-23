export async function readEvents(response: Response, receive: (event: string, value: { text?: string; error?: string; [key: string]: unknown }) => void) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Streaming response is unavailable.');
  const decoder = new TextDecoder();
  let buffer = '';
  let completed = false;
  try {
    while (true) {
      const { value, done } = await reader.read();
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      buffer = buffer.replace(/\r\n/g, '\n');
      let end: number;
      while ((end = buffer.indexOf('\n\n')) !== -1) {
        const lines = buffer.slice(0, end).split('\n'); buffer = buffer.slice(end + 2);
        const event = lines.find(line => line.startsWith('event:'))?.slice(6).trim() || 'message';
        const data = lines.filter(line => line.startsWith('data:')).map(line => line.slice(5).trim()).join('\n');
        if (data) {
          const parsed = JSON.parse(data);
          if (event === 'error') throw new Error(parsed.error || 'Answer generation failed.');
          if (event === 'done') completed = true;
          receive(event, parsed);
        }
      }
      if (done) break;
    }
    if (!completed) throw new Error('Answer stream disconnected before completion. You can regenerate.');
  } finally { reader.releaseLock(); }
}
export function formatTime(seconds: number) { const n = Math.max(0, Math.floor(seconds)); return `${Math.floor(n / 60).toString().padStart(2, '0')}:${(n % 60).toString().padStart(2, '0')}`; }
export type Transcript = { id: string; text: string; final: boolean; at: number };
// ponytail: English-only. A finished fragment written in another script is noise or another language; widen this
// range (or drop the check) to support more languages.
export const isEnglish = (text: string) => !/[^\u0000-\u024F\u2000-\u206F\u20A0-\u20CF]/.test(text);
export function updateTranscript(previous: Transcript[], type: string, id: string, text: string, now = Date.now()): Transcript[] {
  if (type === 'final' && !isEnglish(text)) return previous.filter(t => t.id !== id);
  const entry = previous.find(t => t.id === id);
  if (entry?.final && type === 'partial') return previous;
  const item = { id, text: type === 'partial' ? (entry?.text || '') + text : text, final: type === 'final', at: now };
  // Speech in another script is dropped as soon as it shows, so it is never seen in "Hearing…" either.
  if (!isEnglish(item.text)) return previous.filter(t => t.id !== id);
  return (entry ? previous.map(t => t.id === id ? item : t) : [...previous, item]).slice(-MAX_LINES);
}
// Over three hours of steady talk, at one line every two seconds.
const MAX_LINES = 6000;
// About three hours of speech and answers; the API accepts a little more.
export const MAX_CONTEXT = 300000;
export type Answer = { question: string; text: string; at: number };
export type Call = { transcript: Transcript[]; answers: Answer[]; ended?: boolean };
// The whole call as one timeline for the AI. Lines are only ever added at the end, so OpenAI can reuse (and discount)
// the part it has already read; the current time therefore goes last. Past the limit, the opening and the newest part
// stay and the middle goes, since people refer back to how a call began.
export function callContext({ transcript, answers }: Call, now = Date.now(), max = MAX_CONTEXT): string {
  const lines = [...transcript.filter(t => t.final).map(t => ({ at: t.at, text: t.text.trim() })), ...answers.map(a => ({ at: a.at, text: `Ctrue answered "${a.question}":\n${a.text}` }))].sort((a, b) => a.at - b.at);
  if (!lines.length) return '';
  const clock = (at: number) => { const s = Math.max(0, Math.floor((at - lines[0].at) / 1000)), two = (n: number) => String(n).padStart(2, '0'); return `[${Math.floor(s / 3600)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}]`; };
  const all = [...lines.map(line => `${clock(line.at)} ${line.text}`), `${clock(now)} (now)`].join('\n');
  if (all.length <= max) return all;
  const gap = '\n[… part of the call left out …]\n', opening = Math.floor(max / 5);
  return all.slice(0, opening) + gap + all.slice(opening + gap.length - max);
}
// A call saved on this computer, or null when it is unreadable or was last added to over 24 hours ago.
const KEEP_CALL_MS = 24 * 60 * 60 * 1000;
// The renderer stamps lines and the main process checks them; on Windows their clocks can differ by a few ms.
const CLOCK_SKEW_MS = 5 * 60 * 1000;
export function savedCall(value: string | null, now = Date.now()): Call | null {
  try {
    const call = JSON.parse(value || 'null') as Call;
    const { transcript, answers, ended } = call;
    if (!Array.isArray(transcript) || !Array.isArray(answers) || transcript.length > MAX_LINES ||
        Object.keys(call).some(k => !['transcript', 'answers', 'ended'].includes(k)) ||
        (ended !== undefined && typeof ended !== 'boolean')) return null;
    let last = -Infinity;
    for (const t of transcript) {
      if (typeof t.id !== 'string' || t.final !== true || typeof t.text !== 'string' || !Number.isFinite(t.at) || Object.keys(t).length !== 4) return null;
      last = Math.max(last, t.at);
    }
    for (const a of answers) {
      if (typeof a.question !== 'string' || typeof a.text !== 'string' || !Number.isFinite(a.at) || Object.keys(a).length !== 3) return null;
      last = Math.max(last, a.at);
    }
    return last - now <= CLOCK_SKEW_MS && now - last <= KEEP_CALL_MS ? call : null;
  } catch { return null; }
}
// During a walkthrough, decides whether a spoken question is a new problem or a follow-up about the current one.
// ponytail: keyword match. A follow-up phrased like a new task ("design a cache for this") starts a new walkthrough.
// The verb is matched in any case, but what follows must be "a/an" or a capitalised name ("design Uber"), so the
// capital check runs on each match outside the case-insensitive regex.
export const isNewProblem = (text: string) => {
  const said = text.replace(/\b(design|build)\s+(this|it|that)\b/gi, '');
  return /system design|\bgiven an?\s/i.test(said) || [...said.matchAll(/\b(?:design|build|create|implement|write|code|solve)\s+(an?\s|[A-Z])/gi)].some(match => /^(?:an?\s|[A-Z])/.test(match[1]));
};
// Polite or acknowledging phrases on a call ("Okay, great.", "Thank you", "Got it") are not questions to answer.
// ponytail: a word list; a short phrase made only of these words is skipped. Widen it if other fillers get answered.
const FILLER = new Set('ok okay sure yes yeah yep yup no nope right alright all cool great nice perfect good awesome fine excellent thanks thank you got it mhm mm hmm uh um huh oh ah so well and sounds makes sense understood i see'.split(' '));
export const isFiller = (text: string) => { const words = text.toLowerCase().replace(/[^a-z\s]/g, ' ').split(/\s+/).filter(Boolean); return words.length <= 6 && words.every(word => FILLER.has(word)); };
// Speech arrives in fragments split at each short pause. This is everything said since the last answer, joined,
// or null while nothing is new or the newest fragment is still being spoken.
export function heardSince(transcript: Transcript[], answeredId: string): { text: string; lastId: string } | null {
  const pending = transcript.slice(transcript.findIndex(t => t.id === answeredId) + 1);
  const last = pending.at(-1);
  if (!last?.final) return null;
  return { text: pending.map(t => t.text.trim()).filter(Boolean).slice(-8).join(' '), lastId: last.id };
}
// ponytail: the Markdown subset the model actually emits (headings, lists, fenced code, rules, paragraphs).
// Swap in a Markdown library if tables or links are ever needed.
export type Block = { type: 'code' | 'heading' | 'text'; text: string } | { type: 'list'; ordered: boolean; start: number; items: string[] } | { type: 'rule' };
export function parseMarkdown(source: string): Block[] {
  const blocks: Block[] = [];
  const lines = source.replace(/\r\n/g, '\n').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    // An unclosed fence (answer still streaming) runs to the end.
    if (/^\s*```/.test(line)) { const code: string[] = []; for (i++; i < lines.length && !/^\s*```/.test(lines[i]); i++) code.push(lines[i]); blocks.push({ type: 'code', text: code.join('\n') }); continue; }
    if (!line.trim()) continue;
    if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) { blocks.push({ type: 'rule' }); continue; }
    const heading = line.match(/^\s*#{1,6}\s+(.*)$/);
    if (heading) { blocks.push({ type: 'heading', text: heading[1] }); continue; }
    const item = line.match(/^\s*(?:[-*•]|(\d+)[.)])\s+(.*)$/);
    const last = blocks.at(-1);
    if (item) {
      const ordered = item[1] !== undefined;
      if (last?.type === 'list' && last.ordered === ordered) last.items.push(item[2]);
      else blocks.push({ type: 'list', ordered, start: Number(item[1] || 1), items: [item[2]] });
      continue;
    }
    // Consecutive plain lines are one paragraph.
    if (last?.type === 'text' && lines[i - 1]?.trim()) last.text += ` ${line.trim()}`;
    else blocks.push({ type: 'text', text: line.trim() });
  }
  return blocks;
}
// What was said in the last few seconds, finished or still being spoken, for a screenshot taken mid-conversation.
export function recentSpeech(transcript: Transcript[], now: number, windowMs: number): string {
  return transcript.filter(t => now - t.at <= windowMs).map(t => t.text.trim()).filter(Boolean).join(' ');
}
// Turns a key press into an Electron accelerator, or null until a real key is pressed together with a modifier.
export function acceleratorFrom(event: { metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; code: string }, mac = false): string | null {
  const key = /^Key[A-Z]$/.test(event.code) ? event.code.slice(3) : /^Digit\d$/.test(event.code) ? event.code.slice(5) : /^Arrow(Up|Down|Left|Right)$/.test(event.code) ? event.code.slice(5) : /^(Enter|Space|F([1-9]|1\d|2[0-4]))$/.test(event.code) ? event.code : null;
  // On a Mac, Control is its own key (the move-pop-up shortcuts use it); elsewhere Ctrl is CommandOrControl.
  const modifiers = (mac ? [event.metaKey && 'CommandOrControl', event.ctrlKey && 'Control'] : [(event.metaKey || event.ctrlKey) && 'CommandOrControl']).concat([event.altKey && 'Alt', event.shiftKey && 'Shift']).filter(Boolean);
  // Shift alone only combines with an F-key; with a letter it would just type a capital everywhere.
  return key && modifiers.length && (modifiers.join() !== 'Shift' || key.startsWith('F')) ? [...modifiers, key].join('+') : null;
}
const KEY_SYMBOLS: Record<string, string> = { CommandOrControl: '⌘', Command: '⌘', Control: '⌃', Alt: '⌥', Option: '⌥', Shift: '⇧', Enter: '↩', Left: '←', Right: '→', Up: '↑', Down: '↓' };
const KEY_NAMES: Record<string, string> = { CommandOrControl: 'Ctrl', Command: 'Ctrl', Control: 'Ctrl', Option: 'Alt', Super: 'Win', Left: '←', Right: '→', Up: '↑', Down: '↓' };
// macOS shows symbols (⌘ ⇧ J); Windows names the keys (Ctrl+Shift+J).
export const prettyShortcut = (value: string, mac = true) => mac ? value.split('+').map(part => KEY_SYMBOLS[part] || part).join(' ') : value.split('+').map(part => KEY_NAMES[part] || part).join('+');
