import { describe, expect, it } from 'vitest';
import { nodeChildEnv } from './node-child.ts';

describe('a child of the core that is to be Node', () => {
  it('needs nothing more when the core runs on Node', () => {
    expect(nodeChildEnv()).toEqual({});
  });

  it('is told so when the core runs on the packaged Electron, which would open a window', () => {
    expect(nodeChildEnv({ node: '24.23.0', electron: '45.7.0' })).toEqual({
      ELECTRON_RUN_AS_NODE: '1',
    });
  });
});
