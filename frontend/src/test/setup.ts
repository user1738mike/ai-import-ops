import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

// Vitest runs without global helpers here, so Testing Library's own cleanup
// hook never registers; unmount explicitly between tests.
afterEach(() => {
  cleanup();
});
