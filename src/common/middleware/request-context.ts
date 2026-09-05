import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

/** Attaches a correlation id used in logs and audit records. */
export function requestContext(req: Request, res: Response, next: NextFunction) {
  req.id = (req.headers['x-request-id'] as string | undefined) ?? randomUUID();
  res.setHeader('x-request-id', req.id);
  next();
}

/** Client IP for audit logging, honouring a proxy header when trust proxy is on. */
export function clientIp(req: Request): string | null {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.length > 0) {
    return forwarded.split(',')[0]!.trim();
  }
  return req.ip ?? null;
}
