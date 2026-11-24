import type { ReactNode } from "react";

interface AuthCardProperties {
  readonly title: string;
  readonly children: ReactNode;
}

export function AuthCard({ title, children }: AuthCardProperties) {
  return (
    <main className="mx-auto mt-16 max-w-sm space-y-4 p-4">
      <h1 className="text-2xl font-semibold">{title}</h1>
      {children}
    </main>
  );
}
