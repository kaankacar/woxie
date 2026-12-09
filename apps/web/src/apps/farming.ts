/** KALE farming modes the agent can switch: Autofarm on the phone, the cloud tractor, or off. */
import { formatXlm } from "@agent-wallet/core";
import { useWallet } from "../wallet/store";
import { KALE_FARM, roundBusy, setAutofarm, useKale } from "./kale";
import { refreshCloud, turnOffCloud, turnOnCloud, useCloud } from "./tractor";

export type FarmingMode = "phone" | "cloud" | "off" | "status";

export const isFarmingMode = (value: unknown): value is FarmingMode =>
  value === "phone" || value === "cloud" || value === "off" || value === "status";

function summary(): string {
  const kale = useKale.getState();
  const cloud = useCloud.getState().status;
  const parts = [
    `Autofarm on this phone is ${kale.auto ? "on" : "off"}.`,
    roundBusy(kale.round) ? `A round is running (${kale.round!.phase}${kale.round!.index ? `, block ${kale.round!.index}` : ""}).` : "No round is running on this phone.",
    kale.pending.length > 0 ? `${kale.pending.length} worked block(s) wait for harvest.` : "",
    kale.balance !== null ? `The wallet holds ${formatXlm(kale.balance)} KALE.` : "",
    cloud
      ? cloud.enabled
        ? `The cloud tractor is on: ${cloud.rounds} round(s), ${formatXlm(BigInt(cloud.harvested))} KALE harvested.${cloud.lastNote ? ` Last run: ${cloud.lastNote}` : ""}`
        : "The cloud tractor is off."
      : "",
  ];
  return parts.filter(Boolean).join(" ");
}

/** Applies a mode and returns a plain sentence for the agent. */
export async function applyFarming(mode: FarmingMode): Promise<string> {
  if (!KALE_FARM) return "KALE Farm is not available on this network.";
  const installed = useWallet
    .getState()
    .installed.some((view) => view.manifest?.contracts.includes(KALE_FARM!) && view.usableHere);
  if (mode !== "status" && !installed) return "KALE Farm is not installed on this device. The user must install it in Apps first.";
  await refreshCloud();
  if (mode === "phone") {
    setAutofarm(true);
    return `Autofarm is on. It plants, works, and harvests in every block while the app is open on this phone. ${summary()}`;
  }
  if (mode === "cloud") return `${await turnOnCloud()} ${summary()}`;
  if (mode === "off") {
    setAutofarm(false);
    const cloud = useCloud.getState().status;
    const stopped = cloud?.enabled ? ` ${await turnOffCloud()}` : "";
    return `Farming is off on this phone.${stopped} ${summary()}`;
  }
  return summary();
}
