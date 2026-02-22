#!/usr/bin/env node

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const DOCS_URL = "https://canary.warp-drive.io/llms-full.txt";
const CACHE_TTL_MS = 30 * 60 * 1000;

interface DocCache {
  content: string;
  fetchedAt: number;
}

let cache: DocCache | null = null;

async function getDocs(): Promise<string> {
  const now = Date.now();
  if (cache && now - cache.fetchedAt < CACHE_TTL_MS) {
    return cache.content;
  }
  log("Fetching WarpDrive docs from " + DOCS_URL);
  const res = await fetch(DOCS_URL);
  if (!res.ok) {
    throw new Error(
      `Failed to fetch WarpDrive docs: ${res.status} ${res.statusText}`
    );
  }
  const content = await res.text();
  cache = { content, fetchedAt: now };
  log(`Docs fetched successfully (${Math.round(content.length / 1024)}KB)`);
  return content;
}

function parseSections(docs: string): Array<{ url: string; content: string }> {
  const raw = docs.split(/\n---\n/);
  return raw
    .map((block) => {
      const urlMatch = block.match(/^url:\s*(.+)$/m);
      return {
        url: urlMatch ? urlMatch[1].trim() : "unknown",
        content: block.trim(),
      };
    })
    .filter((s) => s.content.length > 50);
}

function searchSections(
  docs: string,
  query: string,
  maxResults = 5,
  maxCharsPerResult = 3000
): string {
  const sections = parseSections(docs);
  const terms = query
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length > 1);

  const scored = sections
    .map((section) => {
      const lower = section.content.toLowerCase();
      let score = 0;
      for (const term of terms) {
        const matches = (lower.match(new RegExp(term, "g")) || []).length;
        score += matches;
        if (section.url.toLowerCase().includes(term)) score += 10;
        const headingMatches = lower.match(new RegExp(`^#+.*${term}.*$`, "gm"));
        if (headingMatches) score += headingMatches.length * 3;
      }
      return { ...section, score };
    })
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, maxResults);

  if (scored.length === 0) {
    return (
      `No documentation found for "${query}".\n\n` +
      `Try searching for:\n` +
      `- Package names: "@warp-drive/core", "@warp-drive/json-api", "@warp-drive/react"\n` +
      `- Classes: "Store", "RequestManager", "JSONAPICache"\n` +
      `- Concepts: "handlers", "builders", "cache", "schema"\n` +
      `- Operations: "findRecord", "query", "createRecord"`
    );
  }

  const results = scored.map((s) => {
    const truncated =
      s.content.length > maxCharsPerResult
        ? s.content.slice(0, maxCharsPerResult) + "\n\n[...truncated, more content available]"
        : s.content;
    return `📄 ${s.url}\n${"─".repeat(60)}\n${truncated}`;
  });

  return (
    `Found ${scored.length} relevant section(s) for "${query}":\n\n` +
    results.join("\n\n" + "═".repeat(60) + "\n\n")
  );
}

function log(msg: string) {
  process.stderr.write(`[warp-drive-mcp] ${msg}\n`);
}

const server = new McpServer({
  name: "warp-drive-mcp",
  version: "1.0.0",
});

// @ts-expect-error TS2589 - MCP SDK .tool() generics trigger excessively deep instantiation
server.tool(
  "search_warp_drive_docs",
  `Search WarpDrive and EmberData documentation for any API, class, function, or concept.
  
  Use this tool when you need to know:
  - How to use any @warp-drive/* or @ember-data/* package
  - The correct API for Store, RequestManager, JSONAPICache, SchemaRecord, etc.
  - How handlers, builders, or the request pipeline work
  - Migration paths from legacy EmberData to WarpDrive
  - How to use WarpDrive with React, Ember, or other frameworks
  - Any type definitions, interfaces, or function signatures
  
  Always use this before writing WarpDrive code to avoid hallucinating APIs.`,
  {
    query: z
      .string()
      .describe(
        'What to search for. Examples: "RequestManager", "Store.request", "JSONAPICache setup", "findRecord builder", "React hooks", "handler pipeline"'
      ),
    maxResults: z
      .number()
      .min(1)
      .max(10)
      .default(5)
      .describe("Max number of doc sections to return (default: 5)"),
  },
  async ({ query, maxResults }) => {
    try {
      log(`Searching docs for: "${query}"`);
      const docs = await getDocs();
      const result = searchSections(docs, query, maxResults);
      return { content: [{ type: "text", text: result }] };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      log(`Error in search_warp_drive_docs: ${msg}`);
      return {
        content: [{ type: "text", text: `Error fetching docs: ${msg}` }],
        isError: true,
      };
    }
  }
);

server.tool(
  "get_warp_drive_package",
  `Get complete documentation for a specific WarpDrive or EmberData package.
  
  Use this when you need full details about a specific package like:
  - @warp-drive/core (Store, RequestManager, CacheHandler)
  - @warp-drive/json-api (JSONAPICache)
  - @warp-drive/react (React hooks and components)
  - @warp-drive/ember (Ember integration)
  - @warp-drive/utilities (URL builders, query params)
  - @warp-drive/schema-record (SchemaRecord, SchemaService)
  - @warp-drive/legacy (migration from legacy EmberData)
  - @ember-data/store, @ember-data/model, etc. (legacy packages)`,
  {
    packageName: z
      .string()
      .describe(
        'The package name. Examples: "@warp-drive/core", "@warp-drive/json-api", "@warp-drive/react", "@ember-data/store"'
      ),
  },
  async ({ packageName }) => {
    try {
      log(`Getting package docs for: "${packageName}"`);
      const docs = await getDocs();
      const result = searchSections(docs, packageName, 8, 4000);
      return { content: [{ type: "text", text: result }] };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        content: [{ type: "text", text: `Error: ${msg}` }],
        isError: true,
      };
    }
  }
);

server.tool(
  "get_warp_drive_overview",
  `Get a high-level overview of all WarpDrive packages and what they do.
  
  Use this when:
  - Starting a new WarpDrive project and not sure which packages to use
  - You need to understand the package structure before diving into specifics
  - The user asks "what is WarpDrive" or "how does WarpDrive work"
  - You need to know which package contains a feature`,
  {},
  async () => {
    try {
      log("Getting WarpDrive overview");
      const docs = await getDocs();
      const sections = parseSections(docs);
      const apiIndex = sections.find(
        (s) => s.url === "/api.md" || s.url.endsWith("api.md")
      );
      const overview = apiIndex
        ? apiIndex.content
        : docs.slice(0, 8000);
      const header = `# WarpDrive Package Overview\n\nSource: ${DOCS_URL}\n\n`;
      return {
        content: [{ type: "text", text: header + overview }],
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        content: [{ type: "text", text: `Error: ${msg}` }],
        isError: true,
      };
    }
  }
);

server.tool(
  "get_warp_drive_guide",
  `Search WarpDrive guides, tutorials, and cookbook recipes.
  
  Use this for "how do I..." questions like:
  - How do I set up authentication with WarpDrive?
  - How do I write a request handler?
  - How do I write a request builder?
  - How do I migrate from legacy EmberData adapters/serializers?
  - How do I use WarpDrive with React?
  - How does caching work?
  - How do I handle errors?`,
  {
    topic: z
      .string()
      .describe(
        'The topic you want a guide for. Examples: "auth handler", "request builder", "caching", "React setup", "migration from adapters"'
      ),
  },
  async ({ topic }) => {
    try {
      log(`Searching guides for: "${topic}"`);
      const docs = await getDocs();
      const sections = parseSections(docs);
      const guideSections = sections.filter((s) =>
        s.url.startsWith("/guides/")
      );

      if (guideSections.length === 0) {
        const result = searchSections(docs, topic, 4);
        return { content: [{ type: "text", text: result }] };
      }

      const terms = topic
        .toLowerCase()
        .split(/\s+/)
        .filter((t) => t.length > 1);

      const scored = guideSections
        .map((section) => {
          const lower = section.content.toLowerCase();
          let score = 0;
          for (const term of terms) {
            score += (lower.match(new RegExp(term, "g")) || []).length;
            if (section.url.toLowerCase().includes(term)) score += 10;
          }
          return { ...section, score };
        })
        .filter((s) => s.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, 4);

      if (scored.length === 0) {
        const result = searchSections(docs, topic, 4);
        return { content: [{ type: "text", text: result }] };
      }

      const results = scored.map((s) => {
        const truncated =
          s.content.length > 4000
            ? s.content.slice(0, 4000) + "\n\n[...truncated]"
            : s.content;
        return `📖 ${s.url}\n${"─".repeat(60)}\n${truncated}`;
      });

      return {
        content: [
          {
            type: "text",
            text:
              `Found ${scored.length} guide(s) for "${topic}":\n\n` +
              results.join("\n\n" + "═".repeat(60) + "\n\n"),
          },
        ],
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        content: [{ type: "text", text: `Error: ${msg}` }],
        isError: true,
      };
    }
  }
);

server.tool(
  "check_warp_drive_deprecations",
  `Check if a WarpDrive or EmberData API is deprecated and find its replacement.
  
  Use this when:
  - Working with legacy @ember-data/* code and need to know the modern equivalent
  - The user gets deprecation warnings
  - You see ~~strikethrough~~ symbols in docs (indicates deprecated)
  - Migrating from older versions of ember-data
  
  Common deprecations to check:
  - @ember-data/request → @warp-drive/core
  - @ember-data/store → @warp-drive/core  
  - StableRecordIdentifier → ResourceKey
  - StableDocumentIdentifier → RequestKey
  - @ember-data/tracking → @warp-drive/ember`,
  {
    apiName: z
      .string()
      .describe(
        'The API, package, or class name to check. Examples: "StableRecordIdentifier", "@ember-data/request", "findAll builder", "withBrand"'
      ),
  },
  async ({ apiName }) => {
    try {
      log(`Checking deprecations for: "${apiName}"`);
      const docs = await getDocs();
      const sections = parseSections(docs);
      const terms = apiName.toLowerCase().split(/\s+/);

      const scored = sections
        .map((section) => {
          const lower = section.content.toLowerCase();
          let score = 0;
          for (const term of terms) {
            score += (lower.match(new RegExp(term, "g")) || []).length;
            if (section.url.toLowerCase().includes(term)) score += 15;
          }
          if (lower.includes("deprecated") || lower.includes("deprecation")) {
            score += 5;
          }
          return { ...section, score };
        })
        .filter((s) => s.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, 5);

      if (scored.length === 0) {
        return {
          content: [
            {
              type: "text",
              text: `No deprecation info found for "${apiName}". It may not be deprecated, or try searching with get_warp_drive_docs.`,
            },
          ],
        };
      }

      const results = scored.map((s) => {
        const truncated =
          s.content.length > 3000
            ? s.content.slice(0, 3000) + "\n\n[...truncated]"
            : s.content;
        return `📄 ${s.url}\n${"─".repeat(60)}\n${truncated}`;
      });

      return {
        content: [
          {
            type: "text",
            text:
              `Deprecation info for "${apiName}":\n\n` +
              results.join("\n\n" + "═".repeat(60) + "\n\n"),
          },
        ],
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        content: [{ type: "text", text: `Error: ${msg}` }],
        isError: true,
      };
    }
  }
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  log("WarpDrive MCP server started successfully");
  log("Tools available:");
  log("  - search_warp_drive_docs");
  log("  - get_warp_drive_package");
  log("  - get_warp_drive_overview");
  log("  - get_warp_drive_guide");
  log("  - check_warp_drive_deprecations");
}

main().catch((err) => {
  log(`Fatal error: ${err}`);
  process.exit(1);
});
