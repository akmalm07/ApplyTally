import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import type { Stripe, StripeElements } from "@stripe/stripe-js";
import {
  api,
  ApiError,
  billingConfig,
  clearSession,
  money,
  saveSession,
  session,
  type BillingConfig,
  type BillingHistory,
} from "./session.js";
import {
  chromeMessaging,
  firefoxBridge,
  sendToExtension,
} from "./extension-link.js";
import { appearance, loadStripe, paymentFonts } from "./stripe.js";
import { PaymentConfirmation, type Receipt } from "./celebrate.js";

type Mode = "credits" | "monthly";

function login() {
  location.replace("/login/?next=/account/");
}

function errorMessage(error: unknown) {
  return error instanceof Error
    ? error.message
    : "Something went wrong. Try again.";
}

async function signInFromExtension(): Promise<boolean> {
  const params = new URLSearchParams(location.hash.slice(1));
  const nonce = params.get("handoff");
  if (!nonce) return false;
  const extension = params.get("extension") ?? "";
  window.history.replaceState(null, "", location.pathname + location.search);
  const error = new Error(
    "Could not sign in from the extension. Open payment settings from ApplyTally again.",
  );
  // Chrome addresses the extension by ID; Firefox relays without one.
  if (
    !/^[a-f0-9-]{36}$/.test(nonce) ||
    !(firefoxBridge() || (/^[a-p]{32}$/.test(extension) && chromeMessaging()))
  )
    throw error;
  const credentials = (await sendToExtension(extension, {
    type: "payment-session",
    nonce,
  })) as { token?: unknown; email?: unknown } | null | undefined;
  if (
    typeof credentials?.token !== "string" ||
    typeof credentials?.email !== "string"
  )
    throw error;
  saveSession(credentials.token, credentials.email);
  location.replace(location.pathname + location.search);
  return true;
}

export function Account() {
  const [history, setHistory] = useState<BillingHistory>();
  const [config, setConfig] = useState<BillingConfig>();
  const [stripe, setStripe] = useState<Stripe>();
  const [mode, setMode] = useState<Mode>("credits");
  const [pack, setPack] = useState(1000);
  const [loading, setLoading] = useState(true);
  const [ready, setReady] = useState(false);
  const [working, setWorking] = useState(false);
  const [paymentRevision, setPaymentRevision] = useState(0);
  const [payError, setPayError] = useState("");
  const [status, setStatus] = useState({ message: "", error: false });
  const [receipt, setReceipt] = useState<Receipt>();
  const [priorityBusy, setPriorityBusy] = useState(false);
  const statusNode = useRef<HTMLParagraphElement>(null);
  const paymentSlot = useRef<HTMLDivElement>(null);
  const elements = useRef<StripeElements | undefined>(undefined);
  const latestPack = useRef(pack);
  const paying = useRef(false);
  const redeeming = useRef(false);
  const [promoBusy, setPromoBusy] = useState(false);
  const account = history?.account;
  const showPayment = !account?.unlimitedAccess || !!account.pastDue;

  const say = useCallback(
    (message: string, error = false) => setStatus({ message, error }),
    [],
  );
  const fail = useCallback(
    (error: unknown) => {
      if (error instanceof ApiError && error.status === 401) {
        login();
        return;
      }
      say(errorMessage(error), true);
    },
    [say],
  );

  const confirm = useCallback(
    async (intent: string, before: number) => {
      const result = await api("/v1/billing/confirm", {
        method: "POST",
        body: { intent },
      });
      if ("status" in result) {
        say(result.message);
        return;
      }
      setHistory(result);
      const credits = intent.startsWith("pi_");
      const added = Math.max(0, result.account.creditCents - before);
      const brand = result.account.cardBrand;
      say(
        credits
          ? `Added ${money(added)} in credits.`
          : "Card saved. You will be billed monthly for what you use.",
      );
      // A receipt the visitor can read; it throws confetti when it opens.
      setReceipt({
        kind: credits ? "credits" : "card",
        amountCents: added,
        balanceCents: result.account.creditCents,
        card: `${brand ? brand[0]!.toUpperCase() + brand.slice(1) : "Card"} ···· ${result.account.cardLast4 || "····"}`,
        reference: intent.slice(-10).toUpperCase(),
        at: new Date(),
      });
    },
    [say],
  );

  useEffect(() => {
    let current = true;
    async function start() {
      if (await signInFromExtension()) return;
      if (!session()) {
        login();
        return;
      }
      if (!current) return;
      const [result, billing] = await Promise.all([
        api("/v1/config"),
        api("/v1/billing"),
      ]);
      if (!current) return;
      const options = billingConfig(result);
      const initial = options.creditPacks.includes(1000)
        ? 1000
        : options.creditPacks[0]!;
      latestPack.current = initial;
      setPack(initial);
      setConfig(options);
      setHistory(billing);

      const params = new URLSearchParams(location.search);
      const returned =
        params.get("payment_intent") ?? params.get("setup_intent");
      if (returned) {
        window.history.replaceState(null, "", "/account/");
        await confirm(returned, billing.account.creditCents).catch(fail);
      }
      if (
        options.stripePublishableKey &&
        (!billing.account.unlimitedAccess || billing.account.pastDue)
      ) {
        const instance = await loadStripe(options.stripePublishableKey);
        if (current) setStripe(instance);
      }
    }
    void start()
      .catch((error: unknown) => {
        if (current) fail(error);
      })
      .finally(() => {
        if (current) setLoading(false);
      });
    return () => {
      current = false;
    };
  }, [confirm, fail]);

  // Mount a deferred Payment Element. Card data goes directly to Stripe.
  // Creating an intent happens only on submit, after Stripe validates the form.
  useEffect(() => {
    if (!showPayment || !stripe || !config || !paymentSlot.current) return;
    try {
      const shared = {
        currency: "usd",
        appearance,
        fonts: paymentFonts(),
        ...(config.stripePaymentMethodConfiguration && {
          paymentMethodConfiguration: config.stripePaymentMethodConfiguration,
        }),
      };
      const group = stripe.elements(
        mode === "credits"
          ? { mode: "payment", amount: latestPack.current, ...shared }
          : { mode: "setup", ...shared },
      );
      const element = group.create("payment", {
        layout: "tabs",
        wallets: { googlePay: "auto", applePay: "auto", link: "never" },
      });
      element.on("change", () => setPayError(""));
      element.mount(paymentSlot.current);
      elements.current = group;
      setReady(true);
      return () => {
        elements.current = undefined;
        element.destroy();
      };
    } catch (error) {
      setReady(false);
      fail(error);
    }
  }, [stripe, config, mode, paymentRevision, fail, showPayment]);

  function selectMode(next: Mode) {
    if (paying.current || next === mode) return;
    setPayError("");
    setReady(false);
    setMode(next);
  }

  function selectPack(cents: number) {
    if (paying.current) return;
    latestPack.current = cents;
    setPack(cents);
    elements.current?.update({ amount: cents });
  }

  function pay(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const group = elements.current;
    if (
      paying.current ||
      redeeming.current ||
      !showPayment ||
      !group ||
      !stripe
    )
      return;
    paying.current = true;
    setWorking(true);
    setPayError("");
    void (async () => {
      try {
        const { error: invalid } = await group.submit();
        if (invalid) {
          setPayError(invalid.message ?? "The payment did not go through.");
          return;
        }
        const started = await api(
          mode === "credits" ? "/v1/billing/credits" : "/v1/billing/card",
          {
            method: "POST",
            body: mode === "credits" ? { cents: pack } : {},
          },
        );
        const options = {
          elements: group,
          clientSecret: started.clientSecret,
          confirmParams: { return_url: `${location.origin}/account/` },
          redirect: "if_required" as const,
        };
        const { error } =
          mode === "credits"
            ? await stripe.confirmPayment(options)
            : await stripe.confirmSetup(options);
        if (error) {
          setPayError(error.message ?? "The payment did not go through.");
          return;
        }
        await confirm(started.intent, history?.account.creditCents ?? 0);
        setReady(false);
        setPaymentRevision((count) => count + 1);
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) fail(error);
        else setPayError(errorMessage(error));
      } finally {
        paying.current = false;
        setWorking(false);
      }
    })();
  }

  function redeemPromo(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (redeeming.current || paying.current) return;
    const code = String(
      new FormData(event.currentTarget).get("promo") ?? "",
    ).trim();
    if (!code || code.length > 64) return;
    redeeming.current = true;
    setPromoBusy(true);
    void api("/v1/promo", { method: "POST", body: { code } })
      .then(({ account }) => {
        setHistory(
          (current) =>
            current && {
              ...current,
              account: {
                ...current.account,
                promo: account.promo,
                unlimitedAccess: account.unlimitedAccess,
                freeLimit: account.freeLimit,
                freeRemaining: account.freeRemaining,
              },
            },
        );
        say(
          account.unlimitedAccess
            ? "Code applied. Unlimited free applications unlocked."
            : `Code applied. You have ${account.freeRemaining} free applications left.`,
        );
      })
      .catch(fail)
      .finally(() => {
        redeeming.current = false;
        setPromoBusy(false);
      });
  }

  function choosePayFirst(payFirst: "credits" | "card") {
    if (priorityBusy || account?.payFirst === payFirst) return;
    setPriorityBusy(true);
    void api("/v1/billing/priority", { method: "POST", body: { payFirst } })
      .then((result) => {
        setHistory(result);
        say(
          payFirst === "card"
            ? "Your card will be charged first. Credits cover anything it cannot."
            : "Credits will be used first. Your card covers anything they cannot.",
        );
      })
      .catch(fail)
      .finally(() => setPriorityBusy(false));
  }

  const cardName = account?.paymentReady
    ? `${account.cardBrand ? account.cardBrand[0]!.toUpperCase() + account.cardBrand.slice(1) : "Card"} ···· ${account.cardLast4 || "····"}`
    : "";
  // The choice only matters when the account has both ways to pay.
  const showPayFirst =
    !!account &&
    account.paymentReady &&
    account.creditCents > 0 &&
    !account.unlimitedAccess;
  const cardFirst = account?.payFirst === "card";
  const missingKey = config && !config.stripePublishableKey;
  const payLabel = working
    ? mode === "credits"
      ? "Paying…"
      : "Saving card…"
    : missingKey
      ? "Payments are not set up yet"
      : !ready
        ? "Loading payment form…"
        : mode === "credits"
          ? `Pay ${money(pack)}`
          : account?.paymentReady
            ? "Replace card"
            : "Save card for monthly billing";
  const payNote = missingKey
    ? "This server has no Stripe key configured."
    : ready && mode === "monthly"
      ? "Nothing is charged now. On the 1st of each month you are billed for the previous month's applications, never more than $20.00."
      : "Payments are processed by Stripe. ApplyTally never sees your card number." +
        (ready ? " Credits are non-refundable and do not expire." : "");
  const termsNote = (
    <>
      By paying or saving a card you agree to the{" "}
      <a href="/terms/">terms of service</a>.
    </>
  );

  return (
    <section
      className="doc account"
      data-account=""
      aria-busy={loading || undefined}
    >
      <div className="account-head">
        <h1>Account</h1>
        <p className="typed" data-email="">
          {account?.email}
        </p>
        <button
          className="text-button"
          type="button"
          data-logout=""
          onClick={() => {
            clearSession();
            location.assign("/");
          }}
        >
          Log out
        </button>
      </div>
      <p
        className={status.error ? "status error" : "status"}
        data-status=""
        role="status"
        aria-live="polite"
        ref={statusNode}
      >
        {status.message}
      </p>
      {receipt && (
        <PaymentConfirmation
          receipt={receipt}
          onClose={() => {
            setReceipt(undefined);
            statusNode.current?.scrollIntoView({
              behavior: "smooth",
              block: "center",
            });
          }}
        />
      )}
      <section className="profile-callout" aria-labelledby="profile-callout">
        <h2 id="profile-callout">Your profile</h2>
        <p>
          Edit your experience, import résumés, add something you wrote so
          letters sound like you, and see every résumé you’ve saved.
        </p>
        <a className="ink-button" href="/profile/">
          Edit your profile
        </a>
      </section>
      <div className="account-grid">
        <div className="ledger-col">
          <h2>Account balance</h2>
          <dl className="fee-lines ledger">
            <div>
              <dt>Free applications left</dt>
              <dd data-free="">
                {account?.unlimitedAccess
                  ? "Unlimited"
                  : account
                    ? `${account.freeRemaining} of ${account.freeLimit}`
                    : "—"}
              </dd>
            </div>
            <div>
              <dt>Prepaid credits</dt>
              <dd data-credits="">
                {account ? money(account.creditCents) : "—"}
              </dd>
            </div>
            <div>
              <dt>Charged this month</dt>
              <dd data-month="">
                {account
                  ? `${money(account.monthCents)} of ${money(account.pricing.monthlyCapCents)}`
                  : "—"}
              </dd>
            </div>
            <div className="cap">
              <dt>Monthly bill card</dt>
              <dd data-card="">{account ? cardName || "None saved" : "—"}</dd>
            </div>
          </dl>
          {showPayFirst && (
            <fieldset
              className="pay-first"
              data-pay-first=""
              disabled={priorityBusy}
            >
              <legend>Pay first with</legend>
              <div className="toggle">
                <label>
                  <input
                    type="radio"
                    name="payFirst"
                    value="credits"
                    checked={!cardFirst}
                    onChange={() => choosePayFirst("credits")}
                  />
                  <span>
                    <strong>Credits</strong>
                    {money(account.creditCents)} left
                  </span>
                </label>
                <label>
                  <input
                    type="radio"
                    name="payFirst"
                    value="card"
                    checked={cardFirst}
                    onChange={() => choosePayFirst("card")}
                  />
                  <span>
                    <strong>Card</strong>
                    {cardName}
                  </span>
                </label>
              </div>
            </fieldset>
          )}
          {!account?.unlimitedAccess && !!account?.freeResetsAt && (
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
          <p className="fine rule-note">
            {account?.unlimitedAccess ? (
              "Your promo covers future autofill and tailored résumés. Previous charges are still due."
            ) : (
              <>
                {cardFirst && account?.paymentReady
                  ? "Your card is charged first, on one bill at the end of the month; credits cover anything the card cannot."
                  : "Credits are spent first. With a card saved, anything past your credits goes on one bill at the end of the month."}{" "}
                Either way, you spend at most $20.00 a month, credits included.
                Past that, applications are free until the 1st.
              </>
            )}
          </p>
          <p className="past-due" data-past-due="" hidden={!account?.pastDue}>
            Your last monthly bill was not paid. Save a new card to retry it, or
            buy credits to keep applying.
          </p>
          <button
            className="text-button"
            type="button"
            data-remove-card=""
            hidden={!account?.paymentReady}
            onClick={() => {
              if (
                !window.confirm(
                  "Remove your saved card? You can still pay with credits.",
                )
              )
                return;
              void api("/v1/billing/card/remove", { method: "POST", body: {} })
                .then((result) => {
                  setHistory(result);
                  say("Card removed.");
                })
                .catch(fail);
            }}
          >
            Remove card
          </button>
          {account && (
            <section className="promo-code" aria-labelledby="promo-heading">
              <h2 id="promo-heading">Promo code</h2>
              {account.promo ? (
                <p className="fine">
                  {account.unlimitedAccess
                    ? "Unlimited free access is active."
                    : "Promo code applied."}
                </p>
              ) : (
                <form
                  className="form-boxes"
                  aria-busy={promoBusy || undefined}
                  onSubmit={redeemPromo}
                >
                  <label className="field wide">
                    <span className="label">Enter promo code</span>
                    <input
                      className="entry-input"
                      name="promo"
                      maxLength={64}
                      autoCapitalize="characters"
                      autoComplete="off"
                      spellCheck={false}
                      required
                    />
                  </label>
                  <div className="form-actions">
                    <button
                      className="ink-button"
                      type="submit"
                      disabled={promoBusy || working}
                    >
                      {promoBusy ? "Applying…" : "Apply code"}
                    </button>
                  </div>
                </form>
              )}
            </section>
          )}
          <PaymentHistory history={history} />
        </div>
        {showPayment && (
          <form className="office pay" data-pay="" noValidate onSubmit={pay}>
            <h2>How do you want to pay?</h2>
            <fieldset className="choice" disabled={working}>
              <legend className="visually-hidden">Payment method</legend>
              <label className="option">
                <input
                  type="radio"
                  name="mode"
                  value="credits"
                  checked={mode === "credits"}
                  onChange={() => selectMode("credits")}
                />
                <span>
                  <strong>Prepaid credits</strong>Pay once, spend as you apply.
                  No card kept on file.
                </span>
              </label>
              <label className="option">
                <input
                  type="radio"
                  name="mode"
                  value="monthly"
                  checked={mode === "monthly"}
                  onChange={() => selectMode("monthly")}
                />
                <span>
                  <strong>Monthly bill</strong>Save a card. You are billed once
                  a month for what you used.
                </span>
              </label>
            </fieldset>
            <fieldset
              className="packs"
              data-packs=""
              hidden={mode !== "credits"}
              disabled={working}
            >
              <legend className="label">Credit pack</legend>
              {config?.creditPacks.map((cents) => (
                <label className="pack" key={cents}>
                  <input
                    type="radio"
                    name="pack"
                    value={cents}
                    checked={pack === cents}
                    onChange={() => selectPack(cents)}
                  />
                  <strong>{money(cents)}</strong>
                  <span>{`${Math.floor(cents / config.pricing.autofillCents)} autofills or ${Math.floor(cents / config.pricing.tailoredCents)} tailored`}</span>
                </label>
              ))}
            </fieldset>
            <div
              className="payment-element"
              data-payment-element=""
              ref={paymentSlot}
            ></div>
            <p className="pay-error" data-pay-error="" role="alert">
              {payError}
            </p>
            <button
              className="stamp pay-button"
              type="submit"
              data-pay-button=""
              disabled={!ready || working || promoBusy}
            >
              {payLabel}
            </button>
            <p className="office-note" data-pay-note="">
              {payNote}
            </p>
            {!missingKey && (
              <p className="office-note" data-terms-note="">
                {termsNote}
              </p>
            )}
          </form>
        )}
      </div>
    </section>
  );
}

function PaymentHistory({ history }: { history?: BillingHistory }) {
  const rows = history
    ? [
        ...history.purchases.map((purchase) => ({
          id: purchase.intentId,
          at: purchase.created,
          date: new Date(purchase.created * 1000).toLocaleDateString("en-US", {
            month: "short",
            day: "numeric",
            year: "numeric",
          }),
          item: "Prepaid credits",
          cents: purchase.cents,
        })),
        ...history.months
          .filter((usage) => usage.cents > 0)
          .map((usage) => ({
            id: usage.month,
            at: Date.parse(`${usage.month}-28T00:00:00Z`) / 1000,
            date: new Date(`${usage.month}-01T00:00:00Z`).toLocaleDateString(
              "en-US",
              { month: "long", year: "numeric", timeZone: "UTC" },
            ),
            item: usage.invoiced
              ? "Monthly bill, charged to card"
              : "Monthly bill, charged at month end",
            cents: usage.cents,
          })),
      ].sort((a, b) => b.at - a.at)
    : [];

  return (
    <>
      <h2>Payments</h2>
      <table className="schedule history">
        <caption className="visually-hidden">
          Credit purchases and monthly bills
        </caption>
        <thead>
          <tr>
            <th scope="col">Date</th>
            <th scope="col">Item</th>
            <th scope="col" className="num">
              Amount
            </th>
          </tr>
        </thead>
        <tbody data-history="">
          {rows.map(({ id, date, item, cents }) => (
            <tr key={id}>
              <td>{date}</td>
              <th scope="row">{item}</th>
              <td className="num">{money(cents)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p
        className="fine"
        data-history-empty=""
        hidden={!history || rows.length > 0}
      >
        No payments yet.
      </p>
    </>
  );
}
