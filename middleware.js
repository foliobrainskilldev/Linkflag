'use strict';

const crypto = require('crypto');
const rateLimit = require('express-rate-limit');
const { SESSION_COOKIE_NAME, CSRF_COOKIE_NAME, verifySessionToken } = require('./auth');
const { sanitizeObject } = require('./validators');
const { getClientIp, logger } = require('./utils');

/**
 * Sanitiza req.body e req.query contra operadores de NoSQL injection.
 */
function sanitizeInputMiddleware(req, res, next) {
  if (req.body && typeof req.body === 'object') {
    req.body = sanitizeObject(req.body);
  }
  if (req.query && typeof req.query === 'object') {
    req.query = sanitizeObject(req.query);
  }
  next();
}

/**
 * Lê a sessão do cookie httpOnly e anexa req.user se válida (não bloqueia a rota).
 */
function attachSession(req, res, next) {
  const token = req.cookies && req.cookies[SESSION_COOKIE_NAME];
  req.user = token ? verifySessionToken(token) : null;
  next();
}

/**
 * Exige utilizador autenticado para rotas da API e páginas protegidas.
 */
function requireAuth(req, res, next) {
  if (!req.user) {
    if (req.path.startsWith('/api/')) {
      return res.status(401).json({ error: 'Sessão expirada ou não autenticado.' });
    }
    return res.redirect('/login');
  }
  next();
}

/**
 * Exige perfil de administrador.
 */
function requireAdmin(req, res, next) {
  if (!req.user) {
    return res.status(401).json({ error: 'Não autenticado.' });
  }
  if (req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Acesso restrito a administradores.' });
  }
  next();
}

/**
 * Proteção CSRF (Double Submit Cookie) para métodos que alteram estado (POST, PUT, PATCH, DELETE).
 */
function requireCsrf(req, res, next) {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return next();
  }

  const cookieToken = req.cookies && req.cookies[CSRF_COOKIE_NAME];
  const headerToken = req.headers['x-csrf-token'];

  if (!cookieToken || !headerToken || typeof headerToken !== 'string') {
    return res.status(403).json({ error: 'Token CSRF ausente ou inválido.' });
  }

  const a = Buffer.from(cookieToken);
  const b = Buffer.from(headerToken);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return res.status(403).json({ error: 'Falha na verificação CSRF.' });
  }

  next();
}

/**
 * Rate limit rigoroso para login e cadastro (proteção contra brute force).
 */
const authRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutos
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => getClientIp(req) || 'unknown',
  message: { error: 'Muitas tentativas. Aguarde alguns minutos antes de tentar novamente.' }
});

/**
 * Rate limit para criação e edição de links.
 */
const linkWriteRateLimiter = rateLimit({
  windowMs: 10 * 60 * 1000, // 10 minutos
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => (req.user && req.user.uid) || getClientIp(req) || 'unknown',
  message: { error: 'Limite de operações atingido. Tente novamente em instantes.' }
});

/**
 * Tratamento global de erros sem expor stack traces ao cliente.
 */
function errorHandler(err, req, res, next) {
  logger.error(
    {
      err: err.message,
      code: err.code,
      path: req.originalUrl,
      method: req.method
    },
    'Erro não tratado na requisição'
  );

  if (res.headersSent) {
    return next(err);
  }

  const status = err.statusCode || err.status || 500;
  const message =
    status >= 500
      ? 'Ocorreu um erro interno no servidor. Tente novamente mais tarde.'
      : err.message || 'Requisição inválida.';

  if (req.originalUrl.startsWith('/api/')) {
    return res.status(status).json({ error: message });
  }

  return res.status(status).send(message);
}

module.exports = {
  sanitizeInputMiddleware,
  attachSession,
  requireAuth,
  requireAdmin,
  requireCsrf,
  authRateLimiter,
  linkWriteRateLimiter,
  errorHandler
};
