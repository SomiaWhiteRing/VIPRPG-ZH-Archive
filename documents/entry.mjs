import { createApp } from "astro/app/entrypoint";

const app = createApp();
export function renderDocument(request, locals) {
  return app.render(request, { locals });
}
