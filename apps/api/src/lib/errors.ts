/** Erreur applicative portant un statut HTTP et un code stable, exploitable par les appelants. */
export class AppError extends Error {
  constructor(
    message: string,
    readonly statusCode: number = 500,
    readonly code: string = 'internal_error',
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = new.target.name;
  }
}

export class ConfigurationError extends AppError {
  constructor(message: string) {
    super(message, 500, 'configuration_error');
  }
}

export class DatabaseError extends AppError {
  constructor(operation: string, cause: unknown) {
    super(`Erreur base de données (${operation})`, 500, 'database_error', { cause });
  }
}

/**
 * Erreur renvoyée par Uber Direct (ou échec réseau en l'appelant).
 * `uberCode` reprend le champ `code` d'Uber (ex. `address_undeliverable`) : l'agent IA
 * s'en sert pour expliquer le problème au client plutôt que d'échouer en silence.
 */
export class UberDirectError extends AppError {
  constructor(
    message: string,
    readonly httpStatus: number | null,
    readonly uberCode: string,
    readonly metadata?: unknown,
    options?: ErrorOptions,
  ) {
    super(message, 502, 'uber_direct_error', options);
  }

  /** Erreur transitoire : un nouvel essai a des chances d'aboutir. */
  get retryable(): boolean {
    return this.httpStatus === null || this.httpStatus === 429 || this.httpStatus >= 500;
  }
}
