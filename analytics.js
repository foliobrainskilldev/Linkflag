'use strict';

const UAParser = require('ua-parser-js');
const { ClickEvent, DailyLinkStat } = require('./models');
const { detectBotRequest } = require('./botFilter');
const { resolveGeoLocation } = require('./geo');
const {
  hashSensitiveValue,
  extractReferrerDomain,
  classifyChannel,
  formatDateUTC,
  logger
} = require('./utils');

// Fila assíncrona em memória para ingestão sem nunca bloquear o redirecionamento
const clickQueue = [];
let isProcessingQueue = false;
const MAX_QUEUE_SIZE = 5000;

/**
 * Enfileira um evento de clique de forma não-bloqueante após a resposta HTTP.
 */
function enqueueClickEvent(payload) {
  if (clickQueue.length >= MAX_QUEUE_SIZE) {
    logger.warn('Fila de analytics atingiu o limite máximo; evento descartado');
    return;
  }

  clickQueue.push(payload);

  if (!isProcessingQueue) {
    setImmediate(processClickQueue);
  }
}

/**
 * Worker assíncrono que consome a fila de cliques e persiste em click_events e daily_link_stats.
 */
async function processClickQueue() {
  if (isProcessingQueue) return;
  isProcessingQueue = true;

  try {
    while (clickQueue.length > 0) {
      const item = clickQueue.shift();
      try {
        await recordClickEvent(item);
      } catch (err) {
        logger.error({ err: err.message, slug: item.slug }, 'Falha ao gravar evento de clique');
      }
    }
  } finally {
    isProcessingQueue = false;
  }
}

/**
 * Camada 2 de filtragem e gravação de analytics:
 * - Normaliza dispositivo, navegador e SO com ua-parser-js
 * - Revalida assinatura de bot mesmo que tenha passado pela Camada 1
 * - Resolve país/cidade via GeoIP
 * - Salva evento bruto com IP/UA hasheados e atualiza daily_link_stats
 */
async function recordClickEvent(payload) {
  const {
    linkId,
    slug,
    userId,
    clientIp,
    userAgent,
    referrer,
    query,
    headers,
    botVerdict
  } = payload;

  const occurredAt = payload.occurredAt ? new Date(payload.occurredAt) : new Date();

  // Camada 2: reavaliação de bot caso não tenha sido marcado na Camada 1
  const layer2Bot =
    botVerdict && botVerdict.isBot
      ? botVerdict
      : detectBotRequest({ headers: headers || { 'user-agent': userAgent }, path: '/' }, { skipBurstCheck: true });

  const isBot = Boolean(layer2Bot.isBot);
  const botCategory = isBot ? (layer2Bot.category || 'unknown') : null;

  // Análise confiável de dispositivo/navegador/SO com ua-parser-js
  const parser = new UAParser(userAgent || '');
  const device = parser.getDevice();
  const browser = parser.getBrowser();
  const os = parser.getOS();

  let deviceType = 'desktop';
  if (isBot) {
    deviceType = 'bot';
  } else if (device.type === 'mobile') {
    deviceType = 'mobile';
  } else if (device.type === 'tablet') {
    deviceType = 'tablet';
  } else if (!userAgent) {
    deviceType = 'unknown';
  }

  const browserName = browser.name || 'Desconhecido';
  const osName = os.name || 'Desconhecido';

  // Geolocalização via plataforma ou GeoIP
  const geo = await resolveGeoLocation({ headers: headers || {} }, clientIp);

  // Anonimização irreversível de IP e User-Agent (nunca grava IP em texto puro)
  const ipHash = hashSensitiveValue(clientIp || 'unknown', 'ip');
  const userAgentHash = hashSensitiveValue(userAgent || 'unknown', 'ua');

  const referrerDomain = extractReferrerDomain(referrer);
  const channel = classifyChannel(referrer, query || {});

  // 1. Grava evento bruto em click_events
  await ClickEvent.create({
    linkId,
    slug,
    userId,
    occurredAt,
    country: geo.country,
    countryName: geo.countryName,
    city: geo.city || '',
    referrer: (referrer || '').slice(0, 500),
    referrerDomain,
    channel,
    deviceType,
    browser: browserName,
    os: osName,
    ipHash,
    userAgentHash,
    isBot,
    botCategory,
    createdAt: occurredAt
  });

  // 2. Atualiza contadores agregados em daily_link_stats
  const dateStr = formatDateUTC(occurredAt);
  await updateDailyLinkStats({
    linkId,
    userId,
    date: dateStr,
    country: geo.country,
    ipHash,
    isBot
  });
}

/**
 * Atualiza a coleção daily_link_stats em tempo quase real.
 * Bots incrementam apenas botClicks e NUNCA entram em totalClicks ou uniqueVisitors humanos.
 */
async function updateDailyLinkStats({ linkId, userId, date, country, ipHash, isBot }) {
  const filter = { linkId, date, country };

  if (isBot) {
    await DailyLinkStat.updateOne(
      filter,
      {
        $setOnInsert: { userId, totalClicks: 0, uniqueVisitors: 0, uniqueIpHashes: [] },
        $inc: { botClicks: 1 }
      },
      { upsert: true }
    );
    return;
  }

  // Para cliques humanos, verifica se o ipHash já existe no dia para contar visitante único
  const existing = await DailyLinkStat.findOne(filter).select('_id uniqueIpHashes').lean();

  if (!existing) {
    await DailyLinkStat.updateOne(
      filter,
      {
        $setOnInsert: {
          userId,
          totalClicks: 1,
          uniqueVisitors: 1,
          botClicks: 0,
          uniqueIpHashes: [ipHash]
        }
      },
      { upsert: true }
    );
    return;
  }

  const alreadySeen = Array.isArray(existing.uniqueIpHashes) && existing.uniqueIpHashes.includes(ipHash);
  const update = { $inc: { totalClicks: 1 } };

  if (!alreadySeen) {
    update.$inc.uniqueVisitors = 1;
    // Limita o array em memória por documento para evitar crescimento excessivo
    if ((existing.uniqueIpHashes || []).length < 5000) {
      update.$addToSet = { uniqueIpHashes: ipHash };
    }
  }

  await DailyLinkStat.updateOne(filter, update);
}

/**
 * Calcula o intervalo de datas (atual e período anterior) para filtros do dashboard.
 */
function resolvePeriodRange(period = '30d', customFrom, customTo) {
  const now = new Date();
  let end = new Date(now);
  let start;

  switch (period) {
    case 'today': {
      start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0));
      break;
    }
    case 'yesterday': {
      const y = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 1, 0, 0, 0));
      start = y;
      end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 1, 23, 59, 59, 999));
      break;
    }
    case '7d': {
      start = new Date(now.getTime() - 7 * 86400 * 1000);
      break;
    }
    case '90d': {
      start = new Date(now.getTime() - 90 * 86400 * 1000);
      break;
    }
    case 'custom': {
      const parsedFrom = customFrom ? new Date(customFrom) : new Date(now.getTime() - 30 * 86400 * 1000);
      const parsedTo = customTo ? new Date(customTo) : now;
      start = Number.isNaN(parsedFrom.getTime()) ? new Date(now.getTime() - 30 * 86400 * 1000) : parsedFrom;
      end = Number.isNaN(parsedTo.getTime()) ? now : parsedTo;
      break;
    }
    case '30d':
    default: {
      start = new Date(now.getTime() - 30 * 86400 * 1000);
      break;
    }
  }

  const durationMs = Math.max(86400 * 1000, end.getTime() - start.getTime());
  const prevEnd = new Date(start.getTime() - 1);
  const prevStart = new Date(prevEnd.getTime() - durationMs);

  return { start, end, prevStart, prevEnd };
}

module.exports = {
  enqueueClickEvent,
  recordClickEvent,
  resolvePeriodRange
};
