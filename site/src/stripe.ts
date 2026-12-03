import type { Appearance, Stripe, StripeConstructor } from "@stripe/stripe-js";

export const appearance: Appearance = {
  theme: "flat",
  variables: {
    colorPrimary: "#2140b8",
    colorBackground: "#fbf9f1",
    colorText: "#1c2a6b",
    colorTextSecondary: "#4d5a93",
    colorDanger: "#c4312a",
    fontFamily: "Barlow, 'Segoe UI', sans-serif",
    fontSizeBase: "16px",
    borderRadius: "0px",
    spacingUnit: "4px",
  },
  rules: {
    ".Input": {
      border: "1px solid #1c2a6b",
      boxShadow: "none",
      color: "#2140b8",
      fontFamily: "'Courier Prime', 'Courier New', monospace",
    },
    ".Input:focus": {
      outline: "2px solid #2140b8",
      outlineOffset: "-2px",
      boxShadow: "none",
    },
    // A card field with a problem: the same steady red edge as the site's forms.
    ".Input--invalid": {
      borderColor: "#c4312a",
      boxShadow: "0 0 0 1px #c4312a",
      color: "#2140b8",
    },
    ".Input--invalid:focus": {
      outline: "2px solid #c4312a",
      outlineOffset: "-2px",
      boxShadow: "none",
    },
    ".Error": { color: "#c4312a", fontWeight: "500" },
    ".Label": {
      fontFamily: "'Barlow Condensed', 'Arial Narrow', sans-serif",
      fontWeight: "500",
      letterSpacing: "0.06em",
      textTransform: "uppercase",
    },
    ".Tab": { border: "1px solid #1c2a6b", boxShadow: "none" },
    ".Tab--selected": {
      borderColor: "#2140b8",
      boxShadow: "0 0 0 1px #2140b8",
    },
  },
};
export function paymentFonts() {
  return [
    ["Barlow", "barlow-latin-400-normal", "400"],
    ["Barlow Condensed", "barlow-condensed-latin-500-normal", "500"],
    ["Courier Prime", "courier-prime-latin-400-normal", "400"],
  ].map(([family, file, weight]) => ({
    family: family!,
    weight,
    src: `url(${location.origin}/fonts/${file}.woff2)`,
  }));
}

let scriptLoad: Promise<StripeConstructor> | undefined;

export async function loadStripe(key: string): Promise<Stripe> {
  const stripeWindow = window as Window & { Stripe?: StripeConstructor };
  const Stripe =
    stripeWindow.Stripe ??
    (await (scriptLoad ??= new Promise<StripeConstructor>((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "https://js.stripe.com/v3/";
      const fail = () =>
        reject(
          new Error(
            "Could not load the payment form. Check your connection and reload.",
          ),
        );
      script.onload = () =>
        stripeWindow.Stripe ? resolve(stripeWindow.Stripe) : fail();
      script.onerror = fail;
      document.head.append(script);
    })));
  return Stripe(key);
}
