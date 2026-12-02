export function byId<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error("Missing extension control");
  return node as T;
}

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  text = "",
  className = "",
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  return node;
}

export function button(
  label: string,
  className: string,
  handler: () => void,
): HTMLButtonElement {
  const node = el("button", label, className);
  node.type = "button";
  node.addEventListener("click", handler);
  return node;
}

export function status(message = "", error = false) {
  const node = byId("status");
  node.classList.toggle("error", error);
  node.setAttribute("role", error ? "alert" : "status");
  node.textContent = message;
}

let busy = false;

export async function perform(message: string, work: () => Promise<void>) {
  if (busy) return;
  busy = true;
  const main = byId("main");
  main.inert = true;
  main.setAttribute("aria-busy", "true");
  status(message);
  try {
    await work();
  } catch (error) {
    status(
      error instanceof Error
        ? error.message
        : "ApplyTally could not complete the request.",
      true,
    );
  } finally {
    busy = false;
    main.inert = false;
    main.setAttribute("aria-busy", "false");
  }
}
