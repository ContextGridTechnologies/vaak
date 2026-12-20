import { createContext, useContext } from "react";

export const OpenAccountContext = createContext<() => void>(() => {});

export function useOpenAccount() {
  return useContext(OpenAccountContext);
}
