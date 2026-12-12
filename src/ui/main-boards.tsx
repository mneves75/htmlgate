import { mountApp, readBootPayload } from "./boot";
import { MetricsBoardApp } from "./components/MetricsBoardApp";
import { SharesBoardApp } from "./components/SharesBoardApp";
import { TokensBoardApp } from "./components/TokensBoardApp";

const boot = readBootPayload();
switch (boot?.kind) {
  case "home":
    mountApp("shares", <SharesBoardApp lang={boot.lang} initial={boot.initial} />);
    break;
  case "metrics":
    mountApp("metrics", <MetricsBoardApp lang={boot.lang} initial={boot.initial} />);
    break;
  case "tokens":
    mountApp("tokens", <TokensBoardApp lang={boot.lang} initial={boot.initial} />);
}
