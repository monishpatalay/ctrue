export const defaultShortcuts = { capture: 'CommandOrControl+L', screenshot: 'CommandOrControl+J', collect: 'CommandOrControl+Shift+J', answer: 'CommandOrControl+Enter', hide: 'CommandOrControl+H', next: 'Alt+Shift+N', previous: 'Alt+Shift+B', moveLeft: 'Control+Alt+Left', moveRight: 'Control+Alt+Right', moveUp: 'Control+Alt+Up', moveDown: 'Control+Alt+Down' };
export type Action = keyof typeof defaultShortcuts;
export function parseHandoff(value: unknown): string {
  if (typeof value !== 'string' || value.length > 512) throw new Error('Invalid login link.');
  const url = new URL(value);
  const code = url.searchParams.get('code');
  if (url.protocol !== 'ctrue:' || url.hostname !== 'auth' || url.username || url.password || url.hash || !code || !/^[a-zA-Z0-9_-]{43,128}$/.test(code) || [...url.searchParams.keys()].some(k => k !== 'code')) throw new Error('Invalid login link.');
  return code;
}
export function trustedService(value: string): string {
  const url = new URL(value);
  if (url.username || url.password || url.search || url.hash || !(url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) throw new Error('Service URL must use HTTPS, or loopback HTTP in development.');
  return url.origin;
}
export function validateShortcuts(value: unknown): Record<Action, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(k => !Object.hasOwn(defaultShortcuts, k))) throw new Error('Invalid shortcuts.');
  const input = value as Record<string, unknown>;
  const result = { ...defaultShortcuts };
  for (const action of Object.keys(defaultShortcuts) as Action[]) {
    const key = input[action] ?? defaultShortcuts[action]; // settings saved before an action existed
    // Shift alone with a typing key (Shift+K, Shift+Enter, Shift+Left) would take that key away from every other app.
    if (typeof key !== 'string' || !/^(?:(?:CommandOrControl|Command|Control|Alt|Option|Shift|Super)\+){1,4}(?:[A-Z0-9]|Enter|Space|Up|Down|Left|Right|F(?:[1-9]|1[0-9]|2[0-4]))$/.test(key) || /^Shift\+(?:[A-Z0-9]|Enter|Space|Up|Down|Left|Right)$/.test(key)) throw new Error(`Invalid shortcut for ${action}.`);
    const modifiers = key.split('+').slice(0, -1);
    if (new Set(modifiers).size !== modifiers.length || /^(CommandOrControl|Command|Control)\+[ACVXZ]$/.test(key))
      throw new Error('Choose a shortcut with distinct modifiers that leaves editing keys available.');
    result[action] = key;
  }
  if (new Set(Object.values(result)).size !== Object.keys(result).length) throw new Error('Each shortcut must be unique.');
  return result;
}
export function isNewerVersion(latest: string, current: string): boolean {
  const parse = (v: string) => v.replace(/^v/, '').split('.').map(n => Number.parseInt(n, 10) || 0);
  const [a, b] = [parse(latest), parse(current)];
  for (let i = 0; i < Math.max(a.length, b.length); i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  return false;
}

// The popup receives display data only. Reject extra fields rather than forwarding arbitrary renderer objects.
function fields(value: unknown, names: string): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const keys = names.split(' ');
  return Object.keys(value).length === keys.length && keys.every(k => Object.hasOwn(value, k));
}
const count = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
export function validPopupState(v: unknown) {
  if (!fields(v, 'status question answer heard error shots mic voice history walk') ||
      !['ready', 'connecting', 'listening', 'thinking'].includes(v.status as string) ||
      ![v.question, v.answer, v.heard, v.error].every(s => typeof s === 'string') ||
      !count(v.shots) || v.shots > 4 || !count(v.voice) || v.voice > 5 || typeof v.mic !== 'boolean' ||
      !Array.isArray(v.history) || v.history.length > 10 ||
      !v.history.every(h => fields(h, 'question text') && typeof h.question === 'string' && typeof h.text === 'string')) return false;
  const w = v.walk;
  if (w !== null) {
    if (!fields(w, 'step index total more explanation') || !count(w.index) || !count(w.total) || w.index >= w.total ||
        typeof w.more !== 'boolean' || typeof w.explanation !== 'string') return false;
    const s = w.step;
    if (!fields(s, 'kind phase title say code action replaces why breaks details') ||
        !['summary', 'step', 'complexity', 'final'].includes(s.kind as string) ||
        !['brute', 'optimal', 'design', 'none'].includes(s.phase as string) ||
        !['add', 'replace', 'none'].includes(s.action as string) ||
        typeof s.title !== 'string' || typeof s.say !== 'string' ||
        ![s.code, s.replaces, s.why, s.breaks, s.details].every(t => t === null || typeof t === 'string')) return false;
  }
  return JSON.stringify(v).length <= 200000;
}
