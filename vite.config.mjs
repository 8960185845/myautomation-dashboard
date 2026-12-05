import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const productionCsp = {
  name: "production-csp",
  apply: "build",
  transformIndexHtml: {
    order: "pre",
    handler(html) {
      const policy =
        "default-src 'self'; script-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; connect-src 'self' https://urmbhwxlqdixvhajoimp.supabase.co https://api.cloudinary.com https://www.googleapis.com; img-src 'self' data: https:; media-src https:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'";
      return html.replace(
        "</head>",
        `    <meta http-equiv="Content-Security-Policy" content="${policy}" />\n  </head>`
      );
    },
  },
};

export default defineConfig({
  base: "/myautomation-dashboard/",
  build: {
    outDir: "dist/client",
  },
  optimizeDeps: {
    include: ["react", "react-dom/client"],
  },
  server: {
    host: "0.0.0.0",
    allowedHosts: ["terminal.local"],
    warmup: {
      clientFiles: ["./src/main.jsx"],
    },
  },
  plugins: [react(), productionCsp],
});
