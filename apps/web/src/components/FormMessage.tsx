interface FormMessageProperties {
  readonly message: string | null;
}

/** Server-side failure for the whole form; field-level errors belong to TextField. */
export function FormMessage({ message }: FormMessageProperties) {
  if (message === null) return null;
  return (
    <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 p-2 text-sm text-destructive">
      {message}
    </p>
  );
}
