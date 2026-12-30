import type { ApiError } from '@civicpulse/shared';
import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ZodError } from 'zod';

export type HttpErrorStatus = 400 | 401 | 403 | 404 | 409 | 422 | 429 | 500 | 503;

/** Structured domain/HTTP error mapped to the shared ApiError contract (docs/03 §2). */
export class AppError extends Error {
  public readonly statusCode: HttpErrorStatus;
  public readonly code: string;
  public readonly details?: unknown;
  public readonly retryAfterSeconds?: number;

  constructor(
    statusCode: HttpErrorStatus,
    code: string,
    message: string,
    details?: unknown,
    retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
    this.retryAfterSeconds = retryAfterSeconds;
  }

  static badRequest(message: string, details?: unknown, code = 'BAD_REQUEST'): AppError {
    return new AppError(400, code, message, details);
  }

  static unauthorized(message = 'Authentication required', code = 'UNAUTHORIZED'): AppError {
    return new AppError(401, code, message);
  }

  static forbidden(message = 'Forbidden', code = 'FORBIDDEN'): AppError {
    return new AppError(403, code, message);
  }

  static notFound(message = 'Resource not found', code = 'NOT_FOUND'): AppError {
    return new AppError(404, code, message);
  }

  static conflict(message: string, code = 'CONFLICT', details?: unknown): AppError {
    return new AppError(409, code, message, details);
  }

  static unprocessable(
    message: string,
    code = 'UNPROCESSABLE_ENTITY',
    details?: unknown,
  ): AppError {
    return new AppError(422, code, message, details);
  }

  static tooManyRequests(
    message = 'Too many requests',
    retryAfterSeconds?: number,
    code = 'RATE_LIMITED',
  ): AppError {
    return new AppError(429, code, message, undefined, retryAfterSeconds);
  }

  static serviceUnavailable(
    message = 'Service temporarily unavailable',
    code = 'SERVICE_UNAVAILABLE',
  ): AppError {
    return new AppError(503, code, message);
  }
}

function formatError(
  code: string,
  message: string,
  requestId: string,
  details?: unknown,
): ApiError {
  if (details === undefined) {
    return { error: { code, message, requestId } };
  }
  return { error: { code, message, details, requestId } };
}

function isFastifyError(error: unknown): error is FastifyError {
  return error instanceof Error && ('validation' in error || 'statusCode' in error);
}

/** Registers global error and 404 handlers matching @civicpulse/shared ApiError shape. */
export function registerErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler(
    (error: unknown, request: FastifyRequest, reply: FastifyReply) => {
      const requestId = request.id;

      if (error instanceof ZodError) {
        return reply
          .code(400)
          .send(formatError('VALIDATION_ERROR', 'Invalid request', requestId, error.issues));
      }

      if (error instanceof AppError) {
        if (error.retryAfterSeconds !== undefined) {
          reply.header('Retry-After', String(Math.max(1, Math.ceil(error.retryAfterSeconds))));
        }
        return reply
          .code(error.statusCode)
          .send(formatError(error.code, error.message, requestId, error.details));
      }

      if (isFastifyError(error)) {
        if (error.validation) {
          return reply
            .code(400)
            .send(formatError('VALIDATION_ERROR', 'Invalid request', requestId, error.validation));
        }

        const status = error.statusCode;
        if (typeof status === 'number' && status >= 400 && status < 500) {
          return reply
            .code(status)
            .send(
              formatError(
                typeof error.code === 'string' ? error.code : 'REQUEST_ERROR',
                error.message,
                requestId,
              ),
            );
        }
      }

      request.log.error({ err: error }, 'Unhandled request error');
      return reply
        .code(500)
        .send(formatError('INTERNAL_ERROR', 'Internal server error', requestId));
    },
  );

  app.setNotFoundHandler((request: FastifyRequest, reply: FastifyReply) => {
    return reply
      .code(404)
      .send(formatError('NOT_FOUND', 'Route not found', request.id));
  });
}
