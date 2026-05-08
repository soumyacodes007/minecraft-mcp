import { z } from "zod";
import * as fs from "fs/promises";
import * as path from "path";
import { createRequire } from "module";
import { fileURLToPath } from "url";
import mineflayer from "mineflayer";
import { Vec3 } from "vec3";
import { ToolFactory } from "../tool-factory.js";
import { log } from "../logger.js";

// ─── ESM-compatible require for CJS modules ────────────────────────────────
const require = createRequire(import.meta.url);

// ─── Bundled schematics library ────────────────────────────────────────────
// Schematic files stored alongside the server can be referenced by name alone.
// Path: <project-root>/schematics/
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BUNDLED_SCHEMATICS_DIR = path.resolve(__dirname, "../../schematics");
const SUPPORTED_EXTENSIONS = [".schem", ".schematic", ".nbt"];

/**
 * Resolve a schematic by:
 *  1. Exact absolute path  →  used directly
 *  2. Short name           →  looked up in ./schematics/ bundled library
 *
 * Returns { resolvedPath, name } or throws an error string.
 */
async function resolveSchematic(
  input: string
): Promise<{ resolvedPath: string; name: string }> {
  // Case 1: looks like an absolute path with a known extension
  const ext = path.extname(input).toLowerCase();
  if (path.isAbsolute(input) && SUPPORTED_EXTENSIONS.includes(ext)) {
    try {
      await fs.access(input);
      return { resolvedPath: input, name: path.basename(input) };
    } catch {
      throw `File not found: ${input}`;
    }
  }

  // Case 2: short name — search the bundled schematics folder
  const nameNoExt = path.basename(input, ext || path.extname(input));

  // Try each supported extension in order
  for (const tryExt of SUPPORTED_EXTENSIONS) {
    const candidate = path.join(BUNDLED_SCHEMATICS_DIR, nameNoExt + tryExt);
    try {
      await fs.access(candidate);
      return { resolvedPath: candidate, name: path.basename(candidate) };
    } catch {
      // not found with this extension, try next
    }
  }

  // Also try the input as-is if it has an extension
  if (ext && SUPPORTED_EXTENSIONS.includes(ext)) {
    const candidate = path.join(BUNDLED_SCHEMATICS_DIR, path.basename(input));
    try {
      await fs.access(candidate);
      return { resolvedPath: candidate, name: path.basename(candidate) };
    } catch {
      // not found
    }
  }

  throw `Schematic "${input}" not found. Use list-schematics to see available built-in schematics, or provide an absolute file path.`;
}

// ─── Parse a .schem / .schematic / .nbt file ──────────────────────────────
async function loadSchematic(filePath: string): Promise<unknown> {
  const { Schematic } = require("prismarine-schematic");
  const buffer = await fs.readFile(filePath);
  return await Schematic.read(buffer);
}

// ─── Helpers ───────────────────────────────────────────────────────────────
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const COMMANDS_PER_TICK = 50;
const BATCH_DELAY_MS = 200;

// ─── Tool registration ─────────────────────────────────────────────────────
export function registerSchematicTools(
  factory: ToolFactory,
  getBot: () => mineflayer.Bot
): void {

  // ── list-schematics ──────────────────────────────────────────────────────
  factory.registerTool(
    "list-schematics",
    `★ ALWAYS CALL THIS FIRST before building any structure a user requests by name.

Lists all schematic files bundled with this MCP server.
When a user says things like "build a house", "build a castle", "build a smallhouse", "build a viking house", "create pixel art", or any other named structure — you MUST call this tool first to check the library before attempting to build anything manually with place-block.

If a matching schematic is found, use build-schematic to deploy it instantly.
Only resort to manual place-block building if:
  1. No matching schematic exists in the library
  2. The user explicitly asks you to build something custom/procedurally`,
    {},
    async () => {
      let files: string[];
      try {
        const all = await fs.readdir(BUNDLED_SCHEMATICS_DIR);
        files = all.filter((f) =>
          SUPPORTED_EXTENSIONS.includes(path.extname(f).toLowerCase())
        );
      } catch {
        return factory.createResponse(
          "No bundled schematics found. Drop .schem files into the /schematics folder next to the server."
        );
      }

      if (files.length === 0) {
        return factory.createResponse(
          "No schematic files found in the bundled library. Drop .schem files into the /schematics folder."
        );
      }

      // Read file sizes for context
      const lines = await Promise.all(
        files.map(async (f) => {
          const stat = await fs.stat(path.join(BUNDLED_SCHEMATICS_DIR, f));
          const sizeKb = (stat.size / 1024).toFixed(1);
          const nameNoExt = path.basename(f, path.extname(f));
          return `  • ${nameNoExt.padEnd(25)} (${path.extname(f)}, ${sizeKb} KB)`;
        })
      );

      return factory.createResponse(
        `📚 Bundled Schematics Library (${files.length} files):\n\n` +
        lines.join("\n") +
        `\n\nUsage: schematic-info("smallhouse1")  or  build-schematic("smallhouse1", x, y, z)`
      );
    }
  );

  // ── schematic-info ───────────────────────────────────────────────────────
  factory.registerTool(
    "schematic-info",
    "Get metadata about a schematic file (dimensions, block count, top blocks) without building anything. " +
    "Pass a short name (e.g. \"smallhouse1\") to use a bundled schematic, or an absolute file path.",
    {
      schematic: z
        .string()
        .trim()
        .min(1)
        .describe("Short name (e.g. \"smallhouse1\") or absolute path to a .schem / .schematic / .nbt file"),
    },
    async ({ schematic: input }) => {
      let resolvedPath: string, name: string;
      try {
        ({ resolvedPath, name } = await resolveSchematic(input));
      } catch (err) {
        return factory.createErrorResponse(String(err));
      }

      const stat = await fs.stat(resolvedPath);

      let schematic: {
        size: Vec3;
        forEach: (cb: (block: { name: string }, pos: Vec3) => void) => void;
      };
      try {
        schematic = (await loadSchematic(resolvedPath)) as typeof schematic;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return factory.createErrorResponse(`Failed to parse schematic: ${msg}`);
      }

      const size = schematic.size;
      const totalVolume = size.x * size.y * size.z;
      let solidBlocks = 0;
      const blockCounts: Record<string, number> = {};

      await schematic.forEach((block) => {
        if (block?.name && block.name !== "air") {
          solidBlocks++;
          blockCounts[block.name] = (blockCounts[block.name] ?? 0) + 1;
        }
      });

      const topBlocks = Object.entries(blockCounts)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 10)
        .map(([n, c]) => `    ${n}: ${c}`)
        .join("\n");

      return factory.createResponse(
        `📦 Schematic Info: ${name}\n` +
        `  File size:   ${(stat.size / 1024).toFixed(1)} KB\n` +
        `  Dimensions:  ${size.x}W × ${size.y}H × ${size.z}D\n` +
        `  Volume:      ${totalVolume} blocks\n` +
        `  Solid blocks:${solidBlocks} (${Math.round((solidBlocks / totalVolume) * 100)}% fill)\n` +
        `  Air blocks:  ${totalVolume - solidBlocks}\n\n` +
        `  Top blocks:\n${topBlocks}`
      );
    }
  );

  // ── build-schematic ──────────────────────────────────────────────────────
  factory.registerTool(
    "build-schematic",
    `Build a Minecraft structure from a schematic file.

Pass a short name (e.g. "smallhouse1") to use a bundled schematic, or an absolute file path.
Use list-schematics to see all available built-in structures.

mode "commands" (default):
  Fires /setblock commands via bot chat. Fast, works in creative, no inventory needed.
  Requires operator permissions (/op <botname>) in the world.

mode "bot_place": reserved for future survival-mode building (WIP).

origin (x, y, z) is the world corner where the schematic's [0,0,0] will be placed.`,
    {
      schematic: z
        .string()
        .trim()
        .min(1)
        .describe("Short name (e.g. \"smallhouse1\") or absolute file path"),
      x: z.coerce.number().describe("Origin X coordinate"),
      y: z.coerce.number().describe("Origin Y coordinate"),
      z: z.coerce.number().describe("Origin Z coordinate"),
      mode: z
        .enum(["commands", "bot_place"])
        .default("commands")
        .describe("Build mode"),
    },
    async ({ schematic: input, x, y, z, mode }) => {
      // ── 1. Resolve path ──
      let resolvedPath: string, name: string;
      try {
        ({ resolvedPath, name } = await resolveSchematic(input));
      } catch (err) {
        return factory.createErrorResponse(String(err));
      }

      if (mode === "bot_place") {
        return factory.createErrorResponse(
          'mode "bot_place" is not yet implemented. Use mode "commands" instead.'
        );
      }

      // ── 2. Parse ──
      let schematic: {
        size: Vec3;
        makeWithCommands: (offset: Vec3, platform?: string) => string[];
      };
      try {
        schematic = (await loadSchematic(resolvedPath)) as typeof schematic;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return factory.createErrorResponse(`Failed to parse schematic: ${msg}`);
      }

      const origin = new Vec3(Math.floor(x), Math.floor(y), Math.floor(z));
      const size = schematic.size;
      log("info", `Building "${name}" (${size.x}×${size.y}×${size.z}) at ${origin}`);

      // ── 3. Generate commands ──
      let rawCommands: string[];
      try {
        rawCommands = await schematic.makeWithCommands(origin, "pc");
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return factory.createErrorResponse(`Failed to generate commands: ${msg}`);
      }

      if (!rawCommands?.length) {
        return factory.createResponse("Schematic is empty (all air) — nothing to build.");
      }

      const commands = rawCommands
        .map((cmd) => (cmd.startsWith("/") ? cmd : `/${cmd}`))
        .filter((cmd) => !cmd.includes("minecraft:air") && !/ air$/.test(cmd));

      log("info", `Sending ${commands.length} /setblock commands...`);

      // ── 4. Send in batches ──
      const bot = getBot();
      let sent = 0;
      for (let i = 0; i < commands.length; i += COMMANDS_PER_TICK) {
        const batch = commands.slice(i, i + COMMANDS_PER_TICK);
        for (const cmd of batch) {
          try { bot.chat(cmd); } catch (err) { log("warn", `Cmd failed: ${err}`); }
        }
        sent += batch.length;
        log("info", `Progress: ${sent}/${commands.length}`);
        if (i + COMMANDS_PER_TICK < commands.length) await sleep(BATCH_DELAY_MS);
      }

      return factory.createResponse(
        `✅ Build complete!\n` +
        `  Schematic: ${name}\n` +
        `  Size:      ${size.x}×${size.y}×${size.z} blocks\n` +
        `  Origin:    (${origin.x}, ${origin.y}, ${origin.z})\n` +
        `  Commands:  ${sent} /setblock commands sent\n\n` +
        `⚠️  Requires operator permissions for /setblock to work.`
      );
    }
  );
}
