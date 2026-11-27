'use strict';

const { Link } = require('./models');
const { cacheGet, cacheSet, cacheDel } = require('./db');
const { hashPassword } = require('./auth');
const {
  validateSubdomain,
  validateDestinationUrl,
  validateRedirectType,
  validateExpiresAt
} = require('./validators');

const LINK_CACHE_PREFIX = 'lf:link:';

function getCacheKey(slug) {
  return `${LINK_CACHE_PREFIX}${String(slug).toLowerCase()}`;
}

/**
 * Retorna o status legível de um link: active | paused | expired.
 */
function computeLinkStatus(link) {
  if (!link) return 'paused';
  if (link.expiresAt && new Date(link.expiresAt).getTime() <= Date.now()) {
    return 'expired';
  }
  return link.isActive ? 'active' : 'paused';
}

/**
 * Busca um link pelo slug com cache (Redis ou LRU em memória) para redirecionamento rápido.
 */
async function getLinkBySlugCached(slug) {
  const normalized = String(slug || '').trim().toLowerCase();
  if (!normalized) return null;

  const cacheKey = getCacheKey(normalized);
  const cached = await cacheGet(cacheKey);
  if (cached) {
    return cached;
  }

  const link = await Link.findOne({ slug: normalized }).lean();
  if (!link) return null;

  // Armazena em cache com TTL curto
  await cacheSet(cacheKey, link);
  return link;
}

/**
 * Invalida o cache do link após qualquer edição, pausa, reativação ou exclusão.
 */
async function invalidateLinkCache(slug) {
  if (!slug) return;
  await cacheDel(getCacheKey(slug));
}

/**
 * Verifica disponibilidade de um subdomínio antes da criação.
 */
async function checkSlugAvailability(rawSlug) {
  const check = validateSubdomain(rawSlug);
  if (!check.valid) {
    return { available: false, reason: check.error };
  }

  const exists = await Link.exists({ slug: check.value });
  if (exists) {
    return { available: false, reason: 'Este subdomínio já está em uso.' };
  }

  return { available: true, slug: check.value };
}

/**
 * Cria um novo link com validações completas.
 */
async function createLink(userId, payload) {
  const slugCheck = validateSubdomain(payload.slug);
  if (!slugCheck.valid) {
    const err = new Error(slugCheck.error);
    err.statusCode = 400;
    throw err;
  }

  const urlCheck = validateDestinationUrl(payload.destinationUrl);
  if (!urlCheck.valid) {
    const err = new Error(urlCheck.error);
    err.statusCode = 400;
    throw err;
  }

  const redirectCheck = validateRedirectType(payload.redirectType);
  if (!redirectCheck.valid) {
    const err = new Error(redirectCheck.error);
    err.statusCode = 400;
    throw err;
  }

  const expiresCheck = validateExpiresAt(payload.expiresAt);
  if (!expiresCheck.valid) {
    const err = new Error(expiresCheck.error);
    err.statusCode = 400;
    throw err;
  }

  const baseDomain = (process.env.BASE_DOMAIN || 'dominio.com').toLowerCase();
  const fullSubdomain = `${slugCheck.value}.${baseDomain}`;

  let passwordProtected = Boolean(payload.passwordProtected);
  let linkPasswordHash = null;
  if (passwordProtected) {
    if (!payload.linkPassword || String(payload.linkPassword).length < 4) {
      const err = new Error('A senha de proteção do link deve ter pelo menos 4 caracteres.');
      err.statusCode = 400;
      throw err;
    }
    linkPasswordHash = await hashPassword(String(payload.linkPassword));
  }

  // Validação opcional da imagem de preview social
  let socialImageUrl = '';
  if (payload.socialImageUrl && String(payload.socialImageUrl).trim()) {
    const imgCheck = validateDestinationUrl(payload.socialImageUrl);
    if (!imgCheck.valid) {
      const err = new Error('O URL da imagem de preview social deve ser um link http:// ou https:// válido.');
      err.statusCode = 400;
      throw err;
    }
    socialImageUrl = imgCheck.value;
  }

  try {
    const created = await Link.create({
      userId,
      slug: slugCheck.value,
      fullSubdomain,
      destinationUrl: urlCheck.value,
      title: String(payload.title || '').trim().slice(0, 140),
      socialDescription: String(payload.socialDescription || '').trim().slice(0, 300),
      socialImageUrl,
      isActive: true,
      expiresAt: expiresCheck.value,
      passwordProtected,
      linkPasswordHash,
      redirectType: redirectCheck.value
    });

    await invalidateLinkCache(created.slug);
    return created.toObject();
  } catch (err) {
    if (err && err.code === 11000) {
      const dupErr = new Error('Este subdomínio já está registado. Escolha outro nome.');
      dupErr.statusCode = 409;
      throw dupErr;
    }
    throw err;
  }
}

module.exports = {
  computeLinkStatus,
  getLinkBySlugCached,
  invalidateLinkCache,
  checkSlugAvailability,
  createLink
};
