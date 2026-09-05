import type { NextFunction, Request, Response } from 'express';
import { Prisma } from '@prisma/client';
import { ZodError } from 'zod';
import { AppError, ErrorCode, type ErrorCodeValue } from '../errors/app-error';
import { env } from '../../config/env';
import { logger } from '../../config/logger';

interface NormalizedError {
  statusCode: number;
  code: ErrorCodeValue;
  message: string;
  details: Record<string, unknown>;
}

/**
 * Maps Prisma's database-level failures onto the public error contract, so a
 * constraint violation surfaces as a meaningful 409/422 rather than a 500.
 */
function fromPrisma(err: Prisma.PrismaClientKnownRequestError): NormalizedError {
  switch (err.code) {
    case 'P2002': {
      const target = (err.meta?.target as string[] | string | undefined) ?? [];
      const fields = Array.isArray(target) ? target : [target];
      return {
        statusCode: 409,
        code: ErrorCode.DUPLICATE_RESOURCE,
        message: 'A record with these values already exists.',
        details: { fields },
      };
    }
    case 'P2003':
      return {
        statusCode: 422,
        code: ErrorCode.INVALID_REFERENCE,
        message: 'A referenced record does not exist.',
        details: { field: err.meta?.field_name },
      };
    case 'P2025':
      return {
        statusCode: 404,
        code: ErrorCode.NOT_FOUND,
        message: 'The requested record was not found.',
        details: {},
      };
    case 'P2000':
      return {
        statusCode: 422,
        code: ErrorCode.VALIDATION_ERROR,
        message: 'A provided value is too long for its column.',
        details: { column: err.meta?.column_name },
      };
    default:
      return {
        statusCode: 500,
        code: ErrorCode.INTERNAL_ERROR,
        message: 'A database error occurred.',
        details: {},
      };
  }
}

/**
 * CHECK constraint violations arrive as raw database errors. They represent a
 * business invariant being broken, so they are reported as 422 with the
 * constraint name, which names the rule that was violated.
 */
function fromDatabaseCheck(message: string): NormalizedError | null {
  const match = /violates check constraint "([^"]+)"/.exec(message);
  if (!match) return null;
  return {
    statusCode: 422,
    code: ErrorCode.VALIDATION_ERROR,
    message: 'The operation violates a business rule enforced by the database.',
    details: { constraint: match[1] },
  };
}

/** body-parser tags its failures with `type` and an HTTP status. */
function isBodyParserError(err: unknown): boolean {
  if (!(err instanceof SyntaxError) && typeof err !== 'object') return false;
  const candidate = err as { type?: string; status?: number; statusCode?: number };
  const status = candidate.status ?? candidate.statusCode;
  return (
    typeof candidate.type === 'string' &&
    candidate.type.startsWith('entity.') &&
    typeof status === 'number' &&
    status >= 400 &&
    status < 500
  );
}

function normalize(err: unknown): NormalizedError {
  if (err instanceof AppError) {
    return { statusCode: err.statusCode, code: err.code, message: err.message, details: err.details };
  }

  if (err instanceof ZodError) {
    return {
      statusCode: 422,
      code: ErrorCode.VALIDATION_ERROR,
      message: 'Request validation failed.',
      details: {
        issues: err.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
      },
    };
  }

  if (err instanceof Prisma.PrismaClientKnownRequestError) return fromPrisma(err);

  if (err instanceof Prisma.PrismaClientValidationError) {
    return {
      statusCode: 422,
      code: ErrorCode.VALIDATION_ERROR,
      message: 'The request could not be processed with the given values.',
      details: {},
    };
  }

  // A malformed request body (including the JSON literals NaN and Infinity,
  // which JSON does not permit) fails in the body parser. That is a client
  // error, not a server fault.
  if (isBodyParserError(err)) {
    return {
      statusCode: 400,
      code: ErrorCode.VALIDATION_ERROR,
      message: 'The request body could not be parsed. It must be valid JSON.',
      details: {},
    };
  }

  if (err instanceof Error) {
    const check = fromDatabaseCheck(err.message);
    if (check) return check;
  }

  return {
    statusCode: 500,
    code: ErrorCode.INTERNAL_ERROR,
    message: 'An unexpected error occurred.',
    details: {},
  };
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction) {
  const normalized = normalize(err);
  const log = {
    err,
    requestId: req.id,
    method: req.method,
    path: req.originalUrl,
    userId: req.auth?.userId,
    code: normalized.code,
  };

  if (normalized.statusCode >= 500) {
    logger.error(log, 'request failed');
  } else {
    logger.warn(log, 'request rejected');
  }

  const body: Record<string, unknown> = {
    success: false,
    error: {
      code: normalized.code,
      message: normalized.message,
      details: normalized.details,
    },
  };

  // Stack traces are never returned in production.
  if (!env.isProduction && normalized.statusCode >= 500 && err instanceof Error) {
    (body.error as Record<string, unknown>).stack = err.stack;
  }

  res.status(normalized.statusCode).json(body);
}

export function notFoundHandler(req: Request, res: Response) {
  res.status(404).json({
    success: false,
    error: {
      code: ErrorCode.NOT_FOUND,
      message: `Route ${req.method} ${req.originalUrl} does not exist.`,
      details: {},
    },
  });
}
