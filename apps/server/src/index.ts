import { createApp } from './app.js';
import { config } from './config.js';
import { runMigrations } from './db/migrate.js';

async function main() {
  await runMigrations();
  const app = createApp();
  app.listen(config.PORT, () => {
    console.log(`Twiggy Genie server listening on http://localhost:${config.PORT}`);
    console.log(`MCP endpoint ready at http://localhost:${config.PORT}/mcp`);
  });
}

main().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
