import { badRequest } from '../lib/errors.ts';

const MAX_MESSAGES = 200;
const MAX_TOOLS = 64;
const TOOL_NAME_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const ROUTING_FIELDS = new Set(['models', 'provider', 'route', 'transforms', 'plugins', 'fallback', 'fallbacks']);
const ALLOWED_FIELDS = new Set([
  'model',
  'messages',
  'stream',
  'stream_options',
  'temperature',
  'top_p',
  'max_tokens',
  'max_completion_tokens',
  'stop',
  'presence_penalty',
  'frequency_penalty',
  'seed',
  'tools',
  'tool_choice',
  'parallel_tool_calls',
  'response_format',
  'reasoning_effort',
]);
const MESSAGE_FIELDS = new Set(['role', 'content', 'name', 'tool_calls', 'tool_call_id']);

export interface SanitizedChatRequest {
  upstreamBody: Record<string, unknown>;
  stream: boolean;
  estimatedTokens: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requireRecord(value: unknown, field: string): Record<string, unknown> {
  if (!isRecord(value)) throw badRequest('invalid_parameter', `${field} must be a JSON object.`);
  return value;
}

function requireAllowedKeys(value: Record<string, unknown>, allowed: Set<string>, field: string): void {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) {
      throw badRequest('unsupported_parameter', `Unsupported ${field} parameter "${key}".`);
    }
  }
}

function validateNumberInRange(value: unknown, field: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw badRequest('invalid_parameter', `${field} must be a number between ${min} and ${max}.`);
  }
  return value;
}

function validatePositiveInteger(value: unknown, field: string, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > max) {
    throw badRequest('invalid_parameter', `${field} must be a whole number between 1 and ${max}.`);
  }
  return value;
}

function validateOutputCap(value: unknown, field: string, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw badRequest('invalid_parameter', `${field} must be a positive whole number.`);
  }
  if (value > max) {
    throw badRequest('output_cap_exceeded', `${field} must be at most ${max} tokens.`);
  }
  return value;
}

function validateTextContent(content: unknown, field: string): string | Array<{ type: 'text'; text: string }> {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) {
    throw badRequest('unsupported_message_content', `${field} must be text or an array of text parts.`);
  }
  if (content.length > 200) throw badRequest('invalid_parameter', `${field} has too many parts.`);
  return content.map((part) => {
    if (!isRecord(part) || part.type !== 'text' || typeof part.text !== 'string') {
      throw badRequest(
        'unsupported_message_content',
        'The OpenCode pilot only accepts text message parts. Images, audio, and files are not supported.',
      );
    }
    requireAllowedKeys(part, new Set(['type', 'text']), 'message content part');
    return { type: 'text' as const, text: part.text };
  });
}

function validateToolCall(value: unknown, index: number): Record<string, unknown> {
  const field = `messages tool_calls[${index}]`;
  const call = requireRecord(value, field);
  requireAllowedKeys(call, new Set(['id', 'type', 'function']), field);
  if (typeof call.id !== 'string' || call.id.length === 0 || call.id.length > 128) {
    throw badRequest('invalid_parameter', `${field}.id must be text.`);
  }
  if (call.type !== 'function') throw badRequest('invalid_parameter', `${field}.type must be "function".`);
  const fn = requireRecord(call.function, `${field}.function`);
  requireAllowedKeys(fn, new Set(['name', 'arguments']), `${field}.function`);
  if (typeof fn.name !== 'string' || !TOOL_NAME_PATTERN.test(fn.name)) {
    throw badRequest('invalid_parameter', `${field}.function.name is not a valid tool name.`);
  }
  if (typeof fn.arguments !== 'string') {
    throw badRequest('invalid_parameter', `${field}.function.arguments must be a JSON string.`);
  }
  return { id: call.id, type: 'function', function: { name: fn.name, arguments: fn.arguments } };
}

function validateMessage(value: unknown, index: number): Record<string, unknown> {
  const field = `messages[${index}]`;
  const message = requireRecord(value, field);
  requireAllowedKeys(message, MESSAGE_FIELDS, field);
  const role = message.role;
  if (role !== 'system' && role !== 'developer' && role !== 'user' && role !== 'assistant' && role !== 'tool') {
    throw badRequest('invalid_parameter', `${field}.role is not a supported Chat Completions role.`);
  }
  if (message.name !== undefined && (typeof message.name !== 'string' || message.name.length > 128)) {
    throw badRequest('invalid_parameter', `${field}.name must be text up to 128 characters.`);
  }
  if (role === 'tool') {
    if (typeof message.tool_call_id !== 'string' || message.tool_call_id.length === 0 || message.tool_call_id.length > 128) {
      throw badRequest('invalid_parameter', `${field}.tool_call_id is required for tool messages.`);
    }
  }
  const sanitized: Record<string, unknown> = { role };
  if (typeof message.name === 'string') sanitized.name = message.name;
  if (role === 'tool') sanitized.tool_call_id = message.tool_call_id;
  if (message.content !== undefined && message.content !== null) {
    sanitized.content = validateTextContent(message.content, `${field}.content`);
  } else if (role !== 'assistant') {
    throw badRequest('invalid_parameter', `${field}.content is required.`);
  }
  if (message.tool_calls !== undefined) {
    if (role !== 'assistant') throw badRequest('invalid_parameter', `${field}.tool_calls is only valid for assistant messages.`);
    if (!Array.isArray(message.tool_calls) || message.tool_calls.length > 64) {
      throw badRequest('invalid_parameter', `${field}.tool_calls must be a list of up to 64 calls.`);
    }
    sanitized.tool_calls = message.tool_calls.map((call, callIndex) => validateToolCall(call, callIndex));
  } else if (role === 'assistant' && message.content === undefined) {
    throw badRequest('invalid_parameter', `${field} needs content or tool_calls.`);
  }
  return sanitized;
}

function validateTool(value: unknown, index: number): Record<string, unknown> {
  const field = `tools[${index}]`;
  const tool = requireRecord(value, field);
  requireAllowedKeys(tool, new Set(['type', 'function']), field);
  if (tool.type !== 'function') throw badRequest('invalid_parameter', `${field}.type must be "function".`);
  const fn = requireRecord(tool.function, `${field}.function`);
  requireAllowedKeys(fn, new Set(['name', 'description', 'parameters', 'strict']), `${field}.function`);
  if (typeof fn.name !== 'string' || !TOOL_NAME_PATTERN.test(fn.name)) {
    throw badRequest('invalid_parameter', `${field}.function.name is not a valid tool name.`);
  }
  if (fn.description !== undefined && (typeof fn.description !== 'string' || fn.description.length > 4_096)) {
    throw badRequest('invalid_parameter', `${field}.function.description must be text up to 4096 characters.`);
  }
  if (fn.parameters !== undefined && !isRecord(fn.parameters)) {
    throw badRequest('invalid_parameter', `${field}.function.parameters must be a JSON Schema object.`);
  }
  if (fn.strict !== undefined && typeof fn.strict !== 'boolean') {
    throw badRequest('invalid_parameter', `${field}.function.strict must be true or false.`);
  }
  return { type: 'function', function: { ...fn } };
}

function validateToolChoice(value: unknown): unknown {
  if (value === 'none' || value === 'auto' || value === 'required') return value;
  const choice = requireRecord(value, 'tool_choice');
  requireAllowedKeys(choice, new Set(['type', 'function']), 'tool_choice');
  if (choice.type !== 'function') throw badRequest('invalid_parameter', 'tool_choice.type must be "function".');
  const fn = requireRecord(choice.function, 'tool_choice.function');
  requireAllowedKeys(fn, new Set(['name']), 'tool_choice.function');
  if (typeof fn.name !== 'string' || !TOOL_NAME_PATTERN.test(fn.name)) {
    throw badRequest('invalid_parameter', 'tool_choice.function.name is not a valid tool name.');
  }
  return { type: 'function', function: { name: fn.name } };
}

function validateStreamOptions(value: unknown): Record<string, unknown> {
  const options = requireRecord(value, 'stream_options');
  requireAllowedKeys(options, new Set(['include_usage']), 'stream_options');
  if (options.include_usage !== undefined && typeof options.include_usage !== 'boolean') {
    throw badRequest('invalid_parameter', 'stream_options.include_usage must be true or false.');
  }
  return options.include_usage === undefined ? {} : { include_usage: options.include_usage };
}

function validateResponseFormat(value: unknown): unknown {
  const format = requireRecord(value, 'response_format');
  requireAllowedKeys(format, new Set(['type']), 'response_format');
  if (format.type !== 'text' && format.type !== 'json_object') {
    throw badRequest('unsupported_parameter', 'Only response_format types "text" and "json_object" are allowed.');
  }
  return { type: format.type };
}

function validateStop(value: unknown): string | string[] {
  if (typeof value === 'string') {
    if (value.length > 200) throw badRequest('invalid_parameter', 'stop must be at most 200 characters.');
    return value;
  }
  if (!Array.isArray(value) || value.length > 4 || value.some((item) => typeof item !== 'string' || item.length > 200)) {
    throw badRequest('invalid_parameter', 'stop must be text or up to four text strings.');
  }
  return value as string[];
}

export function buildOpenCodeChatRequest(
  body: unknown,
  pilot: { tierAlias: string; modelSlug: string; maxOutputTokens: number },
): SanitizedChatRequest {
  const input = requireRecord(body, 'Request body');
  for (const key of Object.keys(input)) {
    if (ROUTING_FIELDS.has(key)) {
      throw badRequest(
        'routing_not_allowed',
        `The OpenCode pilot does not allow "${key}". Routing, provider overrides, and model fallbacks are disabled.`,
      );
    }
    if (!ALLOWED_FIELDS.has(key)) {
      throw badRequest('unsupported_parameter', `Unsupported Chat Completions parameter "${key}".`);
    }
  }
  if (typeof input.model !== 'string' || (input.model !== pilot.tierAlias && input.model !== pilot.modelSlug)) {
    throw badRequest(
      'model_not_allowed',
      `Choose only the configured OpenCode pilot tier "${pilot.tierAlias}". The model cannot be changed per request.`,
    );
  }
  if (!Array.isArray(input.messages) || input.messages.length === 0 || input.messages.length > MAX_MESSAGES) {
    throw badRequest('invalid_parameter', `messages must contain between 1 and ${MAX_MESSAGES} messages.`);
  }
  if (input.stream !== undefined && typeof input.stream !== 'boolean') {
    throw badRequest('invalid_parameter', 'stream must be true or false.');
  }
  const stream = input.stream === true;
  if (input.stream_options !== undefined && !stream) {
    throw badRequest('invalid_parameter', 'stream_options requires stream to be true.');
  }

  const upstreamBody: Record<string, unknown> = {
    model: pilot.modelSlug,
    messages: input.messages.map((message, index) => validateMessage(message, index)),
    stream,
  };
  if (input.stream_options !== undefined) upstreamBody.stream_options = validateStreamOptions(input.stream_options);
  if (input.temperature !== undefined) upstreamBody.temperature = validateNumberInRange(input.temperature, 'temperature', 0, 2);
  if (input.top_p !== undefined) upstreamBody.top_p = validateNumberInRange(input.top_p, 'top_p', 0, 1);
  if (input.max_tokens !== undefined && input.max_completion_tokens !== undefined) {
    throw badRequest(
      'conflicting_output_caps',
      'Send only one of max_tokens or max_completion_tokens; conflicting output caps are rejected.',
    );
  }
  if (input.max_tokens !== undefined) {
    upstreamBody.max_tokens = validateOutputCap(input.max_tokens, 'max_tokens', pilot.maxOutputTokens);
  } else if (input.max_completion_tokens !== undefined) {
    upstreamBody.max_completion_tokens = validateOutputCap(
      input.max_completion_tokens,
      'max_completion_tokens',
      pilot.maxOutputTokens,
    );
  } else {
    upstreamBody.max_tokens = pilot.maxOutputTokens;
  }
  if (input.stop !== undefined) upstreamBody.stop = validateStop(input.stop);
  if (input.presence_penalty !== undefined) {
    upstreamBody.presence_penalty = validateNumberInRange(input.presence_penalty, 'presence_penalty', -2, 2);
  }
  if (input.frequency_penalty !== undefined) {
    upstreamBody.frequency_penalty = validateNumberInRange(input.frequency_penalty, 'frequency_penalty', -2, 2);
  }
  if (input.seed !== undefined) {
    if (typeof input.seed !== 'number' || !Number.isSafeInteger(input.seed)) {
      throw badRequest('invalid_parameter', 'seed must be a whole number.');
    }
    upstreamBody.seed = input.seed;
  }
  if (input.tools !== undefined) {
    if (!Array.isArray(input.tools) || input.tools.length > MAX_TOOLS) {
      throw badRequest('invalid_parameter', `tools must be a list of up to ${MAX_TOOLS} function tools.`);
    }
    upstreamBody.tools = input.tools.map((tool, index) => validateTool(tool, index));
  }
  if (input.tool_choice !== undefined) upstreamBody.tool_choice = validateToolChoice(input.tool_choice);
  if (input.parallel_tool_calls !== undefined) {
    if (typeof input.parallel_tool_calls !== 'boolean') {
      throw badRequest('invalid_parameter', 'parallel_tool_calls must be true or false.');
    }
    upstreamBody.parallel_tool_calls = input.parallel_tool_calls;
  }
  if (input.response_format !== undefined) upstreamBody.response_format = validateResponseFormat(input.response_format);
  if (input.reasoning_effort !== undefined) {
    if (input.reasoning_effort !== 'low' && input.reasoning_effort !== 'medium' && input.reasoning_effort !== 'high') {
      throw badRequest('invalid_parameter', 'reasoning_effort must be "low", "medium", or "high".');
    }
    upstreamBody.reasoning_effort = input.reasoning_effort;
  }

  const outputReserve =
    typeof upstreamBody.max_tokens === 'number'
      ? upstreamBody.max_tokens
      : (upstreamBody.max_completion_tokens as number);
  const estimatedTokens = Math.max(1, Math.ceil(JSON.stringify(upstreamBody).length / 4) + outputReserve);
  return { upstreamBody, stream, estimatedTokens };
}
