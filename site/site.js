// ApplyTally website: the approve-and-fill demonstration and the fee estimator.
(() => {
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const demo = document.querySelector("[data-demo]");
  const approve = document.querySelector("[data-approve]");
  const state = document.querySelector("[data-demo-state]");
  if (demo && approve && state) {
    const entries = [...demo.querySelectorAll(".entry:not(.blank)")];
    demo.dataset.state = "queued";
    approve.hidden = false;
    state.textContent =
      "Pencilled values are a preview. Nothing is written until you approve. Synthetic data.";
    approve.addEventListener("click", () => {
      approve.disabled = true;
      const stamp = document.querySelector("[data-stamp]");
      const finish = () => {
        if (stamp) stamp.hidden = false;
        state.textContent =
          "Filled what you approved. Field 7 is left for you, and you press submit.";
        approve.textContent = "Filled";
      };
      if (reduced) {
        entries.forEach((entry) => entry.classList.add("inked"));
        finish();
        return;
      }
      entries.forEach((entry, index) => {
        window.setTimeout(() => {
          entry.classList.add("inked");
          if (index === entries.length - 1) finish();
        }, 140 + index * 170);
      });
    });
  }

  const form = document.querySelector("[data-estimator]");
  if (!form) return;
  const due = form.querySelector("[data-due]");
  const explain = document.querySelector("[data-explain]");
  const field = (name) => {
    const value = Number.parseInt(form.elements[name].value, 10);
    return Number.isFinite(value) && value > 0 ? Math.min(value, 999) : 0;
  };
  const money = (cents) =>
    (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
  const update = () => {
    const count = field("count");
    const tailored = Math.min(field("tailored"), count);
    const paid = Math.max(0, count - field("free"));
    // Free applications cover the first jobs whatever their type, so the
    // tailored share of the paid jobs is estimated proportionally.
    const paidTailored = count ? Math.round((paid * tailored) / count) : 0;
    const paidAutofill = paid - paidTailored;
    const raw = paidTailored * 15 + paidAutofill * 5;
    const total = Math.min(raw, 2000);
    due.value = money(total);
    if (!paid) {
      explain.textContent = "All covered by your free applications.";
    } else {
      explain.textContent =
        `${paid} paid ${paid === 1 ? "job" : "jobs"}: ${paidTailored} tailored at 15¢ and ${paidAutofill} autofilled at 5¢.` +
        (raw > total ? ` ${money(raw)} is capped at $20.00.` : "");
    }
  };
  form.addEventListener("input", update);
  form.addEventListener("submit", (event) => event.preventDefault());
  update();
})();
