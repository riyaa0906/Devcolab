import { connectionUrl } from "../src/infra/connection-url.js";
import { createDatabase } from "../src/infra/database.js";

const url = connectionUrl("DATABASE_URL");
const slug = process.env.AUTH_TEST_RUN;
const email = process.env.BROWSER_FIXTURE_EMAIL;
if (
  !url ||
  !slug ||
  !/^devcolab_auth_test_[a-f0-9]{16}$/.test(slug) ||
  new URL(url).pathname !== `/${slug}` ||
  new URL(url).hostname !== "127.0.0.1" ||
  new URL(url).port !== "5433" ||
  !email?.endsWith("@example.invalid")
)
  throw new Error(
    "Synthetic browser fixture requires the local isolated test database",
  );
const db = createDatabase(url);
try {
  const user = await db.user.findUniqueOrThrow({
    where: { email },
    select: { id: true },
  });
  const session = await db.reviewSession.findFirstOrThrow({
    where: { owner: { email: "devcolab-owner@example.invalid" } },
    select: { id: true },
  });
  await db.sessionMember.create({
    data: { sessionId: session.id, userId: user.id, role: "VIEWER" },
    select: { userId: true },
  });
  console.log(session.id);
} finally {
  await db.$disconnect();
}
