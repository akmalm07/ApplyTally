import {
  createContext,
  useCallback,
  useContext,
  useRef,
  useState,
  type ReactNode,
} from "react";

interface Activity {
  busy: boolean;
  message: string;
  error: boolean;
  status: (message?: string, error?: boolean) => void;
  perform: (message: string, work: () => Promise<void>) => Promise<void>;
}

const ActivityContext = createContext<Activity | null>(null);

export function useActivity() {
  const activity = useContext(ActivityContext);
  if (!activity) throw new Error("Missing extension activity provider.");
  return activity;
}

export function ActivityProvider({ children }: { children: ReactNode }) {
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState({ message: "", error: false });
  const status = useCallback<Activity["status"]>(
    (message = "", error = false) => setNotice({ message, error }),
    [],
  );

  const perform = useCallback<Activity["perform"]>(
    async (message, work) => {
      if (pending.current) return;
      pending.current = true;
      setBusy(true);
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
        pending.current = false;
        setBusy(false);
      }
    },
    [status],
  );

  return (
    <ActivityContext.Provider value={{ busy, ...notice, status, perform }}>
      {children}
    </ActivityContext.Provider>
  );
}

export function fieldValue(form: HTMLFormElement, name: string): string {
  return String(new FormData(form).get(name) ?? "");
}
