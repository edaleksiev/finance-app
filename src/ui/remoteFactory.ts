import { GitHubStore } from '../storage/github';
import { MemoryRemote } from '../storage/memoryRemote';
import type { RemoteFactory } from '../vault/vault';

const real: RemoteFactory = (owner, repo, token) => new GitHubStore({ owner, repo, token });
let current: RemoteFactory = real;

// Dev-only: `?dev-memory-remote` backs every remote with one shared in-memory store.
// The whole branch is statically false in production builds and is tree-shaken away.
if (import.meta.env.DEV && typeof location !== 'undefined' && location.search.includes('dev-memory-remote')) {
  const shared = new MemoryRemote();
  current = () => shared;
}

export function getRemoteFactory(): RemoteFactory {
  return current;
}

/** Tests inject a MemoryRemote; call with no argument to restore the real factory. */
export function setRemoteFactoryForTests(f?: RemoteFactory): void {
  current = f ?? real;
}
