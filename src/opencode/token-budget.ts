export const OPENCODE_TOKEN_WINDOW_MS = 60_000;

export function opencodeTokenBudgetKey(userId: string): string {
  return `opencode-tokens:${userId}`;
}
