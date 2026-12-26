import { afterEach, describe, expect, it } from 'vitest';
import { estimateCostUsd } from '../src/agent/pricing.js';
import { config, DEFAULT_MODELS, resolveLlmConfig } from '../src/config.js';

const original = { ...config };
const blank = { LLM_MODEL: '', LLM_API_KEY: '', GEMINI_API_KEY: '', ANTHROPIC_API_KEY: '', GROQ_API_KEY: '' };
afterEach(() => Object.assign(config, original));

describe('LLM configuration', () => {
  it('uses the provider default when the model is unset or belongs to another provider', () => {
    Object.assign(config, blank, { LLM_PROVIDER: 'claude', LLM_API_KEY: 'k', LLM_MODEL: 'gemini-3.8-flash' });
    expect(resolveLlmConfig()).toEqual({ provider: 'anthropic', model: DEFAULT_MODELS.anthropic, apiKey: 'k' });
    Object.assign(config, { LLM_PROVIDER: 'gemini', LLM_MODEL: 'gemini-3.5-flash-lite' });
    expect(resolveLlmConfig().model).toBe('gemini-3.5-flash-lite');
  });

  it('falls back to whichever provider has a key', () => {
    Object.assign(config, blank, { LLM_PROVIDER: 'gemini', GROQ_API_KEY: 'g' });
    expect(resolveLlmConfig()).toEqual({ provider: 'groq', model: DEFAULT_MODELS.groq, apiKey: 'g' });
  });

  it('prices known models and returns null for unknown ones', () => {
    expect(estimateCostUsd('claude-haiku-5-5', 1_000_000, 0, new Date())).not.toBeNull();
    expect(estimateCostUsd('gemini-3.8-flash', 1_000_000, 1_000_000, new Date('2026-12-27'))).toBeCloseTo(4.5);
    expect(estimateCostUsd('gemini-3.8-flash', 1_000_000, 1_000_000, new Date('2027-01-02'))).toBeCloseTo(9);
    expect(estimateCostUsd('some-new-model', 1000, 1000, new Date())).toBeNull();
  });
});
