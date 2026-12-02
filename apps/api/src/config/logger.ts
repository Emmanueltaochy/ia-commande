import { pino, type Logger } from 'pino';

export type { Logger };

export function createLogger(level: string): Logger {
  return pino({
    level,
    // Ne jamais laisser fuiter de secrets ou de jetons dans les logs.
    redact: {
      paths: [
        'client_secret',
        'access_token',
        '*.client_secret',
        '*.clientSecret',
        '*.access_token',
        'req.headers.authorization',
      ],
      censor: '[masqué]',
    },
  });
}
