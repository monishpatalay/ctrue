import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defaultShortcuts, isNewerVersion, parseHandoff, trustedService, validPopupState, validateShortcuts } from '../electron/security';
import { acceleratorFrom, callContext, formatTime, heardSince, isEnglish, isFiller, isNewProblem, parseMarkdown, prettyShortcut, readEvents, recentSpeech, savedCall, updateTranscript, type Transcript } from '../src/api';
import { encodePCM16 } from '../public/pcm-worklet.js';
import { buildCode, resumeContext, stepsMatchFinal, type WalkStep } from '../src/steps';

test('credentials handoff allows only the expected protocol, host and bounded code', () => {
  const code = 'a'.repeat(43);
  assert.equal(parseHandoff(`ctrue://auth?code=${code}`), code);
  for (const link of [`https://auth?code=${code}`, `ctrue://evil?code=${code}`, 'ctrue://auth?code=short', `ctrue://auth?code=${code}&redirect=https://evil.com`]) assert.throws(() => parseHandoff(link));
});
test('service URLs and global shortcuts reject unsafe or ambiguous values', () => {
  assert.equal(trustedService('http://localhost:4318'), 'http://localhost:4318');
  assert.equal(trustedService('https://api.example.com'), 'https://api.example.com');
  assert.throws(() => trustedService('http://example.com'));
  assert.throws(() => trustedService('https://user:password@example.com'));
  assert.deepEqual(validateShortcuts(defaultShortcuts), defaultShortcuts);
  assert.throws(() => validateShortcuts({ ...defaultShortcuts, hide: defaultShortcuts.capture }));
  assert.throws(() => validateShortcuts({ ...defaultShortcuts, hide: 'rm -rf' }));
});
test('audio conversion emits clamped signed little-endian PCM16', () => {
  const view = new DataView(encodePCM16(new Float32Array([-2, -1, 0, 1, 2, NaN])));
  assert.deepEqual(Array.from({ length: 6 }, (_, i) => view.getInt16(i * 2, true)), [-32768, -32768, 0, 32767, 32767, 0]);
});
test('answer parser handles split chunks and refuses a disconnected stream', async () => {
  const encoder = new TextEncoder();
  const chunks = ['event: tok', 'en\ndata: {"text":"hello"}\n\n', 'event: done\ndata: {}\n\n'];
  const stream = new ReadableStream({ start(controller) { for (const chunk of chunks) controller.enqueue(encoder.encode(chunk)); controller.close(); } });
  const tokens: string[] = [];
  await readEvents(new Response(stream), (event, value) => { if (event === 'token') tokens.push(value.text!); });
  assert.deepEqual(tokens, ['hello']);
  await assert.rejects(() => readEvents(new Response('event: token\ndata: {"text":"partial"}\n\n'), () => {}), /disconnected/);
});
test('partial transcript deltas accumulate and final text replaces them exactly once', () => {
  const first = updateTranscript([], 'partial', 'a', 'What ');
  const second = updateTranscript(first, 'partial', 'a', 'is a queue?');
  assert.equal(second[0].text, 'What is a queue?');
  const final = updateTranscript(second, 'final', 'a', 'What is a queue?');
  assert.equal(final.length, 1); assert.equal(final[0].final, true);
  assert.strictEqual(updateTranscript(final, 'partial', 'a', 'late delta'), final);
});
test('a question split across pauses is answered whole, and never mid-sentence', () => {
  const said = [{ id: 'a', text: 'So', final: true, at: 0 }, { id: 'b', text: 'What is the difference between generative AI and', final: true, at: 0 }];
  assert.equal(heardSince([...said, { id: 'c', text: ' Agent', final: false, at: 0 }], 'a'), null);
  const whole = heardSince([...said, { id: 'c', text: 'Agent API', final: true, at: 0 }], 'a');
  assert.deepEqual(whole, { text: 'What is the difference between generative AI and Agent API', lastId: 'c' });
  assert.equal(heardSince([...said, { id: 'c', text: 'Agent API', final: true, at: 0 }], 'c'), null);
  assert.equal(heardSince(said, 'gone')?.text, 'So What is the difference between generative AI and');
});
test('transcript keeps English and drops fragments written in another script', () => {
  const english = updateTranscript([], 'final', 'a', 'What’s a hash map? It costs $5 — fine.');
  assert.equal(english.length, 1);
  const partial = updateTranscript(english, 'partial', 'b', 'And screen could ');
  assert.equal(updateTranscript(partial, 'final', 'b', 'And screen could कुछ में').length, 1);
  for (const noise of ['あらい', '嗯', 'फिर घूम के', 'بول']) assert.equal(updateTranscript(english, 'final', 'c', noise).length, 1);
});
test('answer markup becomes structure, including a code block still streaming', () => {
  const blocks = parseMarkdown('Use a hash map.\nIt is O(n).\n\n### Steps\n1. **Scan:** once\n2. Look up\n   - nested\n3. Done\n---\n```python\nfor i in x:\n    pass');
  assert.deepEqual(blocks.map(b => b.type), ['text', 'heading', 'list', 'list', 'list', 'rule', 'code']);
  assert.deepEqual(blocks[0], { type: 'text', text: 'Use a hash map. It is O(n).' });
  assert.deepEqual(blocks[2], { type: 'list', ordered: true, start: 1, items: ['**Scan:** once', 'Look up'] });
  assert.deepEqual(blocks[4], { type: 'list', ordered: true, start: 3, items: ['Done'] });
  assert.deepEqual(blocks[6], { type: 'code', text: 'for i in x:\n    pass' });
});
test('a screenshot taken while listening carries only what was said recently', () => {
  let heard = updateTranscript([], 'final', 'a', 'Tell me about yourself.', 1000);
  heard = updateTranscript(heard, 'final', 'b', 'Now look at this code.', 50000);
  heard = updateTranscript(heard, 'partial', 'c', 'Why does line twelve fail', 58000);
  assert.equal(recentSpeech(heard, 60000, 20000), 'Now look at this code. Why does line twelve fail');
  assert.equal(recentSpeech(heard, 200000, 20000), '');
  assert.equal(recentSpeech([], 60000, 20000), '');
});
test('a pressed key combination becomes a valid shortcut; lone keys and lone modifiers do not', () => {
  const press = (code: string, mods: Partial<Record<'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey', boolean>> = {}) => acceleratorFrom({ metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, code, ...mods });
  assert.equal(press('KeyK', { metaKey: true }), 'CommandOrControl+K');
  assert.equal(press('Digit2', { ctrlKey: true, shiftKey: true }), 'CommandOrControl+Shift+2');
  assert.equal(press('Enter', { altKey: true }), 'Alt+Enter');
  assert.equal(press('KeyK'), null);
  assert.equal(press('MetaLeft', { metaKey: true }), null);
  assert.equal(press('ArrowUp', { metaKey: true }), 'CommandOrControl+Up');
  // On a Mac, Control stays Control so the move-pop-up keys can be recorded as they are.
  assert.equal(acceleratorFrom({ metaKey: false, ctrlKey: true, altKey: true, shiftKey: false, code: 'ArrowLeft' }, true), 'Control+Alt+Left');
  assert.equal(validateShortcuts({ ...defaultShortcuts, moveLeft: 'Control+Alt+Left' }).moveLeft, 'Control+Alt+Left');
  assert.equal(prettyShortcut(defaultShortcuts.moveUp), '⌃ ⌥ ↑');
  assert.equal(prettyShortcut(defaultShortcuts.moveUp, false), 'Ctrl+Alt+↑');
  assert.throws(() => validateShortcuts({ ...defaultShortcuts, moveLeft: 'Shift+Left' }), /Invalid shortcut/);
  for (const made of [press('KeyK', { metaKey: true })!, press('F5', { shiftKey: true })!]) assert.equal(validateShortcuts({ ...defaultShortcuts, capture: made }).capture, made);
  assert.equal(prettyShortcut('CommandOrControl+Shift+Enter'), '⌘ ⇧ ↩');
  // Shift alone with a typing key would make that capital letter (or Shift+Enter) unusable in every app.
  assert.equal(press('KeyK', { shiftKey: true }), null);
  assert.equal(press('Enter', { shiftKey: true }), null);
  for (const typing of ['Shift+K', 'Shift+Enter', 'Shift+Space']) assert.throws(() => validateShortcuts({ ...defaultShortcuts, capture: typing }), /Invalid shortcut/, typing);
});
test('settings saved before the add-screenshot shortcut still load, and its key cannot clash', () => {
  const { collect, ...older } = defaultShortcuts;
  assert.equal(validateShortcuts(older).collect, collect);
  assert.throws(() => validateShortcuts({ ...older, hide: collect }));
});

test('isNewerVersion compares release tags numerically', () => {
  assert.equal(isNewerVersion('v0.1.4', '0.1.3'), true);
  assert.equal(isNewerVersion('v0.1.10', '0.1.9'), true);
  assert.equal(isNewerVersion('v0.1.3', '0.1.3'), false);
  assert.equal(isNewerVersion('v0.1.2', '0.1.3'), false);
  assert.equal(isNewerVersion('v1.0', '0.9.9'), true);
});

test('replaying walkthrough steps rebuilds the final code, including replacements', () => {
  const step = (code: string, action: 'add' | 'replace' = 'add', replaces: string | null = null, phase: WalkStep['phase'] = 'optimal'): WalkStep => ({ kind: 'step', phase, title: code.slice(0, 12), say: 'x', code, action, replaces, why: null, breaks: null, details: null });
  const steps: WalkStep[] = [
    step('for i in range(n):\n    pass', 'add', null, 'brute'),
    step('def solve(nums):\n    seen = set()'),
    step('    for n in nums:\n        pass'),
    step('        if n in seen:\n            return True\n        seen.add(n)', 'replace', '        pass'),
    step('    return False'),
    { kind: 'final', phase: 'optimal', title: 'Final', say: 'Done.', code: 'def solve(nums):\n    seen = set()\n    for n in nums:   \n        if n in seen:\n            return True\n        seen.add(n)\n    return False\n', action: 'none', replaces: null, why: null, breaks: null, details: null }
  ];
  assert.equal(buildCode(steps).code, 'def solve(nums):\n    seen = set()\n    for n in nums:\n        if n in seen:\n            return True\n        seen.add(n)\n    return False');
  assert.equal(stepsMatchFinal(steps), true);
  assert.equal(stepsMatchFinal([...steps.slice(0, 5), { ...steps[5], code: 'def solve(nums):\n    return False' }]), false);
  assert.deepEqual(buildCode([step('a'), step('b', 'replace', 'zzz')]).missing, ['b']);
  assert.equal(buildCode([step('fresh', 'replace', 'old brute force'), step('more')]).code, 'fresh\nmore', 'a first optimized step that replaces the brute force starts the file');
  assert.equal(stepsMatchFinal(steps.slice(0, 4)), null, 'no verdict before the final step arrives');
  // Code is inserted literally: "$'" and "$&" are replacement patterns to String.replace, not to the solution.
  const dollars = [step('function clean(s) {\n  return s;\n}'), step("  return s.replace('$', '').replace(/x/g, '$&$&');", 'replace', '  return s;')];
  assert.equal(buildCode(dollars).code, "function clean(s) {\n  return s.replace('$', '').replace(/x/g, '$&$&');\n}");
  assert.match(resumeContext(steps.slice(0, 2)), /^Steps already delivered/);
  assert.equal(resumeContext([]), '');
});

test('a spoken question mid-walkthrough is a new problem only when it names one', () => {
  for (const text of ['Can you build a system design for Amazon?', 'Now design Uber', 'Write a function that reverses a list', 'Given an array of integers, return two sums']) assert.equal(isNewProblem(text), true, text);
  for (const text of ['How would you scale this?', 'Why did you pick Kafka here?', 'Can you design it to handle failures?', 'What is the time complexity?']) assert.equal(isNewProblem(text), false, text);
  // Ordinary follow-ups use the same verbs with a lowercase word after them; only a name ("design Uber") or "a/an" starts a new problem.
  for (const text of ['How would you design the cache layer?', 'Can you write the tests for this?', 'Why did you code it this way?', 'Could you solve it without extra memory?', 'Can you implement this recursively?', 'Would you write any code differently?']) assert.equal(isNewProblem(text), false, text);
  for (const text of ['Design a URL shortener', 'Implement LRU cache', 'Build Twitter']) assert.equal(isNewProblem(text), true, text);
});

test('the website renders answers with exactly the same Markdown parser as the desktop', async () => {
  const { parseMarkdown: website } = await import('../../web/components/markdown');
  const corpus = ['Use a hash map.\nIt is O(n).\n\n### Steps\n1. **Scan:** once\n2. Look up\n   - nested\n3. Done\n---\n```python\nfor i in x:\n    pass', '* star\n• bullet\n1) paren\n\n\npara one\n\npara two\r\n***', '```\nunclosed fence still streaming', '#no-space heading\n####### seven\n- `code` and **bold**'];
  for (const text of corpus) assert.deepEqual(website(text), parseMarkdown(text), text);
});

test('answer streams: multi-line data, error events and a stream with no events', async () => {
  const seen: unknown[] = [];
  await readEvents(new Response('event: token\ndata: {"text":\ndata: "two lines"}\n\nevent: done\ndata: {}\n\n'), (event, value) => seen.push([event, value]));
  assert.deepEqual(seen, [['token', { text: 'two lines' }], ['done', {}]]);
  await assert.rejects(() => readEvents(new Response('event: error\ndata: {"error":"Your OpenAI API key was rejected"}\n\n'), () => {}), /key was rejected/);
  await assert.rejects(() => readEvents(new Response(''), () => {}), /disconnected/);
});

test('Markdown keeps list kinds apart and joins wrapped lines into one paragraph', () => {
  assert.deepEqual(parseMarkdown('- a\n1. b\n- c').map(b => b.type === 'list' && b.ordered), [false, true, false]);
  assert.deepEqual(parseMarkdown('one\ntwo\n\nthree'), [{ type: 'text', text: 'one two' }, { type: 'text', text: 'three' }]);
  assert.deepEqual(parseMarkdown('<img src=x onerror=alert(1)>'), [{ type: 'text', text: '<img src=x onerror=alert(1)>' }], 'HTML stays text');
});

test('small display helpers', () => {
  assert.equal(formatTime(0), '00:00'); assert.equal(formatTime(61.9), '01:01'); assert.equal(formatTime(-5), '00:00'); assert.equal(formatTime(3600), '60:00');
  assert.equal(prettyShortcut('Alt+Shift+N'), '⌥ ⇧ N'); assert.equal(prettyShortcut('Control+F5'), '⌃ F5');
  assert.equal(isEnglish('Café — naïve “quotes” €5'), true); assert.equal(isEnglish('こんにちは'), false);
});

test('sign-in links and service addresses: the remaining edge cases', () => {
  const code = 'a'.repeat(43);
  for (const link of [`ctrue://auth?code=${code}#x`, `ctrue://user:pw@auth?code=${code}`, `ctrue://auth?code=${'a'.repeat(129)}`, `ctrue://auth?code=${code}${'&x'.repeat(260)}`, 42]) assert.throws(() => parseHandoff(link), /Invalid login link/);
  assert.equal(trustedService('http://[::1]:4318/path'), 'http://[::1]:4318');
  assert.throws(() => trustedService('https://api.example.com/?debug=1'));
  assert.throws(() => trustedService('file:///etc/passwd'));
  assert.equal(isNewerVersion('0.1', '0.1.0'), false); assert.equal(isNewerVersion('0.1.0.1', '0.1'), true);
});

test('polite filler on a call is not a question to answer', () => {
  for (const text of ['Okay.', 'Thank you.', 'Okay, great.', 'Got it', 'Sounds good!', 'Yeah, makes sense.', 'Mhm', 'All right, cool.', 'I see']) assert.equal(isFiller(text), true, text);
  for (const text of ['What is a hash map?', 'Thank you. Next question: explain recursion.', 'Okay, so how would you scale it?', 'Great, tell me about yourself.', 'Why use Kafka here?']) assert.equal(isFiller(text), false, text);
});

test('shortcuts read as symbols on macOS and as key names on Windows', () => {
  assert.equal(prettyShortcut('CommandOrControl+Shift+J'), '⌘ ⇧ J');
  assert.equal(prettyShortcut('CommandOrControl+Shift+J', false), 'Ctrl+Shift+J');
  assert.equal(prettyShortcut('Alt+Shift+N', false), 'Alt+Shift+N');
  assert.equal(prettyShortcut('CommandOrControl+Enter', false), 'Ctrl+Enter');
});

test('speech in another script never shows, not even while it is still being spoken', () => {
  const english = updateTranscript([], 'final', 'a', 'What is a queue?');
  assert.deepEqual(updateTranscript(english, 'partial', 'b', 'तुम क्या'), english);
  assert.equal(updateTranscript(updateTranscript(english, 'partial', 'c', 'And then '), 'partial', 'c', 'कुछ').length, 1);
});

// A steady call: one 13-word line every 5 seconds (about 150 words a minute) and an answer every 3 minutes.
const steadyCall = (minutes: number) => {
  let transcript: Transcript[] = [];
  for (let i = 0; i < minutes * 12; i++) transcript = updateTranscript(transcript, 'final', `t${i}`, i === 0 ? 'First question, how does a hash map handle collisions in practice?' : `Line ${i} of the call talks about caching, queues and other everyday things.`, i * 5000);
  const answers = Array.from({ length: Math.floor(minutes / 3) }, (_, i) => ({ question: `Question ${i}?`, text: 'A spoken answer. '.repeat(50), at: i * 180000 + 60000 }));
  return { transcript, answers };
};
test('a three-hour call goes to the AI whole, in order and with times', () => {
  for (const minutes of [90, 120, 180]) {
    const call = steadyCall(minutes), context = callContext(call, minutes * 60000);
    assert.equal(call.transcript.length, minutes * 12);
    assert.ok(context.length < 300000 && !context.includes('left out'), `${minutes} min: ${context.length}`);
    assert.ok(context.startsWith('[0:00:00] First question, how does a hash map'));
    assert.ok(context.endsWith(`[${Math.floor(minutes / 60)}:${minutes % 60 ? '30' : '00'}:00] (now)`));
    assert.ok(context.indexOf('Question 0?') < context.indexOf('Line 40 '));
  }
});
test('the context only grows at its end, so the part already read stays cacheable', () => {
  const call = steadyCall(30), before = callContext(call, 1800000).replace(/\n[^\n]*\(now\)$/, '');
  const more = { ...call, transcript: updateTranscript(call.transcript, 'final', 'next', 'One more line.', 1800000) };
  assert.ok(callContext(more, 1805000).startsWith(before));
});
test('past the limit the opening and the newest part of the call stay', () => {
  const context = callContext(steadyCall(180), 10800000, 20000);
  assert.equal(context.length, 20000);
  assert.match(context, /First question/); assert.match(context, /left out/); assert.match(context, /Line 2159 /);
});
test('unfinished speech is left out and an empty call has no context', () => {
  assert.equal(callContext({ transcript: updateTranscript([], 'partial', 'a', 'What is', 0), answers: [] }), '');
});
test('a saved call returns within 24 hours of its last line, and never when stale or malformed', () => {
  const call = steadyCall(6), saved = JSON.stringify(call), last = 71 * 5000;
  assert.deepEqual(savedCall(saved, last + 23 * 3600000), call);
  assert.equal(savedCall(saved, last + 25 * 3600000), null);
  for (const bad of [null, '', '{', '{}', '{"transcript":[],"answers":[]}', '{"transcript":[{"id":1}],"answers":[]}', '{"transcript":[null],"answers":[]}']) assert.equal(savedCall(bad, 0), null);
});

test('recovery rejects invalid records and remembers an ended call', () => {
  const transcript = [{ id: 'a', text: 'private', at: 100, final: true }];
  const call = { transcript, answers: [], ended: true };
  assert.deepEqual(savedCall(JSON.stringify(call), 101), call);
  for (const bad of [{ ended: 'no' }, { transcript: [{ ...transcript[0], final: false }] }, { screenshots: ['private'] }])
    assert.equal(savedCall(JSON.stringify({ ...call, ...bad }), 101), null);
  // A line stamped a few ms ahead (another process's clock) is kept; one far in the future is not.
  assert.deepEqual(savedCall(JSON.stringify(call), 95), call);
  assert.equal(savedCall(JSON.stringify(call), 100 - 6 * 60 * 1000), null);
});
test('shortcut settings reject unknown fields, repeated modifiers and edit shortcuts', () => {
  for (const bad of [{ extra: 'private' }, { capture: 'Control+Control+K' }, { capture: 'CommandOrControl+V' }, { capture: 'Control+C' }, []])
    assert.throws(() => validateShortcuts(bad));
});

test('popup display data excludes secrets and metadata, including nested fields', () => {
  const state = { status: 'ready', answer: 'answer', question: '', error: '', heard: '', shots: 0, mic: false, voice: 0, history: [{ question: 'q', text: 'a' }], walk: null };
  assert.ok(validPopupState(state));
  for (const bad of [{ apiKey: 'private' }, { shots: -1 }, { voice: 6 }, { answer: 'a'.repeat(200001) }, { walk: {} }, { history: [{ ...state.history[0], path: 'private' }] }])
    assert.equal(validPopupState({ ...state, ...bad }), false);
});
