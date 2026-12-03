import { finishGoogle } from "/google.js";
import { saveSession } from "/session.js";

const status = document.querySelector("[data-status]");
const fragment = location.hash.slice(1);
// Keep the ID token out of history and out of any later page's referrer.
history.replaceState(null, "", location.pathname);
finishGoogle(fragment)
  .then(({ result, next }) => {
    saveSession(result.token, result.account.email);
    status.textContent = "Signed in.";
    location.replace(/^\/(?!\/)[\w\-/]*$/.test(next ?? "") ? next : "/account/");
  })
  .catch((error) => {
    status.textContent = error.message;
    status.classList.add("error");
    document.querySelector("[data-retry]").hidden = false;
  });
