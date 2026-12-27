import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { z } from 'zod';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });
dotenv.config();

const EnvSchema = z.object({
  DATABASE_URL: z.string().min(1).default('postgresql://twiggy:twiggy@localhost:5432/twiggy_genie'),
  JWT_SECRET: z.string().min(16).default('twiggy-genie-dev-secret-at-least-32-chars'),
  LLM_PROVIDER: z.enum(['gemini', 'anthropic', 'claude', 'groq', 'mock']).default('gemini'),
  LLM_MODEL: z.string().optional().default(''),
  LLM_API_KEY: z.string().optional().default(''),
  LLM_TIMEOUT_MS: z.coerce.number().int().positive().default(30000),
  GEMINI_API_KEY: z.string().optional().default(''),
  ANTHROPIC_API_KEY: z.string().optional().default(''),
  GROQ_API_KEY: z.string().optional().default(''),
  MCP_URL: z.string().default('http://localhost:3001/mcp'),
  PORT: z.coerce.number().int().positive().default(3001),
  WEB_ORIGIN: z.string().default('http://localhost:5173'),
  SIM_SPEED: z.coerce.number().positive().default(1),
});

export type AppConfig = z.infer<typeof EnvSchema>;

export const config: AppConfig = EnvSchema.parse(process.env);

export type LlmProvider = 'gemini' | 'anthropic' | 'groq';

export const DEFAULT_MODELS: Record<LlmProvider, string> = {
  gemini: 'gemini-3.8-flash',
  anthropic: 'claude-haiku-5-5',
  groq: 'openai/gpt-oss-120b',
};

function modelFor(provider: LlmProvider): string {
  const model = config.LLM_MODEL.trim();
  const owner: LlmProvider = model.startsWith('claude')
    ? 'anthropic'
    : model.startsWith('gemini')
      ? 'gemini'
      : 'groq';
  return model && owner === provider ? model : DEFAULT_MODELS[provider];
}

/** Uses LLM_PROVIDER when it has a key, otherwise whichever provider key is configured. */
export function resolveLlmConfig(): { provider: LlmProvider; model: string; apiKey: string } {
  const preferred: LlmProvider =
    config.LLM_PROVIDER === 'claude'
      ? 'anthropic'
      : config.LLM_PROVIDER === 'mock'
        ? 'gemini'
        : config.LLM_PROVIDER;
  const keys: Record<LlmProvider, string> = {
    gemini: config.GEMINI_API_KEY,
    anthropic: config.ANTHROPIC_API_KEY,
    groq: config.GROQ_API_KEY,
  };
  if (config.LLM_API_KEY && config.LLM_PROVIDER !== 'mock') {
    keys[preferred] = config.LLM_API_KEY;
  }

  const order: LlmProvider[] = [preferred, 'gemini', 'anthropic', 'groq'];
  const provider = order.find((p) => keys[p]) ?? preferred;
  return { provider, model: modelFor(provider), apiKey: keys[provider] };
}

export function getEffectiveApiKey(): string {
  return resolveLlmConfig().apiKey;
}
