import "./styles.css";

import {
  installBlankWatch,
  installGlobalFailureWatch,
  mountTerminal,
  renderBootFailure,
} from "./bootstrap";
import { installRuntimePolyfills } from "./lib/runtime-polyfills";

/**
 * Entry point. All it does is hand the document to `mountTerminal`, which owns
 * the failure guards; see src/bootstrap.tsx for why the guards exist.
 *
 * The polyfill goes first: pdf.js is loaded lazily by the source-document pane
 * and needs `Promise.withResolvers` to exist before any PDF is opened.
 */
installRuntimePolyfills();

const container = document.getElementById("root");

if (container) {
  installGlobalFailureWatch(container);
  installBlankWatch(container);
  mountTerminal(container);
} else {
  renderBootFailure(document.body, new Error("The page has no #root element to mount into."), {
    headline: "The terminal could not start",
    message: "index.html is missing the #root container the app mounts into.",
  });
}
