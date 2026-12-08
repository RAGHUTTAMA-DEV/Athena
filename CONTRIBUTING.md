# Contributing to Athena

## Development Workflow

1. Install dependencies:
   ```bash
   npm install
   ```
2. Run TypeScript typechecking:
   ```bash
   npx tsc --noEmit
   ```
3. Run the deterministic test suites:
   ```bash
   npm run test:all
   ```
4. Run security & hardening acceptance tests:
   ```bash
   npm run test:v2p13
   ```

## Security Guidelines

- Never commit `.env`, `mcp_servers.json`, OAuth client secrets, or SQLite `.db` files.
- Pin exact versions for all MCP servers in `mcp_servers.example.json` and `mcp_servers.json`.
- Follow the P13 hardening model: fail-closed auth, principal-aware tool policies, structural taint tracking, and Docker sandboxing for untrusted runs.
