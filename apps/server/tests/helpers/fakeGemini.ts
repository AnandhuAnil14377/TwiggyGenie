/**
 * Replaces only the outbound Gemini HTTP call so tests can drive the real agent, MCP server and
 * database with a scripted (and deliberately misbehaving) model. All other fetches pass through.
 */
type Json = Record<string, unknown>;
export type ScriptStep = Json | ((requestBody: Json) => Json);

export interface FakeGemini {
  requests: Json[];
  script(steps: ScriptStep[]): void;
  /** Fails every request, or only the next `times`. */
  failWith(status: number, message: string, times?: number): void;
  /** Never answers, like an overloaded provider, until the caller aborts. */
  hang(): void;
  restore(): void;
}

export function installFakeGemini(): FakeGemini {
  const realFetch = globalThis.fetch;
  const requests: Json[] = [];
  let steps: ScriptStep[] = [];
  let failure: { status: number; message: string } | null = null;
  let failuresLeft = 0;
  let hanging = false;

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!url.includes('generativelanguage.googleapis.com')) return realFetch(input, init);

    const body = JSON.parse(String(init?.body)) as Json;
    requests.push(body);
    if (hanging) {
      return new Promise<Response>((_, reject) => {
        init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason), { once: true });
      });
    }
    if (failure && failuresLeft-- > 0) {
      return new Response(
        JSON.stringify({ error: { code: failure.status, message: failure.message, status: 'ERR' } }),
        { status: failure.status, headers: { 'content-type': 'application/json', 'retry-after-ms': '1' } }
      );
    }
    const step = steps.shift() ?? { text: 'ok' };
    const part = typeof step === 'function' ? step(body) : step;
    const payload = {
      candidates: [{ content: { role: 'model', parts: [part] }, finishReason: 'STOP', index: 0 }],
      usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 },
    };
    return new Response(`data: ${JSON.stringify(payload)}\n\n`, {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    });
  }) as typeof fetch;

  return {
    requests,
    script(next) {
      failure = null;
      hanging = false;
      steps = [...next];
    },
    failWith(status, message, times = Infinity) {
      failuresLeft = times;
      failure = { status, message };
    },
    hang() {
      hanging = true;
    },
    restore() {
      globalThis.fetch = realFetch;
    },
  };
}

export const call = (name: string, args: Json = {}): Json => ({ functionCall: { name, args } });

/** Last confirmation id the model has seen in a tool result. */
export function lastConfirmationId(body: Json): string {
  const matches = [...JSON.stringify(body).matchAll(/confirmation_id\\*":\s*\\*"([0-9a-f-]{36})/g)];
  const id = matches.at(-1)?.[1];
  if (!id) throw new Error('No confirmation id in model context');
  return id;
}
