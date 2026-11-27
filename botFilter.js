'use strict';

const { LRUCache } = require('lru-cache');
const { DEFAULT_BOT_SIGNATURES, BOT_CATEGORIES } = require('./constants');
const { BotRule } = require('./models');
const { logger, getClientIp } = require('./utils');

// Cache local para regras dinâmicas carregadas do MongoDB
let dynamicBotRules = [];
let lastRulesRefresh = 0;
const RULES_REFRESH_MS = 5 * 60 * 1000; // 5 minutos

// Controlo de frequência por IP para detetar comportamento de scanner/burst
const ipBurstTracker = new LRUCache({
  max: 10000,
  ttl: 10 * 1000 // janela de 10 segundos
});

/**
 * Carrega assinaturas de bots personalizadas da coleção bot_rules (sem bloquear o fluxo).
 */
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

/**
 * Combina as assinaturas padrão com as regras dinâmicas do banco.
 */
function getAllBotSignatures() {
  if (dynamicBotRules.length === 0) return DEFAULT_BOT_SIGNATURES;
  return [...DEFAULT_BOT_SIGNATURES, ...dynamicBotRules];
}

/**
 * Analisa uma requisição HTTP (User-Agent, cabeçalhos e taxa de burst)
 * e devolve o veredito completo para Camada 1 e Camada 2.
 */
function detectBotRequest(req, options = {}) {
  const headers = (req && req.headers) || {};
  const uaRaw = String(headers['user-agent'] || '').trim();
  const uaLower = uaRaw.toLowerCase();

  // 1. User-Agent ausente ou excessivamente curto
  if (!uaRaw || uaRaw.length < 10) {
    return {
      isBot: true,
      category: BOT_CATEGORIES.HEADLESS,
      reason: 'user_agent_ausente_ou_curto'
    };
  }

  // 2. Correspondência com assinaturas conhecidas (padrão + banco)
  const signatures = getAllBotSignatures();
  for (const sig of signatures) {
    if (uaLower.includes(sig.pattern)) {
      return {
        isBot: true,
        category: sig.category,
        reason: `ua_match:${sig.pattern}`
      };
    }
  }

  // 3. Padrões genéricos de bots/crawlers no User-Agent
  if (/\b(bot|spider|crawl|slurp|scraper|checker|monitor|preview|validator|fetcher)\b/i.test(uaRaw)) {
    return {
      isBot: true,
      category: BOT_CATEGORIES.CRAWLER,
      reason: 'ua_generic_bot_keyword'
    };
  }

  // 4. Cabeçalhos típicos de prefetch / prerender
  const purpose = String(headers['purpose'] || headers['x-purpose'] || headers['sec-purpose'] || '').toLowerCase();
  if (purpose.includes('prefetch') || purpose.includes('preview')) {
    return {
      isBot: true,
      category: BOT_CATEGORIES.HEADLESS,
      reason: 'header_prefetch_or_preview'
    };
  }

  // 5. Ausência de cabeçalhos básicos de navegador (Accept e Accept-Language)
  const accept = String(headers['accept'] || '');
  const acceptLang = String(headers['accept-language'] || '');
  if (!accept && !acceptLang) {
    return {
      isBot: true,
      category: BOT_CATEGORIES.HEADLESS,
      reason: 'missing_browser_headers'
    };
  }

  // 6. Deteção de scanner por caminhos suspeitos
  const reqPath = String((req && req.path) || '').toLowerCase();
  if (/\.(php|asp|aspx|env|git|sql|bak)$|wp-admin|wp-login|xmlrpc/.test(reqPath)) {
    return {
      isBot: true,
      category: BOT_CATEGORIES.SECURITY_SCANNER,
      reason: 'scanner_path_probe'
    };
  }

  // 7. Deteção de burst rápido do mesmo IP (mais de 25 requisições em 10 segundos)
  if (!options.skipBurstCheck && req) {
    const ip = getClientIp(req);
    if (ip) {
      const count = (ipBurstTracker.get(ip) || 0) + 1;
      ipBurstTracker.set(ip, count);
      if (count > 25) {
        return {
          isBot: true,
          category: BOT_CATEGORIES.SECURITY_SCANNER,
          reason: 'ip_burst_threshold'
        };
      }
    }
  }

  return {
    isBot: false,
    category: null,
    reason: null
  };
}

/**
 * Classifica especificamente se a requisição é um preview de rede social/mensageiro.
 */
function isSocialPreviewBot(botResult) {
  return Boolean(botResult && botResult.isBot && botResult.category === BOT_CATEGORIES.SOCIAL_PREVIEW);
}

module.exports = {
  refreshDynamicBotRules,
  detectBotRequest,
  isSocialPreviewBot
};
