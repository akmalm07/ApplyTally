// scripts/deploy.ps1 writes the API origin into the deployed copy of this
// file. Local previews talk to the development server.
const local = ["127.0.0.1", "localhost"].includes(location.hostname);
export const apiBase = local ? "http://127.0.0.1:3210" : "__API_ORIGIN__";
