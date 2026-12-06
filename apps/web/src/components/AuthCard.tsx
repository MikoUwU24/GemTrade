import type { ReactNode } from "react";

interface AuthCardProperties {
  readonly title: string;
  readonly children: ReactNode;
}

export function AuthCard({ title, children }: AuthCardProperties) {
  return (
    <main className="panel mx-auto mt-12 w-[calc(100%-1.5rem)] max-w-sm space-y-4 p-6">
      <h1 className="text-2xl font-semibold">{title}</h1>
      {children}
    </main>
  );
}
