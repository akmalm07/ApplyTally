import { api } from "./api.js";
import type {
  Account,
  AccountSummary,
  Application,
  ServiceConfig,
} from "./contracts.js";
import { clearSession, saveSession, sessionToken } from "./session.js";
import { saveDownload } from "./resume-library.js";
import { byId, button, el, perform, status } from "./ui.js";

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

export class AccountView {
  private config: ServiceConfig | undefined;
  private summary: AccountSummary | undefined;
  private pendingEmail = "";

  constructor(private readonly onChange: () => void) {}

  /** True when the hosted service needs a session that is missing. */
  async needsSignIn(): Promise<boolean> {
    const config = await this.loadConfig();
    return config.auth && !(await sessionToken());
  }

  async loadConfig(): Promise<ServiceConfig> {
    this.config ??= await api.config();
    return this.config;
  }

  async render() {
    const root = byId("account-content");
    let config: ServiceConfig;
    try {
      config = await this.loadConfig();
    } catch (error) {
      root.replaceChildren(
        el("h1", "Account"),
        el(
          "p",
          error instanceof Error
            ? error.message
            : "Could not reach ApplyTally.",
          "intro",
        ),
        button("Try again", "secondary", () => void this.render()),
      );
      return;
    }
    if (!config.auth) {
      root.replaceChildren(
        el("h1", "Account"),
        el(
          "p",
          "ApplyTally is running on this computer. Accounts and billing are off in local mode.",
          "intro",
        ),
      );
      return;
    }
    if (!(await sessionToken())) {
      this.summary = undefined;
      this.renderSignIn(root, config);
      return;
    }
    if (!this.summary) {
      try {
        this.summary = await api.account();
      } catch (error) {
        if (!(await sessionToken())) {
          if (error instanceof Error) status(error.message, true);
          return this.renderSignIn(root, config);
        }
        status(
          error instanceof Error ? error.message : "Could not load account.",
          true,
        );
        return;
      }
    }
    this.renderAccount(root, this.summary);
  }

  /** Called after a billable action so the meter stays current. */
  update(account: Account) {
    if (this.summary) this.summary = { ...this.summary, account };
  }

  invalidate() {
    this.summary = undefined;
  }

  private signedIn(result: AccountSummary & { token: string }) {
    return saveSession(result.token, result.account.email).then(() => {
      this.summary = {
        account: result.account,
        applications: result.applications,
      };
      this.pendingEmail = "";
      status(`Signed in as ${result.account.email}.`);
      this.onChange();
    });
  }

  private renderSignIn(root: HTMLElement, config: ServiceConfig) {
    const wrap = el("div", "", "signin");
    wrap.append(
      el("h1", "Sign in to ApplyTally"),
      el(
        "p",
        "Your account tracks the applications you make. Your profile stays in this browser.",
        "intro",
      ),
    );
    if (config.googleClientId) {
      const clientId = config.googleClientId;
      wrap.append(
        button("Continue with Google", "primary wide", () => {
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
              ? new URLSearchParams(new URL(redirect).hash.slice(1)).get(
                  "id_token",
                )
              : null;
            if (!token) throw new Error("Google sign-in was canceled.");
            await this.signedIn(await api.google(token, nonce));
          });
        }),
        el("p", "or use your email", "divider"),
      );
    }
    const form = el("form", "", "fields");
    if (!this.pendingEmail) {
      const label = el("label", "Email");
      const input = el("input");
      input.type = "email";
      input.name = "email";
      input.autocomplete = "email";
      input.required = true;
      input.maxLength = 250;
      label.append(input);
      const submit = el("button", "Email me a code", "secondary");
      submit.type = "submit";
      form.append(label, submit);
      form.addEventListener("submit", (event) => {
        event.preventDefault();
        void perform("Sending your code…", async () => {
          await api.startEmail(input.value.trim());
          this.pendingEmail = input.value.trim();
          status(`We sent a 6-digit code to ${this.pendingEmail}.`);
          void this.render();
        });
      });
    } else {
      const label = el("label", `Code sent to ${this.pendingEmail}`);
      const input = el("input");
      input.name = "code";
      input.inputMode = "numeric";
      input.autocomplete = "one-time-code";
      input.pattern = "[0-9]{6}";
      input.maxLength = 6;
      input.required = true;
      label.append(input);
      const submit = el("button", "Sign in", "primary");
      submit.type = "submit";
      const actions = el("div", "", "actions");
      actions.append(
        submit,
        button("Use a different email", "quiet", () => {
          this.pendingEmail = "";
          status();
          void this.render();
        }),
      );
      form.append(label, actions);
      form.addEventListener("submit", (event) => {
        event.preventDefault();
        void perform("Checking your code…", async () => {
          await this.signedIn(
            await api.verifyEmail(this.pendingEmail, input.value.trim()),
          );
        });
      });
      queueMicrotask(() => input.focus());
    }
    wrap.append(form);
    root.replaceChildren(wrap);
  }

  private renderAccount(root: HTMLElement, summary: AccountSummary) {
    const { account, applications } = summary;
    const { pricing } = account;
    const head = el("div", "", "account-head");
    head.append(el("h1", "Account"), el("p", account.email, "intro"));

    const plan = el("section", "", "plan");
    const freeUsed = Math.min(account.applications, account.freeLimit);
    plan.append(
      el("h2", "Applications"),
      meterRow(
        `${freeUsed} of ${account.freeLimit} free applications used`,
        freeUsed,
        account.freeLimit,
        "free",
      ),
      meterRow(
        `${money(account.monthCents)} of ${money(pricing.monthlyCapCents)} this month`,
        account.monthCents,
        pricing.monthlyCapCents,
        "spend",
      ),
      el(
        "p",
        `After your free applications, each job costs ${money(pricing.autofillCents)} to autofill, or ${money(pricing.tailoredCents)} with a tailored résumé. The same job is never charged twice. Charges stop at ${money(pricing.monthlyCapCents)} a month.`,
        "fine",
      ),
    );

    // Payment happens on the ApplyTally website, in its own embedded form.
    const card = el("section", "", "section");
    card.append(el("h2", "Payment"));
    if (account.pastDue) {
      card.append(
        el(
          "p",
          "Your last monthly bill was not paid. Save a new card or buy credits on the website to keep applying.",
          "notice error",
        ),
      );
    }
    const methods: string[] = [];
    if (account.creditCents > 0)
      methods.push(`${money(account.creditCents)} in prepaid credits`);
    if (account.paymentReady)
      methods.push(
        `monthly billing to ${account.cardBrand ? account.cardBrand[0]!.toUpperCase() + account.cardBrand.slice(1) : "your card"}${account.cardLast4 ? ` ending ${account.cardLast4}` : ""}`,
      );
    card.append(
      el(
        "p",
        methods.length
          ? `Paying with ${methods.join(", then ")}.`
          : account.freeRemaining > 0
            ? `Nothing to pay for your ${account.freeRemaining} remaining free applications.`
            : "Buy credits or add a card for monthly billing to keep applying.",
        "fine",
      ),
    );
    const siteUrl = this.config?.siteUrl;
    if (siteUrl) {
      const cardActions = el("div", "", "actions");
      const needsPayment =
        account.pastDue ||
        (account.freeRemaining === 0 &&
          !account.paymentReady &&
          account.creditCents < pricing.tailoredCents);
      cardActions.append(
        button(
          methods.length ? "Manage payment" : "Buy credits or add a card",
          needsPayment ? "primary" : "secondary",
          () => {
            void perform("Opening your account on the website…", async () => {
              this.invalidate();
              await chrome.tabs.create({ url: `${siteUrl}/account/` });
            });
          },
        ),
      );
      card.append(cardActions);
    }

    const promo = el("section", "", "section");
    promo.append(el("h2", "Promo code"));
    if (account.promo) {
      promo.append(el("p", `${account.promo} applied.`, "fine"));
    } else {
      const form = el("form", "", "input-action");
      const input = el("input");
      input.name = "promo";
      input.maxLength = 64;
      input.setAttribute("aria-label", "Promo code");
      input.autocapitalize = "characters";
      input.spellcheck = false;
      const submit = el("button", "Apply", "secondary compact");
      submit.type = "submit";
      form.append(input, submit);
      form.addEventListener("submit", (event) => {
        event.preventDefault();
        void perform("Applying code…", async () => {
          const { account: updated } = await api.redeem(input.value);
          this.update(updated);
          status(
            `Code applied. You have ${updated.freeRemaining} free applications left.`,
          );
          void this.render();
        });
      });
      promo.append(form);
    }

    const history = el("section", "", "section");
    history.append(el("h2", "Recent applications"));
    if (!applications.length) {
      history.append(
        el(
          "p",
          "Applications appear here after you approve autofill or download a tailored résumé.",
          "fine",
        ),
      );
    } else {
      const list = el("ul", "", "ledger");
      for (const app of applications.slice(0, 20)) list.append(ledgerRow(app));
      history.append(list);
    }

    const data = el("section", "", "section");
    data.append(
      el("h2", "Your data"),
      el(
        "p",
        "Download what your account stores, or delete the account and its application history. Your profile and résumés in this browser are not affected; clear them under Profile.",
        "fine",
      ),
    );
    const dataActions = el("div", "", "actions");
    dataActions.append(
      button("Download my data", "secondary", () => {
        void perform("Preparing your data…", async () => {
          saveDownload(await api.exportAccount(), "applytally-account.json");
          status("Account data downloaded.");
        });
      }),
    );
    const removal = el("details", "", "danger-zone");
    const removalForm = el("form", "", "fields");
    const confirmLabel = el("label", "Type your account email to confirm");
    const confirmInput = el("input");
    confirmInput.type = "email";
    confirmInput.name = "confirm-email";
    confirmInput.autocomplete = "off";
    confirmInput.placeholder = account.email;
    confirmInput.spellcheck = false;
    confirmLabel.append(confirmInput);
    const removeButton = el("button", "Delete account", "secondary danger");
    removeButton.type = "submit";
    removalForm.append(
      el(
        "p",
        "Deletes your sign-in, payment status and the list of jobs you applied to. Months already billed stay on your invoices. Your used free applications are remembered if you sign up again.",
        "fine",
      ),
      confirmLabel,
      removeButton,
    );
    removalForm.addEventListener("submit", (event) => {
      event.preventDefault();
      if (confirmInput.value.trim().toLowerCase() !== account.email) {
        status("Type your account email exactly to delete the account.", true);
        return;
      }
      void perform("Deleting your account…", async () => {
        await api.deleteAccount(account.email);
        await clearSession();
        this.summary = undefined;
        status("Your account was deleted.");
        this.onChange();
      });
    });
    removal.append(el("summary", "Delete account"), removalForm);
    data.append(dataActions, removal);

    const footer = el("div", "", "actions");
    footer.append(
      button("Sign out", "quiet", () => {
        void perform("Signing out…", async () => {
          await api.signOut().catch(() => undefined);
          await clearSession();
          this.summary = undefined;
          status("Signed out.");
          this.onChange();
        });
      }),
    );
    root.replaceChildren(head, plan, card, promo, history, data, footer);
  }
}

function meterRow(label: string, value: number, max: number, kind: string) {
  const row = el("div", "", `meter-row ${kind}`);
  const meter = el("meter");
  meter.min = 0;
  meter.max = Math.max(1, max);
  meter.value = Math.min(value, meter.max);
  meter.setAttribute("aria-label", label);
  row.append(el("span", label), meter);
  return row;
}

function ledgerRow(app: Application) {
  const row = el("li");
  const charge = app.free ? "Free" : money(app.chargedCents);
  const head = el("div", "", "row between");
  head.append(
    el("strong", app.title || "Untitled job"),
    el("span", charge, "amount"),
  );
  row.append(
    head,
    el(
      "span",
      [
        app.organization,
        app.tier === "tailored" ? "Tailored résumé" : "Autofill",
        dateLabel(app.updated),
      ]
        .filter(Boolean)
        .join(" · "),
      "fine",
    ),
  );
  return row;
}
