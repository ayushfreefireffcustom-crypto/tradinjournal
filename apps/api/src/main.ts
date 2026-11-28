/**
 * API entrypoint: load config, build the app, listen, and shut down gracefully.
 */
import { env } from '@tradinjournal/config';
import { logger } from '@tradinjournal/logger';
import { createApp } from './app.js';
import { startInProcessScheduler, stopInProcessScheduler } from './scheduler.js';

// The sign-in secret also signs referral cookies. A development value in production
// would let anyone forge both, so the API doesn't start with one.
const DEV_SECRET = 'dev-secret-change-in-production';
if (env.NODE_ENV === 'production' && (env.AUTH_SECRET === DEV_SECRET || env.AUTH_SECRET.length < 32)) {
  logger.error('[boot] AUTH_SECRET is missing, short or the development default. Set a random value of 32+ characters and restart.');
  process.exit(1);
}
if (env.NODE_ENV === 'production' && env.MT5_BRIDGE_SHARED_SECRET === DEV_SECRET) {
  logger.error('[boot] MT5_BRIDGE_SHARED_SECRET is the development default. Set a random value on the API and the bridge.');
}

const app = createApp();

const server = app.listen(env.API_PORT, env.API_HOST, () => {
  logger.info(`API listening on http://${env.API_HOST}:${env.API_PORT} [${env.NODE_ENV}]`);
  startInProcessScheduler();
  // Soft gate: without a working house partner nobody without a partner can ever be confirmed.
  if (env.PLATFORM_ACCESS_ENABLED && env.ACCESS_SOFT_GATE) {
    void import('./modules/partners/ib/elefin/verify.js').then(async m => {
      if (!(await m.housePartner())) logger.error('[boot] ACCESS_SOFT_GATE is on but ACCESS_HOUSE_PARTNER_CODE is unset or not an active partner: traders without a partner can’t be checked with Elefin.');
    }).catch(() => {});
  }
});

function shutdown(signal: string): void {
  logger.info(`${signal} received — shutting down`);
  stopInProcessScheduler();
  server.close(() => {
    logger.info('HTTP server closed');
    process.exit(0);
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
// Stray errors go through the logger (which masks secrets), not Node's raw stderr
// dump. A stray rejection is logged and the API carries on; a thrown exception
// still ends the process (the platform restarts it).
process.on('unhandledRejection', (err) => logger.error('[process] unhandled rejection', { err }));
process.on('uncaughtException', (err) => {
  logger.error('[process] uncaught exception', { err });
  setTimeout(() => process.exit(1), 200);
});
