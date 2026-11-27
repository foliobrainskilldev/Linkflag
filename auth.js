'use strict';

const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { generateRandomToken } = require('./utils');

const SESSION_COOKIE_NAME = 'lf_session';
const CSRF_COOKIE_NAME = 'lf_csrf';
const BCRYPT_ROUNDS = 12;

function getSessionSecret() {
  return process.env.SESSION_SECRET || 'linkflag_dev_session_secret_troque_em_producao';
}

function getSessionTtlMs() {
  const days = Number(process.env.SESSION_TTL_DAYS || 7);
  return Math.max(1, days) * 24 * 60 * 60 * 1000;
}

/**
 * Resolve opções seguras de cookie de acordo com o host e protocolo reais da requisição.
 * Evita que o navegador rejeite o cookie por divergência de COOKIE_DOMAIN ou HTTP/HTTPS.
 */
function resolveCookieOptions(req) {
  const forwardedProto = String((req && req.headers && req.headers['x-forwarded-proto']) || '').toLowerCase();
  const isSecure = req
    ? Boolean(req.secure || forwardedProto.includes('https'))
    : process.env.NODE_ENV === 'production';

  const configuredDomain = (process.env.COOKIE_DOMAIN || '').trim().toLowerCase().replace(/^\./, '');
  const currentHost = req
    ? String(req.hostname || (req.headers.host || '').split(':')[0]).toLowerCase()
    : '';

  // Só aplica COOKIE_DOMAIN se o hostname atual pertencer a esse domínio
  let domain;
  if (
    configuredDomain &&
    currentHost &&
    (currentHost === configuredDomain || currentHost.endsWith(`.${configuredDomain}`))
  ) {
    domain = configuredDomain;
  }

  return {
    secure: isSecure,
    sameSite: 'lax',
    path: '/',
    ...(domain ? { domain } : {})
  };
}

/**
 * Gera hash seguro da senha com bcrypt.
 */
async function hashPassword(plainPassword) {
  return bcrypt.hash(plainPassword, BCRYPT_ROUNDS);
}

/**
 * Compara senha em texto puro com o hash armazenado.
 */
async function verifyPassword(plainPassword, passwordHash) {
  if (!plainPassword || !passwordHash) return false;
  return bcrypt.compare(plainPassword, passwordHash);
}

/**
 * Assina um token de sessão HMAC-SHA256.
 */
function signSessionToken(payload) {
  const data = {
    uid: String(payload.uid),
    username: String(payload.username),
    role: payload.role || 'user',
    exp: Date.now() + getSessionTtlMs()
  };

  const encoded = Buffer.from(JSON.stringify(data), 'utf8').toString('base64url');
  const signature = crypto
    .createHmac('sha256', getSessionSecret())
    .update(encoded)
    .digest('base64url');

  return `${encoded}.${signature}`;
}

/**
 * Verifica e decodifica o token de sessão usando comparação em tempo constante.
 */
function verifySessionToken(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;

  const [encoded, signature] = parts;
  const expectedSig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(encoded)
    .digest('base64url');

  const sigBuf = Buffer.from(signature);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (!parsed || !parsed.uid || !parsed.exp || Date.now() > parsed.exp) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Define os cookies de sessão (httpOnly) e CSRF.
 */
function setAuthCookies(res, user, req = null) {
  const maxAge = getSessionTtlMs();
  const baseOpts = resolveCookieOptions(req);

  const sessionToken = signSessionToken({
    uid: user._id,
    username: user.username,
    role: user.role
  });

  const csrfToken = generateRandomToken(24);

  res.cookie(SESSION_COOKIE_NAME, sessionToken, {
    ...baseOpts,
    httpOnly: true,
    maxAge
  });

  res.cookie(CSRF_COOKIE_NAME, csrfToken, {
    ...baseOpts,
    httpOnly: false,
    maxAge
  });

  return csrfToken;
}

/**
 * Remove os cookies de sessão e CSRF no logout.
 */
function clearAuthCookies(res, req = null) {
  const baseOpts = resolveCookieOptions(req);

  res.clearCookie(SESSION_COOKIE_NAME, { ...baseOpts, httpOnly: true });
  res.clearCookie(CSRF_COOKIE_NAME, { ...baseOpts, httpOnly: false });
}

module.exports = {
  SESSION_COOKIE_NAME,
  CSRF_COOKIE_NAME,
  hashPassword,
  verifyPassword,
  signSessionToken,
  verifySessionToken,
  setAuthCookies,
  clearAuthCookies
};
