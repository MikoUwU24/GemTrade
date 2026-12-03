import { useEffect, useState, type RefObject } from "react";

const EMPTY_SIZE = { width: 0, height: 0 };

export function useElementSize(reference: RefObject<HTMLElement | null>) {
  const [size, setSize] = useState(EMPTY_SIZE);
  useEffect(() => {
    const element = reference.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setSize({ width: entry.contentRect.width, height: entry.contentRect.height });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [reference]);
  return size;
}
