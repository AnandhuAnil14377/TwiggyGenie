export type TwiggyErrorCode =
  | 'ALLERGEN_CONFLICT'
  | 'DIET_CONFLICT'
  | 'RESTAURANT_CLOSED'
  | 'DIFFERENT_RESTAURANT'
  | 'OVER_BUDGET'
  | 'EMPTY_CART'
  | 'CONFIRMATION_INVALID'
  | 'CONFIRMATION_EXPIRED'
  | 'SECOND_CONFIRMATION_REQUIRED'
  | 'CANNOT_CANCEL'
  | 'NOT_FOUND'
  | 'DISH_UNAVAILABLE'
  | 'VALIDATION_ERROR'
  | 'UNAUTHORIZED';

export class TwiggyError extends Error {
  public readonly code: TwiggyErrorCode;
  public readonly statusCode: number;
  public readonly details?: Record<string, unknown>;

  constructor(
    code: TwiggyErrorCode,
    message: string,
    statusCode = 400,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'TwiggyError';
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}
