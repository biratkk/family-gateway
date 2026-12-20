export class AppError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly details: Record<string, unknown> | undefined;

  constructor(statusCode: number, code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export function badRequest(code: string, message: string, details?: Record<string, unknown>): AppError {
  return new AppError(400, code, message, details);
}

export function unauthorized(message = 'Sign in to continue.'): AppError {
  return new AppError(401, 'unauthorized', message);
}

export function forbidden(message = 'You do not have access to that.'): AppError {
  return new AppError(403, 'forbidden', message);
}

export function notFound(message = 'That record does not exist.'): AppError {
  return new AppError(404, 'not_found', message);
}

export function conflict(code: string, message: string, details?: Record<string, unknown>): AppError {
  return new AppError(409, code, message, details);
}

export function tooManyRequests(message: string, retryAfterSeconds: number): AppError {
  return new AppError(429, 'rate_limited', message, { retryAfterSeconds });
}
