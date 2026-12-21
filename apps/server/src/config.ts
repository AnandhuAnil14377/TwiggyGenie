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
  LLM_MODEL: z.string().default('gemini-2.5-flash'),
  LLM_API_KEY: z.string().optional().default(''),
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

export function resolveLlmConfig(): {
  provider: 'gemini' | 'anthropic' | 'groq';
  model: string;
  apiKey: string;
} {
  const provider = config.LLM_PROVIDER === 'claude' ? 'anthropic' : config.LLM_PROVIDER;

  if (config.LLM_API_KEY && provider !== 'mock') {
    return { provider, model: config.LLM_MODEL, apiKey: config.LLM_API_KEY };
  }
  if (provider === 'gemini' && config.GEMINI_API_KEY) {
    return { provider: 'gemini', model: config.LLM_MODEL || 'gemini-2.5-flash', apiKey: config.GEMINI_API_KEY };
  }
  if (provider === 'anthropic' && config.ANTHROPIC_API_KEY) {
    return {
      provider: 'anthropic',
      model: config.LLM_MODEL.startsWith('claude') ? config.LLM_MODEL : 'claude-3-5-haiku-latest',
      apiKey: config.ANTHROPIC_API_KEY,
    };
  }
  if (provider === 'groq' && config.GROQ_API_KEY) {
    return {
      provider: 'groq',
      model: config.LLM_MODEL.startsWith('llama') ? config.LLM_MODEL : 'llama-3.3-70b-versatile',
      apiKey: config.GROQ_API_KEY,
    };
  }

  // Fallback: auto-select whichever provider key is configured
  if (config.GEMINI_API_KEY) {
    return { provider: 'gemini', model: 'gemini-2.5-flash', apiKey: config.GEMINI_API_KEY };
  }
  if (config.ANTHROPIC_API_KEY) {
    return { provider: 'anthropic', model: 'claude-3-5-haiku-latest', apiKey: config.ANTHROPIC_API_KEY };
  }
  if (config.GROQ_API_KEY) {
    return { provider: 'groq', model: 'llama-3.3-70b-versatile', apiKey: config.GROQ_API_KEY };
  }

  return {
    provider: provider === 'mock' ? 'gemini' : provider,
    model: config.LLM_MODEL,
    apiKey: '',
  };
}

export function getEffectiveApiKey(): string {
  return resolveLlmConfig().apiKey;
}
