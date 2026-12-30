import { CompiledViewEngine, createCompiledViewArtifact } from "@warblerjs/view";
import templateSource from "./views/config.html" with { type: "text" };
import { loadServerConfig, saveServerConfig, serverConfigFromFields, type ServerConfig } from "./config";

type ConfigFields = {
  searchEngine: string;
  zoom: string;
};

type PageModel = {
  path: string;
  running: ServerConfig;
  fields: ConfigFields;
  file: "missing" | "ready" | "invalid";
  notice: string | null;
  error: string | null;
};

// Bun types every HTML import as HTMLBundle, even with the text loader.
function htmlText(value: unknown): string {
  if (typeof value !== "string") throw new TypeError("Expected HTML loaded as text");
  return value;
}

// Compiled once at load. Tailwind and Sass stay off; this page is plain HTML.
const configView = new CompiledViewEngine(
  createCompiledViewArtifact({
    templates: { config: htmlText(templateSource) },
  }),
);

function fieldsOf(config: ServerConfig): ConfigFields {
  return { searchEngine: config.searchEngine, zoom: config.zoom };
}

function renderConfigPage(model: PageModel): string {
  return configView.render("config", {
    path: model.path,
    runningZoom: model.running.zoom,
    runningSearch: model.running.searchEngine,
    searchEngine: model.fields.searchEngine,
    zoom: model.fields.zoom,
    file: model.file,
    notice: model.notice,
    error: model.error,
  });
}

function htmlPage(body: string, status: number): Response {
  return new Response(body, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

function formText(value: FormDataEntryValue | null): string {
  return typeof value === "string" ? value : "";
}

function savedState(
  path: string,
  running: ServerConfig,
): { file: PageModel["file"]; fields: ConfigFields; error: string | null } {
  try {
    const saved = loadServerConfig(path);
    if (!saved) return { file: "missing", fields: fieldsOf(running), error: null };
    return { file: "ready", fields: fieldsOf(saved), error: null };
  } catch (error) {
    const message = error instanceof Error ? error.message : "config file is invalid";
    return { file: "invalid", fields: fieldsOf(running), error: message };
  }
}

export async function configResponse(req: Request, path: string, running: ServerConfig): Promise<Response> {
  if (req.method === "GET" || req.method === "HEAD") {
    const saved = savedState(path, running);
    return htmlPage(renderConfigPage({ path, running, ...saved, notice: null }), 200);
  }
  if (req.method !== "POST") return new Response("method not allowed", { status: 405 });

  const saved = savedState(path, running);
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return htmlPage(
      renderConfigPage({
        path,
        running,
        fields: saved.fields,
        file: saved.file,
        notice: null,
        error: "The form could not be read.",
      }),
      400,
    );
  }

  const fields = {
    searchEngine: formText(form.get("search_engine")),
    zoom: formText(form.get("zoom")),
  };
  let config: ServerConfig;
  try {
    config = serverConfigFromFields(fields.searchEngine, fields.zoom);
  } catch (error) {
    const message = error instanceof Error ? error.message : "config is invalid";
    return htmlPage(renderConfigPage({ path, running, fields, file: saved.file, notice: null, error: message }), 400);
  }

  try {
    saveServerConfig(path, config);
  } catch (error) {
    console.error("prp config save failed", error instanceof Error ? error.message : "error");
    return htmlPage(
      renderConfigPage({
        path,
        running,
        fields,
        file: saved.file,
        notice: null,
        error: "The config file could not be written.",
      }),
      500,
    );
  }

  console.info("prp config saved");
  return htmlPage(
    renderConfigPage({
      path,
      running,
      fields: fieldsOf(config),
      file: "ready",
      notice: `Saved ${path}. Restart the server to load it.`,
      error: null,
    }),
    200,
  );
}
