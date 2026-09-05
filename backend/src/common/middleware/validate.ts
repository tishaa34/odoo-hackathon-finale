import type { NextFunction, Request, Response } from 'express';
import { z, type ZodType } from 'zod';
import { AppError, ErrorCode } from '../errors/app-error';

type Source = 'body' | 'query' | 'params';

function formatIssues(error: z.ZodError) {
  return error.issues.map((issue) => ({
    field: issue.path.join('.') || '(root)',
    message: issue.message,
    code: issue.code,
  }));
}

/**
 * Parses and REPLACES the request segment with the validated, coerced result,
 * so handlers only ever see data that satisfies the schema. Unknown keys are
 * stripped by Zod objects, which prevents mass-assignment.
 */
export function validate<T extends ZodType>(schema: T, source: Source = 'body') {
  return (req: Request, _res: Response, next: NextFunction) => {
    const result = schema.safeParse(req[source]);
    if (!result.success) {
      return next(
        new AppError(422, ErrorCode.VALIDATION_ERROR, 'Request validation failed.', {
          source,
          issues: formatIssues(result.error),
        }),
      );
    }
    // req.query is a getter in Express 5; assign defensively.
    Object.defineProperty(req, source, { value: result.data, writable: true, configurable: true });
    return next();
  };
}

export const validateBody = <T extends ZodType>(s: T) => validate(s, 'body');
export const validateQuery = <T extends ZodType>(s: T) => validate(s, 'query');
export const validateParams = <T extends ZodType>(s: T) => validate(s, 'params');
