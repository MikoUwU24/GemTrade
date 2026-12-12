import { userSettingsSchema } from "@gemtrade/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import { useApi } from "../api/context";
import { useMe } from "../auth/use-me";
import { USER_SETTINGS_PATH, USER_SETTINGS_QUERY_KEY, useUserSettings } from "../pages/account/use-user-settings";
import { TOUR_STEPS } from "./tour-steps";

interface OnboardingValue {
  readonly stepIndex: number | null;
  readonly next: () => void;
  readonly finish: () => void;
  readonly restart: () => void;
}

const OnboardingContext = createContext<OnboardingValue | null>(null);

function useMarkDone() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async () => userSettingsSchema.parse(await api.send("PUT", USER_SETTINGS_PATH, { body: { onboardingDone: true } })),
    onSuccess: (settings) => queryClient.setQueryData(USER_SETTINGS_QUERY_KEY, settings),
  });
}

/** Spec §6.3: shown once to a verified user whose onboardingDone is false; finishing or skipping saves it. */
export function OnboardingProvider({ children }: { readonly children: ReactNode }) {
  const { me } = useMe();
  const isAccount = me?.emailVerified === true;
  const settings = useUserSettings(isAccount);
  const markDone = useMarkDone();
  const { mutate } = markDone;
  const [manualStep, setManualStep] = useState<number | null>(null);
  const [closed, setClosed] = useState(false);
  const firstVisit = isAccount && settings.data?.onboardingDone === false && !closed;
  const stepIndex = manualStep ?? (firstVisit ? 0 : null);
  const finish = useCallback(() => {
    setManualStep(null);
    setClosed(true);
    if (isAccount && settings.data?.onboardingDone !== true) mutate();
  }, [isAccount, mutate, settings.data?.onboardingDone]);
  const next = useCallback(() => {
    if (stepIndex === null) return;
    if (stepIndex + 1 >= TOUR_STEPS.length) finish();
    else setManualStep(stepIndex + 1);
  }, [finish, stepIndex]);
  const restart = useCallback(() => setManualStep(0), []);
  const value = useMemo(() => ({ stepIndex: isAccount ? stepIndex : null, next, finish, restart }), [finish, isAccount, next, restart, stepIndex]);
  return <OnboardingContext.Provider value={value}>{children}</OnboardingContext.Provider>;
}

/** Null outside the app shell (isolated component tests). */
export function useOnboarding(): OnboardingValue | null {
  return useContext(OnboardingContext);
}
