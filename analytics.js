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
  // Amazon AWS (EC2)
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

function isBotDatacenterIp(rawIp) {
  if (!rawIp) return false;
  const cleanIp = String(rawIp).split(',')[0].trim().replace(/^::ffff:/, '');
  const ipInt = ipv4ToInt(cleanIp);
  if (ipInt === null) return false;
  return BOT_DATACENTER_CIDRS.some((cidr) => {
    const [range, bitsStr] = cidr.split('/');
    const rangeInt = ipv4ToInt(range);
    const bits = Number(bitsStr);
    if (rangeInt === null || Number.isNaN(bits)) return false;
    const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
    return (ipInt & mask) === (rangeInt & mask);
  });
}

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

  let layer2Bot;
  if (botVerdict && botVerdict.isBot) {
    layer2Bot = botVerdict;
  } else if (isBotDatacenterIp(clientIp)) {
    layer2Bot = { isBot: true, category: 'social_preview' };
  } else {
    layer2Bot = detectBotRequest(
      { headers: headers || { 'user-agent': userAgent }, path: '/' },
      { skipBurstCheck: true }
    );
  }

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
