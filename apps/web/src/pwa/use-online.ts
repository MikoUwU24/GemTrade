import { useSyncExternalStore } from "react";

export const OFFLINE_ORDER_HINT = "Mất kết nối — không thể đặt lệnh";

function subscribe(onChange: () => void): () => void {
  window.addEventListener("online", onChange);
  window.addEventListener("offline", onChange);
  return () => {
    window.removeEventListener("online", onChange);
    window.removeEventListener("offline", onChange);
  };
}

const readOnline = () => navigator.onLine;
const assumeOnline = () => true;

/**
 * Browser connectivity (BR-145). Orders go over HTTP, so a dropped price socket alone does not
 * block order entry; the socket's own state flips closed/connecting on every retry anyway.
 */
export function useOnline(): boolean {
  return useSyncExternalStore(subscribe, readOnline, assumeOnline);
}
