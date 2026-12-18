#!/usr/bin/env node
import { startServer } from './server.js';

process.stderr.write("argos-mcp is deprecated. Use 'argos serve'.\n");
await startServer(process.argv.slice(2));
