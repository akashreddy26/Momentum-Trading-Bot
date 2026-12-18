import { readFileSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = realpathSync(fileURLToPath(new URL('../../', import.meta.url)));
const names = ['KITE_API_KEY', 'KITE_API_SECRET', 'KITE_USER_ID', 'TOMMY_STATE_DIR', 'TOMMY_OPERATOR_TOKEN', 'TOMMY_PORT'];
export function privatePath(path: string) {
  const actual = realpathSync(path);
  const rel = relative(root, actual);
  if ((rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel)) ||
    /(?:^|[\\/])(OneDrive(?: - [^\\/]+)?|Dropbox|Google Drive|iCloudDrive)(?:[\\/]|$)/i.test(actual)) {
    throw Error('Keep private configuration and state outside the repository and synced folders');
  }
  if (process.platform !== 'win32' && (statSync(actual).mode & 0o077))
    throw Error('Restrict private file/directory permissions to its owner');
  return actual;
}
export function loadFile(argument?: string, applyEnvironment = true) {
  const chosen = argument ?? process.env.TOMMY_CONFIG;
  const path = chosen ? resolve(process.env.INIT_CWD ?? process.cwd(), chosen) : resolve(root, 'deploy/config.example.json');
  let raw;
  const content = readFileSync(path, 'utf8').replace(/^\uFEFF/, '');
  try {
    raw = JSON.parse(content);
  } catch {
    throw Error('Invalid JSON in application configuration');
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    throw Error('Expected application configuration');
  const env = raw.env ?? {};
  if (!env || typeof env !== 'object' || Array.isArray(env) ||
    Object.entries(env).some(([name, value]) => !names.includes(name) || typeof value !== 'string'))
    throw Error('Invalid application env settings');
  if (env.KITE_API_SECRET || env.TOMMY_OPERATOR_TOKEN || raw.mode === 'prod')
    privatePath(path);
  if (applyEnvironment)
    for (const name of names)
      if (env[name])
        process.env[name] = env[name];
  const port = Number(process.env.TOMMY_PORT ?? 4173);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw Error('Invalid TOMMY_PORT');
  if ((raw.mode === 'prod' || raw.source === 'kite') && process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0')
    throw Error('Kite requires certificate-verified TLS');
  if (process.env.TOMMY_STATE_DIR) {
    if (!isAbsolute(process.env.TOMMY_STATE_DIR))
      throw Error('TOMMY_STATE_DIR must be absolute');
    if (!statSync(privatePath(process.env.TOMMY_STATE_DIR)).isDirectory())
      throw Error('TOMMY_STATE_DIR must be a private directory');
  }
  // Kite's SDK parses exchange-local order and trade timestamp strings with the process timezone.
  process.env.TZ = 'Asia/Kolkata';
  const { env: _private, ...application } = raw;
  return application;
}
