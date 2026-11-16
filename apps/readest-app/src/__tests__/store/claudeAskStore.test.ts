import { beforeEach, describe, expect, it } from 'vitest';
import { useClaudeAskStore } from '@/store/claudeAskStore';

describe('claudeAskStore', () => {
  beforeEach(() => {
    useClaudeAskStore.setState({ pending: null });
  });

  it('keeps the pending ask when another book takes it', () => {
    useClaudeAskStore.getState().setPending({ bookKey: 'b', text: 't', sectionIndex: 3 });
    expect(useClaudeAskStore.getState().take('other')).toBeNull();
    expect(useClaudeAskStore.getState().pending).toEqual({
      bookKey: 'b',
      text: 't',
      sectionIndex: 3,
    });
  });

  it('returns and clears the pending ask for the matching book', () => {
    useClaudeAskStore.getState().setPending({ bookKey: 'b', text: 't', sectionIndex: 3 });
    expect(useClaudeAskStore.getState().take('b')).toEqual({ text: 't', sectionIndex: 3 });
    expect(useClaudeAskStore.getState().pending).toBeNull();
  });

  it('returns null when nothing is pending', () => {
    expect(useClaudeAskStore.getState().take('b')).toBeNull();
  });
});
