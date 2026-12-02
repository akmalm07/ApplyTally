// Shows Log in and Register to visitors, and Account once signed in.
import { session } from "/session.js";

const signedIn = Boolean(session());
for (const link of document.querySelectorAll("[data-signed-in]"))
  link.hidden = !signedIn;
for (const link of document.querySelectorAll("[data-signed-out]"))
  link.hidden = signedIn;
