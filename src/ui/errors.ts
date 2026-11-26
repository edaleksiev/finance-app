import { DecryptError } from '../crypto/aead';
import type { MsgKey } from '../i18n';
import { RemoteError } from '../storage/remote';

export type ErrorContext = 'password' | 'phrase' | 'secret' | 'none';

/** Maps any thrown value to a translated message key. Raw error text is never shown (it may hold tokens). */
export function errorKey(e: unknown, ctx: ErrorContext = 'none'): MsgKey {
  if (e instanceof DecryptError) {
    return ctx === 'phrase' ? 'err.wrongPhrase' : ctx === 'secret' ? 'err.wrongSecret' : 'err.wrongPassword';
  }
  if (e instanceof RemoteError) {
    switch (e.code) {
      case 'auth': return 'err.auth';
      case 'forbidden': return 'err.forbidden';
      case 'offline': return 'err.offline';
      case 'rate': return 'err.rate';
      case 'public-repo': return 'err.publicRepo';
      default: return 'err.generic';
    }
  }
  if (e instanceof Error) {
    switch (e.message) {
      case 'invalid-code': return 'err.invalidCode';
      case 'invalid phrase': return 'err.wrongPhrase';
      case 'invite-used': return 'err.inviteUsed';
      case 'invite-expired': return 'err.inviteExpired';
      case 'weak-kdf': return 'err.weakKdf';
      case 'stale-session': return 'err.staleSession';
      case 'vault-exists': return 'err.vaultExists';
      case 'no-vault': return 'err.noVault';
      case 'invalid-backup': return 'err.invalidBackup';
      case 'space-not-empty': return 'err.spaceNotEmpty';
      case 'member-needs-invite': return 'err.memberNeedsInvite';
    }
  }
  return 'err.generic';
}
