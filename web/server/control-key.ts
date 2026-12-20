// The key this web app signs the operator's asks with (lib/tasks/signed.ts), from its auth secret, and its public half,
// which each machine report's answer gives the Mac (app/api/machines/report).
import type { KeyObject } from "node:crypto";
import { publicKeyText, signingKeyFrom } from "../../lib/tasks/signed.ts";
import { config } from "./config.ts";

let key: KeyObject | null = null;
export function controlSigningKey(): KeyObject {
  key ??= signingKeyFrom(config().secret);
  return key;
}
export const controlPublicKey = (): string => publicKeyText(controlSigningKey());
