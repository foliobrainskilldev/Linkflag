'use strict';

const { LRUCache } = require('lru-cache');
const { getCountryInfo, isPrivateOrReservedIp, logger } = require('./utils');

// Cache de GeoIP em memória (24 horas) para evitar chamadas repetidas por IP
const geoCache = new LRUCache({
  max: 20000,
  ttl: 24 * 60 * 60 * 1000
});

/**
 * Determina país e cidade a partir da requisição e do IP.
 * Prioridade:
 *   1. Cabeçalhos confiáveis de plataforma (Cloudflare CF-IPCountry, Vercel, Fastly, CloudFront)
 *   2. Provedor GeoIP configurado (IPinfo / ipapi)
 *   3. Fallback seguro: Desconhecido (ZZ)
 * Nunca confia no idioma do navegador (Accept-Language).
 */
async function resolveGeoLocation(req, clientIp) {
  const headers = (req && req.headers) || {};

  // 1. Prioridade máxima: cabeçalho de geolocalização da plataforma (ex.: Cloudflare)
  const platformCountry =
    headers['cf-ipcountry'] ||
    headers['x-vercel-ip-country'] ||
    headers['cloudfront-viewer-country'] ||
    headers['x-country-code'];

  const platformCity =
    headers['cf-ipcity'] ||
    headers['x-vercel-ip-city'] ||
    '';

  if (platformCountry && typeof platformCountry === 'string') {
    const info = getCountryInfo(platformCountry);
    if (info.code !== 'ZZ') {
      return {
        country: info.code,
        countryName: info.name,
        flagIcon: info.flagIcon,
        city: typeof platformCity === 'string' ? decodeSafeCity(platformCity) : ''
      };
    }
  }

  // Se não houver IP válido ou for IP privado/local, retorna Desconhecido
  if (!clientIp || isPrivateOrReservedIp(clientIp)) {
    const fallback = getCountryInfo('ZZ');
    return {
      country: fallback.code,
      countryName: fallback.name,
      flagIcon: fallback.flagIcon,
      city: ''
    };
  }

  // 2. Verifica cache local
  const cached = geoCache.get(clientIp);
  if (cached) return cached;

  // 3. Consulta provedor GeoIP externo configurado (com timeout curto de 1.5s)
  const provider = (process.env.GEOIP_PROVIDER || 'none').toLowerCase();
  let resolved = null;

  if (provider === 'ipinfo') {
    resolved = await lookupIpInfo(clientIp);
  } else if (provider === 'ipapi') {
    resolved = await lookupIpApi(clientIp);
  }

  if (!resolved) {
    const unknown = getCountryInfo('ZZ');
    resolved = {
      country: unknown.code,
      countryName: unknown.name,
      flagIcon: unknown.flagIcon,
      city: ''
    };
  }

  geoCache.set(clientIp, resolved);
  return resolved;
}

/**
 * Consulta a API IPinfo (https://ipinfo.io) com suporte a token opcional.
 */
async function lookupIpInfo(ip) {
  const token = (process.env.IPINFO_TOKEN || '').trim();
  const url = token
    ? `https://ipinfo.io/${encodeURIComponent(ip)}/json?token=${encodeURIComponent(token)}`
    : `https://ipinfo.io/${encodeURIComponent(ip)}/json`;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1500);
    const res = await fetch(url, { signal: controller.signal });
    clearTimeout(timer);

    if (!res.ok) return null;
    const data = await res.json();
    const info = getCountryInfo(data.country);
    return {
      country: info.code,
      countryName: info.name,
      flagIcon: info.flagIcon,
      city: typeof data.city === 'string' ? data.city.slice(0, 80) : ''
    };
  } catch (err) {
    logger.debug({ err: err.message }, 'Falha na consulta IPinfo');
    return null;
  }
}

/**
 * Consulta a API ipapi.co como alternativa.
 */
async function lookupIpApi(ip) {
  const url = `https://ipapi.co/${encodeURIComponent(ip)}/json/`;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1500);
    const res = await fetch(url, { signal: controller.signal });
    clearTimeout(timer);

    if (!res.ok) return null;
    const data = await res.json();
    const info = getCountryInfo(data.country_code);
    return {
      country: info.code,
      countryName: info.name,
      flagIcon: info.flagIcon,
      city: typeof data.city === 'string' ? data.city.slice(0, 80) : ''
    };
  } catch (err) {
    logger.debug({ err: err.message }, 'Falha na consulta ipapi');
    return null;
  }
}

function decodeSafeCity(raw) {
  try {
    return decodeURIComponent(raw).slice(0, 80);
  } catch {
    return String(raw).slice(0, 80);
  }
}

module.exports = {
  resolveGeoLocation
};
