'use strict';

require('dotenv').config();

const { connectMongoDB, disconnectAll } = require('./db');
const { User, Link, BotRule } = require('./models');
const { hashPassword } = require('./auth');
const { logger } = require('./utils');

async function runSeed() {
  await connectMongoDB();

  const adminUsername = (process.env.ADMIN_USERNAME || 'admin-root').toLowerCase();
  const adminPassword = process.env.ADMIN_PASSWORD || 'AltereEstaSenhaForte123!';
  const baseDomain = (process.env.BASE_DOMAIN || 'go.seudominio.com').toLowerCase();

  let admin = await User.findOne({ username: adminUsername });
  if (!admin) {
    const passwordHash = await hashPassword(adminPassword);
    admin = await User.create({
      username: adminUsername,
      passwordHash,
      role: 'admin'
    });
    logger.info({ username: adminUsername }, 'Utilizador administrador criado');
  } else {
    logger.info({ username: adminUsername }, 'Utilizador administrador já existe');
  }

  // Link de demonstração no formato obrigatório *.go.seudominio.com
  const demoSlug = 'minhaloja';
  const existingLink = await Link.findOne({ slug: demoSlug });
  if (!existingLink) {
    await Link.create({
      userId: admin._id,
      slug: demoSlug,
      fullSubdomain: `${demoSlug}.${baseDomain}`,
      destinationUrl: 'https://example.com/loja',
      title: 'Minha Loja Oficial',
      socialDescription: 'Confira as ofertas especiais da nossa loja.',
      isActive: true,
      redirectType: 302
    });
    logger.info({ shortUrl: `https://${demoSlug}.${baseDomain}` }, 'Link de demonstração criado');
  }

  // Exemplo de regra dinâmica adicional de bot no banco
  await BotRule.updateOne(
    { pattern: 'custom-scraper-bot' },
    { $setOnInsert: { pattern: 'custom-scraper-bot', category: 'crawler', isActive: true } },
    { upsert: true }
  );

  logger.info('Seed concluído com sucesso');
  await disconnectAll();
}

runSeed().catch(async (err) => {
  logger.error({ err: err.message }, 'Erro ao executar seed');
  await disconnectAll();
  process.exit(1);
});
