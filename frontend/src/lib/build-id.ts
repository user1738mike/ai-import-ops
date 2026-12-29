/**
 * Identifies the code that is actually running in this tab.
 *
 * `vite.config.ts` defines `import.meta.env.VITE_BUILD_ID` once per dev-server
 * start and once per production build. It ends up on `<html data-build>`, in the
 * console, and in the failure panel, so
 * "is this tab running the current code?" is answered by a paste of either —
 * which is exactly the question three rounds of blank-page debugging came down
 * to, when the tab was executing a react-pdf from the `react-pdf@11` era against
 * React 18 and nothing on the server matched it.
 */
export const BUILD_ID: string = import.meta.env.VITE_BUILD_ID || "dev";
