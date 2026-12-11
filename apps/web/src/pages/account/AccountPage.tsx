import { RequireAuth } from "../../auth/RequireAuth";
import { useMe } from "../../auth/use-me";
import { DeleteAccountForm } from "./DeleteAccountForm";
import { NicknameForm } from "./NicknameForm";
import { NotificationSettings } from "./NotificationSettings";
import { PublicPerformanceToggle } from "./PublicPerformanceToggle";
import { SessionList } from "./SessionList";
import { StartPageSetting } from "./StartPageSetting";

function AccountContent() {
  const { me } = useMe();
  if (me === null) return null;
  return (
    <main className="mx-auto max-w-xl space-y-8 p-4">
      <h1 className="text-2xl font-semibold">Tài khoản</h1>
      <p className="text-sm text-muted-foreground">{me.email}</p>
      <NicknameForm nickname={me.nickname} />
      <PublicPerformanceToggle emailVerified={me.emailVerified} />
      <StartPageSetting emailVerified={me.emailVerified} />
      <NotificationSettings />
      <SessionList />
      <DeleteAccountForm />
    </main>
  );
}

export function AccountPage() {
  return (
    <RequireAuth>
      <AccountContent />
    </RequireAuth>
  );
}
