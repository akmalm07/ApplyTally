import { useEffect, useState, type ReactNode } from "react";
import {
  browserNames,
  chromeWebStoreUrl,
  firefoxAddonUrl,
  supported,
  useBrowser,
  type BrowserKind,
} from "./browser.js";

const storeSteps: Record<
  Exclude<BrowserKind, "firefox" | "other">,
  ReactNode[]
> = {
  chrome: [
    <>
      Open the ApplyTally listing in the Chrome Web Store and choose{" "}
      <strong>Add to Chrome</strong>, then <strong>Add extension</strong>.
    </>,
    <>
      Select the puzzle-piece Extensions icon next to the address bar and pin
      ApplyTally so it sits in your toolbar.
    </>,
  ],
  edge: [
    <>
      Open the ApplyTally listing in the Chrome Web Store. Edge shows a banner
      at the top: choose <strong>Allow extensions from other stores</strong>,
      then <strong>Allow</strong>.
    </>,
    <>
      Choose <strong>Get</strong> (or <strong>Add to Chrome</strong>), then{" "}
      <strong>Add extension</strong>.
    </>,
    <>
      Select the puzzle-piece Extensions icon and turn on{" "}
      <strong>Show in toolbar</strong> for ApplyTally.
    </>,
  ],
  brave: [
    <>
      Open the ApplyTally listing in the Chrome Web Store and choose{" "}
      <strong>Add to Brave</strong>, then <strong>Add extension</strong>.
    </>,
    <>
      Select the puzzle-piece Extensions icon and pin ApplyTally to your
      toolbar.
    </>,
  ],
  opera: [
    <>
      Opera installs Chrome Web Store extensions through its own helper. Add{" "}
      <a href="https://addons.opera.com/extensions/details/install-chrome-extensions/">
        Install Chrome Extensions
      </a>{" "}
      from Opera add-ons first, if you don’t have it.
    </>,
    <>
      Open the ApplyTally listing in the Chrome Web Store and choose{" "}
      <strong>Add to Opera</strong>, then <strong>Install</strong> when Opera
      asks.
    </>,
    <>
      Select the cube Extensions icon in the sidebar or toolbar and pin
      ApplyTally.
    </>,
  ],
  vivaldi: [
    <>
      Open the ApplyTally listing in the Chrome Web Store and choose{" "}
      <strong>Add to Chrome</strong>, then <strong>Add extension</strong>.
      Vivaldi installs it like Chrome does.
    </>,
    <>ApplyTally appears among the extension buttons in the address bar.</>,
  ],
};

const afterInstall: ReactNode[] = [
  <>
    Open ApplyTally and sign in with Google or with a code sent to your email.
  </>,
  <>
    Build your profile: import all your résumés (PDF, Word or text), your public
    GitHub repositories, your LinkedIn export, or a profile your own AI
    assistant writes for you, and add something you wrote so letters sound like
    you.
  </>,
  <>
    Open a single job posting, press <strong>Check fit</strong>, and continue to
    the résumé and autofill review.
  </>,
];

export function Install() {
  const detected = useBrowser();
  const [chosen, choose] = useState<BrowserKind>();
  // A link such as /install/#edge opens that browser's steps.
  useEffect(() => {
    const follow = () => {
      const fromHash = location.hash.slice(1) as BrowserKind;
      if (supported.includes(fromHash)) choose(fromHash);
    };
    follow();
    addEventListener("hashchange", follow);
    return () => removeEventListener("hashchange", follow);
  }, []);
  const browser = chosen ?? detected;
  const name = browserNames[browser];
  const firefox = browser === "firefox";
  const steps =
    browser === "firefox" || browser === "other"
      ? firefoxAddonUrl
        ? [
            <>
              Open ApplyTally on Firefox Add-ons and choose{" "}
              <strong>Add to Firefox</strong>, then <strong>Add</strong>.
            </>,
            <>
              If Firefox asks for permission to reach applytally.app, allow it.
              ApplyTally needs it to check jobs and save your account.
            </>,
            <>
              Select the puzzle-piece Extensions icon, open ApplyTally’s gear
              menu and choose <strong>Pin to Toolbar</strong>.
            </>,
          ]
        : []
      : storeSteps[browser];
  return (
    <article className="doc">
      <h1>
        {browser === "other"
          ? "Install ApplyTally"
          : `Add ApplyTally to ${name}`}
      </h1>
      <div className="browser-picker" role="group" aria-label="Your browser">
        {supported.map((option) => (
          <button
            key={option}
            type="button"
            aria-pressed={option === browser}
            onClick={() => {
              choose(option);
              history.replaceState(null, "", `#${option}`);
            }}
          >
            {browserNames[option]}
          </button>
        ))}
      </div>
      {browser === "other" ? (
        <p id="browsers">
          ApplyTally runs on a computer in Chrome, Edge, Brave, Opera, Vivaldi
          or Firefox. Phones and Safari can’t run it. Open this page in one of
          those browsers, or choose yours above to see the steps.
        </p>
      ) : firefox && !firefoxAddonUrl ? (
        <p>
          ApplyTally for Firefox is waiting for Mozilla’s review. This page will
          link to it on Firefox Add-ons once it’s approved. Until then, you can
          use ApplyTally in Chrome, Edge, Brave, Opera or Vivaldi.
        </p>
      ) : (
        <>
          <ol>
            {[...steps, ...afterInstall].map((step, index) => (
              <li key={index}>{step}</li>
            ))}
          </ol>
          <a
            className="stamp"
            href={firefox ? firefoxAddonUrl : chromeWebStoreUrl}
          >
            {firefox ? "Open Firefox Add-ons" : "Open the Chrome Web Store"}
          </a>
        </>
      )}
      <p className="fine">
        You get 30 free applications each month from your signup date, with no
        card needed.
      </p>
    </article>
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
            skills and their sources, and your optional answers about working
            outside your city, work authorization and visa sponsorship.
          </li>
          <li>
            A writing sample you wrote, if you add one, and a description of
            your writing style made from it.
          </li>
          <li>
            The search index built from that profile, and up to 12 named résumé
            versions, including the original files you imported.
          </li>
          <li>
            The current job review and the progress of the application you are
            filling, including a cover letter, kept only for the browser
            session.
          </li>
        </ul>
        <p>
          <strong>Clear profile</strong> in the extension deletes the saved
          profile, any draft, the résumé library and the current review. When
          the library is full, a new tailored copy replaces the oldest tailored
          copy; résumés you added are never removed automatically.
        </p>
        <p>
          The <a href="/profile/">Profile</a> page on this website edits the
          same profile through the extension in your browser. The extension
          answers it only when both are signed in to the same account, and the
          profile is not sent to or kept on ApplyTally&rsquo;s servers.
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
            search index; the visible job text, to read the posting; the text of
            résumés you choose to import; the READMEs of your public GitHub
            repositories, to describe each project; your writing sample, to
            describe your style; and, when you ask for a tailored résumé or a
            cover letter, the job&rsquo;s requirements, the entries you selected
            and that style description. Your contact details and eligibility
            answers are not sent. A reply you paste from your own AI assistant
            is read in your browser.
          </li>
          <li>
            <strong>TypeSafe (Jev)</strong> receives the job’s requirements and
            the shortlisted evidence, to score the fit.
          </li>
          <li>
            <strong>GitHub</strong> is asked for the public repositories of the
            username you enter, and their README files.
          </li>
          <li>
            <strong>Telnyx</strong>
            {
              " sends your sign-in code email and payment emails: receipts, paid monthly bills, and reminders of the month's bill so far. "
            }
            <strong>Google</strong> confirms your identity if you choose
            Continue with Google. <strong>Stripe</strong> processes payments.
          </li>
        </ul>
        <p>
          Review each provider’s policy before saving personal information in
          evidence text. ApplyTally does not read form fields you have typed
          into on job pages, and it never fills passwords, consent boxes,
          demographic, work authorization or visa questions. Your eligibility
          answers reach ApplyTally&rsquo;s server only with a fit check, to
          compare them with the posting, and are not stored there.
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

export function Terms() {
  return (
    <>
      <article className="doc">
        <h1>Terms of service</h1>
        <p className="fine">Effective December 4, 2026.</p>
        <p>
          These terms cover the ApplyTally Chrome extension, this website and
          the hosted service behind them. By creating an account or paying, you
          agree to them. The <a href="/privacy/">data notice</a> explains what
          is kept and where.
        </p>

        <h2>What ApplyTally does</h2>
        <p>
          ApplyTally reads a job posting you open, checks it against the profile
          you keep in your browser, can tailor a résumé, and proposes values for
          the application form. Nothing is written into a form until you approve
          it, box by box. ApplyTally does not submit applications for you.
        </p>

        <h2>Your responsibilities</h2>
        <ul>
          <li>
            Review every proposed value and every tailored résumé before you use
            it. Suggestions can be wrong; what you submit is your statement.
          </li>
          <li>
            Keep your profile truthful. Do not use ApplyTally to misrepresent
            your experience, qualifications or identity.
          </li>
          <li>
            Follow the terms of the job sites you use. Do not use ApplyTally to
            send applications in bulk or without reading the posting.
          </li>
          <li>
            Keep access to your email and Google account secure; whoever can
            sign in to them can use your ApplyTally account.
          </li>
        </ul>

        <h2>Prices</h2>
        <ul>
          <li>
            Each account gets 30 free applications a month, counted from the
            signup date.
          </li>
          <li>
            After that, an autofilled application costs 5¢ and one with a
            tailored résumé costs 15¢. Tailoring a job you already autofilled
            costs the 10¢ difference. Returning to the same job costs nothing.
          </li>
          <li>
            Your spending limit is $20.00 per calendar month, counting credits
            and card charges together. Once you reach it, every application is
            free for the rest of that month. The count starts again on the 1st.
          </li>
          <li>
            A promo code, when offered, works as described where you redeem it.
          </li>
        </ul>
        <p>
          Prices can change. A change applies only to applications counted after
          it is announced on this website and emailed to account holders at
          least 14 days in advance.
        </p>

        <h2>Paying</h2>
        <p>
          You can buy prepaid credits, save a card for monthly billing, or both.
          Payments are processed by Stripe under its own terms; ApplyTally never
          receives your card number.
        </p>
        <ul>
          <li>
            <strong>Credits are non-refundable.</strong> They do not expire,
            have no cash value and cannot be transferred. The only exception is
            a charge made in error, or where the law requires a refund. With a
            card also saved, you choose on your account page whether credits or
            the card pay first.
          </li>
          <li>
            <strong>Monthly billing</strong> charges your saved card on the 1st
            of each month for the previous month&rsquo;s card charges. You get
            an email two days and one day before with the amount so far, and a
            receipt when the bill is paid.
          </li>
          <li>
            If a monthly bill fails, card charges pause until a new card is
            saved; credits keep working. A card can be removed once its last
            bill is paid.
          </li>
          <li>
            If a charge looks wrong, tell us within 60 days. Charges made in
            error are refunded.
          </li>
        </ul>

        <h2>Your account</h2>
        <p>
          You can download your data or delete your account at any time from the
          extension. Deleting it stops future charges; a month already used is
          still billed. We may suspend an account that breaks these terms,
          abuses the service or does not pay, and we will tell you why by email.
        </p>

        <h2>The service</h2>
        <p>
          ApplyTally is provided as it is. We work to keep it available and
          accurate, but we do not promise that it is error-free, that every
          application form is supported, or that using it leads to an interview
          or a job. To the extent the law allows, our total liability to you is
          limited to what you paid ApplyTally in the 12 months before the claim.
        </p>

        <h2>Changes to these terms</h2>
        <p>
          We will post any change here with a new effective date and email
          account holders at least 14 days before a change that affects them
          takes effect. Continuing to use ApplyTally after that means you accept
          the new terms.
        </p>
      </article>
    </>
  );
}
