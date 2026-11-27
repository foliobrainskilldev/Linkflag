'use strict';

const { LRUCache } = require('lru-cache');
const { DEFAULT_BOT_SIGNATURES, BOT_CATEGORIES } = require('./constants');
const { BotRule } = require('./models');
const { logger, getClientIp } = require('./utils');

let dynamicBotRules = [];
let lastRulesRefresh = 0;
const RULES_REFRESH_MS = 5 * 60 * 1000;

// Controlo de frequência por IP (10 segundos)
const ipBurstTracker = new LRUCache({
  max: 10000,
  ttl: 10 * 1000
});

// Rastreia IPs/referrers da Meta em rajada rápida de revisão de anúncios
const metaReviewTracker = new LRUCache({
  max: 5000,
  ttl: 30 * 1000
});

async function refreshDynamicBotRules() {
  const now = Date.now();
  if (now - lastRulesRefresh < RULES_REFRESH_MS) return;
  lastRulesRefresh = now;

  try {
    const rules = await BotRule.find({ isActive: true }).select('pattern category').lean();
    dynamicBotRules = rules.map((r) => ({
      pattern: String(r.pattern).toLowerCase(),
      category: r.category || BOT_CATEGORIES.CRAWLER
    }));
  } catch (err) {
    logger.debug({ err: err.message }, 'Não foi possível atualizar regras dinâmicas de bots');
  }
}

function getAllBotSignatures() {
  if (dynamicBotRules.length === 0) return DEFAULT_BOT_SIGNATURES;
  return [...DEFAULT_BOT_SIGNATURES, ...dynamicBotRules];
}

/**
 * Deteta bots conhecidos, previews sociais, scanners e navegadores automatizados disfarçados
 * (como os revisores da Meta que usam User-Agent de Chrome mas falham em cabeçalhos modernos).
 */
function detectBotRequest(req, options = {}) {
  const headers = (req && req.headers) || {};
  const uaRaw = String(headers['user-agent'] || '').trim();
  const uaLower = uaRaw.toLowerCase();

  // 1. User-Agent ausente ou excessivamente curto
  if (!uaRaw || uaRaw.length < 10) {
    return { isBot: true, category: BOT_CATEGORIES.HEADLESS, reason: 'user_agent_ausente_ou_curto' };
  }

  // 2. Assinaturas conhecidas (padrão + banco)
  const signatures = getAllBotSignatures();
  for (const sig of signatures) {
    if (uaLower.includes(sig.pattern)) {
      return { isBot: true, category: sig.category, reason: `ua_match:${sig.pattern}` };
    }
  }

  // 3. Padrões genéricos de bots/crawlers
  if (/\b(bot|spider|crawl|slurp|scraper|checker|monitor|preview|validator|fetcher)\b/i.test(uaRaw)) {
    return { isBot: true, category: BOT_CATEGORIES.CRAWLER, reason: 'ua_generic_bot_keyword' };
  }

  // 4. Cabeçalhos de prefetch / prerender
  const purpose = String(headers['purpose'] || headers['x-purpose'] || headers['sec-purpose'] || '').toLowerCase();
  if (purpose.includes('prefetch') || purpose.includes('preview')) {
    return { isBot: true, category: BOT_CATEGORIES.HEADLESS, reason: 'header_prefetch_or_preview' };
  }

  // 5. Ausência de cabeçalhos básicos de navegador
  const accept = String(headers['accept'] || '');
  const acceptLang = String(headers['accept-language'] || '');
  if (!accept || !acceptLang) {
    return { isBot: true, category: BOT_CATEGORIES.HEADLESS, reason: 'missing_browser_headers' };
  }

  // 6. Chrome moderno (>= 90) sem cabeçalhos Sec-Fetch-* (forte sinal de bot headless/revisor disfarçado)
  const chromeMatch = uaRaw.match(/Chrome\/(\d+)/i);
  if (chromeMatch && Number(chromeMatch[1]) >= 90) {
    const hasSecFetch = Boolean(headers['sec-fetch-mode'] || headers['sec-fetch-site'] || headers['sec-fetch-dest']);
    if (!hasSecFetch) {
      return { isBot: true, category: BOT_CATEGORIES.HEADLESS, reason: 'chrome_missing_sec_fetch' };
    }
  }

  // 7. Bloqueio de pedidos com sec-fetch-dest que não sejam navegação de documento (ex.: image, empty, script)
  const fetchDest = String(headers['sec-fetch-dest'] || '').toLowerCase();
  if (fetchDest && fetchDest !== 'document' && fetchDest !== 'iframe') {
    return { isBot: true, category: BOT_CATEGORIES.HEADLESS, reason: `non_document_dest:${fetchDest}` };
  }

  // 8. Scanners por caminho suspeito
  const reqPath = String((req && req.path) || '').toLowerCase();
  if (/\.(php|asp|aspx|env|git|sql|bak)$|wp-admin|wp-login|xmlrpc/.test(reqPath)) {
    return { isBot: true, category: BOT_CATEGORIES.SECURITY_SCANNER, reason: 'scanner_path_probe' };
  }

  // 9. Rajada de revisão da Meta (vários cliques rápidos de facebook.com/m.facebook.com vindos dos EUA/IE no mesmo slug)
  if (!options.skipBurstCheck && req) {
    const ip = getClientIp(req);
    const referer = String(headers['referer'] || headers['referrer'] || '').toLowerCase();
    const cfCountry = String(headers['cf-ipcountry'] || '').toUpperCase();

    if (referer.includes('facebook.com') && (cfCountry === 'US' || cfCountry === 'IE' || cfCountry === 'SG')) {
      const key = `${req.hostname || 'host'}:meta_review`;
      const hits = (metaReviewTracker.get(key) || 0) + 1;
      metaReviewTracker.set(key, hits);
      if (hits >= 2) {
        return { isBot: true, category: BOT_CATEGORIES.SOCIAL_PREVIEW, reason: 'meta_review_burst' };
      }
    }

    if (ip) {
      const count = (ipBurstTracker.get(ip) || 0) + 1;
      ipBurstTracker.set(ip, count);
      if (count > 15) {
        return { isBot: true, category: BOT_CATEGORIES.SECURITY_SCANNER, reason: 'ip_burst_threshold' };
      }
    }
  }

  return { isBot: false, category: null, reason: null };
}

function isSocialPreviewBot(botResult) {
  return Boolean(botResult && botResult.isBot && botResult.category === BOT_CATEGORIES.SOCIAL_PREVIEW);
}

module.exports = {
  refreshDynamicBotRules,
  detectBotRequest,
  isSocialPreviewBot
};
