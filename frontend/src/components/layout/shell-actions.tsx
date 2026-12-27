import { createContext, useContext } from "react";

interface ShellActions {
  openIntake: () => void;
}

const ShellActionsContext = createContext<ShellActions | null>(null);

export const ShellActionsProvider = ShellActionsContext.Provider;

/** Lets a screen's empty state reach the shell's packet drawer. */
export function useShellActions(): ShellActions {
  const value = useContext(ShellActionsContext);
  if (!value) {
    throw new Error("useShellActions must be used inside the application shell.");
  }
  return value;
}
