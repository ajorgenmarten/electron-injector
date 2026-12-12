import debug from 'debug';

const NAMESPACE = 'electron-injector';
const prodLogger = debug(`${NAMESPACE}:prod`);
const devLogger = debug(`${NAMESPACE}:dev`);

const appLogger = process.env.APP_LOGGER?.toLowerCase();

if (appLogger === 'true' || appLogger === '*') {
  debug.enable(`${NAMESPACE}:*`);
} else if (typeof appLogger === 'string' && appLogger.length > 0) {
  debug.enable(appLogger);
} else {
  debug.enable(`${NAMESPACE}:prod`);
}

/**
 * Este logger funciona siempre (namespace de prod habilitado por defecto).
 */
export const PROD_LOGGER = prodLogger;
/**
 * Este logger solo funciona si APP_LOGGER habilita el namespace de desarrollo.
 */
export const DEV_LOGGER = devLogger;
