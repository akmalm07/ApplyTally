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

// Field errors: the box flashes red and the problem is written under the
// field, instead of the browser's own validation bubbles.
function fieldError(input, message) {
  const field = input.closest(".field");
  let note = field.querySelector(".field-error");
  if (!note) {
    note = document.createElement("span");
    note.className = "field-error";
    note.id = `${input.name}-error`;
    field.append(note);
  }
  note.textContent = message;
  input.setAttribute("aria-invalid", "true");
  input.setAttribute("aria-describedby", note.id);
  field.classList.remove("invalid");
  void field.offsetWidth; // restart the flash on a repeated mistake
  field.classList.add("invalid");
  input.focus();
}

function clearError(input) {
  const field = input.closest(".field");
  field.classList.remove("invalid");
  field.querySelector(".field-error")?.remove();
  input.removeAttribute("aria-invalid");
  input.removeAttribute("aria-describedby");
}

for (const input of page.querySelectorAll("input"))
  input.addEventListener(input.type === "checkbox" ? "change" : "input", () =>
    clearError(input),
  );

// One request at a time: the clicked button shows what is happening and every
// button stays disabled until the request finishes.
let working = false;
async function busy(form, button, label, work) {
  if (working) return;
  working = true;
  const buttons = form.querySelectorAll("button");
  const original = button.textContent;
  buttons.forEach((item) => (item.disabled = true));
  button.textContent = label;
  button.classList.add("working");
  form.setAttribute("aria-busy", "true");
  try {
    await work();
  } catch (error) {
    say(error.message, true);
  } finally {
    working = false;
    button.textContent = original;
    button.classList.remove("working");
    buttons.forEach((item) => (item.disabled = false));
    form.removeAttribute("aria-busy");
    holdResend();
  }
}

const resend = page.querySelector("[data-resend]");
const resendGap = 30;
let resendAt = 0;
let resendTimer = 0;

// A new code can be requested every 30 seconds, matching the server's limit.
function holdResend() {
  clearInterval(resendTimer);
  const tick = () => {
    const left = Math.ceil((resendAt - Date.now()) / 1000);
    resend.disabled = left > 0 || working;
    resend.textContent =
      left > 0 ? `Send a new code in ${left}s` : "Send a new code";
    if (left <= 0) clearInterval(resendTimer);
  };
  tick();
  if (resendAt > Date.now()) resendTimer = setInterval(tick, 1000);
}

function showCodeStep(message, wait = resendGap) {
  sentTo.textContent = email;
  emailForm.hidden = true;
  codeForm.hidden = false;
  resendAt = Date.now() + wait * 1000;
  holdResend();
  say(message);
  codeForm.elements.code.focus();
}

async function sendCode() {
  try {
    await api("/v1/auth/email/start", { method: "POST", body: { email } });
  } catch (error) {
    // A code went out moments ago: it is still good, so go on to the code
    // step and count down to when the server allows the next one.
    if (error.status === 429 && error.retryAfter > 0) {
      showCodeStep(
        "A code was sent to this address moments ago. Enter it below.",
        error.retryAfter,
      );
      return;
    }
    throw error;
  }
  showCodeStep("Code sent. It expires in 10 minutes.");
}

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

emailForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const input = emailForm.elements.email;
  email = input.value.trim();
  say("");
  if (!email) return fieldError(input, "Enter your email address.");
  if (!emailPattern.test(email))
    return fieldError(
      input,
      "That does not look like an email address. Check it for typos.",
    );
  if (consent && !consent.checked)
    return fieldError(
      consent,
      "Tick this box to confirm you have read the data notice.",
    );
  void busy(
    emailForm,
    event.submitter ?? emailForm.querySelector("[type=submit]"),
    "Sending code…",
    sendCode,
  );
});

codeForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const input = codeForm.elements.code;
  const code = input.value.replace(/\s+/g, "");
  say("");
  if (!code) return fieldError(input, "Enter the 6-digit code from the email.");
  if (!/^\d{6}$/.test(code))
    return fieldError(input, "The code is 6 digits, numbers only.");
  void busy(
    codeForm,
    event.submitter ?? codeForm.querySelector("[type=submit]"),
    "Checking…",
    async () => {
      let result;
      try {
        result = await api("/v1/auth/email/verify", {
          method: "POST",
          body: { email, code },
        });
      } catch (error) {
        if (error.status === 400 || error.status === 401)
          return fieldError(input, error.message);
        throw error;
      }
      saveSession(result.token, result.account.email);
      say("Signed in.");
      location.assign(next());
    },
  );
});

resend.addEventListener("click", () => {
  clearError(codeForm.elements.code);
  void busy(codeForm, resend, "Sending…", sendCode);
});
page.querySelector("[data-change-email]").addEventListener("click", () => {
  if (working) return;
  codeForm.hidden = true;
  emailForm.hidden = false;
  say("");
  emailForm.elements.email.focus();
});
