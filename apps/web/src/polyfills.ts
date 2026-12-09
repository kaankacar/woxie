// smart-account-kit still expects a global Buffer. @stellar/stellar-sdk 17 no longer ships one.
// Import this module before anything that imports the kit.
import { Buffer } from "buffer";

const scope = globalThis as unknown as { Buffer?: typeof Buffer };
scope.Buffer ??= Buffer;
