'use strict';

require('dotenv').config();

const app = require('./app');
const { connectMongoDB, initRedis, disconnectAll } = require('./db');
const { logger } = require('./utils');

const PORT = Number(process.env.PORT || 3000);
const HOST = '0.0.0.0';
let server;

async function startServer() {
  try {
    await connectMongoDB();
    initRedis();

    server = app.listen(PORT, HOST, () => {
      logger.info(
        {
          host: HOST,
          port: PORT,
          env: process.env.NODE_ENV || 'development',
          baseDomain: process.env.BASE_DOMAIN || 'go.seudominio.com',
          appDomain: process.env.APP_DOMAIN || 'app.seudominio.com',
          rootDomain: process.env.ROOT_DOMAIN || 'seudominio.com'
        },
        'Servidor LinkFlag iniciado'
      );
    });
  } catch (err) {
    logger.fatal({ err: err.message }, 'Falha crítica ao iniciar o LinkFlag');
    process.exit(1);
  }
}

async function shutdown(signal) {
  logger.info({ signal }, 'Encerrando servidor LinkFlag...');
  if (server) {
    server.close(async () => {
      await disconnectAll();
      process.exit(0);
    });
  } else {
    await disconnectAll();
    process.exit(0);
  }
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

startServer();
