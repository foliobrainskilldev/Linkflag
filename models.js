'use strict';

const mongoose = require('mongoose');
const { Schema } = mongoose;
const { REDIRECT_TYPES, TRAFFIC_CHANNELS } = require('./constants');

// ============================================================================
// 1. COLEÇÃO: users
// ============================================================================
const userSchema = new Schema(
  {
    username: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
      minlength: 3,
      maxlength: 30,
      match: /^[a-z0-9-]+$/
    },
    passwordHash: {
      type: String,
      required: true
    },
    role: {
      type: String,
      enum: ['user', 'admin'],
      default: 'user'
    },
    failedLoginAttempts: {
      type: Number,
      default: 0
    },
    lockUntil: {
      type: Date,
      default: null
    }
  },
  {
    timestamps: true,
    collection: 'users'
  }
);

userSchema.index({ username: 1 }, { unique: true });

// ============================================================================
// 2. COLEÇÃO: links
// ============================================================================
const linkSchema = new Schema(
  {
    userId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true
    },
    slug: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
      minlength: 3,
      maxlength: 63
    },
    fullSubdomain: {
      type: String,
      required: true,
      lowercase: true,
      trim: true
    },
    destinationUrl: {
      type: String,
      required: true,
      trim: true,
      maxlength: 2048
    },
    title: {
      type: String,
      trim: true,
      maxlength: 140,
      default: ''
    },
    socialDescription: {
      type: String,
      trim: true,
      maxlength: 300,
      default: ''
    },
    socialImageUrl: {
      type: String,
      trim: true,
      maxlength: 2048,
      default: ''
    },
    isActive: {
      type: Boolean,
      default: true,
      index: true
    },
    expiresAt: {
      type: Date,
      default: null,
      index: true
    },
    passwordProtected: {
      type: Boolean,
      default: false
    },
    linkPasswordHash: {
      type: String,
      default: null
    },
    redirectType: {
      type: Number,
      enum: REDIRECT_TYPES,
      default: 302
    }
  },
  {
    timestamps: true,
    collection: 'links'
  }
);

linkSchema.index({ slug: 1 }, { unique: true });
linkSchema.index({ userId: 1, createdAt: -1 });
linkSchema.index({ isActive: 1, expiresAt: 1 });

// ============================================================================
// 3. COLEÇÃO: click_events
// ============================================================================
const clickEventSchema = new Schema(
  {
    linkId: {
      type: Schema.Types.ObjectId,
      ref: 'Link',
      required: true
    },
    slug: {
      type: String,
      required: true,
      lowercase: true
    },
    userId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true
    },
    occurredAt: {
      type: Date,
      required: true,
      default: Date.now
    },
    country: {
      type: String,
      default: 'ZZ',
      uppercase: true,
      maxlength: 2
    },
    countryName: {
      type: String,
      default: 'Desconhecido'
    },
    city: {
      type: String,
      default: ''
    },
    referrer: {
      type: String,
      default: ''
    },
    referrerDomain: {
      type: String,
      default: 'direct',
      lowercase: true
    },
    channel: {
      type: String,
      enum: TRAFFIC_CHANNELS,
      default: 'direct'
    },
    deviceType: {
      type: String,
      enum: ['desktop', 'mobile', 'tablet', 'bot', 'unknown'],
      default: 'unknown'
    },
    browser: {
      type: String,
      default: 'Desconhecido'
    },
    os: {
      type: String,
      default: 'Desconhecido'
    },
    ipHash: {
      type: String,
      required: true
    },
    userAgentHash: {
      type: String,
      required: true
    },
    isBot: {
      type: Boolean,
      default: false,
      index: true
    },
    botCategory: {
      type: String,
      enum: ['crawler', 'social_preview', 'security_scanner', 'headless', 'unknown', null],
      default: null
    },
    createdAt: {
      type: Date,
      default: Date.now
    }
  },
  {
    versionKey: false,
    collection: 'click_events'
  }
);

clickEventSchema.index({ linkId: 1, occurredAt: -1 });
clickEventSchema.index({ userId: 1, occurredAt: -1 });
clickEventSchema.index({ country: 1 });
clickEventSchema.index({ referrerDomain: 1 });
clickEventSchema.index({ userId: 1, isBot: 1, occurredAt: -1 });

// TTL opcional para expiração automática de eventos antigos (política de retenção)
const retentionDays = Number(process.env.CLICK_EVENTS_TTL_DAYS || 180);
if (retentionDays > 0) {
  clickEventSchema.index({ createdAt: 1 }, { expireAfterSeconds: retentionDays * 86400 });
}

// ============================================================================
// 4. COLEÇÃO: daily_link_stats (contadores agregados otimizados)
// ============================================================================
const dailyLinkStatSchema = new Schema(
  {
    linkId: {
      type: Schema.Types.ObjectId,
      ref: 'Link',
      required: true
    },
    userId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true
    },
    date: {
      type: String, // YYYY-MM-DD (UTC)
      required: true
    },
    country: {
      type: String,
      default: 'ZZ',
      uppercase: true
    },
    totalClicks: {
      type: Number,
      default: 0
    },
    uniqueVisitors: {
      type: Number,
      default: 0
    },
    botClicks: {
      type: Number,
      default: 0
    },
    // Conjunto limitado de hashes de IP do dia para contagem de visitantes únicos
    uniqueIpHashes: {
      type: [String],
      default: [],
      select: false
    }
  },
  {
    timestamps: true,
    collection: 'daily_link_stats'
  }
);

dailyLinkStatSchema.index({ linkId: 1, date: 1, country: 1 }, { unique: true });
dailyLinkStatSchema.index({ userId: 1, date: -1 });

// ============================================================================
// 5. COLEÇÃO AUXILIAR: bot_rules (regras dinâmicas de bots atualizáveis no banco)
// ============================================================================
const botRuleSchema = new Schema(
  {
    pattern: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true
    },
    category: {
      type: String,
      enum: ['crawler', 'social_preview', 'security_scanner', 'headless', 'unknown'],
      default: 'crawler'
    },
    isActive: {
      type: Boolean,
      default: true
    }
  },
  {
    timestamps: true,
    collection: 'bot_rules'
  }
);

const User = mongoose.model('User', userSchema);
const Link = mongoose.model('Link', linkSchema);
const ClickEvent = mongoose.model('ClickEvent', clickEventSchema);
const DailyLinkStat = mongoose.model('DailyLinkStat', dailyLinkStatSchema);
const BotRule = mongoose.model('BotRule', botRuleSchema);

module.exports = {
  User,
  Link,
  ClickEvent,
  DailyLinkStat,
  BotRule
};
