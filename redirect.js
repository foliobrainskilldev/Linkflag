'use strict';

const { getLinkBySlugCached, computeLinkStatus } = require('./linkService');
const { detectBotRequest, isSocialPreviewBot, refreshDynamicBotRules } = require('./botFilter');
const { enqueueClickEvent } = require('./analytics');
const { verifyPassword } = require('./auth');
const { getClientIp, escapeHtml, buildShortUrl } = require('./utils');

/**
 * Middleware principal de roteamento por subdomínio de segundo nível (*.go.seudominio.com):
 * - Preserva o painel em APP_DOMAIN (app.seudominio.com) e o domínio raiz (ROOT_DOMAIN)
 * - Extrai o slug exclusivamente de hostnames terminados em .<BASE_DOMAIN>
 * - Aplica Camada 1 anti-bot antes de redirecionar e grava analytics de forma assíncrona
 */
async function subdomainRedirectHandler(req, res, next) {
  const BASE_DOMAIN = (process.env.BASE_DOMAIN || 'go.seudominio.com').toLowerCase();
  const APP_DOMAIN = (process.env.APP_DOMAIN || 'app.seudominio.com').toLowerCase();
  const ROOT_DOMAIN = (process.env.ROOT_DOMAIN || 'seudominio.com').toLowerCase();

  const host = String(req.hostname || (req.headers.host || '').split(':')[0]).toLowerCase();

  // Permite acesso normal ao painel/dashboard e desenvolvimento local
  if (
    host === APP_DOMAIN ||
    host === `www.${ROOT_DOMAIN}` ||
    host === ROOT_DOMAIN ||
    host === 'localhost' ||
    host === '127.0.0.1'
  ) {
    return next();
  }

  // Se o hostname não terminar em .go.seudominio.com, retorna 404
  if (!host.endsWith(`.${BASE_DOMAIN}`)) {
    return res.status(404).type('html').send(renderStatusPage({
      code: 404,
      title: 'Link não encontrado',
      message: 'Este endereço não corresponde a um subdomínio válido do LinkFlag.'
    }));
  }

  const slug = host.replace(`.${BASE_DOMAIN}`, '');

  if (!/^[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])?$/.test(slug) || slug.includes('--')) {
    return res.status(404).type('html').send(renderStatusPage({
      code: 404,
      title: 'Link não encontrado',
      message: 'Subdomínio inválido.'
    }));
  }

  req.slug = slug;

  // Atualiza regras dinâmicas de bots em segundo plano (não bloqueante)
  refreshDynamicBotRules().catch(() => {});

  const link = await getLinkBySlugCached(slug);
  if (!link) {
    return res.status(404).type('html').send(renderStatusPage({
      code: 404,
      title: 'Link não encontrado',
      message: 'Este subdomínio não existe ou foi removido.'
    }));
  }

  const status = computeLinkStatus(link);
  if (status === 'paused') {
    return res.status(410).type('html').send(renderStatusPage({
      code: 410,
      title: 'Link indisponível',
      message: 'O proprietário pausou temporariamente este link.'
    }));
  }
  if (status === 'expired') {
    return res.status(410).type('html').send(renderStatusPage({
      code: 410,
      title: 'Link expirado',
      message: 'O prazo de validade deste link terminou.'
    }));
  }

  const clientIp = getClientIp(req);
  const userAgent = String(req.headers['user-agent'] || '');
  const referrer = String(req.headers.referer || req.headers.referrer || '');

  // =========================================================================
  // CAMADA 1 — Bloqueio de bots e previews de redes sociais ANTES do destino
  // =========================================================================
  const botVerdict = detectBotRequest(req);
  if (botVerdict.isBot) {
    enqueueClickEvent({
      linkId: link._id,
      slug: link.slug,
      userId: link.userId,
      clientIp,
      userAgent,
      referrer,
      query: req.query,
      headers: req.headers,
      botVerdict
    });

    if (isSocialPreviewBot(botVerdict)) {
      res.set('Cache-Control', 'no-store');
      res.set('X-Robots-Tag', 'noindex, nofollow');
      return res.status(200).type('html').send(renderSocialPreviewPage(link));
    }

    res.set('Cache-Control', 'no-store');
    res.set('X-Robots-Tag', 'noindex, nofollow');
    return res.status(200).type('html').send(renderNeutralBotPage());
  }

  const isOwnerSafeTest = req.query.lf_test === '1' && req.user && String(req.user.uid) === String(link.userId);

  if (link.passwordProtected) {
    if (req.method === 'POST') {
      const provided = String((req.body && req.body.password) || '');
      const ok = await verifyPassword(provided, link.linkPasswordHash);
      if (!ok) {
        return res.status(401).type('html').send(renderPasswordPromptPage(link, 'Senha incorreta. Tente novamente.'));
      }
      return performRedirect(req, res, link, { clientIp, userAgent, referrer, isOwnerSafeTest });
    }
    return res.status(200).type('html').send(renderPasswordPromptPage(link, ''));
  }

  return performRedirect(req, res, link, { clientIp, userAgent, referrer, isOwnerSafeTest });
}

function performRedirect(req, res, link, meta) {
  const statusCode = [301, 302, 307].includes(Number(link.redirectType)) ? Number(link.redirectType) : 302;

  res.set('X-Robots-Tag', 'noindex, nofollow');
  if (statusCode !== 301) {
    res.set('Cache-Control', 'no-store');
  }

  res.redirect(statusCode, link.destinationUrl);

  if (!meta.isOwnerSafeTest) {
    enqueueClickEvent({
      linkId: link._id,
      slug: link.slug,
      userId: link.userId,
      clientIp: meta.clientIp,
      userAgent: meta.userAgent,
      referrer: meta.referrer,
      query: req.query,
      headers: req.headers,
      botVerdict: { isBot: false, category: null }
    });
  }
}

function renderSocialPreviewPage(link) {
  const title = escapeHtml(link.title || `${link.slug} - LinkFlag`);
  const desc = escapeHtml(link.socialDescription || 'Link encurtado via LinkFlag.');
  const shortUrl = escapeHtml(buildShortUrl(link.slug));
  const imageTag = link.socialImageUrl
    ? `<meta property="og:image" content="${escapeHtml(link.socialImageUrl)}"><meta name="twitter:image" content="${escapeHtml(link.socialImageUrl)}">`
    : '';

  return `<!DOCTYPE html>
<html lang="pt">
<head>
  <meta charset="utf-8">
  <meta name="robots" content="noindex, nofollow">
  <title>${title}</title>
  <meta name="description" content="${desc}">
  <meta property="og:type" content="website">
  <meta property="og:title" content="${title}">
  <meta property="og:description" content="${desc}">
  <meta property="og:url" content="${shortUrl}">
  <meta name="twitter:card" content="${link.socialImageUrl ? 'summary_large_image' : 'summary'}">
  <meta name="twitter:title" content="${title}">
  <meta name="twitter:description" content="${desc}">
  ${imageTag}
</head>
<body>
  <main style="font-family:system-ui,sans-serif;max-width:480px;margin:64px auto;padding:24px;text-align:center;">
    <h1>${title}</h1>
    <p>${desc}</p>
  </main>
</body>
</html>`;
}

function renderNeutralBotPage() {
  return `<!DOCTYPE html>
<html lang="pt">
<head>
  <meta charset="utf-8">
  <meta name="robots" content="noindex, nofollow">
  <title>LinkFlag</title>
</head>
<body>
  <p>Acesso automatizado não suportado.</p>
</body>
</html>`;
}

function renderStatusPage({ code, title, message }) {
  return `<!DOCTYPE html>
<html lang="pt">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${code} - ${escapeHtml(title)} | LinkFlag</title>
  <script src="https://code.iconify.design/iconify-icon/2.1.0/iconify-icon.min.js"></script>
</head>
<body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#0f172a;color:#f8fafc;font-family:system-ui,sans-serif;">
  <main style="max-width:420px;padding:32px;background:#1e293b;border-radius:16px;text-align:center;border:1px solid #334155;">
    <iconify-icon icon="solar:link-broken-bold-duotone" width="48" style="color:#38bdf8;"></iconify-icon>
    <h1 style="margin:16px 0 8px;font-size:1.5rem;">${escapeHtml(title)}</h1>
    <p style="margin:0;color:#94a3b8;line-height:1.5;">${escapeHtml(message)}</p>
  </main>
</body>
</html>`;
}

function renderPasswordPromptPage(link, errorMessage) {
  const title = escapeHtml(link.title || link.slug);
  const errHtml = errorMessage
    ? `<p style="color:#f87171;background:rgba(248,113,113,0.12);padding:10px;border-radius:8px;font-size:0.9rem;">${escapeHtml(errorMessage)}</p>`
    : '';

  return `<!DOCTYPE html>
<html lang="pt">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="robots" content="noindex, nofollow">
  <title>Link protegido | LinkFlag</title>
  <script src="https://code.iconify.design/iconify-icon/2.1.0/iconify-icon.min.js"></script>
</head>
<body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#0f172a;color:#f8fafc;font-family:system-ui,sans-serif;">
  <form method="POST" style="width:100%;max-width:380px;padding:32px;background:#1e293b;border-radius:16px;border:1px solid #334155;box-sizing:border-box;">
    <div style="text-align:center;margin-bottom:20px;">
      <iconify-icon icon="solar:lock-password-bold-duotone" width="44" style="color:#38bdf8;"></iconify-icon>
      <h1 style="margin:12px 0 6px;font-size:1.35rem;">${title}</h1>
      <p style="margin:0;color:#94a3b8;font-size:0.9rem;">Este link está protegido por senha.</p>
    </div>
    ${errHtml}
    <label for="password" style="display:block;margin-bottom:6px;font-size:0.85rem;color:#cbd5e1;">Senha de acesso</label>
    <input id="password" name="password" type="password" required autocomplete="off"
      style="width:100%;padding:12px;border-radius:10px;border:1px solid #475569;background:#0f172a;color:#f8fafc;box-sizing:border-box;margin-bottom:16px;">
    <button type="submit"
      style="width:100%;padding:12px;border:none;border-radius:10px;background:#38bdf8;color:#0f172a;font-weight:700;cursor:pointer;">
      Continuar
    </button>
  </form>
</body>
</html>`;
}

module.exports = {
  subdomainRedirectHandler
};
