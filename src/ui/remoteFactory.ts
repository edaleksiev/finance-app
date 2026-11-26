import { GitHubStore } from '../storage/github';
import type { RemoteFactory } from '../vault/vault';

const real: RemoteFactory = (owner, repo, token) => new GitHubStore({ owner, repo, token });
let current: RemoteFactory = real;

export function getRemoteFactory(): RemoteFactory {
  return current;
}

/** Tests inject a MemoryRemote; call with no argument to restore the real factory. */
export function setRemoteFactoryForTests(f?: RemoteFactory): void {
  current = f ?? real;
}
