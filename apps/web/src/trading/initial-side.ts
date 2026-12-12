import type { OrderSide } from "@gemtrade/contracts";
import { createContext, useContext } from "react";

/** The side a ticket opens on (B/S shortcut on the symbol page links to /trade?side=); buy by default. */
export const InitialSideContext = createContext<OrderSide>("buy");

export function useInitialSide(): OrderSide {
  return useContext(InitialSideContext);
}
