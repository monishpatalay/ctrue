import { app, BrowserWindow, desktopCapturer, dialog, globalShortcut, ipcMain, Menu, nativeImage, safeStorage, screen, session, shell, systemPreferences, Tray } from 'electron';
import { readFile, rename, writeFile, unlink } from 'node:fs/promises';
import path from 'node:path';
import { autoUpdater } from 'electron-updater';
import { keepArrowPointer } from './cursor';
import { savedCall } from '../src/api';
import { validPopupState, defaultShortcuts, isNewerVersion, parseHandoff, trustedService, validateShortcuts, type Action } from './security';

const api = trustedService(process.env.CTRUE_API_URL || 'http://localhost:4318');
const website = trustedService(process.env.CTRUE_WEBSITE_URL || 'http://localhost:3000');
const rendererURL = app.isPackaged ? null : process.env.CTRUE_RENDERER_URL;
let window: BrowserWindow;
let popup: BrowserWindow;
let tray: Tray;
let selectedSource = '';
let quitting = false;
let captureUntil = 0;
let shortcuts = { ...defaultShortcuts };
let tokenPair: { accessToken: string; refreshToken: string } | null = null;
let credentialVersion = 0;
let credentialWrites: Promise<unknown> = Promise.resolve();
let refreshPending: { version: number; promise: Promise<string | null> } | null = null;
let pendingLink: string | null = process.argv.find(v => v.startsWith('ctrue:')) || null;
const releasesPage = 'https://github.com/monishpatalay/ctrue/releases/latest';
// Builds signed with the same certificate update themselves; any other build only gets a download link.
const updateFeed = process.env.CTRUE_UPDATE_FEED_URL;
const autoUpdate = app.isPackaged && process.env.CTRUE_SIGNED_RELEASE === 'true' && !!updateFeed && /^(https:\/\/|http:\/\/127\.0\.0\.1[:/])/.test(updateFeed);
// Both reject when the check itself fails, so "Check for updates" never says Ctrue is current when it could not tell.
const checkFailed = () => new Error('Could not check for updates. Check your connection and try again.');
async function checkForUpdates(): Promise<string | null> {
  if (!autoUpdate) return checkForNewRelease();
  const result = await autoUpdater.checkForUpdates().catch(() => { throw checkFailed(); });
  return result?.isUpdateAvailable ? result.updateInfo.version : null;
}
async function checkForNewRelease(): Promise<string | null> {
  const response = await fetch('https://api.github.com/repos/monishpatalay/ctrue/releases/latest', { headers: { Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(10000) }).catch(() => null);
  if (!response?.ok) throw checkFailed();
  const { tag_name: tag } = await response.json().catch(() => ({})) as { tag_name?: unknown };
  if (typeof tag !== 'string' || !/^v?\d+(\.\d+)*$/.test(tag) || !isNewerVersion(tag, app.getVersion())) return null;
  emit('update-available', tag.replace(/^v/, ''));
  return tag.replace(/^v/, '');
}
const tokensPath = () => path.join(app.getPath('userData'), 'credentials.enc');
const settingsPath = () => path.join(app.getPath('userData'), 'settings.json');
const openaiKeyPath = () => path.join(app.getPath('userData'), 'openai-key.enc');
const callPath = () => path.join(app.getPath('userData'), 'call.enc');
let callWrites: Promise<unknown> = Promise.resolve();
const secureStorage = () => safeStorage.isEncryptionAvailable() && safeStorage.getSelectedStorageBackend?.() !== 'basic_text';
async function removeFile(file: string) {
  try { await unlink(file); } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('Could not delete local data.');
  }
}
async function readSecret(file: string) {
  try {
    const data = await readFile(file);
    if (!secureStorage()) throw new Error();
    return safeStorage.decryptString(data);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new Error('Could not unlock encrypted data. Check OS secure storage.');
  }
}
async function writeSecret(file: string, value: string) {
  if (!secureStorage()) throw new Error('OS secure storage is unavailable. Data was not saved.');
  const temp = file + '.tmp';
  try {
    await writeFile(temp, safeStorage.encryptString(value), { mode: 0o600, flag: 'wx' });
    await rename(temp, file);
  } catch {
    await removeFile(temp);
    throw new Error('Could not save encrypted data.');
  }
}
function emit(action: string, payload?: unknown) { window?.webContents.send('ctrue:event', { action, payload }); }
function restore() { if (window.isMinimized()) window.restore(); window.show(); window.focus(); }
// The pop-up appears where it was last dragged to, or the first time (or if that display is gone) at the top right of
// the display under the pointer. Showing it does not transfer focus. A click can focus the follow-up field.
let popupPosition: { x: number; y: number } | null = null;
function showPopup() {
  if (popup.isVisible()) return;
  const [width, height] = popup.getSize();
  const onScreen = popupPosition && screen.getAllDisplays().some(({ workArea: a }) => popupPosition!.x < a.x + a.width && popupPosition!.x + width > a.x && popupPosition!.y < a.y + a.height && popupPosition!.y + height > a.y);
  if (onScreen) popup.setPosition(popupPosition!.x, popupPosition!.y);
  else {
    const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
    popup.setPosition(area.x + area.width - width - 24, area.y + 24);
  }
  // macOS can drop the level while the pop-up is hidden; set it again so it opens over full-screen apps too.
  popup.setAlwaysOnTop(true, 'screen-saver');
  popup.showInactive();
}
// Only the top frame of Ctrue's own two windows, showing the app's own page (file:// when packaged, the dev server in
// development). Navigation away is blocked, so that frame can only hold Ctrue's page. Comparing file paths instead
// broke on Windows, where the same folder can be spelled differently (short names, drive-letter case).
// The pop-up shows AI output, so it gets only the channels it needs: never the OpenAI key, sign-in tokens or quit.
const POPUP_CHANNELS = new Set(['ctrue:popup-ask', 'ctrue:popup-hide', 'ctrue:popup-clear', 'ctrue:popup-mic-off', 'ctrue:popup-step', 'ctrue:popup-resize']);
function assertSender(event: Electron.IpcMainInvokeEvent, channel: string) {
  const frame = event.senderFrame, url = frame?.url;
  const own = [window, popup].some(target => target && event.sender === target.webContents && frame?.routingId === target.webContents.mainFrame.routingId && frame.processId === target.webContents.mainFrame.processId);
  if (!own || !url || (rendererURL ? new URL(url).origin !== new URL(rendererURL).origin : new URL(url).protocol !== 'file:')) throw new Error('Untrusted application frame.');
  if (channel !== 'ctrue:config' && (event.sender === popup.webContents) !== POPUP_CHANNELS.has(channel)) throw new Error('Untrusted application frame.');
}
function ipc(channel: string, handler: (...args: unknown[]) => unknown) {
  ipcMain.handle(channel, (event, ...args) => {
    assertSender(event, channel);
    if (args.length !== handler.length) throw new Error('Invalid argument count.');
    if (channel === 'ctrue:config' && event.sender === popup.webContents) return { shortcuts, platform: process.platform };
    return handler(...args);
  });
}
function writeCredentials<T>(operation: () => Promise<T>): Promise<T> {
  const result = credentialWrites.catch(() => {}).then(operation);
  credentialWrites = result;
  return result;
}
async function storeTokens(value: unknown, version: number) {
  const pair = value as typeof tokenPair;
  if (!pair || typeof pair.accessToken !== 'string' || typeof pair.refreshToken !== 'string' || pair.accessToken.length > 16384 || pair.refreshToken.length > 16384) throw new Error('Invalid credentials.');
  await writeCredentials(async () => {
    if (version !== credentialVersion) throw new Error('Sign-in changed while credentials were being refreshed.');
    await writeSecret(tokensPath(), JSON.stringify({ accessToken: pair.accessToken, refreshToken: pair.refreshToken }));
    if (version !== credentialVersion) throw new Error('Sign-in changed while credentials were being saved.');
    tokenPair = pair;
  });
}
// Forgets this desktop's credential locally; a request still in flight with the old one is then ignored.
async function forgetCredentials() {
  credentialVersion++; tokenPair = null;
  await writeCredentials(() => removeFile(tokensPath()));
}
const accountEmail = (accessToken: string) => fetch(`${api}/account`, { headers: { Authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(15000) })
  .then(response => response.ok ? response.json() : {}, () => ({})).then((account: { email?: unknown }) => typeof account.email === 'string' ? account.email : '');
async function handleLink(value: string) {
  try {
    const code = parseHandoff(value);
    const response = await fetch(`${api}/auth/redeem`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }), signal: AbortSignal.timeout(15000) });
    const body = await response.json();
    if (!response.ok) throw new Error('Login link expired. Sign in again.');
    // A link opened while signed in may belong to someone else's account: name it and ask before replacing this one.
    let switched = false;
    if (tokenPair && typeof body.accessToken === 'string') {
      const [current, next] = await Promise.all([accountEmail(tokenPair.accessToken), accountEmail(body.accessToken)]);
      if (!current || current !== next) {
        restore();
        const { response: choice } = await dialog.showMessageBox(window, { type: 'question', buttons: ['Switch account', `Keep ${current || 'the current account'}`], defaultId: 1, cancelId: 1, message: `Switch Ctrue to ${next || 'another account'}?`, detail: 'A sign-in link was opened while you are signed in. Switch only if you just signed in on the Ctrue website yourself.' });
        if (choice !== 0) { void fetch(`${api}/auth/logout`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refreshToken: body.refreshToken }), signal: AbortSignal.timeout(5000) }).catch(() => {}); return; }
        switched = true;
      }
    }
    // Counted only now, so a declined or failed link never discards a refresh that is still in flight.
    await storeTokens(body, ++credentialVersion);
    restore(); emit('auth', { accessToken: tokenPair!.accessToken, switched });
  } catch { restore(); emit('error', 'Sign-in failed. Check your connection and secure storage, then sign in again.'); }
}
async function performRefresh(version: number) {
  if (!tokenPair) return null;
  // The API rotates this desktop's own credential; the previous refresh token stops working at once.
  const response = await fetch(`${api}/auth/refresh`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refreshToken: tokenPair.refreshToken }), signal: AbortSignal.timeout(15000) });
  // 401: the server revoked, expired or already rotated this credential, so it can never work again. Drop it and let the
  // renderer show Sign in. Anything else (offline, 5xx, rate limit) keeps it for a later retry.
  if (response.status === 401) { if (version === credentialVersion) await forgetCredentials(); return null; }
  const body = await response.json().catch(() => ({}));
  if (!response.ok || !body.accessToken || !body.refreshToken) throw new Error(`Could not refresh your login (${response.status}). Check your connection and try again.`);
  await storeTokens({ accessToken: body.accessToken, refreshToken: body.refreshToken }, version);
  return tokenPair!.accessToken;
}
async function refresh() {
  const version = credentialVersion;
  if (refreshPending?.version === version) return refreshPending.promise;
  const promise = performRefresh(version);
  refreshPending = { version, promise };
  try { return await promise; } finally { if (refreshPending?.promise === promise) refreshPending = null; }
}
// macOS refuses to list screens until this app (in development: the terminal or editor that launched it) has
// Screen Recording permission. An unsigned rebuild counts as a new app and has to be allowed again.
async function captureSources(options: Electron.SourcesOptions) {
  try { return await desktopCapturer.getSources(options); }
  catch {
    const denied = process.platform === 'darwin' && systemPreferences.getMediaAccessStatus('screen') !== 'granted';
    throw new Error(denied ? 'Screen recording is not allowed for Ctrue yet. Use Open System Settings at the top of the Live assistant page, turn on Ctrue, then click Restart Ctrue.' : 'Could not list screens and windows. Quit and reopen Ctrue, then try again.');
  }
}
// Listing sources is slow when macOS renders a thumbnail of every window: ask for only the kind the ID names, without
// pictures (this runs on every Cmd+L and Cmd+J).
const sourcesFor = (id: string): Electron.SourcesOptions => ({ types: [id.startsWith('window:') ? 'window' : 'screen'], thumbnailSize: { width: 0, height: 0 } });
// Keyboard nudging of the pop-up, kept inside the display it is on.
// ponytail: stays on its current display; drag it with the mouse to move it to another one.
const MOVE_STEP = 50;
const MOVES: Partial<Record<Action, [number, number]>> = { moveLeft: [-MOVE_STEP, 0], moveRight: [MOVE_STEP, 0], moveUp: [0, -MOVE_STEP], moveDown: [0, MOVE_STEP] };
function movePopup([dx, dy]: [number, number]) {
  showPopup();
  const bounds = popup.getBounds(), area = screen.getDisplayMatching(bounds).workArea;
  const x = Math.min(Math.max(bounds.x + dx, area.x), area.x + area.width - bounds.width), y = Math.min(Math.max(bounds.y + dy, area.y), area.y + area.height - bounds.height);
  popup.setPosition(x, y);
  popupPosition = { x, y };
}
function registerShortcuts(next: typeof shortcuts) {
  globalShortcut.unregisterAll();
  const failures: string[] = [];
  for (const action of Object.keys(next) as Action[]) {
    if (!globalShortcut.register(next[action], () => { const move = MOVES[action]; if (move) movePopup(move); else if (action === 'hide') { if (popup.isVisible()) popup.hide(); else showPopup(); } else { showPopup(); emit(action); } })) failures.push(`${action}: ${next[action]}`);
  }
  shortcuts = next;
  return failures;
}
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', (_event, argv) => { const link = argv.find(v => v.startsWith('ctrue:')); restore(); if (link) void handleLink(link); });
  app.on('open-url', (event, url) => { event.preventDefault(); if (window) void handleLink(url); else pendingLink = url; });
  app.on('before-quit', () => { quitting = true; });
  app.on('will-quit', () => globalShortcut.unregisterAll());
  app.on('activate', () => window && restore());
  void app.whenReady().then(async () => {
    await session.defaultSession.clearCache().catch(() => console.warn('Could not clear Ctrue HTTP cache.'));
    for (const file of [callPath(), tokensPath(), openaiKeyPath()]) await removeFile(file + '.tmp');
    if (app.isPackaged) app.setAsDefaultProtocolClient('ctrue');
    else if (process.defaultApp && process.argv[1]) app.setAsDefaultProtocolClient('ctrue', process.execPath, [path.resolve(process.argv[1])]);
    const webPreferences = { preload: path.join(__dirname, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, spellcheck: false };
    window = new BrowserWindow({ width: 1040, height: 760, minWidth: 680, minHeight: 560, ...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 18, y: 12 } } : { frame: false }), show: false, backgroundColor: '#101311', webPreferences: { ...webPreferences, backgroundThrottling: false } });
    // The main window is an ordinary solid window that does the work, so it keeps running when hidden or covered.
    // The pop-up is a small see-through panel above everything, including full-screen calls. Both request OS content
    // protection by default. Capture software may still record either window.
    // A macOS panel floats over other apps without activating this one. skipTransformProcessType keeps Ctrue a
    // normal Dock app; the default would turn the whole app into a background app with no Dock icon.
    popup = new BrowserWindow({ width: 460, height: 560, minWidth: 340, minHeight: 300, resizable: false, type: 'panel', frame: false, transparent: true, hasShadow: false, show: false, alwaysOnTop: true, skipTaskbar: true, fullscreenable: false, webPreferences: { ...webPreferences, additionalArguments: ['--ctrue-popup'] } });
    popup.webContents.on('before-input-event', event => {
      if (!popup.isVisible() || !popup.isFocused()) event.preventDefault();
    });
    // 'screen-saver' sits above full-screen apps and meeting windows (Zoom, Teams), which cover the default 'floating' level.
    popup.setAlwaysOnTop(true, 'screen-saver');
    popup.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    for (const target of [window, popup]) target.setContentProtection(true);
    // Native panel focus can change without a DOM blur, especially when hidden.
    const releaseInput = () => popup.webContents.send('ctrue:event', { action: 'release-input' });
    popup.on('blur', releaseInput);
    popup.on('hide', releaseInput);
    popup.on('close', event => { if (!quitting) { event.preventDefault(); popup.hide(); } });
    popup.on('moved', () => { const [x, y] = popup.getPosition(); popupPosition = { x, y }; });
    keepArrowPointer(popup);
    popup.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    popup.webContents.on('will-navigate', event => event.preventDefault());
    window.on('close', event => { if (!quitting) { event.preventDefault(); window.hide(); } });
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', event => event.preventDefault());
    const connect = `${api} ${api.replace(/^http/, 'ws')}`;
    session.defaultSession.webRequest.onHeadersReceived((details, callback) => callback({ responseHeaders: { ...details.responseHeaders, 'Content-Security-Policy': [`default-src 'self'; script-src 'self'${rendererURL ? " 'unsafe-inline'" : ''}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' ${connect}${rendererURL ? ' ws://127.0.0.1:5173' : ''}; media-src 'self' blob:; worker-src 'self'; object-src 'none'; frame-src 'none'; base-uri 'self'`] } }));
    // Only the main window can capture. Never grant clipboard reads or camera access.
    const allowed = (contents: Electron.WebContents | null, permission: string) => {
      if (!contents || (contents !== window.webContents && contents !== popup.webContents)) return false;
      if (permission === 'clipboard-sanitized-write') return BrowserWindow.fromWebContents(contents)?.isFocused() === true;
      return contents === window.webContents && (permission === 'media' || permission === 'display-capture');
    };
    session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) => {
      const url = details.requestingUrl || contents.getURL();
      const trusted = rendererURL ? new URL(url).origin === new URL(rendererURL).origin : url.startsWith('file://');
      callback(trusted && details.isMainFrame && allowed(contents, permission) &&
        (permission !== 'media' || ('mediaTypes' in details && details.mediaTypes?.length === 1 && details.mediaTypes[0] === 'audio')));
    });
    session.defaultSession.setPermissionCheckHandler((contents, permission, _origin, details) =>
      allowed(contents, permission) && (permission !== 'media' || details.mediaType !== 'video'));
    session.defaultSession.setDisplayMediaRequestHandler(async (request, callback) => {
      if (Date.now() >= captureUntil || request.frame !== window.webContents.mainFrame) { callback({}); return; }
      captureUntil = 0;
      const id = selectedSource; selectedSource = '';
      try {
        const sources = await desktopCapturer.getSources(sourcesFor(id));
        const source = sources.find(v => v.id === id);
        if (!source) { callback({}); return; }
        callback({ video: source, audio: 'loopback' });
      } catch { callback({}); }
    });
    ipc('ctrue:config', () => ({ api, website, version: app.getVersion(), packaged: app.isPackaged, platform: process.platform, secureStorage: secureStorage(), shortcuts, updateEnabled: autoUpdate }));
    ipc('ctrue:credentials', async () => {
      if (tokenPair) return tokenPair.accessToken;
      const version = credentialVersion;
      const stored = await readSecret(tokensPath());
      if (stored === null) return null;
      let value;
      try { value = JSON.parse(stored); } catch { throw new Error('Invalid stored credentials.'); }
      if (!value || typeof value.accessToken !== 'string' || typeof value.refreshToken !== 'string') throw new Error('Invalid stored credentials.');
      if (version !== credentialVersion) throw new Error('Sign-in changed while loading stored credentials.');
      tokenPair = value; return tokenPair!.accessToken;
    });
    ipc('ctrue:refresh', refresh);
    ipc('ctrue:signout', async () => {
      const revoked = tokenPair?.refreshToken;
      await forgetCredentials();
      // Local sign-out must work offline; an unreachable API leaves the server credential to expire on its own.
      if (revoked) await fetch(`${api}/auth/logout`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refreshToken: revoked }), signal: AbortSignal.timeout(5000) }).catch(() => {});
    });
    // No picker: the display under the pointer is the one being looked at. Zero-size thumbnails skip image work.
    ipc('ctrue:current-screen', async () => {
      const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
      const sources = await captureSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
      const source = sources.find(v => v.display_id === String(display.id)) || sources[0];
      if (!source) throw new Error('No screen is available to capture.');
      return { id: source.id, name: source.name };
    });
    ipc('ctrue:select-source', async id => {
      if (typeof id !== 'string' || !id.startsWith('screen:') || id.length > 256) throw new Error('Invalid capture source.');
      const sources = await captureSources(sourcesFor(id));
      if (!sources.some(v => v.id === id)) throw new Error('Capture source is no longer available.');
      selectedSource = id; captureUntil = Date.now() + 10000;
    });
    ipc('ctrue:protect', enabled => { if (typeof enabled !== 'boolean') throw new Error('Invalid capture protection value.'); for (const target of [window, popup]) target.setContentProtection(enabled); });
    // Main window -> pop-up: what to display. Pop-up -> main window: a follow-up question to answer.
    ipc('ctrue:popup-state', value => { if (!validPopupState(value)) throw new Error('Invalid pop-up state.'); popup.webContents.send('ctrue:event', { action: 'popup-state', payload: value }); });
    ipc('ctrue:popup-ask', text => { if (typeof text !== 'string' || !text.trim() || text.length > 12000) throw new Error('Invalid follow-up question.'); emit('follow-up', text); });
    ipc('ctrue:popup-hide', () => popup.hide());
    ipc('ctrue:popup-clear', () => emit('clear-context'));
    ipc('ctrue:popup-mic-off', () => emit('mic-off'));
    // macOS edge resizing swaps the pointer for resize arrows, so the window is not resizable and the pop-up resizes
    // itself from its edges through this.
    ipc('ctrue:popup-resize', bounds => {
      const { x, y, width, height } = (bounds ?? {}) as Record<string, unknown>;
      if (![x, y, width, height].every(n => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= 65536) || Number(width) <= 0 || Number(height) <= 0) throw new Error('Invalid pop-up size.');
      popup.setBounds({ x: Math.round(x as number), y: Math.round(y as number), width: Math.max(340, Math.round(width as number)), height: Math.max(300, Math.round(height as number)) });
    });
    ipc('ctrue:popup-step', delta => { if (delta !== 1 && delta !== -1) throw new Error('Invalid step move.'); emit(delta === 1 ? 'next' : 'previous'); });
    ipc('ctrue:shortcuts', async value => {
      const next = validateShortcuts(value); const failures = registerShortcuts(next);
      popup.webContents.send('ctrue:event', { action: 'shortcuts', payload: next });
      await writeFile(settingsPath(), JSON.stringify({ shortcuts: next }), { mode: 0o600 });
      return failures;
    });
    // While a new shortcut is being recorded the global ones are released, or the key press would trigger them instead.
    ipc('ctrue:recording', on => { if (typeof on !== 'boolean') throw new Error('Invalid recording state.'); if (on) globalShortcut.unregisterAll(); else registerShortcuts(shortcuts); });
    // The user's own OpenAI key, encrypted by the OS. It leaves this Mac only inside requests to the Ctrue API.
    ipc('ctrue:openai-key', () => readSecret(openaiKeyPath()));
    let keyWrites: Promise<unknown> = Promise.resolve();
    ipc('ctrue:set-openai-key', value => {
      if (value !== null && (typeof value !== 'string' || !/^sk-[A-Za-z0-9_-]{20,300}$/.test(value.trim()))) throw new Error('That does not look like an OpenAI API key (it should start with sk-).');
      keyWrites = keyWrites.catch(() => {}).then(() => value === null ? removeFile(openaiKeyPath()) : writeSecret(openaiKeyPath(), value.trim()));
      return keyWrites;
    });
    // The current call's transcript and answers, encrypted by the OS, so a crash or restart does not lose them. Writes run
    // one at a time and replace the file whole, so a clear is never undone and a crash mid-write keeps the last copy.
    ipc('ctrue:call', () => readSecret(callPath()));
    ipc('ctrue:save-call', value => {
      if (value === null) popup.webContents.send('ctrue:event', { action: 'clear-draft' });
      if (value !== null && (typeof value !== 'string' || value.length > 8_000_000 || !savedCall(value))) throw new Error('Invalid call.');
      const write = async () => {
        if (value !== null) return writeSecret(callPath(), value);
        await Promise.all([removeFile(callPath()), removeFile(callPath() + '.tmp')]);
      };
      const result = callWrites.catch(() => {}).then(write);
      callWrites = result;
      return result;
    });
    // First-run permissions: report status, prompt, and open the exact System Settings pane so the user only flips a switch.
    const privacyPane = (pane: 'screen' | 'microphone') => shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?${pane === 'screen' ? 'Privacy_ScreenCapture' : 'Privacy_Microphone'}`);
    ipc('ctrue:permissions', () => process.platform === 'darwin' ? { screen: systemPreferences.getMediaAccessStatus('screen'), microphone: systemPreferences.getMediaAccessStatus('microphone') } : { screen: 'granted', microphone: 'granted' });
    ipc('ctrue:request-permission', async kind => {
      if (kind !== 'screen' && kind !== 'microphone') throw new Error('Unknown permission.');
      if (process.platform !== 'darwin') return;
      if (kind === 'microphone') { if (!(await systemPreferences.askForMediaAccess('microphone'))) await privacyPane('microphone'); return; }
      // Asking for sources once adds Ctrue to the Screen Recording list (and shows macOS's own prompt the first time).
      await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } }).catch(() => {});
      await privacyPane('screen');
    });
    // macOS applies a new Screen Recording permission only after the app restarts.
    ipc('ctrue:relaunch', () => { quitting = true; app.relaunch(); app.exit(0); });
    ipc('ctrue:minimize', () => window.minimize());
    ipc('ctrue:maximize', () => { if (window.isMaximized()) window.unmaximize(); else window.maximize(); });
    ipc('ctrue:quit', () => app.quit());
    ipc('ctrue:open-account', () => shell.openExternal(`${website}/dashboard`));
    ipc('ctrue:open-login', () => shell.openExternal(`${website}/login?desktop=1`));
    ipc('ctrue:open-download', () => shell.openExternal(releasesPage));
    ipc('ctrue:check-update', checkForUpdates);
    // Windows only close when quitting is set, so it must be set before the updater quits the app.
    ipc('ctrue:install-update', () => { if (!autoUpdate) throw new Error('This build cannot install updates itself.'); quitting = true; autoUpdater.quitAndInstall(); });
    try { shortcuts = validateShortcuts(JSON.parse(await readFile(settingsPath(), 'utf8')).shortcuts); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('Saved shortcuts could not be loaded.'); }
    const failures = registerShortcuts(shortcuts);
    // No View menu: Cmd+R would reload the window and wipe the conversation mid-call, and developer tools stay out of the
    // shipped app. The Edit menu keeps copy, paste and select-all working in text fields on macOS.
    Menu.setApplicationMenu(process.platform === 'darwin' ? Menu.buildFromTemplate([{ label: app.name, submenu: [{ role: 'about' }, { type: 'separator' }, { role: 'quit' }] }, { role: 'editMenu' }, { label: 'Window', submenu: [{ role: 'minimize' }, { role: 'close' }] }]) : null);
    tray = new Tray(nativeImage.createFromPath(path.join(app.getAppPath(), 'build/tray.png')).resize({ width: 18, height: 18 }));
    tray.setToolTip('Ctrue'); tray.setContextMenu(Menu.buildFromTemplate([{ label: 'Show Ctrue', click: restore }, { label: 'Hide Ctrue', click: () => window.hide() }, { type: 'separator' }, { label: 'Quit Ctrue', click: () => app.quit() }])); tray.on('click', restore);
    if (rendererURL) await window.loadURL(rendererURL); else await window.loadFile(path.join(__dirname, '../dist/index.html'));
    if (rendererURL) await popup.loadURL(`${rendererURL}/#popup`); else await popup.loadFile(path.join(__dirname, '../dist/index.html'), { hash: 'popup' });
    window.show();
    if (failures.length) emit('error', `Shortcut registration failed: ${failures.join(', ')}`);
    if (pendingLink) { await handleLink(pendingLink); pendingLink = null; }
    if (autoUpdate) {
      autoUpdater.logger = null;
      autoUpdater.setFeedURL({ provider: 'generic', url: updateFeed! });
      autoUpdater.disableDifferentialDownload = true;
      // If installing in place fails, fall back to the download link so users are never stuck.
      autoUpdater.on('error', () => { console.warn('Update failed.'); emit('update-fallback'); });
      autoUpdater.on('update-available', info => emit('update-available', info.version));
      autoUpdater.on('update-downloaded', info => emit('update-ready', info.version));
    }
    const background = () => void checkForUpdates().catch(() => console.warn('Update check failed.'));
    if (app.isPackaged) { background(); setInterval(background, 6 * 60 * 60 * 1000); }
  }).catch(() => { console.error('Ctrue startup failed. Check local storage and permissions.'); app.quit(); });
}
