'use strict';

const mongoose = require('mongoose');
const Redis = require('ioredis');
const { LRUCache } = require('lru-cache');
const { logger } = require('./utils');

let redisClient = null;

// Cache em memória (fallback automático caso REDIS_URL não esteja configurado)
const memoryCache = new LRUCache({
  max: 5000,
  ttl: (Number(process.env.LINK_CACHE_TTL_SECONDS) || 60) * 1000
});

/**
 * Conecta ao MongoDB com Mongoose e garante criação de índices.
 */
async function connectMongoDB() {
  const uri = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/linkflag';

  mongoose.set('strictQuery', true);

  mongoose.connection.on('connected', () => {
    logger.info('MongoDB conectado com sucesso');
  });

  mongoose.connection.on('error', (err) => {
    logger.error({ err: err.message }, 'Erro na conexão MongoDB');
  });

  mongoose.connection.on('disconnected', () => {
    logger.warn('MongoDB desconectado');
  });

  await mongoose.connect(uri, {
    maxPoolSize: 20,
    serverSelectionTimeoutMS: 5000,
    socketTimeoutMS: 45000
  });

  return mongoose.connection;
}

/**
 * Inicializa Redis opcional se REDIS_URL estiver definido.
 */
function initRedis() {
  const redisUrl = (process.env.REDIS_URL || '').trim();
  if (!redisUrl) {
    logger.info('REDIS_URL não definido; a usar cache LRU em memória');
    return null;
  }

  try {
    redisClient = new Redis(redisUrl, {
      maxRetriesPerRequest: 2,
      enableReadyCheck: true,
      lazyConnect: true
    });

    redisClient.on('connect', () => logger.info('Redis conectado'));
    redisClient.on('error', (err) => {
      logger.warn({ err: err.message }, 'Falha no Redis; fallback para cache em memória');
    });

    redisClient.connect().catch((err) => {
      logger.warn({ err: err.message }, 'Não foi possível conectar ao Redis na inicialização');
    });
  } catch (err) {
    logger.warn({ err: err.message }, 'Erro ao instanciar cliente Redis');
    redisClient = null;
  }

  return redisClient;
}

/**
 * Obtém um valor do cache (Redis com fallback para LRU em memória).
 */
async function cacheGet(key) {
  if (redisClient && redisClient.status === 'ready') {
    try {
      const data = await redisClient.get(key);
      return data ? JSON.parse(data) : null;
    } catch (err) {
      logger.debug({ err: err.message, key }, 'Erro ao ler cache Redis');
    }
  }
  const memVal = memoryCache.get(key);
  return memVal !== undefined ? memVal : null;
}

/**
 * Grava um valor no cache com TTL em segundos.
 */
async function cacheSet(key, value, ttlSeconds = Number(process.env.LINK_CACHE_TTL_SECONDS) || 60) {
  memoryCache.set(key, value, { ttl: ttlSeconds * 1000 });

  if (redisClient && redisClient.status === 'ready') {
    try {
      await redisClient.set(key, JSON.stringify(value), 'EX', ttlSeconds);
    } catch (err) {
      logger.debug({ err: err.message, key }, 'Erro ao gravar cache Redis');
    }
  }
}

/**
 * Invalida uma chave específica no cache (usado ao editar, pausar ou excluir links).
 */
async function cacheDel(key) {
  memoryCache.delete(key);

  if (redisClient && redisClient.status === 'ready') {
    try {
      await redisClient.del(key);
    } catch (err) {
      logger.debug({ err: err.message, key }, 'Erro ao remover chave no Redis');
    }
  }
}

/**
 * Encerra conexões de forma limpa no shutdown do servidor.
 */
async function disconnectAll() {
  if (redisClient) {
    try {
      await redisClient.quit();
    } catch {
      redisClient.disconnect();
    }
  }
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
}

module.exports = {
  connectMongoDB,
  initRedis,
  cacheGet,
  cacheSet,
  cacheDel,
  disconnectAll,
  getRedisClient: () => redisClient
};
