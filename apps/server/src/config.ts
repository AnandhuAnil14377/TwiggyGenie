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

export function getEffectiveApiKey(): string {
  if (config.LLM_API_KEY) return config.LLM_API_KEY;
  if (config.LLM_PROVIDER === 'gemini') return config.GEMINI_API_KEY;
  if (config.LLM_PROVIDER === 'anthropic' || config.LLM_PROVIDER === 'claude') {
    return config.ANTHROPIC_API_KEY;
  }
  if (config.LLM_PROVIDER === 'groq') return config.GROQ_API_KEY;
  return '';
}
