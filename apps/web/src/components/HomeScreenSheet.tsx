import { useState } from "react";
import { APP_NAME } from "../config";
import { inAppBrowser, isIOS } from "../notify/homeScreen";
import { Sheet } from "./Sheet";

/** Safari's Share icon, drawn small so the step can show what to tap. */
const ShareIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true" style={{ verticalAlign: "-2px" }}>
    <path d="M12 3v12M7 8l5-5 5 5" strokeLinecap="round" strokeLinejoin="round" />
    <path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7" strokeLinecap="round" />
  </svg>
);

/** How to add the app to the Home Screen, for browsers with no install prompt (iPhone above all). */
export function HomeScreenSheet({ onClose }: { onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const link = `${window.location.origin}/settings`;
  const elsewhere = inAppBrowser();

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  return (
    <Sheet label="Add to Home Screen" onClose={onClose}>
      <h2>Add {APP_NAME} to your Home Screen</h2>
      {isIOS() ? (
        <ol className="steps">
          {elsewhere ? (
            <li>
              This app's browser can't do it. Open the link in <b>Safari</b>.{" "}
              <button className="link inline-link" onClick={copy}>
                {copied ? "Link copied" : "Copy link"}
              </button>
            </li>
          ) : null}
          <li>
            In Safari, tap <b>Share</b> <ShareIcon /> at the bottom of the screen.
          </li>
          <li>
            Scroll down and tap <b>Add to Home Screen</b>, then <b>Add</b>.
          </li>
          <li>Open {APP_NAME} from your Home Screen and log in with your wallet again.</li>
          <li>
            Go to <b>Settings</b> and tap <b>Turn on notifications</b>.
          </li>
        </ol>
      ) : (
        <ol className="steps">
          <li>Open your browser's menu (⋮).</li>
          <li>
            Tap <b>Install app</b> or <b>Add to Home screen</b>.
          </li>
          <li>Open {APP_NAME} from your Home Screen.</li>
        </ol>
      )}
      <p className="note">
        On iPhone, notifications work only in {APP_NAME} on the Home Screen. The agent's key stays on each device, so
        install your apps there once more. Your balance and the cloud tractor stay the same.
      </p>
      <button className="btn btn-block" onClick={onClose}>
        Done
      </button>
    </Sheet>
  );
}
