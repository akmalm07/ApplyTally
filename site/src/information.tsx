export function Install() {
  return (
    <>
      <article className="doc">
        <h1>Add ApplyTally to Chrome</h1>
        <ol>
          <li>
            Open the ApplyTally listing in the Chrome Web Store and choose{" "}
            <strong>Add to Chrome</strong>.
          </li>
          <li>
            Pin ApplyTally from the extensions menu so it sits in your toolbar.
          </li>
          <li>
            Open ApplyTally and sign in with Google or with a code sent to your
            email.
          </li>
          <li>
            Build your profile: add experience by hand, import public GitHub
            repositories, import your LinkedIn export, or let ApplyTally suggest
            entries from your résumé.
          </li>
          <li>
            Open a single job posting, press <strong>Check fit</strong>, and
            continue to the résumé and autofill review.
          </li>
        </ol>
        <a className="stamp" href="https://chromewebstore.google.com/">
          Open the Chrome Web Store
        </a>
        <p className="fine">
          You get 30 free applications each month from your signup date, with no
          card needed.
        </p>
      </article>
    </>
  );
}

export function Privacy() {
  return (
    <>
      <article className="doc">
        <h1>What ApplyTally keeps, and where</h1>
        <p>
          ApplyTally is built so that you decide what leaves your browser and
          what is written into an application. This notice describes the hosted
          service.
        </p>
        <h2>Kept in your browser</h2>
        <ul>
          <li>
            Your profile: contact details, experience, education, projects,
            skills and their sources.
          </li>
          <li>
            The search index built from that profile, and up to 12 named résumé
            versions.
          </li>
          <li>The current job review, kept only for the browser session.</li>
        </ul>
        <p>
          <strong>Clear profile</strong> in the extension deletes the saved
          profile, any draft, the résumé library and the current review. When
          the library is full, a new tailored copy replaces the oldest tailored
          copy; résumés you added are never removed automatically.
        </p>
        <h2>Kept in your ApplyTally account</h2>
        <ul>
          <li>Your email address and whether you signed in with Google.</li>
          <li>
            For each counted application: job title, employer, location, page
            link, whether it was autofilled or used a tailored résumé, and the
            charge. This is how the same job is never billed twice.
          </li>
          <li>
            Monthly usage totals, your prepaid credit balance and purchases, any
            promo code you redeemed, your Stripe customer reference, and the
            brand and last four digits of a card saved for monthly billing. Card
            numbers are entered in Stripe's form embedded on the account page
            and go straight to Stripe; ApplyTally never receives them.
          </li>
        </ul>
        <h2>Sent to service providers to do the work</h2>
        <ul>
          <li>
            <strong>OpenAI</strong> receives the evidence you save, to build the
            search index; the visible job text, to read the posting; and résumé
            text you choose to import.
          </li>
          <li>
            <strong>TypeSafe (Jev)</strong> receives the job’s requirements and
            the shortlisted evidence, to score the fit.
          </li>
          <li>
            <strong>GitHub</strong> is asked for the public repositories of the
            username you enter.
          </li>
          <li>
            <strong>Telnyx</strong>
            {" sends your sign-in code email. "}
            <strong>Google</strong> confirms your identity if you choose
            Continue with Google. <strong>Stripe</strong> processes payments.
          </li>
        </ul>
        <p>
          Review each provider’s policy before saving personal information in
          evidence text. ApplyTally does not read form fields you have typed
          into on job pages, and it never fills passwords, consent boxes or
          demographic questions.
        </p>
        <h2>Download or delete your account</h2>
        <p>
          Under <strong>Account › Your data</strong> in the extension,{" "}
          <em>Download my data</em> saves everything listed above as a JSON
          file. <em>Delete account</em> removes your email address, sign-in
          records, payment status and the list of applications at once.
        </p>
        <p>
          Two things remain after deletion. Monthly usage totals are kept,
          without your email, for invoicing and tax records; a month not yet
          invoiced is still billed to your card. A keyed fingerprint of your
          email address records your original allowance schedule, usage and
          promo redemption, so signing up again does not reset your allowance.
          It cannot be turned back into your address.
        </p>
        <p>
          To limit abuse, ApplyTally counts sign-in emails per network address
          for two hours, storing only a keyed fingerprint of the address.
        </p>
      </article>
    </>
  );
}

export function NotFound() {
  return (
    <>
      <article className="doc">
        <h1>This page isn’t on file.</h1>
        <p>The link may be old or mistyped.</p>
        <a className="stamp" href="/">
          Back to ApplyTally
        </a>
      </article>
    </>
  );
}
