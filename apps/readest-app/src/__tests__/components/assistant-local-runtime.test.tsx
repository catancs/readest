import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import {
  AssistantRuntimeProvider,
  useLocalRuntime,
  type ChatModelAdapter,
} from '@assistant-ui/react';

const adapter: ChatModelAdapter = {
  async *run() {
    yield { content: [{ type: 'text', text: 'ok' }] };
  },
};

const Chat = () => {
  const runtime = useLocalRuntime(adapter);
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <div>chat</div>
    </AssistantRuntimeProvider>
  );
};

describe('assistant-ui local runtime', () => {
  // assistant-ui 0.11.58 called __internal_setGetInitializePromise unbound,
  // so mounting any chat panel threw "this._getInitializePromise" (TypeError).
  it('mounts without throwing', () => {
    expect(() => render(<Chat />)).not.toThrow();
  });
});
