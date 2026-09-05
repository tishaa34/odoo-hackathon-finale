/**
 * Machine-readable error codes. Clients switch on `code`, never on message
 * text, so messages can be reworded without breaking consumers.
 */
export const ErrorCode = {
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  UNAUTHENTICATED: 'UNAUTHENTICATED',
  INVALID_CREDENTIALS: 'INVALID_CREDENTIALS',
  FORBIDDEN: 'FORBIDDEN',
  NOT_FOUND: 'NOT_FOUND',
  CONFLICT: 'CONFLICT',
  DUPLICATE_RESOURCE: 'DUPLICATE_RESOURCE',
  INVALID_REFERENCE: 'INVALID_REFERENCE',
  RATE_LIMITED: 'RATE_LIMITED',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
  /** An upstream dependency is unreachable. Retryable; not a defect here. */
  SERVICE_UNAVAILABLE: 'SERVICE_UNAVAILABLE',

  // Domain specific
  DISCOUNT_EXCEEDS_CEILING: 'DISCOUNT_EXCEEDS_CEILING',
  INVALID_STATE_TRANSITION: 'INVALID_STATE_TRANSITION',
  APPROVAL_REQUIRED: 'APPROVAL_REQUIRED',
  APPROVAL_ALREADY_RESOLVED: 'APPROVAL_ALREADY_RESOLVED',
  INSUFFICIENT_STOCK: 'INSUFFICIENT_STOCK',
  OVER_ALLOCATION: 'OVER_ALLOCATION',
  NO_PRICE_AVAILABLE: 'NO_PRICE_AVAILABLE',
  OVERPAYMENT_NOT_ALLOWED: 'OVERPAYMENT_NOT_ALLOWED',
  INVOICE_NOT_PAYABLE: 'INVOICE_NOT_PAYABLE',
  PORTAL_TOKEN_INVALID: 'PORTAL_TOKEN_INVALID',
  SUBSCRIPTION_NOT_MODIFIABLE: 'SUBSCRIPTION_NOT_MODIFIABLE',
  EMPTY_QUOTATION: 'EMPTY_QUOTATION',
} as const;

export type ErrorCodeValue = (typeof ErrorCode)[keyof typeof ErrorCode];

/**
 * All errors deliberately raised by the application. Anything else reaching
 * the error handler is treated as an unexpected internal failure.
 */
export class AppError extends Error {
  readonly statusCode: number;
  readonly code: ErrorCodeValue;
  readonly details: Record<string, unknown>;
  readonly isOperational = true;

  constructor(
    statusCode: number,
    code: ErrorCodeValue,
    message: string,
    details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
    Error.captureStackTrace?.(this, AppError);
  }

  static badRequest(code: ErrorCodeValue, message: string, details?: Record<string, unknown>) {
    return new AppError(400, code, message, details);
  }

  static validation(message: string, details?: Record<string, unknown>) {
    return new AppError(422, ErrorCode.VALIDATION_ERROR, message, details);
  }

  static unauthenticated(message = 'Authentication is required.') {
    return new AppError(401, ErrorCode.UNAUTHENTICATED, message);
  }

  static forbidden(message = 'You do not have permission to perform this action.', details?: Record<string, unknown>) {
    return new AppError(403, ErrorCode.FORBIDDEN, message, details);
  }

  static notFound(resource: string, id?: string) {
    return new AppError(404, ErrorCode.NOT_FOUND, `${resource} was not found.`, id ? { id } : {});
  }

  static conflict(code: ErrorCodeValue, message: string, details?: Record<string, unknown>) {
    return new AppError(409, code, message, details);
  }

  static internal(message = 'An unexpected error occurred.') {
    return new AppError(500, ErrorCode.INTERNAL_ERROR, message);
  }
}
