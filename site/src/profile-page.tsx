import { AddButton } from "./browser.js";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { ProfileDraft } from "../../extension/src/contracts.js";
import { ProfileView } from "../../extension/src/profile.js";
import type { ProfileServices } from "../../extension/src/profile-services.js";
import { ActivityProvider, useActivity } from "../../extension/src/ui.js";
import {
  chromeMessaging,
  firefoxBridge,
  sendToExtension,
} from "./extension-link.js";
import { api, session } from "./session.js";

// The profile is kept by the ApplyTally extension in this browser. This page
// edits it by messaging the extension, which checks that this page is signed
// in to the same account and does the work with its own storage and session.

type Reply = {
  ok?: boolean;
  value?: unknown;
  error?: string;
  code?: string;
  email?: string;
  profile?: ProfileDraft;
  draft?: ProfileDraft;
};

class BridgeError extends Error {
  constructor(
    message: string,
    readonly code = "",
  ) {
    super(message);
  }
}

async function send(extension: string, message: object): Promise<Reply> {
  const reply = (await sendToExtension(extension, message)) as
    Reply | null | undefined;
  if (!reply)
    throw new BridgeError(
      "The ApplyTally extension did not answer.",
      "missing",
    );
  if (reply.error) throw new BridgeError(reply.error, reply.code);
  return reply;
}

type State =
  | { kind: "loading" }
  | { kind: "missing" }
  | { kind: "problem"; message: string; code: string }
  | {
      kind: "ready";
      extension: string;
      email: string;
      profile?: ProfileDraft;
      draft?: ProfileDraft;
      revision: number;
    };

async function connect(): Promise<State> {
  const current = session();
  if (!current) {
    location.replace("/login/?next=/profile/");
    return { kind: "loading" };
  }
  const config = await api("/v1/config");
  // Firefox's relay needs no extension ID; Chrome tries each listed one.
  const ids = firefoxBridge() ? [""] : (config.extensionIds ?? []);
  if (!firefoxBridge() && (!chromeMessaging() || !ids.length))
    return { kind: "missing" };
  let problem: BridgeError | undefined;
  for (const extension of ids) {
    try {
      const reply = await send(extension, {
        type: "profile",
        op: "open",
        token: current.token,
      });
      return {
        kind: "ready",
        extension,
        email: reply.email ?? current.email,
        profile: reply.profile,
        draft: reply.draft,
        revision: 0,
      };
    } catch (error) {
      if (error instanceof BridgeError && error.code !== "missing")
        problem = error;
    }
  }
  return problem
    ? { kind: "problem", message: problem.message, code: problem.code }
    : { kind: "missing" };
}

function Status() {
  const { message, error } = useActivity();
  return (
    <p
      className={error ? "status error" : "status"}
      role={error ? "alert" : "status"}
      aria-live="polite"
      data-status=""
    >
      {message}
    </p>
  );
}

function Editor({
  state,
  changed,
}: {
  state: Extract<State, { kind: "ready" }>;
  changed: (profile: ProfileDraft | undefined) => void;
}) {
  const { busy } = useActivity();
  const services = useMemo<ProfileServices>(() => {
    const op = async (name: string, payload: object = {}) =>
      (await send(state.extension, { type: "profile", op: name, ...payload }))
        .value;
    return {
      github: async (handle) => (await op("github", { handle })) as never,
      linkedin: async (file) => (await op("linkedin", file)) as never,
      resumeSuggestions: async (input) =>
        (await op("resume", { input })) as never,
      saveResume: async (name, evidence, original) => {
        await op("resume-save", { name, evidence, original });
      },
      resumes: async () => (await op("resumes")) as never,
      removeResume: async (id) => {
        await op("resume-remove", { id });
      },
      save: async (contact, evidence, eligibility, writing) => {
        await op("save", { contact, evidence, eligibility, writing });
        changed({ contact, evidence, eligibility, writing });
      },
      clear: async () => {
        await op("clear");
        changed(undefined);
      },
      keepDraft: async (draft) => {
        await op("draft", { draft });
      },
    };
  }, [state.extension, changed]);
  return (
    <>
      <Status />
      <div className="profile-editor" inert={busy} aria-busy={busy}>
        <ProfileView
          key={state.revision}
          profile={state.profile}
          draft={state.draft}
          suggestedEmail={state.email}
          services={services}
          savedVersion={async () => {}}
        />
      </div>
    </>
  );
}

export function ProfilePage() {
  const [state, setState] = useState<State>({ kind: "loading" });
  useEffect(() => {
    let current = true;
    void connect()
      .catch((error: unknown): State => ({
        kind: "problem",
        message:
          error instanceof Error
            ? error.message
            : "Could not open your profile.",
        code: "",
      }))
      .then((next) => {
        if (current) setState(next);
      });
    return () => {
      current = false;
    };
  }, []);
  const changed = useCallback((profile: ProfileDraft | undefined) => {
    setState((previous) =>
      previous.kind === "ready"
        ? {
            ...previous,
            profile,
            draft: undefined,
            revision: previous.revision + 1,
          }
        : previous,
    );
  }, []);

  return (
    <section className="doc profile-page" data-profile-page="">
      {state.kind === "loading" && (
        <>
          <h1>Your profile</h1>
          <p className="lede">
            Opening your profile from the ApplyTally extension…
          </p>
        </>
      )}
      {state.kind === "missing" && (
        <>
          <h1>Your profile</h1>
          <p className="lede">
            Your profile is kept by the ApplyTally extension in your browser,
            not on our servers. Open this page in Chrome or Firefox with the
            extension installed and signed in to see and edit it.
          </p>
          <AddButton long />
        </>
      )}
      {state.kind === "problem" && (
        <>
          <h1>Your profile</h1>
          <p className="lede" role="alert">
            {state.message}
          </p>
          {state.code === "login" ? (
            <a className="stamp" href="/login/?next=/profile/">
              Log in again
            </a>
          ) : (
            <button
              className="ink-button"
              type="button"
              onClick={() => location.reload()}
            >
              Try again
            </button>
          )}
        </>
      )}
      {state.kind === "ready" && (
        <ActivityProvider>
          <Editor state={state} changed={changed} />
          <p className="fine profile-where">
            Kept by the ApplyTally extension in this browser for {state.email}.
            Changes here save there.
          </p>
        </ActivityProvider>
      )}
    </section>
  );
}
