import { createCollaborationServer } from "./realtime/server.js";
import { config } from "./config.js";
import { createInfrastructure } from "./infra/index.js";

const infrastructure = createInfrastructure(config);
const collaboration = createCollaborationServer(infrastructure);
const server = collaboration.server.listen(config.port, config.host, () => {
  console.log(
    `Collaboration server listening on ${config.host}:${config.port}`,
  );
});

async function closeInfrastructure() {
  try {
    await collaboration.close();
  } catch {
    console.error("Infrastructure shutdown failed");
    process.exitCode = 1;
  }
}

server.on("error", (error) => {
  console.error(error.message);
  process.exitCode = 1;
  void closeInfrastructure();
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => void closeInfrastructure());
}
