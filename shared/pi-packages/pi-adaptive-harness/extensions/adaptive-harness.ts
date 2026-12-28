/**
 * Pi extension entry point.
 *
 * Pi loads this file through jiti (TypeScript without a build step) and calls
 * the default export with `ExtensionAPI`. All logic lives in `src/` so it can
 * be unit tested without Pi.
 *
 * The parameter is typed as the local structural `PiApiLike` instead of
 * importing `ExtensionAPI` from the host package: the harness must not carry a
 * physical copy of the host module (Pi maps host imports itself, and a local
 * copy can duplicate classes/registries — see docs/packages.md upstream).
 * `PiApiLike` mirrors the exact subset used here; the per-method evidence is in
 * docs/pi-api-reference.md.
 */

import { registerHarness } from "../src/runtime/register.ts";
import type { PiApiLike } from "../src/adapters/pi-types.ts";

export default function adaptiveHarness(pi: PiApiLike): void {
  registerHarness(pi);
}
