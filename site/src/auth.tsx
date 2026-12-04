import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { startGoogle } from "./google.js";
import { api, ApiError, nextPage, saveSession, session } from "./session.js";

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const resendGap = 30;
type AuthField = "email" | "consent" | "code";
type Work = "email" | "code" | "resend";

function next() {
  return nextPage(new URLSearchParams(location.search).get("next"));
}

export function Auth({ register }: { register: boolean }) {
  const [googleClient, setGoogleClient] = useState("");
  const [email, setEmail] = useState("");
  const [codeStep, setCodeStep] = useState(false);
  const [errors, setErrors] = useState<Partial<Record<AuthField, string>>>({});
  const [status, setStatus] = useState({ message: "", error: false });
  const [working, setWorking] = useState<Work>();
  const [resendAt, setResendAt] = useState(0);
  const [left, setLeft] = useState(0);
  const [focus, setFocus] = useState<{ field: AuthField }>();
  const pending = useRef(false);
  const emailInput = useRef<HTMLInputElement>(null);
  const consent = useRef<HTMLInputElement>(null);
  const codeInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (session()) {
      location.replace(next());
      return;
    }
    let current = true;
    void api("/v1/config")
      .then((config) => {
        if (current && config.googleClientId)
          setGoogleClient(config.googleClientId);
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, []);

  useEffect(() => {
    const tick = () => {
      const remaining = Math.max(0, Math.ceil((resendAt - Date.now()) / 1000));
      setLeft(remaining);
      if (!remaining) window.clearInterval(timer);
    };
    if (!resendAt) return;
    const timer = window.setInterval(tick, 1000);
    tick();
    return () => window.clearInterval(timer);
  }, [resendAt]);

  useLayoutEffect(() => {
    if (focus) {
      const refs = { email: emailInput, consent, code: codeInput };
      refs[focus.field].current?.focus();
    }
  }, [focus]);

  function say(message = "", error = false) {
    setStatus({ message, error });
  }

  function fieldError(field: AuthField, message: string) {
    setErrors((previous) => ({ ...previous, [field]: message }));
    setFocus({ field });
  }

  function fieldAttrs(field: AuthField) {
    return {
      "aria-invalid": errors[field] ? (true as const) : undefined,
      "aria-describedby": errors[field] ? `${field}-error` : undefined,
      onChange: () =>
        setErrors((previous) => ({ ...previous, [field]: undefined })),
    };
  }

  function errorNote(field: AuthField) {
    return (
      errors[field] && (
        <span className="field-error" id={`${field}-error`}>
          {errors[field]}
        </span>
      )
    );
  }

  async function run(work: Work, action: () => Promise<void>) {
    if (pending.current) return;
    pending.current = true;
    setWorking(work);
    try {
      await action();
    } catch (error) {
      say(
        error instanceof Error
          ? error.message
          : "Something went wrong. Try again.",
        true,
      );
    } finally {
      pending.current = false;
      setWorking(undefined);
    }
  }

  async function sendCode(address: string) {
    let message = "Code sent. It expires in 10 minutes.";
    let wait = resendGap;
    try {
      await api("/v1/auth/email/start", {
        method: "POST",
        body: { email: address },
      });
    } catch (error) {
      // A recently sent code is still valid. Honor the server's resend timer.
      if (
        !(error instanceof ApiError) ||
        error.status !== 429 ||
        error.retryAfter <= 0
      )
        throw error;
      message = "A code was sent to this address moments ago. Enter it below.";
      wait = error.retryAfter;
    }
    setEmail(address);
    setCodeStep(true);
    setLeft(wait);
    setResendAt(Date.now() + wait * 1000);
    say(message);
    setFocus({ field: "code" });
  }

  function submitEmail(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current) return;
    const address = emailInput.current?.value.trim() ?? "";
    say();
    if (!address) return fieldError("email", "Enter your email address.");
    if (!emailPattern.test(address))
      return fieldError(
        "email",
        "That does not look like an email address. Check it for typos.",
      );
    if (register && !consent.current?.checked)
      return fieldError(
        "consent",
        "Tick this box to confirm you have read the data notice.",
      );
    void run("email", () => sendCode(address));
  }

  function submitCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current) return;
    const code = codeInput.current?.value.replace(/\s+/g, "") ?? "";
    say();
    if (!code)
      return fieldError("code", "Enter the 6-digit code from the email.");
    if (!/^\d{6}$/.test(code))
      return fieldError("code", "The code is 6 digits, numbers only.");
    void run("code", async () => {
      try {
        const result = await api("/v1/auth/email/verify", {
          method: "POST",
          body: { email, code },
        });
        saveSession(result.token, result.account.email);
        say("Signed in.");
        location.assign(next());
      } catch (error) {
        if (
          error instanceof ApiError &&
          (error.status === 400 || error.status === 401)
        )
          return fieldError("code", error.message);
        throw error;
      }
    });
  }

  return (
    <section className="doc auth" data-auth="">
      <h1>{register ? "Open an account" : "Log in"}</h1>
      <p className="lede">
        {register
          ? "Your account tracks the jobs you apply to and how you pay. You get 30 free applications each month from your signup date, with no card needed."
          : "Continue with Google, or get a 6-digit code by email. There is no password to remember."}
      </p>
      <div className="google" data-google="" hidden={!googleClient}>
        <button
          className="google-button"
          type="button"
          onClick={() => {
            if (register && !consent.current?.checked) {
              say(
                "Tick the data notice box first, then sign up with Google.",
                true,
              );
              setFocus({ field: "consent" });
              return;
            }
            startGoogle(googleClient, next());
          }}
        >
          <img src="/google-g.svg" alt="" width={18} height={18} />
          {register ? "Sign up with Google" : "Continue with Google"}
        </button>
        <p className="divider">
          <span>or with a code sent to your email</span>
        </p>
      </div>
      <form
        className="form-boxes"
        data-email-form=""
        noValidate
        hidden={codeStep}
        aria-busy={working === "email" || undefined}
        onSubmit={submitEmail}
      >
        <label className={errors.email ? "field wide invalid" : "field wide"}>
          <span className="label">
            <b>1</b>Email address
          </span>
          <input
            className="entry-input"
            name="email"
            type="email"
            autoComplete="email"
            maxLength={254}
            required
            spellCheck={false}
            ref={emailInput}
            {...fieldAttrs("email")}
          />
          {errorNote("email")}
        </label>
        {register && (
          <label
            className={
              errors.consent ? "field wide check invalid" : "field wide check"
            }
          >
            <input
              name="consent"
              type="checkbox"
              required
              ref={consent}
              {...fieldAttrs("consent")}
            />
            <span>
              I agree to the <a href="/terms/">terms of service</a> and have
              read the <a href="/privacy/">data notice</a>. My profile stays in
              my browser; ApplyTally keeps my email, the jobs I apply to and
              what I pay.
            </span>
            {errorNote("consent")}
          </label>
        )}
        <div className="form-actions">
          <button
            className={
              working === "email" ? "ink-button working" : "ink-button"
            }
            type="submit"
            disabled={working === "email"}
          >
            {working === "email" ? "Sending code…" : "Email me a code"}
          </button>
        </div>
      </form>
      <form
        className="form-boxes"
        data-code-form=""
        hidden={!codeStep}
        noValidate
        aria-busy={working === "code" || working === "resend" || undefined}
        onSubmit={submitCode}
      >
        <p className="sent">
          Code sent to{" "}
          <span className="typed" data-sent-to="">
            {email}
          </span>
        </p>
        <label className={errors.code ? "field wide invalid" : "field wide"}>
          <span className="label">
            <b>2</b>6-digit code
          </span>
          <input
            className="entry-input code"
            name="code"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={7}
            required
            ref={codeInput}
            {...fieldAttrs("code")}
          />
          {errorNote("code")}
        </label>
        <div className="form-actions">
          <button
            className={working === "code" ? "ink-button working" : "ink-button"}
            type="submit"
            disabled={working === "code" || working === "resend"}
          >
            {working === "code"
              ? "Checking…"
              : register
                ? "Open my account"
                : "Log in"}
          </button>
          <button
            className={
              working === "resend" ? "text-button working" : "text-button"
            }
            type="button"
            data-resend=""
            disabled={left > 0 || !!working}
            onClick={() => {
              setErrors((previous) => ({ ...previous, code: undefined }));
              void run("resend", () => sendCode(email));
            }}
          >
            {working === "resend"
              ? "Sending…"
              : left > 0
                ? `Send a new code in ${left}s`
                : "Send a new code"}
          </button>
          <button
            className="text-button"
            type="button"
            data-change-email=""
            disabled={working === "code" || working === "resend"}
            onClick={() => {
              setCodeStep(false);
              say();
              setFocus({ field: "email" });
            }}
          >
            Use a different email
          </button>
        </div>
      </form>
      <p
        className={status.error ? "status error" : "status"}
        data-status=""
        role="status"
        aria-live="polite"
      >
        {status.message}
      </p>
      <p className="fine switch">
        {register ? (
          <>
            Already registered? <a href="/login/">Log in</a>.
          </>
        ) : (
          <>
            New to ApplyTally? <a href="/register/">Register</a>.
          </>
        )}
      </p>
    </section>
  );
}
