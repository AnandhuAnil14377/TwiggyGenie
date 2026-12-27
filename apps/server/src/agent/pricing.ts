/**
 * Published standard paid-tier prices in USD per 1M tokens (checked 2026-12-27).
 * Unknown models return null so reports say "unknown" rather than inventing a number.
 */
interface Price {
  input: number;
  output: number;
}

const GEMINI_38_FLASH_PRICE_CHANGE = Date.UTC(2027, 0, 1);

function priceFor(model: string, at: Date): Price | null {
  if (model === 'gemini-3.8-flash') {
    return at.getTime() < GEMINI_38_FLASH_PRICE_CHANGE
      ? { input: 0.75, output: 3.75 }
      : { input: 1.5, output: 7.5 };
  }
  if (model === 'gemini-3.1-flash-lite') return { input: 0.25, output: 1.5 };
  if (model === 'gemini-3.5-flash-lite') return { input: 0.3, output: 2.5 };
  // Haiku 5.5 rate for prompts up to 100k tokens; Genie prompts stay far below that per call.
  if (model === 'claude-haiku-5-5') return { input: 0.1, output: 0.5 };
  if (model.startsWith('claude-haiku-4-5')) return { input: 1, output: 5 };
  return null;
}

export function estimateCostUsd(
  model: string,
  inputTokens: number,
  outputTokens: number,
  at: Date = new Date()
): number | null {
  const price = priceFor(model, at);
  if (!price) return null;
  return Number(((inputTokens * price.input + outputTokens * price.output) / 1_000_000).toFixed(6));
}
