'use strict';

const express = require('express');
const mongoose = require('mongoose');
const QRCode = require('qrcode');
const { Link, ClickEvent } = require('./models');
const {
  computeLinkStatus,
  invalidateLinkCache,
  checkSlugAvailability,
  createLink
} = require('./linkService');
const { hashPassword } = require('./auth');
const {
  validateSubdomain,
  validateDestinationUrl,
  validateRedirectType,
  validateExpiresAt
} = require('./validators');
const { requireAuth, requireCsrf, linkWriteRateLimiter } = require('./middleware');
const { buildShortUrl } = require('./utils');

const router = express.Router();

// Todas as rotas de gestão de links exigem autenticação
router.use(requireAuth);

/**
 * GET /api/links/check-slug?slug=minhaloja
 * Verifica disponibilidade de subdomínio em tempo real.
 */
router.get('/check-slug', async (req, res, next) => {
  try {
    const result = await checkSlugAvailability(req.query.slug);
    return res.json(result);
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /api/links
 * Lista paginada dos links do utilizador autenticado com contagem de cliques humanos.
 */
router.get('/', async (req, res, next) => {
  try {
    const page = Math.max(1, Number(req.query.page || 1));
    const limit = Math.min(50, Math.max(1, Number(req.query.limit || 20)));
    const search = String(req.query.q || '').trim().toLowerCase();
    const statusFilter = String(req.query.status || 'all').toLowerCase();

    const query = { userId: req.user.uid };
    if (search) {
      query.$or = [
        { slug: { $regex: search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' } },
        { title: { $regex: search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' } },
        { destinationUrl: { $regex: search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' } }
      ];
    }

    const now = new Date();
    if (statusFilter === 'active') {
      query.isActive = true;
      query.$and = [{ $or: [{ expiresAt: null }, { expiresAt: { $gt: now } }] }];
    } else if (statusFilter === 'paused') {
      query.isActive = false;
    } else if (statusFilter === 'expired') {
      query.expiresAt = { $lte: now };
    }

    const [links, total] = await Promise.all([
      Link.find(query)
        .select('-linkPasswordHash')
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      Link.countDocuments(query)
    ]);

    // Agrega cliques humanos e bots por link
    const linkIds = links.map((l) => l._id);
    const stats = linkIds.length
      ? await ClickEvent.aggregate([
          { $match: { linkId: { $in: linkIds } } },
          {
            $group: {
              _id: '$linkId',
              humanClicks: { $sum: { $cond: [{ $eq: ['$isBot', false] }, 1, 0] } },
              botClicks: { $sum: { $cond: [{ $eq: ['$isBot', true] }, 1, 0] } }
            }
          }
        ])
      : [];

    const statsMap = new Map(stats.map((s) => [String(s._id), s]));

    const items = links.map((link) => {
      const s = statsMap.get(String(link._id)) || { humanClicks: 0, botClicks: 0 };
      return {
        ...link,
        shortUrl: buildShortUrl(link.slug),
        status: computeLinkStatus(link),
        humanClicks: s.humanClicks,
        botClicks: s.botClicks
      };
    });

    return res.json({
      items,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit))
      }
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /api/links
 * Cria um novo link encurtado por subdomínio.
 */
router.post('/', requireCsrf, linkWriteRateLimiter, async (req, res, next) => {
  try {
    const link = await createLink(req.user.uid, req.body);
    delete link.linkPasswordHash;
    return res.status(201).json({
      link: {
        ...link,
        shortUrl: buildShortUrl(link.slug),
        status: computeLinkStatus(link)
      }
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /api/links/:id
 * Obtém os detalhes de um link pertencente ao utilizador autenticado.
 */
router.get('/:id', async (req, res, next) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ error: 'ID de link inválido.' });
    }

    const link = await Link.findOne({ _id: req.params.id, userId: req.user.uid })
      .select('-linkPasswordHash')
      .lean();

    if (!link) {
      return res.status(404).json({ error: 'Link não encontrado.' });
    }

    return res.json({
      link: {
        ...link,
        shortUrl: buildShortUrl(link.slug),
        status: computeLinkStatus(link)
      }
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * PATCH /api/links/:id
 * Edita propriedades do link. Alteração do subdomínio exige confirmação explícita.
 */
router.patch('/:id', requireCsrf, linkWriteRateLimiter, async (req, res, next) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ error: 'ID de link inválido.' });
    }

    const link = await Link.findOne({ _id: req.params.id, userId: req.user.uid });
    if (!link) {
      return res.status(404).json({ error: 'Link não encontrado.' });
    }

    const oldSlug = link.slug;

    if (req.body.destinationUrl !== undefined) {
      const urlCheck = validateDestinationUrl(req.body.destinationUrl);
      if (!urlCheck.valid) return res.status(400).json({ error: urlCheck.error });
      link.destinationUrl = urlCheck.value;
    }

    if (req.body.title !== undefined) {
      link.title = String(req.body.title || '').trim().slice(0, 140);
    }

    if (req.body.socialDescription !== undefined) {
      link.socialDescription = String(req.body.socialDescription || '').trim().slice(0, 300);
    }

    if (req.body.socialImageUrl !== undefined) {
      const rawImg = String(req.body.socialImageUrl || '').trim();
      if (rawImg) {
        const imgCheck = validateDestinationUrl(rawImg);
        if (!imgCheck.valid) return res.status(400).json({ error: 'URL da imagem social inválido.' });
        link.socialImageUrl = imgCheck.value;
      } else {
        link.socialImageUrl = '';
      }
    }

    if (req.body.redirectType !== undefined) {
      const rtCheck = validateRedirectType(req.body.redirectType);
      if (!rtCheck.valid) return res.status(400).json({ error: rtCheck.error });
      link.redirectType = rtCheck.value;
    }

    if (req.body.isActive !== undefined) {
      link.isActive = Boolean(req.body.isActive);
    }

    if (req.body.expiresAt !== undefined) {
      const expCheck = validateExpiresAt(req.body.expiresAt);
      if (!expCheck.valid) return res.status(400).json({ error: expCheck.error });
      link.expiresAt = expCheck.value;
    }

    if (req.body.passwordProtected !== undefined) {
      link.passwordProtected = Boolean(req.body.passwordProtected);
      if (!link.passwordProtected) {
        link.linkPasswordHash = null;
      } else if (req.body.linkPassword) {
        if (String(req.body.linkPassword).length < 4) {
          return res.status(400).json({ error: 'A senha do link deve ter pelo menos 4 caracteres.' });
        }
        link.linkPasswordHash = await hashPassword(String(req.body.linkPassword));
      } else if (!link.linkPasswordHash) {
        return res.status(400).json({ error: 'Informe uma senha para ativar a proteção.' });
      }
    }

    // Alteração de subdomínio só é permitida mediante confirmação explícita
    if (req.body.slug !== undefined && req.body.slug !== link.slug) {
      if (!req.body.confirmSlugChange) {
        return res.status(400).json({
          error: 'Alterar o subdomínio quebra links já partilhados. Envie confirmação explícita.'
        });
      }
      const slugCheck = validateSubdomain(req.body.slug);
      if (!slugCheck.valid) return res.status(400).json({ error: slugCheck.error });

      const baseDomain = (process.env.BASE_DOMAIN || 'dominio.com').toLowerCase();
      link.slug = slugCheck.value;
      link.fullSubdomain = `${slugCheck.value}.${baseDomain}`;
    }

    await link.save();
    await invalidateLinkCache(oldSlug);
    if (link.slug !== oldSlug) {
      await invalidateLinkCache(link.slug);
    }

    const obj = link.toObject();
    delete obj.linkPasswordHash;

    return res.json({
      link: {
        ...obj,
        shortUrl: buildShortUrl(obj.slug),
        status: computeLinkStatus(obj)
      }
    });
  } catch (err) {
    if (err && err.code === 11000) {
      return res.status(409).json({ error: 'Este subdomínio já está em uso.' });
    }
    return next(err);
  }
});

/**
 * POST /api/links/:id/duplicate
 * Duplica um link existente gerando um novo subdomínio único.
 */
router.post('/:id/duplicate', requireCsrf, linkWriteRateLimiter, async (req, res, next) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ error: 'ID de link inválido.' });
    }

    const original = await Link.findOne({ _id: req.params.id, userId: req.user.uid }).lean();
    if (!original) {
      return res.status(404).json({ error: 'Link não encontrado.' });
    }

    const suffix = Math.random().toString(36).slice(2, 6);
    const baseSlug = original.slug.slice(0, 54).replace(/-+$/, '');
    const newSlug = req.body.slug ? String(req.body.slug) : `${baseSlug}-${suffix}`;

    const duplicated = await createLink(req.user.uid, {
      slug: newSlug,
      destinationUrl: original.destinationUrl,
      title: original.title ? `${original.title} (Cópia)` : '',
      socialDescription: original.socialDescription,
      socialImageUrl: original.socialImageUrl,
      redirectType: original.redirectType,
      expiresAt: original.expiresAt && new Date(original.expiresAt) > new Date() ? original.expiresAt : null,
      passwordProtected: false
    });

    delete duplicated.linkPasswordHash;

    return res.status(201).json({
      link: {
        ...duplicated,
        shortUrl: buildShortUrl(duplicated.slug),
        status: computeLinkStatus(duplicated)
      }
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * DELETE /api/links/:id
 * Remove o link e invalida o cache imediatamente.
 */
router.delete('/:id', requireCsrf, linkWriteRateLimiter, async (req, res, next) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ error: 'ID de link inválido.' });
    }

    const deleted = await Link.findOneAndDelete({ _id: req.params.id, userId: req.user.uid }).lean();
    if (!deleted) {
      return res.status(404).json({ error: 'Link não encontrado.' });
    }

    await invalidateLinkCache(deleted.slug);
    return res.json({ ok: true });
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /api/links/:id/qrcode
 * Gera QR Code em SVG para o subdomínio do link com parâmetro ?src=qr para rastreio do canal.
 */
router.get('/:id/qrcode', async (req, res, next) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ error: 'ID de link inválido.' });
    }

    const link = await Link.findOne({ _id: req.params.id, userId: req.user.uid }).lean();
    if (!link) {
      return res.status(404).json({ error: 'Link não encontrado.' });
    }

    const qrTarget = `${buildShortUrl(link.slug)}/?src=qr`;
    const svg = await QRCode.toString(qrTarget, {
      type: 'svg',
      margin: 2,
      width: 240,
      color: { dark: '#0f172a', light: '#ffffff' }
    });

    res.set('Content-Type', 'image/svg+xml');
    return res.send(svg);
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
