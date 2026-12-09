import { useWallet } from "../wallet/store";

/** One line that says what the wallet is doing, or what went wrong. */
export function StatusLine() {
  const working = useWallet((state) => state.working);
  const error = useWallet((state) => state.error);
  const clearError = useWallet((state) => state.clearError);

  if (working) {
    return (
      <div className="status" role="status">
        {working}
      </div>
    );
  }
  if (error) {
    return (
      <div className="status" data-kind="error" role="alert" onClick={clearError}>
        {error}
      </div>
    );
  }
  return null;
}
