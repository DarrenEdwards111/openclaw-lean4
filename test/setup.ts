import { afterEach } from "vitest";
import { closeAllSessions } from "../src/lsp/session.js";

afterEach(async () => {
  await closeAllSessions();
});
