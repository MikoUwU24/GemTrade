import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { problem, renderApp, route, SAMPLE_ME } from "../../auth/test-utils";

const ME_PATH = "/auth/me";
const REGISTER_PATH = "/auth/register";
const LOGIN_PATH = "/auth/login";
const EMAIL_LABEL = "Email";
const PASSWORD_LABEL = "Mật khẩu";
const NICKNAME_LABEL = "Biệt danh";
const VALID_EMAIL = "an@example.com";
const LONG_PASSWORD = "a-long-enough-password";
const SIGN_UP_BUTTON = "Đăng ký";

const notSignedIn = route("GET", ME_PATH, () => problem("UNAUTHENTICATED"));
const noContent = () => undefined;

beforeEach(() => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const typeInto = async (label: string, value: string) =>
  fireEvent.change(await screen.findByLabelText(label), { target: { value } });

async function fillRegisterForm(password: string) {
  await typeInto(EMAIL_LABEL, "An@Example.com");
  await typeInto(NICKNAME_LABEL, "an123");
  await typeInto(PASSWORD_LABEL, password);
  fireEvent.click(await screen.findByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: SIGN_UP_BUTTON }));
}

describe("RegisterPage", () => {
  it("shows field errors for a short password and unticked terms without calling the API", async () => {
    const { send } = renderApp("/register", [notSignedIn]);
    await typeInto(EMAIL_LABEL, VALID_EMAIL);
    await typeInto(NICKNAME_LABEL, "an123");
    await typeInto(PASSWORD_LABEL, "short");
    fireEvent.click(screen.getByRole("button", { name: SIGN_UP_BUTTON }));

    expect(await screen.findByText("Mật khẩu phải có ít nhất 10 ký tự")).toBeTruthy();
    expect(screen.getByText("Bạn cần đồng ý với điều khoản sử dụng")).toBeTruthy();
    expect(send).not.toHaveBeenCalledWith("POST", REGISTER_PATH, expect.anything());
  });

  it("maps PASSWORD_TOO_COMMON to a Vietnamese message", async () => {
    renderApp("/register", [notSignedIn, route("POST", REGISTER_PATH, () => problem("PASSWORD_TOO_COMMON"))]);
    await fillRegisterForm("password123");

    expect((await screen.findByRole("alert")).textContent).toBe("Mật khẩu quá phổ biến");
  });

  it("shows the check-your-email notice after a successful sign-up", async () => {
    const { send } = renderApp("/register", [
      notSignedIn,
      route("POST", REGISTER_PATH, () => ({ verificationEmail: "sent" })),
    ]);
    await fillRegisterForm(LONG_PASSWORD);

    expect(await screen.findByText("Kiểm tra email của bạn")).toBeTruthy();
    expect(send).toHaveBeenCalledWith("POST", REGISTER_PATH, {
      body: { email: VALID_EMAIL, password: LONG_PASSWORD, nickname: "an123", acceptTerms: true },
    });
  });
});

describe("LoginPage", () => {
  it("shows the lockout message on 429 LOGIN_LOCKED", async () => {
    renderApp("/login", [notSignedIn, route("POST", LOGIN_PATH, () => problem("LOGIN_LOCKED"))]);
    await typeInto(EMAIL_LABEL, VALID_EMAIL);
    await typeInto(PASSWORD_LABEL, "whatever");
    fireEvent.click(screen.getByRole("button", { name: "Đăng nhập" }));

    expect(await screen.findByText("Sai quá 5 lần, thử lại sau 15 phút")).toBeTruthy();
  });

  it("signs in and returns to the next path", async () => {
    let isSignedIn = false;
    const { router } = renderApp("/login?next=%2Faccount", [
      route("GET", ME_PATH, () => (isSignedIn ? SAMPLE_ME : problem("UNAUTHENTICATED"))),
      route("POST", LOGIN_PATH, () => {
        isSignedIn = true;
      }),
      route("GET", "/auth/sessions", () => ({ sessions: [] })),
    ]);
    await typeInto(EMAIL_LABEL, VALID_EMAIL);
    await typeInto(PASSWORD_LABEL, "whatever");
    fireEvent.click(screen.getByRole("button", { name: "Đăng nhập" }));

    await waitFor(() => expect(router.state.location.pathname).toBe("/account"));
  });

});

describe("LoginPage identity handling", () => {
  it("refetches identity and drops cached user data after sign-in", async () => {
    let isSignedIn = false;
    const { queryClient } = renderApp("/login", [
      route("GET", ME_PATH, () => (isSignedIn ? SAMPLE_ME : problem("UNAUTHENTICATED"))),
      route("POST", LOGIN_PATH, () => {
        isSignedIn = true;
      }),
    ]);
    await typeInto(EMAIL_LABEL, VALID_EMAIL);
    queryClient.setQueryData(["watchlists"], ["stale"]);
    await typeInto(PASSWORD_LABEL, "whatever");
    fireEvent.click(screen.getByRole("button", { name: "Đăng nhập" }));

    await waitFor(() => expect(queryClient.getQueryData(["me"])).toEqual(SAMPLE_ME));
    expect(queryClient.getQueryData(["watchlists"])).toBeUndefined();
  });

  it("ignores a hostile next and lands on the dashboard", async () => {
    let isSignedIn = false;
    const { router } = renderApp("/login?next=https%3A%2F%2Fevil.test", [
      route("GET", ME_PATH, () => (isSignedIn ? SAMPLE_ME : problem("UNAUTHENTICATED"))),
      route("POST", LOGIN_PATH, () => {
        isSignedIn = true;
      }),
    ]);
    await typeInto(EMAIL_LABEL, VALID_EMAIL);
    await typeInto(PASSWORD_LABEL, "whatever");
    fireEvent.click(screen.getByRole("button", { name: "Đăng nhập" }));

    await waitFor(() => expect(router.state.location.pathname).toBe("/dashboard"));
    expect(router.state.location.href).toBe("/dashboard");
  });
});

describe("VerifyEmailPage", () => {
  it("says the link was already used on 410 TOKEN_USED", async () => {
    renderApp("/verify-email?token=abc", [
      notSignedIn,
      route("POST", "/auth/verify-email", () => problem("TOKEN_USED")),
    ]);
    expect(await screen.findByText("Liên kết đã được sử dụng")).toBeTruthy();
  });

  it("confirms on success", async () => {
    renderApp("/verify-email?token=abc", [notSignedIn, route("POST", "/auth/verify-email", noContent)]);
    expect(await screen.findByText(/Email đã được xác thực/)).toBeTruthy();
  });
});

describe("ResetPasswordPage", () => {
  it("submits the token with the new password", async () => {
    const { send } = renderApp("/reset-password?token=tok", [
      notSignedIn,
      route("POST", "/auth/reset-password", noContent),
    ]);
    await typeInto("Mật khẩu mới", LONG_PASSWORD);
    fireEvent.click(screen.getByRole("button", { name: "Đổi mật khẩu" }));

    expect(await screen.findByText("Mật khẩu đã được đổi.")).toBeTruthy();
    expect(send).toHaveBeenCalledWith("POST", "/auth/reset-password", {
      body: { token: "tok", password: LONG_PASSWORD },
    });
  });
});

describe("ForgotPasswordPage", () => {
  it("shows the neutral confirmation", async () => {
    renderApp("/forgot-password", [notSignedIn, route("POST", "/auth/forgot-password", noContent)]);
    await typeInto(EMAIL_LABEL, VALID_EMAIL);
    fireEvent.click(screen.getByRole("button", { name: "Gửi liên kết" }));

    expect(await screen.findByText(/Nếu email tồn tại/)).toBeTruthy();
  });
});
