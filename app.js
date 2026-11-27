'use strict';

const path = require('path');
const express = require('express');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');

const { sanitizeInputMiddleware, attachSession, requireAuth, errorHandler } = require('./middleware');
const { subdomainRedirectHandler } = require('./redirect');
const authRoutes = require('./routes-auth');
const linkRoutes = require('./routes-links');
const analyticsRoutes = require('./routes-analytics');

const app = express();

// Configuração de proxy reverso (Cloudflare, Nginx, Render, etc.)
app.set('trust proxy', Number(process.env.TRUST_PROXY || 1));

// Cabeçalhos de segurança HTTP (CSP ajustada para Iconify e Chart.js)
app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: [
          "'self'",
          'https://code.iconify.design',
          'https://cdn.jsdelivr.net'
        ],
        styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
        fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
        imgSrc: ["'self'", 'data:', 'https:'],
        connectSrc: [
          "'self'",
          'https://api.iconify.design',
          'https://api.simplesvg.com',
          'https://api.unisvg.com'
        ],
        frameAncestors: ["'none'"],
        objectSrc: ["'none'"]
      }
    },
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
    crossOriginEmbedderPolicy: false
  })
);

app.use(express.json({ limit: '100kb' }));
app.use(express.urlencoded({ extended: false, limit: '50kb' }));
app.use(cookieParser());
app.use(sanitizeInputMiddleware);
app.use(attachSession);

// 1. Roteamento de subdomínios (*.dominio.com) tem prioridade máxima
app.use(subdomainRedirectHandler);

// 2. Endpoint de verificação de saúde (healthcheck)
app.get('/health', (req, res) => {
  res.json({ status: 'ok', service: 'linkflag' });
});

// 3. Rotas da API REST
app.use('/api/auth', authRoutes);
app.use('/api/links', linkRoutes);
app.use('/api/analytics', analyticsRoutes);

// 4. Ficheiros estáticos permitidos explicitamente (evita expor ficheiros do servidor na raiz)
const PUBLIC_ASSETS = new Set([
  'styles.css',
  'auth-client.js',
  'dashboard.js',
  'links-client.js',
  'analytics-client.js'
]);

app.get('/:asset', (req, res, next) => {
  const filename = req.params.asset;
  if (PUBLIC_ASSETS.has(filename)) {
    return res.sendFile(path.join(__dirname, filename));
  }
  return next();
});

// 5. Rotas das páginas HTML do painel
app.get('/', (req, res) => {
  if (req.user) {
    return res.redirect('/dashboard');
  }
  return res.redirect('/login');
});

app.get('/login', (req, res) => {
  if (req.user) return res.redirect('/dashboard');
  return res.sendFile(path.join(__dirname, 'login.html'));
});

app.get('/register', (req, res) => {
  if (req.user) return res.redirect('/dashboard');
  return res.sendFile(path.join(__dirname, 'register.html'));
});

app.get('/dashboard', requireAuth, (req, res) => {
  return res.sendFile(path.join(__dirname, 'dashboard.html'));
});

app.get('/create-link', requireAuth, (req, res) => {
  return res.sendFile(path.join(__dirname, 'create-link.html'));
});

app.get('/link-details', requireAuth, (req, res) => {
  return res.sendFile(path.join(__dirname, 'link-details.html'));
});

// 404 para rotas não encontradas no domínio principal
app.use((req, res) => {
  if (req.originalUrl.startsWith('/api/')) {
    return res.status(404).json({ error: 'Endpoint não encontrado.' });
  }
  return res.status(404).send('Página não encontrada.');
});

// Tratamento centralizado de erros
app.use(errorHandler);

module.exports = app;
