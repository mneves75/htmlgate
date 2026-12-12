import { mountApp, readBootPayload } from "./boot";
import { ShareSettingsApp } from "./components/ShareSettingsApp";

const boot = readBootPayload();
if (boot?.kind === "settings") {
  mountApp("settings", <ShareSettingsApp lang={boot.lang} initial={boot.initial} initialNote={boot.note} />);
}
