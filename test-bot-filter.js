'use strict';

const assert = require('assert');

// Configura variáveis de ambiente para o contexto de teste
process.env.BASE_DOMAIN = 'go.seudominio.com';
process.env.APP_DOMAIN = 'app.seudominio.com';
process.env.ROOT_DOMAIN = 'seudominio.com';
process.env.PUBLIC_PROTOCOL = 'https';

const { validateSubdomain, validateDestinationUrl } = require('./validators');
const { detectBotRequest, isSocialPreviewBot } = require('./botFilter');
const { extractSubdomain, buildShortUrl, getCountryInfo } = require('./utils');
const { computeLinkStatus } = require('./linkService');

function runTests() {
  let passed = 0;

  function test(name, fn) {
    try {
      fn();
      passed += 1;
      console.log(`[PASS] ${name}`);
    } catch (err) {
      console.error(`[FAIL] ${name}: ${err.message}`);
      process.exitCode = 1;
    }
  }

  // 1. Extração de slug de segundo nível (minhaloja.go.seudominio.com -> "minhaloja")
  test('1. minhaloja.go.seudominio.com retorna slug = "minhaloja"', () => {
    const slug = extractSubdomain('minhaloja.go.seudominio.com', 'go.seudominio.com');
    assert.strictEqual(slug, 'minhaloja');
  });

  // 2. Painel e domínio raiz NÃO são tratados como subdomínio de link
  test('2. app.seudominio.com e seudominio.com não retornam slug de link', () => {
    assert.strictEqual(extractSubdomain('app.seudominio.com', 'go.seudominio.com'), null);
    assert.strictEqual(extractSubdomain('seudominio.com', 'go.seudominio.com'), null);
    assert.strictEqual(extractSubdomain('www.seudominio.com', 'go.seudominio.com'), null);
  });

  // 3. Validação de subdomínio válido/inválido (inclui bloqueio de "go" e pontos)
  test('3. Validação de subdomínio aceita válidos e bloqueia reservados/pontos/hífens duplos', () => {
    assert.strictEqual(validateSubdomain('minhaloja').valid, true);
    assert.strictEqual(validateSubdomain('promo-2026').valid, true);
    assert.strictEqual(validateSubdomain('go').valid, false);
    assert.strictEqual(validateSubdomain('www').valid, false);
    assert.strictEqual(validateSubdomain('app').valid, false);
    assert.strictEqual(validateSubdomain('minha.loja').valid, false);
    assert.strictEqual(validateSubdomain('minha--loja').valid, false);
    assert.strictEqual(validateSubdomain('-inicio').valid, false);
    assert.strictEqual(validateSubdomain('fim-').valid, false);
    assert.strictEqual(validateSubdomain('ab').valid, false);
  });

  // 4. Validação de estado de link inativo e expirado
  test('4. Link inativo retorna paused e link expirado retorna expired', () => {
    assert.strictEqual(computeLinkStatus({ isActive: false, expiresAt: null }), 'paused');
    assert.strictEqual(
      computeLinkStatus({ isActive: true, expiresAt: new Date(Date.now() - 60000) }),
      'expired'
    );
    assert.strictEqual(
      computeLinkStatus({ isActive: true, expiresAt: new Date(Date.now() + 60000) }),
      'active'
    );
  });

  // 5. Bloqueio de Googlebot
  test('5. Googlebot é bloqueado antes do redirecionamento e marcado como crawler', () => {
    const res = detectBotRequest({
      headers: {
        'user-agent': 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
        accept: 'text/html',
        'accept-language': 'en-US'
      },
      path: '/'
    });
    assert.strictEqual(res.isBot, true);
    assert.strictEqual(res.category, 'crawler');
  });

  // 6. Bloqueio de FacebookExternalHit (social preview)
  test('6. FacebookExternalHit é detetado como social_preview', () => {
    const res = detectBotRequest({
      headers: {
        'user-agent': 'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)',
        accept: '*/*'
      },
      path: '/'
    });
    assert.strictEqual(res.isBot, true);
    assert.strictEqual(isSocialPreviewBot(res), true);
  });

  // 7. Bloqueio de WhatsApp (social preview)
  test('7. WhatsApp é detetado como social_preview', () => {
    const res = detectBotRequest({
      headers: {
        'user-agent': 'WhatsApp/2.23.20.0 A',
        accept: 'text/html'
      },
      path: '/'
    });
    assert.strictEqual(res.isBot, true);
    assert.strictEqual(isSocialPreviewBot(res), true);
  });

  // 8. Bloqueio de Twitterbot
  test('8. Twitterbot é detetado como social_preview', () => {
    const res = detectBotRequest({
      headers: {
        'user-agent': 'Twitterbot/1.0',
        accept: 'text/html'
      },
      path: '/'
    });
    assert.strictEqual(res.isBot, true);
    assert.strictEqual(isSocialPreviewBot(res), true);
  });

  // 9. Bloqueio de curl
  test('9. curl é bloqueado como headless', () => {
    const res = detectBotRequest({
      headers: {
        'user-agent': 'curl/8.4.0',
        accept: '*/*'
      },
      path: '/'
    });
    assert.strictEqual(res.isBot, true);
    assert.strictEqual(res.category, 'headless');
  });

  // 10. Navegador humano legítimo NÃO é marcado como bot
  test('10. Navegador humano legítimo passa no filtro anti-bot', () => {
    const res = detectBotRequest({
      headers: {
        'user-agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        accept: 'text/html,application/xhtml+xml',
        'accept-language': 'pt-PT,pt;q=0.9'
      },
      path: '/'
    });
    assert.strictEqual(res.isBot, false);
    assert.strictEqual(res.category, null);
  });

  // 11. País identificado retorna nome em português e ícone Iconify (sem emoji)
  test('11. País retorna código ISO, nome e ícone Iconify circle-flags', () => {
    const mz = getCountryInfo('MZ');
    assert.strictEqual(mz.code, 'MZ');
    assert.strictEqual(mz.name, 'Moçambique');
    assert.strictEqual(mz.flagIcon, 'circle-flags:mz');

    const unknown = getCountryInfo('XX');
    assert.strictEqual(unknown.name, 'Desconhecido');
    assert.strictEqual(unknown.flagIcon, 'solar:global-bold-duotone');
  });

  // 12. Formato obrigatório do link exibido no painel
  test('12. buildShortUrl gera formato https://slug.go.seudominio.com', () => {
    assert.strictEqual(buildShortUrl('minhaloja'), 'https://minhaloja.go.seudominio.com');
  });

  // 13. Bloqueio de URLs de destino perigosos ou IPs privados
  test('13. validateDestinationUrl bloqueia javascript:, data: e IPs privados', () => {
    assert.strictEqual(validateDestinationUrl('javascript:alert(1)').valid, false);
    assert.strictEqual(validateDestinationUrl('data:text/html,abc').valid, false);
    assert.strictEqual(validateDestinationUrl('http://127.0.0.1/admin').valid, false);
    assert.strictEqual(validateDestinationUrl('http://192.168.1.10').valid, false);
    assert.strictEqual(validateDestinationUrl('https://example.com/oferta').valid, true);
  });

  console.log(`\nTotal de testes aprovados: ${passed}`);
}

runTests();
