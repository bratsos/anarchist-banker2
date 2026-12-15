import { useEffect, useState } from "react";
import { QRCode } from "react-qr-code";
import { EllipsisVertical, Share, Smartphone } from "lucide-react";
import { Button } from "~/components/ui/button";
import { Modal } from "./ui.tsx";

type InstallPrompt = Event & { prompt(): Promise<{ outcome: string }> };
let offer: InstallPrompt | null = null;
window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  offer = event as InstallPrompt;
});

function standalone() {
  return (
    matchMedia("(display-mode: standalone)").matches ||
    ("standalone" in navigator && navigator.standalone === true)
  );
}

export function Install() {
  const [help, setHelp] = useState(false);
  const [installed, setInstalled] = useState(standalone);
  const [busy, wait] = useState(false);
  const deployed =
    location.protocol === "https:" && !["127.0.0.1", "localhost", "[::1]"].includes(location.hostname);
  useEffect(() => {
    const done = () => setInstalled(true);
    window.addEventListener("appinstalled", done);
    return () => window.removeEventListener("appinstalled", done);
  }, []);
  if (installed) return null;
  async function install() {
    if (!offer) return setHelp(true);
    const prompt = offer;
    offer = null;
    wait(true);
    try {
      if ((await prompt.prompt()).outcome === "accepted") setInstalled(true);
    } catch {
      setHelp(true);
    } finally {
      wait(false);
    }
  }
  return (
    <>
      <Button
        variant="ghost"
        type="button"
        disabled={busy}
        onClick={() => {
          if (matchMedia("(pointer: coarse)").matches && offer) void install();
          else setHelp(true);
        }}
      >
        <Smartphone />
        Install app
      </Button>
      {help && (
        <Modal title="Install on your phone" close={() => setHelp(false)}>
          <div className="stack">
            {deployed ? (
              <div className="hidden sm:grid justify-items-center text-center gap-2">
                <QRCode
                  value={location.origin + "/"}
                  className="size-40 bg-white p-3"
                  size={208}
                  title="Open Banker on your phone"
                />
                <small>Scan with your phone to open {location.hostname}.</small>
              </div>
            ) : (
              <p className="note">
                This address is for development. Open the deployed HTTPS address on your phone.
              </p>
            )}
            <div>
              <h3>iPhone or iPad</h3>
              <p>
                In Safari, tap <strong>Share</strong> <Share className="inline size-4" /> in the toolbar or the •••
                menu. Tap <strong>View More</strong> if needed, then <strong>Add to Home Screen</strong>. Leave
                Open as Web App on and tap Add.
              </p>
            </div>
            <div>
              <h3>Android</h3>
              <p>
                In Chrome, open the menu <EllipsisVertical className="inline size-4" /> and choose{" "}
                <strong>Install and create shortcut</strong> or <strong>Add to Home screen</strong>, then Install.
                Confirm Add to home screen if asked.
              </p>
            </div>
            <p className="muted">
              Open Banker from your home screen and sign in with your password and authenticator. You’ll need a
              connection to see your data.
            </p>
            {offer && (
              <Button disabled={busy} onClick={install}>
                Install on this device
              </Button>
            )}
          </div>
        </Modal>
      )}
    </>
  );
}
