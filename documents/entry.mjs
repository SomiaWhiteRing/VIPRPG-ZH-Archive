import { createApp } from "astro/app/entrypoint";

export async function renderPage(frame, state) {
  const { render } = await import("./render");
  return render(frame, state);
}

const app = createApp();
export function renderDocument(request, locals) {
  return app.render(request, { locals });
}
