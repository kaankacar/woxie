/** Minimal client for an OpenAI-compatible chat completions API. The key never leaves the backend. */

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ChatResult {
  text: string;
  toolCall: { name: string; arguments: Record<string, unknown> } | null;
  /** Why the model stopped. "length" means it ran out of tokens before it answered. */
  finishReason: string | null;
}

export class LlmNotConfigured extends Error {}
export class LlmError extends Error {}

const config = () => ({
  baseUrl: (process.env.LLM_BASE_URL ?? "").replace(/\/+$/, ""),
  apiKey: process.env.LLM_API_KEY ?? "",
  model: process.env.LLM_MODEL ?? "",
});

export const llmConfigured = () => {
  const { baseUrl, apiKey, model } = config();
  return Boolean(baseUrl && apiKey && model);
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A provider hiccup (no answer, a 429, a 5xx) is worth one more try. A bad request is not. */
class Retryable extends LlmError {}

export async function chat(options: {
  /** Stable id of the conversation. The provider routes and caches by it. */
  sessionId: string;
  messages: ChatMessage[];
  tools: ToolDefinition[];
}): Promise<ChatResult> {
  try {
    return await chatOnce(options);
  } catch (err) {
    if (!(err instanceof Retryable)) throw err;
    console.warn(`[agent] model call failed, trying once more: ${err.message.slice(0, 200)}`);
    await sleep(1_500);
    try {
      return await chatOnce(options);
    } catch (again) {
      throw again instanceof LlmError ? new LlmError(again.message) : again;
    }
  }
}

async function chatOnce(options: {
  sessionId: string;
  messages: ChatMessage[];
  tools: ToolDefinition[];
}): Promise<ChatResult> {
  const { baseUrl, apiKey, model } = config();
  if (!baseUrl || !apiKey || !model) {
    throw new LlmNotConfigured("Set LLM_BASE_URL, LLM_API_KEY and LLM_MODEL in .env");
  }

  let response: Response;
  try {
    response = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      signal: AbortSignal.timeout(60_000),
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "User-Agent": "agent-wallet/0.1",
        "x-opencode-session": options.sessionId,
      },
      body: JSON.stringify({
        model,
        max_tokens: 800,
        temperature: 0.2,
        messages: options.messages,
        tools: options.tools.map((tool) => ({ type: "function", function: tool })),
        tool_choice: "auto",
      }),
    });
  } catch (err) {
    throw new Retryable(`The model did not answer: ${err instanceof Error ? err.message : String(err)}`);
  }

  const body = (await response.json().catch(() => null)) as {
    choices?: {
      finish_reason?: string | null;
      message?: { content?: string | null; tool_calls?: { function?: { name?: string; arguments?: string } }[] };
    }[];
    usage?: unknown;
    error?: { message?: string; type?: string };
  } | null;
  const message = body?.choices?.[0]?.message;
  if (!response.ok || !message) {
    const text = body?.error?.message ?? `The model answered ${response.status}`;
    throw response.status === 429 || response.status >= 500 || (response.ok && !message) ? new Retryable(text) : new LlmError(text);
  }

  let toolCall: ChatResult["toolCall"] = null;
  const call = message.tool_calls?.[0]?.function;
  if (call?.name) {
    try {
      toolCall = { name: call.name, arguments: JSON.parse(call.arguments || "{}") as Record<string, unknown> };
    } catch {
      toolCall = null;
    }
  }
  const text = (message.content ?? "").trim();
  const finishReason = body?.choices?.[0]?.finish_reason ?? null;
  if (!text && !toolCall) {
    // Nothing usable came back. Keep the reason in the server log.
    console.warn("[agent] empty model answer", JSON.stringify({ finishReason, usage: body?.usage }));
  }
  return { text, toolCall, finishReason };
}
