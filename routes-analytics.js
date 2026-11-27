'use strict';

const express = require('express');
const mongoose = require('mongoose');
const { Link, ClickEvent } = require('./models');
const { resolvePeriodRange } = require('./analytics');
const { requireAuth } = require('./middleware');
const { getCountryInfo, escapeCsvField, buildShortUrl } = require('./utils');

const router = express.Router();
router.use(requireAuth);

/**
 * Constrói o filtro base do MongoDB Aggregation Pipeline a partir da query string.
 */
function buildBaseMatch(userId, query, start, end) {
  const match = {
    userId: new mongoose.Types.ObjectId(userId),
    occurredAt: { $gte: start, $lte: end }
  };

  if (query.linkId && mongoose.Types.ObjectId.isValid(query.linkId)) {
    match.linkId = new mongoose.Types.ObjectId(query.linkId);
  }
  if (query.country && /^[A-Za-z]{2}$/.test(query.country)) {
    match.country = query.country.toUpperCase();
  }
  if (query.device && ['desktop', 'mobile', 'tablet', 'unknown'].includes(query.device)) {
    match.deviceType = query.device;
  }
  if (query.channel && ['direct', 'social', 'search', 'email', 'qr_code', 'other'].includes(query.channel)) {
    match.channel = query.channel;
  }
  if (query.referrer && String(query.referrer).trim()) {
    match.referrerDomain = String(query.referrer).trim().toLowerCase();
  }

  return match;
}

/**
 * Calcula variação percentual entre período atual e anterior.
 */
function calcTrend(current, previous) {
  if (previous === 0) {
    return current > 0 ? 100 : 0;
  }
  return Math.round(((current - previous) / previous) * 100);
}

/**
 * GET /api/analytics/overview
 * Métricas gerais do dashboard (cliques humanos em destaque + bots bloqueados separados).
 */
router.get('/overview', async (req, res, next) => {
  try {
    const userId = req.user.uid;
    const { start, end, prevStart, prevEnd } = resolvePeriodRange(
      req.query.period,
      req.query.from,
      req.query.to
    );

    const currentMatch = buildBaseMatch(userId, req.query, start, end);
    const prevMatch = buildBaseMatch(userId, req.query, prevStart, prevEnd);

    const now = new Date();
    const startToday = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0));
    const start7d = new Date(now.getTime() - 7 * 86400 * 1000);
    const start30d = new Date(now.getTime() - 30 * 86400 * 1000);
    const userObjId = new mongoose.Types.ObjectId(userId);

    const [
      currentFacet,
      prevHumanCount,
      prevCountriesRaw,
      quickCounters,
      activeLinksCount,
      topLinkRaw
    ] = await Promise.all([
      ClickEvent.aggregate([
        { $match: currentMatch },
        {
          $facet: {
            summary: [
              {
                $group: {
                  _id: null,
                  humanClicks: { $sum: { $cond: [{ $eq: ['$isBot', false] }, 1, 0] } },
                  botClicks: { $sum: { $cond: [{ $eq: ['$isBot', true] }, 1, 0] } },
                  uniqueIps: { $addToSet: { $cond: [{ $eq: ['$isBot', false] }, '$ipHash', null] } }
                }
              }
            ],
            byDay: [
              { $match: { isBot: false } },
              {
                $group: {
                  _id: { $dateToString: { format: '%Y-%m-%d', date: '$occurredAt' } },
                  clicks: { $sum: 1 }
                }
              },
              { $sort: { _id: 1 } }
            ],
            countries: [
              { $match: { isBot: false } },
              { $group: { _id: '$country', clicks: { $sum: 1 } } },
              { $sort: { clicks: -1 } },
              { $limit: 20 }
            ],
            devices: [
              { $match: { isBot: false } },
              { $group: { _id: '$deviceType', clicks: { $sum: 1 } } },
              { $sort: { clicks: -1 } }
            ],
            channels: [
              { $match: { isBot: false } },
              { $group: { _id: '$channel', clicks: { $sum: 1 } } },
              { $sort: { clicks: -1 } }
            ],
            referrers: [
              { $match: { isBot: false } },
              { $group: { _id: '$referrerDomain', clicks: { $sum: 1 } } },
              { $sort: { clicks: -1 } },
              { $limit: 10 }
            ]
          }
        }
      ]),
      ClickEvent.countDocuments({ ...prevMatch, isBot: false }),
      ClickEvent.aggregate([
        { $match: { ...prevMatch, isBot: false } },
        { $group: { _id: '$country', clicks: { $sum: 1 } } }
      ]),
      ClickEvent.aggregate([
        { $match: { userId: userObjId, isBot: false } },
        {
          $group: {
            _id: null,
            totalAllTime: { $sum: 1 },
            today: { $sum: { $cond: [{ $gte: ['$occurredAt', startToday] }, 1, 0] } },
            last7d: { $sum: { $cond: [{ $gte: ['$occurredAt', start7d] }, 1, 0] } },
            last30d: { $sum: { $cond: [{ $gte: ['$occurredAt', start30d] }, 1, 0] } }
          }
        }
      ]),
      Link.countDocuments({
        userId,
        isActive: true,
        $or: [{ expiresAt: null }, { expiresAt: { $gt: now } }]
      }),
      ClickEvent.aggregate([
        { $match: { ...currentMatch, isBot: false } },
        { $group: { _id: '$linkId', slug: { $first: '$slug' }, clicks: { $sum: 1 } } },
        { $sort: { clicks: -1 } },
        { $limit: 1 }
      ])
    ]);

    const facet = currentFacet[0] || {};
    const summary = (facet.summary && facet.summary[0]) || { humanClicks: 0, botClicks: 0, uniqueIps: [] };
    const uniqueVisitors = (summary.uniqueIps || []).filter(Boolean).length;
    const totalHumanPeriod = summary.humanClicks || 0;

    const prevCountryMap = new Map(prevCountriesRaw.map((c) => [c._id, c.clicks]));
    const countries = (facet.countries || []).map((c) => {
      const info = getCountryInfo(c._id);
      const prevVal = prevCountryMap.get(c._id) || 0;
      return {
        code: info.code,
        name: info.name,
        flagIcon: info.flagIcon,
        clicks: c.clicks,
        percentage: totalHumanPeriod > 0 ? Math.round((c.clicks / totalHumanPeriod) * 1000) / 10 : 0,
        trend: calcTrend(c.clicks, prevVal)
      };
    });

    const qc = quickCounters[0] || { totalAllTime: 0, today: 0, last7d: 0, last30d: 0 };
    const topLink = topLinkRaw[0]
      ? {
          id: topLinkRaw[0]._id,
          slug: topLinkRaw[0].slug,
          shortUrl: buildShortUrl(topLinkRaw[0].slug),
          clicks: topLinkRaw[0].clicks
        }
      : null;

    return res.json({
      period: { start, end },
      kpis: {
        humanClicksPeriod: totalHumanPeriod,
        humanClicksTrend: calcTrend(totalHumanPeriod, prevHumanCount),
        uniqueVisitors,
        botClicksBlocked: summary.botClicks || 0,
        totalAllTime: qc.totalAllTime,
        today: qc.today,
        last7d: qc.last7d,
        last30d: qc.last30d,
        activeLinks: activeLinksCount,
        topLink
      },
      byDay: (facet.byDay || []).map((d) => ({ date: d._id, clicks: d.clicks })),
      countries,
      devices: (facet.devices || []).map((d) => ({ name: d._id, clicks: d.clicks })),
      channels: (facet.channels || []).map((c) => ({ name: c._id, clicks: c.clicks })),
      referrers: (facet.referrers || []).map((r) => ({ domain: r._id, clicks: r.clicks }))
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /api/analytics/links/:id
 * Métricas detalhadas de um link específico (incluindo cidades, navegadores, SO e últimos cliques).
 */
router.get('/links/:id', async (req, res, next) => {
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

    const { start, end, prevStart, prevEnd } = resolvePeriodRange(
      req.query.period,
      req.query.from,
      req.query.to
    );

    const baseQuery = { ...req.query, linkId: req.params.id };
    const currentMatch = buildBaseMatch(req.user.uid, baseQuery, start, end);
    const prevMatch = buildBaseMatch(req.user.uid, baseQuery, prevStart, prevEnd);

    const [facetRes, prevCountriesRaw, recentClicks] = await Promise.all([
      ClickEvent.aggregate([
        { $match: currentMatch },
        {
          $facet: {
            summary: [
              {
                $group: {
                  _id: null,
                  humanClicks: { $sum: { $cond: [{ $eq: ['$isBot', false] }, 1, 0] } },
                  botClicks: { $sum: { $cond: [{ $eq: ['$isBot', true] }, 1, 0] } },
                  uniqueIps: { $addToSet: { $cond: [{ $eq: ['$isBot', false] }, '$ipHash', null] } }
                }
              }
            ],
            byDay: [
              { $match: { isBot: false } },
              {
                $group: {
                  _id: { $dateToString: { format: '%Y-%m-%d', date: '$occurredAt' } },
                  clicks: { $sum: 1 }
                }
              },
              { $sort: { _id: 1 } }
            ],
            countries: [
              { $match: { isBot: false } },
              { $group: { _id: '$country', clicks: { $sum: 1 } } },
              { $sort: { clicks: -1 } }
            ],
            cities: [
              { $match: { isBot: false, city: { $ne: '' } } },
              { $group: { _id: { city: '$city', country: '$country' }, clicks: { $sum: 1 } } },
              { $sort: { clicks: -1 } },
              { $limit: 15 }
            ],
            referrers: [
              { $match: { isBot: false } },
              { $group: { _id: '$referrerDomain', clicks: { $sum: 1 } } },
              { $sort: { clicks: -1 } },
              { $limit: 15 }
            ],
            channels: [
              { $match: { isBot: false } },
              { $group: { _id: '$channel', clicks: { $sum: 1 } } },
              { $sort: { clicks: -1 } }
            ],
            devices: [
              { $match: { isBot: false } },
              { $group: { _id: '$deviceType', clicks: { $sum: 1 } } },
              { $sort: { clicks: -1 } }
            ],
            browsers: [
              { $match: { isBot: false } },
              { $group: { _id: '$browser', clicks: { $sum: 1 } } },
              { $sort: { clicks: -1 } },
              { $limit: 10 }
            ],
            os: [
              { $match: { isBot: false } },
              { $group: { _id: '$os', clicks: { $sum: 1 } } },
              { $sort: { clicks: -1 } },
              { $limit: 10 }
            ]
          }
        }
      ]),
      ClickEvent.aggregate([
        { $match: { ...prevMatch, isBot: false } },
        { $group: { _id: '$country', clicks: { $sum: 1 } } }
      ]),
      ClickEvent.find(currentMatch)
        .select('occurredAt country countryName city referrerDomain channel deviceType browser os isBot botCategory')
        .sort({ occurredAt: -1 })
        .limit(30)
        .lean()
    ]);

    const facet = facetRes[0] || {};
    const summary = (facet.summary && facet.summary[0]) || { humanClicks: 0, botClicks: 0, uniqueIps: [] };
    const humanClicks = summary.humanClicks || 0;
    const botClicks = summary.botClicks || 0;
    const totalTraffic = humanClicks + botClicks;
    const botRate = totalTraffic > 0 ? Math.round((botClicks / totalTraffic) * 1000) / 10 : 0;

    const prevCountryMap = new Map(prevCountriesRaw.map((c) => [c._id, c.clicks]));
    const countries = (facet.countries || []).map((c) => {
      const info = getCountryInfo(c._id);
      return {
        code: info.code,
        name: info.name,
        flagIcon: info.flagIcon,
        clicks: c.clicks,
        percentage: humanClicks > 0 ? Math.round((c.clicks / humanClicks) * 1000) / 10 : 0,
        trend: calcTrend(c.clicks, prevCountryMap.get(c._id) || 0)
      };
    });

    const cities = (facet.cities || []).map((c) => {
      const info = getCountryInfo(c._id.country);
      return {
        city: c._id.city,
        country: info.code,
        flagIcon: info.flagIcon,
        clicks: c.clicks
      };
    });

    return res.json({
      link: {
        ...link,
        shortUrl: buildShortUrl(link.slug)
      },
      summary: {
        humanClicks,
        uniqueVisitors: (summary.uniqueIps || []).filter(Boolean).length,
        botClicks,
        botRate
      },
      byDay: (facet.byDay || []).map((d) => ({ date: d._id, clicks: d.clicks })),
      countries,
      cities,
      referrers: (facet.referrers || []).map((r) => ({ domain: r._id, clicks: r.clicks })),
      channels: (facet.channels || []).map((c) => ({ name: c._id, clicks: c.clicks })),
      devices: (facet.devices || []).map((d) => ({ name: d._id, clicks: d.clicks })),
      browsers: (facet.browsers || []).map((b) => ({ name: b._id, clicks: b.clicks })),
      os: (facet.os || []).map((o) => ({ name: o._id, clicks: o.clicks })),
      recentClicks: recentClicks.map((rc) => {
        const info = getCountryInfo(rc.country);
        return {
          ...rc,
          countryName: info.name,
          flagIcon: info.flagIcon
        };
      })
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /api/analytics/export
 * Exporta relatório de cliques humanos em formato CSV (sem expor IPs).
 */
router.get('/export', async (req, res, next) => {
  try {
    const { start, end } = resolvePeriodRange(req.query.period, req.query.from, req.query.to);
    const match = buildBaseMatch(req.user.uid, req.query, start, end);
    match.isBot = false;

    const events = await ClickEvent.find(match)
      .select('occurredAt slug country countryName city referrerDomain channel deviceType browser os')
      .sort({ occurredAt: -1 })
      .limit(10000)
      .lean();

    const header = [
      'Data_UTC',
      'Subdominio',
      'Codigo_Pais',
      'Pais',
      'Cidade',
      'Referrer',
      'Canal',
      'Dispositivo',
      'Navegador',
      'Sistema_Operacional'
    ].join(',');

    const rows = events.map((ev) =>
      [
        escapeCsvField(new Date(ev.occurredAt).toISOString()),
        escapeCsvField(ev.slug),
        escapeCsvField(ev.country),
        escapeCsvField(ev.countryName),
        escapeCsvField(ev.city || ''),
        escapeCsvField(ev.referrerDomain),
        escapeCsvField(ev.channel),
        escapeCsvField(ev.deviceType),
        escapeCsvField(ev.browser),
        escapeCsvField(ev.os)
      ].join(',')
    );

    const csv = [header, ...rows].join('\n');
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', 'attachment; filename="linkflag-relatorio.csv"');
    return res.send(csv);
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
