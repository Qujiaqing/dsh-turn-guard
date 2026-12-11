/**
 * Recognition and identity helpers shared by the guard and recovery paths.
 * @module lib/identity
 */

/**
 * Headers a provider may treat as the conversation identity.
 * Rotating these makes the provider treat the next request as a new conversation.
 * @type {readonly string[]}
 */
export const IDENTITY_HEADERS = Object.freeze([
  'session_id',
  'x-session-id',
  'x-client-request-id',
]);

/**
 * Text patterns that identify a per-conversation turn cap rather than a generic 400.
 * Covers the English and Chinese wordings providers use for this error.
 * @type {readonly RegExp[]}
 */
export const TURN_LIMIT_PATTERNS = Object.freeze([
  /session_turn_limit_exceeded/i,
  /reached\s+\d+\s+(?:model\s+)?turns/i,
  /\b\d+\s+model\s+turns\b/i,
  /turns?\s+limit/i,
  /\b\d+\s*轮\b/,
  /会话[^。；;\n]{0,32}上限/,
  /达到上限[^。；;\n]{0,32}(?:压缩|\/compact|新建)/i,
]);

/**
 * Derive a stable, short, header-safe token from a session id (FNV-1a 32-bit).
 * The same session always yields the same base, so rotations stay reproducible.
 *
 * @param {string} sessionId - The DSH session id.
 * @returns {string} A token of the form `tlr<8 hex digits>`.
 */
export function identityBase(sessionId) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < sessionId.length; i += 1) {
    hash ^= sessionId.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `tlr${hash.toString(16).padStart(8, '0')}`;
}

/**
 * Decide whether one model-request failure is a per-conversation turn cap.
 *
 * @param {{ message?: string } | undefined} failure - The `LlmFailure` from the event.
 * @returns {boolean} `true` when the failure is a turn cap.
 */
export function isTurnLimitFailure(failure) {
  const message = typeof failure?.message === 'string' ? failure.message : '';
  if (message.length === 0) return false;
  return TURN_LIMIT_PATTERNS.some((pattern) => pattern.test(message));
}

/**
 * Key one rotation slot by session, provider, and model.
 * Different providers count turns independently, so they rotate independently.
 *
 * @param {string} sessionId
 * @param {string} provider
 * @param {string} model
 * @returns {string}
 */
export function rotationKey(sessionId, provider, model) {
  return `${sessionId}\u0000${provider}\u0000${model}`;
}

/**
 * Render any thrown value as a message string.
 *
 * @param {unknown} error
 * @returns {string}
 */
export function describe(error) {
  return error instanceof Error ? error.message : String(error);
}
