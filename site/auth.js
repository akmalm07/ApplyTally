// Register and log in with a one-time code sent by email. Both pages use the
// same flow; registering also asks the visitor to accept the data notice.
import { setUpGoogle } from "/google.js";
import { api, saveSession, session } from "/session.js";

const page = document.querySelector("[data-auth]");
const emailForm = page.querySelector("[data-email-form]");
const codeForm = page.querySelector("[data-code-form]");
const status = page.querySelector("[data-status]");
const sentTo = page.querySelector("[data-sent-to]");
let email = "";

// Only same-site paths are followed after signing in.
function next() {
  const target = new URLSearchParams(location.search).get("next") ?? "";
  return /^\/(?!\/)[\w\-/]*$/.test(target) ? target : "/account/";
}

if (session()) location.replace(next());

// On the register page, Google sign-up also needs the data notice accepted.
const consent = emailForm.elements.consent;
void setUpGoogle(page.querySelector("[data-google]"), next, () => {
  if (!consent || consent.checked) return true;
  say("Tick the data notice box first, then sign up with Google.", true);
  consent.focus();
  return false;
});

function say(message, error = false) {
  status.textContent = message;
  status.classList.toggle("error", error);
}

async function busy(form, work) {
  const buttons = form.querySelectorAll("button");
  buttons.forEach((button) => (button.disabled = true));
  form.setAttribute("aria-busy", "true");
  try {
    await work();
  } catch (error) {
    say(error.message, true);
  } finally {
    buttons.forEach((button) => (button.disabled = false));
    form.removeAttribute("aria-busy");
  }
}

async function sendCode() {
  await api("/v1/auth/email/start", { method: "POST", body: { email } });
  sentTo.textContent = email;
  emailForm.hidden = true;
  codeForm.hidden = false;
  say("Code sent. It expires in 10 minutes.");
  codeForm.elements.code.focus();
}

emailForm.addEventListener("submit", (event) => {
  event.preventDefault();
  void busy(emailForm, async () => {
    email = emailForm.elements.email.value.trim();
    if (!emailForm.reportValidity()) return;
    await sendCode();
  });
});

codeForm.addEventListener("submit", (event) => {
  event.preventDefault();
  void busy(codeForm, async () => {
    const code = codeForm.elements.code.value.replace(/\s+/g, "");
    if (!/^\d{6}$/.test(code)) {
      say("Enter the 6-digit code from the email.", true);
      return;
    }
    const result = await api("/v1/auth/email/verify", {
      method: "POST",
      body: { email, code },
    });
    saveSession(result.token, result.account.email);
    say("Signed in.");
    location.assign(next());
  });
});

page.querySelector("[data-resend]").addEventListener("click", () => {
  void busy(codeForm, sendCode);
});
page.querySelector("[data-change-email]").addEventListener("click", () => {
  codeForm.hidden = true;
  emailForm.hidden = false;
  say("");
  emailForm.elements.email.focus();
});
