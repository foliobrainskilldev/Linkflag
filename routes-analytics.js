'use strict';

const express = require('express');
const mongoose = require('mongoose');
const { Link, ClickEvent } = require('./models');
const { requireAuth } = require('./middleware');
const { resolvePeriodRange } = require('./analytics');
const { getCountryInfo, buildShortUrl } = require('./utils');

const router = express.Router();
router.use(requireAuth);

function buildEventFilter(userId, query, start, end, linkId) {
  const filter = {
    userId: new mongoose.Types.ObjectId(userId),
    occurredAt: { $gte: start, $lte: end }
  };

  if (linkId) {
    filter.linkId = new mongoose.Types.ObjectId(linkId);
  }
  if (query.device && ['desktop', 'mobile', 'tablet'].includes(query.device)) {
    filter.deviceType = query.device;
  }
  if (query.channel && ['direct', 'social', 'search', 'email', 'qr_code', 'other'].includes(query.channel)) {
    filter.channel = query.channel;
  }
  if (query.country && /^[A-Za-z]{2}$/.test(String(query.country).trim())) {
    filter.country = String(query.country).trim().toUpperCase();
  }
  if (query.referrer && String(query.referrer).trim()) {
    filter.referrerDomain = String(query.referrer).trim().toLowerCase();
  }

  return filter;
}

function calcTrend(current, previous) {
  if (!previous) return current > 0 ? 100 : 0;
  return Math.round(((current - previous) / previous) * 100);
}

function mapRecentClick(ev) {
  const info = getCountryInfo(ev.country);
  return {
    occurredAt: ev.occurredAt,
    slug: ev.slug,
    country: ev.country,
    countryName: ev.countryName || info.name,
    flagIcon: info.flagIcon,
    city: ev.city || '',
    publicIp: ev.publicIp || '',
    channel: ev.channel || 'direct',
    referrer: ev.referrer || '',
    originUrl: ev.referrer || 'Acesso direto',
    deviceType: ev.deviceType || 'unknown',
    browser: ev.browser || 'Desconhecido',
    os: ev.os || 'Desconhecido',
    isBot: Boolean(ev.isBot),
    botCategory: ev.botCategory || null
  };
}

function escapeCsvCell(val) {
  const str = String(val == null ? '' : val).replace(/"/g, '""');
  return `"${str}"`;
}

// ============================================================================
// GET /api/analytics/overview — Visão geral do Painel + Últimos Eventos
// ============================================================================
router.get('/overview', async (req, res, next) => {
  try {
    const userId = req.user.uid;
    const { start, end, prevStart, prevEnd } = resolvePeriodRange(
      req.query.period || '30d',
      req.query.from,
      req.query.to
    );

    const baseFilter = buildEventFilter(userId, req.query, start, end);
    const prevFilter = buildEventFilter(userId, req.query, prevStart, prevEnd);
    const humanFilter = { ...baseFilter, isBot: false };
    const prevHumanFilter = { ...prevFilter, isBot: false };

    const now = new Date();
    const startToday = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0));
    const start7d = new Date(now.getTime() - 7 * 86400 * 1000);
    const start30d = new Date(now.getTime() - 30 * 86400 * 1000);
    const userObjId = new mongoose.Types.ObjectId(userId);

    const [
      humanClicksPeriod,
      prevHumanClicks,
      botClicksBlocked,
      uniqueIps,
      todayCount,
      last7dCount,
      last30dCount,
      activeLinks,
      topLinkAgg,
      byDayAgg,
      countriesAgg,
      prevCountriesAgg,
      recentDocs
    ] = await Promise.all([
      ClickEvent.countDocuments(humanFilter),
      ClickEvent.countDocuments(prevHumanFilter),
      ClickEvent.countDocuments({ ...baseFilter, isBot: true }),
      ClickEvent.distinct('ipHash', humanFilter),
      ClickEvent.countDocuments({ userId: userObjId, isBot: false, occurredAt: { $gte: startToday } }),
      ClickEvent.countDocuments({ userId: userObjId, isBot: false, occurredAt: { $gte: start7d } }),
      ClickEvent.countDocuments({ userId: userObjId, isBot: false, occurredAt: { $gte: start30d } }),
      Link.countDocuments({
        userId: userObjId,
        isActive: true,
        $or: [{ expiresAt: null }, { expiresAt: { $gt: now } }]
      }),
      ClickEvent.aggregate([
        { $match: humanFilter },
        { $group: { _id: '$slug', clicks: { $sum: 1 } } },
        { $sort: { clicks: -1 } },
        { $limit: 1 }
      ]),
      ClickEvent.aggregate([
        { $match: humanFilter },
        {
          $group: {
            _id: { $dateToString: { format: '%Y-%m-%d', date: '$occurredAt' } },
            clicks: { $sum: 1 }
          }
        },
        { $sort: { _id: 1 } }
      ]),
      ClickEvent.aggregate([
        { $match: humanFilter },
        { $group: { _id: '$country', clicks: { $sum: 1 } } },
        { $sort: { clicks: -1 } },
        { $limit: 10 }
      ]),
      ClickEvent.aggregate([
        { $match: prevHumanFilter },
        { $group: { _id: '$country', clicks: { $sum: 1 } } }
      ]),
      ClickEvent.find(baseFilter).sort({ occurredAt: -1 }).limit(30).lean()
    ]);

    const prevCountryMap = new Map(prevCountriesAgg.map((c) => [c._id, c.clicks]));
    const countries = countriesAgg.map((c) => {
      const info = getCountryInfo(c._id);
      const prev = prevCountryMap.get(c._id) || 0;
      return {
        code: info.code,
        name: info.name,
        flagIcon: info.flagIcon,
        clicks: c.clicks,
        percentage: humanClicksPeriod ? Math.round((c.clicks / humanClicksPeriod) * 100) : 0,
        trend: calcTrend(c.clicks, prev)
      };
    });

    const topLink = topLinkAgg[0] ? { slug: topLinkAgg[0]._id, clicks: topLinkAgg[0].clicks } : null;

    return res.json({
      kpis: {
        humanClicksPeriod,
        humanClicksTrend: calcTrend(humanClicksPeriod, prevHumanClicks),
        uniqueVisitors: uniqueIps.length,
        today: todayCount,
        last7d: last7dCount,
        last30d: last30dCount,
        botClicksBlocked,
        activeLinks,
        topLink
      },
      byDay: byDayAgg.map((d) => ({ date: d._id, clicks: d.clicks })),
      countries,
      recentClicks: recentDocs.map(mapRecentClick)
    });
  } catch (err) {
    return next(err);
  }
});

// ============================================================================
// GET /api/analytics/links/:id — Métricas detalhadas de um subdomínio
// ============================================================================
router.get('/links/:id', async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ error: 'ID de link inválido.' });
    }

    const link = await Link.findOne({ _id: id, userId: req.user.uid }).lean();
    if (!link) {
      return res.status(404).json({ error: 'Link não encontrado.' });
    }

    const { start, end } = resolvePeriodRange(req.query.period || '30d', req.query.from, req.query.to);
    const baseFilter = buildEventFilter(req.user.uid, req.query, start, end, link._id);
    const humanFilter = { ...baseFilter, isBot: false };

    const [
      humanClicks,
      botClicks,
      uniqueIps,
      byDayAgg,
      countriesAgg,
      channelsAgg,
      referrersAgg,
      devicesAgg,
      browsersAgg,
      citiesAgg,
      osAgg,
      recentDocs
    ] = await Promise.all([
      ClickEvent.countDocuments(humanFilter),
      ClickEvent.countDocuments({ ...baseFilter, isBot: true }),
      ClickEvent.distinct('ipHash', humanFilter),
      ClickEvent.aggregate([
        { $match: humanFilter },
        {
          $group: {
            _id: { $dateToString: { format: '%Y-%m-%d', date: '$occurredAt' } },
            clicks: { $sum: 1 }
          }
        },
        { $sort: { _id: 1 } }
      ]),
      ClickEvent.aggregate([
        { $match: humanFilter },
        { $group: { _id: '$country', clicks: { $sum: 1 } } },
        { $sort: { clicks: -1 } },
        { $limit: 10 }
      ]),
      ClickEvent.aggregate([
        { $match: humanFilter },
        { $group: { _id: '$channel', clicks: { $sum: 1 } } },
        { $sort: { clicks: -1 } }
      ]),
      ClickEvent.aggregate([
        { $match: humanFilter },
        { $group: { _id: '$referrerDomain', clicks: { $sum: 1 } } },
        { $sort: { clicks: -1 } },
        { $limit: 10 }
      ]),
      ClickEvent.aggregate([
        { $match: humanFilter },
        { $group: { _id: '$deviceType', clicks: { $sum: 1 } } },
        { $sort: { clicks: -1 } }
      ]),
      ClickEvent.aggregate([
        { $match: humanFilter },
        { $group: { _id: '$browser', clicks: { $sum: 1 } } },
        { $sort: { clicks: -1 } },
        { $limit: 8 }
      ]),
      ClickEvent.aggregate([
        { $match: { ...humanFilter, city: { $ne: '' } } },
        { $group: { _id: '$city', clicks: { $sum: 1 } } },
        { $sort: { clicks: -1 } },
        { $limit: 8 }
      ]),
      ClickEvent.aggregate([
        { $match: humanFilter },
        { $group: { _id: '$os', clicks: { $sum: 1 } } },
        { $sort: { clicks: -1 } },
        { $limit: 8 }
      ]),
      ClickEvent.find(baseFilter).sort({ occurredAt: -1 }).limit(50).lean()
    ]);

    const total = humanClicks + botClicks;
    const botRate = total ? Number(((botClicks / total) * 100).toFixed(1)) : 0;

    return res.json({
      link: {
        _id: link._id,
        slug: link.slug,
        title: link.title,
        shortUrl: buildShortUrl(link.slug),
        destinationUrl: link.destinationUrl
      },
      summary: {
        humanClicks,
        uniqueVisitors: uniqueIps.length,
        botClicks,
        botRate
      },
      byDay: byDayAgg.map((d) => ({ date: d._id, clicks: d.clicks })),
      countries: countriesAgg.map((c) => {
        const info = getCountryInfo(c._id);
        return { code: info.code, name: info.name, flagIcon: info.flagIcon, clicks: c.clicks };
      }),
      channels: channelsAgg.map((c) => ({ name: c._id || 'direct', clicks: c.clicks })),
      referrers: referrersAgg.map((r) => ({ domain: r._id || 'direct', clicks: r.clicks })),
      devices: devicesAgg.map((d) => ({ name: d._id || 'unknown', clicks: d.clicks })),
      browsers: browsersAgg.map((b) => ({ name: b._id || 'Desconhecido', clicks: b.clicks })),
      cities: citiesAgg.map((c) => ({ city: c._id, clicks: c.clicks })),
      os: osAgg.map((o) => ({ name: o._id || 'Desconhecido', clicks: o.clicks })),
      recentClicks: recentDocs.map(mapRecentClick)
    });
  } catch (err) {
    return next(err);
  }
});

// ============================================================================
// GET /api/analytics/export — Exportação CSV de eventos
// ============================================================================
router.get('/export', async (req, res, next) => {
  try {
    const { start, end } = resolvePeriodRange(req.query.period || '30d', req.query.from, req.query.to);
    const linkId = req.query.linkId && mongoose.Types.ObjectId.isValid(req.query.linkId)
      ? req.query.linkId
      : null;

    const filter = buildEventFilter(req.user.uid, req.query, start, end, linkId);
    const events = await ClickEvent.find(filter).sort({ occurredAt: -1 }).limit(5000).lean();

    const header = [
      'Data/Hora',
      'Subdomínio',
      'País',
      'Cidade',
      'IP Público',
      'Canal',
      'Referrer',
      'Dispositivo',
      'Navegador',
      'Sistema',
      'Bot',
      'Categoria Bot'
    ].join(',');

    const rows = events.map((ev) =>
      [
        new Date(ev.occurredAt).toISOString(),
        ev.slug,
        ev.countryName,
        ev.city,
        ev.publicIp,
        ev.channel,
        ev.referrer || 'Acesso direto',
        ev.deviceType,
        ev.browser,
        ev.os,
        ev.isBot ? 'Sim' : 'Não',
        ev.botCategory || ''
      ]
        .map(escapeCsvCell)
        .join(',')
    );

    const csv = [header, ...rows].join('\n');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="linkflag-analytics.csv"');
    return res.send('\uFEFF' + csv);
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
