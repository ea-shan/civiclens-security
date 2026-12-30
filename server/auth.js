import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

export const COOKIE = 'civiclens_session';
const LIFETIME_MS = 12 * 60 * 60 * 1000;
const RANK = { viewer: 0, operator: 1, admin: 2 };

export function hashPassword(password, salt = randomBytes(16).toString('hex')) {
  return `${salt}$${scryptSync(password, salt, 32).toString('hex')}`;
}

export function passwordMatches(password, stored) {
  const [salt, hash] = stored.split('$');
  return timingSafeEqual(scryptSync(password, salt, 32), Buffer.from(hash, 'hex'));
}

function readCookie(header, name) {
  for (const part of String(header || '').split(';')) {
    const at = part.indexOf('=');
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return '';
}

export function createAuth({ users, sessionSecret, production }) {
  // A password change must end the sessions opened with the old one.
  const sign = (body, hash) => createHmac('sha256', sessionSecret).update(`${body}.${hash}`).digest('base64url');
  const decoy = hashPassword(randomBytes(12).toString('hex'));
  // Without accounts, a laptop in development is open and a production server is shut.
  const localUser = !production && !users.length ? { name: 'local', role: 'admin' } : null;

  function login(name, password) {
    const user = users.find((item) => item.name === name);
    const ok = passwordMatches(password, user?.hash || decoy);
    return user && ok ? { name: user.name, role: user.role } : null;
  }

  function issue(user, now = Date.now()) {
    const body = Buffer.from(JSON.stringify({ u: user.name, e: now + LIFETIME_MS })).toString('base64url');
    return `${body}.${sign(body, users.find((item) => item.name === user.name).hash)}`;
  }

  function verify(token, now = Date.now()) {
    const [body, signature] = String(token).split('.');
    if (!body || !signature) return null;
    let data;
    try {
      data = JSON.parse(Buffer.from(body, 'base64url').toString());
    } catch {
      return null;
    }
    const user = users.find((item) => item.name === data?.u);
    if (!user || !(data.e > now)) return null;
    const expected = Buffer.from(sign(body, user.hash));
    const given = Buffer.from(signature);
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
    return { name: user.name, role: user.role };
  }

  const cookieOptions = { httpOnly: true, sameSite: 'strict', secure: production, path: '/' };
  return {
    configured: users.length > 0,
    localUser,
    login,
    issue,
    verify,
    setCookie: (res, user) => res.cookie(COOKIE, issue(user), { ...cookieOptions, maxAge: LIFETIME_MS }),
    clearCookie: (res) => res.clearCookie(COOKIE, cookieOptions),
    identify(req, res, next) {
      req.user = localUser || verify(readCookie(req.headers.cookie, COOKIE));
      next();
    },
    need: (role) => (req, res, next) => {
      if (!req.user) return res.status(401).json({ error: 'Sign in to continue' });
      if (RANK[req.user.role] < RANK[role]) return res.status(403).json({ error: `This needs ${role} access` });
      next();
    }
  };
}
