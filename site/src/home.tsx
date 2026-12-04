import { Demo, FeeEstimator } from "./home-controls.js";

export function Home() {
  return (
    <>
      <section className="part part-a" aria-labelledby="title">
        <div className="application">
          <h1 id="title">Every box filled is one you approved.</h1>
          <p className="lede">
            ApplyTally reads the job posting, checks each requirement against
            what you have actually done, prepares a résumé from your own facts,
            and then shows you every field before it writes a single one. You
            press submit.
          </p>

          <Demo />
        </div>

        <aside className="office" aria-labelledby="office-title">
          <h2 id="office-title">For office use only</h2>
          <dl className="fee-lines">
            <div>
              <dt>First 30 applications each month</dt>
              <dd>Free</dd>
            </div>
            <div>
              <dt>Each job after that, autofill</dt>
              <dd>5¢</dd>
            </div>
            <div>
              <dt>With a tailored résumé</dt>
              <dd>15¢</dd>
            </div>
            <div>
              <dt>Same job twice</dt>
              <dd>No charge</dd>
            </div>
            <div className="cap">
              <dt>Most you pay in a month</dt>
              <dd>$20.00</dd>
            </div>
          </dl>
          <a className="stamp" href="/install/">
            Add to Chrome <span>free to start</span>
          </a>
          <p className="office-note">
            Your 30 free applications renew each month on your signup date. To
            keep applying after those, buy prepaid credits or save a card on
            your <a href="/account/">account page</a>. Promo codes unlock
            unlimited free applications. Redeem one on the account page or in
            the extension. Each code is limited to its first redeemers.
          </p>
        </aside>
      </section>

      <section id="how" className="part part-b" aria-labelledby="how-title">
        <h2 id="how-title">
          <span className="part-letter">B</span> Three steps, and you sign each
          one
        </h2>
        <div className="steps">
          <article className="step">
            <h3>Check the fit</h3>
            <p>
              Open a single job posting and press <em>Check fit</em>. ApplyTally
              pulls the requirements from the page and matches each one against
              the experience, projects and skills you saved.
            </p>
            <ul className="requirements" aria-label="Example requirements">
              <li className="met">
                <span>Go and PostgreSQL</span>
                <span className="evidence">
                  Platform Engineer, North &amp; Oak
                </span>
              </li>
              <li className="met">
                <span>Event-driven architecture</span>
                <span className="evidence">Queue worker (GitHub)</span>
              </li>
              <li className="miss">
                <span>Kubernetes certification</span>
                <span className="evidence">No related evidence</span>
              </li>
            </ul>
            <p className="example-note">Example · synthetic data</p>
          </article>
          <article className="step">
            <h3>Tailor the résumé</h3>
            <p>
              Your saved résumé versions are ranked against the job. If the best
              one covers less than 70% of the requirements and your evidence
              supports a better one, ApplyTally saves a tailored copy to your
              library. It uses only facts you entered or imported.
            </p>
            <p className="aside">
              Imports: public GitHub repositories, your LinkedIn data export, or
              a résumé you paste or upload as DOCX or TXT.
            </p>
          </article>
          <article className="step">
            <h3>Approve, then fill</h3>
            <p>
              Before anything is written, you see each value and the field it
              goes into. ApplyTally fills blank contact fields and attaches the
              DOCX on the same page. If the form or the page changes, it asks
              you to review again.
            </p>
            <p className="aside">
              It never fills passwords, consent boxes or demographic questions,
              and it never submits.
            </p>
          </article>
        </div>
      </section>

      <section id="fees" className="part part-c" aria-labelledby="fees-title">
        <h2 id="fees-title">
          <span className="part-letter">C</span> Schedule of fees
        </h2>
        <div className="fees">
          <table className="schedule">
            <caption className="visually-hidden">ApplyTally pricing</caption>
            <thead>
              <tr>
                <th scope="col">Item</th>
                <th scope="col">When it is charged</th>
                <th scope="col" className="num">
                  Amount
                </th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <th scope="row">First 30 applications each month</th>
                <td>Your allowance renews each month on your signup date</td>
                <td className="num">Free</td>
              </tr>
              <tr>
                <th scope="row">Autofill</th>
                <td>
                  When you approve autofill on a new job with a résumé you
                  added, or one tailored earlier for another job
                </td>
                <td className="num">$0.05</td>
              </tr>
              <tr>
                <th scope="row">Tailored résumé</th>
                <td>
                  When the application uses a résumé ApplyTally tailored for
                  that job
                </td>
                <td className="num">$0.15</td>
              </tr>
              <tr>
                <th scope="row">Upgrade</th>
                <td>
                  Autofilled first, tailored later: you pay only the difference
                </td>
                <td className="num">$0.10</td>
              </tr>
              <tr>
                <th scope="row">Repeat</th>
                <td>
                  The same job again, from the same link or another job board
                </td>
                <td className="num">$0.00</td>
              </tr>
              <tr>
                <th scope="row">
                  Fit checks, profile, downloads of saved résumés
                </th>
                <td>Any time</td>
                <td className="num">$0.00</td>
              </tr>
            </tbody>
            <tfoot>
              <tr>
                <th scope="row">Monthly spending limit</th>
                <td>Credits and card together. Past it, free until the 1st</td>
                <td className="num">$20.00</td>
              </tr>
            </tfoot>
          </table>

          <FeeEstimator />
        </div>
        <p className="fine fees-note">
          Pay with prepaid credits, which are spent first, never expire and are
          non-refundable, or save a card and get one bill a month for what you
          used. Payments run through Stripe in a form on your ApplyTally account
          page. Every counted job is listed under Account in the extension.
        </p>
      </section>

      <section
        id="copies"
        className="part part-d"
        aria-labelledby="copies-title"
      >
        <h2 id="copies-title">
          <span className="part-letter">D</span> Where each copy goes
        </h2>
        <div className="copies" role="list">
          <article className="copy copy-white" role="listitem">
            <h3>Employer copy</h3>
            <p>
              Only the fields you approved, on the application page you have
              open. You submit it yourself.
            </p>
          </article>
          <article className="copy copy-canary" role="listitem">
            <h3>Your copy, in this browser</h3>
            <p>
              Your profile, its search index, and your résumé library live in
              Chrome's extension storage. <em>Clear profile</em> deletes them.
            </p>
          </article>
          <article className="copy copy-pink" role="listitem">
            <h3>Billing copy</h3>
            <p>
              Your account keeps your email and, for each counted job, its
              title, employer, link, type and charge, so the same job is never
              billed twice.
            </p>
          </article>
        </div>
        <p className="providers">
          {
            "To do the work, OpenAI receives the evidence you save, for indexing, and the job text, for reading the posting. TypeSafe’s Jev receives the job’s requirements and your shortlisted evidence for the fit score. "
          }
          <a href="/privacy/">Full data notice</a>
        </p>
      </section>

      <section className="part part-close" aria-labelledby="close-title">
        <h2 id="close-title">Applicant’s signature</h2>
        <div className="signature">
          <span className="sig-line" aria-hidden="true">
            <svg viewBox="0 0 240 60" width="240" height="60">
              <path
                d="M8 44c10-2 14-30 22-30 7 0-4 30 3 30 6 0 10-18 16-18s1 16 8 16c8 0 12-22 20-22 6 0-2 20 5 20 9 0 14-12 22-12 6 0 5 9 11 9 14 0 30-6 52-14 18-6 40-10 58-8"
                fill="none"
                stroke="#2140b8"
                strokeWidth="2.4"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </span>
          <a className="stamp big" href="/install/">
            Add ApplyTally to Chrome
          </a>
        </div>
        <p className="fine">
          Works in Chrome and other Chromium browsers. 30 free applications a
          month, no card needed.
        </p>
      </section>
    </>
  );
}
