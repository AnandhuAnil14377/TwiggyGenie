import { APICallError, RetryError } from 'ai';

export type LlmErrorKind = 'auth' | 'rate_limit' | 'daily_quota' | 'model_not_found' | 'unavailable' | 'unknown';

const USER_MESSAGES: Record<LlmErrorKind, string> = {
  auth: "Genie's AI provider rejected the API key. Check the LLM key in the server settings.",
  rate_limit: 'Genie is busy right now. Wait a minute and try again. Your cart is saved.',
  daily_quota: "Genie has used up its AI provider's free requests for today. Browsing, cart and orders still work.",
  model_not_found: "Genie's AI model is not available. Check LLM_MODEL in the server settings.",
  unavailable: "Genie is not responding right now. Try again in a minute. Your cart is saved.",
  unknown: 'Genie could not get an answer from its AI provider. Try again.',
};

/** Provider failure with a message that is safe to show; the raw error is kept in `cause`. */
export class LlmError extends Error {
  public readonly kind: LlmErrorKind;
  public readonly retryable: boolean;
  public readonly providerMessage: string;

  constructor(kind: LlmErrorKind, cause: unknown) {
    super(USER_MESSAGES[kind], { cause });
    this.name = 'LlmError';
    this.kind = kind;
    this.retryable = kind === 'rate_limit' || kind === 'unavailable';
    this.providerMessage = cause instanceof Error ? cause.message : String(cause);
  }
}

export function toLlmError(err: unknown): LlmError {
  if (err instanceof LlmError) return err;
  const root = RetryError.isInstance(err) ? err.lastError : err;
  if (root instanceof DOMException && root.name === 'TimeoutError') return new LlmError('unavailable', root);
  if (!APICallError.isInstance(root)) return new LlmError('unknown', root);

  const status = root.statusCode;
  if (status === 401 || status === 403 || (status === 400 && /api key/i.test(root.message))) {
    return new LlmError('auth', root);
  }
  if (status === 429) {
    // Gemini names the exhausted limit in the body, e.g. GenerateRequestsPerDayPerProjectPerModel-FreeTier.
    return new LlmError(/per_?day/i.test(root.responseBody ?? '') ? 'daily_quota' : 'rate_limit', root);
  }
  if (status === 404) return new LlmError('model_not_found', root);
  if (status === undefined || status >= 500) return new LlmError('unavailable', root);
  return new LlmError('unknown', root);
}
