import { TOML } from "bun";
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { searchPrefix } from "./location";
import { renderZoomFromEnv } from "./zoom-render";

/** Working-directory file `/config` writes on the first save. Startup reads it when present. */
export const CONFIG_FILENAME = "prp.toml";

export type ZoomMode = "css" | "render";

export type ServerConfig = {
  searchEngine: string;
  zoom: ZoomMode;
};

export type BootConfig = {
  /** Passed through to the session. Undefined keeps the `PRP_SEARCH_ENGINE` default. */
  searchEngine: string | undefined;
  renderZoom: boolean;
  /** True when the TOML file existed and parsed. */
  fromFile: boolean;
};

const SEARCH_ENGINE_ERROR = "search_engine must be an HTTP(S) URL without credentials or a fragment";
const ZOOM_ERROR = "zoom must be css or render";

function failure(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

function normalizeSearchEngine(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") throw new Error(SEARCH_ENGINE_ERROR);
  try {
    return searchPrefix(value);
  } catch {
    throw new Error(SEARCH_ENGINE_ERROR);
  }
}

function normalizeZoom(value: unknown): ZoomMode {
  if (value === "css" || value === "render") return value;
  throw new Error(ZOOM_ERROR);
}

/** Validate the two settings a form or a hand-edited file is allowed to store. */
export function serverConfigFromFields(searchEngine: string, zoom: string): ServerConfig {
  const errors: string[] = [];
  let engine = "";
  let mode: ZoomMode | null = null;
  try {
    engine = normalizeSearchEngine(searchEngine);
  } catch (error) {
    errors.push(failure(error, SEARCH_ENGINE_ERROR));
  }
  try {
    mode = normalizeZoom(zoom);
  } catch (error) {
    errors.push(failure(error, ZOOM_ERROR));
  }
  if (!mode || errors.length > 0) throw new Error(errors.join(" "));
  return { searchEngine: engine, zoom: mode };
}

export function parseServerConfig(text: string): ServerConfig {
  let parsed: object;
  try {
    parsed = TOML.parse(text);
  } catch (error) {
    throw new Error(`config file is not valid TOML: ${failure(error, "parse error")}`);
  }
  const record = parsed as Record<string, unknown>;
  const errors: string[] = [];
  const unknown = Object.keys(record).filter((key) => key !== "search_engine" && key !== "zoom");
  if (unknown.length > 0) errors.push(`config file has an unknown setting ${unknown.join(", ")}`);
  let searchEngine = "";
  let zoom: ZoomMode | null = null;
  if (!("search_engine" in record)) errors.push("config file must set search_engine");
  else {
    try {
      searchEngine = normalizeSearchEngine(record.search_engine);
    } catch (error) {
      errors.push(failure(error, SEARCH_ENGINE_ERROR));
    }
  }
  if (!("zoom" in record)) errors.push("config file must set zoom");
  else {
    try {
      zoom = normalizeZoom(record.zoom);
    } catch (error) {
      errors.push(failure(error, ZOOM_ERROR));
    }
  }
  if (!zoom || errors.length > 0) throw new Error(errors.join(" "));
  return { searchEngine, zoom };
}

/** One assignment. Comments stay outside stringify because it does not write them. */
function tomlSetting(key: "search_engine" | "zoom", value: string): string {
  return TOML.stringify({ [key]: value }).trimEnd();
}

/** Rewrite the file with a comment on each setting so it can be edited outside the app. */
export function formatServerConfig(config: ServerConfig): string {
  return [
    "# PRP server settings. The process reads this file when it starts.",
    "# /config creates this file the first time you save.",
    "# Change the values below, then restart the server.",
    "",
    "# Search engine for words typed in the URL bar.",
    "# An http or https URL with no username, password, or fragment.",
    '# If the query already ends with "=", that prefix is used as written.',
    "# Otherwise the server adds a q parameter.",
    tomlSetting("search_engine", config.searchEngine),
    "",
    "# How session zoom is drawn. The frame stays one pixel per viewport pixel.",
    "# css - zoom the page with CSS. The browser viewport is the client's size.",
    "# render - lay the page out at viewport/scale and scale the picture back.",
    tomlSetting("zoom", config.zoom),
    "",
  ].join("\n");
}

/** `null` when the file is not there. A present file that does not parse throws. */
export function loadServerConfig(path: string): ServerConfig | null {
  if (!existsSync(path)) return null;
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    throw new Error(`cannot read ${path}: ${failure(error, "read failed")}`);
  }
  try {
    return parseServerConfig(text);
  } catch (error) {
    throw new Error(`${path}: ${failure(error, "invalid config")}`);
  }
}

export function saveServerConfig(path: string, config: ServerConfig): void {
  const normalized = serverConfigFromFields(config.searchEngine, config.zoom);
  const directory = dirname(path);
  if (directory !== "" && directory !== ".") mkdirSync(directory, { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(temporary, formatServerConfig(normalized), "utf8");
    renameSync(temporary, path);
  } catch (error) {
    try {
      unlinkSync(temporary);
    } catch {
      // The temporary file may already have been moved into place.
    }
    throw error;
  }
}

/**
 * File values win over the environment. A missing file leaves
 * `PRP_SEARCH_ENGINE` and `PRP_RENDER_ZOOM` in effect and creates nothing.
 */
export function resolveBootConfig(path: string, env: NodeJS.ProcessEnv = process.env): BootConfig {
  const file = loadServerConfig(path);
  if (file) return { searchEngine: file.searchEngine, renderZoom: file.zoom === "render", fromFile: true };
  return {
    searchEngine: env.PRP_SEARCH_ENGINE,
    renderZoom: renderZoomFromEnv(env),
    fromFile: false,
  };
}
