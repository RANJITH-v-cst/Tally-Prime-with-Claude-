import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { registerAdvancedTools } from "./tools/advanced.js";
import { registerReadTools } from "./tools/read.js";
import { registerReportTools } from "./tools/reports.js";
import { registerWriteTools } from "./tools/write.js";
import { registerPrompts, registerResources } from "./resources.js";

export const SERVER_NAME = "tally-claude-mcp-server";
export const SERVER_VERSION = "1.1.0";

export function createServer(): McpServer {
  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    {
      instructions:
        "Connects Claude to TallyPrime via its HTTP-XML gateway. Start with tally_status. " +
        "Amounts follow Tally's sign convention: NEGATIVE = Debit, POSITIVE = Credit. " +
        "Dates are YYYY-MM-DD. Long ranges are fetched month by month (the gateway is single threaded), so prefer narrow ranges and filters. " +
        "Use tally_reference for confirmed field names before building custom collections. " +
        "Write tools are off unless the server has TALLY_ALLOW_WRITE=1; always preview (confirm=false) and show the user before importing.",
    }
  );
  registerReadTools(server);
  registerReportTools(server);
  registerAdvancedTools(server);
  registerWriteTools(server);
  registerResources(server);
  registerPrompts(server);
  return server;
}
