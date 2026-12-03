import { useEffect, useRef, useState } from "react";
import { money } from "./session.js";

const sample = [
  ["Position applied for", "Backend Engineer"],
  ["Employer", "Northstar · Boston"],
  ["Profile fit", "72 / 100"],
  ["Full name", "Zoë Example"],
  ["Email", "zoe@example.test"],
  ["Résumé attached", "applytally-resume-backend-engineer.docx"],
] as const;

export function Demo() {
  const [ready, setReady] = useState(false);
  const [started, setStarted] = useState(false);
  const [inked, setInked] = useState(0);
  const timers = useRef<number[]>([]);
  useEffect(() => {
    setReady(true);
    return () => timers.current.forEach((timer) => window.clearTimeout(timer));
  }, []);

  function approve() {
    setStarted(true);
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setInked(sample.length);
      return;
    }
    timers.current = sample.map((_, index) =>
      window.setTimeout(() => setInked(index + 1), 140 + index * 170),
    );
  }

  const filled = inked === sample.length;
  return (
    <div
      className="demo"
      data-demo=""
      data-state={ready ? "queued" : undefined}
    >
      <ol className="fields">
        {sample.map(([label, value], index) => (
          <li
            className={index === 0 || index === 5 ? "field wide" : "field"}
            key={label}
          >
            <span className="label">
              <b>{index + 1}</b> {label}
            </span>
            <span className={index < inked ? "entry inked" : "entry"}>
              {value}
              {index === 5 && (
                <>
                  {" "}
                  <small>tailored from your saved versions</small>
                </>
              )}
            </span>
          </li>
        ))}
        <li className="field wide gap">
          <span className="label">
            <b>7</b> Kubernetes certification
          </span>
          <span className="entry blank" aria-label="Left blank"></span>
          <span className="margin-note">
            Not in your profile. Left for you.
          </span>
        </li>
      </ol>
      <div className="demo-foot">
        <button
          type="button"
          className="ink-button"
          data-approve=""
          hidden={!ready}
          disabled={started}
          onClick={approve}
        >
          {filled ? "Filled" : "Approve & fill"}
        </button>
        <span className="approved" data-stamp="" hidden={!filled}>
          Approved by applicant
        </span>
        <p className="demo-state" data-demo-state="" aria-live="polite">
          {filled
            ? "Filled what you approved. Field 7 is left for you, and you press submit."
            : ready
              ? "Pencilled values are a preview. Nothing is written until you approve. Synthetic data."
              : "Example application with synthetic data."}
        </p>
      </div>
    </div>
  );
}

const fields = [
  ["count", "Applications this month"],
  ["tailored", "Of those, with a tailored résumé"],
  ["free", "Free applications you have left"],
] as const;
const initial = { count: "60", tailored: "20", free: "30" };

export function FeeEstimator() {
  const [values, setValues] = useState(initial);
  const read = (name: keyof typeof initial) => {
    const value = Number.parseInt(values[name], 10);
    return Number.isFinite(value) && value > 0 ? Math.min(value, 999) : 0;
  };
  const invalid = fields.filter(
    ([name]) =>
      values[name].trim() !== "" && !/^\d{1,3}$/.test(values[name].trim()),
  );
  const count = read("count");
  const tailored = Math.min(read("tailored"), count);
  const excessTailored = invalid.length === 0 && read("tailored") > count;
  const problem = invalid.length
    ? "Use a whole number from 0 to 999."
    : excessTailored
      ? "Tailored résumés cannot be more than the applications this month."
      : "";

  // Free applications cover the first jobs of either type.
  const paid = Math.max(0, count - read("free"));
  const paidTailored = count ? Math.round((paid * tailored) / count) : 0;
  const paidAutofill = paid - paidTailored;
  const raw = paidTailored * 15 + paidAutofill * 5;
  const total = Math.min(raw, 2000);
  const explanation =
    problem ||
    (paid
      ? `${paid} paid ${paid === 1 ? "job" : "jobs"}: ${paidTailored} tailored at 15¢ and ${paidAutofill} autofilled at 5¢.` +
        (raw > total ? ` ${money(raw)} is capped at $20.00.` : "")
      : "All covered by your free applications.");

  return (
    <form
      className="estimator"
      data-estimator=""
      aria-labelledby="estimate-title"
      onSubmit={(event) => event.preventDefault()}
    >
      <h3 id="estimate-title">Estimate a month</h3>
      {fields.map(([name, label]) => {
        const malformed = invalid.some(([field]) => field === name);
        const exceedsCount = name === "tailored" && excessTailored;
        return (
          <label
            className={malformed || exceedsCount ? "box invalid" : "box"}
            key={name}
          >
            <span>{label}</span>
            <input
              name={name}
              type="number"
              inputMode="numeric"
              min={0}
              max={999}
              value={values[name]}
              aria-invalid={malformed || exceedsCount ? true : undefined}
              onChange={(event) => {
                const value = event.currentTarget.value;
                setValues((previous) => ({ ...previous, [name]: value }));
              }}
            />
          </label>
        );
      })}
      <p className="total">
        <span>Amount due</span>
        <output name="due" data-due="">
          {money(total)}
        </output>
      </p>
      <p className={problem ? "fine box-error" : "fine"} data-explain="">
        {explanation}
      </p>
    </form>
  );
}
