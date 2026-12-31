// The operator's keys for the ways the factory reaches them (a6g connect), in this machine's store of secrets
// (lib/platform/: the macOS Keychain; on Linux the desktop's keyring, or an encrypted file), where the watchdog, a job
// the system runs, reads them without a prompt. The guard refuses agents the commands that read or change them, but
// it's a seatbelt: any code running as the operator can reach an item, so each key should carry no more access than
// the factory uses.
import { platform } from "./platform/index.ts";

export const { read: readSecret, trouble: secretTrouble, has: hasSecret, store: storeSecret, forget: forgetSecret } = platform.secrets;
