import type { PublicUser } from "@devcolab/shared-types";
import type { Identity } from "./sessions.js";

declare global {
  namespace Express {
    interface Request {
      auth?: Identity & { user: PublicUser };
    }
  }
}
