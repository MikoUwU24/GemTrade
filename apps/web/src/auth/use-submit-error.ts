import { useCallback, useState } from "react";
import { messageForError } from "./error-messages";

/** Runs a form submit and turns a thrown API failure into the Vietnamese form-level message. */
export function useSubmitError(): {
  message: string | null;
  run: (submit: () => Promise<void>) => Promise<void>;
} {
  const [message, setMessage] = useState<string | null>(null);
  const run = useCallback(async (submit: () => Promise<void>) => {
    setMessage(null);
    try {
      await submit();
    } catch (error) {
      setMessage(messageForError(error));
    }
  }, []);
  return { message, run };
}
