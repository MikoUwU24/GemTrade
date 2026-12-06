import {
  meSchema,
  sessionsResponseSchema,
  verificationEmailResultSchema,
  type LoginBody,
  type Me,
  type RegisterBody,
  type ResetPasswordBody,
  type SessionInfo,
  type VerificationEmailResult,
} from "@gemtrade/contracts";
import { useMemo } from "react";
import { ApiError, type ApiClient } from "../api/client";
import { useApi } from "../api/context";
import { cleanupPushSubscriptionOnLogout } from "../notifications/use-push";

const UNAUTHORIZED_STATUS = 401;

export interface AuthApi {
  register(body: RegisterBody): Promise<VerificationEmailResult>;
  resendVerification(): Promise<VerificationEmailResult>;
  verifyEmail(token: string): Promise<void>;
  login(body: LoginBody): Promise<void>;
  logout(): Promise<void>;
  /** Resolves to null when nobody is signed in (401). */
  getMe(): Promise<Me | null>;
  updateNickname(nickname: string): Promise<Me>;
  listSessions(): Promise<SessionInfo[]>;
  revokeSession(id: string): Promise<void>;
  forgotPassword(email: string): Promise<void>;
  resetPassword(body: ResetPasswordBody): Promise<void>;
  deleteAccount(password: string): Promise<void>;
}

export function createAuthApi(client: ApiClient): AuthApi {
  const post = async (path: string, body?: unknown): Promise<void> => {
    await client.send("POST", path, { body });
  };

  return {
    register: async (body) =>
      verificationEmailResultSchema.parse(await client.send("POST", "/auth/register", { body })),
    resendVerification: async () =>
      verificationEmailResultSchema.parse(await client.send("POST", "/auth/resend-verification")),
    verifyEmail: (token) => post("/auth/verify-email", { token }),
    login: (body) => post("/auth/login", body),
    logout: async () => {
      await cleanupPushSubscriptionOnLogout(client);
      await post("/auth/logout");
    },
    getMe: async () => {
      try {
        return meSchema.parse(await client.send("GET", "/auth/me"));
      } catch (error) {
        if (error instanceof ApiError && error.status === UNAUTHORIZED_STATUS) return null;
        throw error;
      }
    },
    updateNickname: async (nickname) =>
      meSchema.parse(await client.send("PATCH", "/auth/me", { body: { nickname } })),
    listSessions: async () =>
      sessionsResponseSchema.parse(await client.send("GET", "/auth/sessions")).sessions,
    revokeSession: async (id) => {
      await client.send("DELETE", `/auth/sessions/${encodeURIComponent(id)}`);
    },
    forgotPassword: (email) => post("/auth/forgot-password", { email }),
    resetPassword: (body) => post("/auth/reset-password", body),
    deleteAccount: async (password) => {
      await client.send("DELETE", "/auth/account", { body: { password } });
    },
  };
}

export function useAuthApi(): AuthApi {
  const client = useApi();
  return useMemo(() => createAuthApi(client), [client]);
}
