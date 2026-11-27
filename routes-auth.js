'use strict';

const express = require('express');
const { User, Link, ClickEvent, BotRule } = require('./models');
const { hashPassword, verifyPassword, setAuthCookies, clearAuthCookies } = require('./auth');
const { validateUsername, validatePassword } = require('./validators');
const { requireAuth, requireAdmin, requireCsrf, authRateLimiter } = require('./middleware');

const router = express.Router();

const MAX_FAILED_ATTEMPTS = 5;
const LOCK_TIME_MS = 15 * 60 * 1000; // 15 minutos

/**
 * POST /api/auth/register
 * Cadastro simples exigindo apenas nome de utilizador e senha.
 */
router.post('/register', authRateLimiter, async (req, res, next) => {
  try {
    const userCheck = validateUsername(req.body.username);
    if (!userCheck.valid) {
      return res.status(400).json({ error: userCheck.error });
    }

    const passCheck = validatePassword(req.body.password);
    if (!passCheck.valid) {
      return res.status(400).json({ error: passCheck.error });
    }

    const existing = await User.exists({ username: userCheck.value });
    if (existing) {
      return res.status(409).json({ error: 'Este nome de utilizador já está em uso.' });
    }

    const passwordHash = await hashPassword(passCheck.value);
    const user = await User.create({
      username: userCheck.value,
      passwordHash,
      role: 'user'
    });

    const csrfToken = setAuthCookies(res, user);

    return res.status(201).json({
      user: {
        id: user._id,
        username: user.username,
        role: user.role
      },
      csrfToken
    });
  } catch (err) {
    if (err && err.code === 11000) {
      return res.status(409).json({ error: 'Este nome de utilizador já está em uso.' });
    }
    return next(err);
  }
});

/**
 * POST /api/auth/login
 * Autenticação com proteção contra brute force (bloqueio temporário após falhas).
 */
router.post('/login', authRateLimiter, async (req, res, next) => {
  try {
    const username = String(req.body.username || '').trim().toLowerCase();
    const password = String(req.body.password || '');

    if (!username || !password) {
      return res.status(400).json({ error: 'Informe o nome de utilizador e a senha.' });
    }

    const user = await User.findOne({ username });
    if (!user) {
      return res.status(401).json({ error: 'Credenciais inválidas.' });
    }

    if (user.lockUntil && user.lockUntil.getTime() > Date.now()) {
      const remainingMin = Math.ceil((user.lockUntil.getTime() - Date.now()) / 60000);
      return res.status(423).json({
        error: `Conta temporariamente bloqueada por segurança. Tente novamente em ${remainingMin} minuto(s).`
      });
    }

    const valid = await verifyPassword(password, user.passwordHash);
    if (!valid) {
      user.failedLoginAttempts = (user.failedLoginAttempts || 0) + 1;
      if (user.failedLoginAttempts >= MAX_FAILED_ATTEMPTS) {
        user.lockUntil = new Date(Date.now() + LOCK_TIME_MS);
        user.failedLoginAttempts = 0;
      }
      await user.save();
      return res.status(401).json({ error: 'Credenciais inválidas.' });
    }

    if (user.failedLoginAttempts > 0 || user.lockUntil) {
      user.failedLoginAttempts = 0;
      user.lockUntil = null;
      await user.save();
    }

    const csrfToken = setAuthCookies(res, user);

    return res.json({
      user: {
        id: user._id,
        username: user.username,
        role: user.role
      },
      csrfToken
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /api/auth/logout
 */
router.post('/logout', requireAuth, requireCsrf, (req, res) => {
  clearAuthCookies(res);
  return res.json({ ok: true });
});

/**
 * GET /api/auth/me
 * Retorna a sessão atual e metadados públicos de configuração.
 */
router.get('/me', requireAuth, (req, res) => {
  return res.json({
    user: {
      id: req.user.uid,
      username: req.user.username,
      role: req.user.role
    },
    config: {
      baseDomain: process.env.BASE_DOMAIN || 'dominio.com',
      publicProtocol: process.env.PUBLIC_PROTOCOL || 'https',
      retentionDays: Number(process.env.CLICK_EVENTS_TTL_DAYS || 180)
    }
  });
});

// ============================================================================
// ÁREA ADMINISTRATIVA (restrita a role === 'admin')
// ============================================================================

/**
 * GET /api/auth/admin/overview
 * Estatísticas globais da plataforma para administradores.
 */
router.get('/admin/overview', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const [totalUsers, totalLinks, totalHumanClicks, totalBotClicks, customBotRules] = await Promise.all([
      User.countDocuments(),
      Link.countDocuments(),
      ClickEvent.countDocuments({ isBot: false }),
      ClickEvent.countDocuments({ isBot: true }),
      BotRule.find().sort({ createdAt: -1 }).lean()
    ]);

    return res.json({
      totalUsers,
      totalLinks,
      totalHumanClicks,
      totalBotClicks,
      customBotRules
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /api/auth/admin/bot-rules
 * Permite adicionar novas assinaturas de bots dinamicamente no MongoDB.
 */
router.post('/admin/bot-rules', requireAuth, requireAdmin, requireCsrf, async (req, res, next) => {
  try {
    const pattern = String(req.body.pattern || '').trim().toLowerCase();
    const category = String(req.body.category || 'crawler').trim();
    if (pattern.length < 2 || pattern.length > 80) {
      return res.status(400).json({ error: 'O padrão do bot deve ter entre 2 e 80 caracteres.' });
    }

    const rule = await BotRule.create({ pattern, category, isActive: true });
    return res.status(201).json({ rule });
  } catch (err) {
    if (err && err.code === 11000) {
      return res.status(409).json({ error: 'Esta assinatura de bot já está registada.' });
    }
    return next(err);
  }
});

module.exports = router;
