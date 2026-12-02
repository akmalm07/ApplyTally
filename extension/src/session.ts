interface Session {
  token: string;
  email: string;
}

export async function sessionToken(): Promise<string | undefined> {
  const { session } = await chrome.storage.local.get<{ session?: Session }>(
    "session",
  );
  return session?.token;
}

export async function sessionEmail(): Promise<string | undefined> {
  const { session } = await chrome.storage.local.get<{ session?: Session }>(
    "session",
  );
  return session?.email;
}

export async function saveSession(token: string, email: string) {
  await chrome.storage.local.set({ session: { token, email } });
}

export async function clearSession() {
  await chrome.storage.local.remove("session");
}
