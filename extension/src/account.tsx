import { api } from "./api.js";
import type {
  Account,
  AccountSummary,
  Application,
  ServiceConfig,
} from "./contracts.js";
import { clearSession, saveSession, sessionToken } from "./session.js";
import { saveDownload } from "./resume-library.js";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { fieldValue, useActivity } from "./ui.js";

export function money(cents: number): string {
  if (cents > 0 && cents < 100) return `${cents}¢`;
  return (cents / 100).toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
  });
}

function dateLabel(seconds: number): string {
  return new Date(seconds * 1000).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
}

type AccountScreen =
  | { kind: "error"; message: string }
  | { kind: "local" }
  | { kind: "signin"; config: ServiceConfig }
  | { kind: "account"; config: ServiceConfig; summary: AccountSummary };

export function AccountView({
  active,
  version,
  visit,
  onChange,
}: {
  active: boolean;
  version: number;
  visit: number;
  onChange: (email?: string) => void;
}) {
  const { status } = useActivity();
  const [screen, setScreen] = useState<AccountScreen>();
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    if (!active) return;
    let current = true;
    async function load() {
      let config: ServiceConfig;
      try {
        config = await api.config();
      } catch (error) {
        if (current)
          setScreen({
            kind: "error",
            message:
              error instanceof Error
                ? error.message
                : "Could not reach ApplyTally.",
          });
        return;
      }
      if (!config.auth) {
        if (current) setScreen({ kind: "local" });
        return;
      }
      if (!(await sessionToken())) {
        if (current) {
          setScreen({ kind: "signin", config });
        }
        return;
      }
      try {
        const summary = await api.account();
        if (current) {
          setScreen({ kind: "account", config, summary });
        }
      } catch (error) {
        const signedIn = await sessionToken();
        if (!current) return;
        if (!signedIn) {
          setScreen({ kind: "signin", config });
        }
        status(
          error instanceof Error ? error.message : "Could not load account.",
          true,
        );
      }
    }
    void load().catch(() => {
      if (current) status("Could not open your account.", true);
    });
    return () => {
      current = false;
    };
  }, [active, version, visit, retry, status]);

  if (!screen) return null;
  if (screen.kind === "error")
    return (
      <>
        <h1>Account</h1>
        <p className="intro">{screen.message}</p>
        <button
          type="button"
          className="secondary"
          onClick={() => setRetry((count) => count + 1)}
        >
          Try again
        </button>
      </>
    );
  if (screen.kind === "local")
    return (
      <>
        <h1>Account</h1>
        <p className="intro">
          ApplyTally is running on this computer. Accounts and billing are off
          in local mode.
        </p>
      </>
    );
  if (screen.kind === "signin")
    return (
      <SignIn
        config={screen.config}
        signedIn={async (result) => {
          await saveSession(result.token, result.account.email);
          const summary = {
            account: result.account,
            applications: result.applications,
          };
          setScreen({ kind: "account", config: screen.config, summary });
          status(`Signed in as ${result.account.email}.`);
          onChange(result.account.email);
        }}
      />
    );

  return (
    <AccountSummaryView
      key={visit}
      summary={screen.summary}
      siteUrl={screen.config.siteUrl}
      update={(account) => {
        const summary = { ...screen.summary, account };
        setScreen({ ...screen, summary });
      }}
      signedOut={() => {
        setScreen({ kind: "signin", config: screen.config });
        onChange();
      }}
    />
  );
}

function SignIn({
  config,
  signedIn,
}: {
  config: ServiceConfig;
  signedIn: (result: AccountSummary & { token: string }) => Promise<void>;
}) {
  const { busy, perform, status } = useActivity();
  const [pendingEmail, setPendingEmail] = useState("");
  const codeInput = useRef<HTMLInputElement>(null);
  const focusCode = useRef(false);
  useLayoutEffect(() => {
    if (!busy && focusCode.current && codeInput.current) {
      focusCode.current = false;
      codeInput.current.focus();
    }
  }, [busy, pendingEmail]);

  function google(clientId: string) {
    void perform("Opening Google…", async () => {
      const nonce = crypto.randomUUID();
      const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
      url.search = new URLSearchParams({
        client_id: clientId,
        response_type: "id_token",
        redirect_uri: chrome.identity.getRedirectURL(),
        scope: "openid email",
        nonce,
        prompt: "select_account",
      }).toString();
      const redirect = await chrome.identity.launchWebAuthFlow({
        url: url.toString(),
        interactive: true,
      });
      const token = redirect
        ? new URLSearchParams(new URL(redirect).hash.slice(1)).get("id_token")
        : null;
      if (!token) throw new Error("Google sign-in was canceled.");
      await signedIn(await api.google(token, nonce));
    });
  }

  function start(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const email = fieldValue(event.currentTarget, "email").trim();
    void perform("Sending your code…", async () => {
      await api.startEmail(email);
      focusCode.current = true;
      setPendingEmail(email);
      status(`We sent a 6-digit code to ${email}.`);
    });
  }

  function verify(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const code = fieldValue(event.currentTarget, "code").trim();
    void perform("Checking your code…", async () => {
      await signedIn(await api.verifyEmail(pendingEmail, code));
    });
  }

  return (
    <div className="signin">
      <h1>Sign in to ApplyTally</h1>
      <p className="intro">
        Your account tracks the applications you make. Your profile stays in
        this browser.
      </p>
      {(config.googleExtensionClientId || config.googleClientId) && (
        <>
          <button
            type="button"
            className="primary wide"
            onClick={() => {
              const clientId =
                config.googleExtensionClientId || config.googleClientId;
              if (clientId) google(clientId);
            }}
          >
            Continue with Google
          </button>
          <p className="divider">or use your email</p>
        </>
      )}
      {pendingEmail ? (
        <form key="code" className="fields" onSubmit={verify}>
          <label>
            Code sent to {pendingEmail}
            <input
              name="code"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9]{6}"
              maxLength={6}
              required
              ref={codeInput}
            />
          </label>
          <div className="actions">
            <button type="submit" className="primary">
              Sign in
            </button>
            <button
              type="button"
              className="quiet"
              onClick={() => {
                setPendingEmail("");
                status();
              }}
            >
              Use a different email
            </button>
          </div>
        </form>
      ) : (
        <form key="email" className="fields" onSubmit={start}>
          <label>
            Email
            <input
              type="email"
              name="email"
              autoComplete="email"
              required
              maxLength={250}
            />
          </label>
          <button type="submit" className="secondary">
            Email me a code
          </button>
        </form>
      )}
    </div>
  );
}

function AccountSummaryView({
  summary: { account, applications },
  siteUrl,
  update,
  signedOut,
}: {
  summary: AccountSummary;
  siteUrl?: string;
  update: (account: Account) => void;
  signedOut: () => void;
}) {
  const { perform, status } = useActivity();
  const { pricing } = account;
  const freeUsed = account.freeLimit - account.freeRemaining;
  const methods: string[] = [];
  if (account.creditCents > 0)
    methods.push(`${money(account.creditCents)} in prepaid credits`);
  if (account.paymentReady)
    methods.push(
      `monthly billing to ${account.cardBrand ? account.cardBrand[0]!.toUpperCase() + account.cardBrand.slice(1) : "your card"}${account.cardLast4 ? ` ending ${account.cardLast4}` : ""}`,
    );
  const needsPayment =
    account.pastDue ||
    (!account.unlimitedAccess &&
      account.freeRemaining === 0 &&
      !account.paymentReady &&
      account.creditCents < pricing.tailoredCents);

  function redeem(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const code = fieldValue(event.currentTarget, "promo");
    void perform("Applying code…", async () => {
      const { account: updated } = await api.redeem(code);
      update(updated);
      status(
        updated.unlimitedAccess
          ? "Code applied. Unlimited free applications unlocked."
          : `Code applied. You have ${updated.freeRemaining} free applications left.`,
      );
    });
  }

  function deleteAccount(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (
      fieldValue(event.currentTarget, "confirm-email").trim().toLowerCase() !==
      account.email
    ) {
      status("Type your account email exactly to delete the account.", true);
      return;
    }
    void perform("Deleting your account…", async () => {
      await api.deleteAccount(account.email);
      await clearSession();
      status("Your account was deleted.");
      signedOut();
    });
  }

  return (
    <>
      <div className="account-head">
        <h1>Account</h1>
        <p className="intro">{account.email}</p>
      </div>
      <section className="plan">
        <h2>Applications</h2>
        {account.unlimitedAccess ? (
          <p>Unlimited free applications</p>
        ) : (
          <MeterRow
            label={`${freeUsed} of ${account.freeLimit} free applications used`}
            value={freeUsed}
            max={account.freeLimit}
            kind="free"
          />
        )}
        {!account.unlimitedAccess && !!account.freeResetsAt && (
          <p className="fine">
            Monthly allowance renews{" "}
            {new Date(account.freeResetsAt * 1000).toLocaleString("en-US", {
              dateStyle: "medium",
              timeStyle: "short",
              timeZone: "UTC",
            })}{" "}
            UTC.
          </p>
        )}
        <MeterRow
          label={`${money(account.monthCents)} of ${money(pricing.monthlyCapCents)} this month`}
          value={account.monthCents}
          max={pricing.monthlyCapCents}
          kind="spend"
        />
        {!account.unlimitedAccess && (
          <p className="fine">
            After your free applications, each job costs{" "}
            {money(pricing.autofillCents)} to autofill, or{" "}
            {money(pricing.tailoredCents)} with a tailored résumé. The same job
            is never charged twice. You spend at most{" "}
            {money(pricing.monthlyCapCents)} a month, credits included. Past
            that, applications are free until the 1st.
          </p>
        )}
      </section>
      <section className="section">
        <h2>Payment</h2>
        {account.pastDue && (
          <p className="notice error">
            Your last monthly bill was not paid. Save a new card or buy credits
            on the website to keep applying.
          </p>
        )}
        <p className="fine">
          {account.unlimitedAccess
            ? "Your promo covers future usage. Previous charges are still due."
            : methods.length
              ? `Paying with ${methods.join(", then ")}.`
              : account.freeRemaining > 0
                ? `Nothing to pay for your ${account.freeRemaining} remaining free applications.`
                : "Buy credits or add a card for monthly billing to keep applying."}
        </p>
        {siteUrl && (
          <div className="actions">
            <button
              type="button"
              className={needsPayment ? "primary" : "secondary"}
              onClick={() => {
                void perform(
                  "Opening your account on the website…",
                  async () => {
                    const result = await chrome.runtime.sendMessage({
                      type: "open-payment",
                    });
                    if (!result?.ok)
                      throw new Error(
                        result?.error ?? "Could not open the payment page.",
                      );
                  },
                );
              }}
            >
              {methods.length || account.unlimitedAccess
                ? "Manage payment"
                : "Buy credits or add a card"}
            </button>
          </div>
        )}
      </section>
      <section className="section">
        <h2>Promo code</h2>
        {account.promo ? (
          <p className="fine">{account.promo} applied.</p>
        ) : (
          <form className="input-action" onSubmit={redeem}>
            <input
              name="promo"
              maxLength={64}
              aria-label="Promo code"
              autoCapitalize="characters"
              spellCheck={false}
            />
            <button type="submit" className="secondary compact">
              Apply
            </button>
          </form>
        )}
      </section>
      <section className="section">
        <h2>Recent applications</h2>
        {applications.length ? (
          <ul className="ledger">
            {applications.slice(0, 20).map((application, index) => (
              <LedgerRow key={index} app={application} />
            ))}
          </ul>
        ) : (
          <p className="fine">
            Applications appear here after you approve autofill or download a
            tailored résumé.
          </p>
        )}
      </section>
      <section className="section">
        <h2>Your data</h2>
        <p className="fine">
          Download what your account stores, or delete the account and its
          application history. Your profile and résumés in this browser are not
          affected; clear them under Profile.
        </p>
        <div className="actions">
          <button
            type="button"
            className="secondary"
            onClick={() => {
              void perform("Preparing your data…", async () => {
                saveDownload(
                  await api.exportAccount(),
                  "applytally-account.json",
                );
                status("Account data downloaded.");
              });
            }}
          >
            Download my data
          </button>
        </div>
        <details className="danger-zone">
          <summary>Delete account</summary>
          <form className="fields" onSubmit={deleteAccount}>
            <p className="fine">
              Deletes your sign-in, payment status and the list of jobs you
              applied to. Months already billed stay on your invoices. Your used
              free applications are remembered if you sign up again.
            </p>
            <label>
              Type your account email to confirm
              <input
                type="email"
                name="confirm-email"
                autoComplete="off"
                placeholder={account.email}
                spellCheck={false}
              />
            </label>
            <button type="submit" className="secondary danger">
              Delete account
            </button>
          </form>
        </details>
      </section>
      <div className="actions">
        <button
          type="button"
          className="quiet"
          onClick={() => {
            void perform("Signing out…", async () => {
              await api.signOut().catch(() => undefined);
              await clearSession();
              status("Signed out.");
              signedOut();
            });
          }}
        >
          Sign out
        </button>
      </div>
    </>
  );
}

function MeterRow({
  label,
  value,
  max,
  kind,
}: {
  label: string;
  value: number;
  max: number;
  kind: string;
}) {
  const upper = Math.max(1, max);
  return (
    <div className={`meter-row ${kind}`}>
      <span>{label}</span>
      <meter
        min={0}
        max={upper}
        value={Math.min(value, upper)}
        aria-label={label}
      />
    </div>
  );
}

function LedgerRow({ app }: { app: Application }) {
  return (
    <li>
      <div className="row between">
        <strong>{app.title || "Untitled job"}</strong>
        <span className="amount">
          {app.free ? "Free" : money(app.chargedCents)}
        </span>
      </div>
      <span className="fine">
        {[
          app.organization,
          app.tier === "tailored" ? "Tailored résumé" : "Autofill",
          dateLabel(app.updated),
        ]
          .filter(Boolean)
          .join(" · ")}
      </span>
    </li>
  );
}
