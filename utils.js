'use strict';

const crypto = require('crypto');
const net = require('net');
const pino = require('pino');
const {
  COUNTRY_NAMES_PT,
  ICONIFY_ICONS,
  SOCIAL_DOMAINS,
  SEARCH_DOMAINS,
  EMAIL_DOMAINS
} = require('./constants');

const logger = pino({
  level: process.env.LOG_LEVEL || (process.env.NODE_ENV === 'production' ? 'info' : 'debug'),
  redact: {
    paths: [
      'req.headers.authorization',
      'req.headers.cookie',
      'password',
      'passwordHash',
      'token',
      'secret'
    ],
    censor: '[REDACTADO]'
  },
  base: { service: 'linkflag' }
});

/**
 * Gera um hash HMAC-SHA256 salgado e irreversível para anonimização de IP ou User-Agent.
 * Usa IP_HASH_SECRET (com fallback para IP_HASH_SALT por retrocompatibilidade).
 */
function hashSensitiveValue(value, extraSalt = '') {
  if (!value) return '';
  const salt =
    process.env.IP_HASH_SECRET ||
    process.env.IP_HASH_SALT ||
    'linkflag_default_dev_salt_change_me';
  return crypto
    .createHmac('sha256', `${salt}:${extraSalt}`)
    .update(String(value))
    .digest('hex');
}

/**
 * Gera um token aleatório criptograficamente seguro em formato hexadecimal.
 */
function generateRandomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('hex');
}

/**
 * Extrai o endereço IP real do cliente considerando Cloudflare e proxies reversos confiáveis.
 */
function getClientIp(req) {
  const cfIp = req.headers['cf-connecting-ip'];
  const realIp = req.headers['x-real-ip'];
  const forwarded = req.headers['x-forwarded-for'];

  let rawIp = '';
  if (typeof cfIp === 'string' && cfIp.trim()) {
    rawIp = cfIp.trim();
  } else if (typeof forwarded === 'string' && forwarded.trim()) {
    rawIp = forwarded.split(',')[0].trim();
  } else if (typeof realIp === 'string' && realIp.trim()) {
    rawIp = realIp.trim();
  } else {
    rawIp = req.ip || (req.socket && req.socket.remoteAddress) || '';
  }

  if (rawIp.startsWith('::ffff:')) {
    rawIp = rawIp.slice(7);
  }
  return rawIp;
}

/**
 * Extrai o slug do hostname com base em BASE_DOMAIN (ex.: go.seudominio.com).
 * Exemplo: "minhaloja.go.seudominio.com" -> "minhaloja"
 * Retorna null se o hostname não terminar em ".<BASE_DOMAIN>" ou se contiver pontos no slug.
 */
function extractSubdomain(rawHost, baseDomain = process.env.BASE_DOMAIN || 'go.seudominio.com') {
  if (!rawHost || !baseDomain) return null;

  const host = String(rawHost).toLowerCase().split(':')[0].trim();
  const cleanBase = String(baseDomain).toLowerCase().split(':')[0].trim();

  if (!host || !host.endsWith(`.${cleanBase}`)) {
    return null;
  }

  const slug = host.slice(0, -(`.${cleanBase}`).length);
  if (!/^[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])?$/.test(slug) || slug.includes('--')) {
    return null;
  }

  return slug;
}

/**
 * Verifica se um endereço IP pertence a faixas privadas, loopback ou reservadas (proteção anti-SSRF).
 */
function isPrivateOrReservedIp(ip) {
  if (!ip) return true;
  const cleanIp = ip.replace(/^\[\vert{}\]$/g, '').toLowerCase();
  const version = net.isIP(cleanIp);

  if (version === 4) {
    const parts = cleanIp.split('.').map(Number);
    const [a, b] = parts;
    if (a === 10) return true;
    if (a === 127) return true;
    if (a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }

  if (version === 6) {
    if (cleanIp === '::1' || cleanIp === '::') return true;
    if (cleanIp.startsWith('fc') || cleanIp.startsWith('fd')) return true;
    if (
      cleanIp.startsWith('fe8') ||
      cleanIp.startsWith('fe9') ||
      cleanIp.startsWith('fea') ||
      cleanIp.startsWith('feb')
    ) {
      return true;
    }
    if (cleanIp.startsWith('::ffff:')) {
      return isPrivateOrReservedIp(cleanIp.slice(7));
    }
    return false;
  }

  return false;
}

/**
 * Escapa caracteres especiais para evitar XSS em respostas HTML geradas no servidor.
 */
function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Escapa campos para exportação CSV e neutraliza injeção de fórmulas.
 */
function escapeCsvField(value) {
  if (value === null || value === undefined) return '""';
  let str = String(value);
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  return `"${str.replace(/"/g, '""')}"`;
}

/**
 * Retorna código ISO, nome em português e identificador de ícone Iconify para o país.
 */
function getCountryInfo(isoCode) {
  const code = typeof isoCode === 'string' ? isoCode.trim().toUpperCase() : '';
  if (!code || code === 'XX' || code === 'T1' || !/^[A-Z]{2}$/.test(code)) {
    return {
      code: 'ZZ',
      name: 'Desconhecido',
      flagIcon: ICONIFY_ICONS.UNKNOWN_COUNTRY
    };
  }

  return {
    code,
    name: COUNTRY_NAMES_PT[code] || code,
    flagIcon: `${ICONIFY_ICONS.FLAG_PREFIX}${code.toLowerCase()}`
  };
}

/**
 * Extrai o domínio limpo de um URL de referrer.
 */
function extractReferrerDomain(referrer) {
  if (!referrer || typeof referrer !== 'string') return 'direct';
  try {
    const parsed = new URL(referrer);
    return parsed.hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return 'direct';
  }
}

/**
 * Classifica o canal de tráfego com base em parâmetros de query e referrer.
 */
function classifyChannel(referrer, query = {}) {
  const src = String(query.src || query.utm_medium || query.utm_source || '').toLowerCase();
  if (src === 'qr' || src === 'qrcode' || src === 'qr_code') {
    return 'qr_code';
  }
  if (src === 'email' || src === 'newsletter') {
    return 'email';
  }

  const domain = extractReferrerDomain(referrer);
  if (!referrer || domain === 'direct') {
    return 'direct';
  }

  if (SOCIAL_DOMAINS.some((d) => domain === d || domain.endsWith(`.${d}`))) {
    return 'social';
  }
  if (SEARCH_DOMAINS.some((d) => domain.includes(d))) {
    return 'search';
  }
  if (EMAIL_DOMAINS.some((d) => domain.includes(d))) {
    return 'email';
  }

  return 'other';
}

/**
 * Formata uma data no formato YYYY-MM-DD em UTC.
 */
function formatDateUTC(date = new Date()) {
  const d = new Date(date);
  return d.toISOString().slice(0, 10);
}

/**
 * Constrói o URL completo do subdomínio encurtado usando sempre BASE_DOMAIN.
 * Exemplo: https://minhaloja.go.seudominio.com
 */
function buildShortUrl(slug) {
  const protocol = process.env.PUBLIC_PROTOCOL || 'https';
  const baseDomain = (process.env.BASE_DOMAIN || 'go.seudominio.com').toLowerCase();
  return `${protocol}://${slug}.${baseDomain}`;
}

module.exports = {
  logger,
  hashSensitiveValue,
  generateRandomToken,
  getClientIp,
  extractSubdomain,
  isPrivateOrReservedIp,
  escapeHtml,
  escapeCsvField,
  getCountryInfo,
  extractReferrerDomain,
  classifyChannel,
  formatDateUTC,
  buildShortUrl
};
