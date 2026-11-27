'use strict';

/**
 * Constantes globais do LinkFlag.
 * Todos os ícones utilizam a biblioteca Iconify (Solar para interface e Circle Flags para países).
 */

// Subdomínios reservados que nunca podem ser criados pelos utilizadores
const RESERVED_SUBDOMAINS = Object.freeze([
  'www',
  'api',
  'app',
  'admin',
  'dashboard',
  'mail',
  'smtp',
  'ftp',
  'cdn',
  'static',
  'assets',
  'auth',
  'login',
  'signup',
  'register',
  'help',
  'support',
  'status',
  'docs',
  'blog',
  'null',
  'undefined',
  'root',
  'system',
  'localhost',
  'go'
]);

const REDIRECT_TYPES = Object.freeze([301, 302, 307]);

const TRAFFIC_CHANNELS = Object.freeze([
  'direct',
  'social',
  'search',
  'email',
  'qr_code',
  'other'
]);

const BOT_CATEGORIES = Object.freeze({
  CRAWLER: 'crawler',
  SOCIAL_PREVIEW: 'social_preview',
  SECURITY_SCANNER: 'security_scanner',
  HEADLESS: 'headless',
  UNKNOWN: 'unknown'
});

const DEFAULT_BOT_SIGNATURES = Object.freeze([
  { pattern: 'googlebot', category: 'crawler' },
  { pattern: 'bingbot', category: 'crawler' },
  { pattern: 'baiduspider', category: 'crawler' },
  { pattern: 'yandexbot', category: 'crawler' },
  { pattern: 'duckduckbot', category: 'crawler' },
  { pattern: 'slurp', category: 'crawler' },
  { pattern: 'ahrefsbot', category: 'crawler' },
  { pattern: 'semrushbot', category: 'crawler' },
  { pattern: 'majestic', category: 'crawler' },
  { pattern: 'mj12bot', category: 'crawler' },
  { pattern: 'petalbot', category: 'crawler' },
  { pattern: 'applebot', category: 'crawler' },
  { pattern: 'sogou', category: 'crawler' },
  { pattern: 'exabot', category: 'crawler' },
  { pattern: 'ia_archiver', category: 'crawler' },
  { pattern: 'bytespider', category: 'crawler' },
  { pattern: 'gptbot', category: 'crawler' },
  { pattern: 'claudebot', category: 'crawler' },
  { pattern: 'ccbot', category: 'crawler' },

  { pattern: 'facebookexternalhit', category: 'social_preview' },
  { pattern: 'facebot', category: 'social_preview' },
  { pattern: 'twitterbot', category: 'social_preview' },
  { pattern: 'linkedinbot', category: 'social_preview' },
  { pattern: 'whatsapp', category: 'social_preview' },
  { pattern: 'telegrambot', category: 'social_preview' },
  { pattern: 'slackbot', category: 'social_preview' },
  { pattern: 'discordbot', category: 'social_preview' },
  { pattern: 'skypeuripreview', category: 'social_preview' },
  { pattern: 'embedly', category: 'social_preview' },
  { pattern: 'pinterestbot', category: 'social_preview' },
  { pattern: 'redditbot', category: 'social_preview' },
  { pattern: 'viber', category: 'social_preview' },
  { pattern: 'line-poker', category: 'social_preview' },
  { pattern: 'kakaotalk-scrap', category: 'social_preview' },

  { pattern: 'headless', category: 'headless' },
  { pattern: 'puppeteer', category: 'headless' },
  { pattern: 'playwright', category: 'headless' },
  { pattern: 'phantomjs', category: 'headless' },
  { pattern: 'selenium', category: 'headless' },
  { pattern: 'scrapy', category: 'headless' },
  { pattern: 'curl/', category: 'headless' },
  { pattern: 'wget/', category: 'headless' },
  { pattern: 'python-requests', category: 'headless' },
  { pattern: 'python-urllib', category: 'headless' },
  { pattern: 'axios/', category: 'headless' },
  { pattern: 'node-fetch', category: 'headless' },
  { pattern: 'undici', category: 'headless' },
  { pattern: 'go-http-client', category: 'headless' },
  { pattern: 'java/', category: 'headless' },
  { pattern: 'okhttp', category: 'headless' },
  { pattern: 'libwww-perl', category: 'headless' },
  { pattern: 'prefetch', category: 'headless' },

  { pattern: 'nikto', category: 'security_scanner' },
  { pattern: 'sqlmap', category: 'security_scanner' },
  { pattern: 'nmap', category: 'security_scanner' },
  { pattern: 'masscan', category: 'security_scanner' },
  { pattern: 'zgrab', category: 'security_scanner' },
  { pattern: 'censys', category: 'security_scanner' },
  { pattern: 'shodan', category: 'security_scanner' },
  { pattern: 'nuclei', category: 'security_scanner' },
  { pattern: 'wpscan', category: 'security_scanner' },
  { pattern: 'acunetix', category: 'security_scanner' },
  { pattern: 'nessus', category: 'security_scanner' },
  { pattern: 'virustotal', category: 'security_scanner' }
]);

const SOCIAL_DOMAINS = Object.freeze([
  'facebook.com', 'fb.com', 'm.facebook.com', 'l.facebook.com', 'lm.facebook.com',
  'instagram.com', 'l.instagram.com',
  't.co', 'twitter.com', 'x.com',
  'linkedin.com', 'lnkd.in',
  'tiktok.com', 'vm.tiktok.com',
  'youtube.com', 'youtu.be',
  'pinterest.com', 'pin.it',
  'reddit.com', 'old.reddit.com',
  'whatsapp.com', 'wa.me', 'web.whatsapp.com',
  't.me', 'telegram.org', 'web.telegram.org',
  'discord.com', 'discord.gg',
  'threads.net', 'snapchat.com', 'kwai.com'
]);

const SEARCH_DOMAINS = Object.freeze([
  'google.', 'bing.com', 'yahoo.com', 'duckduckgo.com',
  'baidu.com', 'yandex.', 'ecosia.org', 'startpage.com',
  'search.brave.com', 'qwant.com', 'sapo.pt'
]);

const EMAIL_DOMAINS = Object.freeze([
  'mail.google.com', 'outlook.live.com', 'outlook.office.com',
  'mail.yahoo.com', 'mail.proton.me', 'webmail.', 'roundcube'
]);

const DANGEROUS_PROTOCOLS = Object.freeze([
  'javascript:',
  'data:',
  'file:',
  'about:',
  'vbscript:',
  'blob:',
  'ftp:'
]);

const COUNTRY_NAMES_PT = Object.freeze({
  MZ: 'Moçambique',
  BR: 'Brasil',
  PT: 'Portugal',
  AO: 'Angola',
  CV: 'Cabo Verde',
  GW: 'Guiné-Bissau',
  ST: 'São Tomé e Príncipe',
  TL: 'Timor-Leste',
  US: 'Estados Unidos',
  GB: 'Reino Unido',
  CA: 'Canadá',
  ES: 'Espanha',
  FR: 'França',
  DE: 'Alemanha',
  IT: 'Itália',
  NL: 'Países Baixos',
  BE: 'Bélgica',
  CH: 'Suíça',
  IE: 'Irlanda',
  SE: 'Suécia',
  NO: 'Noruega',
  DK: 'Dinamarca',
  PL: 'Polónia',
  ZA: 'África do Sul',
  NG: 'Nigéria',
  KE: 'Quénia',
  EG: 'Egito',
  MA: 'Marrocos',
  TZ: 'Tanzânia',
  ZW: 'Zimbabué',
  MW: 'Malawi',
  AR: 'Argentina',
  CL: 'Chile',
  CO: 'Colômbia',
  MX: 'México',
  PE: 'Peru',
  UY: 'Uruguai',
  PY: 'Paraguai',
  JP: 'Japão',
  CN: 'China',
  IN: 'Índia',
  KR: 'Coreia do Sul',
  AU: 'Austrália',
  NZ: 'Nova Zelândia',
  AE: 'Emirados Árabes Unidos',
  SA: 'Arábia Saudita',
  TR: 'Turquia',
  RU: 'Rússia',
  UA: 'Ucrânia',
  IL: 'Israel',
  SG: 'Singapura',
  ID: 'Indonésia',
  PH: 'Filipinas',
  TH: 'Tailândia',
  VN: 'Vietname'
});

const ICONIFY_ICONS = Object.freeze({
  UNKNOWN_COUNTRY: 'solar:global-bold-duotone',
  FLAG_PREFIX: 'circle-flags:',
  BOT: 'solar:shield-warning-bold-duotone',
  LINK: 'solar:link-round-bold-duotone',
  CHART: 'solar:chart-2-bold-duotone',
  LOCK: 'solar:lock-password-bold-duotone'
});

module.exports = {
  RESERVED_SUBDOMAINS,
  REDIRECT_TYPES,
  TRAFFIC_CHANNELS,
  BOT_CATEGORIES,
  DEFAULT_BOT_SIGNATURES,
  SOCIAL_DOMAINS,
  SEARCH_DOMAINS,
  EMAIL_DOMAINS,
  DANGEROUS_PROTOCOLS,
  COUNTRY_NAMES_PT,
  ICONIFY_ICONS
};
