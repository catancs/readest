// @vitest-environment node
import { describe, test, expect, beforeEach, vi } from 'vitest';
import type { AIConversation } from '@/services/ai/types';

const conversationsDb = new Map<string, AIConversation>();

const mockSaveConversation = vi.fn(async (conv: AIConversation) => {
  conversationsDb.set(conv.id, { ...conv });
});
const mockGetConversations = vi.fn(async (bookHash: string) =>
  [...conversationsDb.values()].filter((c) => c.bookHash === bookHash),
);
const mockUpdateConversationClaude = vi.fn(
  async (_id: string, _sessionId: string | undefined, _sentPages: number[]) => {},
);

vi.mock('@/services/ai/storage/aiStore', () => ({
  aiStore: {
    saveConversation: (conv: AIConversation) => mockSaveConversation(conv),
    getConversations: (bookHash: string) => mockGetConversations(bookHash),
    updateConversationClaude: (id: string, sessionId: string | undefined, sentPages: number[]) =>
      mockUpdateConversationClaude(id, sessionId, sentPages),
  },
}));

import { useAIChatStore } from '@/store/aiChatStore';

beforeEach(() => {
  vi.clearAllMocks();
  conversationsDb.clear();
  useAIChatStore.setState({
    activeConversationId: null,
    conversations: [],
    messages: [],
    isLoadingHistory: false,
    currentBookHash: null,
  });
});

describe('aiChatStore claude session', () => {
  test('updateClaudeSession persists and patches state', async () => {
    const id = await useAIChatStore.getState().createConversation('book1', 'Chat');

    await useAIChatStore.getState().updateClaudeSession(id, 'sess-1', [3, 4, 5]);

    expect(mockUpdateConversationClaude).toHaveBeenCalledWith(id, 'sess-1', [3, 4, 5]);
    const conv = useAIChatStore.getState().conversations.find((c) => c.id === id);
    expect(conv?.claudeSessionId).toBe('sess-1');
    expect(conv?.claudeSentPages).toEqual([3, 4, 5]);
  });

  test('updateClaudeSession can clear the session id', async () => {
    const id = await useAIChatStore.getState().createConversation('book1', 'Chat');
    await useAIChatStore.getState().updateClaudeSession(id, 'sess-1', [1]);

    await useAIChatStore.getState().updateClaudeSession(id, undefined, []);

    expect(mockUpdateConversationClaude).toHaveBeenLastCalledWith(id, undefined, []);
    const conv = useAIChatStore.getState().conversations.find((c) => c.id === id);
    expect(conv?.claudeSessionId).toBeUndefined();
    expect(conv?.claudeSentPages).toEqual([]);
  });
});
