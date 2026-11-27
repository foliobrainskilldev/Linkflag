'use strict';

const net = require('net');
const {
  RESERVED_SUBDOMAINS,
  REDIRECT_TYPES,
  DANGEROUS_PROTOCOLS
} = require('./constants');
const { isPrivateOrReservedIp } = require('./utils');

/**
 * Valida o nome de utilizador: 3 a 30 caracteres, minúsculas, números e hífen, sem espaços.
 */
function validateUsername(username) {
  if (typeof username !== 'string') {
    return { valid: false, error: 'Nome de utilizador é obrigatório.' };
  }
  const value = username.trim();
  if (value !== value.toLowerCase()) {
    return { valid: false, error: 'O nome de utilizador deve conter apenas letras minúsculas.' };
  }
  if (/\s/.test(value)) {
    return { valid: false, error: 'O nome de utilizador não pode conter espaços.' };
  }
  if (value.length < 3 || value.length > 30) {
    return { valid: false, error: 'O nome de utilizador deve ter entre 3 e 30 caracteres.' };
  }
  if (!/^[a-z0-9-]+$/.test(value)) {
    return { valid: false, error: 'Use apenas letras minúsculas, números e hífen.' };
  }
  if (value.startsWith('-') || value.endsWith('-')) {
    return { valid: false, error: 'O nome de utilizador não pode começar nem terminar com hífen.' };
  }
  if (value.includes('--')) {
    return { valid: false, error: 'O nome de utilizador não pode conter dois hífens seguidos.' };
  }
  return { valid: true, value };
}

/**
 * Valida a senha (mínimo 8 caracteres, máximo 128).
 */
function validatePassword(password) {
  if (typeof password !== 'string' || password.length < 8) {
    return { valid: false, error: 'A senha deve ter pelo menos 8 caracteres.' };
  }
  if (password.length > 128) {
    return { valid: false, error: 'A senha excede o limite de 128 caracteres.' };
  }
  return { valid: true, value: password };
}

/**
 * Valida o subdomínio (slug):
 * - Apenas letras minúsculas, números e hífen
 * - 3 a 63 caracteres
 * - Não pode começar nem terminar com hífen
 * - Não pode conter dois hífens seguidos
 * - Não pode conter espaços nem pontos (ex.: não permitir digitar ".go.seudominio.com")
 * - Não pode ser igual a um subdomínio reservado (incluindo "go")
 */
function validateSubdomain(slug) {
  if (typeof slug !== 'string') {
    return { valid: false, error: 'O nome do subdomínio é obrigatório.' };
  }

  const value = slug.trim().toLowerCase();

  if (/\s/.test(value)) {
    return { valid: false, error: 'O subdomínio não pode conter espaços.' };
  }
  if (value.includes('.')) {
    return { valid: false, error: 'Digite apenas o nome do link (sem pontos ou domínio).' };
  }
  if (value.length < 3 || value.length > 63) {
    return { valid: false, error: 'O subdomínio deve ter entre 3 e 63 caracteres.' };
  }
  if (!/^[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])?$/.test(value)) {
    return { valid: false, error: 'Use apenas letras minúsculas, números e hífen (sem começar ou terminar com hífen).' };
  }
  if (value.includes('--')) {
    return { valid: false, error: 'O subdomínio não pode conter dois hífens seguidos.' };
  }
  if (RESERVED_SUBDOMAINS.includes(value)) {
    return { valid: false, error: `O subdomínio "${value}" é reservado pelo sistema.` };
  }

  return { valid: true, value };
}

/**
 * Valida o URL de destino (http/https, sem protocolos perigosos, sem IPs privados e sem loop).
 */
function validateDestinationUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return { valid: false, error: 'O URL de destino é obrigatório.' };
  }

  const value = rawUrl.trim();
  const lower = value.toLowerCase();

  for (const proto of DANGEROUS_PROTOCOLS) {
    if (lower.startsWith(proto)) {
      return { valid: false, error: `Protocolo não permitido (${proto}). Use apenas http:// ou https://.` };
    }
  }

  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    return { valid: false, error: 'O URL informado é inválido. Inclua http:// ou https://.' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { valid: false, error: 'Apenas URLs com http:// ou https:// são permitidos.' };
  }

  const hostname = parsed.hostname.toLowerCase();

  if (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal')
  ) {
    return { valid: false, error: 'Endereços locais não são permitidos como destino.' };
  }

  const cleanHost = hostname.replace(/^\[\vert{}\]$/g, '');
  if (net.isIP(cleanHost) && isPrivateOrReservedIp(cleanHost)) {
    return { valid: false, error: 'Endereços IP privados ou reservados não são permitidos como destino.' };
  }

  // Evita loop apontando para *.go.seudominio.com (mas permite links para o domínio raiz se necessário)
  const baseDomain = (process.env.BASE_DOMAIN || '').toLowerCase();
  if (baseDomain && (hostname === baseDomain || hostname.endsWith(`.${baseDomain}`))) {
    return { valid: false, error: 'Não é permitido apontar o destino para o próprio subdomínio do encurtador.' };
  }

  if (value.length > 2048) {
    return { valid: false, error: 'O URL de destino excede o limite de 2048 caracteres.' };
  }

  return { valid: true, value: parsed.toString() };
}

function validateRedirectType(type) {
  const num = Number(type || 302);
  if (!REDIRECT_TYPES.includes(num)) {
    return { valid: false, error: 'Tipo de redirecionamento inválido. Escolha 301, 302 ou 307.' };
  }
  return { valid: true, value: num };
}

function validateExpiresAt(expiresAt) {
  if (!expiresAt) {
    return { valid: true, value: null };
  }
  const date = new Date(expiresAt);
  if (Number.isNaN(date.getTime())) {
    return { valid: false, error: 'Data de expiração inválida.' };
  }
  if (date.getTime() <= Date.now()) {
    return { valid: false, error: 'A data de expiração deve estar no futuro.' };
  }
  return { valid: true, value: date };
}

function sanitizeObject(obj) {
  if (!obj || typeof obj !== 'object') return obj;
  if (Array.isArray(obj)) return obj.map(sanitizeObject);

  const clean = {};
  for (const [key, val] of Object.entries(obj)) {
    if (key.startsWith('$') || key.includes('.')) {
      continue;
    }
    clean[key] = typeof val === 'object' && val !== null ? sanitizeObject(val) : val;
  }
  return clean;
}

module.exports = {
  validateUsername,
  validatePassword,
  validateSubdomain,
  validateDestinationUrl,
  validateRedirectType,
  validateExpiresAt,
  sanitizeObject
};
