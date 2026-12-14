import { splitMarketSymbol, type Instrument } from "@gemtrade/contracts";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useId, useRef, useState, type ChangeEvent, type KeyboardEvent, type RefObject } from "react";
import { useApi } from "../api/context";
import { Input } from "@/components/ui/input";
import { displaySymbolRoot } from "../international/exchange-label";
import { useShortcuts } from "../shortcuts/shortcut-context";
import { useSlashFocus } from "./use-slash-focus";
import { useDebounced } from "./useDebounced";

const DEBOUNCE_MS = 200;
const SEARCH_LIMIT = 10;
const NO_ACTIVE_ITEM = -1;

interface SymbolSearchProperties {
  readonly className?: string;
  readonly onSelectSymbol?: (symbol: string) => void;
  readonly label?: string;
}

function useInstrumentSearch(query: string): Instrument[] | undefined {
  const api = useApi();
  const { data } = useQuery({
    queryKey: ["instruments", query],
    queryFn: () => api.searchInstruments({ q: query, limit: SEARCH_LIMIT }),
    enabled: query !== "",
  });
  return query === "" ? undefined : data?.instruments;
}

function pickEnterTarget(
  instruments: readonly Instrument[],
  activeIndex: number,
  text: string,
): Instrument | undefined {
  const active = instruments[activeIndex];
  if (active) return active;
  const typed = text.trim().toLowerCase();
  return (
    instruments.find((instrument) => instrument.symbol.toLowerCase() === typed) ??
    instruments.find((instrument) => splitMarketSymbol(instrument.symbol).root.toLowerCase() === typed) ??
    instruments[0]
  );
}

function useSymbolSearch(onSelectSymbol: SymbolSearchProperties["onSelectSymbol"]) {
  const navigate = useNavigate();
  const [text, setText] = useState("");
  const [activeIndex, setActiveIndex] = useState(NO_ACTIVE_ITEM);
  const [dismissed, setDismissed] = useState(false);
  const instruments = useInstrumentSearch(useDebounced(text.trim(), DEBOUNCE_MS));
  const isOpen = !dismissed && instruments !== undefined;

  const select = useCallback(
    (instrument: Instrument) => {
      setDismissed(true);
      if (onSelectSymbol) {
        onSelectSymbol(instrument.symbol);
        setText("");
        setActiveIndex(NO_ACTIVE_ITEM);
      } else {
        void navigate({ to: "/symbol/$symbol", params: { symbol: instrument.symbol } });
      }
    },
    [navigate, onSelectSymbol],
  );

  const openWith = useCallback((query: string) => {
    setText(query);
    setActiveIndex(NO_ACTIVE_ITEM);
    setDismissed(false);
  }, []);

  const handleChange = useCallback((event: ChangeEvent<HTMLInputElement>) => openWith(event.target.value), [openWith]);

  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLInputElement>) => {
      const count = instruments?.length ?? 0;
      if (event.key === "Escape") setDismissed(true);
      else if (event.key === "ArrowDown" && count > 0) {
        event.preventDefault();
        setDismissed(false);
        setActiveIndex((current) => Math.min(current + 1, count - 1));
      } else if (event.key === "ArrowUp" && count > 0) {
        event.preventDefault();
        setActiveIndex((current) => Math.max(current - 1, 0));
      } else if (event.key === "Enter" && isOpen && count > 0) {
        event.preventDefault();
        const target = pickEnterTarget(instruments ?? [], activeIndex, text);
        if (target) select(target);
      }
    },
    [instruments, isOpen, activeIndex, text, select],
  );

  return { text, activeIndex, results: instruments ?? [], isOpen, select, openWith, handleChange, handleKeyDown };
}

/** The header search answers the A–Z shortcut: it opens with the typed letter and takes focus. */
function useShortcutSearch(input: RefObject<HTMLInputElement | null>, options: { readonly enabled: boolean; readonly openWith: (query: string) => void }) {
  const shortcuts = useShortcuts();
  const { enabled, openWith } = options;
  useEffect(() => {
    if (!enabled || shortcuts === null) return undefined;
    return shortcuts.registerSearch((query) => {
      openWith(query);
      input.current?.focus();
    });
  }, [enabled, input, openWith, shortcuts]);
}

interface ResultItemProperties {
  readonly id: string;
  readonly instrument: Instrument;
  readonly isActive: boolean;
  readonly onSelect: (instrument: Instrument) => void;
}

function ResultItem({ id, instrument, isActive, onSelect }: ResultItemProperties) {
  const handleClick = useCallback(() => onSelect(instrument), [onSelect, instrument]);
  return (
    <li
      id={id}
      role="option"
      aria-selected={isActive}
      className="flex cursor-pointer gap-2 px-3 py-2 text-sm aria-selected:bg-accent"
      onClick={handleClick}
    >
      <span className="ticker">{displaySymbolRoot(instrument.symbol)}</span>
      <span className="text-muted-foreground">{` · ${instrument.exchange}`}</span>
      <span className="truncate text-muted-foreground">{instrument.name}</span>
    </li>
  );
}

export function SymbolSearch({ className, onSelectSymbol, label = "Tìm mã" }: SymbolSearchProperties) {
  const input = useRef<HTMLInputElement>(null);
  useSlashFocus(input, !onSelectSymbol);
  const listId = useId();
  const { text, activeIndex, results, isOpen, select, openWith, handleChange, handleKeyDown } = useSymbolSearch(onSelectSymbol);
  useShortcutSearch(input, { enabled: !onSelectSymbol, openWith });
  const activeId = isOpen && activeIndex >= 0 ? `${listId}-${activeIndex}` : undefined;

  return (
    <div className={`relative ${className ?? ""}`}>
      <Input
        ref={input}
        role="combobox"
        aria-label={label}
        aria-expanded={isOpen}
        aria-controls={listId}
        aria-activedescendant={activeId}
        placeholder={onSelectSymbol ? label : "Tìm mã, gõ / để nhập"}
        value={text}
        onChange={handleChange}
        onKeyDown={handleKeyDown}
      />
      {isOpen && (
        <ul id={listId} role="listbox" className="absolute z-30 mt-1 w-full overflow-hidden rounded-md border bg-popover text-popover-foreground shadow-md">
          {results.length === 0 && <li className="px-3 py-2 text-sm text-muted-foreground">Không có mã phù hợp</li>}
          {results.map((instrument, index) => (
            <ResultItem key={instrument.symbol} id={`${listId}-${index}`} instrument={instrument} isActive={index === activeIndex} onSelect={select} />
          ))}
        </ul>
      )}
    </div>
  );
}
