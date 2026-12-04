'use strict';

const { getLinkBySlugCached, computeLinkStatus } = require('./linkService');
const { detectBotRequest, isSocialPreviewBot, refreshDynamicBotRules } = require('./botFilter');
const { enqueueClickEvent } = require('./analytics');
const { verifyPassword } = require('./auth');
const { getClientIp, escapeHtml, buildShortUrl } = require('./utils');

// Caminhos automáticos de navegador/sistema que NUNCA devem contar como clique nem redirecionar
const IGNORED_SYSTEM_PATHS = new Set([
  '/favicon.ico',
  '/robots.txt',
  '/sitemap.xml',
  '/apple-touch-icon.png',
  '/apple-touch-icon-precomposed.png',
  '/manifest.json',
  '/site.webmanifest',
  '/ads.txt'
]);

// Faixas CIDR da Meta/Facebook (AS32934) e Amazon AWS usadas por revisores de anúncios
const BOT_DATACENTER_CIDRS = [
  // Meta / Facebook
  '57.141.0.0/16',
  '173.252.64.0/18',
  '69.63.176.0/20',
  '69.171.224.0/19',
  '66.220.144.0/20',
  '31.13.24.0/21',
  '31.13.64.0/18',
  '157.240.0.0/16',
  '129.134.0.0/16',
  '185.60.216.0/22',
  '179.60.192.0/22',
  '199.201.64.0/22',
  '204.15.20.0/22',
  // Amazon AWS (EC2 — revisores disfarçados de Chrome/Windows)
  '34.192.0.0/10',
  '44.224.0.0/11',
  '16.144.0.0/15',
  '52.0.0.0/11',
  '54.64.0.0/11'
];

function ipv4ToInt(ip) {
  const parts = String(ip || '').trim().split('.');
  if (parts.length !== 4) return null;
  let num = 0;
  for (const part of parts) {
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    num = (num << 8) + n;
  }
  return num >>> 0;
}

function isIpInCidr(ip, cidr) {
  const [range, bitsStr] = cidr.split('/');
  const ipInt = ipv4ToInt(ip);
  const rangeInt = ipv4ToInt(range);
  const bits = Number(bitsStr);
  if (ipInt === null || rangeInt === null || Number.isNaN(bits)) return false;
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  return (ipInt & mask) === (rangeInt & mask);
}

function isBotDatacenterIp(rawIp) {
  if (!rawIp) return false;
  const cleanIp = String(rawIp).split(',')[0].trim().replace(/^::ffff:/, '');
  return BOT_DATACENTER_CIDRS.some((cidr) => isIpInCidr(cleanIp, cidr));
}

async function subdomainRedirectHandler(req, res, next) {
  const BASE_DOMAIN = (process.env.BASE_DOMAIN || 'go.seudominio.com').toLowerCase();
  const APP_DOMAIN = (process.env.APP_DOMAIN || 'app.seudominio.com').toLowerCase();
  const ROOT_DOMAIN = (process.env.ROOT_DOMAIN || 'seudominio.com').toLowerCase();

  const host = String(req.hostname || (req.headers.host || '').split(':')[0]).toLowerCase();

  // Preserva painel/dashboard e domínio raiz
  if (
    host === APP_DOMAIN ||
    host === `www.${ROOT_DOMAIN}` ||
    host === ROOT_DOMAIN ||
    host === 'localhost' ||
    host === '127.0.0.1'
  ) {
    return next();
  }

  if (!host.endsWith(`.${BASE_DOMAIN}`)) {
    return res.status(404).type('html').send(renderStatusPage({
      code: 404,
      title: 'Link não encontrado',
      message: 'Este endereço não corresponde a um subdomínio válido do LinkFlag.'
    }));
  }

  // Ignora pedidos secundários automáticos (/favicon.ico, /robots.txt, etc.)
  const reqPath = String(req.path || '/').toLowerCase();
  if (IGNORED_SYSTEM_PATHS.has(reqPath) || reqPath.startsWith('/.well-known/')) {
    return res.status(204).end();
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

  // CAMADA 1 — Bloqueio por CIDR (Meta + AWS) + deteção de bots ANTES do redirecionamento
  const botVerdict = isBotDatacenterIp(clientIp)
    ? { isBot: true, category: 'social_preview', reason: 'datacenter_cidr' }
    : detectBotRequest(req);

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
<body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#0b1120;color:#f8fafc;font-family:system-ui,sans-serif;padding:20px;">
  <main style="width:100%;max-width:400px;padding:32px;background:#111827;border-radius:24px;text-align:center;border:1px solid #263244;">
    <iconify-icon icon="solar:link-broken-bold" width="48" style="color:#38bdf8;"></iconify-icon>
    <h1 style="margin:16px 0 8px;font-size:1.4rem;">${escapeHtml(title)}</h1>
    <p style="margin:0;color:#94a3b8;line-height:1.5;">${escapeHtml(message)}</p>
  </main>
</body>
</html>`;
}

function renderPasswordPromptPage(link, errorMessage) {
  const title = escapeHtml(link.title || link.slug);
  const errHtml = errorMessage
    ? `<p style="color:#f87171;background:rgba(248,113,113,0.12);padding:10px;border-radius:12px;font-size:0.9rem;">${escapeHtml(errorMessage)}</p>`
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
<body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#0b1120;color:#f8fafc;font-family:system-ui,sans-serif;padding:20px;">
  <form method="POST" style="width:100%;max-width:380px;padding:32px;background:#111827;border-radius:24px;border:1px solid #263244;box-sizing:border-box;">
    <div style="text-align:center;margin-bottom:20px;">
      <iconify-icon icon="solar:lock-password-bold" width="44" style="color:#38bdf8;"></iconify-icon>
      <h1 style="margin:12px 0 6px;font-size:1.35rem;">${title}</h1>
      <p style="margin:0;color:#94a3b8;font-size:0.9rem;">Este link está protegido por senha.</p>
    </div>
    ${errHtml}
    <label for="password" style="display:block;margin-bottom:6px;font-size:0.85rem;color:#cbd5e1;">Senha de acesso</label>
    <input id="password" name="password" type="password" required autocomplete="off"
      style="width:100%;padding:12px 14px;border-radius:14px;border:1px solid #334155;background:#0b1120;color:#f8fafc;box-sizing:border-box;margin-bottom:16px;">
    <button type="submit"
      style="width:100%;padding:13px;border:none;border-radius:999px;background:#38bdf8;color:#0b1120;font-weight:700;cursor:pointer;">
      Continuar
    </button>
  </form>
</body>
</html>`;
}

module.exports = {
  subdomainRedirectHandler,
  isBotDatacenterIp,
  isMetaDatacenterIp: isBotDatacenterIp
};
