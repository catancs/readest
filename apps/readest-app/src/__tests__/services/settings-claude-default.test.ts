// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { applyClaudeCodeDefault } from '@/services/settingsService';
import { DEFAULT_AI_SETTINGS } from '@/services/ai/constants';
import type { AISettings } from '@/services/ai/types';

const fresh = (): AISettings => ({ ...DEFAULT_AI_SETTINGS });

describe('applyClaudeCodeDefault', () => {
  it('turns on Claude Code once on desktop', () => {
    const ai = fresh();
    applyClaudeCodeDefault(ai, true);
    expect(ai.enabled).toBe(true);
    expect(ai.provider).toBe('claude-code');
    expect(ai.claudeCodeDefaulted).toBe(true);
  });

  it('leaves a later user choice alone', () => {
    const ai: AISettings = { ...fresh(), provider: 'ollama', claudeCodeDefaulted: true };
    applyClaudeCodeDefault(ai, true);
    expect(ai.provider).toBe('ollama');
  });

  it('does nothing off desktop', () => {
    const ai = fresh();
    applyClaudeCodeDefault(ai, false);
    expect(ai.enabled).toBe(false);
    expect(ai.provider).toBe('ollama');
    expect(ai.claudeCodeDefaulted).toBeUndefined();
  });
});
