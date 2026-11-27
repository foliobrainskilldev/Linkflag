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

const clickQueue = [];
let isProcessingQueue = false;
const MAX_QUEUE_SIZE = 5000;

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

  const layer2Bot =
    botVerdict && botVerdict.isBot
      ? botVerdict
      : detectBotRequest({ headers: headers || { 'user-agent': userAgent }, path: '/' }, { skipBurstCheck: true });

  const isBot = Boolean(layer2Bot.isBot);
  const botCategory = isBot ? (layer2Bot.category || 'unknown') : null;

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

  const geo = await resolveGeoLocation({ headers: headers || {} }, clientIp);
  const ipHash = hashSensitiveValue(clientIp || 'unknown', 'ip');
  const userAgentHash = hashSensitiveValue(userAgent || 'unknown', 'ua');
  const referrerDomain = extractReferrerDomain(referrer);
  const channel = classifyChannel(referrer, query || {});

  await ClickEvent.create({
    linkId,
    slug,
    userId,
    occurredAt,
    country: geo.country,
    countryName: geo.countryName,
    city: geo.city || '',
    referrer: (referrer || '').slice(0, 1000),
    referrerDomain,
    channel,
    deviceType,
    browser: browserName,
    os: osName,
    publicIp: String(clientIp || '').slice(0, 64),
    ipHash,
    userAgentHash,
    isBot,
    botCategory,
    createdAt: occurredAt
  });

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
    if ((existing.uniqueIpHashes || []).length < 5000) {
      update.$addToSet = { uniqueIpHashes: ipHash };
    }
  }

  await DailyLinkStat.updateOne(filter, update);
}

function resolvePeriodRange(period = '30d', customFrom, customTo) {
  const now = new Date();
  let end = new Date(now);
  let start;

  switch (period) {
    case 'today':
      start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0));
      break;
    case 'yesterday':
      start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 1, 0, 0, 0));
      end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 1, 23, 59, 59, 999));
      break;
    case '7d':
      start = new Date(now.getTime() - 7 * 86400 * 1000);
      break;
    case '90d':
      start = new Date(now.getTime() - 90 * 86400 * 1000);
      break;
    case 'custom': {
      const parsedFrom = customFrom ? new Date(customFrom) : new Date(now.getTime() - 30 * 86400 * 1000);
      const parsedTo = customTo ? new Date(customTo) : now;
      start = Number.isNaN(parsedFrom.getTime()) ? new Date(now.getTime() - 30 * 86400 * 1000) : parsedFrom;
      end = Number.isNaN(parsedTo.getTime()) ? now : parsedTo;
      break;
    }
    case '30d':
    default:
      start = new Date(now.getTime() - 30 * 86400 * 1000);
      break;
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
