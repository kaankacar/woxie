import { Chain, type Deployment, type OwnerSigner, type PolicyAddresses, SponsoredRelayer, deployment } from "@agent-wallet/core";
import { NETWORK, OZ, apiBase, relayerUrl } from "../config";
import { NETWORK_READY } from "../network";
import { type OwnerKind, createOwnerSigner, ownerKind, setOwnerKind } from "../signer";

/** Our contracts on the active network. Null when they are not deployed there. */
export const dep: Deployment | null = NETWORK_READY ? deployment(NETWORK.id) : null;

function deployed(): Deployment {
  if (!dep) throw new Error(`${NETWORK.name} is not set up yet.`);
  return dep;
}

/** The wallet's one path to the chain. Every transaction goes through the backend relayer. */
export const chain = new Chain({ network: NETWORK, feePayer: new SponsoredRelayer(relayerUrl()) });

export const policies = (): PolicyAddresses => ({ spendingLimit: OZ.spendingLimitPolicy, recipient: deployed().recipientPolicy });

/** Contracts that can never be an app: an agent rule on any of them could weaken the wallet. */
export const reservedContracts = () =>
  [OZ.webauthnVerifier, OZ.ed25519Verifier, OZ.spendingLimitPolicy, deployed().recipientPolicy].filter(
    (contract): contract is string => contract !== null,
  );

let ownerPromise: Promise<OwnerSigner> | null = null;
/** The owner signer of this wallet. Its kind was chosen when the wallet was made. */
export const owner = (): Promise<OwnerSigner> =>
  (ownerPromise ??= createOwnerSigner(ownerKind(), chain, deployed().accountWasmHash, relayerUrl(), deployed().pqVerifier));

/** Picks the owner kind for a new wallet: passkey, device key, or the user's own wallet account. */
export function chooseOwner(kind: OwnerKind): Promise<OwnerSigner> {
  setOwnerKind(kind);
  ownerPromise = null;
  return owner();
}

export class ApiError extends Error {}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${apiBase()}${path}`, {
      ...init,
      headers: { "Content-Type": "application/json", ...init?.headers },
    });
  } catch (err) {
    const timedOut = err instanceof DOMException && (err.name === "TimeoutError" || err.name === "AbortError");
    throw new ApiError(timedOut ? "The server took too long to answer. Try again." : "Can't reach the server.");
  }
  const body = (await response.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!response.ok || !body) throw new ApiError(body?.error ?? `The server answered ${response.status}.`);
  return body;
}
