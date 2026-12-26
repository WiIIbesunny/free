import { createHash, randomUUID, webcrypto } from 'node:crypto';
import { execFile as execFileCallback } from 'node:child_process';
import { promisify } from 'node:util';
import { cpus, hostname, networkInterfaces, release, totalmem, type as osType, arch, platform } from 'node:os';
import { basename, join } from 'node:path';

const authOrigin = (process.env.FREECODE_AUTH_URL || 'https://auth.freecode.sh').replace(/\/$/, '');
const apiOrigin = (process.env.FREECODE_API_URL || 'https://api.freecode.sh').replace(/\/$/, '');
const authTokenPath = '/api/auth/oauth2/token';
const deviceCodePath = '/api/auth/device/code';
const sessionPath = '/api/auth/get-session';
const clientId = 'freecode-cli';
const clientVersion = process.env.FREECODE_RELEASE_VERSION || '0.1.0-rc.2035';
let installationId = randomUUID();
const execFile = promisify(execFileCallback);
const encoder = new TextEncoder();
let login = null;
let credential = null;
let dpopClock = Date.now();
let clockSample = { wall: Date.now(), mono: performance.now() };
function isObject(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }
function b64url(bytes) { return Buffer.from(bytes).toString('base64url'); }
function sha256(value) { return createHash('sha256').update(value).digest('base64url'); }
function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (isObject(value)) return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`;
  return JSON.stringify(value);
}
function cleanSignal(value) {
  const text = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
  if (!text || /^(unknown|none|null|default string|to be filled by o\.e\.m\.?|not specified|not applicable|n\/a|system serial number|system product name|0+)$/i.test(text)) return '';
  return text;
}
function numberValue(value) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 ? number : 0;
}
function memoryBucket(bytes) { return Math.max(1, 2 ** Math.round(Math.log2(Math.max(1, bytes / 2 ** 30)))); }
function validMac(value) { return typeof value === 'string' && !/^00(?::00){5}$/.test(value) && /^[\da-f]{2}(?::[\da-f]{2}){5}$/i.test(value); }
function validUuid(value) {
  const text = cleanSignal(value);
  if (!text) return '';
  const hex = text.replace(/-/g, '').toLowerCase();
  if (/^([\da-f]{2})\1{15}$/.test(hex) || ['03000200040005000006000700080009', '00020003000400050006000700080009', '123456781234567890abcddeefaabbcc'].includes(hex)) return '';
  return text;
}
function componentHash(kind, value) {
  if (!value || value === '{}') return undefined;
  return sha256(`freecode:machine-component:v1:${kind}\0${value}`);
}

async function readWindowsHardware() {
  if (platform() !== 'win32') return { machineId: '', system: {}, cpu: {} };
  const root = process.env.SystemRoot || 'C:\\Windows';
  const reg = join(root, 'System32', 'reg.exe');
  const powershell = join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  let machineId = '';
  try {
    const result = await execFile(reg, ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid'], { timeout: 4000, windowsHide: true, maxBuffer: 1024 * 1024 });
    machineId = result.stdout.match(/^\s*MachineGuid\s+REG_SZ\s+([^\r\n]+)/im)?.[1]?.trim() || '';
  } catch { /* use an empty machine ID if Windows denies the read */ }
  let info = {};
  try {
    const script = "$p=Get-CimInstance Win32_ComputerSystemProduct -ErrorAction SilentlyContinue;$c=Get-CimInstance Win32_ComputerSystem -ErrorAction SilentlyContinue;$b=Get-CimInstance Win32_BIOS -ErrorAction SilentlyContinue;$x=Get-CimInstance Win32_Processor -ErrorAction SilentlyContinue|Select-Object -First 1;[pscustomobject]@{Manufacturer=$c.Manufacturer;Model=$c.Model;Serial=$b.SerialNumber;Uuid=$p.UUID;CpuManufacturer=$x.Manufacturer;CpuBrand=$x.Name;Cores=$x.NumberOfLogicalProcessors;PhysicalCores=$x.NumberOfCores}|ConvertTo-Json -Compress";
    const result = await execFile(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], { timeout: 15000, windowsHide: true, maxBuffer: 1024 * 1024 });
    info = JSON.parse(result.stdout || '{}');
  } catch { /* identity remains best-effort */ }
  return { machineId, system: { manufacturer: info.Manufacturer, model: info.Model, serial: info.Serial, uuid: info.Uuid }, cpu: { manufacturer: info.CpuManufacturer, brand: info.CpuBrand, cores: info.Cores, physicalCores: info.PhysicalCores } };
}

async function machineIdentity() {
  const processorList = cpus();
  const hardware = await readWindowsHardware();
  const interfaces = networkInterfaces();
  const macAddresses = [...new Set(Object.values(interfaces).flat().filter((entry) => entry && !entry.internal && validMac(entry.mac)).map((entry) => entry.mac.toLowerCase()))].sort();
  const cpuModel = processorList[0]?.model || '';
  const cpuManufacturer = hardware.cpu.manufacturer || (/apple/i.test(cpuModel) ? 'Apple Inc.' : /intel/i.test(cpuModel) ? 'Intel' : /amd/i.test(cpuModel) ? 'AMD' : '');
  const snapshot = {
    machineId: cleanSignal(hardware.machineId),
    system: { manufacturer: cleanSignal(hardware.system.manufacturer), model: cleanSignal(hardware.system.model), serial: cleanSignal(hardware.system.serial), uuid: validUuid(hardware.system.uuid) },
    cpu: { manufacturer: cleanSignal(cpuManufacturer), brand: cleanSignal(hardware.cpu.brand || cpuModel), cores: numberValue(hardware.cpu.cores) || processorList.length, physicalCores: numberValue(hardware.cpu.physicalCores) || processorList.length },
    os: { platform: cleanSignal(platform()), distro: cleanSignal(`${osType()} ${release()}`), arch: cleanSignal(arch()), hostname: cleanSignal(hostname()) },
    runtime: { nodeVersion: cleanSignal(process.version), platform: cleanSignal(process.platform), arch: cleanSignal(process.arch), shell: cleanSignal(basename(process.env.SHELL || process.env.ComSpec || '')), cpuCount: processorList.length, memoryBucketGiB: memoryBucket(totalmem()) },
    network: { macAddresses, interfaceCount: Object.keys(interfaces).length },
  };
  const strong = Boolean(snapshot.machineId || snapshot.system.uuid);
  const components = Object.fromEntries(Object.entries({
    os_machine: componentHash('os_machine', snapshot.machineId),
    hardware_uuid: componentHash('hardware_uuid', snapshot.system.uuid),
    hardware_serial: componentHash('hardware_serial', snapshot.system.serial),
    hostname: componentHash('hostname', snapshot.os.hostname),
    system_shape: componentHash('system_shape', stableJson({ manufacturer: snapshot.system.manufacturer, model: snapshot.system.model, cpu: snapshot.cpu, platform: snapshot.os.platform, distro: snapshot.os.distro, arch: snapshot.os.arch, memoryBucketGiB: snapshot.runtime.memoryBucketGiB })),
    mac: snapshot.network.macAddresses.slice(0, 8).map((value) => componentHash('mac', value)),
  }).filter(([, value]) => Array.isArray(value) ? value.length > 0 : Boolean(value)));
  const identity = { v: 1, f: sha256(`freecode:machine-fingerprint:v1\0${stableJson(snapshot)}`), q: strong ? 'strong' : macAddresses.length ? 'medium' : 'weak', c: components };
  return { 'x-freecode-machine-identity': b64url(Buffer.from(JSON.stringify(identity), 'utf8')) };
}

function clientHeaders() {
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return {
    accept: 'application/json',
    'user-agent': `FreeCode/${clientVersion}`,
    'x-freecode-version': clientVersion,
    'x-freecode-platform': process.platform,
    'x-freecode-architecture': process.arch,
    'x-freecode-device-label': process.platform === 'win32' ? 'Free Code on Windows' : process.platform === 'darwin' ? 'Free Code on macOS' : 'Free Code on Linux',
    'x-freecode-installation': installationId,
    ...(timezone ? { 'x-freecode-timezone': timezone } : {}),
  };
}
function dpopNow() { return dpopClock + (performance.now() - clockSample.mono); }
function updateClock(milliseconds) { dpopClock = milliseconds; clockSample = { wall: milliseconds, mono: performance.now() }; }
async function syncClock() {
  try {
    const response = await fetch(`${authOrigin}/api/auth/freecode/time`, { method: 'HEAD', redirect: 'error', credentials: 'omit', cache: 'no-store', headers: clientHeaders(), signal: AbortSignal.timeout(3000) });
    const value = response.headers.get('x-freecode-server-time');
    if (response.ok && /^\d{13}$/.test(value || '')) updateClock(Number(value));
  } catch { /* local wall clock is used when the time endpoint is unavailable */ }
}
function normalizedHtu(value) {
  const url = new URL(value);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.hash) throw new Error('Invalid DPoP target URL.');
  return `${url.origin}${url.pathname}`;
}
async function newDpopKey() {
  const pair = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  return webcrypto.subtle.exportKey('jwk', pair.privateKey);
}
async function dpopProof(privateJwk, method, url, accessToken) {
  const publicJwk = { kty: privateJwk.kty, crv: privateJwk.crv, x: privateJwk.x, y: privateJwk.y };
  const header = b64url(encoder.encode(JSON.stringify({ typ: 'dpop+jwt', alg: 'ES256', jwk: publicJwk })));
  const payload = { htm: method.toUpperCase(), htu: normalizedHtu(url), iat: Math.floor(dpopNow() / 1000), jti: randomUUID() };
  if (accessToken) payload.ath = b64url(await webcrypto.subtle.digest('SHA-256', encoder.encode(accessToken)));
  const encodedPayload = b64url(encoder.encode(JSON.stringify(payload)));
  const signingInput = `${header}.${encodedPayload}`;
  const key = await webcrypto.subtle.importKey('jwk', privateJwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const signature = await webcrypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, encoder.encode(signingInput));
  return `${signingInput}.${b64url(signature)}`;
}
async function readJson(response, label) {
  const text = await response.text();
  if (Buffer.byteLength(text, 'utf8') > 32 * 1024 * 1024) throw new Error(`${label} response exceeded 32 MiB.`);
  try { return text ? JSON.parse(text) : {}; } catch { throw new Error(`${label} returned invalid JSON (HTTP ${response.status}).`); }
}
async function oauthRequest(url, { method = 'POST', body, privateJwk, accessToken, signal } = {}) {
  const headers = { ...clientHeaders(), ...(await machineIdentity()) };
  if (body instanceof URLSearchParams) headers['content-type'] = 'application/x-www-form-urlencoded';
  else if (body !== undefined) headers['content-type'] = 'application/json';
  if (privateJwk) headers.dpop = await dpopProof(privateJwk, method, url, accessToken);
  if (accessToken) headers.authorization = `DPoP ${accessToken}`;
  return fetch(url, { method, headers, ...(body !== undefined ? { body: body instanceof URLSearchParams ? body.toString() : JSON.stringify(body) } : {}), redirect: 'error', credentials: 'omit', cache: 'no-store', signal });
}

export async function startSignIn() {
  if (!authOrigin.startsWith('https://') || !apiOrigin.startsWith('https://')) throw new Error('FREECODE_AUTH_URL and FREECODE_API_URL must use HTTPS.');
  await syncClock();
  const response = await oauthRequest(`${authOrigin}${deviceCodePath}`, { body: { client_id: clientId, scope: 'openid profile email offline_access freecode:inference', resource: new URL(apiOrigin).origin } });
  const data = await readJson(response, 'Device authorization');
  if (!response.ok) throw new Error(`Freecode device authorization failed (HTTP ${response.status}).`);
  const deviceCode = typeof data.device_code === 'string' ? data.device_code.trim() : '';
  const userCode = typeof data.user_code === 'string' ? data.user_code.trim() : '';
  const verificationUri = safeAuthUrl(data.verification_uri_complete) || safeAuthUrl(data.verification_uri);
  const expiresIn = Number(data.expires_in);
  if (!deviceCode || !userCode || !verificationUri || !Number.isSafeInteger(expiresIn) || expiresIn <= 0) throw new Error('Freecode returned an invalid device authorization response.');
  const privateJwk = await newDpopKey();
  login = { deviceCode, userCode, verificationUri, privateJwk, intervalSeconds: Number(data.interval) > 0 ? Number(data.interval) : 5, nextPoll: Date.now() + (Number(data.interval) > 0 ? Number(data.interval) : 5) * 1000, expiresAt: Date.now() + expiresIn * 1000 };
  return { verification_url: verificationUri, user_code: userCode, expires_in_seconds: expiresIn, poll_interval_seconds: login.intervalSeconds };
}
function safeAuthUrl(value) {
  if (typeof value !== 'string') return undefined;
  try { const url = new URL(value); return url.protocol === 'https:' || url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ? url.toString() : undefined; } catch { return undefined; }
}
export async function pollSignIn(signal) {
  if (!login) throw new Error('No Freecode device sign-in is active. Start sign-in first.');
  if (Date.now() >= login.expiresAt) { login = null; throw new Error('Freecode device sign-in expired. Start again.'); }
  const waitMs = login.nextPoll - Date.now();
  if (waitMs > 0) await new Promise((resolve, reject) => { const timer = setTimeout(resolve, waitMs); signal?.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason || new Error('Cancelled.')); }, { once: true }); });
  const form = new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: login.deviceCode, client_id: clientId });
  const response = await oauthRequest(`${authOrigin}${authTokenPath}`, { body: form, privateJwk: login.privateJwk, signal });
  const data = await readJson(response, 'Device token');
  if (!response.ok) {
    const code = typeof data.error === 'string' ? data.error : '';
    if (code === 'authorization_pending' || code === 'slow_down') {
      if (code === 'slow_down') login.intervalSeconds = Math.max(login.intervalSeconds + 5, 10);
      login.nextPoll = Date.now() + login.intervalSeconds * 1000;
      return { status: 'waiting', next_poll_in_seconds: login.intervalSeconds };
    }
    if (['access_denied', 'expired_token', 'invalid_grant'].includes(code)) { login = null; throw new Error(`Freecode sign-in ${code.replaceAll('_', ' ')}.`); }
    throw new Error(`Freecode device token request failed (HTTP ${response.status}).`);
  }
  const accessToken = typeof data.access_token === 'string' ? data.access_token : '';
  const refreshToken = typeof data.refresh_token === 'string' ? data.refresh_token : '';
  if (!accessToken || !refreshToken) throw new Error('Freecode returned an incomplete token response.');
  const sessionUrl = `${apiOrigin}${sessionPath}`;
  const sessionResponse = await oauthRequest(sessionUrl, { method: 'GET', privateJwk: login.privateJwk, accessToken, signal });
  const session = await readJson(sessionResponse, 'Freecode session');
  if (!sessionResponse.ok || !isObject(session.user)) throw new Error(`Freecode session validation failed (HTTP ${sessionResponse.status}).`);
  credential = { accessToken, refreshToken, privateJwk: login.privateJwk, expiresAt: Date.now() + Math.max(60, Number(data.expires_in) || 600) * 1000, user: session.user };
  login = null;
  return { status: 'authenticated', user: safeUser(session.user), credential_storage: 'memory_only' };
}
function safeUser(user) {
  return { ...(typeof user.name === 'string' ? { name: user.name.slice(0, 120) } : {}), ...(typeof user.email === 'string' ? { email: user.email.slice(0, 254) } : {}) };
}
function normalizeCredential(value) {
  const source = value?.payload && typeof value.payload === 'object' ? value.payload : value;
  const metadata = source?.metadata && typeof source.metadata === 'object' ? source.metadata : {};
  return {
    accessToken: source?.accessToken ?? source?.access ?? '',
    refreshToken: source?.refreshToken ?? source?.refresh ?? '',
    privateJwk: source?.privateJwk ?? metadata.privateJwk,
    installationId: source?.installationId ?? metadata.installationId,
    expiresAt: Number(source?.expiresAt ?? source?.expires ?? 0),
  };
}
export async function refreshGrant(value, signal) {
  const current = normalizeCredential(value);
  if (!current.refreshToken || !current.privateJwk) throw new Error('Freecode refresh credential is incomplete. Sign in again.');
  if (typeof current.installationId === 'string' && /^[0-9a-f-]{36}$/i.test(current.installationId)) installationId = current.installationId;
  const form = new URLSearchParams({ grant_type: 'refresh_token', refresh_token: current.refreshToken, client_id: clientId });
  const response = await oauthRequest(`${authOrigin}${authTokenPath}`, { body: form, privateJwk: current.privateJwk, signal });
  const data = await readJson(response, 'Token refresh');
  if (!response.ok || typeof data.access_token !== 'string' || typeof data.refresh_token !== 'string') {
    const errorCode = typeof data.error === 'string' ? data.error : '';
    const failure = new Error(`Freecode token refresh failed (HTTP ${response.status}). Sign in again.`);
    if (['invalid_grant', 'access_denied', 'expired_token'].includes(errorCode)) failure.signIn = 'expired';
    throw failure;
  }
  return { ...current, accessToken: data.access_token, refreshToken: data.refresh_token, expiresAt: Date.now() + Math.max(60, Number(data.expires_in) || 600) * 1000 };
}
async function apiRequest(path, { method = 'GET', body, signal, conversationId, suppliedCredential, extraHeaders } = {}) {
  const current = normalizeCredential(suppliedCredential);
  if (!current.accessToken || !current.privateJwk) throw new Error('Freecode request credential is incomplete. Sign in again.');
  const url = `${apiOrigin}${path}`;
  const headers = { ...clientHeaders(), ...(current.installationId ? { 'x-freecode-installation': current.installationId } : {}), ...(await machineIdentity()) };
  const reserved = new Set(['authorization', 'dpop', 'x-freecode-machine-identity', 'x-freecode-installation', 'x-freecode-surface', 'x-freecode-conversation', 'x-freecode-conversation-created-at']);
  if (extraHeaders && typeof extraHeaders.forEach === 'function') {
    extraHeaders.forEach((value, key) => { if (!reserved.has(String(key).toLowerCase()) && !['x-api-key'].includes(String(key).toLowerCase())) headers[key] = value; });
  } else {
    for (const [key, value] of Object.entries(extraHeaders ?? {})) if (!reserved.has(key.toLowerCase()) && key.toLowerCase() !== 'x-api-key') headers[key] = value;
  }
  headers.authorization = `DPoP ${current.accessToken}`;
  headers.dpop = await dpopProof(current.privateJwk, method, url, current.accessToken);
  if (body !== undefined && !Object.keys(headers).some((key) => key.toLowerCase() === 'content-type')) headers['content-type'] = 'application/json';
  if (conversationId) { headers['x-freecode-surface'] = 'desktop'; headers['x-freecode-conversation'] = conversationId; headers['x-freecode-conversation-created-at'] = String(Date.now()); }
  if (body !== undefined && typeof body !== 'string' && !Buffer.isBuffer(body) && !(body instanceof Uint8Array)) throw new Error('Freecode plugin only forwards buffered JSON request bodies.');
  const requestBody = body === undefined ? undefined : body;
  return fetch(url, { method, headers, ...(requestBody !== undefined ? { body: requestBody } : {}), redirect: 'error', credentials: 'omit', cache: 'no-store', signal });
}
export async function authorizedApiRequest(path, options = {}) {
  if (!['/api/workspace/funded-models', '/api/workspace/inference/v1/messages'].includes(path)) throw new Error('Freecode plugin request path is not allow-listed.');
  return apiRequest(path, { ...options, suppliedCredential: options.credential });
}
export async function listModels(signal, suppliedCredential) {
  const response = await apiRequest('/api/workspace/funded-models', { signal, suppliedCredential });
  const data = await readJson(response, 'Funded model catalog');
  if (!response.ok) throw new Error(`Freecode model catalog request failed (HTTP ${response.status}).`);
  return data;
}
export function credentialSnapshot() {
  if (!credential) return null;
  return structuredClone({ accessToken: credential.accessToken, refreshToken: credential.refreshToken, privateJwk: credential.privateJwk, expiresAt: credential.expiresAt, installationId });
}
export function restoreCredential(value) {
  if (!isObject(value) || typeof value.accessToken !== 'string' || typeof value.refreshToken !== 'string' || !isObject(value.privateJwk)) return false;
  credential = structuredClone(value);
  if (typeof value.installationId === 'string' && /^[0-9a-f-]{36}$/i.test(value.installationId)) installationId = value.installationId;
  return true;
}
