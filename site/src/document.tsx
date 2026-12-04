import { useEffect, useState } from "react";
import { Account } from "./account.js";
import { Auth } from "./auth.js";
import { GoogleCallback } from "./google.js";
import { Home } from "./home.js";
import { Install, NotFound, Privacy, Terms } from "./information.js";
import { ProfilePage } from "./profile-page.js";
import { session } from "./session.js";

const pages = {
  home: {
    title: "ApplyTally · Job applications you approve, box by box",
    form: "Form AT-1",
    file: "index.html",
  },
  privacy: {
    title: "Data notice · ApplyTally",
    form: "Form AT-2 · Data notice",
    file: "privacy/index.html",
  },
  terms: {
    title: "Terms of service · ApplyTally",
    form: "Form AT-7 · Terms of service",
    file: "terms/index.html",
  },
  install: {
    title: "Add to Chrome · ApplyTally",
    form: "Form AT-3 · Installation",
    file: "install/index.html",
  },
  account: {
    title: "Account · ApplyTally",
    form: "Form AT-4 · Account",
    file: "account/index.html",
  },
  profile: {
    title: "Profile · ApplyTally",
    form: "Form AT-8 · Profile",
    file: "profile/index.html",
  },
  register: {
    title: "Register · ApplyTally",
    form: "Form AT-5 · Registration",
    file: "register/index.html",
  },
  login: {
    title: "Log in · ApplyTally",
    form: "Form AT-6 · Sign in",
    file: "login/index.html",
  },
  google: {
    title: "Signing in · ApplyTally",
    form: "Form AT-6 · Sign in",
    file: "auth/google/index.html",
  },
  notFound: {
    title: "Page not found · ApplyTally",
    form: "Form AT-0",
    file: "404.html",
  },
};

export type Page = keyof typeof pages;
export const sitePages = Object.entries(pages).map(([id, { file }]) => ({
  id: id as Page,
  file,
}));

export function isPage(value: string | undefined): value is Page {
  return value !== undefined && Object.hasOwn(pages, value);
}

function PageContent({ page }: { page: Page }) {
  switch (page) {
    case "home":
      return <Home />;
    case "privacy":
      return <Privacy />;
    case "terms":
      return <Terms />;
    case "install":
      return <Install />;
    case "account":
      return <Account />;
    case "profile":
      return <ProfilePage />;
    case "register":
      return <Auth register />;
    case "login":
      return <Auth register={false} />;
    case "google":
      return <GoogleCallback />;
    case "notFound":
      return <NotFound />;
  }
}

function Masthead({ page }: { page: Page }) {
  const [signedIn, setSignedIn] = useState(false);
  useEffect(() => {
    if (page !== "google") setSignedIn(Boolean(session()));
  }, [page]);

  const home = page === "home";
  return (
    <header className="masthead">
      <a className="brand" href="/" aria-label="ApplyTally home">
        <img src="/mark.svg" alt="" width={34} height={34} />
        <span>ApplyTally</span>
      </a>
      <p className="form-id">
        {pages[page].form}
        {home && (
          <>
            {" "}
            <span>Job application assistant for Chrome</span>
          </>
        )}
      </p>
      {page !== "google" && (
        <nav aria-label="Main">
          <a href={home ? "#how" : "/#how"}>How it works</a>
          <a href={home ? "#fees" : "/#fees"}>Pricing</a>
          <a href={home ? "#copies" : "/privacy/"}>Privacy</a>
          <a
            className="nav-account"
            href="/login/"
            data-signed-out=""
            hidden={signedIn}
          >
            Log in
          </a>
          <a
            className="stamp-link"
            href="/register/"
            data-signed-out=""
            hidden={signedIn}
          >
            Register
          </a>
          <a href="/profile/" data-signed-in="" hidden={!signedIn}>
            Profile
          </a>
          <a
            className="stamp-link"
            href="/account/"
            data-signed-in=""
            hidden={!signedIn}
          >
            Account
          </a>
        </nav>
      )}
    </header>
  );
}

export function SiteDocument({ page, bundle }: { page: Page; bundle: string }) {
  const home = page === "home";
  const google = page === "google";
  return (
    <html lang="en" data-page={page}>
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>{pages[page].title}</title>
        {home && (
          <meta
            name="description"
            content="ApplyTally is a Chrome extension that checks a job posting against your own experience, tailors your résumé, and fills only the application fields you approve. Get 30 free applications each month."
          />
        )}
        <meta name="theme-color" content="#1c2a6b" />
        {page !== "home" &&
          page !== "privacy" &&
          page !== "terms" &&
          page !== "install" && <meta name="robots" content="noindex" />}
        {google && <meta name="referrer" content="no-referrer" />}
        <link rel="icon" href="/mark.svg" type="image/svg+xml" />
        {!google && (
          <link rel="icon" href="/favicon.png" type="image/png" sizes="32x32" />
        )}
        {home && (
          <>
            <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
            <link
              rel="preload"
              href="/fonts/barlow-condensed-latin-700-normal.woff2"
              as="font"
              type="font/woff2"
              crossOrigin=""
            />
            <link
              rel="preload"
              href="/fonts/courier-prime-latin-400-normal.woff2"
              as="font"
              type="font/woff2"
              crossOrigin=""
            />
          </>
        )}
        <link rel="stylesheet" href="/site.css" />
        <script type="module" src={bundle} data-site="" />
      </head>
      <body>
        {!google && (
          <a className="skip" href="#main">
            Skip to content
          </a>
        )}
        <Masthead page={page} />
        <div className="feed">
          <main id="main" className="sheet">
            <PageContent page={page} />
          </main>
          {home && (
            <>
              <span className="edge edge-canary" aria-hidden="true">
                Your copy · stays in this browser
              </span>
              <span className="edge edge-pink" aria-hidden="true">
                Billing copy · counted once per job
              </span>
            </>
          )}
        </div>
        {!google && (
          <footer className="colophon">
            <p>ApplyTally · Form AT-1</p>
            <nav aria-label="Footer">
              <a href="/privacy/">Privacy</a>
              <a href="/terms/">Terms</a>
              <a href="/install/">Install</a>
              <a href={home ? "#fees" : "/#fees"}>Pricing</a>
              <a href="/profile/">Profile</a>
              <a href="/account/">Account</a>
            </nav>
          </footer>
        )}
      </body>
    </html>
  );
}
